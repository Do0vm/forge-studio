"""Forge Studio tests for the v0.2 tools: QA scan, terminal sessions, model hub helpers and the <think> tag router.
Offline only (no Hugging Face or Ollama calls). Standard library only:  python -m unittest discover -s tests
"""
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from studio import ai, hub, qa, term  # noqa: E402

# Risky-looking code for the scanner is assembled at runtime, so this test file itself stays clean.
EV = "ev" + "al("
SECRET_LINE = "api_" + "key = '" + "NOTAREALVALUE" * 2 + "'\n"


def write(root, files):
    for rel, text in files.items():
        p = os.path.join(root, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)


def think_split(chunks):
    """Feed chunks through the router -> (answer text, thinking text)."""
    t, ans, th = ai._ThinkTags(), [], []
    for c in chunks:
        for piece in t.feed(c):
            (th.append(piece["think"]) if isinstance(piece, dict) else ans.append(piece))
    for piece in t.flush():
        (th.append(piece["think"]) if isinstance(piece, dict) else ans.append(piece))
    return "".join(ans), "".join(th)


class ThinkTags(unittest.TestCase):
    def test_plain_text_passes_through(self):
        self.assertEqual(think_split(["Hello ", "world"]), ("Hello world", ""))

    def test_think_block_is_routed(self):
        self.assertEqual(think_split(["<think>plan it</think>The answer"]), ("The answer", "plan it"))

    def test_tags_split_across_chunks(self):
        chunks = ["<thi", "nk>step one", " step two</th", "ink>", "Done."]
        self.assertEqual(think_split(chunks), ("Done.", "step one step two"))

    def test_unclosed_think_stays_thinking(self):
        self.assertEqual(think_split(["<think>still going"]), ("", "still going"))

    def test_lone_angle_bracket_is_not_swallowed(self):
        self.assertEqual(think_split(["a < b and c <", "d"]), ("a < b and c <d", ""))


