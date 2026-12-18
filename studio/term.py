"""Terminal for Forge Studio: runs commands YOU type, one at a time, and streams their output.

* Only the person at the keyboard drives it: the AI has no access to it (it has no tools at all).
* Each command runs in a fresh PowerShell (or cmd) in the session's folder. `cd` is handled here so the folder sticks.
* No keyboard input reaches a running program (stdin is closed), so interactive programs (vim, python REPL, ssh
  prompts) won't work: run scripts and tools that finish on their own. Ctrl+C stops the running command and its children."""
import os, queue, re, subprocess, threading, time

ANSI = re.compile(r"\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07")
NOWIN = 0x08000000 if os.name == "nt" else 0


class Session:
    def __init__(self, sid, cwd):
        self.id, self.cwd, self.proc, self.lock = sid, cwd, None, threading.Lock()
        self.history = []

    def busy(self):
        return bool(self.proc and self.proc.poll() is None)

    def kill(self):
        p = self.proc
        if not p or p.poll() is not None:
            return False
        if os.name == "nt":  # the shell starts children (python, npm...): stop the whole tree it owns
            subprocess.run(["taskkill", "/PID", str(p.pid), "/T", "/F"], capture_output=True, creationflags=NOWIN)
        else:
            p.kill()
        return True

    def cd(self, arg):
        arg = arg.strip().strip('"').strip("'")
        if not arg or arg == "~":
            target = os.path.expanduser("~") if arg == "~" else self.cwd
        elif arg == "-":
            target = getattr(self, "prev", self.cwd)
        else:
            target = os.path.normpath(os.path.join(self.cwd, os.path.expandvars(os.path.expanduser(arg))))
            if len(arg) == 2 and arg[1] == ":":
                target = arg + "\\"
        if not os.path.isdir(target):
            raise ValueError(f"cd: no such folder: {arg}")
        self.prev, self.cwd = self.cwd, os.path.realpath(target)
        return self.cwd

    def run(self, command, shell="powershell"):
        """Generator of events: {"t":"out"|"err","s":text} ... {"t":"exit","code":n,"ms":n,"cwd":...}"""
        command = command.strip()
        self.history = ([command] + [h for h in self.history if h != command])[:200]
        m = re.fullmatch(r"(?i)(?:cd|chdir|set-location|sl)(?:\s+(.*))?", command)
        if m:
            try:
                self.cd(m.group(1) or "")
                if not (m.group(1) or "").strip():
                    yield {"t": "out", "s": self.cwd + "\n"}
                yield {"t": "exit", "code": 0, "ms": 0, "cwd": self.cwd}
            except ValueError as e:
                yield {"t": "err", "s": str(e) + "\n"}
                yield {"t": "exit", "code": 1, "ms": 0, "cwd": self.cwd}
            return
        if re.fullmatch(r"[A-Za-z]:", command):  # "E:" switches drive, like a real prompt
            yield from self.run("cd " + command + "\\", shell)
            return
        if shell == "cmd":
            argv = ["cmd.exe", "/d", "/s", "/c", "chcp 65001>nul & " + command]
        else:
            argv = ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command",
                    "[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'\n" + command
                    + "\nif ($global:LASTEXITCODE) { exit $global:LASTEXITCODE } elseif (-not $?) { exit 1 }"]
        env = dict(os.environ, PYTHONUNBUFFERED="1", PYTHONIOENCODING="utf-8", NO_COLOR="1", FORCE_COLOR="0", TERM="dumb")
        with self.lock:
            if self.busy():
                raise RuntimeError("a command is still running: press Ctrl+C or Stop first")
            t0 = time.time()
            self.proc = subprocess.Popen(argv, cwd=self.cwd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                         stderr=subprocess.PIPE, creationflags=NOWIN, bufsize=0)
        q = queue.Queue()

        def pump(stream, kind):
            try:
                while True:
                    b = stream.read1(4096) if hasattr(stream, "read1") else stream.read(4096)
                    if not b:
                        break
                    q.put((kind, b))
            finally:
                q.put((kind, None))
        for s, k in ((self.proc.stdout, "out"), (self.proc.stderr, "err")):
            threading.Thread(target=pump, args=(s, k), daemon=True).start()
        open_streams, dec = 2, {"out": _Dec(), "err": _Dec()}
        while open_streams:
            kind, b = q.get()
            if b is None:
                open_streams -= 1
                tail = dec[kind].flush()
                if tail:
                    yield {"t": kind, "s": tail}
                continue
            text = dec[kind].feed(b)
            if text:
                yield {"t": kind, "s": text}
        code = self.proc.wait()
        for s in (self.proc.stdout, self.proc.stderr):
            s.close()
        yield {"t": "exit", "code": code, "ms": int((time.time() - t0) * 1000), "cwd": self.cwd}


class _Dec:
    """UTF-8 decode across chunk borders; strip colour codes."""
    def __init__(self):
        self.b = b""

    def feed(self, b):
        self.b += b
        try:
            s, self.b = self.b.decode("utf-8"), b""
        except UnicodeDecodeError as e:
            if e.start >= len(self.b) - 3:
                s, self.b = self.b[:e.start].decode("utf-8", "replace"), self.b[e.start:]
            else:
                s, self.b = self.b.decode("utf-8", "replace"), b""
        return ANSI.sub("", s.replace("\r\n", "\n"))

    def flush(self):
        s, self.b = self.b.decode("utf-8", "replace"), b""
        return s


SESSIONS = {}


def session(sid, cwd=None):
    sid = re.sub(r"[^\w-]", "", str(sid or "main"))[:24] or "main"
    s = SESSIONS.get(sid)
    if not s:
        start = cwd if cwd and os.path.isdir(cwd) else os.path.expanduser("~")
        s = SESSIONS[sid] = Session(sid, os.path.realpath(start))
    return s


def kill_all():
    for s in SESSIONS.values():
        s.kill()
