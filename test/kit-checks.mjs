// The house kit's own checks, run by test/e2e.mjs in every tag app (copied from the build folder's common/kit by
// scaffold.py): the keyboard focus ring, the red toast, the app's button and the ok chip can be seen, light and dark, a toast is announced and stays
// long enough to read, the sample's Leave the sample is a target a thumb can't miss, and the page shrinks above the
// on-screen keyboard. fieldsUnderBar, backKeepsPlace and targetsAudit are for the apps' own checks.
// WCAG relative luminance and contrast ratio of two computed colours ('rgb(…)' or 'rgba(…)').
const lum = c => {
  const [r, g, b] = c.match(/[\d.]+/g).slice(0, 3).map(Number).map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// A sheet open on a short screen (the page resized above the on-screen keyboard): each field, focused in turn, sits
// above the sticky Save bar and inside the sheet. Returns the fields that don't.
export async function fieldsUnderBar(page) {
  return page.evaluate(async () => {
    const d = [...document.querySelectorAll('dialog[open]')].at(-1), bad = [];
    for (const f of d.querySelectorAll('input, select, textarea')) {
      if (f.getBoundingClientRect().width < 3 || f.closest('[aria-hidden="true"]')) continue;
      f.focus();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const a = f.getBoundingClientRect(), bar = d.querySelector('.sheet-bar').getBoundingClientRect(), top = Math.max(0, d.getBoundingClientRect().top);
      if (a.bottom > bar.top + 1 || a.top < top - 1) bad.push(`#${f.id} at ${Math.round(a.top)}-${Math.round(a.bottom)}, the bar at ${Math.round(bar.top)}`);
    }
    return bad;
  });
}

// Back from an item to a long list lands where the list was: on a phone connected to a pretend ledger (lists answer
// nothing new) with the app's records in its copy, open the row n down, press Back, and the page is where it was,
// five times in a row. colls: { collection: [records] }, as the copy keeps them.
export async function backKeepsPlace({ browser, base, assert, app, colls, row = '.list a.row', n = 40, path = '' }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    await ctx.route('https://script.google.com/**', r => {
      let b = {}; try { b = JSON.parse(r.request().postData() || '{}'); } catch {}
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify(b.op === 'list' ? { ok: true, time: Date.now(), docs: [] } : { ok: true, version: '1.1', time: Date.now(), results: [] }) });
    });
    await ctx.addInitScript(([app, colls]) => {
      try {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem(app + '.ledger', JSON.stringify({ url: 'https://script.google.com/macros/s/AKfyTEST/exec', key: 'k'.repeat(40) }));
        for (const [c, docs] of Object.entries(colls)) localStorage.setItem(`${app}.m.${c}`, JSON.stringify({ docs: Object.fromEntries(docs.map((d, i) => [d.id, { ...d, _updated: 1000 + i }])),
          since: Date.now(), listed: true, fullAt: Date.now() }));
      } catch {}
    }, [app, colls]);
    const page = await ctx.newPage();
    await page.goto(base + path);
    await page.waitForFunction(() => document.querySelector('.sync')?.textContent === 'Up to date');   // the first sync's redraw is done
    await page.waitForTimeout(300);
    await page.locator(row).nth(n).waitFor();
    for (let i = 0; i < 5; i++) {
      await page.locator(row).nth(n).scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => scrollY), at = await page.evaluate(() => location.hash);
      assert.ok(before > 300, `the row ${n} down is at the top of the page (scrollY ${before})`);
      await page.locator(row).nth(n).click();
      await page.waitForFunction(at => location.hash !== at, at);
      await page.waitForTimeout(150);
      await page.goBack();
      await page.waitForFunction(at => location.hash === at, at);
      await page.waitForTimeout(250);
      const after = await page.evaluate(() => scrollY);
      assert.ok(Math.abs(after - before) <= 2, `${app}, time ${i + 1}: Back landed at scrollY ${after}, not ${before}`);
      await page.evaluate(() => scrollTo(0, 0));
    }
  } finally { await ctx.close(); }
}

