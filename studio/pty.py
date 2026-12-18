"""Interactive terminal for Forge Studio: a real Windows pseudo-console (ConPTY via pywinpty), so prompts, REPLs,
editors, colours and Ctrl+C work like in Windows Terminal.

* Only the person at the keyboard drives it. The AI has no access to it (it has no tools at all).
* Output is kept in a ring buffer (512 KB) with a running offset, so the window can re-attach after a reload and get
  what it missed. Input is whatever you type, sent as-is.
* Sessions end when you close them, when the shell exits, or when Studio stops."""
import os, shutil, sys, threading, time

BUF = 512 * 1024
_HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if os.path.isdir(os.path.join(_HERE, "pylib")) and os.path.join(_HERE, "pylib") not in sys.path:
    sys.path.append(os.path.join(_HERE, "pylib"))

try:
    import winpty  # pywinpty
    AVAILABLE, WHY = True, ""
except Exception as e:  # not installed, or not Windows
    winpty, AVAILABLE, WHY = None, False, f"pywinpty is not installed ({type(e).__name__}). Install it into Studio's pylib folder: pip install --target pylib pywinpty"


def shell_cmd(kind):
    if kind == "cmd":
        return "cmd.exe"
    if kind == "pwsh" and shutil.which("pwsh"):
        return "pwsh.exe -NoLogo"
    return "powershell.exe -NoLogo"


class Pty:
    def __init__(self, sid, cwd, shell="powershell", cols=120, rows=30):
        if not AVAILABLE:
            raise RuntimeError(WHY)
        self.id, self.cwd, self.shell = sid, cwd, shell
        self.buf, self.start_off, self.lock, self.cond = "", 0, threading.Lock(), threading.Condition()
        self.alive, self.exit_code, self.started = True, None, time.time()
        env = dict(os.environ, TERM="xterm-256color", FORGE_STUDIO="1")
        self.proc = winpty.PtyProcess.spawn(shell_cmd(shell), cwd=cwd, dimensions=(max(5, rows), max(20, cols)), env=env)
        threading.Thread(target=self._reader, daemon=True).start()

    @property
    def end(self):
        return self.start_off + len(self.buf)

    def _reader(self):
        while True:
            try:
                data = self.proc.read(16384)
            except (EOFError, OSError):
                break
            except Exception:
                break
            if not data:
                if not self.proc.isalive():
                    break
                time.sleep(0.02)
                continue
            with self.cond:
                self.buf += data
                if len(self.buf) > BUF:
                    cut = len(self.buf) - BUF
                    self.buf = self.buf[cut:]
                    self.start_off += cut
                self.cond.notify_all()
        with self.cond:
            self.alive = False
            try:
                self.exit_code = self.proc.exitstatus
            except Exception:
                self.exit_code = None
            self.cond.notify_all()
        self._close()

    def _close(self):
        # pywinpty keeps a local socket pair per terminal. Its close() skips them once isalive() has seen the shell exit
        # (it sets .closed itself), so release both sockets directly.
        try:
            self.proc.close(force=True)
        except Exception:
            pass
        for name in ("fileobj", "_server"):
            sock = getattr(self.proc, name, None)
            try:
                if sock is not None:
                    sock.close()
            except Exception:
                pass

    def read_since(self, off, wait=20.0):
        """Output after offset `off` (waits up to `wait` s for new output). -> (text, new_offset, alive)."""
        with self.cond:
            if off >= self.end and self.alive:
                self.cond.wait(wait)
            off = max(off, self.start_off)
            return self.buf[off - self.start_off:], self.end, self.alive

    def write(self, data):
        if not self.alive:
            raise RuntimeError("the shell has exited: open a new terminal")
        self.proc.write(data[:65536])

    def resize(self, cols, rows):
        if self.alive:
            self.proc.setwinsize(max(5, min(500, int(rows))), max(20, min(1000, int(cols))))

    def kill(self):
        if self.alive:
            try:
                self.proc.terminate(force=True)
            except Exception:
                pass
        with self.cond:
            self.alive = False
            self.cond.notify_all()
        self._close()
        return True


SESSIONS, LOCK = {}, threading.Lock()


def start(sid, cwd, shell="powershell", cols=120, rows=30, fresh=False):
    with LOCK:
        s = SESSIONS.get(sid)
        if s and s.alive and not fresh:
            s.resize(cols, rows)
            return s
        if s:
            s.kill()
        s = SESSIONS[sid] = Pty(sid, cwd, shell, cols, rows)
        return s


def get(sid):
    s = SESSIONS.get(sid)
    if not s:
        raise KeyError("no such terminal: open it again")
    return s


def kill_all():
    for s in list(SESSIONS.values()):
        s.kill()
