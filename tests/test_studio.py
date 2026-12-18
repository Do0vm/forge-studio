"""Forge Studio tests: code analysis, and the server's safety rules (host/origin checks, workspace confinement,
secret handling, save conflicts and backups). Standard library only:  python -m unittest discover -s tests
"""
import http.client
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)

TMP = tempfile.mkdtemp(prefix="studio-test-")
os.environ["STUDIO_DATA"] = os.path.join(TMP, "data")
os.environ["STUDIO_PORT"] = "8839"
import server  # noqa: E402
from studio import analyze  # noqa: E402

PORT = 8839
WS = os.path.join(TMP, "ws")
# fake secrets, built at runtime so no token-shaped literal sits in the source
FAKE_KEY = "sk-" + "ant-" + "NOTAREALKEY" * 3
FAKE_PAT = "gh" + "p_" + "fake0" * 8


def make_workspace():
    os.makedirs(os.path.join(WS, "pkg"), exist_ok=True)
    files = {
        "main.py": "from pkg import util\nimport pkg.store as store\n\n\ndef run():\n    util.helper()\n    store.save()\n\n\nif __name__ == '__main__':\n    run()\n",
        "pkg/__init__.py": "",
        "pkg/util.py": "def helper():\n    return 1\n\n\nclass Thing:\n    def go(self):\n        return helper()\n",
        "pkg/store.py": "from .util import helper\n\n\ndef save():\n    return helper()\n",
        "web/app.js": "import {x} from './lib.js';\nfunction start() { x(); }\n",
        "web/lib.js": "export function x() { return 1; }\n",
        "web/index.html": "<script src=\"app.js\"></script>\n",
        "broken.py": "def oops(:\n    pass\n",
        ".env": f"API_KEY={FAKE_KEY}\n",
        "config.py": f"OWNER_PAT = '{FAKE_PAT}'\n",
    }
    for rel, text in files.items():
        p = os.path.join(WS, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8") as f:
            f.write(text)


class Analyze(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        make_workspace()
        cls.g = analyze.analyze(WS)

    def test_files_and_languages(self):
        paths = {f["path"] for f in self.g["files"]}
        self.assertTrue({"main.py", "pkg/util.py", "pkg/store.py", "web/app.js", "web/lib.js", "web/index.html"} <= paths)
        self.assertIn("python", self.g["stats"]["langs"])

    def test_python_imports_resolve(self):
        imp = {tuple(e) for e in self.g["imports"]}
        self.assertIn(("main.py", "pkg/util.py"), imp)
        self.assertIn(("main.py", "pkg/store.py"), imp)
        self.assertIn(("pkg/store.py", "pkg/util.py"), imp)

    def test_js_and_html_imports_resolve(self):
        imp = {tuple(e) for e in self.g["imports"]}
        self.assertIn(("web/app.js", "web/lib.js"), imp)
        self.assertIn(("web/index.html", "web/app.js"), imp)

    def test_symbols_and_calls(self):
        names = {s["qual"] for s in self.g["symbols"]}
        self.assertTrue({"run", "helper", "Thing", "Thing.go", "save"} <= names)
        calls = {(a.split("::")[1], b.split("::")[1]) for a, b, _ in self.g["calls"]}
        self.assertIn(("run", "helper"), calls)
        self.assertIn(("Thing.go", "helper"), calls)

    def test_layers_start_at_entry_points(self):
        layer = {f["path"]: f["layer"] for f in self.g["files"]}
        self.assertEqual(layer["main.py"], 0)
        self.assertGreater(layer["pkg/util.py"], 0)

    def test_syntax_error_is_a_problem_not_a_crash(self):
        self.assertTrue(any(p["file"] == "broken.py" for p in self.g["problems"]))


def request(method, path, body=None, headers=None):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    h = {"Host": f"127.0.0.1:{PORT}"}
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    if data:
        h["Content-Type"] = "application/json"
    c.request(method, path, body=data, headers=h)
    r = c.getresponse()
    raw = r.read()
    try:
        return r.status, json.loads(raw)
    except ValueError:
        return r.status, raw


def post(path, body):
    return request("POST", path, body, {"X-Studio": "1", "Origin": f"http://127.0.0.1:{PORT}"})


class Server(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        make_workspace()
        cls.httpd = server.StudioServer(("127.0.0.1", PORT), server.H)
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        st, j = post("/api/ws/open", {"path": WS})
        assert st == 200, j

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        shutil.rmtree(TMP, ignore_errors=True)

    def test_foreign_host_refused(self):
        st, _ = request("GET", "/api/state", headers={"Host": "evil.example"})
        self.assertEqual(st, 403)

    def test_post_needs_studio_header_and_origin(self):
        st, _ = request("POST", "/api/settings", {"font_size": 20})
        self.assertEqual(st, 403)
        st, _ = request("POST", "/api/settings", {"font_size": 20}, {"X-Studio": "1", "Origin": "https://evil.example"})
        self.assertEqual(st, 403)

    def test_settings_whitelist(self):
        st, j = post("/api/settings", {"font_size": 15, "roots": ["C:\\"]})
        self.assertEqual(st, 200)
        self.assertEqual(j["settings"]["font_size"], 15)
        self.assertNotIn("C:\\", j["settings"]["roots"])

    def test_read_inside_workspace(self):
        st, j = request("GET", "/api/file?path=" + os.path.join(WS, "main.py"))
        self.assertEqual(st, 200)
        self.assertIn("def run", j["text"])

    def test_read_outside_workspace_refused(self):
        outside = os.path.join(TMP, "outside.txt")
        with open(outside, "w") as f:
            f.write("private")
        st, _ = request("GET", "/api/file?path=" + outside)
        self.assertEqual(st, 403)
        st, _ = request("GET", "/api/file?path=" + os.path.join(WS, "..", "outside.txt"))
        self.assertEqual(st, 403)

    def test_drive_root_and_profile_cannot_be_opened(self):
        st, _ = post("/api/ws/open", {"path": os.path.splitdrive(TMP)[0] + "\\"})
        self.assertEqual(st, 400)
        if os.environ.get("USERPROFILE"):
            st, _ = post("/api/ws/open", {"path": os.environ["USERPROFILE"]})
            self.assertEqual(st, 400)

    def test_secret_files_never_go_to_the_ai(self):
        ctx = {"files": [{"path": os.path.join(WS, ".env")}, {"path": os.path.join(WS, "config.py")}]}
        text, used, skipped = server.build_context(ctx, cloud=True)
        self.assertTrue(any(".env" in s for s in skipped))
        self.assertNotIn(FAKE_KEY, text)
        self.assertNotIn(FAKE_PAT, text)  # secret-looking string redacted
        self.assertIn("[redacted secret]", text)

    def test_context_outside_workspace_refused(self):
        with self.assertRaises(PermissionError):
            server.build_context({"files": [{"path": os.path.join(TMP, "outside.txt")}]}, cloud=False)

    def test_save_conflict_and_backup(self):
        p = os.path.join(WS, "pkg", "util.py")
        st, j = request("GET", "/api/file?path=" + p)
        old = j["mtime"]
        time.sleep(0.05)
        with open(p, "a", encoding="utf-8") as f:  # someone else changes the file
            f.write("# changed elsewhere\n")
        st, j = post("/api/save", {"path": p, "text": "x = 1\n", "mtime": old})
        self.assertTrue(j.get("conflict"))
        st, j = post("/api/save", {"path": p, "text": "x = 1\n", "mtime": old, "force": True})
        self.assertTrue(j.get("ok"))
        with open(p, encoding="utf-8") as f:
            self.assertEqual(f.read(), "x = 1\n")
        hist = os.path.join(os.environ["STUDIO_DATA"], "history")
        self.assertTrue(any("util.py" in n for _, _, fs in os.walk(hist) for n in fs))

    def test_save_outside_workspace_refused(self):
        st, _ = post("/api/save", {"path": os.path.join(TMP, "evil.py"), "text": "x"})
        self.assertEqual(st, 403)

    def test_graph_endpoint(self):
        st, j = request("GET", "/api/graph?root=" + WS)
        self.assertEqual(st, 200)
        self.assertGreaterEqual(j["stats"]["files"], 6)

    def test_mock_chat_streams_an_edit_block(self):
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=20)
        body = json.dumps({"model": "mock", "messages": [{"role": "user", "content": "hi"}],
                           "context": {"files": [{"path": os.path.join(WS, "main.py")}]}}).encode()
        c.request("POST", "/api/chat", body=body, headers={"Host": f"127.0.0.1:{PORT}", "X-Studio": "1", "Content-Type": "application/json"})
        r = c.getresponse()
        events = [json.loads(line) for line in r.read().decode().splitlines() if line.strip()]
        self.assertEqual(events[0]["t"], "meta")
        self.assertEqual(events[-1]["t"], "done")
        text = "".join(e.get("text", "") for e in events if e["t"] == "chunk")
        self.assertIn("```edit", text)

    def stream(self, path, body, headers=None):
        c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=60)
        h = {"Host": f"127.0.0.1:{PORT}", "X-Studio": "1", "Origin": f"http://127.0.0.1:{PORT}", "Content-Type": "application/json"}
        h.update(headers or {})
        c.request("POST", path, body=json.dumps(body).encode(), headers=h)
        r = c.getresponse()
        raw = r.read().decode()
        c.close()
        if r.status != 200:
            return r.status, raw
        return r.status, [json.loads(line) for line in raw.splitlines() if line.strip()]

    def test_mock_chat_streams_thinking_before_the_answer(self):
        st, events = self.stream("/api/chat", {"model": "mock", "messages": [{"role": "user", "content": "hi"}], "context": {}})
        kinds = [e["t"] for e in events]
        self.assertIn("think", kinds)
        self.assertLess(kinds.index("think"), kinds.index("chunk"))

    def test_terminal_refuses_other_sites(self):
        for h in ({"X-Studio": ""}, {"Origin": "https://evil.example"}):
            st, _ = self.stream("/api/term/run", {"cmd": "echo pwned", "id": "t1", "cwd": WS}, h)
            self.assertEqual(st, 403, h)

    @unittest.skipUnless(os.name == "nt", "the terminal runs PowerShell (Windows)")
    def test_terminal_runs_in_the_folder_it_is_given(self):
        st, events = self.stream("/api/term/run", {"cmd": "(Get-Location).Path", "id": "t2", "cwd": WS})
        self.assertEqual(st, 200)
        out = "".join(e.get("s", "") for e in events if e["t"] == "out")
        self.assertEqual(os.path.normcase(out.strip()), os.path.normcase(os.path.realpath(WS)))
        self.assertEqual(events[-1]["t"], "exit")
        self.assertEqual(events[-1]["code"], 0)
        st, j = request("GET", "/api/term/state?id=t2")
        self.assertEqual(j["history"][0], "(Get-Location).Path")

    def test_qa_scan_streams_log_then_report(self):
        st, events = self.stream("/api/qa/scan", {"root": WS})
        self.assertEqual(st, 200)
        self.assertEqual(events[0]["t"], "log")
        rep = events[-1]["report"]
        self.assertEqual(events[-1]["t"], "report")
        self.assertEqual(len(rep["categories"]), 8)
        self.assertTrue(any(f["file"].endswith("broken.py") for f in rep["findings"]))

    def test_qa_scan_outside_workspace_refused(self):
        st, _ = self.stream("/api/qa/scan", {"root": os.path.dirname(ROOT)})
        self.assertEqual(st, 403)

    def test_model_updates_endpoint_and_seen(self):
        saved = server.hub.check, server.hub.discover
        try:
            server.hub.check = lambda names, settings=None: {n: {"state": "current"} for n in names}
            server.hub.discover = lambda kind, settings=None, limit=48: []
            st, j = request("GET", "/api/hub/updates")
            self.assertEqual(st, 200)
            self.assertIn("updates", j)
            self.assertIn("new_models", j)
            for _ in range(100):
                if not server.hub.UPDATES.busy:
                    break
                time.sleep(0.02)
            st, j = post("/api/hub/seen", {"ids": ["a/b"]})
            self.assertEqual((st, j.get("ok")), (200, True))
            st, _ = request("POST", "/api/hub/updates", {})
            self.assertEqual(st, 403)  # needs the Studio header like every POST
        finally:
            server.hub.check, server.hub.discover = saved

    def test_model_picks_listed(self):
        st, j = request("GET", "/api/hub/picks")
        self.assertEqual(st, 200)
        self.assertTrue(j["picks"])
        self.assertTrue(all("/" in p["repo"] and p["quant"] for p in j["picks"]))
        self.assertTrue(all(p["ollama"].startswith("hf.co/" + p["repo"]) for p in j["picks"]))


if __name__ == "__main__":
    unittest.main()
