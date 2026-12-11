#!/usr/bin/env bash
set -e

project=$(cd -- "$(dirname -- "$0")" && pwd -P)
if [[ ${1:-} == --in-terminal ]]; then
  shift
elif [[ ${1:-} != --install && ! -t 0 && ! -t 1 && ! -t 2 ]]; then
  if command -v ptyxis >/dev/null 2>&1; then
    exec ptyxis --new-window -- "$project/launch-linux.sh" --in-terminal "$@"
  elif command -v gnome-terminal >/dev/null 2>&1; then
    exec gnome-terminal -- "$project/launch-linux.sh" --in-terminal "$@"
  elif command -v x-terminal-emulator >/dev/null 2>&1; then
    exec x-terminal-emulator -e "$project/launch-linux.sh" --in-terminal "$@"
  elif command -v xterm >/dev/null 2>&1; then
    exec xterm -e "$project/launch-linux.sh" --in-terminal "$@"
  fi
  printf '%s\n' '请在终端中运行 launch-linux.sh。' >&2
  exit 1
fi

has_supported_node() {
  command -v node >/dev/null 2>&1 && node -e '
    const [major, minor] = process.versions.node.split(".").map(Number);
    process.exitCode = major > 24 || (major === 24 && minor >= 9) ? 0 : 1;
  ' >/dev/null 2>&1
}

nvm_script="${NVM_DIR:-$HOME/.nvm}/nvm.sh"
if ! has_supported_node; then
  if [[ -s $nvm_script ]]; then
    source "$nvm_script" --no-use
    nvm use --silent default >/dev/null 2>&1 || nvm use --silent node >/dev/null 2>&1 || true
  fi
  if ! has_supported_node; then
    printf '%s\n' '需要 Node.js 24.9 或更新版本。' >&2
    exit 1
  fi
fi

exec node "$project/gui/launch.mjs" "$@"
