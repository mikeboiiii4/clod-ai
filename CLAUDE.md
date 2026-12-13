# Clod AI: notes for Claude Code

Clod AI is a desktop GUI that runs the Claude Code CLI on **local Ollama models only**. It's a deliberately tongue-in-cheek knock-off of Claude, unofficial and not affiliated with Anthropic.

## Rules from the owner

- **Local and private first.** Local only mode stays **on by default** (it blocks web tools, cloud models and network commands). Never make cloud or Anthropic-account models a default. Flag any feature or tool that connects outside the computer.
  - Exception decided by the owner (2026-12-12): package installs (pip, brew, npm...) have their own **Allow installs** switch, **on by default**, so the agent can set up what a task needs. Everything else stays blocked under Local only.
- **Keep the Windows version safe.** Don't break `windows/`. Windows 1.0.0 is frozen on the `windows-v1` branch. Shared code (`server.js`, `index.html`, `library.js`) must keep working on Windows: put OS-specific code in `platform.js`.
- **Icon:** a clay "spark swirl" (6 curved rays around a small core) with a "clod" wordmark on dark espresso. Keep it a distinct riff, never a copy of Anthropic's logo.
- **Commits** use the GitHub noreply address, never a personal email. The repo is public: no personal paths, usernames or chat data in commits.

## How it works

- `server.js`: a dependency-free Node server on `127.0.0.1:4317`. It spawns Claude Code in print mode (`claude -p --output-format stream-json --verbose --include-partial-messages --model X --permission-mode Y [--resume id]`), pointed at Ollama's Anthropic-compatible API on `localhost:11434`.
  - Runs belong to the server, so they outlive the browser window: `/api/runs`, `/api/run?id=`.
  - Chats are backed up to `chats-backup.json` next to the server, or in `CLOD_DATA_DIR` if set (`chats-backup-<port>.json` for test ports).
  - `GUI_PORT` sets the port and `GUI_CWD` the default working folder.
- `platform.js`: everything OS-specific (folder picker, battery, GPU stats, killing a run's process tree) for Windows, macOS and Linux.
- `library.js`: the model library from ollama.com, filtered to models with tool support that fit the machine.
- `index.html`: the whole UI. It has:
  - chats in tabs
  - an Activity dock (steps and file diffs)
  - Continue for interrupted runs
  - switching models mid-chat (with a divider)
  - per-model notes on use cases and weaknesses
  - a resource monitor
  - downloads
- `windows/`: the tray app (`tray/ClaudeGui.cs`, built with the .NET Framework `csc.exe`; source must be ASCII-only C# 5) and the installer (`installer/Setup.cs`, `installer/build.ps1` builds `Clod AI Setup.exe`). The installer also installs missing Node.js and Ollama (winget) and Claude Code (official installer), and can queue a starter model.
- `macos/`: the menu bar app (`menubar/ClodAI.swift`, built by `menubar/build.sh`; Swift/AppKit, no Xcode project; `--release` also makes the `.dmg`), the first-run `menubar/setup.command`, and `README.md`, the macOS notes.

**Testing:** run a test server on another port (`GUI_PORT=4318 node server.js`) so the owner's running copy on 4317 is never touched. Don't download big models in tests.

Models that make real tool calls in Clod AI: tested on Windows `qwen3-coder:30b`, `gpt-oss:20b`, `qwen3:30b`, `gemma4:e4b`; tested on the Mac `qwen3:8b`. Not working: `qwen2.5-coder:7b`.

Model notes from testing on Windows:
- `qwen3-coder:30b` is the best coder.
- `gpt-oss:20b` is good all-round.
- `qwen3:8b` fumbles multi-step work.
- `gemma4` is slow.

Claude Code needs a context of at least 32K: set `OLLAMA_CONTEXT_LENGTH` for Ollama.

## Where things stand (macOS, 2026-12-12)

The owner is continuing development on a MacBook (M2 Pro, 16 GB). Installed with Homebrew: Node.js and Ollama (`brew services`, `OLLAMA_CONTEXT_LENGTH=32768` via `launchctl setenv`, which resets at reboot), plus `qwen3:8b`. Claude Code is in `~/.local/bin`.

Done on the Mac:
- **Step 1, server test:** chats, file edits, the model library and Stop work. Stop now kills every descendant process (Claude Code puts shell commands in their own process groups).
- **Step 2, resource monitor:** RAM from `vm_stat`, GPU % from `ioreg`, GPU memory from `ollama ps`.
- **Model library:** sized from the Mac's own memory (`platform.modelLimits()`); MLX allowed on Apple Silicon; NVIDIA-only formats and Ollama cloud models left out, so it lists only models that run on the Mac.
- **Agent environment (macOS/Linux, `platform.agentEnv`/`agentNotes`):** a shared Python venv at `~/.clodai/python-env` first on PATH (so `python`/`pip install` work; macOS has no `python` and Homebrew's Python refuses pip installs), Homebrew on PATH, no interactive prompts, and a short `--append-system-prompt` briefing (no sudo, what a denied command means). `Skill(update-config)` is always blocked so the agent can't unblock commands. Tested with qwen3:8b: it installed numpy and ran a script unaided.
- **Run it yourself, automatically (server.js `startAgent`):** when a run's last message hands the user commands ("to run it…", a bash block), the server resumes the session up to twice with "run them yourself, start apps in the background with a log, check it". Skipped when the user asked how to do something. Tested: qwen3:8b then installed `python-tk@3.15` and launched a tkinter app itself.
- **Models that can't call tools:** `qwen2.5-coder` writes tool calls as JSON text (Ollama still lists it as tool-capable), so nothing runs. `TOOLS_AS_TEXT` in `library.js` greys it out and drops it from the library; if any model replies with text tool calls, the chat says so.
- The page says "this Mac" and uses a POSIX folder example on macOS.

Not yet tested: the folder picker dialog, downloads, and MLX models.

- **Menu bar app:** `macos/menubar/ClodAI.swift` + `build.sh` -> `macos/build/Clod AI.app` (build output, not committed). Starts Ollama with the 32K context and the server, opens the window in Chrome app mode (Safari fallback); menu with Restart server, Start at login (LaunchAgent), Open logs, Quit. Not yet clicked through: Restart server, Start at login, Quit, Ollama restart.

- **Release 1.0.0 for macOS (2026-12-12):** `macos/menubar/build.sh --release` -> `macos/build/Clod-AI-1.0.0-macOS.dmg`, published as the GitHub release `macos-v1.0.0`. The server goes inside the app; `CLOD_DATA_DIR` (set by the packaged app) moves chats and caches to `~/Library/Application Support/Clod AI`. First run offers `macos/menubar/setup.command` in Terminal if Node.js, Ollama or Claude Code is missing (not yet tried on a Mac without them). Ad-hoc signed, not notarized.

Next:
1. Try the first-run setup on a Mac without Node.js, Ollama or Claude Code.
2. Model suggestions and notes tuned for Mac memory sizes (the per-model notes in `index.html` come from the Windows PC).
