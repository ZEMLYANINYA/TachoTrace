# TachoTrace Fleet 0.1

Development branch from main `9892269f5ffb8e4e6f41d715c534f4c2a21ec2a9`.
Separate application ID `org.tacholab.app.fleet` installs alongside the original.
Four screens: DDD overview, DDD files and UTC range totals, fuel ledger, settings.
Inherited DDD parser, shift/rule engine, vehicle/place records and severity logic remain unchanged.
G1/G2 driver-card DDD (including G2v2) is supported by the inherited parser; vehicle-unit DDD is not supported.
DDD digital signatures are not validated. Analysis is not proof of regulatory compliance.
Original APK is not affected; import DDD files again in the separate app.

## Fuel log
- Registration plate entered manually; latest plate and provider suggested for next fill.
- Receipt local date/time; no inferred timezone. Station or address or coordinates required; ISO country optional.
- Diesel/AdBlue, integer millilitres; DKV / AS24 / Shell / OMV / other. No card numbers.
- Optional odometer, amount + currency, note, diesel full-tank flag.
- Native GPS requested only on demand; fresh fix, fix time and accuracy. Coordinates may be entered manually. GPS refers to current phone location, not the address of an old receipt.
- Local WebView storage, separate DDD and fuel keys. CRUD, date/vehicle filter, per-fuel totals and per-currency totals.
- Full-to-full estimate per vehicle, diesel only, includes intermediate recorded fills. Missing fills or incorrect odometers make the estimate inaccurate. No estimate for uncertain ordering, reversed odometer or missing full-tank readings.
- CSV export respects active filters (unset = all records); UTF-8 BOM, comma delimiter, decimal dot, CRLF, quoted text and formula-injection neutralization. Android Storage Access Framework chooses destination.
- 5,000-row cap and WebView storage quota; export regularly. No backup/restore or cloud sync yet. Uninstall/clear app data removes records.
- UI languages RU/EN/PL.

APK contains only MainActivity and the offline HTML bundle. Inherited unbundled Bluetooth/payroll code and legacy UI tests remain in the repository but are not part of this app or its build. No INTERNET/Bluetooth permissions, no background GPS, no JavascriptInterface.

## Build and verification
Run existing workflow **apk** manually on branch `feature/fleet-edition` (Actions → Run workflow → branch). It generates `TachoLab-fleet-0.1-unsigned.apk`.
Alternatively use existing Android SDK build environment:
```bash
SKIP_SIGN=1 bash build.sh
# or set private KS_PASS; default separate keystore ~/.tacholab/fleet.jks
bash build.sh
```
No release APK, device test or native compilation was completed in this environment (Android SDK unavailable).
Existing 128 JS tests (engine/legal/shifts/severity/records), fuel and DDD-range tests, bundle generation and static DOM/i18n checks passed.
`tests/fleet_browser.py` tests CRUD, persistence, filter/export data, mocked native GPS, synthetic DDD and locale switching. The current environment lacks a working Chromium executable: this test is not verified yet.

Device acceptance:
1. Install separate signed APK alongside original. Verify no Bluetooth/Internet permission.
2. Open known driver DDD, verify totals/shifts against original and compare on real card files.
3. Save diesel/AdBlue records, kill/restart app, edit/filter/delete. Verify actual CSV bytes in trusted local folder; cancel export and simulate write failure.
4. Test GPS permission denial, approximate-only permission, GPS off, fresh fix, timeout and app backgrounding.
5. Check RU/EN/PL layouts on a small phone, large font and dark/light themes.
6. Verify long CSV export, full storage and restart behavior before real use.

## Initial 0.1 plan: receipt OCR
Not implemented in the initial 0.1 APK. Collect a few redacted photos from different stations. Add on-device OCR and structured field extraction, preserving manual entry. OCR populates an editable draft with uncertain fields flagged; user verifies and explicitly saves. Do not retain or export card identifiers; do not infer missing data. Compare decimal separators, dates, currency, multiple fuel lines, total vs net, and receipt location vs GPS. No network upload.

