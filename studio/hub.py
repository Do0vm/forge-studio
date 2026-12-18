"""Model library for Forge Studio: find GGUF models on Hugging Face, install them into Ollama, check for updates,
replace one model with another, and see disk use.

* Installs go through Ollama itself (`hf.co/{repo}:{quant}`), so models live in Ollama's models folder and show up in
  the model dropdown like any other local model.
* Downloads run in a queue on the Studio server (they keep going while you use the rest of Studio) and retry after
  network drops: Ollama keeps the partial download and resumes.
* "Update available" is exact when possible: the hash of the model file Ollama holds is compared with the file's
  current hash on Hugging Face (or in the Ollama library). The installed list is read from Ollama's manifest files, so
  checking never needs Ollama running. Studio checks by itself at most every 6 hours, and only while it is open.
* Discover lists trending GGUF models with a size estimate read from the name ("35B-A3B") and whether that fits this PC.
  Network use: huggingface.co, registry.ollama.ai (update checks) and Ollama on 127.0.0.1."""
import ctypes, json, os, re, shutil, subprocess, threading, time, urllib.error, urllib.parse, urllib.request
from . import ai

HF = "https://huggingface.co"
UA = {"User-Agent": "ForgeStudio/0.2 (model library)"}
QUANT_RX = re.compile(r"(?i)(?<![A-Za-z0-9])((?:UD-)?(?:IQ[1-4]_(?:XXS|XS|NL|S|M)|Q[2-8]_K_(?:XL|L|M|S)|Q[2-8]_K|Q[2-8]_[01]|BF16|F16|F32|MXFP4(?:_MOE)?))(?![A-Za-z0-9])")
SPLIT_RX = re.compile(r"-(\d{5})-of-(\d{5})\.gguf$", re.I)
FAMOUS = ["unsloth", "bartowski", "mradermacher", "huihui-ai", "Qwen", "deepseek-ai", "lmstudio-community", "ggml-org", "google", "mistralai", "TheDrummer"]


def _get(url, timeout=20):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


# ------------------------------------------------------------------ system facts
_HW = {}


def hardware():
    if not _HW:
        vram = 0
        try:
            r = subprocess.run(["nvidia-smi", "--query-gpu=memory.total,name", "--format=csv,noheader,nounits"], capture_output=True,
                               text=True, timeout=5, creationflags=0x08000000 if os.name == "nt" else 0)
            first = r.stdout.strip().splitlines()[0].split(",")
            vram, gpu = int(first[0]) / 1024, first[1].strip()
        except Exception:
            gpu = ""
        ram = 0
        if os.name == "nt":
            class MS(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong), ("ullTotalPhys", ctypes.c_ulonglong),
                            ("ullAvailPhys", ctypes.c_ulonglong), ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong), ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]
            m = MS(); m.dwLength = ctypes.sizeof(MS)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(m)):
                ram = m.ullTotalPhys / 2 ** 30
        _HW.update(vram=round(vram, 1), ram=round(ram, 1), gpu=gpu)
    return dict(_HW)


def fit(size_bytes, hw=None):
    """Rough fit for a GGUF of this size on this PC (weights only; long context needs more)."""
    hw = hw or hardware()
    if not size_bytes:
        return "unknown"
    gb = size_bytes / 1e9
    if hw["vram"] and gb <= hw["vram"] - 1.3:
        return "gpu"            # all on the graphics card: fast
    if gb <= (hw["vram"] or 0) + max(0, hw["ram"] - 7):
        return "split"          # part in RAM: works, slower (fine for MoE models)
    return "too_big"


def system(settings=None):
    md = ai.models_dir(settings)
    out = dict(models_dir=md, exists=os.path.isdir(md), **hardware())
    try:
        du = shutil.disk_usage(os.path.splitdrive(md)[0] + "\\" if os.name == "nt" else md)
        out.update(disk_free=du.free, disk_total=du.total)
    except OSError:
        pass
    used = 0
    blobs = os.path.join(md, "blobs")
    if os.path.isdir(blobs):
        with os.scandir(blobs) as it:
            for e in it:
                try:
                    used += e.stat().st_size
                except OSError:
                    pass
    out["models_bytes"] = used
    return out


