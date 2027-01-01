#!/usr/bin/env bash
# Gets a fresh Linux machine (a Claude cloud session, a Codespace, any VM) ready to work on AskTheMove.
# Nothing here needs the owner's Mac. Safe to run again: finished steps are skipped.
#
#   scripts/cloud_setup.sh          everything the browser app, the site and their tests need
#   scripts/cloud_setup.sh --full   also the engines and endgame tables the older server tests use (~1 GB)
set -euo pipefail
cd "$(dirname "$0")/.."

[ "$(uname -s)" = Linux ] || { echo "This script is for Linux. On a Mac, see docs/application.md." >&2; exit 1; }

# The repository needs Node 24. Claude's cloud machines keep it beside their default Node 22.
[ -x /opt/node24/bin/node ] && export PATH="/opt/node24/bin:$PATH"
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 24 ] || { echo "Node 24 or newer is needed, found $(node -v)." >&2; exit 1; }

missing=()
for tool in just zstd; do command -v "$tool" >/dev/null || missing+=("$tool"); done
if [ "${1:-}" = --full ]; then
  python3 -c 'import sys; sys.exit(sys.version_info < (3, 11))' || { echo "--full needs Python 3.11 or newer." >&2; exit 1; }
  python3 -c 'import ensurepip' 2>/dev/null || missing+=(python3-venv)
  for tool in make g++ curl; do command -v "$tool" >/dev/null || missing+=("$tool"); done
fi
if [ ${#missing[@]} -gt 0 ]; then
  sudo=; [ "$(id -u)" = 0 ] || sudo=sudo
  $sudo apt-get install -y -q "${missing[@]}" >/dev/null 2>&1 ||
    { $sudo apt-get update -q >/dev/null; $sudo apt-get install -y -q "${missing[@]}" >/dev/null; }
fi

# npm ci wipes node_modules, so only run it when the lockfile changed since the last install.
for dir in . site; do
  stamp="$dir/node_modules/.cloud-setup"
  sum=$(sha256sum "$dir/package-lock.json" | cut -d' ' -f1)
  [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$sum" ] && continue
  npm --prefix "$dir" ci --no-audit --no-fund --loglevel=error
  echo "$sum" > "$stamp"
done

# The smoke test needs a browser. Claude's cloud machines already have one.
node -e "
  let p; try { p = require('/opt/node22/lib/node_modules/playwright') } catch { p = require('playwright') }
  p.chromium.launch().then(b => b.close())" 2>/dev/null || npx playwright install --with-deps chromium

if [ "${1:-}" = --full ]; then
  engines="${CHESSLAB_ENGINES_DIR:-data/engines}"
  for engine in stockfish19 stockfish18 stockfish18-lite stockfish16; do
    grep -qs "\"$engine\":" "$engines/manifest.json" || python3 scripts/install_engines.py "$engine"
  done
  python3 -m venv data/explorer/.venv
  data/explorer/.venv/bin/python -m pip install -q --disable-pip-version-check chess==1.11.2
  python3 scripts/download_tablebases.py
  echo "For the server tests: export STOCKFISH_PATH=$(realpath "$engines")/stockfish19/stockfish"
fi

echo "Ready. Node $(node -v)."
[ "$(command -v node)" = /opt/node24/bin/node ] && echo 'In your shell: export PATH=/opt/node24/bin:$PATH'
exit 0
