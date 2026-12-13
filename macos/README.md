# Clod AI for macOS (in progress)

The interface (`index.html`) and server (`server.js`, `library.js`) are shared with Windows. `platform.js` already covers the macOS-specific parts of the server:

| Feature | Windows | macOS |
|---|---|---|
| Folder picker | WinForms dialog via PowerShell | `osascript` "choose folder" |
| Battery | `Win32_Battery` | `pmset -g batt` |
| GPU stats | `nvidia-smi` | none yet (Apple Silicon shares RAM with the GPU) |
| Stopping a run | `taskkill /T` | kills the run's process group |
| Claude Code | `~/.local/bin/claude.exe` | `~/.local/bin/claude` |

## Try it now (no app yet)

```sh
brew install node ollama        # or the installers from nodejs.org and ollama.com
curl -fsSL https://claude.ai/install.sh | bash   # Claude Code
OLLAMA_CONTEXT_LENGTH=32768 ollama serve &        # Claude Code needs the longer context
ollama pull qwen3:8b            # or a bigger model if you have the memory
node server.js                  # from the project root, then open http://localhost:4317
```

## To do

1. **Test the server on a Mac:** chats, the activity panel, folder picker, model library, downloads, Stop.
2. **Resource monitor:** show Apple Silicon unified memory and whether models run on the GPU (Metal). `ollama ps` already reports how much of a model is in GPU memory.
3. **Menu bar app** (the Windows tray app's equivalent): start/stop the server, open the window, start at login (a LaunchAgent). Likely Swift, or a small `.app` bundle around a shell script to start.
4. **App window:** open in Chrome's app mode if installed, otherwise Safari.
5. **Packaging:** a `.dmg` with `Clod AI.app`, plus a first-run check that installs missing Node.js, Ollama and Claude Code (Homebrew or the official installers), like the Windows setup.
6. **Signing:** unsigned apps need right-click > Open the first time; notarizing needs an Apple Developer account ($99/year).
7. **Models for Macs:** model notes and memory-based suggestions tuned for unified memory (e.g. 16 GB Macs: `qwen3:8b`; 32 GB+: `qwen3-coder:30b`).
