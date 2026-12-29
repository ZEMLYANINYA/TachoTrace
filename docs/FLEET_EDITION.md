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

## Next stage: receipt OCR
Not implemented yet. Collect a few redacted photos from different stations. Add on-device OCR and structured field extraction, preserving manual entry. OCR populates an editable draft with uncertain fields flagged; user verifies and explicitly saves. Do not retain or export card identifiers; do not infer missing data. Compare decimal separators, dates, currency, multiple fuel lines, total vs net, and receipt location vs GPS. No network upload.