# ------------------------------------------------------------------ Hugging Face
def search(q="", author="", limit=40):
    params = {"filter": "gguf", "sort": "downloads", "direction": "-1", "limit": str(max(5, min(100, int(limit))))}
    if q:
        params["search"] = q
    if author:
        params["author"] = author
    rows = _get(HF + "/api/models?" + urllib.parse.urlencode(params))
    return [dict(id=m["id"], downloads=m.get("downloads", 0), likes=m.get("likes", 0), updated=m.get("lastModified") or m.get("createdAt", ""),
                 uncensored=bool(re.search(r"(?i)abliterat|uncensor|heretic|josiefied", m["id"])), pipeline=m.get("pipeline_tag", ""))
            for m in rows]


def parse_quant(fname):
    base = os.path.basename(fname)
    m = None
    for m in QUANT_RX.finditer(base[:-5] if base.lower().endswith(".gguf") else base):
        pass
    return m.group(1).upper() if m else None


TAGLESS = re.compile(r"(?i)^Q[345]_K$")  # bare "Q4_K" files: Hugging Face rejects these as Ollama tags


MODEL_LAYER = "application/vnd.ollama.image.model"
MANIFEST = "application/vnd.docker.distribution.manifest.v2+json"
REGISTRY = "https://registry.ollama.ai"


def _manifest(url):
    req = urllib.request.Request(url, headers=dict(UA, Accept=MANIFEST))
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.loads(r.read().decode("utf-8"))


def _model_digest(man):
    d = next((x.get("digest", "") for x in man.get("layers", []) if x.get("mediaType") == MODEL_LAYER), "")
    return d.split(":", 1)[1] if d.startswith("sha256:") else None


def default_digest(rid):
    """sha256 of the GGUF Hugging Face gives Ollama when no tag is asked for (None if unknown)."""
    try:
        return _model_digest(_manifest(f"{HF}/v2/{rid}/manifests/latest"))
    except (OSError, ValueError, AttributeError):
        return None


def registry_digest(name):
    """sha256 of the model file the Ollama library serves today for a name like 'qwen3:8b' (None if unknown)."""
    base, _, tag = name.partition(":")
    ns, _, rep = base.rpartition("/")
    ns, tag = ns or "library", tag or "latest"
    if not all(re.fullmatch(r"[\w.\-]{1,80}", x or "") for x in (ns, rep, tag)):
        return None
    try:
        return _model_digest(_manifest(f"{REGISTRY}/v2/{ns}/{rep}/manifests/{tag}"))
    except (OSError, ValueError, AttributeError):
        return None


PREFER = ["Q4_K_M", "UD-Q4_K_XL", "Q4_K_S", "IQ4_XS", "Q4_K", "IQ4_NL", "Q4_0", "UD-Q3_K_XL", "Q3_K_M", "UD-IQ3_XXS", "IQ3_M",
          "IQ3_XXS", "Q3_K_S", "UD-Q2_K_XL", "Q2_K", "UD-IQ2_M", "IQ2_M", "UD-IQ2_XXS", "IQ2_XXS", "Q5_K_M", "Q5_K_S", "Q6_K", "Q8_0"]


def best_quant(quants, hw=None):
    """The size to install when you just want "the one that fits": Q4_K_M if it fits the graphics card, else the
    best-quality file that fits GPU + RAM with room to spare (MoE models run well that way). None if nothing fits."""
    hw = hw or hardware()
    ok = {q["quant"].upper(): q for q in quants if q.get("ollama") and not q.get("split")}
    room = (hw.get("vram") or 0) + max(0, (hw.get("ram") or 0) - 7) * 0.75
    for want in ("gpu", "split"):
        for name in PREFER:
            q = ok.get(name)
            if q and q.get("fit") == want and (want == "gpu" or q["size"] / 1e9 <= room):
                return q["quant"]
    return None


