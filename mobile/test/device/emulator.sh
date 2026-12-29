#!/usr/bin/env bash
# Runs emulator.mjs, and shows the phone's own log if something fails. (Used by .github/workflows/android-emulator.yml)
set -o pipefail
out="${RUNNER_TEMP:-/tmp}"
adb shell settings put global hide_error_dialogs 1
node "$(dirname "$0")/emulator.mjs" "$out/shots" 2>&1 | tee "$out/emulator.log" && exit 0
adb logcat -d > "$out/logcat.txt"
{
  echo "--- phone log"
  grep -E 'FATAL|AndroidRuntime|ANR in|has died|am_crash|Fatal signal|Abort message|lowmemorykiller|lmkd|Killing [0-9]+:com.shotgn16|backtrace|#0[0-9] pc|Capacitor.*(rror|xception)' "$out/logcat.txt" | grep -v 'Zygote' | tail -60 | cut -c1-260
} | tee -a "$out/phone.log"
exit 1
