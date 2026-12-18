"""QA & readiness scan for Forge Studio: what a project still needs before it ships.

Reads the workspace (read-only) and scores it per discipline: security, UI/accessibility, system design,
stability/debugging, testing, docs, dependencies and performance. Each finding has a file and line you can jump to.
These are static heuristics (pattern checks + the architecture graph), not a pen test or a test run: they point at
places to look, and say so."""
import json, os, re, time
from . import analyze

CATS = [
    ("security", "CYBERSECURITY", "Secrets, injection, unsafe deserialising, open listeners"),
    ("ui", "UI / ACCESSIBILITY", "Labels, alt text, language, inline handlers"),
    ("design", "SYSTEM DESIGN", "Import cycles, hubs, huge files, deep layering"),
    ("stability", "STABILITY / DEBUG", "Syntax errors, swallowed errors, leftovers"),
    ("testing", "TESTING", "Tests present, ratio to code, CI"),
    ("docs", "DOCUMENTATION", "README, docstrings, comments on big functions"),
    ("deps", "DEPENDENCIES", "Pinned versions, lockfiles, licence"),
    ("perf", "PERFORMANCE", "Hot loops, sync I/O in handlers, very complex functions"),
]
W = {"high": 14, "med": 6, "low": 2}

# --- pattern rules: (cat, severity, regex, languages or None, message, fix hint)
RULES = [
    ("security", "high", r"""(?i)(?:api[_-]?key|secret|passw(?:or)?d|token)\s*[:=]\s*['"][^'"\s]{8,}['"]""", None,
     "Hard-coded secret-looking value", "Move it to an environment variable or a secrets file that is git-ignored."),
    ("security", "high", r"-----BEGIN [A-Z ]*PRIVATE KEY-----", None, "Private key in source", "Delete it from the repo and rotate the key."),
    ("security", "high", r"(?<![\w.])eval\s*\(", ("python", "javascript", "typescript"), "eval() runs arbitrary code",
     "Parse the data instead (json.loads / JSON.parse) or use a lookup table."),
    ("security", "high", r"(?<![\w.])exec\s*\(", ("python",), "exec() runs arbitrary code", "Avoid exec; call the function you need directly."),
    ("security", "high", r"shell\s*=\s*True", ("python",), "subprocess with shell=True", "Pass an argument list and shell=False so input can't inject commands."),
    ("security", "high", r"\bos\.system\s*\(", ("python",), "os.system runs a shell", "Use subprocess.run([...]) with an argument list."),
    ("security", "high", r"\bpickle\.loads?\s*\(", ("python",), "pickle.load on data can run code", "Only unpickle data you created; prefer JSON."),
    ("security", "med", r"\byaml\.load\s*\((?![^)]*Loader\s*=\s*yaml\.SafeLoader)", ("python",), "yaml.load without SafeLoader", "Use yaml.safe_load."),
    ("security", "med", r"""(?i)(?:execute|query)\s*\(\s*(?:f['"]|['"][^'"]*['"]\s*%|['"][^'"]*['"]\s*\+)""", ("python", "javascript", "typescript"),
     "SQL built from strings", "Use parameterised queries (placeholders), never string formatting."),
    ("security", "low", r"\.innerHTML\s*[+]?=(?!\s*['\"`]\s*['\"`;])", ("javascript", "typescript"), "innerHTML with values that aren't escaped (XSS risk)",
     "Check where each ${...} value comes from: escape anything a user, file or model could control (esc()), or use textContent."),
    ("security", "med", r"""(?:bind|listen|host)\s*[=(:]\s*\(?\s*['"]0\.0\.0\.0['"]""", ("python", "javascript", "typescript"),
     "Server listens on every network interface", "Bind 127.0.0.1 unless other machines must connect; then add auth."),
    ("security", "med", r"verify\s*=\s*False|rejectUnauthorized\s*:\s*false", ("python", "javascript", "typescript"),
     "TLS certificate checks switched off", "Keep verification on; fix the certificate instead."),
    ("security", "low", r"""['"]http://(?!127\.0\.0\.1|localhost|0\.0\.0\.0|\[::1\]|www\.w3\.org|schemas\.)[a-z0-9.-]+""", ("python", "javascript", "typescript"),
     "Plain http:// URL (not encrypted)", "Use https:// for anything off this machine."),
    ("security", "low", r"\bmd5\s*\(|hashlib\.md5|\bsha1\s*\(|hashlib\.sha1", ("python", "javascript", "typescript"),
     "Weak hash (md5/sha1)", "Fine for checksums; for passwords or signatures use sha256 / bcrypt / argon2."),
    ("stability", "med", r"^\s*except\s*:\s*$", ("python",), "Bare except: hides every error", "Catch the specific exception and log it."),
    ("stability", "low", r"^\s*except\s+Exception\s*(?:as\s+\w+)?\s*:\s*\n\s*pass\b", ("python",), "Exception swallowed with pass",
     "Log it, or catch something narrower."),
    ("stability", "low", r"catch\s*\(\s*\w*\s*\)\s*\{\s*\}", ("javascript", "typescript"), "Empty catch block", "Handle or log the error."),
    ("stability", "low", r"\b(?:TODO|FIXME|HACK|XXX)\b", None, "Left-over TODO/FIXME", "Finish it or open an issue."),
    ("stability", "low", r"^\s*(?:debugger;|breakpoint\(\)|import pdb|pdb\.set_trace\(\))", ("python", "javascript", "typescript"),
     "Debugger statement left in", "Remove before shipping."),
    ("stability", "low", r"^\s*console\.log\(", ("javascript", "typescript"), "console.log left in", "Remove, or route through a logger you can switch off."),
    ("stability", "med", r"\brequests\.(?:get|post|put|patch|delete|head)\((?![^)]*timeout)", ("python",), "HTTP call without a timeout (can hang forever)",
     "Pass timeout=… seconds."),
    ("stability", "low", r"\burlopen\((?![^)\n]*timeout)[^)\n]*\)", ("python",), "urlopen without a timeout", "Pass timeout=… seconds."),
    ("perf", "low", r"for\s*\([^)]*\)\s*\{?[^}\n]*\bawait\b|for\s+\w+\s+of\s+[^)]+\)\s*\{?\s*await\b", ("javascript", "typescript"),
     "await inside a loop (runs one at a time)", "If the calls are independent, use Promise.all."),
    ("perf", "low", r"JSON\.parse\(\s*JSON\.stringify\(", ("javascript", "typescript"), "Deep copy via JSON round-trip", "Use structuredClone() (faster, keeps more types)."),
    ("perf", "low", r"setInterval\([^,]+,\s*(?:[1-9]\d?|0)\s*\)", ("javascript", "typescript"), "Very fast setInterval (under 100 ms)", "Use requestAnimationFrame or a slower interval."),
    ("perf", "low", r"for\s+\w+\s+in\s+range\(\s*len\(", ("python",), "range(len(...)) loop", "Iterate directly or use enumerate()."),
    ("ui", "med", r"<img(?![^>]*\balt=)[^>]*>", ("html",), "Image without alt text", "Add alt=\"…\" (empty alt=\"\" for decoration)."),
    ("ui", "low", r"\son(?:click|change|submit|load|input)\s*=", ("html",), "Inline event handler", "Bind events in JS: keeps a strict CSP possible."),
    ("ui", "low", r"<button(?![^>]*\b(?:aria-label|title)=)[^>]*>\s*(?:<svg|<i\b|<img|&#|[^\w\s<]{1,2}\s*</button>)", ("html",),
     "Icon-only button without a label", "Add aria-label so screen readers can name it."),
    ("ui", "low", r"""<input(?![^>]*\b(?:aria-label|id|type=['"]?(?:hidden|submit|button)))[^>]*>""", ("html",),
     "Input without a label hook", "Give it an id with a <label for>, or aria-label."),
    ("ui", "low", r"outline\s*:\s*(?:none|0)\b", ("css",), "Focus outline removed", "Keep a visible focus style for keyboard users."),
    ("perf", "low", r"\btime\.sleep\s*\(\s*(?:[1-9]\d*(?:\.\d+)?)\s*\)", ("python",), "Long blocking sleep", "Use events or async waits in servers and UIs."),
    ("perf", "low", r"readFileSync|execSync", ("javascript", "typescript"), "Synchronous I/O call", "Use the async version in request handlers."),
]
COMPILED = [(c, s, re.compile(rx, re.M), langs, m, fix) for c, s, rx, langs, m, fix in RULES]
# rules about code (not about string contents): a hit inside a string literal or a comment doesn't count
CODE_RULES = {"eval() runs arbitrary code", "exec() runs arbitrary code", "subprocess with shell=True", "os.system runs a shell",
              "pickle.load on data can run code", "yaml.load without SafeLoader", "Weak hash (md5/sha1)", "Long blocking sleep",
              "Synchronous I/O call", "HTTP call without a timeout (can hang forever)", "urlopen without a timeout"}