def repo(rid):
    if not re.fullmatch(r"(?!.*\.\.)[A-Za-z0-9][\w.\-]*/[A-Za-z0-9_][\w.\-]*", rid or ""):
        raise ValueError("repo id looks wrong (owner/name)")
    j = _get(f"{HF}/api/models/{rid}?blobs=true")
    hw, quants, extra = hardware(), {}, []
    for s in j.get("siblings", []):
        n = s["rfilename"]
        if not n.lower().endswith(".gguf"):
            continue
        low = os.path.basename(n).lower()
        if low.startswith(("mmproj", "mtp-", "dflash-", "imatrix")) or "/mtp/" in n.lower() or n.lower().startswith("mtp/"):
            extra.append(low.split("-")[0])
            continue
        qn = parse_quant(n)
        if not qn:
            continue
        q = quants.setdefault(qn, dict(quant=qn, size=0, files=[], sha=None, split=False))
        q["size"] += s.get("size") or (s.get("lfs") or {}).get("size") or 0
        q["files"].append(n)
        if SPLIT_RX.search(n):
            q["split"] = True
        elif not q["sha"]:
            q["sha"] = (s.get("lfs") or {}).get("sha256")
    out = sorted(quants.values(), key=lambda q: q["size"])
    dflt = default_digest(rid) if out and not j.get("gated") else None
    for q in out:
        q["fit"] = fit(q["size"], hw)
        q["default"] = bool(dflt and q["sha"] == dflt)
        if TAGLESS.match(q["quant"]):  # only reachable as the repo's default file (no tag)
            q["ollama"] = f"hf.co/{rid}" if q["default"] else None
        else:
            q["ollama"] = f"hf.co/{rid}:{q['quant']}"
    card = j.get("cardData") or {}
    return dict(id=rid, updated=j.get("lastModified", ""), sha=j.get("sha", ""), gated=bool(j.get("gated")), downloads=j.get("downloads", 0),
                license=card.get("license", ""), base_model=card.get("base_model", ""), pipeline=j.get("pipeline_tag", ""),
                vision="mmproj" in extra, quants=out, hw=hw, best=None if j.get("gated") else best_quant(out, hw),
                uncensored=bool(re.search(r"(?i)abliterat|uncensor|heretic|josiefied", rid)))


def split_name(name):
    """'hf.co/owner/repo:Q4_K_M' -> ('owner/repo', 'Q4_K_M'); other names -> (None, tag)."""
    m = re.match(r"(?i)^(?:hf\.co|huggingface\.co)/([\w.\-]+/[\w.\-]+)(?::([\w.\-]+))?$", name)
    if m:
        return m.group(1), (m.group(2) or "latest")
    return None, name.split(":", 1)[1] if ":" in name else "latest"


def installed(settings=None):
    st = ai.status(settings)
    models, out = st["local"], []
    if not models:  # Ollama is off: read the list from the models folder so you can still see and check them
        models = [dict(name=n, size=v["size"], family="", params="", quant="", modified="", embed=bool(re.search(r"(?i)embed|bge|minilm", n)))
                  for n, v in sorted(local_models(settings).items())]
    for m in models:
        rid, tag = split_name(m["name"])
        out.append(dict(m, repo=rid, tag=tag, source="huggingface" if rid else "ollama library",
                        short=(rid.split("/")[1] if rid else m["name"].split(":")[0]) + (":" + tag if tag != "latest" else ""),
                        uncensored=bool(re.search(r"(?i)abliterat|uncensor|heretic|josiefied", m["name"]))))
    return dict(models=out, ollama=st["ollama"], running=st["running"])


