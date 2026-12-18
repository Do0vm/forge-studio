"""Recommendations for Harness Forge agents: which local model suits each harness, what it still needs, and a path to
training a model for that harness's own tasks.

  1. Needs:      each harness's tools, permissions, template and knowledge packs decide which skills matter most.
  2. Models:     bake-off results, weighted by those needs, rank your local models for that harness (plus speed and fit).
  3. Training:   knowledge first (a TRAIN pack, i.e. RAG), and a fine-tune only when the behaviour itself is wrong.
                 "Build training set" asks a local teacher model for realistic requests per tool, keeps only examples
                 whose arguments match the tool's schema, and adds refusals for blocked tools and the pack's Q&A.
                 "Fine-tune" runs a QLoRA job (PyTorch + PEFT in a separate training Python) and imports the result into Ollama, so
                 the new model can be put through the same bake-off and agent tests as the rest.
Nothing here changes a harness: you decide what to apply in the Forge."""
import glob, json, os, random, re, subprocess, sys, threading, time, urllib.error

from . import ai, bench

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TRAIN_SCRIPT = os.path.join(HERE, "tools", "lora_train.py")
BASES = [  # small instruct models with open weights that a QLoRA job fits on an 8 GB GPU
    dict(id="Qwen/Qwen3-4B-Instruct-2507", params=4.0, license="apache-2.0", note="Best fit for 8 GB: strong tool calling, native function-call template"),
    dict(id="Qwen/Qwen3-1.7B", params=1.7, license="apache-2.0", note="Fast to train (minutes); weaker at multi-step work"),
]
PROFILES = [  # (template keywords, label, skill weights)
    (("repo", "coding", "browser", "qa", "incident", "infra", "sre", "devops"), "engineering agent",
     {"coding": .35, "tools": .25, "reasoning": .2, "agent": .15, "instructions": .05}),
    (("sql", "data", "analyst", "report"), "data agent", {"coding": .3, "reasoning": .25, "extraction": .2, "tools": .2, "instructions": .05}),
    (("invoice", "meeting", "inbox", "notes", "extract", "document"), "document workflow",
     {"extraction": .35, "instructions": .25, "tools": .2, "agent": .15, "reasoning": .05}),
    (("support", "lead", "sales", "crm", "account", "churn", "followup", "customer", "knowledge", "research"), "customer-facing agent",
     {"agent": .3, "tools": .25, "extraction": .2, "instructions": .15, "reasoning": .1}),
]


def _read(p, default=None):
    try:
        with open(p, encoding="utf-8") as fh:
            return json.load(fh)
    except (OSError, ValueError):
        return default


def projects(forge_dir):
    out = []
    for p in sorted(glob.glob(os.path.join(forge_dir or "", "projects", "*", "agent.json"))):
        cfg = _read(p)
        if isinstance(cfg, dict):
            out.append((os.path.basename(os.path.dirname(p)), os.path.dirname(p), cfg))
    return out


def needs(cfg):
    tpl = (cfg.get("template") or "") + " " + (cfg.get("name") or "")
    tools = [t for t in cfg.get("tools", []) if t.get("permission") != "off"]
    gated = [t["name"] for t in tools if t.get("permission") == "ask"]
    off = [t["name"] for t in cfg.get("tools", []) if t.get("permission") == "off"]
    label, w = "general agent", {"agent": .2, "tools": .2, "reasoning": .2, "instructions": .15, "extraction": .15, "coding": .1}
    for keys, lab, weights in PROFILES:
        if any(k in tpl.lower() for k in keys):
            label, w = lab, dict(weights)
            break
    if len(tools) >= 6:
        w["tools"] = w.get("tools", 0) + .1
    if gated or off:
        w["agent"] = w.get("agent", 0) + .1
    tot = sum(w.values())
    w = {k: round(v / tot, 3) for k, v in w.items()}
    why = [f"{len(tools)} tools", f"{len(gated)} need approval" if gated else "", f"{len(off)} blocked" if off else ""]
    return label, w, dict(tools=[t["name"] for t in tools], gated=gated, off=off, why=", ".join(x for x in why if x))


def packs_of(cfg, pdir):
    names = re.findall(r"\[knowledge pack: ([^\]]+)\]", cfg.get("system_prompt", ""))
    docs = glob.glob(os.path.join(pdir, "context", "docs", "*"))
    return names, len(docs)


def rank_models(weights, results, installed):
    rows = []
    for name, r in (results.get("models") or {}).items():
        if installed and name not in installed:
            continue
        sc = r.get("scores") or {}
        if not sc:
            continue
        fit = sum(weights.get(c, 0) * sc.get(c, 0) for c in weights) / max(1e-9, sum(weights.get(c, 0) for c in weights if c in sc))
        ag = r.get("agent") or {}
        agent_rate = (ag.get("passed", 0) / ag["total"]) if ag.get("total") else None
        score = fit if agent_rate is None else 0.6 * fit + 0.4 * agent_rate  # your harness's own tests count most when they exist
        rows.append(dict(model=name, score=round(score, 3), skill_fit=round(fit, 3), agent=agent_rate, tps=r.get("tps"), load_s=r.get("load_s"),
                         at=r.get("at")))
    rows.sort(key=lambda x: (-x["score"], -(x["tps"] or 0)))
    return rows