class Hub(unittest.TestCase):
    def test_parse_quant(self):
        cases = {
            "Qwen3.5-9B-Q4_K_M.gguf": "Q4_K_M",
            "Qwen3-Coder-30B-A3B-Instruct-UD-IQ3_XXS.gguf": "UD-IQ3_XXS",
            "model.IQ4_NL.gguf": "IQ4_NL",
            "gemma-q4_0.gguf": "Q4_0",
            "BF16/model-BF16-00001-of-00002.gguf": "BF16",
            "Q8_0/x-Q8_0.gguf": "Q8_0",
            "gpt-oss-20b-MXFP4.gguf": "MXFP4",
            "readme.gguf": None,
        }
        for name, want in cases.items():
            with self.subTest(name=name):
                self.assertEqual(hub.parse_quant(name), want)

    def test_split_name(self):
        self.assertEqual(hub.split_name("hf.co/unsloth/Qwen3.5-4B-GGUF:Q4_K_M"), ("unsloth/Qwen3.5-4B-GGUF", "Q4_K_M"))
        self.assertEqual(hub.split_name("hf.co/owner/repo"), ("owner/repo", "latest"))
        self.assertEqual(hub.split_name("llama3.2:3b"), (None, "3b"))
        self.assertEqual(hub.split_name("mistral"), (None, "latest"))

    def test_fit_labels(self):
        hw = {"vram": 8.0, "ram": 15.9}  # GB, like hub.hardware() reports
        self.assertEqual(hub.fit(5.0e9, hw), "gpu")
        self.assertEqual(hub.fit(12.8e9, hw), "split")
        self.assertEqual(hub.fit(21e9, hw), "too_big")
        self.assertEqual(hub.fit(5.0e9, {"vram": 0, "ram": 15.9}), "split")

    def test_repo_groups_quants_and_skips_extras(self):
        fake = {"siblings": [
            {"rfilename": "m-Q4_K_M.gguf", "size": 5_000_000_000, "lfs": {"sha256": "abc"}},
            {"rfilename": "m-UD-IQ3_XXS.gguf", "size": 3_000_000_000, "lfs": {"sha256": "def"}},
            {"rfilename": "BF16/m-BF16-00001-of-00002.gguf", "size": 9_000_000_000},
            {"rfilename": "BF16/m-BF16-00002-of-00002.gguf", "size": 9_000_000_000},
            {"rfilename": "mmproj-F16.gguf", "size": 800_000_000},
            {"rfilename": "README.md", "size": 10}],
            "cardData": {"license": "apache-2.0"}, "lastModified": "2026-12-01"}
        r = self.fake_repo(fake, default="abc")
        self.assertEqual([q["quant"] for q in r["quants"]], ["UD-IQ3_XXS", "Q4_K_M", "BF16"])
        bf16 = r["quants"][2]
        self.assertTrue(bf16["split"])
        self.assertEqual(bf16["size"], 18_000_000_000)
        self.assertEqual(r["quants"][1]["sha"], "abc")
        self.assertEqual(r["quants"][1]["ollama"], "hf.co/someone/Model-abliterated-GGUF:Q4_K_M")
        self.assertTrue(r["vision"])
        self.assertTrue(r["uncensored"])
        self.assertEqual(r["license"], "apache-2.0")
        self.assertTrue(r["quants"][1]["default"])

    def fake_repo(self, fake, default=None, rid="someone/Model-abliterated-GGUF"):
        saved = hub._get, hub.hardware, hub.default_digest
        hub._get = lambda url, timeout=20: fake
        hub.hardware = lambda: {"vram": 8.0, "ram": 15.9, "gpu": "test"}
        hub.default_digest = lambda rid: default
        try:
            return hub.repo(rid)
        finally:
            hub._get, hub.hardware, hub.default_digest = saved

    def test_bare_k_quant_installs_only_as_the_default_file(self):
        fake = {"siblings": [{"rfilename": "g-Q4_K.gguf", "size": 7_380_000_000, "lfs": {"sha256": "k4"}},
                             {"rfilename": "g-bf16.gguf", "size": 23_800_000_000, "lfs": {"sha256": "bf"}}]}
        q4 = self.fake_repo(fake, default="k4", rid="o/g-GGUF")["quants"][0]
        self.assertEqual((q4["quant"], q4["ollama"]), ("Q4_K", "hf.co/o/g-GGUF"))
        q4 = self.fake_repo(fake, default="bf", rid="o/g-GGUF")["quants"][0]
        self.assertIsNone(q4["ollama"])
        bf = self.fake_repo(fake, default=None, rid="o/g-GGUF")["quants"][1]
        self.assertEqual(bf["ollama"], "hf.co/o/g-GGUF:BF16")
        self.assertTrue(hub.TAGLESS.match("q5_k") and not hub.TAGLESS.match("Q4_K_M") and not hub.TAGLESS.match("Q6_K"))

    def test_repo_id_is_checked_before_any_request(self):
        def no_network(url, timeout=20):
            raise AssertionError("bad id reached the network: " + url)
        saved, hub._get = hub._get, no_network
        self.addCleanup(setattr, hub, "_get", saved)
        for bad in ("", "noslash", "a/b/c", "../etc", "a/..", "owner/..x", "a b/c", ".hidden/x"):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                hub.repo(bad)


class QA(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="studio-qa-")

    def tearDown(self):
        shutil.rmtree(self.root, ignore_errors=True)

    def scan(self, files):
        write(self.root, files)
        log = []
        rep = qa.scan(self.root, emit=log.append)
        self.assertTrue(log and log[-1].startswith("done"))
        return rep

    def msgs(self, rep, cat=None):
        return [(f["msg"], os.path.basename(f["file"]), f["line"]) for f in rep["findings"] if cat in (None, f["cat"])]

    def test_report_shape(self):
        rep = self.scan({"app.py": "def main():\n    return 1\n"})
        self.assertEqual([c["id"] for c in rep["categories"]], [c[0] for c in qa.CATS])
        self.assertTrue(0 <= rep["overall"] <= 100)
        for c in rep["categories"]:
            self.assertIn(c["state"], ("pass", "partial", "low"))
        self.assertIn("note", rep)

    def test_risky_code_is_found_with_its_line(self):
        rep = self.scan({"app.py": "import os\n\nx = " + EV + "input())\n" + SECRET_LINE})
        found = self.msgs(rep, "security")
        self.assertIn(("eval() runs arbitrary code", "app.py", 3), found)
        self.assertIn(("Hard-coded secret-looking value", "app.py", 4), found)
        sec = next(c for c in rep["categories"] if c["id"] == "security")
        self.assertGreaterEqual(sec["high"], 2)
        self.assertLess(sec["score"], 80)

    def test_words_inside_strings_and_comments_are_not_code(self):
        src = "MSG = '" + EV + "is dangerous'\n# never call " + EV + "x)\ndef ok():\n    return MSG\n"
        rep = self.scan({"app.py": src})
        self.assertNotIn("eval() runs arbitrary code", [m for m, _, _ in self.msgs(rep)])

    def test_escaped_innerhtml_is_not_flagged(self):
        js = ("function a(el, v) { el.innerHTML = `<b>${esc(v)}</b>`; }\n"
              "function b(el, v) { el.innerHTML = `<b>${v}</b>`; }\n")
        rep = self.scan({"web/ui.js": js})
        lines = [ln for m, f, ln in self.msgs(rep, "security") if m.startswith("innerHTML")]
        self.assertEqual(lines, [2])

    def test_import_cycle_is_a_design_finding(self):
        rep = self.scan({"a.py": "import b\n", "b.py": "import a\n"})
        self.assertTrue(any("cycle" in m.lower() for m, _, _ in self.msgs(rep, "design")), self.msgs(rep, "design"))

    def test_html_accessibility(self):
        rep = self.scan({"index.html": "<!doctype html><html><body><img src=\"x.png\"><button onclick=\"go()\">Go</button></body></html>\n"})
        ui = [m for m, _, _ in self.msgs(rep, "ui")]
        self.assertIn("Image without alt text", ui)
        self.assertIn("Inline event handler", ui)

    def test_test_command_detection(self):
        write(self.root, {"tests/test_x.py": "import unittest\n"})
        self.assertEqual(qa.test_command(self.root), "python -m unittest discover -s tests -v")
        write(self.root, {"package.json": '{"scripts": {"test": "jest"}}'})
        self.assertEqual(qa.test_command(self.root), "npm test")
        empty = tempfile.mkdtemp(prefix="studio-qa-")
        try:
            self.assertEqual(qa.test_command(empty), "")
        finally:
            shutil.rmtree(empty, ignore_errors=True)

    def test_cycles_helper(self):
        cyc = qa._cycles({"a": {"b"}, "b": {"c"}, "c": {"a"}, "d": {"a"}})
        self.assertEqual(cyc, [["a", "b", "c"]])
        self.assertEqual(qa._cycles({"a": {"b"}, "b": set()}), [])


