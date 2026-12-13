# Clod AI: notes for Claude Code

Clod AI is a desktop GUI that runs the Claude Code CLI on **local Ollama models only**. It's a deliberately tongue-in-cheek knock-off of Claude, unofficial and not affiliated with Anthropic.

## Rules from the owner

- **Local and private first.** Local only mode stays **on by default** (it blocks web tools, cloud models and network commands). Never make cloud or Anthropic-account models a default. Flag any feature or tool that connects outside the computer.
- **Keep the Windows version safe.** Don't break `windows/`. Windows 1.0.0 is frozen on the `windows-v1` branch. Shared code (`server.js`, `index.html`, `library.js`) must keep working on Windows: put OS-specific code in `platform.js`.
- **Icon:** a clay "spark swirl" (6 curved rays around a small core) with a "clod" wordmark on dark espresso. Keep it a distinct riff, never a copy of Anthropic's logo.
- **Commits** use the GitHub noreply address, never a personal email. The repo is public: no personal paths, usernames or chat data in commits.

## How it works

- `server.js`: a dependency-free Node server on `127.0.0.1:4317`. It spawns Claude Code in print mode (`claude -p --output-format stream-json --verbose --include-partial-messages --model X --permission-mode Y [--resume id]`), pointed at Ollama's Anthropic-compatible API on `localhost:11434`.
  - Runs belong to the server, so they outlive the browser window: `/api/runs`, `/api/run?id=`.
  - Chats are backed up to `chats-backup.json` next to the server (`chats-backup-<port>.json` for test ports).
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
- `macos/README.md`: the macOS plan and to-do list.

**Testing:** run a test server on another port (`GUI_PORT=4318 node server.js`) so the owner's running copy on 4317 is never touched. Don't download big models in tests.

Model notes from testing on Windows:
- `qwen3-coder:30b` is the best coder.
- `gpt-oss:20b` is good all-round.
- `qwen3:8b` fumbles multi-step work.
- `gemma4` is slow.

Claude Code needs a context of at least 32K: set `OLLAMA_CONTEXT_LENGTH` for Ollama.

## Continuing on another machine

Read **docs/SESSION-HANDOFF.md** first: it has the history of the sessions that built Clod AI, what was learned (including the Ollama GPU memory fix), and the open threads.

## Where things stand (macOS handoff, 2026-12-12)

The owner is continuing development on a MacBook. Done so far:
- **Server:** made cross-platform through `platform.js`, but only tested on Windows.
- **Windows parts:** moved to `windows/`.
- **Agent:** every run gets an operating guide, and replies that hand commands back to the user are auto-continued (`agentGuide`, `handsBack` in `server.js`).

Next, in order:
1. On the Mac, install Node, Ollama (with `OLLAMA_CONTEXT_LENGTH=32768`), Claude Code and a model. Run `node server.js`, then test chats, the Activity dock, the folder picker (`osascript`), the battery (`pmset`), the model library, downloads and Stop (process-group kill).
2. Resource monitor for Apple Silicon: unified memory, and GPU/Metal use from `ollama ps`. `platform.gpu()` returns null on macOS for now.
3. A menu bar app (the tray app's equivalent): open the window, restart the server, start at login (LaunchAgent), quit. Open the window in Chrome app mode, falling back to Safari.
4. Package `Clod AI.app` in a `.dmg`, with a first-run check that installs missing Node.js, Ollama and Claude Code.
5. Model suggestions and notes tuned for Mac memory sizes.