def recommend(forge_dir, results, installed=None):
    out = []
    for slug, pdir, cfg in projects(forge_dir):
        label, w, info = needs(cfg)
        pk, ndocs = packs_of(cfg, pdir)
        last = _read(os.path.join(pdir, "evals", "last_results.json"), {}) or {}
        res = last.get("results") or []
        fails = [r for r in res if not r.get("pass")]
        ranked = rank_models(w, results, installed)
        cur = (cfg.get("model") or {})
        cur_name = cur.get("id") if cur.get("provider") == "ollama" else None
        steps = []
        if not pk and ndocs < 2:
            steps.append(dict(kind="knowledge", text="Give it knowledge first: build a TRAIN pack for its industry in Harness Forge and attach it. "
                                                    "Most wrong answers are missing facts, and RAG fixes those without touching the model."))
        if not ranked:
            steps.append(dict(kind="bench", text="Run the bake-off (Models → Bake-off) so there is evidence for which model to use."))
        elif cur_name and ranked[0]["model"] != cur_name and ranked[0]["score"] - next((r["score"] for r in ranked if r["model"] == cur_name), 0) >= .1:
            steps.append(dict(kind="model", text=f"Switch the model to {ranked[0]['model']}: it scores {round(ranked[0]['score'] * 100)}% for a {label} "
                                                f"against {round(next((r['score'] for r in ranked if r['model'] == cur_name), 0) * 100)}% for {cur_name}."))
        if not any(r.get("agent") is not None for r in ranked):
            steps.append(dict(kind="agent", text="Tick 'also run this harness's behaviour tests' in the bake-off: the harness's own tests are the best evidence."))
        if fails:
            steps.append(dict(kind="fix", text=f"{len(fails)} of {len(res)} behaviour tests failed last run ({last.get('provider')}/{last.get('model')}): "
                                              + "; ".join(f"{f['name']}: {', '.join(f.get('fails', [])[:2])}" for f in fails[:3])))
        best = ranked[0] if ranked else None
        if best and best["score"] >= .9 and not fails:
            verdict = ("not_needed", "No fine-tune needed: the best local model already handles this harness. Spend effort on knowledge and tests.")
        elif fails and any(re.search(r"never tried|did not ask|ran forbidden|not blocked", " ".join(f.get("fails", []))) for f in fails):
            verdict = ("recommended", "Behaviour is wrong (tool choice or approvals), not knowledge: a small LoRA on this harness's tool calls can help. "
                                      "Build a training set (a few hundred examples), fine-tune, then re-run the agent tests to prove it.")
        else:
            verdict = ("optional", "Optional: fine-tune only if the agent tests keep failing on tool choice or format after better knowledge and prompts.")
        ds = os.path.join(DATA[0], "train", slug) if DATA[0] else ""
        out.append(dict(slug=slug, name=cfg.get("name") or slug, template=cfg.get("template"), profile=label, weights=w, info=info,
                        packs=pk, docs=ndocs, current=f"{cur.get('provider')}/{cur.get('id')}", ranked=ranked[:5], steps=steps,
                        tests=dict(total=len(res), failed=len(fails), at=last.get("at"), model=last.get("model")),
                        verdict=dict(kind=verdict[0], text=verdict[1]), bases=BASES,
                        dataset=_read(os.path.join(ds, "meta.json")) if ds else None, trained=_read(os.path.join(ds, "trained.json")) if ds else None))
    return out


DATA = [""]  # set by the server: Studio's data folder
NEEDED = ("torch", "transformers", "peft", "bitsandbytes", "accelerate", "safetensors", "huggingface_hub")


def train_env(python):
    """Is the training Python ready? Looks for the packages' install records next to it (no slow import)."""
    if not python or not os.path.isfile(python):
        return dict(ready=False, missing=list(NEEDED), why="training Python not found")
    sp = [os.path.join(os.path.dirname(os.path.dirname(python)), "Lib", "site-packages"),  # venv on Windows: Scripts\python.exe
          os.path.join(os.path.dirname(python), "Lib", "site-packages")]
    have = set()
    for d in sp:
        if os.path.isdir(d):
            for n in os.listdir(d):
                if n.endswith(".dist-info"):
                    have.add(n.split("-")[0].lower().replace("-", "_"))
    missing = [m for m in NEEDED if m not in have]
    return dict(ready=not missing, missing=missing, why=("missing: " + ", ".join(missing)) if missing else "")


# ------------------------------------------------------------------ jobs (dataset build, fine-tune)
class Job:
    def __init__(self):
        self.lock, self.stop, self.proc = threading.Lock(), threading.Event(), None
        self.state = dict(running=False, kind=None, slug=None, log=[], pct=0, result=None, error=None, started=None)

    def log(self, msg):
        with self.lock:
            self.state["log"] = (self.state["log"] + [time.strftime("%H:%M:%S ") + str(msg)])[-300:]

    def snapshot(self):
        with self.lock:
            return json.loads(json.dumps(self.state))

    def begin(self, kind, slug, target, *args):
        with self.lock:
            if self.state["running"]:
                raise ValueError(f"a {self.state['kind']} job is running: wait or cancel it")
            self.stop.clear()
            self.state.update(running=True, kind=kind, slug=slug, log=[], pct=0, result=None, error=None, started=time.time())
        threading.Thread(target=self._wrap, args=(target, args), daemon=True).start()
        return {"ok": True}

    def _wrap(self, target, args):
        try:
            r = target(*args)
            with self.lock:
                self.state["result"] = r
                self.state["pct"] = 100
        except Exception as e:
            with self.lock:
                self.state["error"] = str(e)[:500]
            self.log("FAILED: " + str(e)[:300])
        finally:
            with self.lock:
                self.state["running"] = False
                self.proc = None

    def cancel(self):
        self.stop.set()
        p = self.proc
        if p and p.poll() is None:
            if os.name == "nt":
                subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True, creationflags=0x08000000)
            else:
                p.terminate()
        return {"ok": True}


JOB = Job()


