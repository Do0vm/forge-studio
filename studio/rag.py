"""Codebase search for the AI chat (RAG): find the code that matters for a question, across the whole workspace.

* Chunks follow the code: one chunk per function/class (from the same parser as the node graph), plus ~60-line windows
  for everything else. Secret files are never indexed, and secret-looking text is redacted before it is stored.
* Keyword search (BM25 over identifiers split into words) always works. When Ollama is running and an embedding model
  is installed (nomic-embed-text, Qwen3-Embedding...), chunks also get vectors and results blend both (reciprocal
  rank fusion). Re-indexing only re-reads files that changed.
* The index lives in Studio's data folder, one file per workspace. It never leaves this PC."""
import array, base64, hashlib, json, math, os, re, threading, time, urllib.request

from . import analyze

WIN, STEP, MAX_CHARS = 60, 50, 1800
EMBED_PREF = ("nomic-embed-text", "qwen3-embedding", "mxbai-embed", "bge-m3", "snowflake-arctic-embed", "embeddinggemma", "all-minilm")
TOKEN = re.compile(r"[A-Za-z_][A-Za-z0-9_]*|\d+")
STOP = set("the a an and or of to in is it for on with as by be this that from at are was not if else return def class import self none true false "
           "const let var function new null undefined".split())
_MEM, _LOCK = {}, threading.Lock()


def words(text):
    out = []
    for t in TOKEN.findall(text):
        low = t.lower()
        parts = [p.lower() for p in re.findall(r"[A-Z]+(?=[A-Z][a-z]|\d|\b)|[A-Z]?[a-z]+|\d+", t) if p] if not t.isdigit() else [t]
        for w in {low, *parts}:
            if len(w) > 1 and w not in STOP:
                out.append(stem(w))
    return out


def stem(w):
    """Very light English stemming so 'saving', 'saves', 'saved' and 'save' meet (code identifiers stay readable)."""
    if len(w) > 5 and w.endswith("ing"):
        w = w[:-3]
    elif len(w) > 4 and w.endswith(("ed", "es")):
        w = w[:-2]
    elif len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
        w = w[:-1]
    if len(w) > 3 and w.endswith("e"):
        w = w[:-1]
    return w


def _chunks(rel, text, syms, redact):
    lines = text.split("\n")
    out, covered = [], set()
    for s in sorted(syms, key=lambda s: s["line"]):
        if s["kind"] == "method" and any(o["kind"] == "class" and o["line"] <= s["line"] <= o["end"] and o["loc"] <= 120 for o in syms):
            continue  # small classes are indexed whole
        a, b = s["line"], min(s["end"], s["line"] + 160)
        body = "\n".join(lines[a - 1:b])
        out.append(dict(file=rel, start=a, end=b, name=s["qual"], kind=s["kind"], text=redact(body)[:MAX_CHARS]))
        covered.update(range(a, b + 1))
    i = 1
    while i <= len(lines):
        j = min(len(lines), i + WIN - 1)
        free = [k for k in range(i, j + 1) if k not in covered]
        if len(free) > 8:
            body = "\n".join(lines[i - 1:j])
            if body.strip():
                out.append(dict(file=rel, start=i, end=j, name="", kind="lines", text=redact(body)[:MAX_CHARS]))
        i += STEP
    return out


# ------------------------------------------------------------------ embeddings (Ollama, local)
def _ollama(path, body=None, timeout=120):
    from .ai import OLLAMA
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(OLLAMA + path, data=data, headers={"Content-Type": "application/json"} if data else {})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def embed_model(preferred=None):
    """An installed embedding model, or None (Ollama off / none installed)."""
    try:
        names = [m["name"] for m in _ollama("/api/tags", timeout=2.5).get("models", [])]
    except Exception:
        return None
    if preferred and preferred in names:
        return preferred
    for p in EMBED_PREF:
        for n in names:
            if p in n.lower():
                return n
    return None


def embed(model, texts):
    out = []
    for i in range(0, len(texts), 16):
        r = _ollama("/api/embed", {"model": model, "input": [t[:6000] for t in texts[i:i + 16]], "truncate": True, "keep_alive": "2m"}, timeout=300)
        out += r["embeddings"]
    return out


def _pack(v):
    n = math.sqrt(sum(x * x for x in v)) or 1.0
    return base64.b64encode(array.array("f", [x / n for x in v]).tobytes()).decode()


def _unpack(s):
    a = array.array("f")
    a.frombytes(base64.b64decode(s))
    return a


# ------------------------------------------------------------------ index
def _file(data_dir, root):
    d = os.path.join(data_dir, "index")
    os.makedirs(d, exist_ok=True)
    return os.path.join(d, hashlib.sha1(os.path.normcase(os.path.realpath(root)).encode()).hexdigest()[:16] + ".json")


def load(data_dir, root):
    p = _file(data_dir, root)
    with _LOCK:
        m = _MEM.get(p)
        if m and m.get("_mtime") == (os.path.getmtime(p) if os.path.exists(p) else None):
            return m
    try:
        with open(p, encoding="utf-8") as fh:
            ix = json.load(fh)
    except (OSError, ValueError):
        return None
    _prep(ix)
    ix["_mtime"] = os.path.getmtime(p)
    with _LOCK:
        _MEM[p] = ix
    return ix