// Every visible link, button and summary in #app is at least 44 px tall, a target a thumb can't miss, on each of the
// sample's screens given (hashes). A link inside a sentence is left out (WCAG's inline exception), and so is skip, a
// selector for what another change mends.
export async function targetsAudit({ browser, base, assert, hashes, skip = '' }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    for (const hash of hashes) {
      await page.goto('about:blank');
      await page.goto(base + '?demo' + hash);
      await page.waitForFunction(() => document.querySelector('#app a[href], #app button'));
      await page.evaluate(() => document.fonts.ready);
      const small = await page.evaluate(skip => [...document.querySelectorAll('#app a[href], #app button, #app summary')].map(el => {
        const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
        if (!r.width || !r.height || cs.visibility === 'hidden' || (skip && el.matches(skip))) return null;
        if (cs.display === 'inline' && el.parentElement.textContent.trim() !== el.textContent.trim()) return null;
        return r.height < 44 ? `${el.tagName.toLowerCase()} "${el.textContent.trim().slice(0, 30)}" ${Math.round(r.width)} x ${r.height.toFixed(1)}` : null;
      }).filter(Boolean), skip);
      assert.deepEqual(small, [], `?demo${hash}: targets under 44 px tall`);
    }
  } finally { await ctx.close(); }
}

// A screen reader's place, on the sample: the row at path (a link to an item) opened from the keyboard lands on the
// item's name, a level-2 heading (name: what it says); Back lands on the row it was opened from, not the top of the
// page. Then press (a function given the page, the item's screen open) changes something by the keyboard, and the
// focus is where kept says (a selector), never the page itself. init: a script for the page first (a pretend NFC reader).
export async function focusChecks({ browser, base, assert, path = '', row, name, press = null, kept = null, init = null }) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  try {
    if (init) await ctx.addInitScript(init);
    const page = await ctx.newPage();
    const on = () => page.evaluate(() => { const a = document.activeElement; return a === document.body || !a ? 'the page' : a.matches('h2.tape') ? 'name: ' + a.textContent : a.getAttribute('href') || a.dataset.key || a.textContent.trim(); });
    await page.goto(base + '?demo' + path);
    await page.locator(row).first().waitFor();
    const href = await page.locator(row).first().getAttribute('href'), home = await page.evaluate(() => location.hash);
    await page.locator(row).first().focus();
    await page.keyboard.press('Enter');
    await page.getByRole('heading', { level: 2, name, exact: true }).waitFor();
    assert.equal(await on(), 'name: ' + name, `opened from the keyboard, the focus isn't on the item's name`);
    await page.goBack();
    await page.waitForFunction(h => location.hash === h, home);
    assert.equal(await on(), href, 'Back from an item, the focus isn\'t on the row it was opened from');
    if (press) {
      await page.goForward();
      await page.getByRole('heading', { level: 2, name, exact: true }).waitFor();
      await press(page);
      await page.waitForTimeout(300);
      assert.ok(await page.evaluate(k => document.activeElement?.matches(k), kept), `after the press the focus is on ${await on()}, not ${kept}`);
    }
  } finally { await ctx.close(); }
}