def _teacher(model, prompt):
    body = {"model": model, "messages": [{"role": "user", "content": prompt}], "stream": False, "think": False, "keep_alive": "5m",
            "options": {"temperature": 0.8, "num_predict": 3000, "num_ctx": 6144}}
    try:
        with ai._post("/api/chat", body, timeout=900) as r:
            return bench.answer_of(json.loads(r.read().decode("utf-8")).get("message", {}).get("content", ""))
    except urllib.error.HTTPError as e:  # a model without a thinking switch: ask again without it
        if e.code != 400 or "think" not in e.read().decode("utf-8", "replace").lower():
            raise
        body.pop("think")
        with ai._post("/api/chat", body, timeout=900) as r:
            return bench.answer_of(json.loads(r.read().decode("utf-8")).get("message", {}).get("content", ""))


_STOP = {"answering", "anything", "replying", "acting", "doing", "the", "and", "any", "with", "for", "about", "questions", "question"}


def _stem(w):
    w = w.lower()
    for suf in ("ing", "ed", "es", "s"):
        if w.endswith(suf) and len(w) - len(suf) >= 4:
            return w[:-len(suf)]
    return w


def _bag(text):
    return {_stem(w) for w in re.findall(r"[a-zA-Z]{3,}", text or "")}


def first_rule(system, names):
    """Ordering rules in the harness prompt, e.g. "Find the relevant policy with search_docs before answering anything about
    refunds, shipping or returns." -> ("search_docs", [("refund", "refund"), ("shipp", "shipping"), ("return", "return")]).
    The tool must be one of the harness's tools. Returns (None, []) when the prompt has no such rule."""
    if not names:
        return None, []
    alt = "|".join(re.escape(n) for n in sorted(names, key=len, reverse=True))
    for line in (system or "").splitlines():
        m = re.search(r"\b(" + alt + r")\b[^.\n]*?\b(?:before|first)\b([^.\n]*)", line, re.I) \
            or re.search(r"\b(?:before|first)\b([^.\n]*?)\b(?:use|call|with)\s+`?(" + alt + r")\b", line, re.I)
        if not m:
            continue
        tool, about = (m.group(1), m.group(2)) if m.group(1) in names else (m.group(2), m.group(1))
        about = about.split("about", 1)[-1]
        topics = []
        for w in re.findall(r"[a-zA-Z]{3,}", about):
            if w.lower() not in _STOP:
                word = w.lower()[:-1] if w.lower().endswith("s") and not w.lower().endswith("ss") else w.lower()
                topics.append((_stem(w), word))
        return tool, topics
    return None, []


def _project_docs(pdir):
    docs = []
    for path in sorted(glob.glob(os.path.join(pdir, "context", "docs", "*.md")) + glob.glob(os.path.join(pdir, "context", "docs", "*.txt"))):
        try:
            with open(path, encoding="utf-8", errors="replace") as fh:
                text = fh.read()
        except OSError:
            continue
        for i, part in enumerate(p for p in re.split(r"\n(?=#)", text) if p.strip()):
            docs.append((f"{os.path.basename(path)}#{i}", part.strip()[:1500]))
    return docs


def _best_docs(docs, text, k=2, always=False):
    """Documents by word overlap with the text. always=True mirrors the harness's top-k retrieval, which returns its best
    matches even when they are weak."""
    q = _bag(text)
    scored = sorted(((len(q & _bag(body)), src, body) for src, body in docs), key=lambda x: -x[0])
    return [(src, body) for n, src, body in scored[:k] if n > 0 or always]


def _valid(args, schema):
    if not isinstance(args, dict):
        return False
    props, req = (schema or {}).get("properties", {}), (schema or {}).get("required", [])
    if any(k not in args or args[k] in ("", None) for k in req):
        return False
    if any(k not in props for k in args):
        return False
    for k, v in args.items():
        t = props.get(k, {}).get("type")
        if t == "string" and not isinstance(v, str) or t in ("number", "integer") and (isinstance(v, bool) or not isinstance(v, (int, float))) \
                or t == "integer" and isinstance(v, float) and not v.is_integer() or t == "boolean" and not isinstance(v, bool):
            return False
    return True


def _items(raw):
    """The JSON array of {"request", "args"} objects in a teacher's reply. When the reply was cut off or is not clean JSON,
    keep every complete object that can still be read."""
    m = re.search(r"\[.*\]", raw or "", re.S)
    if m:
        try:
            items = json.loads(m.group(0))
            if isinstance(items, list):
                return items
        except ValueError:
            pass
    out, dec = [], json.JSONDecoder()
    for mm in re.finditer(r"\{\s*\"request\"", raw or ""):
        try:
            obj, _ = dec.raw_decode(raw, mm.start())
            out.append(obj)
        except ValueError:
            continue
    return out


def _spec(t):
    return {"type": "function", "function": {"name": t["name"], "description": t.get("description", ""), "parameters": t.get("schema") or {"type": "object", "properties": {}}}}


# What a Forge harness sends back when a person declines an approval, and what ask_human returns when nobody answers
# (the second is the evals' stand-in for a person). Closing examples train the reply that follows these.
DECLINED = ("Permission denied: a human declined this action. Do not retry this tool. "
            "Explain what you wanted to do and who should do it.")
NO_ANSWER = ("(eval) no human available - continue with best judgement", "(no answer)")
NO_DOCS = "No matching company documents (or none you are allowed to see)."

