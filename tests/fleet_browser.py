"""Fleet browser integration tests; python3 -m pip install playwright; chromium required.
Native GPS permission, actual SAF write and APK installation must be verified on a device."""
from pathlib import Path
import os
from playwright.sync_api import sync_playwright

bundle = (Path(__file__).resolve().parent.parent / 'assets' / 'bundle.html').as_uri()
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM', '/usr/bin/chromium'), args=['--no-sandbox'])
    context = browser.new_context(viewport={'width': 390, 'height': 820}, locale='ru-RU')
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(bundle)
    page.wait_for_selector('nav')
    assert page.locator('nav button').count() == 4
    assert page.locator('#ble,#calc,#finance,#journal,#plan').count() == 0
    page.locator('nav [data-go="fuel"]').click()
    assert page.locator('#fuelDate').get_attribute('type') == 'date'
    page.locator('#receiptText').locator('xpath=ancestor::details').locator('summary').click()
    page.fill('#receiptText','AS 24 MEER\nAMSTERDAMSTRAAT 7\n2321 MEER\nParagon\n15.11.2026\n-- Diesel --\n*Ilosc\nL\n501,38*')
    page.locator('#receiptParse').click()
    assert page.input_value('#fuelDate') == '2026-11-15'
    assert page.input_value('#fuelLiters') == '501.38'
    assert page.input_value('#fuelCountry') == 'BE'
    assert page.input_value('#fuelTotal') == ''
    page.fill('#fuelPlate','WX 12345')
    page.fill('#fuelDate','2026-12-29')
    page.fill('#fuelLiters','123,456')
    page.select_option('#fuelProvider','AS24')
    page.fill('#fuelStation','<b>Station</b>')
    page.fill('#fuelAddress','Paris, France')
    page.fill('#fuelOdo','100000')
    page.fill('#fuelCountry','FR')
    page.fill('#fuelTotal','150,70')
    page.fill('#fuelCurrency','EUR')
    page.select_option('#fuelType','adblue')
    assert page.locator('#fuelFull').is_enabled()
    page.check('#fuelFull')
    page.select_option('#fuelType','diesel')
    assert page.locator('#fuelFull').is_checked()
    page.check('#fuelFull')
    page.locator('#fuelGPS').click()
    page.evaluate("FleetFuel.locationResult('gpsSaved',48.1,2.2,12,1767000000000)")
    assert page.input_value('#fuelLat') == '48.100000'
    page.locator('#fuelSave').click()
    assert page.locator('#fuelList .journal-entry').count() == 1
    assert page.locator('#fuelList b').count() == 0
    assert '123,456' in page.locator('#fuelSummary').inner_text()
    assert page.input_value('#fuelPlate') == 'WX 12345'
    page.reload()
    page.wait_for_selector('#fuelList .journal-entry')
    assert 'AS24' in page.locator('#fuelList').inner_text()
    assert '48.100000, 2.200000' in page.locator('#fuelList').inner_text()
    page.locator('#fuelList .filebuttons button').first.click()
    assert page.input_value('#fuelLiters') == '123.456'
    page.fill('#fuelLiters','124,456')
    page.locator('#fuelSave').click()
    assert page.locator('#fuelList .journal-entry').count() == 1
    assert '124,456' in page.locator('#fuelSummary').inner_text()
    page.fill('#fuelFrom','2026-12-30')
    assert page.locator('#fuelList .journal-entry').count() == 0
    assert page.locator('#fuelExport').is_disabled()
    page.fill('#fuelFrom','2026-12-29')
    page.locator('#fuelExport').click()
    csv = page.evaluate('FleetFuel.exportData()')
    assert '124.456' in csv and 'AS24' in csv and '48.100000' in csv
    page.evaluate("FleetFuel.exportResult('exportSaved')")
    assert 'CSV сохранён' in page.locator('#fuelExportStatus').inner_text()
    # Existing DDD engine in Fleet: synthetic driver card TLV, imported through its normal file reader.
    page.evaluate("""async () => {
        const d0 = Date.UTC(2026, 11, 20) / 1000;
        const changes = [[480,3],[900,0]];
        const len = 12 + 2 * changes.length, rec = new Uint8Array(len);
        rec[2]=len>>8; rec[3]=len&255;
        rec[4]=d0>>>24; rec[5]=(d0>>>16)&255; rec[6]=(d0>>>8)&255; rec[7]=d0&255;
        changes.forEach(([m,a],i)=>{const x=(a<<11)|m;rec[12+2*i]=x>>8;rec[13+2*i]=x&255;});
        const data = new Uint8Array(4+len);data.set(rec,4);
        const file = new Uint8Array(5+data.length);file.set([5,4,2,data.length>>8,data.length&255]);file.set(data,5);
        await importBytes(file,'synthetic.ddd');
    }""")
    assert page.locator('#cardview').is_visible()
    page.locator('nav [data-go="files"]').click()
    assert 'synthetic.ddd' in page.locator('#filelist').inner_text()
    page.fill('#dfrom','2026-12-20')
    page.fill('#dto','2026-12-20')
    page.locator('#dcalc').click()
    assert 'synthetic.ddd' in page.locator('#dout').inner_text()
    page.locator('nav [data-go="settings"]').click()
    for lang in ['en','pl','ru']:
        page.locator(f'[data-lang-val="{lang}"]').click()
        page.locator('nav [data-go="fuel"]').click()
        assert '⚠' not in page.locator('#fuel').inner_text()
        assert page.evaluate('I18n.problems.length') == 0
        page.locator('nav [data-go="settings"]').click()
    page.locator('#clearall').click()
    page.locator('.dialog .primary').click()
    page.locator('nav [data-go="files"]').click()
    assert 'synthetic.ddd' not in page.locator('#filelist').inner_text()
    page.locator('nav [data-go="fuel"]').click()
    assert page.locator('#fuelList .journal-entry').count() == 1
    page.locator('#fuelList .filebuttons button').last.click()
    page.locator('.dialog .primary').click()
    assert page.locator('#fuelList .journal-entry').count() == 0
    page.reload()
    assert page.locator('#fuelList .journal-entry').count() == 0
    assert not errors, errors
    browser.close()
    print('Fleet browser integration: passed')