## Receipt OCR development update (0.2)

`assets/receipt.js` parses recognized text for DKV/Esso and AS24 (English, Polish and German field labels) into an editable, ephemeral draft. No raw OCR text, image, terminal or card number is persisted. No default date or diesel type is inserted when recognition misses that field. Unknown amount, country and odometer remain blank. Payment-slip corporate address is not used as station address. The parser refuses evident multiple receipts/conflicting fuel types; use one receipt per photo. Price/VAT/net versus gross fields may vary; volume/price/total disagreement is flagged. Near-duplicate same-vehicle/same-fuel/same-volume captures within 15 minutes require confirmation; exact duplicates remain blocked.

The existing dependency-free `build.sh` now supports pasting OCR text manually. Its photo buttons remain hidden. For a photo-capable APK use the optional Gradle project `android-ocr/` (JDK 17, Gradle 8.10.2, Android SDK 35; AGP 8.8.2). It includes the existing Fleet MainActivity and a separate OcrActivity; same application ID, incremented version code. The OCR build uses bundled Latin ML Kit `com.google.mlkit:text-recognition:16.0.1`, not the on-demand Play Services model. Source: https://developers.google.com/ml-kit/vision/text-recognition/v2/android . It accepts a gallery image or takes a full-resolution camera photo into a private temporary cache file, bounds decode size, tries orientation candidates, discards the temporary photo and forwards recognized text only to the local page. No Internet permission is requested in its manifest (transitive Internet/network-state and advertising-ID permissions are explicitly removed; verify merged manifest before real use). No photo, receipt, raw OCR transcript or authentic transaction identifier is checked into this public repo.

Build with a provisioned SDK and Gradle:
```bash
node tests/test_receipt.js
gradle -p android-ocr assembleRelease
# output: android-ocr/build/outputs/apk/release/ (unsigned)
```
Sign locally with the same Fleet signing key when upgrading an installed Fleet APK. Do not mix keys. The legacy build remains available without the OCR dependencies.

Verification completed locally: actual sample photos processed with desktop Tesseract (not the Android OCR engine), handwritten interpretation cross-check, synthetic/redacted receipt-parser unit tests, prior fuel/DDD tests, bundle generation and static UI/key checks. Desktop OCR was imperfect on folded receipts and low-resolution/two-receipt scenes. Android Gradle build, merged manifest, runtime permissions, camera/gallery URI handling and ML Kit recognition have not been verified here (SDK/Gradle unavailable). Device acceptance must include airplane-mode first scan, app restart, two-receipt rejection, ambiguous volume/currency, card-number omission, duplicate warnings, image/cache deletion, very large/corrupted image handling and all three UI languages.


## 0.3 field-test follow-up

- Receipt date only in the form, list and CSV (`receipt_local_date`). Historical datetime rows remain readable and unchanged when edited without changing the date. Same-vehicle, same-type, same-volume fills on the same calendar day require duplicate confirmation. Full-to-full estimates are suppressed across ambiguous same-day sequences with date-only records.
- AS24 quantity recognition accepts labelled unit/decimal across up to three OCR lines. Public verified Meer station alias (AS24, Amsterdamstraat 7, 2321 Meer, Belgium) is resolved offline only when a matching street/house or postal locality corroborates the station header. Other unknown countries stay blank. Odometer digits always require a visual check; missing total/currency remain blank.
- ARM64 only for the photo-enabled APK test; no x86/32-bit payload. CI uses an isolated `org.tacholab.app.fleet.test03` application ID and a visible test label via `-PfleetSideBySide`: the ephemeral signing key cannot update 0.2, so the new test installs separately and does not delete or migrate its data. Normal builds keep the original ID. No CSV import yet.
- Regression fixtures are synthetic and use only public station location information; no card, terminal or raw receipt data.