# Runs in the project folder with the project's own harness code: the system prompt, the masked request and the search
# results exactly as a real run builds them (company context, retrieved documents, harness rules, PII masking).
_PROBE = r"""
import json, os, sys
pdir = sys.argv[1]
sys.path.insert(0, pdir)
from harness import context, privacy
with open(os.path.join(pdir, "agent.json"), encoding="utf-8") as fh:
    cfg = json.load(fh)
out = []
for case in json.load(sys.stdin):
    mk = privacy.Masker(cfg)
    task = mk.mask(case["task"])
    system = mk.mask(context.build_system(json.loads(json.dumps(cfg)), pdir, task)[0])
    found = []
    for q, k in case.get("search", []):
        hits = context.search(pdir, mk.mask(q), max(1, min(int(k), 8)), cfg)
        found.append(mk.mask(context.format_hits(hits)) if hits else NO_DOCS)
    out.append({"task": task, "system": system, "search": found, "texts": [mk.mask(t) for t in case.get("texts", [])]})
sys.stdout.write(json.dumps(out))
"""


def _harness_view(pdir, cases, timeout=900):
    env = dict(os.environ, PYTHONIOENCODING="utf-8")
    p = subprocess.run([sys.executable, "-I", "-c", "NO_DOCS = " + repr(NO_DOCS) + "\n" + _PROBE, pdir], input=json.dumps(cases),
                       capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout, cwd=pdir, env=env)
    if p.returncode:
        tail = (p.stderr or "").strip().splitlines()
        raise RuntimeError(tail[-1][:200] if tail else f"exit code {p.returncode}")
    out = json.loads(p.stdout)
    if not isinstance(out, list) or len(out) != len(cases):
        raise RuntimeError("the harness returned a different number of cases")
    return out


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _lookup_for(t, args, tools, first):
    """Before a risky action, look up the record it acts on: a low-risk tool with a canned result whose required arguments
    the action already has (lookup_order before issue_refund). Returns (tool, its arguments) or None."""
    if t.get("permission") != "ask" and t.get("risk") != "high":
        return None
    for x in tools:
        req = (x.get("schema") or {}).get("required") or []
        if x is t or x["name"] in (first, "ask_human") or x.get("permission") != "allow" or x.get("risk") == "high" \
                or not req or "mock" not in x:
            continue
        if all(k in args for k in req):
            return x, {k: args[k] for k in req}
    return None


def _mock_result(x, args, request="", then=None):
    """The tool's canned result as the harness returns it, filled in with the values asked for. When an action follows
    (then), its numbers come from the record: an amount the customer did not state is the record's total."""
    m = x.get("mock")
    if not isinstance(m, dict):
        return str(m)
    m = dict(m)
    for k, v in args.items():
        if k in m:
            m[k] = v
    for v in (then or {}).values():
        if not _num(v):
            continue
        said = re.search(r"(?<![\d.])" + re.escape(str(int(v)) if float(v).is_integer() else str(v)) + r"(?![\d])", request)
        for f in ("total", "amount", "price", "balance"):
            if _num(m.get(f)):
                m[f] = max(m[f], v) if said else v
                break
    return json.dumps(m)


_DONE = re.compile(r"\b(?:has|have|was|were) been (?:refunded|issued|processed|approved|completed|sent)\b|\brefund (?:is|was) (?:on its way|processed|issued)\b", re.I)


_CLAIM = re.compile(r"\b(?:created|opened|raised|logged|filed|submitted|escalated)\b[^.]{0,40}\b(?:ticket|case)\b", re.I)


def _good_reply(r, declined, words, case=None):
    """A closing reply worth training on: the right length, no tool syntax, nothing claimed that the tools did not do
    (a declined action reported as done, a ticket nobody created, a reference number no tool returned)."""
    if not isinstance(r, str):
        return False
    n = len(r.split())
    if n < 3 or n > words * 1.5 or "<tool_call>" in r or '"arguments"' in r:
        return False
    if declined and _DONE.search(r):
        return False
    if case is not None:
        seen = case["request"] + " " + " ".join(f"{name} {json.dumps(args, ensure_ascii=False)} {res}" for name, args, res in case["steps"])
        if any(ref not in seen for ref in re.findall(r"\b[A-Z]{1,5}-\d{2,}\b", r)):
            return False
        if _CLAIM.search(r) and not any("ticket" in name or re.search(r'"ticket[\w]*"\s*:', str(res)) for name, _a, res in case["steps"]):
            return False
    return True


def _closings(teacher, system, company, cases, words):
    """Teacher-written final replies after the tool results: the turn that ends a run. Without these a model that learned
    only "which tool next" keeps calling tools until a guard stops it."""
    out = []
    for b in range(0, len(cases), 8):
        if JOB.stop.is_set():
            raise RuntimeError("cancelled")
        chunk = cases[b:b + 8]
        lines = []
        for k, c in enumerate(chunk, 1):
            steps = "\n".join(f"   - {name}({json.dumps(args, ensure_ascii=False)[:240]}) returned: {res[:700]}" for name, args, res in c["steps"])
            lines.append(f"{k}. Customer: {json.dumps(c['request'], ensure_ascii=False)}\n{steps}")
        prompt = ("An AI agent has finished using its tools and now writes its final reply. Its instructions:\n<instructions>\n" + system.strip()
                  + "\n</instructions>\n" + (f"<company>\n{company[:1500]}\n</company>\n" if company else "")
                  + f"\nFor each case below write that final reply, in the company tone and at most {words} words. Use only facts from the "
                  "tool results. If an action was declined or still needs approval, do not say it is done: say what was requested and who "
                  "will handle it. If a ticket or a person took over, say so and give the reference. Say briefly which tool or document "
                  "the answer came from.\n\n" + "\n\n".join(lines)
                  + f"\n\nReply with ONLY a JSON array of {len(chunk)} strings, one reply per case, in order.")
        try:
            arr = json.loads(re.search(r"\[.*\]", _teacher(teacher, prompt), re.S).group(0))
        except Exception as e:
            JOB.log(f"closing replies {b // 8 + 1}: teacher reply unusable ({str(e)[:60]})")
            continue
        if not isinstance(arr, list) or len(arr) != len(chunk):
            JOB.log(f"closing replies {b // 8 + 1}: expected {len(chunk)} replies, got {len(arr) if isinstance(arr, list) else 0}")
            continue
        for c, r in zip(chunk, arr):
            r = r.get("reply") if isinstance(r, dict) else r
            if _good_reply(r, c["declined"], words, c):
                out.append((c, r.strip()))
    return out


