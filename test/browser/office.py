import os, sys, glob, json, base64, io, zipfile
from playwright.sync_api import sync_playwright
chrome = (glob.glob(os.path.expanduser('~/Library/Caches/ms-playwright/chromium-*/chrome-mac*/*.app/Contents/MacOS/*')) + [None])[0]
dist, stub, docx = sys.argv[1], sys.argv[2], sys.argv[3]
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=chrome); pg = b.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.route('https://appsforoffice.microsoft.com/**', lambda r: r.fulfill(body=open(stub).read(), content_type='text/javascript'))
    firm = {}  # terms.txt as the firm serves it beside the pane; none: 404
    def serve(r):
        name = r.request.url.split('/')[-1]
        if name == 'terms.txt': return r.fulfill(body=firm['terms'], content_type='text/plain') if 'terms' in firm else r.fulfill(status=404)
        r.fulfill(path=os.path.join(dist, name))
    pg.route('https://addin.test/**', serve)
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
    # an answer written from a copy made before Maria was left in still gets her name back, and no number moved
    pg.locator('#answer').fill('[PERSON_1] and [ACCOUNT_1].'); assert pg.locator('#restored').inner_text() == 'Maria Thibodeaux and 4471920385.', pg.locator('#restored').inner_text()
    # the same document checked again keeps the choice; Strict changed since the check: nothing is copied from the old list
    pg.locator('#check').click(); pg.wait_for_timeout(300)
    assert not pg.locator('#list li input').first.is_checked(), 'the choice was lost though the document is the same'
    pg.locator('#strict').check(); pg.locator('#copytext').click(); pg.wait_for_timeout(300)
    assert 'nothing was copied' in pg.locator('#status').inner_text(), pg.locator('#status').inner_text()
    pg.locator('#strict').uncheck(); pg.evaluate('window.__doc.created = null'); pg.locator('#copydoc').click(); pg.wait_for_timeout(300)
    assert pg.evaluate('window.__doc.created') is None and 'no copy was made' in pg.locator('#status').inner_text(), pg.locator('#status').inner_text()
    # #10 (fourth pentest): a value kept in one document is not kept in the next, and a document that changed since its
    # check gets no copy from the old review
    assert not pg.locator('#list li input').first.is_checked()
    other, src = io.BytesIO(), zipfile.ZipFile(docx)
    with zipfile.ZipFile(other, 'w') as z:
        for n in src.namelist(): z.writestr(n, src.read(n).replace(b'Lafourche impact memo', b'Memo for Remy Boudreaux') if n == 'word/document.xml' else src.read(n))
    pg.evaluate('(b) => { window.__docx = Uint8Array.from(atob(b), c => c.charCodeAt(0)); window.__doc.created = null; }', base64.b64encode(other.getvalue()).decode())
    pg.locator('#copydoc').click(); pg.wait_for_timeout(500)
    print('after the document changed:', pg.locator('#status').inner_text())
    assert pg.evaluate('window.__doc.created') is None and 'changed' in pg.locator('#status').inner_text()
    assert pg.locator('#list li input').first.is_checked(), 'the kept value outlived the document it was kept in'
    # r5 #28 (fifth pentest): the firm's words. With none set the pane says so; a word typed into the field is found,
    # kept for the next time the pane opens, and gone from the copy; a terms.txt served beside the pane counts too
    pg.evaluate('(b) => { window.__docx = Uint8Array.from(atob(b), c => c.charCodeAt(0)); window.__doc.created = null; }', base64.b64encode(open(docx, 'rb').read()).decode())
    pg.locator('#check').click(); pg.wait_for_timeout(300)
    assert 'No word list is set' in pg.locator('#status').inner_text(), pg.locator('#status').inner_text()
    pg.locator('summary').click(); pg.locator('#terms').fill('Lafourche = ORG')
    pg.locator('#copydoc').click(); pg.wait_for_timeout(500)
    assert pg.evaluate('window.__doc.created') is None and 'no copy was made' in pg.locator('#status').inner_text(), 'a copy was made from a check without the new word list'
    assert 'Lafourche' in pg.locator('#list').inner_text() and 'No word list' not in pg.locator('#status').inner_text()
    pg.locator('#copydoc').click()
    for _ in range(50):
        if pg.evaluate('() => !!window.__doc.created'): break
        pg.wait_for_timeout(100)
    parts = zipfile.ZipFile(io.BytesIO(base64.b64decode(pg.evaluate('window.__doc.created'))))
    assert not any(b'Lafourche' in parts.read(n) for n in parts.namelist()), 'a word on the list reached the copy'
    pg.locator('#fbmsg').fill('It missed Lafourche.'); pg.locator('#fbpreview').click(); pg.wait_for_timeout(200)
    assert 'Lafourche' not in pg.locator('#fbout').inner_text(), pg.locator('#fbout').inner_text()
    pg.reload(); pg.locator('summary').click()
    assert pg.locator('#terms').input_value() == 'Lafourche = ORG', 'the word list was not kept'
    pg.evaluate('localStorage.clear()'); firm['terms'] = 'Lafourche = ORG\n'; pg.reload()
    pg.evaluate('(b) => { window.__docx = Uint8Array.from(atob(b), c => c.charCodeAt(0)); }', base64.b64encode(open(docx, 'rb').read()).decode())
    pg.locator('#check').click(); pg.wait_for_selector('#list li')
    assert 'Lafourche' in pg.locator('#list').inner_text(), 'the firm\'s terms.txt was not used'
    print('firm words:', pg.locator('#status').inner_text())
    assert not errs, errs; b.close()