def local_models(settings=None):
    """name -> {digest, size, mtime} for every model in Ollama's models folder, read from its manifest files.
    Works while Ollama is stopped, so update checks never have to start it."""
    base, out = os.path.join(ai.models_dir(settings), "manifests"), {}
    if not os.path.isdir(base):
        return out
    for host in os.listdir(base):
        hp = os.path.join(base, host)
        for root, _dirs, files in os.walk(hp):
            parts = os.path.relpath(root, hp).replace("\\", "/").split("/")
            if len(parts) != 2:
                continue
            ns, rep = parts
            for tag in files:
                p = os.path.join(root, tag)
                try:
                    with open(p, encoding="utf-8") as fh:
                        man = json.load(fh)
                    layers = man.get("layers", [])
                    name = ((rep if ns == "library" else f"{ns}/{rep}") if host == "registry.ollama.ai" else f"{host}/{ns}/{rep}") + ":" + tag
                    out[name] = dict(digest=_model_digest(man), size=sum(l.get("size", 0) for l in layers), mtime=os.path.getmtime(p))
                except (OSError, ValueError, AttributeError, TypeError):
                    continue
    return out


def full_name(name):
    """'hf.co/a/b' -> 'hf.co/a/b:latest' (the name Ollama lists it under)."""
    return name if ":" in name.rsplit("/", 1)[-1] else name + ":latest"


def _lookup(local, name):
    want = full_name(name).lower()
    return next((v for k, v in local.items() if k.lower() == want), None)


def check(names, settings=None):
    """Is a newer file out for each model? Compares the hash of the model file on disk with the one Hugging Face (or the
    Ollama library) serves now. Reads the manifests on disk: Ollama doesn't need to be running."""
    local, res = local_models(settings), {}
    for name in names:
        rid, tag = split_name(name)
        loc = _lookup(local, name) or {}
        try:
            if not rid:
                remote = registry_digest(name)
                if remote and loc.get("digest"):
                    res[name] = dict(state="current" if remote == loc["digest"] else "update", how="file hash, Ollama library")
                else:
                    res[name] = dict(state="error", note="the Ollama library didn't answer" if not remote else "not found on this PC")
                continue
            r = repo(rid)
            q = next((q for q in r["quants"] if q["quant"].lower() == tag.lower()), None)
            if not q and tag == "latest":  # installed without a tag: compare with the file Hugging Face serves by default
                q = next((q for q in r["quants"] if q.get("default")), None)
            if q and q["sha"] and loc.get("digest"):
                res[name] = dict(state="current" if q["sha"] == loc["digest"] else "update", how="file hash, Hugging Face", remote_updated=r["updated"])
            else:
                mod = time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(loc["mtime"])) if loc.get("mtime") else ""
                newer = bool(mod and r["updated"] and r["updated"][:19] > mod)
                res[name] = dict(state="update" if newer else "current", how="dates (hash not available)", remote_updated=r["updated"])
        except urllib.error.HTTPError as e:
            res[name] = dict(state="error", note=f"Hugging Face {e.code}")
        except (OSError, ValueError, KeyError) as e:  # network, odd answers
            res[name] = dict(state="error", note=str(e)[:120])
    return res


# ------------------------------------------------------------------ Discover: what's new and popular, sized for this PC
UNC_RX = re.compile(r"(?i)abliterat|uncensor|heretic|josiefied|obliterat")
CHAT_PIPES = {"", "text-generation", "image-text-to-text", "conversational"}
EMBED_PIPES = {"feature-extraction", "sentence-similarity"}
DISCOVER = {
    "trending": dict(search=[""]),
    "new": dict(search=[""]),            # trending, published in the last 3 weeks
    "gpu": dict(search=[""]),            # trending, fits the graphics card
    "coding": dict(search=["coder"]),
    "deepseek": dict(search=["deepseek"]),
    "uncensored": dict(search=["abliterated", "uncensored"]),
    "vision": dict(search=[""], pipeline_tag="image-text-to-text"),
    "embedding": dict(search=["embedding"], sort="downloads"),
}