// The phone's text made larger: Chrome zooms the page, so 150% lays a 390 px phone out 260 px wide and 200% at 195 px.
// On each of the sample's screens (hashes), at both: nothing runs past the screen's edge (a table scrolls inside its
// box), and no row's name is squeezed under 60 px (a letter a line). sheet: { hash, open: [clicks] }, a sheet whose
// buttons and fields stay inside it. init: a script for the page first; query: '' for a page with no sample (or a page
// of its own: query '', hashes ['privacy.html']).
export async function zoomChecks({ browser, base, assert, hashes, sheet = null, init = null, query = '?demo' }) {
  for (const width of [260, 195]) {
    const ctx = await browser.newContext({ viewport: { width, height: Math.round(width * 2.16) }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    try {
      if (init) await ctx.addInitScript(init);
      const page = await ctx.newPage();
      const over = sel => page.evaluate(sel => {
        const seen = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden'; };
        // the screen's width (a phone's layout viewport, innerWidth, stretches to what overflows it)
        const edge = sel === 'dialog[open]' ? document.querySelector(sel).getBoundingClientRect().right : document.documentElement.clientWidth;
        const name = el => `${el.tagName.toLowerCase()}${el.className ? '.' + String(el.className).split(' ')[0] : ''} "${el.textContent.trim().slice(0, 24)}"`;
        return { wide: [...document.querySelectorAll(sel + ' *')].filter(el => seen(el) && !el.closest('.tbl') && el.getBoundingClientRect().right > edge + 1).map(el => `${name(el)} to ${Math.round(el.getBoundingClientRect().right)}`).slice(0, 4),
          thin: [...document.querySelectorAll(sel + ' .row .t')].filter(el => seen(el) && el.getBoundingClientRect().width < 60).map(el => `${name(el)} ${Math.round(el.getBoundingClientRect().width)} px`).slice(0, 4),
          scroll: document.documentElement.scrollWidth };
      }, sel);
      for (const hash of hashes) {
        await page.goto('about:blank');
        await page.goto(base + query + hash);
        await page.waitForFunction(() => document.querySelector('#app a[href], #app button, main button, main a[href]'));
        await page.evaluate(() => document.fonts.ready);
        const got = await over('body');
        assert.deepEqual([got.scroll <= width, got.wide, got.thin], [true, [], []], `${query}${hash} at ${width} px (text at ${Math.round(39000 / width)}%): ${JSON.stringify(got)}`);
      }
      if (sheet) {
        await page.goto('about:blank');
        await page.goto(base + query + sheet.hash);
        for (const s of sheet.open) await page.click(s);
        await page.waitForSelector('dialog[open]');
        const got = await over('dialog[open]');
        assert.deepEqual(got.wide, [], `a sheet at ${width} px: ${JSON.stringify(got.wide)}`);
      }
    } finally { await ctx.close(); }
  }
}

// Chromium's own accessibility tree for the page (what a screen reader is given): [{ role, name, description }] for
// every node that isn't ignored, from the DevTools protocol.
export async function axNodes(page) {
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    return nodes.filter(n => !n.ignored).map(n => ({ role: n.role?.value, name: n.name?.value || '', description: n.description?.value || '' }));
  } finally { await cdp.detach(); }
}
// What a screen reader names things, on each screen (hashes): no link or button says an arrow drawn for the eye (‹ ›
// ▾ ▴), every picture (a QR code, a photo) has a name, and links and buttons alike are told apart where want says
// ([role, name]: each must be there). init and query as zoomChecks.
export async function nameChecks({ browser, base, assert, hashes, want = [], init = null, query = '?demo' }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    if (init) await ctx.addInitScript(init);
    const page = await ctx.newPage(), seen = [];
    for (const hash of hashes) {
      await page.goto('about:blank');
      await page.goto(base + query + hash);
      await page.waitForFunction(() => document.querySelector('#app a[href], #app button, main button, main a[href]'));
      await page.waitForTimeout(500);
      const tree = await axNodes(page);
      seen.push(...tree);
      const arrows = tree.filter(n => /^(link|button|DisclosureTriangle)$/.test(n.role) && /[‹›▾▴]/.test(n.name)).map(n => `${n.role} "${n.name}"`);
      assert.deepEqual(arrows, [], `${query}${hash}: names read out with an arrow in them`);
      const pics = tree.filter(n => /^(img|image)$/.test(n.role) && !n.name.trim()).length;
      assert.equal(pics, 0, `${query}${hash}: ${pics} picture(s) with no name`);
    }
    for (const [role, name] of want) assert.ok(seen.some(n => n.role === role && n.name === name), `no ${role} named "${name}"`);
  } finally { await ctx.close(); }
}

