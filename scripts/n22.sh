#!/usr/bin/env bash
# Runs the given command with Node >= 22 (PATH first, then nvm's 22).
set -e
major() { "$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0; }
if command -v node >/dev/null && [ "$(major node)" -ge 22 ]; then exec "$@"; fi
for d in "$HOME"/.nvm/versions/node/v22.*/bin "$HOME"/.nvm/versions/node/v2[3-9].*/bin; do
  if [ -x "$d/node" ]; then export PATH="$d:$PATH"; exec "$@"; fi
done
echo 'Node >= 22 is required (install it or run: nvm install 22)' >&2
exit 1