def parse_params(name):
    """Parameter count read from a repo name, in billions: 'Qwen4-35B-A3B' -> (35.0, 3.0), 'Qwen3.5-9B' -> (9.0, None),
    'gemma-4-E4B' -> (8.0, None) (E = effective size; the file is about twice that), 'Mixtral-8x7B' -> (56.0, None).
    (None, None) when the name doesn't say."""
    tot = [float(n or 1) * float(b) for n, b in re.findall(r"(?i)(?<![a-z0-9.])(?:(\d+)x)?(\d+(?:\.\d+)?)b(?![a-z0-9])", name)]
    tot += [2 * float(b) for b in re.findall(r"(?i)(?<![a-z0-9.])e(\d+(?:\.\d+)?)b(?![a-z0-9])", name)]
    act = re.findall(r"(?i)(?<![a-z0-9.])a(\d+(?:\.\d+)?)b(?![a-z0-9])", name)
    return (max(tot) if tot else None), (float(act[0]) if act else None)


def _age_days(iso):
    try:
        return (time.time() - time.mktime(time.strptime(iso[:19], "%Y-%m-%dT%H:%M:%S")) + time.timezone) / 86400
    except (ValueError, TypeError):
        return None


def discover(kind="trending", settings=None, limit=48):
    """Popular GGUF models on Hugging Face right now, newest first within each shelf, with an estimated Q4 size and
    whether that fits this PC. kind: trending, new, gpu, coding, deepseek, uncensored, vision, embedding."""
    k = DISCOVER.get(kind) or DISCOVER["trending"]
    rows, seen_ids = [], set()
    for term in k["search"]:
        params = {"filter": "gguf", "sort": k.get("sort", "trendingScore"), "direction": "-1", "limit": "100"}
        if term:
            params["search"] = term
        if k.get("pipeline_tag"):
            params["pipeline_tag"] = k["pipeline_tag"]
        url = HF + "/api/models?" + urllib.parse.urlencode(params) + "".join(
            "&expand%5B%5D=" + e for e in ("downloads", "likes", "createdAt", "lastModified", "pipeline_tag", "trendingScore"))
        for m in _get(url):
            if m.get("id") and m["id"] not in seen_ids:
                seen_ids.add(m["id"])
                rows.append(m)
    rows.sort(key=lambda m: -(m.get("trendingScore") or 0) if k.get("sort", "trendingScore") == "trendingScore" else -(m.get("downloads") or 0))
    hw, have = hardware(), {n.split(":")[0].lower() for n in local_models(settings)}
    out = []
    for m in rows:
        pipe, rid = m.get("pipeline_tag") or "", m["id"]
        embed = pipe in EMBED_PIPES or "embed" in rid.lower()
        if kind == "embedding" and not embed:
            continue
        if kind != "embedding" and (pipe not in CHAT_PIPES or embed):
            continue  # image, audio, speech models: Ollama can't chat with them
        name = rid.split("/", 1)[-1]
        total, active = parse_params(name)
        est = int(total * 0.6e9) if total else None  # bytes at Q4_K_M (about 4.85 bits a weight)
        age = _age_days(m.get("createdAt", ""))
        it = dict(id=rid, author=rid.split("/")[0], name=name, params=total, active=active, est=est, fit=fit(est, hw) if est else "unknown",
                  downloads=m.get("downloads", 0), likes=m.get("likes", 0), created=(m.get("createdAt") or "")[:10],
                  trending=m.get("trendingScore") or 0, pipeline=pipe, vision=pipe == "image-text-to-text", embed=embed,
                  uncensored=bool(UNC_RX.search(rid)), coder=bool(re.search(r"(?i)coder|codestral|devstral", name)),
                  new=age is not None and age <= 21, installed=("hf.co/" + rid).lower() in have)
        if (kind == "gpu" and it["fit"] != "gpu") or (kind == "new" and not it["new"]):
            continue
        out.append(it)
    return out[:limit]


