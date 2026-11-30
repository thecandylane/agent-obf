import os, sys, glob, json, base64, io, zipfile
from playwright.sync_api import sync_playwright
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]
dist, stub, docx = sys.argv[1], sys.argv[2], sys.argv[3]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=chrome); pg = b.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('https://appsforoffice.microsoft.com/**', lambda r: r.fulfill(body=open(stub).read(), content_type='text/javascript'))
    pg.route('https://addin.test/**', lambda r: r.fulfill(path=os.path.join(dist, r.request.url.split('/')[-1])))
    pg.goto('https://addin.test/taskpane.html')
    pg.evaluate('(b) => { window.__docx = Uint8Array.from(atob(b), c => c.charCodeAt(0)); }', base64.b64encode(open(docx, 'rb').read()).decode())
    pg.locator('#check').click(); pg.wait_for_selector('#list li')
    marks = pg.evaluate('window.__doc.annotations.filter(a => !a.deleted).map(a => [a.text.slice(a.start, a.start + a.length), a.colorScheme])')
    print('status:', pg.locator('#status').inner_text()); print('marks:', marks)
    # the whole .docx is read, not body.text: the header's phone and the file's author are listed too
    assert pg.locator('#status').inner_text().startswith('8 value(s) to hide.'), 'Maria is backed by her full name, so nothing is on thin evidence'
    listed = pg.locator('#list').inner_text()
    assert '504-555-0199' in listed and 'Remy Guidry' in listed, listed
    assert ['Maria Thibodeaux', 'Green'] in marks and ['4471920385', 'Green'] in marks, marks
    pg.locator('#list li input').first.uncheck(); pg.wait_for_timeout(200)
    left = pg.evaluate('window.__doc.annotations.filter(a => !a.deleted).map(a => a.text.slice(a.start, a.start + a.length))')
    print('after keeping the first value:', left)
    assert 'Maria Thibodeaux' not in left and '4471920385' in left
    pg.locator('#copydoc').click()
    for _ in range(50):
        if pg.evaluate('() => !!window.__doc.created'): break
        pg.wait_for_timeout(100)
    print('status:', pg.locator('#status').inner_text())
    created = base64.b64decode(pg.evaluate('window.__doc.created'))
    assert created[:2] == b'PK'
    parts = zipfile.ZipFile(io.BytesIO(created))
    text = ''.join(parts.read(n).decode('utf-8', 'replace') for n in parts.namelist() if n.endswith('.xml'))
    assert '504-555-0199' not in text and 'Guidry' not in text and '4471920385' not in text, 'a value only in the header or properties reached the copy'
    pg.locator('#answer').fill('Reply to Maria about [ACCOUNT_1].'); print('restored:', pg.locator('#restored').inner_text())
    assert pg.locator('#restored').inner_text() == 'Reply to Maria about 4471920385.'  # Maria was kept, so she has no placeholder
    # #10 (fourth pentest): a value kept in one document is not kept in the next; a new check starts with all ticked
    pg.locator('#check').click(); pg.wait_for_timeout(300)
    assert pg.locator('#list li input').first.is_checked(), 'a kept value carried over to the next check'
    # a document that changed since its check gets no copy from the old review
    pg.locator('#list li input').first.uncheck(); pg.wait_for_timeout(200)
    other, src = io.BytesIO(), zipfile.ZipFile(docx)
    with zipfile.ZipFile(other, 'w') as z:
        for n in src.namelist(): z.writestr(n, src.read(n).replace(b'Lafourche impact memo', b'Memo for Remy Boudreaux') if n == 'word/document.xml' else src.read(n))
    pg.evaluate('(b) => { window.__docx = Uint8Array.from(atob(b), c => c.charCodeAt(0)); window.__doc.created = null; }', base64.b64encode(other.getvalue()).decode())
    pg.locator('#copydoc').click(); pg.wait_for_timeout(500)
    print('after the document changed:', pg.locator('#status').inner_text())
    assert pg.evaluate('window.__doc.created') is None and 'changed' in pg.locator('#status').inner_text()
    assert pg.locator('#list li input').first.is_checked(), 'the kept value outlived the document it was kept in'
    assert not errs, errs; b.close()