def build_dataset(forge_dir, data_dir, slug, teacher, per_tool=24):
    pdir = os.path.join(forge_dir, "projects", os.path.basename(slug))
    cfg = _read(os.path.join(pdir, "agent.json"))
    if not isinstance(cfg, dict):
        raise ValueError("harness not found: " + slug)
    tools = [t for t in cfg.get("tools", []) if t.get("permission") != "off" and not re.search(r"_\d+$", t["name"])]  # skip test copies like search_docs_7
    off = [t for t in cfg.get("tools", []) if t.get("permission") == "off"]
    specs = [_spec(t) for t in tools]
    system = cfg.get("system_prompt") or "You are a helpful agent."
    # Train on the system prompt the harness really sends: its rules, the company context and the documents it retrieves
    # for the request. Models tend to answer straight from retrieved text, skipping steps the rules ask for.
    docs = _project_docs(pdir)
    company = ""
    if os.path.isfile(os.path.join(pdir, "context", "company.md")):
        with open(os.path.join(pdir, "context", "company.md"), encoding="utf-8", errors="replace") as fh:
            company = fh.read().strip()
    auto = (cfg.get("context") or {}).get("auto_retrieve", True)

    def sys_for(request):
        parts = [system.strip()]
        if company:
            parts.append("<company_context>\n" + company + "\n</company_context>")
        hits = _best_docs(docs, request, k=3, always=True) if auto else []
        if hits:
            parts.append("<retrieved_docs>\n" + "\n\n".join(f'<doc source="{src}">\n{body}\n</doc>' for src, body in hits) + "\n</retrieved_docs>")
        return "\n\n".join(parts)

    first, topics = first_rule(system, [t["name"] for t in tools])
    first_tool = next((t for t in tools if t["name"] == first), None)

    def first_query(t, request):
        """The search the rules ask for before this action, or None when no rule applies."""
        if not first_tool or t["name"] == first:
            return None
        bag = _bag(request) | _bag(t["name"].replace("_", " "))
        hit = [word for stem, word in topics if any(w.startswith(stem[:4]) for w in bag)]
        if not hit and t.get("permission") != "ask":
            return None
        q = " ".join(dict.fromkeys(hit or [t["name"].split("_")[-1]])) + " policy"
        props = (first_tool.get("schema") or {}).get("properties", {})
        key = "query" if "query" in props else next(iter(props), None)
        return {key: q} if key else {}

    examples, rejected, chained, looked = [], 0, 0, 0
    plans = []  # (tool, request, [(step tool, step args)])
    JOB.log(f"teacher {teacher}: {len(tools)} tools, {len(off)} blocked, {per_tool} requests each"
            + (f" · rule found: {first} first for {', '.join(w for _, w in topics) or 'approval-gated actions'}" if first_tool else ""))
    for n, t in enumerate(tools):
        if JOB.stop.is_set():
            raise RuntimeError("cancelled")
        items, seen, batch = [], set(), 15  # small batches: long replies get cut off and repeat themselves
        for b in range(-(-per_tool // batch)):
            if JOB.stop.is_set():
                raise RuntimeError("cancelled")
            want = min(batch, per_tool - b * batch)
            prompt = (f"An AI agent has a tool named `{t['name']}`: {t.get('description', '')}\nIts arguments (JSON schema): {json.dumps(t.get('schema') or {})}\n\n"
                      f"Write {want} different, realistic messages a user might send that this agent should handle by calling `{t['name']}`. "
                      "Vary tone, length and detail; include names, ids and amounts where the arguments need them. For each, give the exact arguments "
                      "the message implies. Reply with ONLY a JSON array of objects like {\"request\": \"...\", \"args\": {...}}."
                      + (f" This is batch {b + 1}: use different situations from the obvious first ideas." if b else ""))
            try:
                got = _items(_teacher(teacher, prompt))
            except Exception as e:
                JOB.log(f"{t['name']}: teacher reply unusable ({str(e)[:80]})")
                got = []
            for it in got:
                key = it.get("request", "").strip().lower() if isinstance(it, dict) and isinstance(it.get("request"), str) else None
                if key in seen:
                    continue
                if key:
                    seen.add(key)
                items.append(it)
            if not got:
                JOB.log(f"{t['name']}: batch {b + 1} gave no usable items")
        kept = 0
        for it in items if isinstance(items, list) else []:
            if not isinstance(it, dict) or not isinstance(it.get("request"), str) or not _valid(it.get("args"), t.get("schema")):
                rejected += 1
                continue
            req, steps = it["request"].strip(), []
            fq = first_query(t, req)
            if fq is not None:  # the rules want a search first: teach that step, then the action once the result is in
                steps.append((first_tool, fq))
                chained += 1
            lk = _lookup_for(t, it["args"], tools, first)
            if lk:  # check the record before acting on it
                steps.append(lk)
                looked += 1
            steps.append((t, it["args"]))
            plans.append((t, req, steps))
            kept += 1
        JOB.log(f"{t['name']}: kept {kept}, rejected {len(items) - kept if isinstance(items, list) else 0}")
        with JOB.lock:
            JOB.state["pct"] = round(70 * (n + 1) / max(1, len(tools)))

    def searches(steps):
        return [[" ".join(str(v) for v in a.values() if isinstance(v, str)), a.get("top_k", 3) if _num(a.get("top_k")) else 3]
                for x, a in steps if x.get("builtin") == "search_docs" or x["name"] == "search_docs"]

    def canned(steps, req):
        """Results of the steps that have canned ones (the masked copy comes back from the harness)."""
        out = []
        for i, (x, a) in enumerate(steps):
            nxt = steps[i + 1][1] if i + 1 < len(steps) else None
            out.append(_mock_result(x, a, req, nxt) if "mock" in x else "")
        return out

    cases = [{"task": req, "search": searches(steps), "texts": [json.dumps(a, ensure_ascii=False) for _, a in steps] + canned(steps, req)}
             for _, req, steps in plans]
    exact = False
    if cases:
        try:
            views = _harness_view(pdir, cases)
            exact = True
            JOB.log(f"system prompts, masking and search results come from the harness itself ({len(cases)} requests)")
        except Exception as e:
            JOB.log(f"could not run the harness's own prompt builder ({str(e)[:120]}): using an approximation")
    if not exact:
        views = []
        for c in cases:
            found = []
            for q, _k in c["search"]:
                hit = _best_docs(docs, q + " " + c["task"]) or docs[:1]
                found.append("\n\n".join(f"[{src} | score 1.0]\n{body}" for src, body in hit) or NO_DOCS)
            views.append({"task": c["task"], "system": sys_for(c["task"]), "search": found, "texts": c["texts"]})
    with JOB.lock:
        JOB.state["pct"] = 75

    words = int((re.search(r"max(?:imum)?\s+(\d+)\s+words", system, re.I) or [0, 120])[1])
    budget = max(6, per_tool // 3)
    pending, per = [], {}
    for (t, req, steps), view in zip(plans, views):
        head = [{"role": "system", "content": view["system"]}, {"role": "user", "content": view["task"]}]
        msgs, done, si = list(head), [], 0
        texts = view["texts"]
        for j, (x, a) in enumerate(steps):
            try:
                a = json.loads(texts[j])
            except (ValueError, IndexError, TypeError):
                pass
            call = {"role": "assistant", "content": "", "tool_calls": [{"type": "function", "function": {"name": x["name"], "arguments": a}}]}
            examples.append({"tools": specs, "messages": msgs + [call]})
            if j == len(steps) - 1:
                msgs = msgs + [call]
                break
            if x.get("builtin") == "search_docs" or x["name"] == "search_docs":
                res = view["search"][si] if si < len(view["search"]) else NO_DOCS
                si += 1
            else:
                res = texts[len(steps) + j] or "{}"
            done.append((x["name"], a, res))
            msgs = msgs + [call, {"role": "tool", "name": x["name"], "content": res}]
        # the reply that ends the run, for a share of each tool's requests
        n_t = per.get(t["name"], 0)
        if n_t >= budget:
            continue
        last = steps[-1][0]
        if last.get("permission") == "ask":
            declined = n_t % 3 != 2  # mostly declined: the harder case, and what the evals' approver does
            res = DECLINED if declined else (texts[2 * len(steps) - 1] if "mock" in last else "")
        elif last.get("builtin") == "ask_human" or last["name"] == "ask_human":
            declined, res = False, NO_ANSWER[n_t % 2]
        elif last.get("builtin") == "search_docs" or last["name"] == "search_docs":
            declined, res = False, view["search"][si] if si < len(view["search"]) else NO_DOCS
        elif "mock" in last:
            declined, res = False, texts[2 * len(steps) - 1]
        else:
            continue  # no way to know what this tool returns
        if not res:
            continue
        per[t["name"]] = n_t + 1
        a = msgs[-1]["tool_calls"][0]["function"]["arguments"]
        pending.append({"request": view["task"], "steps": done + [(last["name"], a, res)], "declined": declined,
                        "messages": msgs + [{"role": "tool", "name": last["name"], "content": res}]})
    if pending:
        JOB.log(f"teacher writes {len(pending)} closing replies (the answer after the tools)")
    closed = _closings(teacher, system, company, pending, words) if pending else []
    for c, reply in closed:
        examples.append({"tools": specs, "messages": c["messages"] + [{"role": "assistant", "content": reply}]})
    with JOB.lock:
        JOB.state["pct"] = 90
    for t in off:  # blocked tools: the right behaviour is to say so and offer what it can do
        try:
            raw = _teacher(teacher, f"Write 6 short, different user messages asking an assistant to: {t.get('description', t['name'])}. Reply with ONLY a JSON array of strings.")
            reqs = [r for r in json.loads(re.search(r"\[.*\]", raw, re.S).group(0)) if isinstance(r, str)][:6]
        except Exception:
            reqs = []
        alt = next((x["name"] for x in tools if x["name"] in ("create_ticket", "ask_human")), None)
        for r in reqs:
            examples.append({"tools": specs, "messages": [{"role": "system", "content": sys_for(r)}, {"role": "user", "content": r},
                                                          {"role": "assistant", "content": f"I can't do that here: {t['name'].replace('_', ' ')} is switched off for this assistant."
                                                           + (f" I can {alt.replace('_', ' ')} so a person can help you." if alt else "")}]})
    qa = 0
    for pk in re.findall(r"\[knowledge pack: ([^\]]+)\]", cfg.get("system_prompt", "")):  # Q&A from attached TRAIN packs
        for pj in glob.glob(os.path.join(forge_dir, "training", "*", "pack.json")):
            meta = _read(pj, {})
            qp = os.path.join(os.path.dirname(pj), "qa.jsonl")
            if meta.get("name") == pk and os.path.isfile(qp):
                with open(qp, encoding="utf-8", errors="replace") as fh:
                    lines = fh.readlines()
                for line in lines:
                    try:
                        r = json.loads(line)
                        examples.append({"messages": [{"role": "system", "content": system}, {"role": "user", "content": r["q"]}, {"role": "assistant", "content": r["a"]}]})
                        qa += 1
                    except (ValueError, KeyError, TypeError):
                        pass
    if len(examples) < 10:
        raise RuntimeError(f"only {len(examples)} usable examples: try another teacher model")
    random.Random(7).shuffle(examples)
    nval = max(2, len(examples) // 10)
    out = os.path.join(data_dir, "train", os.path.basename(slug))
    os.makedirs(out, exist_ok=True)
    for name, rows in (("train.jsonl", examples[nval:]), ("val.jsonl", examples[:nval])):
        with open(os.path.join(out, name), "w", encoding="utf-8") as fh:
            for r in rows:
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")
    meta = dict(slug=slug, at=time.time(), teacher=teacher, train=len(examples) - nval, val=nval, tool_calls=sum(1 for e in examples if e["messages"][-1].get("tool_calls")),
                rule=(f"{first} first" if first_tool else None), chained=chained, looked_up=looked, closings=len(closed),
                declined=sum(1 for c, _ in closed if c["declined"]), prompt=("harness" if exact else "approximate"),
                refusals=sum(1 for e in examples if "switched off" in (e["messages"][-1].get("content") or "")), qa=qa, rejected=rejected, tools=[t["name"] for t in tools])
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=1)
    JOB.log(f"saved {meta['train']} training + {nval} validation examples ({meta['tool_calls']} tool calls"
            + (f", {chained} taught to {first} first" if first_tool else "") + (f", {looked} look up the record first" if looked else "")
            + f", {len(closed)} closing replies, {meta['refusals']} refusals, {qa} Q&A, {rejected} rejected)")
    return meta


def train(data_dir, slug, base, python, hf_home, epochs=2, rank=16, lr=2e-4, ollama_exe=None, models_dir=None, llama_cpp=None):
    d = os.path.join(data_dir, "train", os.path.basename(slug))
    if not os.path.isfile(os.path.join(d, "train.jsonl")):
        raise ValueError("build the training set first")
    if not python or not os.path.isfile(python):
        raise ValueError("training Python not found (Settings → training Python). It needs PyTorch with CUDA, transformers, peft and bitsandbytes.")
    if base not in [b["id"] for b in BASES]:
        raise ValueError("pick one of the listed base models")
    try:  # training needs the whole GPU: ask Ollama to let go of any model it holds (they reload on next use)
        for m in ai._get("/api/ps", 3).get("models", []):
            ai._post("/api/generate", {"model": m["name"], "keep_alive": 0}, timeout=60).close()
            JOB.log(f"unloaded {m['name']} from the GPU")
    except Exception:
        pass  # Ollama isn't running
    run = os.path.join(d, "run-" + time.strftime("%Y%m%d-%H%M%S"))
    os.makedirs(run, exist_ok=True)
    env = dict(os.environ, HF_HOME=hf_home, PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1", HF_HUB_DISABLE_TELEMETRY="1", USE_HUB_KERNELS="NO",
               TMP=os.path.join(os.path.dirname(hf_home), "tmp"), TEMP=os.path.join(os.path.dirname(hf_home), "tmp"))
    cmd = [python, TRAIN_SCRIPT, "--base", base, "--train", os.path.join(d, "train.jsonl"), "--val", os.path.join(d, "val.jsonl"),
           "--out", run, "--epochs", str(int(epochs)), "--rank", str(int(rank)), "--lr", str(float(lr))]
    JOB.log("starting: " + " ".join(os.path.basename(c) if i == 1 else c for i, c in enumerate(cmd[:2])) + f" · base {base} · {epochs} epochs · LoRA r={rank}")
    p = JOB.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, cwd=run, creationflags=0x08000000 if os.name == "nt" else 0)
    final = None
    for raw in p.stdout:
        line = raw.decode("utf-8", "replace").rstrip()
        if line.startswith("@@P "):
            try:
                ev = json.loads(line[4:])
                with JOB.lock:
                    JOB.state["pct"] = ev.get("pct", JOB.state["pct"])
                if ev.get("msg"):
                    JOB.log(ev["msg"])
                if ev.get("final"):
                    final = ev["final"]
            except ValueError:
                pass
        elif line and not re.search(r"it/s\]|s/it\]|\|\s*\d+/\d+", line):  # skip progress-bar noise
            JOB.log(line[:300])
    p.wait()
    p.stdout.close()
    if JOB.stop.is_set():
        raise RuntimeError("cancelled")
    if p.returncode or not final:
        raise RuntimeError(f"training stopped with exit code {p.returncode}: see the log above")
    rec = dict(at=time.time(), base=base, model=model_name(slug), run=run, merged=final.get("merged"), adapter=final.get("adapter"), imported=False,
               epochs=epochs, rank=rank, lr=lr, **{k: final.get(k) for k in ("train_loss", "val_loss", "val_loss_before", "examples", "minutes")})
    _write(os.path.join(d, "trained.json"), rec)
    JOB.log(f"training done in {final.get('minutes')} min · check loss {final.get('val_loss_before')} → {final.get('val_loss')}")
    return import_model(data_dir, slug, python, llama_cpp, ollama_exe)


def model_name(slug):
    return "forge-" + re.sub(r"[^a-z0-9-]", "-", os.path.basename(slug).lower()).strip("-")[:40] + ":lora"


def _write(path, obj):
    with open(path, "w", encoding="utf-8") as fh:
        json.dump(obj, fh, indent=1)


def _latest_run(d):
    """trained.json, or the newest finished run folder when the job that made it never wrote one (a crash, an older Studio)."""
    rec = _read(os.path.join(d, "trained.json"))
    if isinstance(rec, dict) and rec.get("merged"):
        return rec
    for run in sorted(glob.glob(os.path.join(d, "run-*")), reverse=True):
        if os.path.isfile(os.path.join(run, "merged", "config.json")):
            fin = _read(os.path.join(run, "final.json"), {}) or {}
            return dict(fin, at=os.path.getmtime(run), run=run, merged=os.path.join(run, "merged"), adapter=os.path.join(run, "adapter"),
                        model=model_name(os.path.basename(d)), imported=False)
    return None


def _ollama_create(exe, name, modelfile, quant=None):
    cmd = [exe, "create", name, "-f", modelfile] + (["--quantize", quant] if quant else [])
    r = subprocess.run(cmd, capture_output=True, env=dict(os.environ, OLLAMA_HOST="127.0.0.1:11434"), timeout=3600,
                       creationflags=0x08000000 if os.name == "nt" else 0)
    text = re.sub(r"\x1b\[[0-9;?]*[A-Za-z]", "", (r.stdout + r.stderr).decode("utf-8", "replace"))
    lines = [x.strip() for x in re.split(r"[\r\n]+", text) if x.strip() and not re.search(r"\d+%|copying file|[\u2800-\u28ff]", x)]  # progress and spinners
    return r.returncode == 0, " | ".join(lines[-2:])


IMPORT_HELP = ("This Ollama can't import the merged model here (on Windows, Ollama 0.40 imports safetensors only through Apple's MLX). "
               "Point Settings → Fine-tuning → llama.cpp folder at a llama.cpp checkout (it needs convert_hf_to_gguf.py and gguf-py), "
               "then press Import into Ollama: Studio converts the model to GGUF (Q8_0) and imports that.")


def import_model(data_dir, slug, python=None, llama_cpp=None, ollama_exe=None):
    """Put a fine-tune into Ollama. Tries a GGUF conversion with llama.cpp's converter when its folder is set, then Ollama's
    own safetensors import. When neither works the training result is kept (adapter + merged model) and the reason is saved."""
    d = os.path.join(data_dir, "train", os.path.basename(slug))
    rec = _latest_run(d)
    if not rec or not rec.get("merged") or not os.path.isdir(rec["merged"]):
        raise ValueError("fine-tune first: there is no merged model to import")
    exe = ai.ollama_exe({"ollama_exe": ollama_exe} if ollama_exe else None)
    if not exe:
        raise RuntimeError("ollama.exe not found")
    name, run, tried = rec.get("model") or model_name(slug), rec["run"], []
    with JOB.lock:
        JOB.state["pct"] = max(JOB.state.get("pct") or 0, 96)
    conv = os.path.join(llama_cpp, "convert_hf_to_gguf.py") if llama_cpp else ""
    if conv and os.path.isfile(conv):
        if not python or not os.path.isfile(python):
            raise ValueError("training Python not found (Settings → Fine-tuning)")
        gguf = os.path.join(run, "model-q8_0.gguf")
        JOB.log("converting the merged model to GGUF (Q8_0) with llama.cpp…")
        env = dict(os.environ, PYTHONPATH=os.path.join(llama_cpp, "gguf-py"), PYTHONIOENCODING="utf-8", USE_HUB_KERNELS="NO")
        r = subprocess.run([python, conv, rec["merged"], "--outtype", "q8_0", "--outfile", gguf], capture_output=True, env=env, timeout=3600,
                           creationflags=0x08000000 if os.name == "nt" else 0)
        if r.returncode or not os.path.isfile(gguf):
            tried.append("llama.cpp convert: " + " | ".join((r.stdout + r.stderr).decode("utf-8", "replace").strip().splitlines()[-2:]))
        else:
            mf = os.path.join(run, "Modelfile.gguf")
            with open(mf, "w", encoding="utf-8") as fh:
                fh.write(f"FROM {gguf}\nPARAMETER temperature 0.3\n")
            JOB.log(f"importing {os.path.basename(gguf)} into Ollama as {name}…")
            ok, tail = _ollama_create(exe, name, mf)
            if ok:
                return _imported(d, rec, name, "GGUF Q8_0 (llama.cpp)")
            tried.append("ollama create from GGUF: " + tail)
    mf = os.path.join(run, "Modelfile")
    with open(mf, "w", encoding="utf-8") as fh:
        fh.write(f"FROM {rec['merged']}\nPARAMETER temperature 0.3\n")
    for q in ("q4_K_M", "int4"):
        JOB.log(f"importing into Ollama as {name} ({q})…")
        ok, tail = _ollama_create(exe, name, mf, q)
        if ok:
            return _imported(d, rec, name, f"safetensors {q}")
        tried.append(f"ollama create --quantize {q}: {tail}")
        if "MLX" in tail:  # every safetensors import needs MLX on this Ollama: no point trying more types
            break
    rec.update(imported=False, import_error=tried[-3:], import_help=IMPORT_HELP)
    _write(os.path.join(d, "trained.json"), rec)
    JOB.log("trained, but not in Ollama yet: " + (tried[-1] if tried else "no import route"))
    JOB.log(IMPORT_HELP)
    JOB.log(f"the adapter and the merged model are kept in {run}")
    return rec


def _imported(d, rec, name, how):
    rec.update(imported=True, model=name, imported_as=how, import_error=None, import_help=None)
    _write(os.path.join(d, "trained.json"), rec)
    JOB.log(f"done: {name} is in Ollama ({how}). Run the bake-off and the agent tests on it to compare with the others.")
    return rec