// A sheet, by the tree: on the sample at path, open (clicks) opens it; each of fields ([name, description]) is a field
// so named, and described by its hint ('' for none), never named with it.
export async function sheetNames({ browser, base, assert, path = '', open, fields }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage();
    await page.goto(base + '?demo' + path);
    for (const s of open) await page.click(s);
    await page.waitForSelector('dialog[open]');
    const tree = await axNodes(page), boxes = tree.filter(n => /^(textbox|combobox|spinbutton|searchbox|ListBox|date|DateTime|InputTime|checkbox)$/i.test(n.role));
    for (const [name, description] of fields) {
      const got = boxes.find(n => n.name === name) || boxes.find(n => n.name.startsWith(name));
      assert.deepEqual(got && [got.name, got.description], [name, description], `${path}: the field "${name}" reads as ${JSON.stringify(got)}`);
    }
  } finally { await ctx.close(); }
}

// What a screen reader is handed: the text added inside live regions (aria-live, role status or alert), as the ARIA
// rules have it, logged by a MutationObserver (a model, not a real screen reader). On the sample at path: #app isn't
// live; press (given the page) hands over only short lines from the toast, the hidden #said, a sheet's line or the
// sticker panel's, never the screen; and typing a search letter by letter (search: its selector, words: what's typed)
// is said once, after typing stops, as what it found. init: a script for the page first (a pretend NFC reader).
export async function liveChecks({ browser, base, assert, path = '', press = null, search = null, words = 'chicken', init = null }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    if (init) await ctx.addInitScript(init);
    await ctx.addInitScript(() => {
      window.__said = [];
      const live = n => { for (let e = n?.nodeType === 1 ? n : n?.parentElement; e; e = e.parentElement) {
        const l = e.getAttribute('aria-live'), r = e.getAttribute('role');
        if (l === 'off') return null; if (l || r === 'status' || r === 'alert' || r === 'log') return e; } return null; };
      new MutationObserver(ms => { for (const m of ms) {
        const nodes = m.type === 'characterData' ? [m.target] : [...m.addedNodes];
        for (const n of nodes) { const at = live(n), text = (n.textContent || '').trim(); if (at && text) window.__said.push({ where: at.id || at.className || at.tagName, text }); }
      } }).observe(document, { subtree: true, childList: true, characterData: true });
    });
    const page = await ctx.newPage();
    await page.goto(base + '?demo' + path);
    await page.waitForTimeout(800);
    assert.equal(await page.evaluate(() => document.querySelector('#app')?.closest('[aria-live]:not([aria-live=off]), [role=status], [role=alert]') || null), null, '#app is a live region: every redraw is read out whole');
    const said = () => page.evaluate(() => window.__said.splice(0));
    await said();
    if (press) {
      await press(page);
      await page.waitForTimeout(800);
      const got = await said(), total = got.reduce((t, s) => t + s.text.length, 0);
      assert.ok(got.length && total <= 200 && got.every(s => /^(toast|said)$|sheet-msg|msg/.test(s.where)), `a press handed a screen reader ${total} characters: ${JSON.stringify(got).slice(0, 300)}`);
    }
    if (search) {
      await page.locator(search).focus();
      await page.keyboard.type(words, { delay: 90 });
      await page.waitForTimeout(1600);
      const all = await said(), got = all.filter(s => s.where === 'said');
      assert.equal(got.length, 1, `typing "${words}" was said ${got.length} times: ${JSON.stringify(got)}`);
      assert.match(got[0].text, /^(\d+ found|No ".*)$/, `the search said "${got[0].text}"`);
      assert.deepEqual(all.filter(s => s.where !== 'said'), [], 'typing in the search handed over the list as it changed');
    }
  } finally { await ctx.close(); }
}

// A long edit sheet keeps what was typed through a reload of the tab (Android reloads a tab left in the background for
// a call or another app): opened again, it's back with "Restored what you were typing." and Discard, which puts back
// what the record holds; after Cancel or Save a reload brings nothing back. On the sample: path is the page, open the
// clicks that open the sheet, field the id of one of its fields.
export async function draftChecks({ browser, base, assert, path, open, field, typed = 'Half a sentence, typed before a call' }) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  try {
    const page = await ctx.newPage(), input = `dialog[open] #${field}`, note = () => page.locator('dialog[open] .draft-note');
    const sheet = async () => { for (const s of open) await page.click(s); await page.waitForSelector(input); };
    await page.goto(base + '?demo' + path);
    await sheet();
    const was = await page.inputValue(input);
    assert.equal(await note().count(), 0, `${path}: "restored" with nothing typed before`);
    await page.fill(input, typed);
    await page.reload();
    await sheet();
    assert.equal(await page.inputValue(input), typed, `${path}: what was typed in #${field} went with the reload`);
    assert.equal(await note().locator('p').textContent(), 'Restored what you were typing.');
    await note().locator('button', { hasText: 'Discard' }).click();
    assert.deepEqual([await page.inputValue(input), await note().count()], [was, 0], `${path}: Discard didn't put back what the record holds`);
    await page.fill(input, typed);
    await page.click('dialog[open] >> text=Cancel');
    await page.reload();
    await sheet();
    assert.deepEqual([await page.inputValue(input), await note().count()], [was, 0], `${path}: Cancel left what was typed to come back`);
    await page.fill(input, typed);
    await page.click('dialog[open] button[type=submit]');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));
    await page.reload();
    await sheet();
    assert.equal(await note().count(), 0, `${path}: Save left what was typed to come back`);
  } finally { await ctx.close(); }
}

