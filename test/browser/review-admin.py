# The gateway's review page in a real browser: token, a held value shown as text, a decision, then nothing held.
import os, sys, glob, json, subprocess, time, urllib.request
from playwright.sync_api import sync_playwright
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]
root = sys.argv[1]
srv = subprocess.Popen(['node', '--input-type=module', '-e', '''
import { createGateway } from './src/gateway.js'; import { createAdmin } from './src/gateway-admin.js';
const g = createGateway({ policy: 'review', audit: null, upstreams: { openai: 'http://127.0.0.1:9' } });
g.listen(4291, '127.0.0.1'); createAdmin(g, { adminToken: 'tok-123' }).listen(4292, '127.0.0.1', () => console.log('up'));
'''], cwd=root, stdout=subprocess.PIPE, text=True)
srv.stdout.readline()
try:
    req = urllib.request.Request('http://127.0.0.1:4291/v1/chat/completions', data=json.dumps({'model': 'x', 'messages': [{'role': 'user', 'content': 'See [PERSON_1] first. Ask Maria <img src=x onerror=alert(1)> about it.'}]}).encode(), method='POST')
    try: urllib.request.urlopen(req)
    except urllib.error.HTTPError as e: print('gateway said', e.code, json.loads(e.read())['error']['type'])
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome); pg = b.new_page(); errs = []; dialogs = []
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: (dialogs.append(d.message), d.dismiss()))
        pg.goto('http://127.0.0.1:4292/'); pg.wait_for_selector('#auth:not([hidden])')
        pg.fill('#token', 'tok-123'); pg.click('#go'); pg.wait_for_selector('.card')
        print('card:', pg.locator('.card').inner_text().replace('\n', ' | ')[:200])
        assert pg.locator('.card img').count() == 0, 'a value was rendered as HTML'
        # the mark is on the gateway's placeholder, not the one the client wrote first
        assert pg.evaluate("document.querySelector('.ctx mark').previousSibling.textContent.endsWith('Ask ')"), 'the client chose the mark'
        pg.locator('input[value=hide]').first.check(); pg.click('text=Decide')
        pg.locator('#status', has_text='Nothing is held.').wait_for()
        print('status:', pg.locator('#status').inner_text())
        # the choice is listed, and can be taken back
        pg.locator('#pastn', has_text='Past choices (1), forgotten when the gateway stops').click()
        assert 'hidden' in pg.locator('#decided .row').inner_text(), pg.locator('#decided').inner_text()
        pg.click('text=Take back'); pg.locator('#status', has_text='Taken back.').wait_for()
        assert pg.locator('#past').is_hidden()
        try: urllib.request.urlopen(req); raise SystemExit('the value was not held again')
        except urllib.error.HTTPError as e: assert e.code == 422, e.code
        print('taken back: held again')
        assert not errs and not dialogs, (errs, dialogs); b.close()
finally:
    srv.terminate()
