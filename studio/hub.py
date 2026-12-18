"""Model library for Forge Studio: find GGUF models on Hugging Face, install them into Ollama, check for updates,
replace one model with another, and see disk use.

* Installs go through Ollama itself (`hf.co/{repo}:{quant}`), so models live in Ollama's models folder and show up in
  the model dropdown like any other local model.
* Downloads run in a queue on the Studio server (they keep going while you use the rest of Studio) and retry after
  network drops: Ollama keeps the partial download and resumes.
* "Update available" is exact when possible: the hash of the GGUF file Ollama holds is compared with the file's
  current hash on Hugging Face. Network use: huggingface.co (search, file lists, downloads) and Ollama on 127.0.0.1."""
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


def default_digest(rid):
    """sha256 of the GGUF Hugging Face gives Ollama when no tag is asked for (None if unknown)."""
    try:
        req = urllib.request.Request(f"{HF}/v2/{rid}/manifests/latest",
                                     headers=dict(UA, Accept="application/vnd.docker.distribution.manifest.v2+json"))
        with urllib.request.urlopen(req, timeout=15) as r:
            j = json.loads(r.read().decode("utf-8"))
        d = next((x.get("digest", "") for x in j.get("layers", []) if x.get("mediaType") == "application/vnd.ollama.image.model"), "")
        return d.split(":", 1)[1] if d.startswith("sha256:") else None
    except (OSError, ValueError, AttributeError):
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
                vision="mmproj" in extra, quants=out, hw=hw,
                uncensored=bool(re.search(r"(?i)abliterat|uncensor|heretic|josiefied", rid)))


def split_name(name):
    """'hf.co/owner/repo:Q4_K_M' -> ('owner/repo', 'Q4_K_M'); other names -> (None, tag)."""
    m = re.match(r"(?i)^(?:hf\.co|huggingface\.co)/([\w.\-]+/[\w.\-]+)(?::([\w.\-]+))?$", name)
    if m:
        return m.group(1), (m.group(2) or "latest")
    return None, name.split(":", 1)[1] if ":" in name else "latest"


def installed(settings=None):
    st = ai.status(settings)
    out = []
    for m in st["local"]:
        rid, tag = split_name(m["name"])
        out.append(dict(m, repo=rid, tag=tag, source="huggingface" if rid else "ollama library",
                        short=(rid.split("/")[1] if rid else m["name"].split(":")[0]) + (":" + tag if tag != "latest" else ""),
                        uncensored=bool(re.search(r"(?i)abliterat|uncensor|heretic|josiefied", m["name"]))))
    return dict(models=out, ollama=st["ollama"], running=st["running"])


def _local_digest(md, name):
    """sha256 of the GGUF layer Ollama holds for this model (from its manifest file), or None."""
    rid, tag = split_name(name)
    if not rid:
        return None
    base = os.path.join(md, "manifests", "hf.co", *rid.split("/"))
    if not os.path.isdir(base):
        return None
    for f in os.listdir(base):
        if f.lower() == tag.lower():
            try:
                with open(os.path.join(base, f), encoding="utf-8") as fh:
                    man = json.load(fh)
                for l in man.get("layers", []):
                    if l.get("mediaType") == "application/vnd.ollama.image.model":
                        return l["digest"].split(":", 1)[1]
            except (OSError, ValueError, KeyError):
                return None
    return None


def check(names, settings=None):
    md, res = ai.models_dir(settings), {}
    inst = {m["name"]: m for m in installed(settings)["models"]}
    for name in names:
        rid, tag = split_name(name)
        if not rid:
            res[name] = dict(state="n/a", note="Ollama-library model: press Update to re-pull the latest")
            continue
        try:
            r = repo(rid)
            q = next((q for q in r["quants"] if q["quant"].lower() == tag.lower()), None)
            if not q and tag == "latest":  # installed without a tag: compare with the file Hugging Face serves by default
                q = next((q for q in r["quants"] if q.get("default")), None)
            local = _local_digest(md, name)
            if q and q["sha"] and local:
                same = q["sha"] == local
                res[name] = dict(state="current" if same else "update", how="file hash", remote_updated=r["updated"])
            else:
                mod = (inst.get(name) or {}).get("modified", "")
                newer = bool(mod and r["updated"] and r["updated"][:19] > mod[:19])
                res[name] = dict(state="update" if newer else "current", how="dates (hash not available)", remote_updated=r["updated"])
        except urllib.error.HTTPError as e:
            res[name] = dict(state="error", note=f"Hugging Face {e.code}")
        except Exception as e:  # network
            res[name] = dict(state="error", note=str(e)[:120])
    return res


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