// A sheet's buttons on a 320 px phone wrap (Larder's "Ounces or grams?": Keep 88 oz, Cancel, Use 88 g): 8 px between
// rows as between buttons, so the main one isn't flush under the one above it; an empty line above them takes no room,
// and a refused Save's line sits 8 px above them. At 390 px the same three fit on one row.
async function sheetBarChecks(page, assert) {
  const rows = () => page.evaluate(() => {
    const bar = [...document.querySelectorAll('dialog[open] .sheet-bar')].at(-1), top = bar.getBoundingClientRect().top;
    const bs = [...bar.querySelectorAll('button')].map(b => { const r = b.getBoundingClientRect(); return { t: b.textContent, top: r.top - top, bottom: r.bottom - top }; });
    const msg = bar.querySelector('.sheet-msg').getBoundingClientRect();
    return { bs, msgBottom: msg.bottom - top };
  });
  const open = () => page.evaluate(async () => {
    const { sheet, h } = await import('./js/kit/ui.js');
    sheet({ title: 'Ounces or grams?', body: h('p', {}, 'You typed 88 oz, which is 2495 g, more than most jars.'), ok: 'Use 88 g', other: 'Keep 88 oz' });
  });
  try {
    await page.setViewportSize({ width: 320, height: 640 });
    await open();
    let { bs } = await rows();
    const lines = [...new Set(bs.map(b => Math.round(b.top)))].sort((a, b) => a - b);
    assert.ok(lines.length > 1, `at 320 px the sheet's buttons didn't wrap: ${JSON.stringify(bs)}`);
    for (const a of bs) for (const b of bs) if (b.top > a.bottom - 1) assert.ok(b.top - a.bottom >= 7.5, `at 320 px "${b.t}" sits ${(b.top - a.bottom).toFixed(1)} px under "${a.t}"; the rows need 8 px between them`);
    assert.ok(Math.abs(Math.min(...bs.map(b => b.top)) - 8) < 1, `an empty line above the buttons takes room: the first row starts ${Math.min(...bs.map(b => b.top)).toFixed(1)} px into the bar`);
    await page.evaluate(() => { [...document.querySelectorAll('dialog[open] .sheet-msg')].at(-1).textContent = 'Not saved. Check the net weight and its unit.'; });
    const said = await rows();
    assert.ok(Math.min(...said.bs.map(b => b.top)) - said.msgBottom >= 7.5, 'a refused Save\'s line touches the buttons under it');
    await page.evaluate(() => [...document.querySelectorAll('dialog[open]')].forEach(d => d.close()));
    await page.setViewportSize({ width: 390, height: 844 });
    await open();
    ({ bs } = await rows());
    assert.equal(new Set(bs.map(b => Math.round(b.top))).size, 1, `at 390 px the sheet's three buttons don't fit on one row: ${JSON.stringify(bs)}`);
  } finally {
    await page.evaluate(() => [...document.querySelectorAll('dialog[open]')].forEach(d => d.close()));
    await page.setViewportSize({ width: 390, height: 844 });
  }
}

