# The extension's optional model in Chromium: download (from a local copy), SHA-256 check, then a paste the rules
# alone miss (lowercase names) is caught by the model running in the offscreen page.
import os, sys, glob, tempfile, time
from playwright.sync_api import sync_playwright
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]
ext = sys.argv[1]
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
    errs = []
    chat = ctx.new_page(); chat.on('pageerror', lambda e: errs.append(str(e)))
    chat.goto('http://127.0.0.1:4192/chat.html'); chat.wait_for_timeout(300)
    paste(chat, '#box', 'greg at heartland said remy would call')
    chat.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=30000)
    print('rules only:', chat.locator('#box').inner_text())
    panel = ctx.new_page(); panel.on('pageerror', lambda e: errs.append(str(e)))
    panel.goto(f'chrome-extension://{ext_id}/panel.html')
    t0 = time.time(); panel.click('#mget')
    panel.locator('#muse:checked').wait_for(timeout=180000)
    print(f'downloaded and checked in {time.time() - t0:.1f}s:', panel.locator('#mstate').inner_text())
    chat.bring_to_front(); chat.evaluate("document.querySelector('#box').innerText = ''")
    t0 = time.time(); paste(chat, '#box', 'greg at heartland said remy would call')
    chat.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=120000)
    got = chat.locator('#box').inner_text()
    print(f'with the model ({time.time() - t0:.1f}s, first call loads it):', got)
    assert 'remy' not in got and 'greg' not in got, got
    t0 = time.time(); chat.evaluate("document.querySelector('#box').innerText = ''"); paste(chat, '#box', 'ask jules about the boudreaux file')
    chat.wait_for_function("document.querySelector('#box').innerText.length > 0", timeout=60000)
    print(f'second paste ({time.time() - t0:.1f}s):', chat.locator('#box').inner_text())
    assert not errs, errs
    ctx.close()
