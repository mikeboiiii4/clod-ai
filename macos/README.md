# Clod AI for macOS

Released as **1.0.0** (a `.dmg`; see the main [README](../README.md#install-macos)). The interface (`index.html`) and server (`server.js`, `library.js`) are shared with Windows; `platform.js` covers the macOS-specific parts of the server:

| Feature | Windows | macOS |
|---|---|---|
| Folder picker | WinForms dialog via PowerShell | `osascript` "choose folder" |
| Battery (saves the NVIDIA GPU on battery; not shown) | `Win32_Battery` | `pmset -g batt` |
| GPU stats | `nvidia-smi` | `ioreg` utilization; model memory on the GPU from `ollama ps` (tested, M2 Pro) |
| RAM used | `os.freemem()` | `vm_stat`, like Activity Monitor's Memory Used (tested) |
| Stopping a run | `taskkill /T` | kills every descendant process, found with `ps` (Claude Code puts shell commands in their own process groups) |
| Model library | tested PC's limits (32 GB RAM, 8 GB GPU), no MLX | the Mac's own memory; Apple Silicon allows MLX, never NVIDIA-only formats (nvfp4, mxfp8); Intel Macs CPU only; no Ollama cloud models (they don't run on the Mac) |
| Claude Code | `~/.local/bin/claude.exe` | `~/.local/bin/claude` |

## Run from source

```sh
brew install node ollama        # or the installers from nodejs.org and ollama.com
curl -fsSL https://claude.ai/install.sh | bash   # Claude Code
launchctl setenv OLLAMA_CONTEXT_LENGTH 32768      # Claude Code needs the longer context (resets at reboot)
brew services start ollama
ollama pull qwen3:8b            # or a bigger model if you have the memory
node server.js                  # from the project root, then open http://localhost:4317
```

## To do

1. **Test the server on a Mac:** done on an M2 Pro (16 GB) with `qwen3:8b`: chats, file edits, the resource monitor, the model library and Stop work. Not yet tried: the folder picker dialog, downloads from the library, and MLX models (this Ollama build has an MLX runner, but none has been run here).
2. **Resource monitor:** done. GPU % from `ioreg`, "VRAM" = loaded models' GPU memory out of the ~2/3 of RAM Metal may use. No GPU temperature or power (they need sudo).
3. **Menu bar app:** done as a first version: `menubar/ClodAI.swift`, built with `menubar/build.sh` into `build/Clod AI.app` (universal, ad-hoc signed, no Dock icon). See below.
4. **App window:** done: Chrome's app mode (or Edge/Brave), otherwise Safari.
5. **Packaging:** done: `build.sh --release` puts the server inside the app (`Contents/Resources/app`) and makes `Clod-AI-<version>-macOS.dmg`. The packaged app keeps its data in `~/Library/Application Support/Clod AI` (`CLOD_DATA_DIR`). On first run, if Node.js, Ollama or Claude Code is missing, it offers `setup.command` in Terminal (Homebrew, Claude Code's installer, a starter model). Not yet run on a Mac that lacks them.
6. **Signing:** unsigned apps need right-click > Open the first time; notarizing needs an Apple Developer account ($99/year).
7. **Models for Macs:** model notes and memory-based suggestions tuned for unified memory (e.g. 16 GB Macs: `qwen3:8b`; 32 GB+: `qwen3-coder:30b`).

## Menu bar app

```sh
macos/menubar/build.sh          # makes macos/build/Clod AI.app (needs Xcode's command line tools)
open "macos/build/Clod AI.app"
```

It starts Ollama if it isn't running (with `OLLAMA_CONTEXT_LENGTH=32768`), starts `node server.js`, and opens the window. Menu: **Open Clod AI**, **Restart server**, **Start at login** (a LaunchAgent, `~/Library/LaunchAgents/local.clodai.menubar.plist`, that runs it with `--background`), **Open project folder**, **Open logs** (`~/Library/Logs/Clod AI`), **Quit** (stops the server). Opening the app again opens the window; there is only ever one icon.

If Ollama is already running without the 32K context (e.g. Homebrew's service after a restart of the Mac), the app restarts it with the context, or, while a model is loaded, shows **Restart Ollama with a 32K context** in the menu instead.

This development build runs the server from the project folder (recorded in its Info.plist). For testing, `open -n --env GUI_PORT=4318 "macos/build/Clod AI.app"` runs it on another port.

Tested on an M2 Pro: icon, server start, a second launch opening the window in Chrome's app mode. Not yet clicked through: Restart server, Start at login, Quit, and the Ollama restart.

## Agent environment

Small local models trip over Mac specifics, so the server sets up each run (see `agentEnv` and `agentNotes` in `platform.js`):

- `python` and `pip` point at a shared virtual environment, `~/.clodai/python-env`, made once from Homebrew's Python (offline). macOS has no `python` command, and Homebrew's Python refuses `pip install` outside a virtual environment.
- Homebrew and `~/.local/bin` are on PATH; Homebrew runs without auto-update or prompts.
- A short briefing is added to the system prompt: use `python`/`pip`, never `sudo` (nobody can type a password), what a "denied" command means under Local only.
- **Allow installs** (sidebar, on by default): pip, brew, npm and other package managers work while Local only still blocks web tools, curl, ssh, git push/pull and cloud models.
