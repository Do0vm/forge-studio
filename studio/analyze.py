"""Code architecture analysis for Forge Studio: files, imports, symbols and calls, for the node graph and the 3D view.

Python is parsed with the standard `ast` module (exact). JavaScript/TypeScript/HTML/CSS use careful regular
expressions (good enough for a map, not a compiler). Everything is read-only."""
import ast, os, re, time

SKIP_DIRS = {".git", "node_modules", "__pycache__", ".venv", "venv", "env", "dist", "build", ".next", ".cache", ".idea",
             ".vscode", ".pytest_cache", ".mypy_cache", "site-packages", ".profile", ".tox", "target", "bin", "obj",
             "pylib", "vendor", "third_party", "third-party", "external", "bower_components", "coverage"}
LANG = {".py": "python", ".pyw": "python", ".js": "javascript", ".mjs": "javascript", ".cjs": "javascript", ".jsx": "javascript",
        ".ts": "typescript", ".tsx": "typescript", ".html": "html", ".htm": "html", ".css": "css", ".json": "json",
        ".md": "markdown", ".lua": "lua", ".cs": "csharp", ".cpp": "cpp", ".cc": "cpp", ".c": "c", ".h": "c", ".hpp": "cpp",
        ".rs": "rust", ".go": "go", ".java": "java", ".sh": "shell", ".ps1": "powershell", ".bat": "batch", ".cmd": "batch",
        ".yml": "yaml", ".yaml": "yaml", ".toml": "toml", ".sql": "sql", ".txt": "text", ".xml": "xml", ".svg": "svg"}
CODE = {"python", "javascript", "typescript", "html", "css", "lua", "csharp", "cpp", "c", "rust", "go", "java", "shell", "powershell"}
MAX_FILES, MAX_BYTES = 3000, 1_500_000
JS_EXT = (".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx")


def lang_of(path):
    return LANG.get(os.path.splitext(path)[1].lower())


def ignored(root):
    """Folder patterns from the root .gitignore (plain names and paths; no wildcards) - your build output, data, venvs."""
    out = set()
    try:
        for line in open(os.path.join(root, ".gitignore"), encoding="utf-8", errors="replace"):
            line = line.strip()
            if line and not line.startswith(("#", "!")) and not any(c in line for c in "*?["):
                out.add(line.strip("/").replace("\\", "/"))
    except OSError:
        pass
    return out


def walk(root):
    out, truncated = [], False
    ign = ignored(root)
    for d, dirs, files in os.walk(root):
        reld = os.path.relpath(d, root).replace("\\", "/")
        reld = "" if reld == "." else reld + "/"
        dirs[:] = sorted(x for x in dirs if x not in SKIP_DIRS and not x.startswith(".") and (reld + x) not in ign and x not in ign)
        for f in sorted(files):
            p = os.path.join(d, f)
            if lang_of(p) is None or os.path.relpath(p, root).replace("\\", "/") in ign or f.endswith((".min.js", ".min.css", ".map")):
                continue
            if len(out) >= MAX_FILES:
                return out, True
            out.append(p)
    return out, truncated


def _read(p):
    try:
        if os.path.getsize(p) > MAX_BYTES:
            return None
        with open(p, "rb") as fh:
            raw = fh.read()
        if b"\0" in raw[:4096]:
            return None
        return raw.decode("utf-8", "replace").lstrip("\ufeff")
    except OSError:
        return None


# ------------------------------------------------------------------------------------------------ Python
_CX = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.Try, ast.With, ast.AsyncWith, ast.BoolOp, ast.IfExp, ast.comprehension, ast.ExceptHandler)


def _cx(node):
    return 1 + sum(isinstance(n, _CX) for n in ast.walk(node))