def _prep(ix):
    """Build the BM25 tables in memory (not stored)."""
    df, lens, tfs = {}, [], []
    for c in ix["chunks"]:
        tf = {}
        for w in words((c["name"] + " ") * 3 + c["file"] + " " + c["text"]):  # a match in the function's name counts most
            tf[w] = tf.get(w, 0) + 1
        tfs.append(tf)
        lens.append(sum(tf.values()))
        for w in tf:
            df[w] = df.get(w, 0) + 1
    ix["_df"], ix["_tf"], ix["_len"] = df, tfs, lens
    ix["_avg"] = (sum(lens) / len(lens)) if lens else 1.0
    ix["_vec"] = [_unpack(c["v"]) if c.get("v") else None for c in ix["chunks"]]


def build(data_dir, root, redact, secret_file, emit=lambda s: None, use_embeddings=True, preferred=None):
    root = os.path.realpath(root)
    old = load(data_dir, root) or {"chunks": [], "files": {}, "model": None}
    model = embed_model(preferred) if use_embeddings else None
    g = analyze.analyze(root)
    syms = {}
    for s in g["symbols"]:
        syms.setdefault(s["file"], []).append(s)
    keep_vec = model and model == old.get("model")
    by_file = {}
    for c in old["chunks"]:
        by_file.setdefault(c["file"], []).append(c)
    chunks, files, fresh = [], {}, 0
    for f in g["files"]:
        rel = f["path"]
        p = os.path.join(root, rel)
        if secret_file(p) or not f["loc"]:
            continue
        try:
            st = os.stat(p)
        except OSError:
            continue
        sig = [int(st.st_mtime), st.st_size]
        files[rel] = sig
        if old["files"].get(rel) == sig and rel in by_file:
            cs = by_file[rel]
            if not keep_vec:
                cs = [dict(c, v=None) for c in cs]
            chunks += cs
            continue
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                text = fh.read(1_500_000)
        except OSError:
            continue
        chunks += [dict(c, v=None) for c in _chunks(rel, text, syms.get(rel, []), redact)]
        fresh += 1
    emit(f"{len(files)} files, {len(chunks)} chunks ({fresh} files re-read)")
    if model:
        todo = [i for i, c in enumerate(chunks) if not c.get("v")]
        emit(f"embedding {len(todo)} chunks with {model} (local, Ollama)…")
        t0 = time.time()
        for k in range(0, len(todo), 64):
            part = todo[k:k + 64]
            vecs = embed(model, [f"{chunks[i]['file']} {chunks[i]['name']}\n{chunks[i]['text']}" for i in part])
            for i, v in zip(part, vecs):
                chunks[i]["v"] = _pack(v)
            emit(f"  {min(k + 64, len(todo))}/{len(todo)} · {time.time() - t0:.0f} s")
    else:
        emit("keyword index only (start Ollama with an embedding model such as nomic-embed-text for meaning-based search)")
    for i, c in enumerate(chunks):
        c["id"] = i
    ix = dict(root=root, built=time.time(), model=model, files=files, chunks=chunks, vectors=bool(model))
    p = _file(data_dir, root)
    with open(p + ".tmp", "w", encoding="utf-8") as fh:
        json.dump(ix, fh)
    os.replace(p + ".tmp", p)
    _prep(ix)
    ix["_mtime"] = os.path.getmtime(p)
    with _LOCK:
        _MEM[p] = ix
    return info(ix)


def info(ix):
    if not ix:
        return {"indexed": False}
    return {"indexed": True, "built": ix["built"], "files": len(ix["files"]), "chunks": len(ix["chunks"]), "model": ix.get("model"),
            "vectors": bool(ix.get("vectors"))}


def search(ix, q, k=8):
    """-> [{file, start, end, name, kind, text, score, why}] best first."""
    if not ix or not ix["chunks"] or not q.strip():
        return []
    qw = words(q)
    N, avg = len(ix["chunks"]), ix["_avg"]
    bm = []
    for i, tf in enumerate(ix["_tf"]):
        s = 0.0
        for w in qw:
            f = tf.get(w)
            if f:
                idf = math.log(1 + (N - ix["_df"][w] + 0.5) / (ix["_df"][w] + 0.5))
                s += idf * f * 2.2 / (f + 1.2 * (0.25 + 0.75 * ix["_len"][i] / avg))
        if s > 0:
            bm.append((s, i))
    bm.sort(reverse=True)
    ranks = {i: r for r, (_, i) in enumerate(bm[:200])}
    vr = {}
    if ix.get("vectors") and ix.get("model"):
        try:
            qv = _unpack(_pack(embed(ix["model"], [q])[0]))
            sims = [(sum(a * b for a, b in zip(qv, v)), i) for i, v in enumerate(ix["_vec"]) if v is not None]
            sims.sort(reverse=True)
            vr = {i: r for r, (_, i) in enumerate(sims[:200])}
        except Exception:
            vr = {}
    score = {}
    for i, r in ranks.items():
        score[i] = score.get(i, 0) + 1 / (60 + r)
    for i, r in vr.items():
        score[i] = score.get(i, 0) + 1 / (60 + r)
    best = sorted(score.items(), key=lambda x: -x[1])
    out, per_file = [], {}
    for i, s in best:
        c = ix["chunks"][i]
        if per_file.get(c["file"], 0) >= 3:
            continue
        per_file[c["file"]] = per_file.get(c["file"], 0) + 1
        why = "keyword+meaning" if i in ranks and i in vr else "meaning" if i in vr else "keyword"
        out.append(dict(file=c["file"], start=c["start"], end=c["end"], name=c["name"], kind=c["kind"], text=c["text"], score=round(s, 4), why=why))
        if len(out) >= k:
            break
    return out