ESCAPERS = ("esc(", "escape(", "escapeHtml(", "sanitize(", "DOMPurify", "encodeURIComponent(")


def _in_string_or_comment(line, col, lang):
    pre = re.sub(r"\\.", "", line[:col])
    if lang == "python" and "#" in pre.split('"')[0].split("'")[0]:
        return True
    if lang in ("javascript", "typescript") and "//" in pre.replace("://", ""):
        return True
    return pre.count('"') % 2 == 1 or pre.count("'") % 2 == 1 or (lang != "python" and pre.count("`") % 2 == 1)


def _unescaped_html(line, after):
    """innerHTML = ...: risky when ${...} values (or + concatenation) are not all passed through an escaper."""
    rhs = line[after:]
    holes = rhs.count("${")
    if holes:
        return sum(rhs.count(e) for e in ESCAPERS) < holes and not re.search(r"\$\{\s*(?:\d|[\w.]+\.(?:length|toFixed\(|size)|i\b|n\b)", rhs)
    return bool(re.search(r"\+\s*[A-Za-z_$]", rhs)) and not any(e in rhs for e in ESCAPERS)
SKIP_RULE_FILES = re.compile(r"(^|/)(tests?|spec|__tests__|fixtures|examples?)/|(_test|\.test|\.spec|test_)\w*\.\w+$", re.I)


