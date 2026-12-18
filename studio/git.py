"""Git for Forge Studio: status, diffs, history, stage, commit, push/pull, all inside an open workspace.

Every call runs `git` with a fixed argument list (no shell, no user text pasted into a command line). Paths are passed
after `--` so a file name can never be read as an option. The AI has no access to any of this."""
import os, re, subprocess

NOWIN = 0x08000000 if os.name == "nt" else 0
MAX_DIFF = 400_000
HASH = re.compile(r"[0-9a-fA-F]{4,40}")


class GitError(RuntimeError):
    pass


def _git(root, *args, timeout=30, check=True, inp=None):
    try:
        r = subprocess.run(["git", "-c", "core.quotepath=false", "-c", "color.ui=never", *args], cwd=root, capture_output=True,
                           timeout=timeout, creationflags=NOWIN, input=inp)
    except FileNotFoundError:
        raise GitError("git is not installed (or not on PATH)")
    except subprocess.TimeoutExpired:
        raise GitError("git took too long: " + " ".join(args[:2]))
    out, err = r.stdout.decode("utf-8", "replace"), r.stderr.decode("utf-8", "replace")
    if check and r.returncode:
        raise GitError((err or out).strip()[:600] or f"git {args[0]} failed")
    return out


def toplevel(root):
    try:
        return os.path.realpath(_git(root, "rev-parse", "--show-toplevel", timeout=8).strip())
    except GitError:
        return None


def _rel(root, top):
    """The workspace folder relative to the repo root. Both sides go through realpath: a folder given by its 8.3 short
    name (C:\\Users\\RUNNER~1\\...) must still match the long path git reports."""
    rel = os.path.relpath(os.path.realpath(root), top).replace("\\", "/")
    return "" if rel == "." else rel


CODES = {"M": "modified", "A": "added", "D": "deleted", "R": "renamed", "C": "copied", "U": "conflict", "?": "untracked", "!": "ignored", "T": "type changed"}


def status(root):
    top = toplevel(root)
    if not top:
        return {"repo": False, "root": root}
    raw = _git(top, "status", "--porcelain=v1", "-z", "--branch", "--untracked-files=all")
    parts = raw.split("\0")
    branch, ahead, behind, upstream, files = "", 0, 0, "", []
    i = 0
    while i < len(parts):
        p = parts[i]
        i += 1
        if not p:
            continue
        if p.startswith("## "):
            head = p[3:]
            m = re.match(r"(?:No commits yet on )?([^.\s]+)(?:\.\.\.(\S+))?(?: \[(.*)\])?", head)
            if m:
                branch, upstream = m.group(1), m.group(2) or ""
                for k, v in re.findall(r"(ahead|behind) (\d+)", m.group(3) or ""):
                    ahead, behind = (int(v), behind) if k == "ahead" else (ahead, int(v))
            continue
        x, y, path = p[0], p[1], p[3:]
        orig = None
        if x in "RC":
            orig = parts[i]
            i += 1
        st = CODES.get(y if y not in " " else x, "changed")
        files.append(dict(path=path, orig=orig, x=x, y=y, staged=x not in " ?!", unstaged=y not in " " and x != "?" or x == "?",
                          status="untracked" if x == "?" else st))
    return {"repo": True, "root": top, "branch": branch or "(no branch)", "upstream": upstream, "ahead": ahead, "behind": behind,
            "files": files[:2000], "truncated": len(files) > 2000, "workspace_rel": _rel(root, top)}


def _clip(text):
    return (text[:MAX_DIFF] + "\n[... diff cut at 400 KB ...]") if len(text) > MAX_DIFF else text


def diff(root, path=None, staged=False, untracked=False):
    top = toplevel(root) or root
    if untracked and path:  # a new file has no diff in git yet: show it all as added
        rt = os.path.realpath(top)
        p = os.path.realpath(os.path.join(rt, path))
        if os.path.commonpath([p, rt]) != rt or "\0" in path:
            raise GitError("that path is outside the repository")
        try:
            with open(p, encoding="utf-8", errors="replace") as fh:
                lines = fh.read(MAX_DIFF).split("\n")
        except OSError as e:
            raise GitError(str(e))
        return _clip(f"--- /dev/null\n+++ b/{path}\n@@ -0,0 +1,{len(lines)} @@\n" + "\n".join("+" + l for l in lines))
    args = ["diff", "--no-ext-diff", "-U3"] + (["--cached"] if staged else []) + (["--", path] if path else [])
    return _clip(_git(top, *args))