// A toast with Undo: the button is a 44 px target inside the toast, in light and dark; the toast stays 8 s (a plain one
// 2.6 s), and as long as the focus is on its button; it goes with its button (nothing left in the tab order), and a press
// runs the action once and puts the focus back where it was.
async function undoToastChecks({ browser, base, assert }) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await page.goto(base);
      await page.waitForFunction(() => document.readyState === 'complete');
      await page.clock.install();
      const show = () => page.evaluate(async () => {
        const { toast } = await import('./js/kit/ui.js');
        window.__acted ??= 0;
        toast('Gone.', '', { action: 'Undo', onAction: () => { window.__acted++; } });
      });
      const shown = () => page.locator('#toast.show').count();
      const act = () => page.evaluate(() => { const b = document.querySelector('#toast .toast-act'); return b && getComputedStyle(b).visibility !== 'hidden' ? b.textContent : null; });
      await show();
      const box = await page.locator('#toast .toast-act').boundingBox(), toastBox = await page.locator('#toast').boundingBox();
      assert.ok(box.height >= 44, `${scheme}: Undo in the toast is ${Math.round(box.height)} px tall`);
      assert.ok(box.x >= toastBox.x && box.x + box.width <= toastBox.x + toastBox.width + 0.5 && box.x + box.width <= 390, `${scheme}: Undo sits outside the toast`);
      const ink = await page.evaluate(() => { const b = getComputedStyle(document.querySelector('#toast .toast-act')), t = getComputedStyle(document.querySelector('#toast')); return [b.color, t.backgroundColor]; });
      assert.ok(contrast(...ink) >= 4.5, `${scheme}: Undo's words are ${contrast(...ink).toFixed(2)}:1 on the toast`);
      await page.clock.runFor(7500);
      assert.deepEqual([await shown(), await act()], [1, 'Undo'], `${scheme}: a toast with Undo went before 8 s`);
      await page.clock.runFor(1000);
      assert.deepEqual([await shown(), await act()], [0, null], `${scheme}: a toast with Undo stayed past 8 s, or left its button behind`);
      // held while the focus is on Undo; let go, it goes a little later
      await show();
      await page.evaluate(() => { window.__was = document.activeElement; document.querySelector('#toast .toast-act').focus(); });
      await page.clock.runFor(30000);
      assert.equal(await shown(), 1, `${scheme}: the toast went while the focus was on Undo`);
      await page.evaluate(() => document.querySelector('#toast .toast-act').blur());
      await page.clock.runFor(4100);
      assert.equal(await shown(), 0, `${scheme}: the toast stayed after the focus left Undo`);
      // pressed: once, and the toast goes
      await show();
      await page.click('#toast .toast-act');
      assert.deepEqual([await page.evaluate(() => window.__acted), await shown(), await act()], [1, 0, null], `${scheme}: Undo didn't run once and go`);
      // the focus goes back to the control it was on, though a redraw since (the press's own, a save, a sync) replaced it,
      // and to the screen's name when the action takes that control away (a screen reader's place, not the page's top)
      const undoFrom = drawn => page.evaluate(async drawn => {
        const { toast, mount, h } = await import('./js/kit/ui.js');
        const app = document.getElementById('app') || document.body.appendChild(h('div', { id: 'app' }));
        const draw = word => mount(app, h('h2', { class: 'tape' }, 'Rice'), word ? h('button', { type: 'button', 'data-key': 'probe' }, word) : null);
        draw('Running low');
        app.querySelector('[data-key=probe]').focus();
        toast('On the list.', '', { action: 'Undo', onAction: () => draw(drawn) });
        draw('Restocked');
      }, drawn);
      const focused = () => page.evaluate(() => { const a = document.activeElement; return a?.dataset.key || (a?.matches('h2.tape') ? 'name' : a?.tagName); });
      await undoFrom('Running low');
      await page.click('#toast .toast-act');
      assert.equal(await focused(), 'probe', `${scheme}: after Undo the focus isn't back on the control it was on`);
      await undoFrom(null);
      await page.click('#toast .toast-act');
      assert.equal(await focused(), 'name', `${scheme}: after an Undo that took the control away, the focus isn't on the screen's name`);
    } finally { await ctx.close(); }
  }
}

