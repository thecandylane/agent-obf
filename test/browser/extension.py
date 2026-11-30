import os, sys, glob, json, tempfile
from playwright.sync_api import sync_playwright
ext = sys.argv[1]; S = sys.argv[2]
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]  # macOS cache; elsewhere Playwright finds its own
PASTE = """([sel, text]) => { const el = document.querySelector(sel); el.focus(); const dt = new DataTransfer(); dt.setData('text/plain', text);
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }"""
# a real paste (a trusted event): the extension ignores a page's own synthetic paste events
def paste(pg, sel, text):
    pg.evaluate('t => navigator.clipboard.writeText(t)', text); pg.focus(sel); pg.keyboard.press('ControlOrMeta+V')
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=chrome, headless=True,
        args=['--headless=new', f'--disable-extensions-except={ext}', f'--load-extension={ext}'])
    ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    ext_id = sw.url.split('/')[2]
    pg = ctx.new_page(); errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto('http://127.0.0.1:4192/chat.html'); pg.wait_for_timeout(500)
    paste(pg, '#box', 'Memo for Dr. Maria Thibodeaux at Egret Energy LLC. Wire to acct 4471920385.')
    pg.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
    print('contenteditable now:', pg.locator('#box').inner_text())
    # a synthetic paste from the page gets no answer: it could otherwise test a guess against the tab's placeholders
    pg.evaluate("document.querySelector('#ta').value = ''"); pg.evaluate(PASTE, ['#ta', 'Remy Boudreaux']); pg.wait_for_timeout(800)
    assert pg.input_value('#ta') == '', 'the extension answered a synthetic paste'
    print('synthetic paste answered?', pg.input_value('#ta') != '')
    assert pg.locator('#box').inner_text() == 'Memo for Dr. [PERSON_1] at [ORG_1]. Wire to acct [ACCOUNT_1].'
    assert not any('Thibodeaux' in x for x in pg.evaluate('window.pageSaw')), 'the page saw the original paste'
    print('page saw the original paste?', any('Thibodeaux' in x for x in pg.evaluate('window.pageSaw')))
    paste(pg, '#ta', 'Maria wants Egret numbers; call 985-555-0110.')
    pg.wait_for_function("document.querySelector('#ta').value.length > 0", timeout=30000)
    print('textarea now:', pg.locator('#ta').input_value())
    assert pg.locator('#ta').input_value() == '[PERSON_1] wants [ORG_1] numbers; call [PHONE_1].'
    assert not any(v in pg.content() for v in ['Thibodeaux', 'Egret Energy', '4471920385']), 'a real value is in the page'
    print('real values anywhere in the page DOM?', any(v in pg.content() for v in ['Thibodeaux', 'Egret Energy', '4471920385']))
    # r5 #10 (fifth pentest): text dragged in and dropped is scrubbed like a paste; the page never sees the drop
    pg.evaluate("() => { document.querySelector('#box').innerHTML = ''; window.pageSaw = []; }")
    at = pg.evaluate("() => { const b = document.querySelector('#box').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }")
    cdp = ctx.new_cdp_session(pg)
    drag = {'items': [{'mimeType': 'text/plain', 'data': 'Memo for Dr. Maria Thibodeaux, acct 4471920385'}], 'dragOperationsMask': 1}
    for t in ('dragEnter', 'dragOver', 'drop'): cdp.send('Input.dispatchDragEvent', {'type': t, **at, 'data': drag})
    pg.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
    print('dropped text:', pg.locator('#box').inner_text())
    assert pg.locator('#box').inner_text() == 'Memo for Dr. [PERSON_1], acct [ACCOUNT_1]' and not pg.evaluate('window.pageSaw'), pg.evaluate('window.pageSaw')
    # #9 (fourth pentest): HTML whose only value is in an attribute is stopped; its scrubbed text goes in, never the HTML
    pg.evaluate("() => { document.querySelector('#box').innerHTML = ''; window.pageSaw = []; }")
    pg.evaluate("""() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<img alt="Dr. Maria Thibodeaux" src="x.gif">'], { type: 'text/html' }),
      'text/plain': new Blob([' '], { type: 'text/plain' }) })])""")
    pg.focus('#box'); pg.keyboard.press('ControlOrMeta+V')
    pg.wait_for_function("document.querySelector('#box').innerText.trim().length > 0", timeout=30000)
    print('attribute-only HTML paste:', pg.locator('#box').inner_html())
    assert 'Thibodeaux' not in pg.locator('#box').inner_html() and '<img' not in pg.locator('#box').inner_html() and not pg.evaluate('window.pageSaw')
    # r7 #1 (seventh pentest): the guard runs in every frame, the site's own and one the page writes itself (srcdoc)
    for how in ("f.src = 'chat.html'", "f.srcdoc = '<div id=box contenteditable=true></div><script>window.pageSaw = []; document.addEventListener(\\'paste\\', (e) => pageSaw.push(e.clipboardData.getData(\\'text/plain\\')))</script>'"):
        h = pg.evaluate_handle("() => new Promise((ok) => { document.querySelectorAll('iframe').forEach((x) => x.remove()); const f = document.createElement('iframe'); f.onload = () => ok(f); %s; document.body.append(f); })" % how)
        fr = h.as_element().content_frame(); fr.wait_for_timeout(500)
        pg.focus('#ta'); pg.evaluate('t => navigator.clipboard.writeText(t)', 'Memo for Dr. Maria Thibodeaux, acct 4471920385'); fr.focus('#box'); pg.keyboard.press('ControlOrMeta+V')
        fr.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
        print('pasted in a frame (%s):' % how[:12], fr.locator('#box').inner_text())
        assert fr.locator('#box').inner_text() == 'Memo for Dr. [PERSON_1], acct [ACCOUNT_1]' and not fr.evaluate('window.pageSaw'), fr.evaluate('window.pageSaw')
    tab_id = sw.evaluate("async () => +Object.keys(await chrome.storage.session.get(null)).find(k => k.startsWith('tab:')).slice(4)")
    panel = ctx.new_page(); panel.goto(f'chrome-extension://{ext_id}/panel.html')
    res = panel.evaluate("(tabId) => chrome.runtime.sendMessage({ type: 'restore', tabId, text: 'Draft for [PERSON_1] at [ORG_1]: Person 1 should confirm, and [PERSON_9] signs.' })", tab_id)
    print('panel restore:', res)
    assert res['text'].startswith('Draft for Maria Thibodeaux at Egret Energy LLC') and res['invented'] == ['PERSON_9']
    st = panel.evaluate("(tabId) => chrome.runtime.sendMessage({ type: 'status', tabId })", tab_id); print('status:', st)
    # a content script cannot read another tab's key: from the chat page, ask with a forged tabId
    # another tab's content script asks to restore: it gets its own (empty) key, never this tab's
    other = ctx.new_page(); other.goto('http://127.0.0.1:4192/chat.html'); other.wait_for_timeout(1500)
    print('session keys only in background storage:', sw.evaluate("async () => Object.keys(await chrome.storage.session.get(null))"))
    # block policy: a guess holds the paste
    sw.evaluate("() => chrome.storage.local.set({ policy: 'block' })")
    paste(other, '#box', 'Spoke with Maria about it.')
    for _ in range(100):  # held: the box stays empty and a pending entry appears
        if sw.evaluate("async () => Object.keys(await chrome.storage.session.get(null)).some(k => k.startsWith('pending'))"): break
        other.wait_for_timeout(200)
    print('block policy: box', repr(other.locator('#box').inner_text()), '| pending', other.evaluate("() => 0"), sw.evaluate("async () => Object.keys(await chrome.storage.session.get(null)).filter(k => k.startsWith('pending'))"))
    assert other.locator('#box').inner_text() == '', 'block policy let a guess through'
    print('errors:', errs); assert not errs
    ctx.close()
