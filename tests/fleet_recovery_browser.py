"""Browser integration for 034/006. Native SAF acknowledgements are simulated."""
from pathlib import Path
import json
import os
from playwright.sync_api import sync_playwright, expect

bundle = (Path(__file__).resolve().parent.parent / 'assets' / 'bundle.html').as_uri()
DDD = 'tachotrace-fleet-ddd-v1'
FUEL = 'tachotrace-fleet-fuel-v1'
with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.environ.get('CHROMIUM'), args=['--no-sandbox'])
    context = browser.new_context(viewport={'width': 390, 'height': 820}, locale='ru-RU')
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(bundle)
    page.wait_for_selector('nav')
    page.evaluate("""() => {
        const d={files:[{hash:'good',name:'good.ddd',raw:'AQID'},{hash:'bad',name:'bad.ddd',raw:'!'}]};
        localStorage.setItem('tachotrace-fleet-ddd-v1',JSON.stringify(d));
        const x={plate:'TEST123',localDate:'2026-12-29',type:'diesel',liters:'100',provider:'AS24',station:'TEST'};
        const f={version:1,rows:[Fuel.normalize(x,'good'),{...Fuel.normalize(x,'bad'),type:'hvo'}]};
        localStorage.setItem(Fuel.KEY,JSON.stringify(f));
    }""")
    raw_d=page.evaluate('(key)=>localStorage.getItem(key)',DDD)
    raw_f=page.evaluate('(key)=>localStorage.getItem(key)',FUEL)
    page.reload()
    # Desktop Chrome otherwise shows an external-protocol modal. Substitute
    # only navigation, not the export state, snapshot or restoration logic.
    page.evaluate("() => { window.mockNativeRequests=0; LedgerRecovery.requestNativeExport=()=>{window.mockNativeRequests++}; }")
    assert page.evaluate("window.mockNativeRequests")==0
    def controls(tab, container):
        page.locator(f'nav [data-go="{tab}"]').click()
        return (page.locator(container+' [data-recovery-action="export"]'),
                page.locator(container+' [data-recovery-action="restore"]'))
    def check_export(key, raw):
        page.wait_for_function('FleetRecovery.exportLength()>0')
        text = page.evaluate('FleetRecovery.exportChunk(0,FleetRecovery.exportLength())')
        assert json.loads(text)=={'format':'tachotrace-ledger-recovery-v1','key':key,'raw':raw}
    out, restore = controls('files','#filelist')
    expect(page.locator('#filelist')).to_contain_text('good.ddd')
    expect(page.locator('#filelist')).not_to_contain_text('bad.ddd')
    expect(page.locator('#picker')).to_be_disabled()
    expect(restore).to_be_disabled()
    out.click(); check_export(DDD,raw_d)
    assert page.evaluate('window.mockNativeRequests')==1
    page.evaluate("FleetRecovery.exportResult('exportCancelled')")
    expect(restore).to_be_disabled()
    assert page.evaluate('(k)=>localStorage.getItem(k)', DDD)==raw_d
    out.click(); check_export(DDD,raw_d)
    assert page.evaluate('window.mockNativeRequests')==2
    page.evaluate("FleetRecovery.exportResult('exportSaved')")
    expect(restore).to_be_enabled()
    restore.click()
    page.locator('.dialog .secondary').click()
    expect(restore).to_be_enabled()
    assert page.evaluate('(k)=>localStorage.getItem(k)',DDD)==raw_d
    restore.click();page.locator('.dialog .primary').click()
    expect(page.locator('#picker')).to_be_enabled()
    assert page.evaluate('(k)=>localStorage.getItem(k+".recovery.1")',DDD)==raw_d
    assert len(json.loads(page.evaluate('(k)=>localStorage.getItem(k)',DDD))['files'])==1
    assert page.evaluate('(k)=>localStorage.getItem(k)',FUEL)==raw_f
    out, restore=controls('fuel','#fuelSummary')
    expect(page.locator('#fuelList .journal-entry')).to_have_count(1)
    expect(page.locator('#fuelSave')).to_be_disabled()
    expect(page.locator('#fuelExport')).to_be_enabled()
    out.click();check_export(FUEL,raw_f)
    assert page.evaluate('window.mockNativeRequests')==3
    page.evaluate("FleetRecovery.exportResult('exportSaved')")
    restore.click();page.locator('.dialog .primary').click()
    expect(page.locator('#fuelSave')).to_be_enabled()
    assert page.evaluate('(k)=>localStorage.getItem(k+".recovery.1")',FUEL)==raw_f
    page.reload();controls('fuel','#fuelSummary')
    expect(page.locator('#fuelList .journal-entry')).to_have_count(1)
    expect(page.locator('#fuelSave')).to_be_enabled()
    assert not errors,errors
    browser.close()
    print('Browser ledger recovery integration: passed (mock SAF)')
