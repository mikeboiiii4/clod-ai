# Session handoff

What was built, decided and learned in the Claude Code sessions that made Clod AI, so work can continue on any machine. Start a new Claude Code session in this repo and say "read docs/SESSION-HANDOFF.md and continue". `CLAUDE.md` holds the standing rules; this file holds the history and open threads.

Last updated: 2026-12-13.

## The owner's goals and preferences

- **Local and private.** The point of Clod AI is running a Claude Code-style agent on local models with no data leaving the computer.
  - Local only mode is on by default; cloud models are never a default.
  - Flag anything that connects outside: for example, OpenCode was rejected partly because it contacted opencode.ai.
- **"Replicate the Claude experience, local only, on different models."** The UI deliberately mirrors the Claude apps: chats, an activity dock with live steps and diffs, model switching.
- **The agent must do the work itself.** The owner doesn't want to be told "run this in your terminal": Clod AI should run every command, install what's missing, and test.
- **Prefers Chrome.** The Windows tray app opens Clod AI as a Chrome app window, falling back to Edge.
- **Keep the Windows version safe** while macOS and Linux versions are built. Windows 1.0.0 is frozen on the `windows-v1` branch.
- **Name and icon.** "Clod AI" is a deliberate tongue-in-cheek knock-off of Claude. The icon is a clay spark swirl with a "clod" wordmark: "familiar but not on the nose". It must stay a distinct riff, never Anthropic's logo.
- **Personal data stays out of git.** Commits use the GitHub noreply address, and the public repo holds no personal paths, usernames or chat data.

## How we got here (short history)

1. **Compared Claude Code with OpenCode** on the same local model. Claude Code won: it was faster (197 s against 313 s), used fewer tool calls, didn't loop, and made no outside connections.
2. **Built the GUI.** It's a dependency-free Node server plus a single HTML page, and runs Claude Code in print mode against Ollama's Anthropic-compatible API.
3. **Added:**
   - a Windows tray launcher (C# compiled with the built-in .NET Framework `csc.exe`), with start at login and a taskbar icon;
   - an activity dock;
   - runs that survive closing the window or restarting the server, with a Continue button;
   - a chat backup file;
   - switching models mid-chat;
   - per-model notes.
4. **Packaged a per-user Windows installer** (`Clod AI Setup.exe`). It upgrades installs made under earlier names (Synapse AI, Cerebrix AI) and installs missing Node.js and Ollama (via winget) and Claude Code (via the official installer). It can also queue a starter model sized to the PC's RAM.
5. **Published the public repo** with an MIT license, a README with a not-affiliated-with-Anthropic notice, and release v1.0.0 with the installer.
6. **Started the macOS version.** OS-specific server code moved into `platform.js`, and the Windows parts into `windows/`. The plan is in `macos/README.md`.
7. **Fixed "the agent tells me to run commands"** (commits `4bbdbad` and `611eff7`):
   - Every run now appends an operating guide with `--append-system-prompt`: do the work yourself, install what's missing, test until it works, and here are the developer tools installed on this computer (`platform.devTools()`).
   - Safety net: if a reply still hands commands to the user (`handsBack()` in `server.js`), the server resumes the same session up to twice and tells the agent to run them itself. This is skipped in plan mode, after Stop, and when the user asked for instructions (`wantsInstructions()`).
   - Tested with `qwen3:30b`: on a task needing an uninstalled package, it installed the package, wrote the script, ran it and reported back.

## Things learned (troubleshooting)

- **Ollama 0.40.x crashed with "CUDA error: out of memory" on an 8 GB laptop GPU** when loading 30B models, even with free VRAM.
  - The cause: the new engine pins about 15 GB of host RAM for GPU transfers, and Windows refuses.
  - The fix: set the user environment variable `GGML_CUDA_NO_PINNED=1` and restart Ollama. `OLLAMA_GPU_OVERHEAD` has no effect on that engine.
  - Consider having the Windows installer set this variable.
- Claude Code needs at least 32K of context: set `OLLAMA_CONTEXT_LENGTH`.
- **Models, on an RTX 4060 8 GB laptop with 32 GB RAM:**

  | Model | Notes |
  |---|---|
  | `qwen3-coder:30b` | Best coder |
  | `gpt-oss:20b` | Good all-round |
  | `qwen3:30b` | OK, slow: about 6 of 20 GB fits on the GPU |
  | `qwen3:8b` | Fumbles multi-step work |
  | `gemma4` | Slow |

  Small local models are much weaker agents than Claude: expect less checking of their own work and more mistakes. Smaller steps help.
- **Windows build quirks:**
  - The C# source must be ASCII-only C# 5.
  - Check the server with `127.0.0.1`, not `localhost`: `localhost` resolved to IPv6 and broke the tray app's check.
  - The installer's `/DryRun` and `/PretendMissing` flags test the dependency installs without installing anything.
- **Testing:** use a test server on port 4318 or 4319 (`GUI_PORT`). Never touch the owner's copy on port 4317, and don't download big models in tests.

## Open threads / next steps

1. **macOS version.** Follow `macos/README.md`. `platform.js` has macOS code for the folder picker (`osascript`), the battery (`pmset`) and stopping runs (process groups), but none of it has run on a Mac yet. Still to build: an Apple Silicon resource monitor, a menu bar app, a `.dmg`, and model suggestions for Macs.
2. **Windows:** rebuild with `windows\installer\build.ps1` after any app change, and reinstall: the installed copy runs from `%LOCALAPPDATA%\Programs\Clod AI`, not from the repo.
3. **Ideas not done yet:**
   - Show a clear message when Ollama fails to load a model; today the run just retries and ends with a vague error.
   - Have the installer set `GGML_CUDA_NO_PINNED=1` for NVIDIA laptops.
   - A Linux launcher and package.
4. **Cosmetic:** commit `35863b5` ("Start the macOS version…") went up with the previous commit's message by mistake. The owner can approve rewriting it; otherwise leave it.