# ------------------------------------------------------------------ update watcher
class Updates:
    """Checks every installed model for a newer file, at most every 6 hours and only while Studio is open (the page asks
    for the result; nothing runs while Studio is closed). The last result lives in updates.json, so reopening Studio
    shows it at once. It also notes which trending models (that fit this PC) are new since you last looked."""
    EVERY = 6 * 3600
    RETRY = 30 * 60  # after a check that found no network

    def __init__(self):
        self.lock, self.busy, self.path = threading.Lock(), False, None

    def _read(self):
        try:
            with open(self.path, encoding="utf-8") as fh:
                j = json.load(fh)
            return j if isinstance(j, dict) else {}
        except (OSError, ValueError, TypeError):
            return {}

    def _write(self, st):
        tmp = self.path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(st, fh, indent=1)
        os.replace(tmp, self.path)

    def get(self, data_dir, settings=None, force=False):
        self.path = os.path.join(data_dir, "updates.json")
        with self.lock:
            st = self._read()
            if (force or time.time() >= st.get("next_at", 0)) and not self.busy:
                self.busy = True
                threading.Thread(target=self._run, args=(dict(settings or {}),), daemon=True).start()
        names = set(local_models(settings))
        res = {n: r for n, r in st.get("results", {}).items() if n in names}
        seen = set(st.get("seen", []))
        return dict(checked_at=st.get("checked_at", 0), next_at=st.get("next_at", 0), checking=self.busy, every=self.EVERY, results=res, error=st.get("error", ""),
                    models=len(names), updates=sorted(n for n, r in res.items() if r.get("state") == "update"),
                    new_models=[i for i in st.get("trend", []) if i not in seen])

    def _run(self, settings):
        try:
            res = check(sorted(local_models(settings)), settings)
            trend, err = None, ""
            try:
                trend = [m["id"] for m in discover("trending", settings, limit=100) if m["fit"] in ("gpu", "split")][:30]
            except (OSError, ValueError, KeyError) as e:
                err = "trending list: " + str(e)[:100]
            with self.lock:
                st = self._read()
                old = st.get("results", {})
                for n, r in res.items():  # a failed check keeps the last good answer
                    if r.get("state") == "error" and old.get(n, {}).get("state") in ("update", "current"):
                        res[n] = dict(old[n], stale=True, note=r.get("note", ""))
                offline = bool(res) and all(r.get("state") == "error" or r.get("stale") for r in res.values())
                if trend is not None:
                    st.setdefault("seen", trend)  # first run: nothing counts as new yet
                    st["trend"] = trend
                now = time.time()
                st.update(checked_at=now, next_at=now + (self.RETRY if offline else self.EVERY), results=res,
                          error=err or ("no network: will try again in 30 minutes" if offline else ""))
                self._write(st)
        except (OSError, ValueError, KeyError, TypeError) as e:
            with self.lock:
                st = self._read()
                st.update(next_at=time.time() + self.RETRY, error=str(e)[:200])
                self._write(st)
        finally:
            self.busy = False

    def mark(self, name, removed=None):
        """After an install / update / replace: that model is current now."""
        if not self.path:
            return
        with self.lock:
            st = self._read()
            res = st.setdefault("results", {})
            n = full_name(name)
            res[n] = dict(res.get(n, {}), state="current", how="just downloaded", stale=False)
            if removed:
                res.pop(full_name(removed), None)
            self._write(st)

    def seen(self, ids):
        if not self.path:
            return {"ok": False}
        with self.lock:
            st = self._read()
            st["seen"] = sorted(set(st.get("seen", [])) | {str(i)[:200] for i in ids})[-600:]
            self._write(st)
        return {"ok": True}


UPDATES = Updates()


