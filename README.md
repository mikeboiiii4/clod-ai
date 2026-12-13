<p align="center"><img src="icons/icon-192.png" width="96" alt="Clod AI icon"></p>

# Clod AI

**Claude at home.** A desktop app for running the [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) agent on your own local models through [Ollama](https://ollama.com). Your code, files and chats stay on your PC.

> **Unofficial.** Clod AI is a hobby project and a tongue-in-cheek knock-off. It is **not made by, affiliated with or endorsed by Anthropic**. "Claude" and "Claude Code" are Anthropic's. Clod AI only launches the Claude Code CLI you install yourself, pointed at Ollama instead of Anthropic's servers.

## What it does

- **Chats like the Claude apps:** multiple chats in tabs, grouped by working folder, with full history that survives restarts.
- **A real agent:** reads and edits files, runs commands and tasks in the folder you pick, with permission modes from read-only to full access.
- **Activity panel:** see live what the agent is doing: each step, command output, and a diff of every file it changes.
- **Local only mode (on by default):** blocks web tools, cloud models and network commands like `curl`, `git push` or `npm install`, so nothing leaves your PC. Switch it off when you want them.
- **Model library:** browse and download Ollama models from inside the app. Only models that can run the agent (tool support, enough context) and fit your PC are listed, with notes on what each is good and bad at.
- **Resource monitor:** CPU, RAM, GPU and VRAM use, and whether the model is running on the GPU or spilling onto the CPU.
- **Switch models mid-chat,** and pick up interrupted runs with **Continue**.
- **Tray app:** runs quietly in the system tray, optionally starting at login.

## Install (Windows)

1. Download **Clod AI Setup.exe** from [Releases](../../releases).
2. Run it. It checks for what Clod AI needs and installs anything missing from the official sources:
   - [Node.js](https://nodejs.org) (runs the app) and [Ollama](https://ollama.com) (runs the models), via winget
   - [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), via Anthropic's installer
   - optionally a starter model sized for your PC's memory
3. Open **Clod AI** from the desktop or Start menu.

It installs per user (no admin rights needed for the app itself) and can be removed from **Settings > Apps**. Uninstalling keeps your chat backup.

Windows may warn about an unrecognized app, because the installer isn't code-signed. Choose **More info > Run anyway**, or build it yourself (below).

## Which model?

Claude Code needs a model with **tool calling** and a long context (Clod AI sets Ollama to 32K for new installs). On an 8 GB GPU / 32 GB RAM laptop:

| Model | Good for | Weak at |
|---|---|---|
| `qwen3-coder:30b` | Coding; reliable with tools | Slow to start, needs ~32 GB RAM |
| `gpt-oss:20b` | All-round tasks and reasoning | Weaker at writing code |
| `qwen3:8b` | Quick questions, small edits | Loses track on multi-step work |

Small models are noticeably weaker agents than Claude itself. That's the trade for running fully local.

## Build from source

Requires Windows, Node.js and PowerShell. The C# compiler that ships with Windows (.NET Framework 4.x) builds the exes, so nothing else is needed.

```powershell
# run the app directly
node server.js            # then open http://localhost:4317

# build the tray app and the installer -> "Clod AI Setup.exe"
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
```

Useful installer flags for testing: `/S` (silent), `/D=<folder>`, `/DryRun` (log what it would install, without installing), `/PretendMissing` (act as if Node.js, Ollama and Claude Code were missing). It logs to `%TEMP%\ClodAI-setup.log`.

## Project layout

| Path | What | Platform |
|---|---|---|
| `server.js` | Local server: runs Claude Code, talks to Ollama, downloads, stats | Cross-platform |
| `library.js` | Model library (reads ollama.com's catalog) | Cross-platform |
| `platform.js` | OS-specific bits: folder picker, battery, GPU, stopping runs | Windows, macOS, Linux |
| `index.html` | The whole interface | Cross-platform |
| `icons/` | App icons | Cross-platform |
| `windows/tray/` | Tray app (`Clod AI.exe`) and icon generator | Windows |
| `windows/installer/` | `Clod AI Setup.exe` | Windows |
| `macos/` | macOS version: [plan and status](macos/README.md) | macOS (in progress) |

The Windows 1.0.0 release is also kept as-is on the [`windows-v1`](../../tree/windows-v1) branch.

## Roadmap

- **macOS** (in progress): the server now runs on macOS; a menu bar app and `.dmg` are next. See [macos/README.md](macos/README.md).
- **Linux:** `platform.js` covers Linux too; it needs a launcher and a package.

## License

[MIT](LICENSE)
