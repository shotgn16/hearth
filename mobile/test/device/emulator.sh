#!/usr/bin/env bash
# Runs emulator.mjs, and shows the phone's own log if something fails. (Used by .github/workflows/android-emulator.yml)
set -o pipefail
out="${RUNNER_TEMP:-/tmp}"
node "$(dirname "$0")/emulator.mjs" "$out/shots" 2>&1 | tee "$out/emulator.log" && exit 0
adb logcat -d | grep -iE 'hearth|llama|ggml|litert|AndroidRuntime|DEBUG|Capacitor' | tail -150
exit 1