def _py(rel, text):
    """-> imports [(module, level, names)], symbols [...], calls {qualname: [callee names]}, error."""
    try:
        tree = ast.parse(text)
    except SyntaxError as e:
        return [], [], {}, {"line": e.lineno or 1, "msg": f"SyntaxError: {e.msg}"}
    imports, syms, calls = [], [], {}
    for n in ast.walk(tree):
        if isinstance(n, ast.Import):
            for a in n.names:
                imports.append((a.name, 0, [a.asname or a.name.split(".")[0]], None))
        elif isinstance(n, ast.ImportFrom):
            imports.append((n.module or "", n.level, [a.name for a in n.names], {a.asname or a.name: a.name for a in n.names}))

    def visit(node, prefix, cls):
        for ch in ast.iter_child_nodes(node):
            if isinstance(ch, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                q = prefix + ch.name
                kind = "class" if isinstance(ch, ast.ClassDef) else ("method" if cls else "function")
                end = getattr(ch, "end_lineno", ch.lineno)
                syms.append(dict(name=ch.name, qual=q, kind=kind, line=ch.lineno, end=end, loc=end - ch.lineno + 1,
                                 cx=_cx(ch) if kind != "class" else 0))
                if kind != "class":
                    names = []
                    for c in ast.walk(ch):
                        if isinstance(c, ast.Call):
                            f = c.func
                            if isinstance(f, ast.Name):
                                names.append(f.id)
                            elif isinstance(f, ast.Attribute):
                                base = f.value.id if isinstance(f.value, ast.Name) else None
                                names.append((base + "." if base else ".") + f.attr)
                    calls[q] = names
                visit(ch, q + ".", kind == "class")
    visit(tree, "", False)
    return imports, syms, calls, None


# ------------------------------------------------------------------------------------------------ JS / TS / HTML / CSS
RX_IMPORT = re.compile(r"""(?:import\s+(?:[\w*{}\s,]+?\s+from\s+)?|export\s+[\w*{}\s,]+?\s+from\s+|require\s*\(\s*|import\s*\(\s*)['"]([^'"]+)['"]""")
RX_SCRIPT = re.compile(r"""<script[^>]+src=['"]([^'"]+)['"]|<link[^>]+href=['"]([^'"]+\.css)['"]""", re.I)
RX_CSSIMP = re.compile(r"""@import\s+(?:url\()?['"]?([^'")\s;]+)""")
RX_DEF = re.compile(r"""^[ \t]*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(|class\s+([A-Za-z_$][\w$]*)|"""
                    r"""(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>)|"""
                    r"""([A-Za-z_$][\w$]*)\s*[:=]\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*=>|[A-Za-z_$][\w$]*\s*=>))""", re.M)
RX_CALL = re.compile(r"(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(")
JS_KW = {"if", "for", "while", "switch", "catch", "function", "return", "typeof", "new", "await", "super", "import", "require"}


def _block_end(lines, start):
    """Rough end of a JS block: follow braces from the definition line."""
    depth, seen = 0, False
    for i in range(start, min(len(lines), start + 4000)):
        s = re.sub(r"(['\"`])(?:\\.|(?!\1).)*\1", "", lines[i])
        s = s.split("//")[0]
        depth += s.count("{") - s.count("}")
        if s.count("{"):
            seen = True
        if seen and depth <= 0:
            return i + 1
        if not seen and i > start + 1:
            return start + 1
    return start + 1


def _js(text):
    imports = [m.group(1) for m in RX_IMPORT.finditer(text)]
    lines = text.split("\n")
    syms = []
    for m in RX_DEF.finditer(text):
        name = next(g for g in m.groups() if g)
        line = text.count("\n", 0, m.start()) + 1
        kind = "class" if m.group(2) else "function"
        end = _block_end(lines, line - 1)
        syms.append(dict(name=name, qual=name, kind=kind, line=line, end=end, loc=end - line + 1, cx=0))
    syms.sort(key=lambda s: s["line"])
    calls = {}
    for s in syms:
        if s["kind"] == "class":
            continue
        body = "\n".join(lines[s["line"]:s["end"]])
        calls[s["qual"]] = [c for c in RX_CALL.findall(body) if c not in JS_KW]
        s["cx"] = 1 + len(re.findall(r"\b(?:if|for|while|case|catch)\b|&&|\|\||\?\s", body))
    return imports, syms, calls


# ------------------------------------------------------------------------------------------------ resolve
def _resolve_py(rel_dir, mod, level, index):
    cands = []
    if level:
        base = rel_dir.split("/") if rel_dir else []
        base = base[:len(base) - (level - 1)] if level > 1 else base
        parts = base + (mod.split(".") if mod else [])
        cands.append("/".join(parts))
    else:
        parts = mod.split(".")
        cands.append("/".join(parts))  # from the root, then under every top folder (src/ layouts, runtime/ folders)
        cands += [p + "/" + "/".join(parts) for p in index["pkgroots"]]
    for c in cands:
        for t in (c + ".py", c + "/__init__.py"):
            if t in index["files"]:
                return t
    return None


def _resolve_js(rel_dir, spec, index):
    if spec.startswith(("http:", "https:", "//", "data:")):
        return None
    if not spec.startswith((".", "/")):
        spec = "./" + spec if "/" in spec and "." in spec.split("/")[-1] else None  # bare package names stay external
        if spec is None:
            return None
    base = "" if spec.startswith("/") else rel_dir
    parts = [p for p in (base + "/" + spec).split("/") if p not in ("", ".")]
    out = []
    for p in parts:
        if p == "..":
            if out:
                out.pop()
        else:
            out.append(p)
    c = "/".join(out)
    for t in (c, c + ".js", c + ".mjs", c + ".ts", c + ".tsx", c + ".jsx", c + "/index.js", c + "/index.ts"):
        if t in index["files"]:
            return t
    return None


def analyze(root):
    t0 = time.time()
    root = os.path.realpath(root)
    paths, truncated = walk(root)
    files, texts = {}, {}
    for p in paths:
        rel = os.path.relpath(p, root).replace("\\", "/")
        lang = lang_of(p)
        text = _read(p)
        loc = sum(1 for l in text.split("\n") if l.strip()) if text else 0
        files[rel] = dict(id=rel, path=rel, dir=os.path.dirname(rel), lang=lang, loc=loc, bytes=os.path.getsize(p),
                          code=lang in CODE, symbols=0, cx=0, error=None)
        if text is not None:
            texts[rel] = text
    pkgroots = sorted({r.split("/")[0] for r in files if "/" in r and files[r]["lang"] == "python"})
    index = {"files": files, "pkgroots": pkgroots}
    imports, symbols, problems, sym_by_file, raw_calls, py_alias = [], [], [], {}, {}, {}
    for rel, text in texts.items():
        f = files[rel]
        rdir = f["dir"]
        if f["lang"] == "python":
            imps, syms, calls, err = _py(rel, text)
            if err:
                f["error"] = err["msg"]
                problems.append(dict(file=rel, line=err["line"], msg=err["msg"], severity="error"))
            alias = {}
            for mod, level, names, mapping in imps:
                tgt = _resolve_py(rdir, mod, level, index)
                if tgt:
                    imports.append((rel, tgt))
                    for n in names:
                        alias[n] = tgt
                if mapping:  # from x import a as b -> calling b() means x.a
                    for asn, real in mapping.items():
                        sub = _resolve_py(rdir, (mod + "." if mod else "") + real, level, index)
                        if sub:
                            imports.append((rel, sub))
                            alias[asn] = sub
                        elif tgt:
                            alias[asn] = (tgt, real)
            py_alias[rel] = alias
        elif f["lang"] in ("javascript", "typescript"):
            specs, syms, calls = _js(text)
            for s in specs:
                tgt = _resolve_js(rdir, s, index)
                if tgt:
                    imports.append((rel, tgt))
        elif f["lang"] == "html":
            syms, calls = [], {}
            for m in RX_SCRIPT.finditer(text):
                spec = (m.group(1) or m.group(2)).split("?")[0]
                tgt = _resolve_js(rdir, spec if spec.startswith((".", "/", "http", "//")) else "./" + spec, index)
                if tgt:
                    imports.append((rel, tgt))
        elif f["lang"] == "css":
            syms, calls = [], {}
            for s in RX_CSSIMP.findall(text):
                tgt = _resolve_js(rdir, s if s.startswith((".", "/", "http", "//")) else "./" + s, index)
                if tgt:
                    imports.append((rel, tgt))
        else:
            syms, calls = [], {}
        for s in syms:
            s["id"] = rel + "::" + s["qual"]
            s["file"] = rel
            symbols.append(s)
        sym_by_file[rel] = {s["qual"]: s for s in syms}
        raw_calls[rel] = calls
        f["symbols"] = len(syms)
        f["cx"] = sum(s["cx"] for s in syms)
    imports = sorted(set((a, b) for a, b in imports if a != b))
    # --- calls: resolve names to symbols in the same file, imported files, or (for plain scripts sharing a page) any file
    by_name = {}
    for s in symbols:
        if s["kind"] != "method":
            by_name.setdefault(s["name"], []).append(s)
    deps = {}
    for a, b in imports:
        deps.setdefault(a, set()).add(b)
    calls = {}
    for rel, cmap in raw_calls.items():
        local = sym_by_file.get(rel, {})
        alias = py_alias.get(rel, {})
        for q, names in cmap.items():
            src = rel + "::" + q
            cls = q.rsplit(".", 1)[0] if "." in q else None
            for n in names:
                tgt = None
                if n.startswith("self.") or n.startswith("."):
                    meth = n.split(".")[-1]
                    if cls and (cls + "." + meth) in local:
                        tgt = rel + "::" + cls + "." + meth
                elif "." in n:
                    base, attr = n.split(".", 1)
                    m = alias.get(base)
                    if isinstance(m, str) and attr in sym_by_file.get(m, {}):
                        tgt = m + "::" + attr
                elif n in local:
                    tgt = rel + "::" + n
                elif isinstance(alias.get(n), tuple):
                    m, real = alias[n]
                    if real in sym_by_file.get(m, {}):
                        tgt = m + "::" + real
                elif isinstance(alias.get(n), str) and n in sym_by_file.get(alias[n], {}):
                    tgt = alias[n] + "::" + n
                else:
                    cands = [s for s in by_name.get(n, []) if s["file"] in deps.get(rel, ()) or files[rel]["lang"] in ("javascript", "typescript") and files[s["file"]]["lang"] == files[rel]["lang"]]
                    if len(cands) == 1:
                        tgt = cands[0]["id"]
                if tgt and tgt != src:
                    calls[(src, tgt)] = calls.get((src, tgt), 0) + 1
    # --- folders + layering (dependency depth: files nothing imports sit on top)
    dirs = {}
    for f in files.values():
        d = f["dir"] or "."
        x = dirs.setdefault(d, dict(id=d, files=0, loc=0))
        x["files"] += 1
        x["loc"] += f["loc"]
    # layer = steps from an entry point (a file nothing imports); breadth-first, so import cycles can't loop
    imported = {b for _, b in imports}
    level = {n: 0 for n in files if n not in imported}
    frontier = list(level)
    while frontier:
        nxt = []
        for a in frontier:
            for b in deps.get(a, ()):
                if b not in level:
                    level[b] = level[a] + 1
                    nxt.append(b)
        frontier = nxt
    for n in files:
        files[n]["layer"] = min(level.get(n, 0), 12)
    langs = {}
    for f in files.values():
        langs[f["lang"]] = langs.get(f["lang"], 0) + f["loc"]
    return dict(root=root, name=os.path.basename(root) or root, files=list(files.values()), symbols=symbols,
                imports=[list(e) for e in imports], calls=[[a, b, c] for (a, b), c in sorted(calls.items())],
                dirs=sorted(dirs.values(), key=lambda d: d["id"]), problems=problems, truncated=truncated,
                stats=dict(files=len(files), loc=sum(f["loc"] for f in files.values()), symbols=len(symbols),
                           imports=len(imports), calls=len(calls), langs=langs, ms=int((time.time() - t0) * 1000)))


def summary(g, limit=40):
    """Short text map of the project for the AI's context."""
    top = sorted(g["files"], key=lambda f: -f["loc"])[:limit]
    fan_in = {}
    for a, b in g["imports"]:
        fan_in[b] = fan_in.get(b, 0) + 1
    lines = [f"Project {g['name']}: {g['stats']['files']} files, {g['stats']['loc']} lines, {g['stats']['symbols']} functions/classes."]
    lines.append("Largest files (lines, imported-by):")
    lines += [f"  {f['path']} ({f['loc']}, {fan_in.get(f['path'], 0)})" for f in top]
    hubs = sorted(fan_in.items(), key=lambda x: -x[1])[:12]
    if hubs:
        lines.append("Most imported: " + ", ".join(f"{p} ({n})" for p, n in hubs))
    return "\n".join(lines)
