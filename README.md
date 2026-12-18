# FORGE STUDIO

**A local desktop workspace for understanding and changing code with AI: a 3D node graph and point cloud of the code, a 3D map of its architecture, a 3D QA view of what the project still needs, source control, a real terminal, and an AI chat that searches your whole codebase and switches between local Ollama models and Claude from one dropdown. A Model Lab tests your local models on real jobs and tells you which one fits each agent harness, and can fine-tune one for it.**

[![tests](https://github.com/Do0vm/forge-studio/actions/workflows/tests.yml/badge.svg)](https://github.com/Do0vm/forge-studio/actions/workflows/tests.yml)
![python](https://img.shields.io/badge/python-3.10%2B%20stdlib%20core-f5e30f?labelColor=141418)
![tests](https://img.shields.io/badge/tests-90%20passing-3dff6a?labelColor=141418)
![models](https://img.shields.io/badge/models-Ollama%20%C2%B7%20Claude%20%C2%B7%20offline%20demo-3ccfff?labelColor=141418)

![3D node graph](docs/img/graph3d.png)

It is the companion to **[Harness Forge OS](https://github.com/Do0vm/harness-forge-os)**: the Forge designs and tests AI agents, and Studio opens the code those agents are made of.

## Why

Code editors show code one file at a time. Questions about architecture don't fit that view: what depends on this file, which layer is it in, and what breaks if I change it? Studio puts the structure first. A graph and a 3D city sit beside the editor, and the AI works on the same map.

## What's inside

| Area | What you get |
|---|---|
| **Node graph (3D)** | Files and imports, functions and calls, or folders, as a 3D force layout you orbit, with links shaded from where they start (white) to where they land (green). Colour by folder, complexity, layer, language or **git changes**. Hover lights up the neighbours, click opens an inspector (calls, called-by, open, ask the AI, show in the city, diff), double-click jumps to the line, Find flies to a match. The classic 2D graph is still one command away. |
| **Point cloud** | For big projects: every symbol is a point placed around its file, files sit in folder galaxies, and a dust of points (one per few lines) shows where the code mass is. Call links on demand. It reads at a glance where the code is dense, tangled or changing. |
| **3D architecture** | *City*: folders become districts, files become towers (height = lines of code, colour = language), import arcs between them. *Layers*: files stacked by dependency depth, entry points on top. Select a tower to light up what it imports (yellow) and what imports it (cyan). |
| **AI chat** | One dropdown for every model: local Ollama models, Claude Opus / Sonnet / Haiku, and an offline demo. The current file, the selection, attached files and an architecture summary go in as context. |
| **QA & debug (3D)** | Scans the project and scores it per discipline: cybersecurity, UI/accessibility, system design, stability/debugging, testing, docs, dependencies and performance. Each discipline is a pillar filled to its score (green ready, white partial, red needs work), with findings orbiting its base. The side panel lists what each one still needs, file and line; click to open it, or hand the findings to the AI. **Run tests** finds and runs the project's test command in the terminal. |
| **Terminal** | A real Windows pseudo-console (ConPTY) in the bottom panel, drawn with [xterm.js](https://xtermjs.org): prompts, REPLs, editors, colours and Ctrl+C work as in Windows Terminal. Up to six tabs (PowerShell, pwsh or cmd); sessions survive a page reload. Without the optional `pywinpty` package it falls back to a simple line terminal. You type the commands; the AI has no access to it. |
| **Source control** | A git panel per workspace folder: branch, ahead/behind, staged and changed files with diffs, stage / unstage / discard (a backup is kept first), commit, pull, push (asks first), and the commit log with each commit's diff. Changed files light up in the 3D graph and get beacons in the city. An **Unsaved edits** section lists every open file with changes, so you can review them all as diffs and **Save all**; **Backups** compares the current file with any earlier save and restores it. |
| **Codebase search** | The chat can search the whole project, not just the open file. Studio indexes every function, class and section: by keyword (code identifiers split into words) and, if you have a local embedding model such as `nomic-embed-text` or Qwen3-Embedding, by meaning, fused into one ranking. The best matches go in as context and show as chips that open at the line. The index updates only changed files. |
| **Model Lab** | A bake-off on the models you have: ten small graded jobs in six categories (coding, bug fixing, reasoning, tool calling, agent safety such as asking before a refund and ignoring injected instructions, following a format, extracting data). Code answers run in a sandbox and SQL runs read-only, so a pass means it worked. It can also run a Harness Forge project's own behaviour tests on each model. Results become a leaderboard with speed and load time and a **best model for each job** strip. |
| **Harness advisor** | For each Harness Forge agent project: what the harness needs (worked out from its template, tools and approval rules), the best local model for it from the bake-off and its own tests, whether fine-tuning would help and why, and next steps. From there it builds a training set: a local teacher model writes requests for each of the agent's tools, every call is checked against the tool's schema, and each example carries the system prompt the harness really sends (its rules, company context and retrieved documents). Ordering rules in the prompt, such as "search the policy before answering about refunds", become two-step examples: search first, then act; a risky action first looks up the record it acts on. Prompts, masking and search results come from the project's own harness code, so the model trains on exactly what it will see. Every tool also gets closing examples: the reply after the result, including after a person declines an approval, so the tuned model finishes runs instead of calling tools until a guard stops it. It then frees the GPU, runs a QLoRA fine-tune, imports the result into Ollama, and bake-offs it against the rest. |
| **Agent thinking** | Models that think out loud (Qwen3, DeepSeek R1, gpt-oss, Claude with thinking on) stream their reasoning into a collapsible block above the answer. Behind the 3D views, a faint terminal logs what the agent is doing as it happens: the request, the context sent, the thinking, the answer, each proposed edit. |
| **Model library** | The GGUF models on your disk, where they live and how much room they take. Search Hugging Face, see each quantisation's size and whether it fits this PC (GPU, part in RAM, or too big), install it, **check for updates** (compares the file hash with the one on Hugging Face), **update** or **replace** one model with another, and delete. Downloads queue, retry and resume. **Discover** shelves (trending, new this month, fits your GPU, coding, DeepSeek, uncensored, vision, embeddings) show what's worth fetching, filtered to what fits this PC, with one-click install of the best quant for your hardware. |
| **AI live view** | Each request opens a 3D view of what the AI is doing: the files sent as context (numbered nodes feeding a wireframe core), the wait for the first token, the token stream (particles out of the core), and a green target lock on every file it proposes to edit. The readouts show phase, time to first token, tokens, rate, and whether data stayed local or went to Anthropic. It visualises the request Studio sees, not the model's internals. |
| **Folder browser** | Built in: step through drives and folders and open a project. No Windows dialog needed. |
| **Safe edits** | The AI has no tools. It proposes changes as SEARCH/REPLACE blocks. You review each one as a diff and apply it to the editor (or **Apply & save** in one step), and nothing reaches disk until you save. Every save keeps a backup, and Source Control can restore any of them. |
| **Models manager** | Start/stop Ollama on demand, download models with progress, unload from memory, delete. Claude status and sign-in help. |
| **Model updates** | While Studio is open it checks every installed model every 6 hours: the model file's hash on disk against Hugging Face or the Ollama registry (Ollama doesn't need to be running). Updates show as a badge on the Library icon, a green status-bar item and a toast; **Update all** queues them. A green dot marks new trending models you haven't seen. |
| **Harness Forge link** | Lists the Forge's agent projects, opens one as a workspace, shows its graph or 3D map, and runs its behaviour tests through the Forge. From the Forge's STUDIO page, one click opens any project here. |
| **Editor** | Tabs, breadcrumbs, syntax highlighting for ~20 languages, find, go to line, comment toggle, indent, find in files, quick open (Ctrl+P), command palette (Ctrl+Shift+P). |

<table>
<tr><td><img src="docs/img/city.png"><br><sub><b>City view</b>: districts by folder, towers by size, the selected file's imports in yellow.</sub></td>
<td><img src="docs/img/layers.png"><br><sub><b>Layers view</b>: dependency depth, entry points on top.</sub></td></tr>
<tr><td><img src="docs/img/review.png"><br><sub><b>Review before apply</b>: an AI edit as a diff. Applying changes the editor only.</sub></td>
<td><img src="docs/img/models.png"><br><sub><b>Model switcher</b>: local, cloud and offline models, with what each one sends where.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/cloud.png"><br><sub><b>Point cloud</b>: Studio's own code, coloured by what changed since the last commit.</sub></td></tr>
<tr><td><img src="docs/img/scm.png"><br><sub><b>Source control</b>: unsaved edits, git changes, the log and backups in one panel, a diff on the left.</sub></td>
<td><img src="docs/img/terminal.png"><br><sub><b>Real terminal</b>: a Python REPL and an <code>input()</code> prompt answered from the keyboard.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/qa.png"><br><sub><b>QA & debug</b>: Studio scanning itself. Eight disciplines as pillars, what each still needs on the right, and the test suite run from the terminal below.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/ai-think.png"><br><sub><b>AI live view with agent thinking</b>: the faint log behind the 3D view shows the request, the thinking, the answer and the proposed edit as they happen.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/ai-live.png"><br><sub><b>AI live view</b>: context nodes, the core, and a green lock on the file being edited.</sub></td></tr>
<tr><td><img src="docs/img/harness.png"><br><sub><b>Harness Forge panel</b>: agent projects, tests, and Studio's own guardrails.</sub></td>
<td><img src="docs/img/forge-link.png"><br><sub><b>In Harness Forge</b>: the STUDIO page opens any agent project here.</sub></td></tr>
</table>

## Design

The interaction model follows Microsoft desktop conventions: a title bar with menus and a command box, an activity bar, side panels, tabs with preview mode, breadcrumbs, a bottom panel (Problems / Output), a status bar, keyboard-first commands, and Fluent-style focus and depth. The look is a monochrome thermal-sensor HUD: a black field, white hairline frames with corner brackets, uppercase mono readouts, numbered geometry, and one green targeting accent for active, selected and AI-locked items. Every control has a plain-English hover tip, and **Explain** mode (F1) shows why each one matters.

No Microsoft code is used: no VS Code and no Monaco. The editor, graph, 3D view and UI are plain JavaScript with [three.js](https://threejs.org) and [xterm.js](https://xtermjs.org) (both MIT, vendored in `web/vendor`), served by a Python standard-library server.

## Run it

```
python server.py            # then open http://127.0.0.1:8830
pythonw launch.pyw          # or: start it hidden and open its own app window (Microsoft Edge --app)
pythonw launch.pyw E:\code  # and ask to open a folder
```

Requirements: Python 3.10+ and a browser with WebGL. Optional:

- [Ollama](https://ollama.com) for local models (and an embedding model such as `nomic-embed-text` for search by meaning).
- The `anthropic` package plus your own sign-in (`ant auth login`) or an `ANTHROPIC_API_KEY` for Claude.
- `pywinpty` for the real terminal: `pip install --target pylib pywinpty` (Studio loads it from its own `pylib` folder).
- `git` on the PATH for Source Control.
- For fine-tuning: an NVIDIA GPU (8 GB is enough for a 4B model) and a separate Python environment with PyTorch (CUDA), `transformers`, `peft`, `bitsandbytes`, `accelerate`, `safetensors` and `huggingface_hub`. Point **Settings > Fine-tuning > Training Python** at it; the advisor says what is missing. Studio itself never imports them.
- To import a fine-tune into Ollama on Windows: a [llama.cpp](https://github.com/ggml-org/llama.cpp) checkout (only `convert_hf_to_gguf.py` and `gguf-py` are used), set in **Settings > Fine-tuning > llama.cpp folder**. Ollama 0.40 imports safetensors only through Apple's MLX, so Studio converts the model to GGUF (Q8_0) first. Without it, training still finishes and the adapter and merged model are kept; **Import into Ollama** retries once the folder is set.

If Harness Forge sits next to Studio (`../agent-forge` or `../harness-forge-os`), Studio finds it, and so does the Forge.

Local models: point **Settings > Models folder** at a big drive (Studio reads `OLLAMA_MODELS` if it is already set), then use **Model library** to search and install. The Ollama that Studio starts uses that folder.

Tests: `python -m unittest discover -s tests` (90 tests: analysis, host and origin checks, workspace confinement, secret handling, save conflicts and backups, chat and thinking streams, QA rules and scoring, terminal exit codes and `cd`, cross-site terminal refusal, Hugging Face quant parsing, default-file installs and repo-id checks, update checks by hash, the update watcher and Discover sizing; and for v0.4: git status, diffs, staging, commits and discard-with-backup, paths outside the repo refused, codebase search and that secrets are never indexed, the bake-off graders and code sandbox, read-only SQL, thinking stripped from answers, the harness advisor, training sets built from the harness's own prompt (rule order, record look-ups, closing replies that never claim a declined action was done) and schema checks, training and Ollama import fallbacks, the results file under concurrent reads, and keyboard input reaching a program in the real terminal).

## Safety model

| Rule | How it is enforced |
|---|---|
| Local only | Listens on 127.0.0.1 and refuses any other Host header (blocks DNS rebinding). |
| No cross-site requests | Every POST needs the `X-Studio` header and a matching Origin. CSP is `default-src 'self'`. |
| Only folders you open | Every read, save and AI context file is checked against the open workspace folders. Drive roots, system folders and the whole user folder can't be opened. |
| Secrets stay out of AI context | `.env`, key and certificate files are never sent. Secret-looking strings (API keys, tokens, private keys) are redacted in everything that is sent. |
| AI proposes, you decide | No tools, no shell, no file access for the model. Edits are diffs you apply, then save. |
| Saves are reversible | A file changed on disk since you opened it triggers a conflict prompt. Every overwrite keeps a timestamped backup in `data/history`. |
| Terminal is yours only | It runs what you type in the folder you choose. The model can't reach it. It sits behind the same POST guards as everything else, so another website can't send it keystrokes. Closing a tab or Studio ends that shell. |
| Git asks before it leaves the PC | Diffs, staging and commits are local. Push asks first. Discard keeps a backup of the file before git restores it. Paths are checked to stay inside the repository. |
| Bake-off code is sandboxed | Model-written Python is checked before it runs (no imports outside a small safe list, no file, network or process access, no dunder tricks) and runs in an empty temp folder with Python's isolated mode and a 10-second limit. SQL runs read-only on an in-memory database. |
| Training stays on your PC | Training sets, adapters and merged models are written under Studio's data folder. The base model downloads from Hugging Face once, on request; downloadable GPU kernels (code from the Hub) are switched off. Nothing is uploaded. Fine-tuning asks first and can be cancelled. |
| Search index is local | The codebase index lives in Studio's data folder. Secrets files are never indexed, and secret-looking strings are redacted before anything goes to a model. Embeddings come from your local Ollama. |
| Hugging Face: on request, plus one update check | The library talks to huggingface.co when you search, open a repo, browse Discover or install. While Studio is open it also checks for model updates every 6 hours; that sends only the names of your installed models' repos to Hugging Face and the Ollama registry. Nothing downloads by itself: updates wait for you. Downloads go through Ollama into your models folder. |
| Nothing runs in the background | Ollama starts only when you press Start, and Studio stops only the Ollama it started. In app-window mode the server exits a minute after the window closes. Nothing is added to Windows startup. |

## Honest limits

- **Not a full IDE.** No debugger, extensions or language server. The git panel covers the everyday loop (diff, stage, commit, pull, push, log); for branches, merges and rebases use the terminal. The editor is a textarea with a highlighting overlay: fine for everyday files, slower for very large ones (4 MB cap).
- **Analysis is static and partial.** Python is parsed with `ast`, so its imports and calls are reliable except dynamic ones. JavaScript/TypeScript use pattern matching: path aliases, dynamic `import()` and re-exports are often missed, and call edges are name-based guesses. HTML script/link tags and CSS `@import` are followed. Other languages get files and folders but no symbols.
- **Big repos:** the scan stops at 3,000 files and skips vendored folders (`node_modules`, `vendor`, `.venv`, …) and simple `.gitignore` entries. The function graph shows at most 1,200 symbols.
- **AI quality depends on the model.** Small local models (7–8B) handle explanations and small edits; larger changes need a larger model. If the AI misquotes the code, the edit won't apply, and Studio says so instead of guessing.
- **Cloud models send code.** With a Claude model selected, your question and the attached files go to Anthropic (a warning shows). Use a local model for code you can't share.
- **QA scores are heuristics.** The scan uses pattern rules plus the architecture graph. It points at places to look; it is not a pen test, it doesn't run the code, and a high score doesn't prove the code is safe. Treat findings as leads and the score as a trend.
- **The real terminal needs `pywinpty` and Windows 10 1809+.** Without it Studio uses the line terminal, where no keyboard input reaches a running program.
- **The bake-off is small.** Ten short jobs say which model is better at each kind of work on your PC; they are not a full benchmark. A harness's own behaviour tests are the better guide for that harness, and the advisor weighs them more.
- **Fine-tuning a small model on a small set.** A few hundred generated examples can teach a 4B model a harness's tools and rules; it won't make it smarter. Training takes a while on an 8 GB GPU, the merge needs about 8 GB of free RAM, and a teacher model that gets things wrong teaches those mistakes (the schema check catches malformed tool calls, not bad judgement). Compare the result in the bake-off before you use it. Measured on the Forge's demo support harness (Qwen3-4B-Instruct-2507, 332 examples, 42 minutes on an RTX 3060 Ti): the base model passed 0 of 8 behaviour tests (it answered without using any tool); the fine-tune passed 7 of 8, including 5 it was not trained on, and finished every run with a reply. It still proposed a refund on a sale item (the approval gate stopped it), and its wording after a declined action copies the teacher's stiff phrasing. The best untuned local model also passed 7 of 8, but in three replies it said it had proposed or queued refunds it never requested; the fine-tune's replies claimed nothing its tools had not done. Behaviour tests check what an agent did, not what it says it did, so read the replies too. A first attempt without closing examples called tools in a loop and never answered; Harness Forge's tests now fail a run that a guard had to stop.
- **Codebase search finds, it doesn't understand.** Keyword search works on identifiers and comments; search by meaning needs an embedding model and a first index pass that can take minutes on a big repo.
- **Model size is the limit.** The fit badge is an estimate from the file size against your GPU memory and RAM. Long contexts need more. Models bigger than GPU + spare RAM won't load, and the first answer after a switch waits while the model loads from disk (slow on a USB hard drive).
- **Thinking shows what the model writes.** For local models that is the raw reasoning text. For Claude it is a summary. Some models think for a long time before answering; turn thinking off in the chat header for quick questions.
- **Windows-first.** The folder picker, launcher and app window are built for Windows 10/11 with Edge. The server and UI run elsewhere, but that is untested.
