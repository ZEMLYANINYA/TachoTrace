#!/usr/bin/env bash
# TachoLab reproducible build without Gradle (Ubuntu 24.04 / WSL).
# apt install openjdk-17-jdk-headless dalvik-exchange android-sdk-platform-23 aapt zipalign apksigner nodejs
set -euo pipefail
cd "$(dirname "$0")"
ANDROID_JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
KEYSTORE=${KEYSTORE:-$HOME/.tacholab/fleet.jks}
OUT=build; APK=TachoLab-fleet-0.1.apk
rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/apk/assets"

echo "== 1. tests"
node tests/test_engine.js assets/engine.js | tail -1 | grep -q ", 0 failed" || { echo "engine tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_legal.js assets/legal.js | tail -1 | grep -q ", 0 failed" || { echo "legal tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_shifts.js assets/shifts.js ${REAL_ENGINE:-} ${REAL_DDD_SHIFTS:-} ${REAL_EXPECT:-} | tail -1 | grep -q ", 0 failed" || { echo "shift tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_severity.js assets/severity.js assets/shifts.js | tail -1 | grep -q ", 0 failed" || { echo "severity tests failed"; exit 1; }
node tests/test_records.js assets/records.js | tail -1 | grep -q ", 0 failed" || { echo "records tests failed"; exit 1; }

node tests/test_fuel.js
node tests/test_ddd_range.js
node tests/test_ddd_store.js
node tests/test_ledger_recovery.js
node tests/test_ble_import.js
node tests/test_receipt.js
echo "== 2. bundle.html + CSP"
python3 -I make_bundle.py assets
cp assets/bundle.html "$OUT/apk/assets/"   # only the bundle is loaded at runtime

echo "== 3. java -> dex"
javac -Xlint:-options -source 8 -target 8 -encoding UTF-8 -bootclasspath "$ANDROID_JAR" -cp "$ANDROID_JAR" \
      -d "$OUT/classes" src/org/tacholab/app/MainActivity.java
if command -v dalvik-exchange >/dev/null 2>&1; then
  dalvik-exchange --dex --min-sdk-version=26 --output="$OUT/apk/classes.dex" "$OUT/classes"
else  # Android SDK build-tools (CI): d8 does the same job
  mkdir -p "$OUT/dex"
  d8 --min-api 26 --lib "$ANDROID_JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
  mv "$OUT/dex/classes.dex" "$OUT/apk/classes.dex"
fi

echo "== 4. package"
aapt package -f -M AndroidManifest.xml -S res -I "$ANDROID_JAR" -A "$OUT/apk/assets" -F "$OUT/unsigned.apk"
(cd "$OUT/apk" && zip -q -X "../unsigned.apk" classes.dex)
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "== 5. sign"
if [ -n "${SKIP_SIGN:-}" ]; then
  # CI: leave the APK unsigned, the owner signs it with his own key (an APK signed with another key cannot update an installed one)
  cp "$OUT/aligned.apk" "${APK%.apk}-unsigned.apk"; sha256sum "${APK%.apk}-unsigned.apk"
else
: "${KS_PASS:?Set KS_PASS to your private signing password, or use SKIP_SIGN=1}"
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -keystore "$KEYSTORE" -alias fleet -keyalg RSA -keysize 3072 -validity 3650 \
          -storepass "${KS_PASS}" -keypass "${KS_PASS}" \
          -dname "CN=TachoTrace Fleet" >/dev/null
fi
apksigner sign --ks "$KEYSTORE" --ks-key-alias fleet --ks-pass "pass:${KS_PASS}" \
         --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true \
         --out "$APK" "$OUT/aligned.apk"
apksigner verify --verbose "$APK" | grep -E "Verifies|v2|v3"
sha256sum "$APK"
fi
# Fleet UI smoke tests live in tests/fleet_browser.py (requires Chromium and Playwright).
