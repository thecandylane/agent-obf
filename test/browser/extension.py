import os, sys, glob, json, tempfile
from playwright.sync_api import sync_playwright
ext = sys.argv[1]; S = sys.argv[2]
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]  # macOS cache; elsewhere Playwright finds its own
PASTE = """([sel, text]) => { const el = document.querySelector(sel); el.focus(); const dt = new DataTransfer(); dt.setData('text/plain', text);
  el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }"""
# a real paste (a trusted event): the extension ignores a page's own synthetic paste events
def paste(pg, sel, text):
    pg.bring_to_front(); pg.click(sel)  # a click, not focus(): the focus may have been in a frame that is gone
    pg.evaluate('t => navigator.clipboard.writeText(t)', text); pg.focus(sel); pg.keyboard.press('ControlOrMeta+V')
# what the page's own scripts saw of the original; the scrubbed text may reach them, as a paste
real = lambda f: [x for x in f.evaluate('window.pageSaw') if 'Thibodeaux' in x or '4471920385' in x]
with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(tempfile.mkdtemp(), executable_path=chrome, headless=True,
        args=['--headless=new', f'--disable-extensions-except={ext}', f'--load-extension={ext}'])
    ctx.set_default_timeout(10000)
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
    # an editor that takes a paste itself: the scrubbed text goes in once, with its lines
    paste(pg, '#own', 'Dear Maria Thibodeaux,\n\nEgret Energy LLC pays.\n- soon')
    pg.wait_for_function("document.querySelector('#own').textContent.length > 0", timeout=30000); pg.wait_for_timeout(200)
    print('own editor now:', repr(pg.evaluate("document.querySelector('#own').textContent")))
    assert pg.evaluate("document.querySelector('#own').textContent") == 'Dear [PERSON_1],\n\n[ORG_1] pays.\n- soon'
    # r5 #10 (fifth pentest): text dragged in and dropped is scrubbed like a paste; the page never sees the drop
    pg.evaluate("() => { document.querySelector('#box').innerHTML = ''; window.pageSaw = []; }")
    at = pg.evaluate("() => { const b = document.querySelector('#box').getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }")
    cdp = ctx.new_cdp_session(pg)
    drag = {'items': [{'mimeType': 'text/plain', 'data': 'Memo for Dr. Maria Thibodeaux, acct 4471920385'}], 'dragOperationsMask': 1}
    for t in ('dragEnter', 'dragOver', 'drop'): cdp.send('Input.dispatchDragEvent', {'type': t, **at, 'data': drag})
    pg.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
    print('dropped text:', pg.locator('#box').inner_text())
    assert pg.locator('#box').inner_text() == 'Memo for Dr. [PERSON_1], acct [ACCOUNT_1]' and not real(pg), real(pg)
    # #9 (fourth pentest): HTML whose only value is in an attribute is stopped; its scrubbed text goes in, never the HTML
    pg.evaluate("() => { document.querySelector('#box').innerHTML = ''; window.pageSaw = []; }")
    pg.evaluate("""() => navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob(['<img alt="Dr. Maria Thibodeaux" src="x.gif">'], { type: 'text/html' }),
      'text/plain': new Blob([' '], { type: 'text/plain' }) })])""")
    pg.focus('#box'); pg.keyboard.press('ControlOrMeta+V')
    pg.wait_for_function("document.querySelector('#box').innerText.trim().length > 0", timeout=30000)
    print('attribute-only HTML paste:', pg.locator('#box').inner_html())
    assert 'Thibodeaux' not in pg.locator('#box').inner_html() and '<img' not in pg.locator('#box').inner_html() and not real(pg)
    # r7 #1 (seventh pentest): the guard runs in every frame, the site's own and one the page writes itself (srcdoc)
    for how in ("f.src = 'chat.html'", "f.srcdoc = '<div id=box contenteditable=true></div><script>window.pageSaw = []; document.addEventListener(\\'paste\\', (e) => pageSaw.push(e.clipboardData.getData(\\'text/plain\\')))</script>'"):
        h = pg.evaluate_handle("() => new Promise((ok) => { document.querySelectorAll('iframe').forEach((x) => x.remove()); const f = document.createElement('iframe'); f.onload = () => ok(f); %s; document.body.append(f); })" % how)
        fr = h.as_element().content_frame(); fr.wait_for_timeout(500)
        pg.focus('#ta'); pg.evaluate('t => navigator.clipboard.writeText(t)', 'Memo for Dr. Maria Thibodeaux, acct 4471920385'); fr.focus('#box'); pg.keyboard.press('ControlOrMeta+V')
        fr.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
        print('pasted in a frame (%s):' % how[:12], fr.locator('#box').inner_text())
        assert fr.locator('#box').inner_text() == 'Memo for Dr. [PERSON_1], acct [ACCOUNT_1]' and not real(fr), real(fr)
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
    # --- the panel itself: it asks which tab is active, so it is told the chat tab ---
    panel.close(); panel = ctx.new_page(); panel.on('pageerror', lambda e: errs.append(str(e)))
    panel.add_init_script("(() => { const q = chrome.tabs.query.bind(chrome.tabs); chrome.tabs.query = async (o) => (o.active ? [await chrome.tabs.get(%d)] : q(o)); })()" % tab_id)
    pg.evaluate("() => { document.querySelectorAll('iframe').forEach((x) => x.remove()); document.querySelector('#ta').value = ''; document.querySelector('#box').innerHTML = ''; }")
    panel.goto(f'chrome-extension://{ext_id}/panel.html'); pg.bring_to_front()
    paste(pg, '#box', 'Dr. Maria Thibodeaux of Egret Energy LLC pays.'); pg.wait_for_function("document.querySelector('#box').innerText.length > 0")
    assert not panel.locator('#access').is_visible(), 'the panel says pastes are not scrubbed, though they are'
    row = lambda v: panel.locator('#hidden li', has_text=v)
    row('Egret Energy LLC').get_by_role('button').click()
    pg.wait_for_function("document.querySelector('#box').innerText.includes('Egret Energy LLC')")
    row('Egret Energy LLC').filter(has_text='sent as written').wait_for()
    print('after Unhide:', pg.locator('#box').inner_text(), '|', panel.locator('#did').inner_text())
    assert pg.locator('#box').inner_text() == 'Dr. [PERSON_1] of Egret Energy LLC pays.'
    row('Egret Energy LLC').get_by_role('button').click()
    pg.wait_for_function("!document.querySelector('#box').innerText.includes('Egret')")
    assert pg.locator('#box').inner_text() == 'Dr. [PERSON_1] of [ORG_1] pays.'
    # typed by hand, over two paragraphs and a bold word: only the values change
    pg.evaluate("() => { document.querySelector('#box').innerHTML = '<p>Ask Remy <b>Guidry</b> about bluebird.</p><p>Call 985-555-0123, or Remy Guidry.</p>'; }")
    # the panel still says "Changed" from the click before, so wait for the box itself
    panel.click('#box'); pg.wait_for_function("!document.querySelector('#box').innerText.includes('Remy')")
    print('checked by hand:', repr(pg.locator('#box').inner_text()))
    t = pg.locator('#box').inner_text(); assert 'Remy' not in t and 'Guidry' not in t and '555' not in t and 'bluebird' in t and t.count('[PERSON_') == 2, t
    panel.fill('#word', 'Bluebird'); panel.click('#hideform button'); pg.wait_for_function("document.querySelector('#box').innerText.includes('[PRIVATE_') || document.querySelector('#box').innerText.includes('[ORG_')")
    assert 'bluebird' not in pg.locator('#box').inner_text()
    # the word list is the person's to edit
    panel.fill('#own', 'Pelican = ORG'); panel.click('#ownsave'); panel.locator('#ownstate', has_text='Saved').wait_for()
    pg.fill('#ta', ''); paste(pg, '#ta', 'pelican slips'); pg.wait_for_function("document.querySelector('#ta').value.length > 0")
    assert pg.input_value('#ta').startswith('[ORG_'), pg.input_value('#ta')
    panel.screenshot(path=os.path.join(S, 'panel.png'), full_page=True)
    # a file goes to the site as it is: the person is told
    pg.evaluate("() => { const o = Element.prototype.attachShadow; window.__n = document.documentElement.children.length; const i = document.createElement('input'); i.type = 'file'; i.id = 'f'; document.body.append(i); }")
    # --- terms and privacy policies: off until turned on, then read, flagged, counted ---
    long = 'You agree to these terms. We handle personal information with consent, and third-party services may apply. ' * 20
    write = lambda name, body: open(os.path.join(S, name), 'w').write(f'<!doctype html><title>{name}</title><main>{body}</main><script>fetch("x.gif")</script>')
    write('terms-of-service.html', f'<p>{long}</p><p>All fees are non-refundable.</p>'); write('privacy.html', '<p>Please turn on JavaScript.</p>')
    # a site that lets no string become HTML (Trusted Types), as Gemini does
    open(os.path.join(S, 'shop.html'), 'w').write('<!doctype html><meta http-equiv="Content-Security-Policy" content="require-trusted-types-for \'script\'; trusted-types \'none\'"><title>shop</title><footer><a href="terms-of-service.html">Terms</a> <a href="privacy.html">Privacy</a> <a href="https://parent.example/legal">Legal</a></footer>')
    shop = ctx.new_page(); shop.goto('http://127.0.0.1:4192/shop.html'); shop.wait_for_timeout(2500)
    listed = lambda: sw.evaluate("async () => Object.values((await chrome.storage.local.get('policies')).policies ?? {}).map((e) => [e.url.split('/').pop(), !!e.hash, e.flags.map((f) => f.id), e.unseen])")
    assert listed() == [], 'policies read before it was turned on'
    panel.check('#agree'); panel.locator('#pstate', has_text='Nothing yet').wait_for()
    shop.reload()
    for _ in range(40):
        if len(listed()) == 3: break
        shop.wait_for_timeout(200)
    shop.wait_for_timeout(500)
    print('policies:', listed(), '| badge', sw.evaluate("() => chrome.action.getBadgeText({})"))
    assert sorted(listed()) == [['legal', False, [], False], ['privacy.html', False, [], False], ['terms-of-service.html', True, ['no-refunds'], True]], listed()
    assert sw.evaluate("() => chrome.action.getBadgeText({})") == '1'
    # a page that needs JavaScript is read when it is opened; a changed one is told
    write('privacy.html', f'<p>{long}</p><p>We may sell your personal information.</p>'); pp = ctx.new_page(); pp.goto('http://127.0.0.1:4192/privacy.html'); pp.wait_for_timeout(2500)
    assert ['privacy.html', True, ['sells-data'], True] in listed(), listed()
    panel.click('#pseen'); panel.wait_for_timeout(300); assert sw.evaluate("() => chrome.action.getBadgeText({})") == ''
    write('terms-of-service.html', f'<p>{long}</p><p>All fees are non-refundable. Your plan will automatically renew.</p>')
    sw.evaluate("async () => { const { policies } = await chrome.storage.local.get('policies'); for (const e of Object.values(policies)) e.checkedAt -= 864e5; await chrome.storage.local.set({ policies }); }")
    shop.reload(); shop.wait_for_timeout(2500)
    item = panel.locator('#policies li', has_text='changed'); print('panel says:', item.inner_text().replace('\n', ' / '))
    item.locator('summary').click(); assert 'Renews on its own (new)' in item.inner_text(), item.inner_text()
    panel.screenshot(path=os.path.join(S, 'panel-policies.png'), full_page=True)
    panel.uncheck('#agree'); panel.wait_for_timeout(300)
    assert sw.evaluate("() => chrome.scripting.getRegisteredContentScripts()") == []
    sw.evaluate("() => chrome.storage.local.remove('terms')")
    # block policy: a guess holds the paste
    sw.evaluate("() => chrome.storage.local.set({ policy: 'block' })")
    paste(other, '#box', 'Spoke with Maria about it.')
    for _ in range(100):  # held: the box stays empty and a pending entry appears
        if sw.evaluate("async () => Object.keys(await chrome.storage.session.get(null)).some(k => k.startsWith('pending'))"): break
        other.wait_for_timeout(200)
    print('block policy: box', repr(other.locator('#box').inner_text()), '| pending', other.evaluate("() => 0"), sw.evaluate("async () => Object.keys(await chrome.storage.session.get(null)).filter(k => k.startsWith('pending'))"))
    assert other.locator('#box').inner_text() == '', 'block policy let a guess through'
    other_id = sw.evaluate("async () => +Object.keys(await chrome.storage.session.get(null)).find(k => k.startsWith('pending:')).slice(8)")
    held = ctx.new_page(); held.add_init_script("chrome.tabs.query = async () => [await chrome.tabs.get(%d)]" % other_id)
    held.goto(f'chrome-extension://{ext_id}/panel.html'); held.wait_for_selector('#held li')
    print('held:', held.locator('#held').inner_text()); held.screenshot(path=os.path.join(S, 'panel-held.png'), full_page=True)
    held.click('#release'); other.wait_for_function("document.querySelector('#box').innerText.length > 0")
    assert other.locator('#box').inner_text() == 'Spoke with [PERSON_1] about it.', other.locator('#box').inner_text()
    print('errors:', errs); assert not errs
    ctx.close()
