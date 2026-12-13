<p align="center"><img src="icons/icon-192.png" width="96" alt="Clod AI icon"></p>

# Clod AI

**Claude at home.** A desktop app for running the [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) agent on your own local models through [Ollama](https://ollama.com). Your code, files and chats stay on your computer. For **Windows** and **macOS**.

> **Unofficial.** Clod AI is a hobby project and a tongue-in-cheek knock-off. It is **not made by, affiliated with or endorsed by Anthropic**. "Claude" and "Claude Code" are Anthropic's. Clod AI only launches the Claude Code CLI you install yourself, pointed at Ollama instead of Anthropic's servers.

## What it does

- **Chats like the Claude apps:** multiple chats in tabs, grouped by working folder, with full history that survives restarts.
- **A real agent:** reads and edits files, runs commands and tasks in the folder you pick, with permission modes from read-only to full access.
- **Activity panel:** see live what the agent is doing: each step, command output, and a diff of every file it changes.
- **Local only mode (on by default):** blocks web tools, cloud models and network commands like `curl` or `git push`, so nothing leaves your computer. Switch it off when you want them.
- **Allow installs (on by default):** lets the agent install the packages a task needs (pip, Homebrew, npm) even in Local only mode. Turn it off to block those downloads too.
- **Model library:** browse and download Ollama models from inside the app. Only models that can run the agent (tool support, enough context) and fit your PC are listed, with notes on what each is good and bad at.
- **Resource monitor:** CPU, RAM, GPU and VRAM use, and whether the model is running on the GPU or spilling onto the CPU.
- **Switch models mid-chat,** and pick up interrupted runs with **Continue**.
- **Tray / menu bar app:** runs quietly in the Windows system tray or the Mac menu bar, optionally starting at login.

## Install (Windows)

1. Download **Clod AI Setup.exe** from [Releases](../../releases).
2. Run it. It checks for what Clod AI needs and installs anything missing from the official sources:
   - [Node.js](https://nodejs.org) (runs the app) and [Ollama](https://ollama.com) (runs the models), via winget
   - [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), via Anthropic's installer
   - optionally a starter model sized for your PC's memory
3. Open **Clod AI** from the desktop or Start menu.

It installs per user (no admin rights needed for the app itself) and can be removed from **Settings > Apps**. Uninstalling keeps your chat backup.

Windows may warn about an unrecognized app, because the installer isn't code-signed. Choose **More info > Run anyway**, or build it yourself (below).

## Install (macOS)

1. Download **Clod-AI-1.0.0-macOS.dmg** from [Releases](../../releases), open it and drag **Clod AI** into **Applications**.
2. Open it. The app isn't notarized by Apple, so the first time macOS blocks it: open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway** (on older macOS: right-click the app > **Open**).
3. If Node.js, Ollama or Claude Code is missing, Clod AI offers **Install for me**: a Terminal window installs them (with [Homebrew](https://brew.sh) and Claude Code's official installer) and offers a starter model sized for your Mac. It may ask for your Mac password (for Homebrew).
4. Clod AI lives in the menu bar (the swirl icon): **Open Clod AI**, **Restart server**, **Start at login**, **Quit**.

Apple Silicon and Intel Macs, macOS 12 or later (Ollama itself needs macOS 14). Chats are kept in `~/Library/Application Support/Clod AI`, logs in `~/Library/Logs/Clod AI`. The window opens in Chrome's app mode if you have Chrome (or Edge, Brave), otherwise Safari.

On a Mac, each agent run also gets a ready Python environment (`python` and `pip install` just work) and Homebrew on its PATH, so the agent can set up and run things itself.

## Which model?

Claude Code needs a model with **tool calling** and a long context (Clod AI sets Ollama to 32K for new installs). On an 8 GB GPU / 32 GB RAM laptop:

| Model | Good for | Weak at |
|---|---|---|
| `qwen3-coder:30b` | Coding; reliable with tools | Slow to start, needs ~32 GB RAM |
| `gpt-oss:20b` | All-round tasks and reasoning | Weaker at writing code |
| `qwen3:8b` | Quick questions, small edits | Loses track on multi-step work |

On a 16 GB Mac, `qwen3:8b` runs fully on the GPU and is the tested pick. `qwen2.5-coder` can't run tools in Claude Code (it writes tool calls as text), so Clod AI greys it out.

Small models are noticeably weaker agents than Claude itself. That's the trade for running fully local.

## Build from source

**Windows:** requires Windows, Node.js and PowerShell. The C# compiler that ships with Windows (.NET Framework 4.x) builds the exes, so nothing else is needed.

```powershell
# run the app directly
node server.js            # then open http://localhost:4317

# build the tray app and the installer -> "Clod AI Setup.exe"
powershell -ExecutionPolicy Bypass -File windows\installer\build.ps1
```

**macOS:** requires Node.js and Xcode's command line tools (`xcode-select --install`).

```sh
node server.js                          # run the app directly, then open http://localhost:4317
macos/menubar/build.sh                  # menu bar app for development (runs this folder's server)
macos/menubar/build.sh --release        # release app + macos/build/Clod-AI-1.0.0-macOS.dmg
```

Useful Windows installer flags for testing: `/S` (silent), `/D=<folder>`, `/DryRun` (log what it would install, without installing), `/PretendMissing` (act as if Node.js, Ollama and Claude Code were missing). It logs to `%TEMP%\ClodAI-setup.log`.

## Project layout

| Path | What | Platform |
|---|---|---|
| `server.js` | Local server: runs Claude Code, talks to Ollama, downloads, stats | Cross-platform |
| `library.js` | Model library (reads ollama.com's catalog) | Cross-platform |
| `platform.js` | OS-specific bits: folder picker, GPU and memory stats, stopping runs, the agent's environment | Windows, macOS, Linux |
| `index.html` | The whole interface | Cross-platform |
| `icons/` | App icons | Cross-platform |
| `windows/tray/` | Tray app (`Clod AI.exe`) and icon generator | Windows |
| `windows/installer/` | `Clod AI Setup.exe` | Windows |
| `macos/menubar/` | Menu bar app (`ClodAI.swift`), `build.sh` (app and `.dmg`), first-run `setup.command` | macOS |
| `macos/README.md` | macOS notes and status | macOS |

The Windows 1.0.0 release is also kept as-is on the [`windows-v1`](../../tree/windows-v1) branch.

## Roadmap

- **Linux:** `platform.js` covers Linux too; it needs a launcher and a package.

## License

[MIT](LICENSE)
