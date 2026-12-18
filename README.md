# FORGE STUDIO

**A local desktop workspace for understanding and changing code with AI: a node graph of the code, a 3D map of its architecture, a 3D QA view of what the project still needs, a terminal, and an AI chat that switches between local Ollama models and Claude from one dropdown, with a library for the Hugging Face models on your disk.**

[![tests](https://github.com/Do0vm/forge-studio/actions/workflows/tests.yml/badge.svg)](https://github.com/Do0vm/forge-studio/actions/workflows/tests.yml)
![python](https://img.shields.io/badge/python-3.10%2B%20stdlib%20only-f5e30f?labelColor=141418)
![tests](https://img.shields.io/badge/tests-58%20passing-3dff6a?labelColor=141418)
![models](https://img.shields.io/badge/models-Ollama%20%C2%B7%20Claude%20%C2%B7%20offline%20demo-3ccfff?labelColor=141418)

![Node graph](docs/img/graph.png)

It is the companion to **[Harness Forge OS](https://github.com/Do0vm/harness-forge-os)**: the Forge designs and tests AI agents, and Studio opens the code those agents are made of.

## Why

Code editors show code one file at a time. Questions about architecture don't fit that view: what depends on this file, which layer is it in, and what breaks if I change it? Studio puts the structure first. A graph and a 3D city sit beside the editor, and the AI works on the same map.

## What's inside

| Area | What you get |
|---|---|
| **Node graph** | Files and imports, functions and calls, or folders. Force layout on canvas, hover to light up neighbours, click for an inspector (imports, imported-by, symbols), double-click to jump to the line. |
| **3D architecture** | *City*: folders become districts, files become towers (height = lines of code, colour = language), import arcs between them. *Layers*: files stacked by dependency depth, entry points on top. Select a tower to light up what it imports (yellow) and what imports it (cyan). |
| **AI chat** | One dropdown for every model: local Ollama models, Claude Opus / Sonnet / Haiku, and an offline demo. The current file, the selection, attached files and an architecture summary go in as context. |
| **QA & debug (3D)** | Scans the project and scores it per discipline: cybersecurity, UI/accessibility, system design, stability/debugging, testing, docs, dependencies and performance. Each discipline is a pillar filled to its score (green ready, white partial, red needs work), with findings orbiting its base. The side panel lists what each one still needs, file and line; click to open it, or hand the findings to the AI. **Run tests** finds and runs the project's test command in the terminal. |
| **Terminal** | A PowerShell or cmd terminal in the bottom panel, in the project folder: history, Ctrl+C to stop a command and everything it started, `cd` that sticks. You type the commands; the AI has no access to it. |
| **Agent thinking** | Models that think out loud (Qwen3, DeepSeek R1, gpt-oss, Claude with thinking on) stream their reasoning into a collapsible block above the answer. Behind the 3D views, a faint terminal logs what the agent is doing as it happens: the request, the context sent, the thinking, the answer, each proposed edit. |
| **Model library** | The GGUF models on your disk, where they live and how much room they take. Search Hugging Face, see each quantisation's size and whether it fits this PC (GPU, part in RAM, or too big), install it, **check for updates** (compares the file hash with the one on Hugging Face), **update** or **replace** one model with another, and delete. Downloads queue, retry and resume. **Discover** shelves (trending, new this month, fits your GPU, coding, DeepSeek, uncensored, vision, embeddings) show what's worth fetching, filtered to what fits this PC, with one-click install of the best quant for your hardware. |
| **AI live view** | Each request opens a 3D view of what the AI is doing: the files sent as context (numbered nodes feeding a wireframe core), the wait for the first token, the token stream (particles out of the core), and a green target lock on every file it proposes to edit. The readouts show phase, time to first token, tokens, rate, and whether data stayed local or went to Anthropic. It visualises the request Studio sees, not the model's internals. |
| **Folder browser** | Built in: step through drives and folders and open a project. No Windows dialog needed. |
| **Safe edits** | The AI has no tools. It proposes changes as SEARCH/REPLACE blocks. You review each one as a diff and apply it to the editor, and nothing reaches disk until you save. Every save keeps a backup. |
| **Models manager** | Start/stop Ollama on demand, download models with progress, unload from memory, delete. Claude status and sign-in help. |
| **Model updates** | While Studio is open it checks every installed model every 6 hours: the model file's hash on disk against Hugging Face or the Ollama registry (Ollama doesn't need to be running). Updates show as a badge on the Library icon, a green status-bar item and a toast; **Update all** queues them. A green dot marks new trending models you haven't seen. |
| **Harness Forge link** | Lists the Forge's agent projects, opens one as a workspace, shows its graph or 3D map, and runs its behaviour tests through the Forge. From the Forge's STUDIO page, one click opens any project here. |
| **Editor** | Tabs, breadcrumbs, syntax highlighting for ~20 languages, find, go to line, comment toggle, indent, find in files, quick open (Ctrl+P), command palette (Ctrl+Shift+P). |

<table>
<tr><td><img src="docs/img/city.png"><br><sub><b>City view</b>: districts by folder, towers by size, the selected file's imports in yellow.</sub></td>
<td><img src="docs/img/layers.png"><br><sub><b>Layers view</b>: dependency depth, entry points on top.</sub></td></tr>
<tr><td><img src="docs/img/review.png"><br><sub><b>Review before apply</b>: an AI edit as a diff. Applying changes the editor only.</sub></td>
<td><img src="docs/img/models.png"><br><sub><b>Model switcher</b>: local, cloud and offline models, with what each one sends where.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/qa.png"><br><sub><b>QA & debug</b>: Studio scanning itself. Eight disciplines as pillars, what each still needs on the right, and the test suite run from the terminal below.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/ai-think.png"><br><sub><b>AI live view with agent thinking</b>: the faint log behind the 3D view shows the request, the thinking, the answer and the proposed edit as they happen.</sub></td></tr>
<tr><td colspan="2"><img src="docs/img/ai-live.png"><br><sub><b>AI live view</b>: context nodes, the core, and a green lock on the file being edited.</sub></td></tr>
<tr><td><img src="docs/img/harness.png"><br><sub><b>Harness Forge panel</b>: agent projects, tests, and Studio's own guardrails.</sub></td>
<td><img src="docs/img/forge-link.png"><br><sub><b>In Harness Forge</b>: the STUDIO page opens any agent project here.</sub></td></tr>
</table>

## Design

The interaction model follows Microsoft desktop conventions: a title bar with menus and a command box, an activity bar, side panels, tabs with preview mode, breadcrumbs, a bottom panel (Problems / Output), a status bar, keyboard-first commands, and Fluent-style focus and depth. The look is a monochrome thermal-sensor HUD: a black field, white hairline frames with corner brackets, uppercase mono readouts, numbered geometry, and one green targeting accent for active, selected and AI-locked items. Every control has a plain-English hover tip, and **Explain** mode (F1) shows why each one matters.

No Microsoft code is used: no VS Code and no Monaco. The editor, graph, 3D view and UI are plain JavaScript and [three.js](https://threejs.org) (MIT), served by a Python standard-library server.

## Run it

```
python server.py            # then open http://127.0.0.1:8830
pythonw launch.pyw          # or: start it hidden and open its own app window (Microsoft Edge --app)
pythonw launch.pyw E:\code  # and ask to open a folder
```

Requirements: Python 3.10+ and a browser with WebGL. Optional: [Ollama](https://ollama.com) for local models, and the `anthropic` package plus your own sign-in (`ant auth login`) or an `ANTHROPIC_API_KEY` for Claude. If Harness Forge sits next to Studio (`../agent-forge` or `../harness-forge-os`), Studio finds it, and so does the Forge.

Local models: point **Settings > Models folder** at a big drive (Studio reads `OLLAMA_MODELS` if it is already set), then use **Model library** to search and install. The Ollama that Studio starts uses that folder.

Tests: `python -m unittest discover -s tests` (58 tests: analysis, host and origin checks, workspace confinement, secret handling, save conflicts and backups, chat and thinking streams, QA rules and scoring, terminal exit codes and `cd`, cross-site terminal refusal, Hugging Face quant parsing, default-file installs and repo-id checks, update checks by hash, the update watcher and Discover sizing).

## Safety model

| Rule | How it is enforced |
|---|---|
| Local only | Listens on 127.0.0.1 and refuses any other Host header (blocks DNS rebinding). |
| No cross-site requests | Every POST needs the `X-Studio` header and a matching Origin. CSP is `default-src 'self'`. |
| Only folders you open | Every read, save and AI context file is checked against the open workspace folders. Drive roots, system folders and the whole user folder can't be opened. |
| Secrets stay out of AI context | `.env`, key and certificate files are never sent. Secret-looking strings (API keys, tokens, private keys) are redacted in everything that is sent. |
| AI proposes, you decide | No tools, no shell, no file access for the model. Edits are diffs you apply, then save. |
| Saves are reversible | A file changed on disk since you opened it triggers a conflict prompt. Every overwrite keeps a timestamped backup in `data/history`. |
| Terminal is yours only | It runs what you type, one command at a time, in the folder you choose. The model can't reach it. It sits behind the same POST guards as everything else, so another website can't send it commands. Closing Studio stops anything still running. |
| Hugging Face: on request, plus one update check | The library talks to huggingface.co when you search, open a repo, browse Discover or install. While Studio is open it also checks for model updates every 6 hours; that sends only the names of your installed models' repos to Hugging Face and the Ollama registry. Nothing downloads by itself: updates wait for you. Downloads go through Ollama into your models folder. |
| Nothing runs in the background | Ollama starts only when you press Start, and Studio stops only the Ollama it started. In app-window mode the server exits a minute after the window closes. Nothing is added to Windows startup. |

## Honest limits

- **Not a full IDE.** No debugger, extensions, git panel or language server. The editor is a textarea with a highlighting overlay: fine for everyday files, slower for very large ones (4 MB cap).
- **Analysis is static and partial.** Python is parsed with `ast`, so its imports and calls are reliable except dynamic ones. JavaScript/TypeScript use pattern matching: path aliases, dynamic `import()` and re-exports are often missed, and call edges are name-based guesses. HTML script/link tags and CSS `@import` are followed. Other languages get files and folders but no symbols.
- **Big repos:** the scan stops at 3,000 files and skips vendored folders (`node_modules`, `vendor`, `.venv`, …) and simple `.gitignore` entries. The function graph shows at most 1,200 symbols.
- **AI quality depends on the model.** Small local models (7–8B) handle explanations and small edits; larger changes need a larger model. If the AI misquotes the code, the edit won't apply, and Studio says so instead of guessing.
- **Cloud models send code.** With a Claude model selected, your question and the attached files go to Anthropic (a warning shows). Use a local model for code you can't share.
- **QA scores are heuristics.** The scan uses pattern rules plus the architecture graph. It points at places to look; it is not a pen test, it doesn't run the code, and a high score doesn't prove the code is safe. Treat findings as leads and the score as a trend.
- **The terminal isn't interactive.** No keyboard input reaches a running program, so editors, REPLs and password prompts won't work. Scripts, builds, tests and git commands that finish on their own do.
- **Model size is the limit.** The fit badge is an estimate from the file size against your GPU memory and RAM. Long contexts need more. Models bigger than GPU + spare RAM won't load, and the first answer after a switch waits while the model loads from disk (slow on a USB hard drive).
- **Thinking shows what the model writes.** For local models that is the raw reasoning text. For Claude it is a summary. Some models think for a long time before answering; turn thinking off in the chat header for quick questions.
- **Windows-first.** The folder picker, launcher and app window are built for Windows 10/11 with Edge. The server and UI run elsewhere, but that is untested.
