#!/usr/bin/env bash
# TachoLab reproducible build without Gradle (Ubuntu 24.04 / WSL).
# apt install openjdk-17-jdk-headless dalvik-exchange android-sdk-platform-23 aapt zipalign apksigner nodejs
set -euo pipefail
cd "$(dirname "$0")"
ANDROID_JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
KEYSTORE=${KEYSTORE:-$HOME/.tacholab/review.jks}
OUT=build; APK=TachoLab-0.5-review-ble0.4.8.apk
rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/apk/assets"

echo "== 1. tests"
node tests/test_engine.js assets/engine.js | tail -1 | grep -q ", 0 failed" || { echo "engine tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_legal.js assets/legal.js | tail -1 | grep -q ", 0 failed" || { echo "legal tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_shifts.js assets/shifts.js ${REAL_ENGINE:-} ${REAL_DDD_SHIFTS:-} ${REAL_EXPECT:-} | tail -1 | grep -q ", 0 failed" || { echo "shift tests failed"; exit 1; }
TZ=Europe/Warsaw node tests/test_severity.js assets/severity.js assets/shifts.js | tail -1 | grep -q ", 0 failed" || { echo "severity tests failed"; exit 1; }
node tests/test_records.js assets/records.js | tail -1 | grep -q ", 0 failed" || { echo "records tests failed"; exit 1; }

echo "== 2. bundle.html + CSP"
python3 -I make_bundle.py assets
cp assets/bundle.html "$OUT/apk/assets/"   # only the bundle is loaded at runtime

echo "== 3. java -> dex"
javac -Xlint:-options -source 8 -target 8 -encoding UTF-8 -bootclasspath "$ANDROID_JAR" -cp "$ANDROID_JAR" \
      -d "$OUT/classes" $(find src -name '*.java')
if command -v dalvik-exchange >/dev/null 2>&1; then
  dalvik-exchange --dex --min-sdk-version=26 --output="$OUT/apk/classes.dex" "$OUT/classes"
else  # Android SDK build-tools (CI): d8 does the same job
  mkdir -p "$OUT/dex"
  d8 --min-api 26 --lib "$ANDROID_JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
  mv "$OUT/dex/classes.dex" "$OUT/apk/classes.dex"
fi

echo "== 3b. JVM test: GATT whitelist + log masking"
javac -nowarn -encoding UTF-8 -cp "$OUT/classes:$ANDROID_JAR" -d "$OUT/test" tests/BleLogicTest.java
java -Dfile.encoding=UTF-8 -cp "$OUT/test:$OUT/classes:$ANDROID_JAR" org.tacholab.app.BleLogicTest | tail -1 | grep -q "all passed" || { echo "JVM test failed"; exit 1; }

echo "== 3c. protocol tests (KWP frames, whitelist, state machine; optional replay of a real capture)"
javac -nowarn -encoding UTF-8 -d "$OUT/ptest" src/org/tacholab/app/Kwp.java src/org/tacholab/app/CardDownload.java src/org/tacholab/app/Ddd.java src/org/tacholab/app/FlowControl.java src/org/tacholab/app/OpQueue.java src/org/tacholab/app/SessionGuard.java src/org/tacholab/app/PowerTrace.java src/org/tacholab/app/TransportPolicy.java src/org/tacholab/app/WriteTracker.java src/org/tacholab/app/DownloadStatus.java tests/ProtocolTest.java tests/FlowControlTest.java tests/SpecTransportTest.java tests/Round2Test.java
java -Dfile.encoding=UTF-8 -cp "$OUT/ptest" org.tacholab.app.ProtocolTest ${REPLAY_FIXTURE:-} ${REPLAY_DDD:-} | tail -1 | grep -q "all passed" || { echo "protocol tests failed"; exit 1; }
java -Dfile.encoding=UTF-8 -cp "$OUT/ptest" org.tacholab.app.FlowControlTest | tail -1 | grep -q "all passed" || { echo "flow control tests failed"; exit 1; }
java -Dfile.encoding=UTF-8 -cp "$OUT/ptest" org.tacholab.app.SpecTransportTest ${REAL_DDD_FIXTURE:-} | tail -1 | grep -q "all passed" || { echo "spec/fault transport tests failed"; exit 1; }
java -Dfile.encoding=UTF-8 -cp "$OUT/ptest" org.tacholab.app.Round2Test | tail -1 | grep -q "all passed" || { echo "round-2 orchestration tests failed"; exit 1; }

echo "== 4. package"
aapt package -f -M AndroidManifest.xml -S res -I "$ANDROID_JAR" -A "$OUT/apk/assets" -F "$OUT/unsigned.apk"
(cd "$OUT/apk" && zip -q -X "../unsigned.apk" classes.dex)
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

echo "== 5. sign"
if [ -n "${SKIP_SIGN:-}" ]; then
  # CI: leave the APK unsigned, the owner signs it with his own key (an APK signed with another key cannot update an installed one)
  cp "$OUT/aligned.apk" "${APK%.apk}-unsigned.apk"; sha256sum "${APK%.apk}-unsigned.apk"
else
if [ ! -f "$KEYSTORE" ]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -keystore "$KEYSTORE" -alias review -keyalg RSA -keysize 3072 -validity 3650 \
          -storepass "${KS_PASS:-tacholab-review}" -keypass "${KS_PASS:-tacholab-review}" \
          -dname "CN=TachoLab Review Build" >/dev/null
fi
apksigner sign --ks "$KEYSTORE" --ks-key-alias review --ks-pass "pass:${KS_PASS:-tacholab-review}" \
         --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true \
         --out "$APK" "$OUT/aligned.apk"
apksigner verify --verbose "$APK" | grep -E "Verifies|v2|v3"
sha256sum "$APK"
fi
# optional UI smoke test (needs: npm i jsdom@24, then NODE_PATH=<node_modules>)
if [ -n "${NODE_PATH:-}" ]; then TZ=Europe/Warsaw node tests/smoke_bundle.js assets/bundle.html | tail -1 | tee /dev/stderr | grep -q ", 0 failed" || { echo "UI smoke failed"; exit 1; }; fi