def log(root, n=60):
    top = toplevel(root)
    if not top:
        return []
    try:
        raw = _git(top, "log", f"-n{max(1, min(int(n), 300))}", "--date=iso-strict", "--shortstat",
                   "--pretty=format:\x1e%H\x1f%h\x1f%an\x1f%ad\x1f%s")
    except GitError as e:
        if "does not have any commits" in str(e):
            return []
        raise
    out = []
    for rec in raw.split("\x1e")[1:]:
        head, _, stat = rec.partition("\n")
        h, short, author, date, subject = (head.split("\x1f") + [""] * 5)[:5]
        m = re.search(r"(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?", stat)
        out.append(dict(hash=h, short=short, author=author, date=date, subject=subject,
                        files=int(m.group(1)) if m else 0, add=int(m.group(2) or 0) if m else 0, rm=int(m.group(3) or 0) if m else 0))
    return out


def show(root, h):
    if not HASH.fullmatch(h or ""):
        raise GitError("that doesn't look like a commit id")
    top = toplevel(root) or root
    names = _git(top, "show", "--name-status", "--pretty=format:", h).strip().split("\n")
    files = []
    for line in names:
        if "\t" in line:
            st, _, p = line.partition("\t")
            files.append(dict(status=CODES.get(st[:1], st), path=p.split("\t")[-1]))
    return {"files": files, "diff": _clip(_git(top, "show", "--no-ext-diff", "-U3", "--pretty=format:%H%n%an <%ae>%n%ad%n%n%B", h))}


def _paths(paths):
    out = [str(p) for p in (paths or [])][:500]
    if any(p.startswith("-") or "\0" in p or os.path.isabs(p) or ".." in re.split(r"[\\/]", p) for p in out):
        raise GitError("bad path: use paths inside the repository")
    return out


def stage(root, paths):
    top = toplevel(root) or root
    ps = _paths(paths)
    _git(top, "add", "-A", "--", *(ps or ["."]))
    return {"ok": True}


def unstage(root, paths):
    top = toplevel(root) or root
    ps = _paths(paths)
    try:
        _git(top, "restore", "--staged", "--", *(ps or ["."]))
    except GitError:  # repository without commits: nothing to restore to
        _git(top, "rm", "--cached", "-r", "-q", "--", *(ps or ["."]))
    return {"ok": True}


def discard(root, paths, backup):
    """Throw away unsaved-to-git changes in these files, after `backup(path)` keeps a copy of each in Studio's history."""
    top = toplevel(root) or root
    ps = _paths(paths)
    if not ps:
        raise GitError("pick the files to discard")
    st = {f["path"]: f for f in status(top).get("files", [])}
    for p in ps:
        full = os.path.join(top, p)
        if os.path.isfile(full):
            backup(full)
        if st.get(p, {}).get("status") == "untracked":
            os.remove(full)
        else:
            _git(top, "restore", "--worktree", "--", p)
    return {"ok": True}


def commit(root, message):
    msg = (message or "").strip()
    if not msg:
        raise GitError("write a commit message first")
    top = toplevel(root) or root
    if not _git(top, "diff", "--cached", "--name-only").strip():
        raise GitError("nothing is staged: stage files first (+ next to a file, or Stage all)")
    for k in ("user.name", "user.email"):
        if not _git(top, "config", k, check=False).strip():
            raise GitError(f"git doesn't know who you are yet: run  git config --global {k} \"...\"  in the terminal")
    _git(top, "commit", "-q", "-F", "-", inp=msg.encode("utf-8"))
    return {"ok": True, "head": _git(top, "rev-parse", "--short", "HEAD").strip()}


def push(root):
    top = toplevel(root) or root
    out = _git(top, "push", timeout=180)
    return {"ok": True, "out": out[-2000:]}


def pull(root):
    top = toplevel(root) or root
    out = _git(top, "pull", "--ff-only", timeout=180)
    return {"ok": True, "out": out[-2000:]}


def changed_paths(root):
    """Workspace-relative paths of files changed since the last commit (for lighting them up in the 3D views)."""
    st = status(root)
    if not st.get("repo"):
        return []
    pre = st.get("workspace_rel") or ""
    out = []
    for f in st["files"]:
        p = f["path"]
        if pre:
            if not p.startswith(pre + "/"):
                continue
            p = p[len(pre) + 1:]
        out.append(dict(path=p, status=f["status"]))
    return out
