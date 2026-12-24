# `agent-obf review` in Chromium: the check list, hiding a word, the word list file, the key, the edited Word copy.
import glob, json, os, re, subprocess, sys, tempfile, zipfile
from playwright.sync_api import sync_playwright
root = sys.argv[1]
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]
home = tempfile.mkdtemp()
memo = home + '/reset plan.docx'
paras = ['Dr. Maria Thibodeaux of Egret Energy LLC sent the reset plan.', 'Simple Truth gains two facings; northwynd is late.', 'Confirm the Simple Truth counts with the Fresh Clean team by Friday.', 'Group Seven keeps its shelf.']
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
with zipfile.ZipFile(memo, 'w') as z:
    z.writestr('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/document.xml', f'<?xml version="1.0"?><w:document xmlns:w="{W}"><w:body>' + ''.join(f'<w:p><w:r><w:t>{p}</w:t></w:r></w:p>' for p in paras) + '</w:body></w:document>')
    z.writestr('word/media/image1.png', b'not looked at')
open(home + '/kroger.txt', 'w').write('Teche Consulting = ORG\n')
# the server as the command starts it, with finds a model would be unsure of (no model needed here)
srv = home + '/srv.mjs'
open(srv, 'w').write(f'''
import {{ readFileSync, writeFileSync }} from 'node:fs';
import {{ serveReview, wordSaver }} from {json.dumps('file://' + root + '/src/review-server.js')};
import {{ extract }} from {json.dumps('file://' + root + '/src/docs.js')};
import {{ parseTermList }} from {json.dumps('file://' + root + '/src/terms.js')};
const list = {json.dumps(home + '/kroger.txt')}, bytes = readFileSync({json.dumps(memo)});
const {{ text, notes }} = await extract(bytes, 'reset plan.docx');
const found = ['Simple Truth', 'Fresh Clean', 'northwynd', 'Group Seven'].map((t) => ({{ text: t, type: 'ORG', maybe: true }}));
const s = await serveReview({{ doc: {{ name: 'reset plan.docx', text, notes, found, terms: parseTermList(readFileSync(list, 'utf8')), termsName: 'kroger.txt', categories: {{}}, strict: false, keep: [] }}, bytes,
  saveWords: wordSaver(list), saveKey: (k) => writeFileSync({json.dumps(home + '/key.json')}, JSON.stringify(k)) }});
console.log(s.url);
''')
def start():
    p = subprocess.Popen(['node', srv], stdout=subprocess.PIPE, text=True); return p, p.stdout.readline().strip()
words = lambda: open(home + '/kroger.txt').read()
def until(pg, f, what):
    for _ in range(60):
        if f(): return
        pg.wait_for_timeout(50)
    raise AssertionError(what)
