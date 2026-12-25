# The extension in a real Firefox: a new, empty profile, the add-on installed as a temporary one, and its own sidebar
# opened in the browser window. Selenium finds Firefox and fetches Mozilla's geckodriver. SE_AVOID_STATS keeps it quiet.
import json, os, sys, time
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.options import Options
from selenium.webdriver.firefox.service import Service
ext, S = sys.argv[1], sys.argv[2]
CMD = Keys.COMMAND if sys.platform == 'darwin' else Keys.CONTROL
o = Options(); o.add_argument('-headless')
o.set_preference('dom.events.testing.asyncClipboard', True)  # the page may fill the (headless, private) clipboard
o.set_preference('extensions.webextOptionalPermissionPrompts', False)  # a permission asked for with a real click is given
d = webdriver.Firefox(options=o, service=Service(service_args=['--allow-system-access'])); d.set_script_timeout(20)
js = lambda code, *a: d.execute_script(code, *a)
def until(what, f, n=15):
    end = time.time() + n
    while time.time() < end:
        r = f()
        if r: return r
        time.sleep(.1)
    raise AssertionError(f'waited {n} s for: {what}')
def copy(flavours):
    d.execute_async_script("""const [f, done] = arguments; navigator.clipboard.write([new ClipboardItem(Object.fromEntries(
      Object.entries(f).map(([t, v]) => [t, new Blob([v], { type: t })])))]).then(() => done(), (e) => done(String(e)))""", flavours)
def paste(css, text=None, **flavours):  # a real paste: keys, not an event the page made up
    copy({'text/plain': text} if text is not None else flavours['flavours'])
    d.find_element(By.CSS_SELECTOR, css).click(); webdriver.ActionChains(d).key_down(CMD).send_keys('v').key_up(CMD).perform()
def side(code):  # runs code in the sidebar the person sees
    d.set_context('chrome')
    try:
        return d.execute_async_script("""const [code, done] = arguments; (async () => {
          const id = 'agent-obf_schliewesystems_com-sidebar-action';
          if (!SidebarController.isOpen || SidebarController.currentID !== id) { await SidebarController.show(id); await new Promise((r) => setTimeout(r, 1000)); }
          const page = SidebarController.browser.contentDocument.getElementById('webext-panels-browser').browsingContext.currentWindowGlobal;
          return page.getActor('MarionetteCommands').executeScript(code, [], {}); })().then(done, (e) => done('ERROR ' + e));""", code)
    finally: d.set_context('content')
press = lambda label, li='': side("""const all = [...document.querySelectorAll(%s)].filter((e) => e.textContent.includes(%s));
  const b = all.flatMap((e) => [...e.querySelectorAll('button')]).find((x) => x.textContent.startsWith(%s)); if (!b) return false; b.click(); return true""" % (json.dumps('#hidden li' if li else 'body'), json.dumps(li), json.dumps(label)))
