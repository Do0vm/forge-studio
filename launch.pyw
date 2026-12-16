"""Forge Studio launcher: start the local server (hidden) if it is not running, then open Studio in its own app window.

    pythonw launch.pyw                 open Studio
    pythonw launch.pyw E:\\my-project   open Studio and ask to open that folder

The server is started with --app, so it stops by itself about a minute after the last Studio window closes
(and stops Ollama too, if Studio was the one that started it). Nothing is added to Windows startup.
"""
import os
import shutil
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import webbrowser

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = int(os.environ.get("STUDIO_PORT", "8830"))
URL = f"http://127.0.0.1:{PORT}/"
NO_WINDOW = 0x08000000  # CREATE_NO_WINDOW
DETACHED = 0x00000008   # DETACHED_PROCESS


def alive():
    try:
        with urllib.request.urlopen(URL + "api/ping", timeout=1) as r:
            return r.status == 200
    except Exception:
        return False


def start_server():
    py = sys.executable
    if py.lower().endswith("python.exe") and os.path.isfile(py[:-10] + "pythonw.exe"):
        py = py[:-10] + "pythonw.exe"
    log = open(os.path.join(HERE, "data", "server.log"), "a", encoding="utf-8") if os.path.isdir(os.path.join(HERE, "data")) else subprocess.DEVNULL
    subprocess.Popen([py, os.path.join(HERE, "server.py"), "--app"], cwd=HERE, stdout=log, stderr=log, stdin=subprocess.DEVNULL,
                     creationflags=NO_WINDOW | DETACHED, close_fds=True)
    for _ in range(50):
        time.sleep(0.2)
        if alive():
            return True
    return False


def edge():
    for c in (shutil.which("msedge"),
              os.path.join(os.environ.get("PROGRAMFILES(X86)", ""), "Microsoft", "Edge", "Application", "msedge.exe"),
              os.path.join(os.environ.get("PROGRAMFILES", ""), "Microsoft", "Edge", "Application", "msedge.exe")):
        if c and os.path.isfile(c):
            return c
    return None


def main():
    os.makedirs(os.path.join(HERE, "data"), exist_ok=True)
    if not alive() and not start_server():
        webbrowser.open(URL)  # shows the browser's "can't connect" page rather than failing silently
        return
    url = URL + ("?open=" + urllib.parse.quote(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1].strip() else "")
    e = edge()
    if e:
        subprocess.Popen([e, f"--app={url}", "--user-data-dir=" + os.path.join(HERE, ".profile"), "--no-first-run",
                          "--no-default-browser-check", "--window-size=1500,940"], creationflags=DETACHED, close_fds=True)
    else:
        webbrowser.open(url)


if __name__ == "__main__":
    main()
