#!/bin/bash
# Launch Claude Code with the flotilla plugin against the smoke installation.
# Run from anywhere; the session starts in smoke/workspace/.
set -euo pipefail
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
PKG=$(cd "$HERE/../../.." && pwd)
if [ "${1:-}" = "--reset" ]; then
  rm -rf "$HERE/workspace/evidence" "$HERE/install/campaigns/smoke/hello/evidence" "$HERE/install/campaigns/smoke/world/evidence" "$HERE/install/campaigns/smoke/ledger.db"*
  (cd "$PKG" && git checkout -q -- adapters/claude-code/smoke/install/campaigns/smoke/hello/RUN.md adapters/claude-code/smoke/install/campaigns/smoke/world/RUN.md)
  echo "smoke reset"; exit 0
fi
cd "$HERE/workspace"
export FLEET_PACKAGE="$PKG" FLEET_INSTALL="$HERE/install" FLEET_SETTINGS="$HERE/install/bindings/team/harness.settings.json"
echo "FLEET_PACKAGE=$FLEET_PACKAGE"; echo "FLEET_INSTALL=$FLEET_INSTALL"; echo "cwd=$PWD"
# bypassPermissions: the fixture touches nothing real, and in auto mode the server-side write classifier
# returned "no verdict" for every Write in early runs, allow rules included. See README.
exec claude --permission-mode bypassPermissions --settings "$FLEET_SETTINGS" --plugin-dir "$PKG/adapters/claude-code" "$@"