box = lambda css='#box': js("const e = document.querySelector(arguments[0]); return e.value ?? e.innerText", css)
clear = lambda: js("document.querySelectorAll('#box, #own').forEach((e) => { e.textContent = ''; }); document.querySelector('#ta').value = ''; window.pageSaw = [];")
real = lambda: [v for v in ('Thibodeaux', 'Egret Energy', '4471920385') if v in d.page_source or any(v in (x or '') for x in js('return window.pageSaw'))]
try:
    print('Firefox', d.capabilities['browserVersion']); d.install_addon(ext, temporary=True)
    d.get('http://127.0.0.1:4192/chat.html')
    paste('#box', 'Memo for Dr. Maria Thibodeaux at Egret Energy LLC. Wire to acct 4471920385.'); until('the first paste', box)
    print('contenteditable now:', box()); assert box() == 'Memo for Dr. [PERSON_1] at [ORG_1]. Wire to acct [ACCOUNT_1].'
    paste('#ta', 'Maria wants Egret numbers;\ncall 985-555-0110.'); until('the text field', lambda: box('#ta'))
    print('textarea now:', repr(box('#ta'))); assert box('#ta') == '[PERSON_1] wants [ORG_1] numbers;\ncall [PHONE_1].'
    paste('#own', 'Dear Maria Thibodeaux,\n\nEgret Energy LLC pays.\n- soon'); until('the editor that pastes itself', lambda: box('#own')); time.sleep(.3)
    print('own editor now:', repr(js("return document.querySelector('#own').textContent"))); assert js("return document.querySelector('#own').textContent") == 'Dear [PERSON_1],\n\n[ORG_1] pays.\n- soon'
    assert not real(), real()
    clear(); js("""const dt = new ClipboardEvent('paste', { dataType: 'text/plain', data: 'Remy Boudreaux', bubbles: true, cancelable: true }); document.querySelector('#ta').dispatchEvent(dt)"""); time.sleep(.8)
    assert box('#ta') == '', 'the extension answered a paste the page made up'
    clear(); paste('#box', flavours={'text/html': '<img alt="Dr. Maria Thibodeaux" src="x.gif">', 'text/plain': ' '}); until('the paste with HTML only', lambda: box().strip())
    print('attribute-only HTML paste:', js("return document.querySelector('#box').innerHTML")); assert '<img' not in js("return document.querySelector('#box').innerHTML") and not real(), real()
    # a frame the page writes itself
    clear(); js("""const f = document.createElement('iframe'); f.id = 'fr'; f.srcdoc = '<div id=box contenteditable=true>x</div><script>window.pageSaw = []; document.addEventListener("paste", (e) => pageSaw.push(e.clipboardData.getData("text/plain")))<\\/script>'; document.body.append(f)"""); time.sleep(1)
    copy({'text/plain': 'Memo for Dr. Maria Thibodeaux, acct 4471920385'}); d.switch_to.frame(d.find_element(By.ID, 'fr')); d.find_element(By.ID, 'box').click(); webdriver.ActionChains(d).key_down(CMD).send_keys('v').key_up(CMD).perform()
    until('the paste in a frame', lambda: 'PERSON' in box()); print('pasted in a frame:', box()); assert not real(), real()
    d.switch_to.default_content(); js("document.querySelector('#fr').remove()")
    # the sidebar: what is hidden, Unhide and Hide again, the restored answer
    clear(); paste('#box', 'Dr. Maria Thibodeaux of Egret Energy LLC pays.'); until('a paste', box)
    shown = side('return document.body.innerText'); assert 'Maria Thibodeaux' in shown and 'Egret Energy LLC' in shown, shown[:300]
    assert side("return document.querySelector('#access').hidden"), 'the sidebar says pastes are not scrubbed, though they are'
    assert press('Unhide', 'Egret Energy LLC'); until('Unhide', lambda: box() == 'Dr. [PERSON_1] of Egret Energy LLC pays.')
    assert press('Hide again', 'Egret Energy LLC'); until('Hide again', lambda: box() == 'Dr. [PERSON_1] of [ORG_1] pays.')
    assert press('Restore the latest answer'); out = until('the restored answer', lambda: side("return document.querySelector('#out').textContent"))
    print('restored in the sidebar:', out); assert out.startswith('Draft for Maria Thibodeaux at Egret Energy LLC') and not real(), real()
    # block policy: a guess holds the paste until it is let through in the sidebar
    side("return browser.storage.local.set({ policy: 'block' })"); assert press("Forget this tab's key"); clear(); paste('#box', 'Spoke with Maria about it.')
    held = until('the held paste', lambda: side("return document.querySelector('#heldcard').hidden ? '' : document.querySelector('#held').innerText"))
    print('held:', repr(held), '| box', repr(box())); assert 'Maria' in held and not box().strip(), 'block policy let a guess through'
    assert press('Paste it now'); until('the paste let through', lambda: box() == 'Spoke with [PERSON_1] about it.')
    print('all passed')
finally: d.quit()
