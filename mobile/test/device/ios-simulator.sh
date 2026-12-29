#!/usr/bin/env bash
# Runs the real iPhone app in the simulator, with Hearth running by itself. (Used by .github/workflows/ios-simulator.yml)
set -euo pipefail
cd "$(dirname "$0")/../.."; out="${RUNNER_TEMP:-/tmp}"; id=com.shotgn16.hearth
cp test/device/ios-check.js ios/App/App/public/ios-check.js
for f in index.html hearth/index.html; do perl -pi -e 's#</body>#<script type="module" src="/ios-check.js"></script></body>#; s#connect-src \x27self\x27#connect-src \x27self\x27 http://127.0.0.1:18777#' "ios/App/App/public/$f"; done
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' ARCHS=arm64 -derivedDataPath "$out/sim" build > "$out/xcode.log" 2>&1 \
  || { grep -E "error:" "$out/xcode.log" | sort -u | head -20 | tee "$out/ios.log"; exit 1; }
app="$out/sim/Build/Products/Debug-iphonesimulator/App.app"
phone=$(xcrun simctl list devices available -j | python3 -c "import json,sys; print([d['udid'] for r,l in json.load(sys.stdin)['devices'].items() if 'iOS' in r for d in l if d['name'].startswith('iPhone')][-1])")
xcrun simctl boot "$phone"; xcrun simctl bootstatus "$phone" -b > /dev/null
xcrun simctl install "$phone" "$app"
PHONE=$phone APP_ID=$id SHOTS="$out/shots" node test/device/ios-listen.mjs 2>&1 | tee "$out/ios.log"
data=$(xcrun simctl get_app_container "$phone" "$id" data)
if grep -rqa "ZEBRA" "$data/Library/Application Support/hearth"; then echo "  ✗ something in its files can be read"; exit 1; fi
ls "$data/Library/Application Support/hearth/data" | grep -q '^m' && echo "  ✓ nothing in its files can be read" | tee -a "$out/ios.log"
