"""QLoRA fine-tune for Forge Studio (runs in the training Python, e.g. an ai-train\\venv next to Studio, not in Studio itself).

  python lora_train.py --base Qwen/Qwen3-4B-Instruct-2507 --train train.jsonl --val val.jsonl --out RUN_DIR

* Loads the base model in 4-bit (bitsandbytes NF4) on the GPU and trains small LoRA adapters on every projection layer.
* Each example is a chat (optionally with the agent's tool list); the loss counts only the assistant's reply, so the
  model learns what to answer or which tool to call, not to repeat the prompt.
* Prints progress lines "@@P {json}" for Studio. At the end it merges the adapters into a full bf16 copy of the model
  (on the CPU, ~2 bytes per parameter of RAM) and saves it as safetensors in RUN_DIR/merged for `ollama create`."""
import argparse, gc, json, math, os, random, time

# transformers 5 otherwise downloads and runs optimised GPU kernels from the Hugging Face Hub (code, not weights), and on
# Windows they need Triton, which isn't available. Plain PyTorch layers train the same LoRA.
os.environ["USE_HUB_KERNELS"] = "NO"


def P(**kw):
    print("@@P " + json.dumps(kw), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", required=True)
    ap.add_argument("--train", required=True)
    ap.add_argument("--val", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--epochs", type=int, default=2)
    ap.add_argument("--rank", type=int, default=16)
    ap.add_argument("--lr", type=float, default=2e-4)
    ap.add_argument("--max-len", type=int, default=2048)  # a harness prompt + tools is ~1.3k tokens; chains add ~300
    ap.add_argument("--accum", type=int, default=8)
    ap.add_argument("--no-merge", action="store_true")
    a = ap.parse_args()
    t_start = time.time()
    import torch
    from huggingface_hub import snapshot_download
    from transformers import AutoModelForCausalLM, AutoTokenizer, BitsAndBytesConfig
    from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
    if not torch.cuda.is_available():
        raise SystemExit("PyTorch can't see a CUDA GPU: install the CUDA build of PyTorch")
    P(pct=1, msg=f"GPU: {torch.cuda.get_device_name(0)} · torch {torch.__version__}")
    P(pct=2, msg=f"downloading {a.base} (first time only; several GB)…")
    path = snapshot_download(a.base, allow_patterns=["*.json", "*.safetensors", "*.txt", "*.model", "*.jinja", "tokenizer*", "merges.txt", "vocab.json"])
    tok = AutoTokenizer.from_pretrained(path)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    def load(p):
        rows = []
        for line in open(p, encoding="utf-8"):
            line = line.strip()
            if line:
                rows.append(json.loads(line))
        return rows

    clipped = [0]

    def encode(ex):
        msgs, tools = ex["messages"], ex.get("tools")
        kw = {"tools": tools} if tools else {}
        prompt = tok.apply_chat_template(msgs[:-1], add_generation_prompt=True, tokenize=False, **kw)
        full = tok.apply_chat_template(msgs, tokenize=False, **kw)
        p_ids = tok(prompt, add_special_tokens=False).input_ids
        f_ids = tok(full, add_special_tokens=False).input_ids
        if f_ids[:len(p_ids)] != p_ids:  # template renders differently with the reply: learn the whole text
            labels = list(f_ids)
        else:
            labels = [-100] * len(p_ids) + f_ids[len(p_ids):]
        if len(f_ids) > a.max_len:  # keep the end (the reply) when a long tool list overflows; the prompt's start is lost
            f_ids, labels = f_ids[-a.max_len:], labels[-a.max_len:]
            clipped[0] += 1
        return f_ids, labels

    train = [encode(e) for e in load(a.train)]
    val = [encode(e) for e in load(a.val)]
    train = [x for x in train if any(l != -100 for l in x[1])]
    P(pct=5, msg=f"{len(train)} training and {len(val)} validation examples · longest {max(len(x[0]) for x in train)} tokens"
                 + (f" · {clipped[0]} longer than {a.max_len} kept only their last {a.max_len} tokens" if clipped[0] else ""))
    bnb = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.bfloat16, bnb_4bit_use_double_quant=True)
    model = AutoModelForCausalLM.from_pretrained(path, quantization_config=bnb, device_map={"": 0}, dtype=torch.bfloat16)
    model.config.use_cache = False
    model = prepare_model_for_kbit_training(model, use_gradient_checkpointing=True)
    model = get_peft_model(model, LoraConfig(r=a.rank, lora_alpha=a.rank * 2, lora_dropout=0.05, bias="none", task_type="CAUSAL_LM",
                                             target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"]))
    trainable = sum(p.numel() for p in model.parameters() if p.requires_grad)
    P(pct=8, msg=f"model loaded in 4-bit · {trainable / 1e6:.1f}M trainable LoRA parameters · VRAM {torch.cuda.memory_allocated() / 2**30:.1f} GB")

    def evaluate():
        model.eval()
        tot, n = 0.0, 0
        with torch.no_grad():
            for ids, lab in val:
                x = torch.tensor([ids], device="cuda")
                y = torch.tensor([lab], device="cuda")
                with torch.autocast("cuda", dtype=torch.bfloat16):
                    tot += model(input_ids=x, labels=y).loss.item()
                n += 1
        model.train()
        return tot / max(1, n)

    v0 = evaluate()
    P(pct=10, msg=f"validation loss before training: {v0:.3f}")
    opt = torch.optim.AdamW([p for p in model.parameters() if p.requires_grad], lr=a.lr, weight_decay=0.0)
    steps = math.ceil(len(train) / a.accum) * a.epochs
    warm = max(1, steps // 20)
    sched = torch.optim.lr_scheduler.LambdaLR(opt, lambda s: (s + 1) / warm if s < warm else 0.5 * (1 + math.cos(math.pi * (s - warm) / max(1, steps - warm))))
    model.train()
    step, run_loss, seen, rng = 0, 0.0, 0, random.Random(7)
    last_val = v0
    for ep in range(a.epochs):
        order = list(range(len(train)))
        rng.shuffle(order)
        for k, i in enumerate(order):
            ids, lab = train[i]
            x = torch.tensor([ids], device="cuda")
            y = torch.tensor([lab], device="cuda")
            with torch.autocast("cuda", dtype=torch.bfloat16):
                loss = model(input_ids=x, labels=y).loss / a.accum
            loss.backward()
            run_loss += loss.item() * a.accum
            seen += 1
            if (k + 1) % a.accum == 0 or k == len(order) - 1:
                torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.0)
                opt.step()
                sched.step()
                opt.zero_grad(set_to_none=True)
                step += 1
                if step % 5 == 0 or step == steps:
                    P(pct=10 + round(75 * step / steps), msg=f"epoch {ep + 1}/{a.epochs} · step {step}/{steps} · loss {run_loss / seen:.3f}")
                    run_loss, seen = 0.0, 0
        last_val = evaluate()
        P(pct=10 + round(75 * step / steps), msg=f"epoch {ep + 1} done · validation loss {last_val:.3f} (was {v0:.3f})")
    adapter = os.path.join(a.out, "adapter")
    model.save_pretrained(adapter)
    tok.save_pretrained(adapter)
    P(pct=87, msg="LoRA adapter saved")
    merged = os.path.join(a.out, "merged")
    if not a.no_merge:
        del model, opt
        gc.collect()
        torch.cuda.empty_cache()
        P(pct=88, msg="merging the adapter into a full copy of the model (CPU, takes a few minutes)…")
        base = AutoModelForCausalLM.from_pretrained(path, dtype=torch.bfloat16, device_map={"": "cpu"}, low_cpu_mem_usage=True)
        m2 = PeftModel.from_pretrained(base, adapter).merge_and_unload()
        m2.save_pretrained(merged, safe_serialization=True, max_shard_size="2GB")
        tok.save_pretrained(merged)
        del base, m2
        gc.collect()
    final = {"merged": merged if not a.no_merge else None, "adapter": adapter, "base": a.base, "base_path": path, "val_loss_before": round(v0, 4),
             "val_loss": round(last_val, 4), "train_loss": None, "examples": len(train), "minutes": round((time.time() - t_start) / 60, 1)}
    with open(os.path.join(a.out, "final.json"), "w", encoding="utf-8") as fh:  # lets Studio import this run later
        json.dump(final, fh, indent=1)
    P(pct=95, msg="merged model saved", final=final)


if __name__ == "__main__":
    main()