@unittest.skipUnless(os.name == "nt", "the terminal runs PowerShell/cmd (Windows)")
class Terminal(unittest.TestCase):
    def setUp(self):
        self.root = tempfile.mkdtemp(prefix="studio-term-")
        os.makedirs(os.path.join(self.root, "sub"))
        self.s = term.Session("t", os.path.realpath(self.root))

    def tearDown(self):
        self.s.kill()
        shutil.rmtree(self.root, ignore_errors=True)

    def run_cmd(self, cmd, shell="powershell"):
        out, err, end = [], [], None
        for ev in self.s.run(cmd, shell):
            if ev["t"] == "out":
                out.append(ev["s"])
            elif ev["t"] == "err":
                err.append(ev["s"])
            else:
                end = ev
        return "".join(out), "".join(err), end

    def test_output_and_exit_code(self):
        out, _, end = self.run_cmd("Write-Output 'hi there'")
        self.assertIn("hi there", out)
        self.assertEqual(end["code"], 0)

    def test_program_exit_code_passes_through(self):
        _, _, end = self.run_cmd(f'& "{sys.executable}" -c "import sys; sys.exit(3)"')
        self.assertEqual(end["code"], 3)

    def test_stderr_is_separate(self):
        out, err, _ = self.run_cmd(f'& "{sys.executable}" -c "import sys; print(1); print(2, file=sys.stderr)"')
        self.assertIn("1", out)
        self.assertIn("2", err)

    def test_cd_sticks_and_bad_cd_fails(self):
        _, _, end = self.run_cmd("cd sub")
        self.assertEqual(end["code"], 0)
        self.assertEqual(os.path.normcase(self.s.cwd), os.path.normcase(os.path.realpath(os.path.join(self.root, "sub"))))
        out, _, _ = self.run_cmd("(Get-Location).Path")
        self.assertTrue(out.strip().lower().endswith("sub"))
        _, err, end = self.run_cmd("cd no-such-folder")
        self.assertEqual(end["code"], 1)
        self.assertIn("no such folder", err)

    def test_cmd_shell(self):
        out, _, end = self.run_cmd("echo from-cmd", "cmd")
        self.assertIn("from-cmd", out)
        self.assertEqual(end["code"], 0)

    def test_history_keeps_latest_first_without_repeats(self):
        for c in ("cd", "cd sub", "cd"):
            self.run_cmd(c)
        self.assertEqual(self.s.history[:2], ["cd", "cd sub"])

    def test_stdin_is_closed(self):
        _, _, end = self.run_cmd(f'& "{sys.executable}" -c "import sys; print(repr(sys.stdin.read()))"')
        self.assertEqual(end["code"], 0)


if __name__ == "__main__":
    unittest.main()
