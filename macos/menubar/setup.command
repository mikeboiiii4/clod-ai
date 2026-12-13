#!/bin/bash
# Clod AI first-run setup for macOS. Clod AI opens this in Terminal when something it needs is missing.
# It installs, only if missing: Homebrew, Node.js, Ollama and Claude Code, then offers a starter model.
# These downloads come from brew.sh / Homebrew, claude.ai (Claude Code's official installer) and ollama.com.
# Nothing else is sent anywhere. Safe to run again: it skips what is already installed.
set -u
bold() { printf '\n\033[1m%s\033[0m\n' "$1"; }

bold "Clod AI setup"
echo "This installs what Clod AI needs to run local models on this Mac."
echo "Press Return to start, or close this window to cancel."
read -r _

# Homebrew (asks for your Mac password: it installs into /opt/homebrew)
BREW=""
for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && BREW="$b" && break; done
if [ -z "$BREW" ]; then
  bold "Installing Homebrew (it will ask for your Mac password)"
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" || { echo "Homebrew didn't install."; exit 1; }
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && BREW="$b" && break; done
fi
eval "$("$BREW" shellenv)"
export HOMEBREW_NO_ENV_HINTS=1

if ! command -v node >/dev/null; then
  bold "Installing Node.js"
  brew install node || { echo "Node.js didn't install."; exit 1; }
fi

if ! command -v ollama >/dev/null && [ ! -d /Applications/Ollama.app ]; then
  bold "Installing Ollama"
  brew install ollama || { echo "Ollama didn't install."; exit 1; }
fi

if [ ! -x "$HOME/.local/bin/claude" ] && ! command -v claude >/dev/null; then
  bold "Installing Claude Code (official installer from claude.ai)"
  curl -fsSL https://claude.ai/install.sh | bash || { echo "Claude Code didn't install."; exit 1; }
fi

# A starter model, sized for this Mac's memory
OLLAMA="$(command -v ollama || echo /Applications/Ollama.app/Contents/Resources/ollama)"
started=""
if ! curl -s -m 2 http://127.0.0.1:11434/api/version >/dev/null; then
  OLLAMA_CONTEXT_LENGTH=32768 "$OLLAMA" serve >/dev/null 2>&1 &
  started=$!
  for _ in $(seq 1 20); do curl -s -m 1 http://127.0.0.1:11434/api/version >/dev/null && break; sleep 1; done
fi
if [ -z "$("$OLLAMA" list 2>/dev/null | tail -n +2)" ]; then
  gb=$(( $(sysctl -n hw.memsize) / 1073741824 ))
  if [ "$gb" -ge 36 ]; then model="qwen3-coder:30b"; size="19 GB"; else model="qwen3:8b"; size="5 GB"; fi
  bold "Download a starter model?"
  echo "$model ($size) suits this Mac (${gb} GB memory). You can add others later in Clod AI's model library."
  printf "Download it now? [Y/n] "
  read -r answer
  case "$answer" in n|N|no|No) echo "Skipped.";; *) "$OLLAMA" pull "$model";; esac
fi
[ -n "$started" ] && kill "$started" 2>/dev/null

bold "All set. Opening Clod AI..."
open -b local.clodai.menubar 2>/dev/null || true
