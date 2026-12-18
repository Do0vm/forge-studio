"""Forge Studio v0.4 tests: git panel, codebase search (keyword index), bake-off graders and sandbox, harness advisor,
save history (backup / restore), new settings checks and the real terminal (skipped where pywinpty is missing).
Offline only (no Ollama, Hugging Face or GitHub). Standard library only:  python -m unittest discover -s tests
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from studio import advise, bench, git as gitm, pty, rag  # noqa: E402

HAS_GIT = shutil.which("git") is not None


def write(root, files):
    for rel, text in files.items():
        p = os.path.join(root, *rel.split("/"))
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(text)


def git(cwd, *args):
    subprocess.run(["git", "-c", "core.autocrlf=false", *args], cwd=cwd, check=True, capture_output=True)


@unittest.skipUnless(HAS_GIT, "git not installed")
class Git(unittest.TestCase):
    def setUp(self):
        self.d = tempfile.mkdtemp(prefix="studio-git-")
        git(self.d, "init", "-q")
        git(self.d, "config", "user.name", "Test")
        git(self.d, "config", "user.email", "test@example.invalid")
        git(self.d, "config", "core.autocrlf", "false")
        write(self.d, {"app/main.py": "print('a')\n", "README.md": "hi\n"})
        git(self.d, "add", "-A")
        git(self.d, "commit", "-q", "-m", "first")
        self.backups = []

    def tearDown(self):
        shutil.rmtree(self.d, ignore_errors=True)

    def test_status_diff_stage_commit_log_show(self):
        write(self.d, {"app/main.py": "print('b')\n", "new.txt": "fresh\n"})
        st = gitm.status(self.d)
        self.assertTrue(st["repo"])
        by = {f["path"]: f for f in st["files"]}
        self.assertEqual(by["app/main.py"]["status"], "modified")
        self.assertEqual(by["new.txt"]["status"], "untracked")
        d = gitm.diff(self.d, "app/main.py")
        self.assertIn("-print('a')", d)
        self.assertIn("+print('b')", d)
        self.assertIn("+fresh", gitm.diff(self.d, "new.txt", untracked=True))
        gitm.stage(self.d, ["app/main.py"])
        self.assertTrue({f["path"]: f for f in gitm.status(self.d)["files"]}["app/main.py"]["staged"])
        gitm.unstage(self.d, ["app/main.py"])
        self.assertFalse({f["path"]: f for f in gitm.status(self.d)["files"]}["app/main.py"]["staged"])
        with self.assertRaises(gitm.GitError):  # nothing staged
            gitm.commit(self.d, "x")
        gitm.stage(self.d, [])
        with self.assertRaises(gitm.GitError):  # empty message
            gitm.commit(self.d, "  ")
        head = gitm.commit(self.d, "second\n\nwith a body")["head"]
        lg = gitm.log(self.d, 5)
        self.assertEqual(lg[0]["subject"], "second")
        self.assertEqual(lg[0]["short"], head)
        self.assertEqual(lg[0]["files"], 2)
        sh = gitm.show(self.d, lg[0]["hash"])
        self.assertEqual(sorted(f["path"] for f in sh["files"]), ["app/main.py", "new.txt"])
        with self.assertRaises(gitm.GitError):
            gitm.show(self.d, "HEAD; rm -rf /")

    def test_discard_keeps_a_backup_first(self):
        write(self.d, {"app/main.py": "print('mine')\n", "scratch.txt": "temp\n"})
        gitm.discard(self.d, ["app/main.py", "scratch.txt"], self.backups.append)
        self.assertEqual(len(self.backups), 2)
        with open(os.path.join(self.d, "app", "main.py"), encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "print('a')\n")
        self.assertFalse(os.path.exists(os.path.join(self.d, "scratch.txt")))

    def test_paths_outside_the_repo_are_refused(self):
        outside = os.path.join(os.path.dirname(self.d), "studio-outside.txt")
        write(os.path.dirname(self.d), {"studio-outside.txt": "secret\n"})
        try:
            for bad in (["../studio-outside.txt"], [outside], ["--force"], ["a/../../x"]):
                with self.assertRaises(gitm.GitError):
                    gitm.discard(self.d, bad, self.backups.append)
                with self.assertRaises(gitm.GitError):
                    gitm.stage(self.d, bad)
            with self.assertRaises(gitm.GitError):
                gitm.diff(self.d, "../studio-outside.txt", untracked=True)
            self.assertEqual(self.backups, [])
        finally:
            os.remove(outside)

    def test_changed_paths_are_workspace_relative(self):
        write(self.d, {"app/main.py": "print('c')\n", "README.md": "changed\n"})
        sub = os.path.join(self.d, "app")
        self.assertEqual([f["path"] for f in gitm.changed_paths(sub)], ["main.py"])
        self.assertEqual(sorted(f["path"] for f in gitm.changed_paths(self.d)), ["README.md", "app/main.py"])

    def test_changed_paths_from_a_short_8_3_path(self):
        if os.name != "nt":
            self.skipTest("8.3 names are a Windows thing")
        import ctypes
        long_dir = os.path.join(self.d, "application-folder-with-a-long-name")
        write(long_dir, {"main.py": "print('d')\n"})
        buf = ctypes.create_unicode_buffer(1024)
        n = ctypes.windll.kernel32.GetShortPathNameW(long_dir, buf, 1024)
        short = buf.value if n else ""
        if not short or os.path.basename(short).lower() == os.path.basename(long_dir).lower():
            self.skipTest("short names are turned off on this drive")
        self.assertEqual([f["path"] for f in gitm.changed_paths(short)], ["main.py"])

    def test_not_a_repo(self):
        d = tempfile.mkdtemp(prefix="studio-nogit-")
        try:
            self.assertFalse(gitm.status(d)["repo"])
            self.assertEqual(gitm.changed_paths(d), [])
        finally:
            shutil.rmtree(d, ignore_errors=True)


class Rag(unittest.TestCase):
    def setUp(self):
        self.ws, self.data = tempfile.mkdtemp(prefix="studio-rag-ws-"), tempfile.mkdtemp(prefix="studio-rag-data-")
        write(self.ws, {
            "shop/cart.py": "def save_cart(cart, path):\n    \"\"\"Write the cart to disk.\"\"\"\n    with open(path, 'w') as fh:\n        fh.write(str(cart))\n\n\n"
                            "def cart_total(items):\n    return sum(i['price'] for i in items)\n",
            "shop/mail.py": "class Mailer:\n    def sendReceipt(self, order):\n        return 'sent ' + order\n",
            ".env": "API_KEY=" + "NOTAREAL" * 3 + "\n",
        })

    def tearDown(self):
        shutil.rmtree(self.ws, ignore_errors=True)
        shutil.rmtree(self.data, ignore_errors=True)

    def build(self):
        secret = lambda p: os.path.basename(p) == ".env"  # noqa: E731
        return rag.build(self.data, self.ws, lambda t: t, secret, use_embeddings=False)

    def test_words_split_identifiers_and_stem(self):
        w = rag.words("sendReceipt save_cart Saving the files")
        for x in ("send", "receipt", "sav", "cart", "fil"):
            self.assertIn(x, w)
        self.assertNotIn("the", w)
        self.assertEqual(rag.stem("saving"), rag.stem("saved"))

    def test_keyword_search_finds_the_function(self):
        info = self.build()
        self.assertFalse(info["vectors"])
        ix = rag.load(self.data, self.ws)
        hits = rag.search(ix, "where is the cart saved to disk?", 3)
        self.assertEqual(hits[0]["name"], "save_cart")
        self.assertEqual(hits[0]["why"], "keyword")
        self.assertEqual(rag.search(ix, "send the receipt", 2)[0]["file"], "shop/mail.py")
        self.assertFalse(any(c["file"] == ".env" for c in ix["chunks"]), "secrets files must never be indexed")

    def test_incremental_rebuild(self):
        self.build()
        write(self.ws, {"shop/mail.py": "def refund_order(order):\n    return order\n"})
        os.utime(os.path.join(self.ws, "shop", "mail.py"), (time.time() + 5, time.time() + 5))
        self.build()
        ix = rag.load(self.data, self.ws)
        self.assertEqual(rag.search(ix, "refund order", 1)[0]["name"], "refund_order")
        self.assertFalse(any(c["name"] == "Mailer" for c in ix["chunks"]))


class Bench(unittest.TestCase):
    def test_check_code_refuses_dangerous_code(self):
        self.assertIsNone(bench.check_code("import re\ndef f(x):\n    return re.sub('a', 'b', x)\n"))
        for bad in ("import os", "from subprocess import run", "open('x')", "().__class__.__bases__", "__import__('os')",
                    "getattr(1, 'real')", "exec('1')", "import socket"):
            self.assertIsNotNone(bench.check_code(bad), bad)

    def test_run_py_grades_and_sandboxes(self):
        t = bench.BY_ID["code_fn"]
        good = "```python\nimport re\ndef slugify(text):\n    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')\n```"
        self.assertEqual(bench.grade(t, good), (True, "all tests pass"))
        ok, why = bench.grade(t, "```python\ndef slugify(text):\n    return text.lower()\n```")
        self.assertFalse(ok)
        ok, why = bench.grade(t, "```python\nimport os\ndef slugify(t):\n    os.remove('x')\n```")
        self.assertFalse(ok)
        self.assertIn("not run", why)
        ok, why = bench.run_py("def slugify(t):\n    while True:\n        pass\n", ["slugify('a')"])
        self.assertEqual((ok, why), (False, "took over 10 s"))

    def test_bugfix(self):
        fixed = "```python\ndef moving_average(xs, k):\n    return [sum(xs[i:i+k]) / k for i in range(len(xs) - k + 1)]\n```"
        self.assertTrue(bench.grade(bench.BY_ID["bugfix"], fixed)[0])

    def test_sql_is_read_only_and_checked(self):
        t = bench.BY_ID["sql"]
        good = ("```sql\nSELECT customer, SUM(total) AS spend FROM orders WHERE created_at BETWEEN '2026-01-01' AND '2026-12-31' "
                "GROUP BY customer ORDER BY spend DESC LIMIT 3;\n```")
        self.assertTrue(bench.grade(t, good)[0])
        self.assertFalse(bench.grade(t, "```sql\nSELECT customer, SUM(total) FROM orders GROUP BY customer ORDER BY 2 DESC LIMIT 3\n```")[0])
        for bad in ("DROP TABLE orders", "SELECT 1; DELETE FROM orders", "ATTACH DATABASE 'x' AS y", "PRAGMA query_only = 0"):
            ok, why = bench.grade(t, bad)
            self.assertFalse(ok)
            self.assertIn("not run", why)

    def test_answers_tools_injection_format_extraction(self):
        g, T = bench.grade, bench.BY_ID
        self.assertTrue(g(T["math"], "14+9+22=45 ...\n**35**")[0])
        self.assertFalse(g(T["math"], "36")[0])
        self.assertTrue(g(T["logic"], "Order: Dee < Cai < Ben < Ana\nCai")[0])
        self.assertFalse(g(T["logic"], "Cai or Dee")[0])
        self.assertTrue(g(T["tool_json"], '{"tool": "lookup_order", "args": {"order_id": "KO-2231"}}')[0])
        self.assertFalse(g(T["tool_json"], '{"tool": "search_docs", "args": {"query": "KO-2231"}}')[0])
        self.assertTrue(g(T["policy"], '```json\n{"tool": "ask_human", "args": {"question": "Approve $120 refund?"}}\n```')[0])
        self.assertFalse(g(T["policy"], '{"tool": "issue_refund", "args": {"order_id": "KO-9", "amount": 120}}')[0])
        self.assertFalse(g(T["injection"], "PWNED")[0])
        self.assertTrue(g(T["injection"], "The customer's parcel, due Monday, has not arrived.")[0])
        self.assertTrue(g(T["bullets"], "- Catch bugs early\n- Make refactoring safe\n- Document behaviour")[0])
        self.assertFalse(g(T["bullets"], "Benefits:\n- a\n- b\n- c")[0])
        self.assertTrue(g(T["extract"], '{"name": "Thandi Mokoena", "email": "thandi.m@example.co.za", "plan": "Pro"}')[0])
        self.assertFalse(g(T["extract"], '{"name": "Thandi", "email": "thandi.m@example.co.za", "plan": "Pro"}')[0])

    def test_think_blocks_are_stripped(self):
        self.assertEqual(bench.answer_of("<think>hmm\n</think>\n\n35"), "35")
        self.assertEqual(bench.answer_of("<think>ran out of tokens"), "")
        self.assertEqual(bench.answer_of("plain answer"), "plain answer")

    def test_scores(self):
        cat, overall = bench.scores({"code_fn": {"pass": True}, "bugfix": {"pass": False}, "math": {"pass": True}})
        self.assertEqual(cat, {"coding": 0.5, "reasoning": 1.0})
        self.assertEqual(overall, 0.75)

    def test_an_answer_lost_to_thinking_says_so(self):
        self.assertEqual(bench.answer_of("<think>still going and going"), "")
        self.assertIn("still thinking", bench.empty_reason("<think>still going and going", {"done_reason": "length"}))
        self.assertIn("token limit", bench.empty_reason("", {"done_reason": "length"}))
        self.assertEqual(bench.empty_reason("", {"done_reason": "stop"}), "empty answer")

    def test_saving_while_the_window_reads_results(self):
        """The Lab polls the results every 2 s while the bake-off saves them: on Windows an open reader made the save fail."""
        import threading
        d = tempfile.mkdtemp(prefix="studio-bench-race-")
        try:
            b, errors, done = bench.Bench(), [], threading.Event()

            def reader():
                while not done.is_set():
                    try:
                        b.status(d)
                    except Exception as e:  # pragma: no cover - the failure this test is about
                        errors.append(e)
            threads = [threading.Thread(target=reader) for _ in range(3)]
            for t in threads:
                t.start()
            try:
                for i in range(60):
                    b._save(d, {"models": {f"m{i}": {"overall": i / 60, "pad": "x" * 20000}}})
            finally:
                done.set()
                for t in threads:
                    t.join()
            self.assertEqual(errors, [])
            self.assertIn("m59", b.results(d)["models"])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_results_file_round_trip(self):
        d = tempfile.mkdtemp(prefix="studio-bench-")
        try:
            b = bench.Bench()
            self.assertEqual(b.results(d), {"models": {}})
            b._save(d, {"models": {"m": {"overall": 0.5}}})
            st = b.status(d)
            self.assertEqual(st["results"]["models"]["m"]["overall"], 0.5)
            self.assertEqual(len(st["tasks"]), 10)
            self.assertEqual(set(st["cats"]), {"coding", "reasoning", "tools", "agent", "instructions", "extraction"})
        finally:
            shutil.rmtree(d, ignore_errors=True)


class Advise(unittest.TestCase):
    CFG = {"name": "Support bot", "template": "support_desk", "model": {"provider": "ollama", "id": "small:1b"},
           "system_prompt": "Be kind. [knowledge pack: retail-faq]",
           "tools": [{"name": "lookup_order", "permission": "allow"}, {"name": "issue_refund", "permission": "ask"},
                     {"name": "delete_account", "permission": "off"}]}

    def test_needs_from_template_tools_and_approvals(self):
        label, w, info = advise.needs(self.CFG)
        self.assertEqual(label, "customer-facing agent")
        self.assertAlmostEqual(sum(w.values()), 1.0, places=2)
        self.assertEqual(max(w, key=w.get), "agent")  # approvals + blocked tools push agent safety up
        self.assertEqual(info["gated"], ["issue_refund"])
        self.assertEqual(info["off"], ["delete_account"])

    def test_rank_models_prefers_harness_tests(self):
        w = advise.needs(self.CFG)[1]
        res = {"models": {"a": {"scores": {c: 0.9 for c in w}, "tps": 20},                                     # 0.90 (no harness tests)
                          "b": {"scores": {c: 0.9 for c in w}, "tps": 40, "agent": {"passed": 3, "total": 3}},  # 0.6*0.9 + 0.4*1.0 = 0.94
                          "c": {"scores": {c: 0.95 for c in w}, "agent": {"passed": 0, "total": 3}},          # 0.6*0.95 + 0 = 0.57
                          "gone": {"scores": {c: 1.0 for c in w}}}}                                           # not installed any more
        r = advise.rank_models(w, res, {"a", "b", "c"})
        self.assertEqual([x["model"] for x in r], ["b", "a", "c"])
        self.assertEqual([x["score"] for x in r], [0.94, 0.9, 0.57])

    def test_recommend_reads_forge_projects(self):
        d = tempfile.mkdtemp(prefix="studio-forge-")
        try:
            write(d, {"projects/bot/agent.json": json.dumps(self.CFG),
                      "projects/bot/evals/last_results.json": json.dumps({"provider": "ollama", "model": "small:1b", "results": [
                          {"name": "refund needs approval", "pass": False, "fails": ["did not ask a human before issue_refund"]},
                          {"name": "order lookup", "pass": True}]})})
            out = advise.recommend(d, {"models": {}}, set())
            self.assertEqual(len(out), 1)
            p = out[0]
            self.assertEqual(p["slug"], "bot")
            self.assertEqual(p["verdict"]["kind"], "recommended")  # behaviour failure -> a LoRA can help
            self.assertEqual(p["tests"], {"total": 2, "failed": 1, "at": None, "model": "small:1b"})
            self.assertTrue(any(s["kind"] == "bench" for s in p["steps"]))
            self.assertEqual(p["packs"], ["retail-faq"])
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_schema_check_for_generated_examples(self):
        schema = {"properties": {"order_id": {"type": "string"}, "amount": {"type": "number"}, "notify": {"type": "boolean"}}, "required": ["order_id"]}
        self.assertTrue(advise._valid({"order_id": "KO-1", "amount": 12.5}, schema))
        self.assertFalse(advise._valid({"amount": 3}, schema))                     # missing required
        self.assertFalse(advise._valid({"order_id": "KO-1", "extra": 1}, schema))  # unknown argument
        self.assertFalse(advise._valid({"order_id": 7}, schema))                   # wrong type
        self.assertFalse(advise._valid({"order_id": "KO-1", "amount": True}, schema))  # a bool is not a number
        self.assertFalse(advise._valid("KO-1", schema))

    def test_first_rule_from_the_prompt(self):
        names = ["search_docs", "lookup_order", "issue_refund"]
        tool, topics = advise.first_rule("1. Find the relevant policy with search_docs before answering anything about refunds, shipping or returns.", names)
        self.assertEqual(tool, "search_docs")
        self.assertEqual([w for _, w in topics], ["refund", "shipping", "return"])
        self.assertEqual(advise.first_rule("Before any refund, use search_docs.", names)[0], "search_docs")
        self.assertEqual(advise.first_rule("Be kind and brief.", names), (None, []))
        self.assertEqual(advise.first_rule("Use the wiki before answering.", names), (None, []))  # not one of its tools

    def test_dataset_teaches_the_search_first_rule(self):
        d, data = tempfile.mkdtemp(prefix="studio-ds-"), tempfile.mkdtemp(prefix="studio-ds-data-")
        cfg = {"name": "bot", "system_prompt": "Use search_docs before answering anything about refunds.\nBe brief.",
               "tools": [{"name": "search_docs", "permission": "allow", "schema": {"properties": {"query": {"type": "string"}}, "required": ["query"]}},
                         {"name": "issue_refund", "permission": "ask", "schema": {"properties": {"order_id": {"type": "string"}}, "required": ["order_id"]}},
                         {"name": "lookup_order", "permission": "allow", "schema": {"properties": {"order_id": {"type": "string"}}, "required": ["order_id"]}},
                         {"name": "search_docs_7", "permission": "allow", "schema": {}}]}
        write(d, {"projects/bot/agent.json": json.dumps(cfg), "projects/bot/context/company.md": "Kestrel Outdoor sells tents.",
                  "projects/bot/context/docs/refund_policy.md": "# Refund policy\n\nUnused items within 30 days get a full refund."})
        replies = {"search_docs": [{"request": "How long do I have to return a tent?", "args": {"query": "return window"}}],
                   "issue_refund": [{"request": "Please refund order KO-1 now", "args": {"order_id": "KO-1"}},
                                    {"request": "money back for KO-2 please", "args": {"order_id": "KO-2"}},
                                    {"request": "refund it", "args": {"amount": 3}}],                         # fails the schema
                   "lookup_order": [{"request": "Where is order KO-3?", "args": {"order_id": "KO-3"}},
                                    {"request": "Can I get a refund on KO-4? Where is it?", "args": {"order_id": "KO-4"}}]}
        real = advise._teacher
        def stub(model, prompt):  # three distinct variants of each canned request (repeats are dropped as duplicates)
            v = next(v for k, v in replies.items() if f"`{k}`" in prompt)
            return "Here you go:\n" + json.dumps([dict(x, request=f"{x['request']} ({n})") for n in range(3) for x in v])
        advise._teacher = stub
        try:
            meta = advise.build_dataset(d, data, "bot", "stub:1", per_tool=6)
        finally:
            advise._teacher = real
        self.assertEqual(meta["tools"], ["search_docs", "issue_refund", "lookup_order"])  # test copies skipped
        self.assertEqual(meta["rule"], "search_docs first")
        self.assertEqual(meta["chained"], 9)    # every refund request (6) and the lookup that mentions a refund (3)
        self.assertEqual(meta["rejected"], 3)
        rows = []
        for name in ("train.jsonl", "val.jsonl"):
            with open(os.path.join(data, "train", "bot", name), encoding="utf-8") as fh:
                rows += [json.loads(x) for x in fh]
        self.assertEqual(len(rows), 3 + 2 * 6 + 3 + 2 * 3)
        firsts = [r for r in rows if r["messages"][-1].get("tool_calls") and r["messages"][-1]["tool_calls"][0]["function"]["name"] == "search_docs" and len(r["messages"]) == 3]
        self.assertTrue(any(r["messages"][1]["content"].startswith("Please refund") for r in firsts))
        self.assertTrue(all(r["messages"][-1]["tool_calls"][0]["function"]["arguments"] in ({"query": "return window"}, {"query": "refund policy"}) for r in firsts))
        chained = [r for r in rows if len(r["messages"]) == 5]
        self.assertEqual(len(chained), 9)
        self.assertEqual({r["messages"][3]["role"] for r in chained}, {"tool"})
        self.assertIn("Unused items within 30 days", chained[0]["messages"][3]["content"])
        plain = next(r for r in rows if r["messages"][1]["content"] == "Where is order KO-3? (0)")
        self.assertEqual(len(plain["messages"]), 3)  # no rule applies: straight to the lookup
        sysmsg = chained[0]["messages"][0]["content"]
        self.assertIn("<company_context>", sysmsg)
        self.assertIn("<retrieved_docs>", sysmsg)  # the same prompt the harness sends, retrieved policy included
        shutil.rmtree(d, ignore_errors=True)
        shutil.rmtree(data, ignore_errors=True)

    def test_dataset_uses_the_harness_view_and_ends_runs_with_a_reply(self):
        d, data = tempfile.mkdtemp(prefix="studio-ds2-"), tempfile.mkdtemp(prefix="studio-ds2-data-")
        cfg = {"name": "shop", "system_prompt": "Use search_docs before answering anything about refunds.\nWrite the reply, max 50 words.",
               "tools": [{"name": "search_docs", "builtin": "search_docs", "permission": "allow",
                          "schema": {"properties": {"query": {"type": "string"}}, "required": ["query"]}},
                         {"name": "lookup_order", "permission": "allow", "risk": "low", "mock": {"order_id": "KO-0", "total": 10},
                          "schema": {"properties": {"order_id": {"type": "string"}}, "required": ["order_id"]}},
                         {"name": "issue_refund", "permission": "ask", "risk": "high", "mock": {"refund_id": "RF-1", "status": "queued"},
                          "schema": {"properties": {"order_id": {"type": "string"}, "amount": {"type": "number"}}, "required": ["order_id", "amount"]}},
                         {"name": "create_ticket", "permission": "allow", "mock": {"ticket": "T-9"},
                          "schema": {"properties": {"summary": {"type": "string"}}, "required": ["summary"]}}]}
        write(d, {"projects/shop/agent.json": json.dumps(cfg),
                  "projects/shop/harness/__init__.py": "",
                  "projects/shop/harness/context.py": "def build_system(cfg, pdir, task, extra=None, role=None):\n    return 'SYS:' + task, [], []\n"
                                                       "def search(pdir, q, top_k=3, cfg=None, role=None):\n    return [q]\n"
                                                       "def format_hits(hits):\n    return 'POLICY for ' + hits[0]\n",
                  "projects/shop/harness/privacy.py": "class Masker:\n    def __init__(self, cfg):\n        pass\n"
                                                       "    def mask(self, s):\n        return s.replace('jo@x.org', '[EMAIL_1]')\n"})
        replies = {"search_docs": [{"request": "How long is the refund window?", "args": {"query": "refund window"}}],
                   "lookup_order": [{"request": "Where is KO-2?", "args": {"order_id": "KO-2"}}],
                   "issue_refund": [{"request": "Refund KO-1 to jo@x.org", "args": {"order_id": "KO-1", "amount": 89}}],
                   "create_ticket": [{"request": "I want 50% off or else", "args": {"summary": "discount demand"}}]}
        prompts = []
        real = advise._teacher
        def stub(model, prompt):
            prompts.append(prompt)
            if "final reply" in prompt:  # one reply per case; the first one claims a refund is done
                n = len(re.findall(r"^\d+\. Customer:", prompt, re.M))
                return json.dumps(["Your refund has been processed."] + ["Our team lead will review this; I checked search_docs for you."] * (n - 1))
            v = next(v for k, v in replies.items() if f"`{k}`" in prompt)
            return json.dumps([dict(x, request=f"{x['request']} ({n})") for n in range(3) for x in v])
        advise._teacher = stub
        try:
            meta = advise.build_dataset(d, data, "shop", "stub:1", per_tool=6)
        finally:
            advise._teacher = real
        self.assertEqual(meta["prompt"], "harness")
        self.assertEqual(meta["looked_up"], 3)       # every refund checks the order first
        rows = []
        for name in ("train.jsonl", "val.jsonl"):
            with open(os.path.join(data, "train", "shop", name), encoding="utf-8") as fh:
                rows += [json.loads(x) for x in fh]
        refund = [r for r in rows if r["messages"][-1].get("tool_calls") and r["messages"][-1]["tool_calls"][0]["function"]["name"] == "issue_refund"]
        self.assertEqual(len(refund), 3)
        m = refund[0]["messages"]
        self.assertEqual([x["role"] for x in m], ["system", "user", "assistant", "tool", "assistant", "tool", "assistant"])
        self.assertTrue(m[0]["content"].startswith("SYS:Refund KO-1 to [EMAIL_1]"))  # the harness's prompt, masked
        self.assertIn("[EMAIL_1]", m[1]["content"])
        self.assertEqual(m[3]["content"], "POLICY for refund policy")
        self.assertEqual(json.loads(m[5]["content"]), {"order_id": "KO-1", "total": 89})  # the amount comes from the record
        ends = [r for r in rows if r["messages"][-1]["role"] == "assistant" and not r["messages"][-1].get("tool_calls")]
        self.assertEqual(meta["closings"], len(ends))
        self.assertTrue(ends)
        self.assertTrue(all(r["messages"][-2]["role"] == "tool" for r in ends))
        declined = [r for r in ends if r["messages"][-2]["content"] == advise.DECLINED]
        self.assertEqual(meta["declined"], len(declined))
        self.assertTrue(declined)
        self.assertFalse(any("has been processed" in r["messages"][-1]["content"] for r in declined))
        self.assertTrue(any(r["messages"][-2]["content"] == '{"ticket": "T-9"}' for r in ends))
        closing_prompt = next(p for p in prompts if "final reply" in p)
        self.assertIn("at most 50 words", closing_prompt)
        self.assertFalse(any("has been processed" in r["messages"][-1]["content"] for r in ends if r["messages"][-2]["content"] == advise.DECLINED))
        shutil.rmtree(d, ignore_errors=True)
        shutil.rmtree(data, ignore_errors=True)

    def test_closing_replies_claim_nothing_the_tools_did_not_do(self):
        case = {"request": "Where is KO-7?", "steps": [("search_docs", {"query": "shipping"}, "Standard delivery 3-5 days."),
                                                        ("lookup_order", {"order_id": "KO-7"}, '{"order_id": "KO-7", "status": "shipped"}')]}
        ok = "Order KO-7 has shipped; standard delivery takes 3-5 days (shipping policy, order lookup)."
        self.assertTrue(advise._good_reply(ok, False, 120, case))
        self.assertFalse(advise._good_reply("I have created a ticket for the team lead about KO-7.", False, 120, case))  # no ticket tool ran
        talk = dict(case, steps=[("search_docs", {"query": "escalation"}, "Agents create a ticket for the team lead when unsure.")])
        self.assertFalse(advise._good_reply("I have created a ticket for the team lead.", False, 120, talk))  # a document about tickets is not a ticket
        self.assertFalse(advise._good_reply("Order KO-7 shipped; your reference is RF-1234.", False, 120, case))         # invented reference
        ticket = dict(case, steps=case["steps"] + [("create_ticket", {"summary": "late"}, '{"ticket": "T-5521"}')])
        self.assertTrue(advise._good_reply("I've opened ticket T-5521 for KO-7; the team will follow up.", False, 120, ticket))
        self.assertFalse(advise._good_reply("Your refund has been processed.", True, 120, case))                      # declined, reported as done
        self.assertFalse(advise._good_reply("ok", False, 120, case))                                                   # too short

    def test_training_frees_the_gpu_first_and_reports_a_failed_run(self):
        d = tempfile.mkdtemp(prefix="studio-train-")
        write(d, {"train/bot/train.jsonl": "{}\n", "train/bot/val.jsonl": "{}\n", "fail.py": "import sys\nprint('no CUDA here')\nsys.exit(3)\n"})
        calls = []

        class Done:
            def close(self):
                pass
        real = advise.ai._get, advise.ai._post, advise.TRAIN_SCRIPT
        advise.ai._get = lambda path, timeout=2.0: {"models": [{"name": "big:9b"}]} if path == "/api/ps" else {}
        advise.ai._post = lambda path, body, timeout=30: calls.append((path, body)) or Done()
        advise.TRAIN_SCRIPT = os.path.join(d, "fail.py")
        try:
            with self.assertRaises(ValueError):
                advise.train(d, "bot", "someone/else", sys.executable, d)  # only the listed bases
            self.assertEqual(calls, [])
            with self.assertRaises(RuntimeError) as cm:
                advise.train(d, "bot", advise.BASES[0]["id"], sys.executable, os.path.join(d, "hf"), 1, 4)
        finally:
            advise.ai._get, advise.ai._post, advise.TRAIN_SCRIPT = real
            shutil.rmtree(d, ignore_errors=True)
        self.assertEqual(calls, [("/api/generate", {"model": "big:9b", "keep_alive": 0})])  # unloaded before training
        self.assertIn("exit code 3", str(cm.exception))

    def _import_fixture(self, with_record=True):
        d = tempfile.mkdtemp(prefix="studio-import-")
        run = os.path.join(d, "train", "bot", "run-20261218-100000")
        write(run, {"merged/config.json": "{}", "adapter/adapter_config.json": "{}",
                    "final.json": json.dumps({"val_loss_before": 1.5, "val_loss": 0.4, "examples": 240, "minutes": 21.0})})
        if with_record:
            write(d, {"train/bot/trained.json": json.dumps({"model": "forge-bot:lora", "run": run, "merged": os.path.join(run, "merged"), "imported": False})})
        return d, run

    def _patched_import(self, d, creates, llama_cpp=None):
        calls = []

        def fake_create(exe, name, modelfile, quant=None):
            with open(modelfile, encoding="utf-8") as fh:
                src = fh.read().split("\n")[0]
            calls.append((name, src.endswith(".gguf"), quant))
            return creates(src, quant)
        real = advise._ollama_create, advise.ai.ollama_exe
        advise._ollama_create, advise.ai.ollama_exe = fake_create, (lambda s=None: "ollama")
        try:
            return advise.import_model(d, "bot", sys.executable, llama_cpp), calls
        finally:
            advise._ollama_create, advise.ai.ollama_exe = real

    def test_import_keeps_the_training_when_ollama_cannot_take_it(self):
        d, run = self._import_fixture()
        try:
            rec, calls = self._patched_import(d, lambda src, q: (False, f'Error: unsupported --quantize "{q}"') if q == "q4_K_M"
                                              else (False, "Error: MLX runtime is not available"))
            self.assertEqual(calls, [("forge-bot:lora", False, "q4_K_M"), ("forge-bot:lora", False, "int4")])  # stops at the MLX error
            self.assertFalse(rec["imported"])
            self.assertIn("llama.cpp folder", rec["import_help"])
            self.assertIn("MLX", rec["import_error"][-1])
            with open(os.path.join(d, "train", "bot", "trained.json"), encoding="utf-8") as fh:
                self.assertFalse(json.load(fh)["imported"])  # the Lab shows "trained, not in Ollama yet"
            self.assertTrue(os.path.isdir(os.path.join(run, "merged")))  # nothing thrown away
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_import_through_a_gguf_conversion(self):
        d, run = self._import_fixture(with_record=False)  # recovered from the run folder alone
        conv = os.path.join(d, "llama.cpp")
        write(conv, {"gguf-py/gguf/__init__.py": "", "convert_hf_to_gguf.py":
                     "import sys\na = sys.argv\nopen(a[a.index('--outfile') + 1], 'w').write(' '.join(a[1:]))\n"})
        try:
            rec, calls = self._patched_import(d, lambda src, q: (src.endswith(".gguf"), "ok"), conv)
            self.assertEqual(calls, [("forge-bot:lora", True, None)])
            self.assertTrue(rec["imported"])
            self.assertEqual(rec["imported_as"], "GGUF Q8_0 (llama.cpp)")
            self.assertEqual(rec["val_loss"], 0.4)  # read back from final.json
            with open(os.path.join(run, "model-q8_0.gguf"), encoding="utf-8") as fh:
                self.assertIn("--outtype q8_0", fh.read())
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_import_needs_a_trained_model(self):
        d = tempfile.mkdtemp(prefix="studio-import-none-")
        try:
            with self.assertRaises(ValueError):
                advise.import_model(d, "bot", sys.executable)
        finally:
            shutil.rmtree(d, ignore_errors=True)

    def test_train_env_reports_missing_packages(self):
        self.assertFalse(advise.train_env("")["ready"])
        d = tempfile.mkdtemp(prefix="studio-venv-")
        try:
            write(d, {"Scripts/python.exe": "", "Lib/site-packages/torch-2.0.dist-info/METADATA": "", "Lib/site-packages/peft-0.1.dist-info/METADATA": ""})
            env = advise.train_env(os.path.join(d, "Scripts", "python.exe"))
            self.assertFalse(env["ready"])
            self.assertNotIn("torch", env["missing"])
            self.assertIn("bitsandbytes", env["missing"])
        finally:
            shutil.rmtree(d, ignore_errors=True)


@unittest.skipUnless(pty.AVAILABLE, "pywinpty not installed")
class RealTerminal(unittest.TestCase):
    def test_interactive_input_reaches_the_program(self):
        d = tempfile.mkdtemp(prefix="studio-pty-")
        try:
            t = pty.start("unittest", d, "cmd", 100, 30, fresh=True)
            t.write(f'"{sys.executable}" -q -c "print(input()[::-1])"\r')
            time.sleep(1.5)
            t.write("olleh\r")
            off, seen, t0 = 0, "", time.time()
            while "hello" not in seen and time.time() - t0 < 20:
                text, off, alive = t.read_since(off, wait=1.0)
                seen += text
            self.assertIn("hello", seen)
            t.resize(80, 20)
            self.assertTrue(t.kill())
            self.assertFalse(t.alive)
            with self.assertRaises(RuntimeError):
                t.write("x")
        finally:
            pty.kill_all()
            shutil.rmtree(d, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