def _f(cat, sev, file, line, msg, fix="", snippet=""):
    return dict(cat=cat, sev=sev, file=file, line=line, msg=msg, fix=fix, snippet=snippet[:160])


def scan(root, emit=None):
    """-> report dict. emit(str) gets progress lines (shown as the scan log)."""
    say = emit or (lambda s: None)
    t0 = time.time()
    root = os.path.realpath(root)
    say(f"scan {root}")
    g = analyze.analyze(root)
    say(f"mapped {g['stats']['files']} files · {g['stats']['loc']} lines · {g['stats']['symbols']} symbols · {g['stats']['imports']} imports")
    files = {f["path"]: f for f in g["files"]}
    F, checked = [], {c[0]: 0 for c in CATS}
    for rel, f in files.items():
        if f["lang"] not in analyze.CODE and f["lang"] not in ("json", "yaml", "toml"):
            continue
        text = analyze._read(os.path.join(root, rel))
        if text is None:
            continue
        test_file = bool(SKIP_RULE_FILES.search(rel))
        lines = text.split("\n")
        hits = 0
        for cat, sev, rx, langs, msg, fix in COMPILED:
            if langs and f["lang"] not in langs:
                continue
            if test_file and cat in ("security", "stability"):
                continue
            checked[cat] += 1
            for m in rx.finditer(text):
                line = text.count("\n", 0, m.start()) + 1
                raw = lines[line - 1]
                src = raw.strip()
                col = m.start() - (text.rfind("\n", 0, m.start()) + 1)
                if "qa: ignore" in src or "noqa" in src and cat == "stability":
                    continue
                if msg in CODE_RULES and _in_string_or_comment(raw, col, f["lang"]):
                    continue
                if "innerHTML" in msg and not _unescaped_html(raw, col + len(m.group(0))):
                    continue
                F.append(_f(cat, sev, rel, line, msg, fix, src))
                hits += 1
                if hits > 60:
                    break
        if f["lang"] == "html":
            checked["ui"] += 1
            head = text[:3000].lower()
            if "<html" in head and "lang=" not in head.split("<html", 1)[1][:200]:
                F.append(_f("ui", "low", rel, 1, "Page has no lang attribute", "Add <html lang=\"en\"> (screen readers and translation use it)."))
            if "<html" in head and "name=\"viewport\"" not in head and "name=viewport" not in head:
                F.append(_f("ui", "low", rel, 1, "No viewport meta tag", "Add <meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">."))
            if "<html" in head and "content-security-policy" not in head:
                F.append(_f("security", "low", rel, 1, "No Content-Security-Policy on this page", "Send a CSP header or add a <meta http-equiv> CSP."))
    say(f"pattern rules: {len(F)} hits")

    # --- stability: real parse errors from the analyser
    for p in g["problems"]:
        F.append(_f("stability", "high", p["file"], p["line"], p["msg"], "Fix the syntax error: this file can't run."))

    # --- system design: cycles, hubs, huge files, depth
    deps = {}
    for a, b in g["imports"]:
        deps.setdefault(a, set()).add(b)
    cycles = _cycles(deps)
    for cyc in cycles[:12]:
        F.append(_f("design", "med", cyc[0], 1, "Import cycle: " + " -> ".join(cyc + [cyc[0]]), "Move the shared part into a module both can import."))
    fan_in = {}
    for a, b in g["imports"]:
        fan_in[b] = fan_in.get(b, 0) + 1
    code_files = [f for f in files.values() if f["code"]]
    hub_limit = max(8, len(code_files) // 4)
    for path, n in sorted(fan_in.items(), key=lambda x: -x[1]):
        if n >= hub_limit:
            F.append(_f("design", "low", path, 1, f"Hub: imported by {n} files", "A change here ripples widely: keep its interface small and tested."))
    for f in code_files:
        if f["loc"] > 900:
            F.append(_f("design", "med", f["path"], 1, f"Very large file ({f['loc']} lines)", "Split by responsibility."))
        elif f["loc"] > 500:
            F.append(_f("design", "low", f["path"], 1, f"Large file ({f['loc']} lines)", "Consider splitting."))
    depth = max([f.get("layer", 0) for f in files.values()] or [0])
    if depth >= 8:
        F.append(_f("design", "low", "", 1, f"Deep dependency chain ({depth} layers)", "Flatten: long chains make changes slow to reason about."))
    for s in g["symbols"]:
        if s["kind"] != "class" and s["cx"] >= 25:
            F.append(_f("design", "med" if s["cx"] >= 45 else "low", s["file"], s["line"],
                        f"Complex function {s['qual']} (complexity {s['cx']}, {s['loc']} lines)", "Break it into smaller functions with tests."))
    say(f"design: {len(cycles)} cycles · depth {depth}")

    # --- docs
    names = {r.lower() for r in files} | {e.lower() for e in os.listdir(root)}
    readme = next((n for n in names if n.split("/")[-1] in ("readme.md", "readme.txt", "readme.rst", "readme")), None)
    if not readme:
        F.append(_f("docs", "high", "", 1, "No README", "Add README.md: what it is, how to run it, how to test it."))
    else:
        try:
            rt = analyze._read(os.path.join(root, readme)) or ""
            if len(rt) < 400:
                F.append(_f("docs", "med", readme, 1, "README is very short", "Add setup, usage and test steps."))
            low = rt.lower()
            if not re.search(r"install|setup|getting started|run\b|usage", low):
                F.append(_f("docs", "low", readme, 1, "README has no setup / run section", "Say how to install and start it."))
        except OSError:
            pass
    big = [s for s in g["symbols"] if s["kind"] in ("function", "method") and s["loc"] >= 40]
    undoc = 0
    for s in big:
        text = analyze._read(os.path.join(root, s["file"])) or ""
        lines = text.split("\n")
        body = "\n".join(lines[s["line"]:s["line"] + 3])
        prev = lines[s["line"] - 2] if s["line"] >= 2 else ""
        if '"""' not in body and "'''" not in body and not prev.strip().startswith(("//", "/*", "*", "#")):
            undoc += 1
            if undoc <= 15:
                F.append(_f("docs", "low", s["file"], s["line"], f"Big function {s['qual']} ({s['loc']} lines) has no doc comment", "One line on what it does and returns."))
    checked["docs"] += 1 + len(big)

    # --- testing
    tests = [r for r in files if SKIP_RULE_FILES.search(r) or r.split("/")[-1].startswith("test")]
    ci = [p for p in (".github/workflows", ".gitlab-ci.yml", "azure-pipelines.yml", ".circleci", "Jenkinsfile") if os.path.exists(os.path.join(root, p))]
    ratio = len(tests) / max(1, len(code_files) - len(tests))
    if not tests:
        F.append(_f("testing", "high", "", 1, "No tests found", "Add a tests/ folder with at least smoke tests for the main paths."))
    elif ratio < 0.1:
        F.append(_f("testing", "med", "", 1, f"Few tests: {len(tests)} test files for {len(code_files) - len(tests)} code files", "Cover the riskiest modules first."))
    if not ci:
        F.append(_f("testing", "med", "", 1, "No CI workflow", "Run tests on every push (e.g. .github/workflows/tests.yml)."))
    checked["testing"] += 3

    # --- dependencies
    req = [p for p in ("requirements.txt", "pyproject.toml", "package.json", "Pipfile", "go.mod", "Cargo.toml") if os.path.exists(os.path.join(root, p))]
    if os.path.exists(os.path.join(root, "requirements.txt")):
        unpinned = []
        for i, l in enumerate(open(os.path.join(root, "requirements.txt"), encoding="utf-8", errors="replace"), 1):
            l = l.split("#")[0].strip()
            if l and not l.startswith("-") and not re.search(r"==|~=|@", l):
                unpinned.append((i, l))
        for i, l in unpinned[:20]:
            F.append(_f("deps", "low", "requirements.txt", i, f"Unpinned dependency: {l}", "Pin a version (==) so builds repeat."))
    if os.path.exists(os.path.join(root, "package.json")) and not any(os.path.exists(os.path.join(root, x)) for x in ("package-lock.json", "yarn.lock", "pnpm-lock.yaml")):
        F.append(_f("deps", "med", "package.json", 1, "No lockfile", "Commit package-lock.json (npm install creates it)."))
    if not any(os.path.exists(os.path.join(root, x)) for x in ("LICENSE", "LICENSE.md", "LICENSE.txt", "COPYING")):
        F.append(_f("deps", "low", "", 1, "No LICENSE file", "Add one so others know how they may use the code."))
    if not os.path.exists(os.path.join(root, ".gitignore")) and os.path.isdir(os.path.join(root, ".git")):
        F.append(_f("security", "med", "", 1, "Git repo without .gitignore", "Ignore .env, keys, data and build output."))
    checked["deps"] += 2 + len(req)
    if not req and any(f["lang"] == "python" for f in code_files):
        F.append(_f("deps", "low", "", 1, "No requirements.txt / pyproject.toml", "List what it needs, even if it is the standard library only (say so in the README)."))

    # --- secret files sitting in the tree
    for rel in list(files)[:3000]:
        if re.search(r"(^|/)\.env$|\.pem$|\.key$|id_rsa", rel):
            F.append(_f("security", "high", rel, 1, "Secret file inside the project", "Keep it out of git (.gitignore) and out of shared folders."))

    # --- score each category: start at 100, subtract weighted findings with diminishing returns
    cats = []
    for cid, label, desc in CATS:
        items = [x for x in F if x["cat"] == cid]
        pen = 0.0
        for sev in ("high", "med", "low"):
            n = sum(1 for x in items if x["sev"] == sev)
            pen += W[sev] * (n if n <= 3 else 3 + (n - 3) ** 0.6)
        score = max(0, round(100 - pen))
        cats.append(dict(id=cid, label=label, desc=desc, score=score, findings=len(items),
                         high=sum(1 for x in items if x["sev"] == "high"), checks=checked.get(cid, 0),
                         state="pass" if score >= 80 else "partial" if score >= 50 else "low"))
    overall = round(sum(c["score"] for c in cats) / len(cats))
    order = {"high": 0, "med": 1, "low": 2}
    F.sort(key=lambda x: (order[x["sev"]], x["cat"], x["file"], x["line"]))
    say(f"done: readiness {overall}% · {len(F)} findings · {int((time.time() - t0) * 1000)} ms")
    return dict(root=root, name=g["name"], overall=overall, categories=cats, findings=F[:800], total=len(F),
                stats=g["stats"], tests=len(tests), ci=ci, at=time.strftime("%Y-%m-%d %H:%M:%S"), test_cmd=test_command(root),
                note="Static checks: patterns and structure. They point at places to look; they don't prove the code is safe or correct.")


def test_command(root):
    """The command that most likely runs this project's tests ('' if none found)."""
    j = lambda *p: os.path.join(root, *p)
    if os.path.exists(j("package.json")):
        try:
            with open(j("package.json"), encoding="utf-8") as fh:
                t = (json.load(fh).get("scripts") or {}).get("test", "")
            if t and "no test specified" not in t:
                return "npm test"
        except (OSError, ValueError):
            pass
    pyproject = ""
    try:
        with open(j("pyproject.toml"), encoding="utf-8") as fh:
            pyproject = fh.read()
    except OSError:
        pass
    if any(os.path.exists(j(x)) for x in ("pytest.ini", "conftest.py", os.path.join("tests", "conftest.py"))) or "[tool.pytest" in pyproject:
        return "python -m pytest -q"
    for d in ("tests", "test"):
        if os.path.isdir(j(d)) and any(f.endswith(".py") for f in os.listdir(j(d))):
            return f"python -m unittest discover -s {d} -v"
    if os.path.exists(j("go.mod")):
        return "go test ./..."
    if os.path.exists(j("Cargo.toml")):
        return "cargo test"
    return ""


def _cycles(deps):
    """Simple cycles in the import graph (Tarjan SCCs, then one representative loop per component)."""
    idx, low, on, st, out, n = {}, {}, set(), [], [], [0]

    def strong(v):
        stack = [(v, iter(sorted(deps.get(v, ()))))]
        idx[v] = low[v] = n[0]; n[0] += 1; st.append(v); on.add(v)
        while stack:
            node, it = stack[-1]
            nxt = next(it, None)
            if nxt is None:
                stack.pop()
                if stack:
                    low[stack[-1][0]] = min(low[stack[-1][0]], low[node])
                if low[node] == idx[node]:
                    comp = []
                    while True:
                        w = st.pop(); on.discard(w); comp.append(w)
                        if w == node:
                            break
                    if len(comp) > 1:
                        out.append(sorted(comp))
                continue
            if nxt not in idx:
                idx[nxt] = low[nxt] = n[0]; n[0] += 1; st.append(nxt); on.add(nxt)
                stack.append((nxt, iter(sorted(deps.get(nxt, ())))))
            elif nxt in on:
                low[node] = min(low[node], idx[nxt])
    for v in sorted(deps):
        if v not in idx:
            strong(v)
    return out