## 0.4 field-test follow-up

Full-tank status is now a boolean for either diesel or AdBlue; existing diesel-only fuel-consumption estimates continue to ignore AdBlue rows. OCR recognizes more AS24 fuel/pump-code variants, bounded labelled volume layouts and explicit litre units. The Android scanner reconstructs rows from ML Kit line boxes and makes an additional local monochrome/contrast pass. The parser can supplement missing fuel type/volume from matching recognition variants; conflicting values require manual review. Other draft fields still come from the primary OCR result. The collapsed local-only diagnostic pane shows transient recognized text with obvious long identifiers masked; never share a full unreviewed transcript. The isolated CI test package is `org.tacholab.app.fleet.test04`, so prior test data is unaffected. Actual ML Kit accuracy must be checked on a device.


## 0.5 BLE integration

BLE transport and original native paired-device UI imported from main commit `9892269f5ffb8e4e6f41d715c534f4c2a21ec2a9`. Android activities are non-exported. Driver-card download uses the established GATT transport (SE5000 previously field-tested in the original app); BLE probing/connection uses bonded devices, not scanning. The only new permissions are legacy BLUETOOTH (max API 30) and BLUETOOTH_CONNECT; no Internet or Bluetooth scan permission. The native BLE screens remain in Russian. Other tachograph models are experimental, and neither card-data completeness nor signature authenticity is established.

Fleet's DDD screen retains manual import. After a successful download user selects Open in app; the native bridge accepts only the app-private downloads folder, enforces 1 MiB, forwards bounded base64 chunks and checks an explicit successful save/duplicate acknowledgement before clearing the pending record. Native download time is recorded as BLE provenance. Failed import keeps the source and offers retry or SAF export; a new download cannot silently overwrite the pending record. After successful import or separately confirmed SAF export the redundant private source is removed on a best-effort basis. Original raw DDD can also be saved from the download screen before importing. No general JS interface or external navigation.

Transport protocol JVM regression tests from main and a new chunked handoff regression suite run in CI. Actual VU connection/download and Android lifecycle handoff must be field-tested. The isolated test package is `org.tacholab.app.fleet.test05`; 0.4 data remains in its own package and is not automatically migrated.

## 0.6 safety release — audit remediation (test build)

Do not merge this Fleet-specific branch into main. The earlier sections are historical, not current behavior.
- Audit 001/015: complete BLE downloads use a private temporary file, flush and file-descriptor sync before same-directory rename to .ddd. Neither WebView ACK nor SAF export removes the original. The DDD screen exposes a native archive for re-import/export and separately confirmed deletion. Uninstall / clearing Android app data still deletes private files. Directory fsync and independent hash verification of archived bytes are not yet implemented; force-stop recovery must be checked on real Android.
- Audit 002: fail closed on malformed JSON or invalid ledger shape, before migration/import/deletion. The original key remains unchanged. Export the damaged raw text through SAF. No automatic repair; native originals can be exported independently.
- Audit 003/004/007/008/009/019: recognize grouped numbers as a whole; reject evident multiple receipt headers, repeated receipt markers, and conflicting provider/date or ambiguous OCR variants. Conflicting amount/currency, odometer or volume is not filled. Block common personal-data header labels. OCR remains an editable draft, not proof of a correct transaction; unidentified multiple receipts and OCR errors remain possible.
- Audit 014: replacing a non-default draft requires confirmation; cancel preserves it. Existing saved records are not overwritten by OCR.
- New regression tests: tests/test_ddd_store.js, tests/test_receipt.js and tests/DddArchiveTest.java, wired into the test APK CI. Native UI/lifecycle and OCR recognition require device tests. No stable signed migration, native DB, full backup/restore, corporate pilot or production approval yet.
- CI test package org.tacholab.app.fleet.test06 is independent of earlier test versions. It cannot migrate records from them; export prior fuel CSV before removing older APKs. Transport and DDD parser algorithms are unchanged.
