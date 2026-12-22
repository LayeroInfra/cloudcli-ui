# shellcheck shell=bash
# One monitor per launcher. Never restart the application or its build agent.
ui_responds() {
  # An HTTP error still means SSH is healthy. Do not churn SSH during a deploy.
  curl --noproxy '*' -sk --max-time 3 -o /dev/null "${UI_URL}/api/auth/status"
}

monitor_tunnels() {
  local manual=false pid
  if [ -f "$LOG_DIR/reconnect" ]; then
    rm -f "$LOG_DIR/reconnect"
    manual=true
  fi
  if ! "$manual" && ui_responds; then
    failures=0
    retry_after=0
    rm -f "$LOG_DIR/reconnecting"
  else
    failures=$((failures + 1))
    pid="$(cat "$LOG_DIR/tunnel.pid" 2>/dev/null || true)"
    if ! "$manual"; then
      if [ "$failures" -lt 2 ] && [[ "$pid" =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null; then
        return 0
      fi
      if [ "$SECONDS" -lt "$retry_after" ]; then return 0; fi
    fi
    touch "$LOG_DIR/reconnecting"
    echo "$(date '+%FT%T%z') reconnect manual=$manual failures=$failures" >>"$LOG_DIR/tunnel.log"
    if ! "$ROOT/bin/start-tunnel.sh" --restart || ! ui_responds; then
      retry_after=$((SECONDS + (failures < 5 ? failures * 5 : 30)))
      return 0
    fi
    failures=0
    retry_after=0
    rm -f "$LOG_DIR/reconnecting"
  fi
  pid="$(cat "$LOG_DIR/preview-tunnel.pid" 2>/dev/null || true)"
  if "$manual" || { [ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; }; then
    "$ROOT/bin/start-preview-tunnel.sh" || true
  fi
}
