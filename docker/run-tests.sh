#!/bin/sh
# Runs inside the test container: compile, then the VS Code tests under Xvfb.
set -eu
[ -n "${MEEM_SKIP_COMPILE:-}" ] || npm run -s compile
Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
XVFB=$!
trap 'kill $XVFB 2>/dev/null || true' EXIT
for i in $(seq 1 50); do [ -e /tmp/.X11-unix/X99 ] && break; sleep 0.1; done
export DISPLAY=:99
# MEEM_TEST_PART: "suite" or "installed" for one half only.
[ "${MEEM_TEST_PART:-suite}" != suite ] || node ./out/test/runTest.js
[ "${MEEM_TEST_PART:-installed}" != installed ] || node ./out/test/runInstalled.js
