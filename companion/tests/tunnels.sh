#!/bin/bash
set -euo pipefail
source companion/bin/lib/tunnel-monitor.sh
ROOT=$(mktemp -d)
trap 'rm -rf "$ROOT"' EXIT
LOG_DIR=$ROOT
mkdir "$ROOT/bin"
cat > "$ROOT/bin/start-tunnel.sh" <<'STUB'
#!/bin/bash
test "$1" = --restart || exit 1
echo restart >> "$(dirname "$0")/calls"
STUB
chmod +x "$ROOT/bin/start-tunnel.sh"
ln -s /usr/bin/true "$ROOT/bin/start-preview-tunnel.sh"
failures=0 retry_after=0
ui_responds() { "$healthy"; }
healthy=true
monitor_tunnels
test ! -f "$ROOT/bin/calls"
healthy=false
echo $$ > "$ROOT/tunnel.pid"
monitor_tunnels
test ! -f "$ROOT/bin/calls"
monitor_tunnels
test -f "$ROOT/reconnecting"
monitor_tunnels
test "$(wc -l < "$ROOT/bin/calls")" -eq 1
healthy=true
touch "$ROOT/reconnect"
monitor_tunnels
test "$(wc -l < "$ROOT/bin/calls")" -eq 2
test ! -f "$ROOT/reconnecting"
test ! -f "$ROOT/reconnect"