# ------------------------------------------------------------------ download queue
class Jobs:
    def __init__(self):
        self.items, self.lock, self.wake = [], threading.Lock(), threading.Event()
        self.worker = None
        self.settings = {}
        self.on_done = None  # callback(job) e.g. switch the chat model after a replace

    def list(self):
        with self.lock:
            return [{k: v for k, v in j.items() if k != "cancel"} for j in self.items[-40:]]

    def add(self, kind, name, old=None, settings=None):
        if not re.fullmatch(r"[\w.\-/:]{2,160}", name or ""):
            raise ValueError("model name looks wrong")
        if kind not in ("install", "update", "replace"):
            raise ValueError("unknown job")
        if kind == "replace" and not old:
            raise ValueError("replace needs the model to replace")
        with self.lock:
            if any(j["name"] == name and j["state"] in ("queued", "running") for j in self.items):
                raise ValueError(name + " is already in the queue")
            j = dict(id=f"j{int(time.time() * 1000) % 10 ** 9}", kind=kind, name=name, old=old, state="queued", status="waiting",
                     done=0, total=0, pct=0, attempts=0, error="", started=None, ended=None, cancel=threading.Event())
            self.items.append(j)
        self.settings = settings or self.settings
        if not self.worker or not self.worker.is_alive():
            self.worker = threading.Thread(target=self._run, daemon=True)
            self.worker.start()
        self.wake.set()
        return {k: v for k, v in j.items() if k != "cancel"}

    def cancel(self, jid):
        with self.lock:
            for j in self.items:
                if j["id"] == jid and j["state"] in ("queued", "running"):
                    j["cancel"].set()
                    if j["state"] == "queued":
                        j["state"], j["status"] = "cancelled", "cancelled"
                    return {"ok": True}
        return {"ok": False}

    def clear(self):
        with self.lock:
            self.items = [j for j in self.items if j["state"] in ("queued", "running")]
        return {"ok": True}

    def _next(self):
        with self.lock:
            return next((j for j in self.items if j["state"] == "queued"), None)

    def _run(self):
        while True:
            j = self._next()
            if not j:
                self.wake.clear()
                if not self.wake.wait(60):
                    return
                continue
            j["state"], j["started"] = "running", time.time()
            try:
                self._pull(j)
                if j["cancel"].is_set():
                    j["state"], j["status"] = "cancelled", "cancelled (partial download kept by Ollama; installing again resumes it)"
                else:
                    if j["kind"] == "replace" and j["old"] and j["old"] != j["name"]:
                        j["status"] = "removing " + j["old"]
                        ai.delete(j["old"])
                    j["state"], j["status"], j["pct"] = "done", "installed", 100
                    if self.on_done:
                        self.on_done(j)
            except Exception as e:
                j["state"], j["error"], j["status"] = "failed", str(e)[:300], "failed"
            j["ended"] = time.time()

    def _pull(self, j):
        for attempt in range(1, 9):
            j["attempts"] = attempt
            try:
                with ai._post("/api/pull", {"model": j["name"], "stream": True}, timeout=120) as r:
                    for raw in r:
                        if j["cancel"].is_set():
                            return
                        if not raw.strip():
                            continue
                        ev = json.loads(raw)
                        if ev.get("error"):
                            raise RuntimeError(ev["error"])
                        j["status"] = ev.get("status", "")[:80]
                        if ev.get("total"):
                            j["total"], j["done"] = ev["total"], ev.get("completed", 0) or 0
                            j["pct"] = round(100 * j["done"] / j["total"], 1)
                        if ev.get("status") == "success":
                            return
                return
            except RuntimeError as e:
                msg = str(e).lower()
                if any(k in msg for k in ("not found", "does not exist", "unauthorized", "invalid", "file does not exist", "no such")):
                    raise
                err = e
            except urllib.error.HTTPError as e:
                raise RuntimeError(f"Ollama {e.code}: {e.read().decode('utf-8', 'replace')[:200]}")
            except OSError as e:  # dropped connection / Ollama not running
                if attempt == 1 and "refused" in str(e).lower():
                    raise RuntimeError("Ollama isn't running: start it in MODELS first")
                err = e
            j["status"] = f"network hiccup, retry {attempt}/8 in {min(90, 10 * attempt)} s ({str(err)[:60]})"
            if j["cancel"].wait(min(90, 10 * attempt)):
                return
        raise RuntimeError("gave up after 8 tries: " + str(err)[:200])


JOBS = Jobs()