proc, url = start()
try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome)
        ctx = b.new_context(viewport={'width': 1280, 'height': 900}, accept_downloads=True); ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg = ctx.new_page(); errs = []; reqs = []
        pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('request', lambda r: reqs.append(r.url))
        pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
        pg.goto(url); pg.wait_for_selector('#check li')
        items = pg.locator('#check .orig').all_inner_texts()
        assert items[0] == 'Simple Truth' and set(items) == {'Simple Truth', 'Fresh Clean', 'northwynd', 'Group Seven'}, items
        assert pg.locator('#doc .maybe').count() == 5 and pg.locator('#load').is_hidden() and pg.locator('#open').is_hidden()
        print('to check:', items, '| status:', pg.locator('#status').inner_text())
        pg.locator('#policy').select_option('block'); assert pg.locator('#copy').is_disabled() and pg.locator('#download').is_disabled(); pg.locator('#policy').select_option('flag')
        note = pg.locator('#filenote').inner_text(); assert note == 'Checked by the rules only, no model. 1 picture in the file was not read: look for names in it yourself.', note
        # one click hides it everywhere and puts it in the client's list
        pg.locator('#check li').filter(has=pg.locator('.orig', has_text='Simple Truth')).get_by_role('button', name='Hide it').click()
        until(pg, lambda: 'Simple Truth = ORG' in words(), 'the word was not saved')
        assert 'Simple Truth' not in pg.locator('#doc').inner_text() and words() == 'Teche Consulting = ORG\nSimple Truth = ORG\n'
        # from the text itself, and left in
        pg.locator('#doc .maybe', has_text='northwynd').click(); pg.locator('#tip').get_by_role('button', name='Hide it').click()
        until(pg, lambda: 'northwynd = ORG' in words(), 'the second word was not saved')
        pg.locator('#check li').filter(has=pg.locator('.orig', has_text='Group Seven')).get_by_role('button', name='Leave it in').click()
        assert pg.locator('#check .orig').all_inner_texts() == ['Fresh Clean'] and 'Group Seven' in pg.locator('#doc').inner_text()
        until(pg, lambda: words().endswith('Group Seven = KEEP\n'), 'the word left in was not saved')
        # taken back: out of the list again, and up for checking again
        pg.locator('#words li', has_text='northwynd').get_by_role('button', name='Remove').click()
        until(pg, lambda: words() == 'Teche Consulting = ORG\nSimple Truth = ORG\nGroup Seven = KEEP\n', 'the word stayed in the list')
        assert 'northwynd' in pg.locator('#check').inner_text()
        # a value the rules hid: unticked, it is left in and remembered; ticked again, its line goes
        egret = lambda: pg.locator('#hidden li', has_text='Egret Energy').locator('input')
        egret().uncheck(); until(pg, lambda: 'Egret Energy LLC = KEEP' in words(), 'the unhidden value was not saved')
        assert 'Egret Energy LLC' in pg.locator('#doc').inner_text() and 'sent as written' in pg.locator('#hidden').inner_text()
        pg.locator('#doc .kept', has_text='Egret Energy LLC').click(); until(pg, lambda: 'Egret' not in words(), 'the line stayed after hiding again')
        assert 'Egret' not in pg.locator('#doc').inner_text()
        egret().uncheck(); until(pg, lambda: 'Egret Energy LLC = KEEP' in words(), 'not saved the second time')
        print('list file:', words().split('\n')[:-1], '|', pg.locator('#words-note').inner_text()[:80])
        pg.locator('#copy').click(); until(pg, lambda: os.path.exists(home + '/key.json'), 'no key was written')
        sent = pg.evaluate('navigator.clipboard.readText()'); key = json.load(open(home + '/key.json'))
        assert 'Simple Truth' not in sent and 'Thibodeaux' not in sent and 'Simple Truth' in key['map'].values(), (sent, key)
        # an answer written from an earlier copy still gets every value back: no placeholder changed hands on the way
        org = next(k for k, v in key['map'].items() if v == 'Egret Energy LLC')
        pg.locator('#answer').fill(f'[{org}] agreed.'); assert pg.locator('#restored').inner_text() == 'Egret Energy LLC agreed.', (key, pg.locator('#restored').inner_text())
        with pg.expect_download() as d: pg.locator('#download').click()
        out = zipfile.ZipFile(d.value.path()).read('word/document.xml').decode()
        assert 'Simple Truth' not in out and 'Thibodeaux' not in out and '[ORG_' in out, out[:300]
        print('sent:', re.sub(r'\s+', ' ', sent)[:150], '| Word copy clean')
        pg.screenshot(path=(sys.argv[2] if len(sys.argv) > 2 else home) + '/review-local.png', full_page=True)
        origin = url.split('/', 3)[:3]
        assert not errs and not [u for u in reqs if u.split('/', 3)[:3] != origin and not u.startswith('blob:')], (errs, reqs)
        # the next document of this client: the word is hidden from the start
        proc.kill(); proc, url = start(); pg.goto(url); pg.wait_for_selector('#check li')
        assert 'Simple Truth' not in pg.locator('#doc').inner_text() and 'Simple Truth' not in pg.locator('#check').inner_text()
        # and what was left in stays in, in sight, and can be hidden again
        assert 'Egret Energy LLC' in pg.locator('#doc').inner_text() and pg.locator('#check .orig').all_inner_texts() == ['Fresh Clean', 'northwynd'], pg.locator('#check').inner_text()
        note = pg.locator('#words-note').inner_text(); assert 'Left in by kroger.txt: Egret Energy LLC, Group Seven.' in note, note
        pg.locator('#words li', has_text='Group Seven').get_by_role('button', name='Undo').click()
        until(pg, lambda: 'Group Seven' not in words(), 'the line stayed after undo')
        assert 'Group Seven' in pg.locator('#check').inner_text()
        pg.locator('#hidden li', has_text='Egret Energy').locator('input').check()
        until(pg, lambda: words() == 'Teche Consulting = ORG\nSimple Truth = ORG\n', 'the line stayed after hiding again')
        # a word of the list itself: left in here, and the list keeps hiding it
        pg.locator('#hidden li', has_text='Simple Truth').locator('input').uncheck()
        assert 'here only' in pg.locator('#hidden li', has_text='Simple Truth').inner_text(); pg.wait_for_timeout(200)
        assert 'Simple Truth' in pg.locator('#doc').inner_text() and words() == 'Teche Consulting = ORG\nSimple Truth = ORG\n', words()
        print('next document: Simple Truth hidden already, what was left in stays in and can be hidden again')
        pg.set_viewport_size({'width': 400, 'height': 900}); assert not pg.evaluate('document.documentElement.scrollWidth > innerWidth')
        b.close()
finally: proc.kill()