export async function kitChecks({ browser, base, assert }) {
  await undoToastChecks({ browser, base, assert });
  for (const dark of [false, true]) {
    const scheme = dark ? 'dark' : 'light';
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, colorScheme: scheme, serviceWorkers: 'block' });
    try {
      const page = await ctx.newPage();
      await page.goto(base);
      await page.waitForFunction(() => document.readyState === 'complete' && document.querySelector('main a[href], main button, #app a[href], #app button'));
      // the toast's live region is on the page before anything is said in it, so the first toast is announced
      assert.deepEqual(await page.evaluate(() => { const t = document.querySelector('#toast'); return t && [t.getAttribute('role'), t.textContent]; }), ['status', ''],
        `${scheme}: no empty role=status toast region when the page loads`);
      // Tab onto the first button or link: its ring against the page and against a card
      let ring = null;
      for (let i = 0; i < 12 && !ring; i++) {
        await page.keyboard.press('Tab');
        ring = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body || !el.matches(':focus-visible')) return null;
          const s = getComputedStyle(el), root = getComputedStyle(document.documentElement);
          const probe = document.createElement('i'); probe.style.color = root.getPropertyValue('--panel'); document.body.append(probe);
          const panel = getComputedStyle(probe).color; probe.remove();
          return { what: el.textContent.trim().slice(0, 30), style: s.outlineStyle, width: parseFloat(s.outlineWidth), color: s.outlineColor, bg: getComputedStyle(document.body).backgroundColor, panel };
        });
      }
      assert.ok(ring, `${scheme}: nothing on the page takes the keyboard's focus`);
      assert.equal(ring.style, 'solid'); assert.ok(ring.width >= 2, `${scheme}: the focus ring is ${ring.width} px`);
      for (const [where, bg] of [['the page', ring.bg], ['a card', ring.panel]]) {
        const r = contrast(ring.color, bg);
        assert.ok(r >= 3, `${scheme}: the focus ring on "${ring.what}" is ${r.toFixed(2)}:1 against ${where} (${ring.color} on ${bg}); it needs 3:1`);
      }
      // the red toast's words against its red
      const bad = await page.evaluate(async () => {
        const { toast } = await import('./js/kit/ui.js');
        toast('Couldn\'t send it. Check the signal, or call.', 'bad');
        const s = getComputedStyle(document.querySelector('#toast'));
        return { color: s.color, bg: s.backgroundColor };
      });
      const r = contrast(bad.color, bad.bg);
      assert.ok(r >= 4.5, `${scheme}: the red toast is ${r.toFixed(2)}:1 (${bad.color} on ${bad.bg}); it needs 4.5:1`);
      // a confirm's red button (Delete, Lock it, Clear it): its words against its red
      const red = await page.evaluate(() => { const b = document.createElement('button'); b.className = 'btn danger'; b.textContent = 'Delete'; document.body.append(b);
        const s = getComputedStyle(b), out = { color: s.color, bg: s.backgroundColor }; b.remove(); return out; });
      const rr = contrast(red.color, red.bg);
      assert.ok(rr >= 4.5, `${scheme}: the red Delete button is ${rr.toFixed(2)}:1 (${red.color} on ${red.bg}); it needs 4.5:1`);
      // the app's own button (Save, Add, Lend) and the green ok chip: their words against their colour, 4.5:1 for text
      // their size (Frostbite's blue and Packrat's teal were 4.28 and 4.19, the ok chip 4.43)
      const words = await page.evaluate(() => [['the app\'s button', 'button', 'btn', 'Save'], ['the ok chip', 'span', 'chip ok', 'ok']].map(([what, tag, cls, text]) => {
        const el = document.createElement(tag); el.className = cls; el.textContent = text; document.body.append(el);
        const s = getComputedStyle(el), out = { what, color: s.color, bg: s.backgroundColor }; el.remove(); return out; }));
      for (const w of words) {
        const r = contrast(w.color, w.bg);
        assert.ok(r >= 4.5, `${scheme}: ${w.what}'s words are ${r.toFixed(2)}:1 (${w.color} on ${w.bg}); they need 4.5:1`);
      }
      if (!dark) {
        // the page shrinks above the on-screen keyboard (Chrome on Android otherwise lays it over the sheet's Save bar)
        assert.match(await page.evaluate(() => document.querySelector('meta[name=viewport]')?.content || ''), /interactive-widget=resizes-content/,
          'the viewport meta lets the keyboard cover the page');
        // a long message stays up long enough to read: 1.2 s and 60 ms a character, at least 2.6 s
        const text = 'Read the pack on Cellmate first (on your Wi-Fi), then try again.';   // 64 characters: 5 s
        await page.evaluate(async t => { const { toast } = await import('./js/kit/ui.js'); toast(t, 'bad'); }, text);
        await page.waitForTimeout(4500);
        assert.equal(await page.locator('#toast.show').count(), 1, 'a long toast went before it could be read');
        await page.waitForFunction(() => !document.querySelector('#toast.show'), null, { timeout: 2000 });
        await page.evaluate(async () => { const { toast } = await import('./js/kit/ui.js'); toast('Saved.'); });
        await page.waitForTimeout(2300);
        assert.equal(await page.locator('#toast.show').count(), 1, 'a short toast went before 2.6 s');
        await sheetBarChecks(page, assert);
        // the footer's Privacy link: the tag apps' own page on Switchboard's site, which says what goes to the Google
        // Sheet and what a house manual report sends (the junk drawer's says nothing leaves the browser)
        const privacy = await page.evaluate(() => [...document.querySelectorAll('.jd-foot a')].find(a => a.textContent === 'Privacy')?.href);
        assert.ok(['https://tag.junkdrawer.works/privacy.html', new URL('privacy.html', base).href].includes(privacy), `the footer's Privacy link goes to ${privacy}`);
      }
      // the sample's way out (in every app that has a sample): at least 44 px tall
      if (await page.evaluate(() => fetch('js/app.js').then(r => r.text()).then(t => t.includes('sampleLink')))) {
        await page.goto(base + '?demo');
        await page.waitForSelector('a.sample-out');
        const box = await page.locator('a.sample-out').boundingBox();
        assert.ok(box.height >= 44, `${scheme}: Leave the sample is ${Math.round(box.width)} x ${Math.round(box.height)} px; it needs 44 px of height`);
        // the sample's status dot can be seen: 3:1 against the page (it was the tape's edge colour, 1.00:1 in dark mode)
        const dot = await page.evaluate(() => { const s = document.querySelector('.sync.demo'); return s && [getComputedStyle(s, '::before').backgroundColor, getComputedStyle(document.body).backgroundColor]; });
        if (dot) { const r = contrast(...dot); assert.ok(r >= 3, `${scheme}: the sample's status dot is ${r.toFixed(2)}:1 against the page (${dot[0]} on ${dot[1]})`); }
      }
    } finally { await ctx.close(); }
  }
}
