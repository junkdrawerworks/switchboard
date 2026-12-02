// Small DOM helpers shared by the tag apps.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// h('button', { class: 'btn', onclick: fn }, 'Save') builds an element. Strings become text, never HTML.
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat(9)) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}

// Every redraw (a save, a tick, a sync) replaces the screen, and with it the control that had the keyboard's or a
// screen reader's focus, which then fell to the page: the next Tab started at the top, and a screen reader lost its
// place. mount() puts the focus back on the same control in the new screen (by data-key, else its id, else its kind
// and words; the same one of several alike), or, when it has gone (Running low pressed: Restocked is there instead),
// on the screen's name, its heading.
const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex]';
const keyOf = n => n.dataset?.key ? 'k:' + n.dataset.key : n.id ? '#' + n.id : [n.tagName, n.type || '', n.getAttribute('aria-label') || n.textContent.trim().slice(0, 80)].join('|');
// The screen's name: the item's tape (an h2), or the screen's first heading.
export const nameOf = el => el?.querySelector('h2.tape') || el?.querySelector('h1, h2') || null;
// Focus without scrolling; a heading takes it with tabindex -1. False if it couldn't (gone, hidden or disabled).
export function focusOn(n) {
  if (!n) return false;
  if (!n.matches(FOCUSABLE)) n.setAttribute('tabindex', '-1');
  n.focus({ preventScroll: true });
  return document.activeElement === n;
}
export function mount(el, ...kids) {
  const a = document.activeElement, had = !!a && a !== document.body && el.contains(a);
  const key = had ? keyOf(a) : null, alike = had ? [...el.querySelectorAll(FOCUSABLE)].filter(n => keyOf(n) === key) : [];
  el.replaceChildren(...kids.flat(9).filter(k => k != null && k !== false));
  if (had && !el.contains(a)) {
    const now = [...el.querySelectorAll(FOCUSABLE)].filter(n => keyOf(n) === key);
    if (!focusOn(now[Math.max(0, alike.indexOf(a))] || now[0])) focusOn(nameOf(el));
  }
  return el;
}

// The toast: one live region (role=status) that is on the page from the start, so even the first thing said in it is
// read out by a screen reader. It stays long enough to read: 1.2 s and 60 ms a character, at least 2.6 s. With an
// action ('Undo'), a button beside the words, for UNDO_MS at least, and as long as a finger, the pointer or the focus is
// on it; pressed, the toast goes and onAction runs. A toast that goes takes its button with it.
let toastTimer, toastLeft = 0, toastHeld = false;
export const UNDO_MS = 8000;
const toastHide = () => { const t = $('#toast'); if (!t) return; t.classList.remove('show'); t.querySelector('.toast-act')?.remove(); };
const toastRun = ms => { clearTimeout(toastTimer); toastLeft = ms; if (!toastHeld) toastTimer = setTimeout(toastHide, ms); };
const toastRegion = () => {
  let t = $('#toast');
  if (t) return t;
  t = document.body.appendChild(h('div', { id: 'toast', class: 'toast', role: 'status', 'aria-live': 'polite' }));
  const hold = () => { if (!t.querySelector('.toast-act')) return; toastHeld = true; clearTimeout(toastTimer); };
  const go = () => { if (!toastHeld) return; toastHeld = false; if (t.classList.contains('show')) toastRun(Math.max(2600, toastLeft / 2)); };
  t.addEventListener('pointerenter', hold); t.addEventListener('pointerleave', go);
  t.addEventListener('focusin', hold); t.addEventListener('focusout', go);
  return t;
};
// What a screen reader should hear that isn't a toast, a sheet's line or the sticker panel's: a search's count once
// typing stops, the ledger going offline and back. One hidden live region, on the page from the start. (#app itself
// isn't live: every redraw would hand a screen reader the whole screen again, and every letter typed in a search.)
let saidTimer;
const saidRegion = () => $('#said') || document.body.appendChild(h('div', { id: 'said', class: 'vh', role: 'status', 'aria-live': 'polite' }));
export function announce(text, wait = 0) {
  clearTimeout(saidTimer);
  saidTimer = setTimeout(() => {
    const r = saidRegion();
    r.textContent = '';                                // the same words again are said again
    saidTimer = setTimeout(() => { r.textContent = text; }, 60);
  }, wait);
}
// A search's answer, said once typing has stopped for a moment: how many it found, or the line the page shows for none.
export const SAY_AFTER = 700;
export const sayFound = (n, none) => announce(n ? `${n} found` : none, SAY_AFTER);
// The ledger's status line said aloud only when it goes wrong (offline, the key turned down, the deployment not
// answering, a refusal), and when it's saved again after that: not "Saving 1…", "Saved" at every press.
const BAD = new Set(['offline', 'badkey', 'broken', 'error']), GOOD = new Set(['saved', 'synced', 'idle']);
export function sayLedger(ledger) {
  let bad = false;
  ledger.on(l => {
    if (BAD.has(l.state)) { if (!bad) announce(l.statusText()); bad = true; }
    else if (bad && GOOD.has(l.state)) { announce(l.statusText()); bad = false; }
  });
}
const regions = () => { toastRegion(); saidRegion(); };
if (typeof document !== 'undefined') { if (document.body) regions(); else document.addEventListener('DOMContentLoaded', regions); }
export const toastMs = text => Math.max(2600, 1200 + 60 * String(text).length);
export function toast(text, kind = '', { action = null, onAction = null } = {}) {
  const t = toastRegion();
  toastHeld = false;
  // Where the focus goes back to after the action: the control that had it, or, when a redraw since (the press's own, a
  // save, a sync, the action's) has replaced that control, the same one as drawn now (mount()'s key), else the screen's
  // name. Not where nothing had it.
  const back = document.activeElement, had = !!back && back !== document.body && !t.contains(back), key = had ? keyOf(back) : null;
  t.replaceChildren(h('span', {}, text));
  if (action) t.append(h('button', { type: 'button', class: 'toast-act', onclick: () => {
    toastHide();
    try { onAction?.(); } finally {
      if (had) {
        const like = back.isConnected ? back : [...document.querySelectorAll(FOCUSABLE)].find(n => !t.contains(n) && keyOf(n) === key);
        if (!focusOn(like)) focusOn(nameOf(document.getElementById('app')));
      }
    }
  } }, action));
  t.className = 'toast show ' + kind;
  toastRun(action ? Math.max(UNDO_MS, toastMs(text)) : toastMs(text));
}

// After a press that can be taken back (Used it up, Running low, I packed it, Lend, Mark handled, Delete): its toast,
// with Undo for UNDO_MS. rec is what ledger.undoable() recorded for the press. Undo takes it back through the ledger
// (ledger.undo: never over a change another device has made since), draws the page again (render) and says how it
// went. said(failed) may give the app's own words for records it couldn't take back ('' for none: the default's).
// undone() runs once it's back, for an app that left the page the press was on (back to it).
export const UNDONE = 'Undone.';
export const NOT_UNDONE = 'Not undone: it was changed on another phone or laptop since.';
export const NO_ANSWER = 'Not undone: the ledger didn\'t answer, and Undo checks it first. Change it back by hand.';
export function undoToast(text, ledger, rec, { render = () => {}, kind = '', said = () => '', undone = null } = {}) {
  if (!rec?.length) { toast(text, kind); return; }
  toast(text, kind, { action: 'Undo', onAction: async () => {
    const out = ledger.undo(rec, f => { render(); const own = said([f]); toast(own || NOT_UNDONE, own ? '' : 'bad'); });
    render();
    const failed = await out;
    if (failed.length < rec.length) undone?.();
    render();
    const own = failed.length ? said(failed) : '';
    toast(own || (!failed.length ? UNDONE : failed.some(f => f.why === 'offline') ? NO_ANSWER : NOT_UNDONE), failed.length && !own ? 'bad' : '');
  } });
}

// A bottom sheet with a form. fields: [{ name, label, type, value, options, placeholder, hint, required }].
// Resolves to the values (an object) or null if cancelled; { __danger: true } for the red button (danger: 'Delete'),
// { __other: true } for a plain one beside it (other: 'Edit').
// check(values), when given, runs on Save before the sheet closes, and may wait (Larder asks a question in a sheet of
// its own). A line it returns (or { line, field }) is said above the buttons, and the sheet stays open with everything
// typed, the focus on that field; { field } alone keeps it open with no line. Nothing, and it closes as before. So a
// Save the app refuses (a number already taken, a weight it can't read, the ledger not heard from yet) loses nothing.
// A check that fails (throws) says CHECK_FAILED and keeps the sheet open the same way, rather than doing nothing.
// On a touch screen the title takes the focus when it opens, so the on-screen keyboard waits for a tap on a field
// instead of covering half the sheet at once; autofocus: true (where typing is the whole job) gives the first field
// the focus anyway. With a mouse and keyboard the first field has it; a sheet with no fields (a question, Frostbite's
// Took one out) opens on its title too, so Enter doesn't press its first button (Edit, or Delete). The title names the
// sheet for a screen reader, and a field's hint is its description (said after its name), not part of its name.
// describe: the body is what the sheet asks (a confirm's sentence), said after the title.
// draft: a name for a long edit sheet ('page:water-heater', 'jar:new'). What's typed in it is kept for this tab as it's
// typed (sessionStorage, which a reload keeps: Android reloads a tab left in the background for a call or another
// app), only the fields typed into, and the sheet opened again under that name fills those back in and says "Restored
// what you were typing.", with Discard for what the record holds; the other fields show the record as it is now.
// Save, Cancel, Delete or closing the sheet any other way clears it.
let sheets = 0;
const DRAFT = 'sheet-draft:';
export const draftOf = name => { try { return JSON.parse(sessionStorage.getItem(DRAFT + name) || 'null'); } catch { return null; } };
const keepDraft = (name, v) => { try { if (v) sessionStorage.setItem(DRAFT + name, JSON.stringify(v)); else sessionStorage.removeItem(DRAFT + name); } catch {} };
export const RESTORED = 'Restored what you were typing.';
export const CHECK_FAILED = 'Not saved: something went wrong. Try again.';
// okDanger: the submit button is the red one (a confirm that deletes, locks or clears for good). cancel: null for a
// question with two answers and no Cancel (other and ok are the answers; Escape still closes it, as null).
export function sheet({ title, fields = [], body = null, ok = 'Save', danger = null, other = null, check = null, autofocus = false, okDanger = false, cancel = 'Cancel', draft = null, describe = false }) {
  return new Promise(resolve => {
    const head = h('h2', { id: `sheet-${++sheets}-title` }, title);
    const dlg = h('dialog', { class: 'sheet', 'aria-labelledby': head.id });
    const form = h('form', { method: 'dialog' });
    const inputs = {};
    const slot = draft ? h('div', { class: 'draft-slot' }) : null;   // "Restored what you were typing." goes here
    if (slot) form.append(slot);
    // closed by any answer: what was typed is forgotten at once (not when the dialog's close event comes, which a reload
    // straight after can beat), and a change the closing fires (the field losing the focus) isn't kept again
    let closed = false;
    const done = () => { closed = true; if (draft) keepDraft(draft, null); };
    for (const f of fields) {
      let input;
      const id = 'f-' + f.name;
      if (f.type === 'select') input = h('select', { id, name: f.name }, (f.options || []).map(o => {
        const [v, l] = Array.isArray(o) ? o : [o, o];
        return h('option', { value: v, selected: String(v) === String(f.value ?? '') }, l);
      }));
      else if (f.type === 'textarea') { input = h('textarea', { id, name: f.name, rows: f.rows || 3, placeholder: f.placeholder || '' }); input.value = f.value ?? ''; }
      else { input = h('input', { id, name: f.name, type: f.type || 'text', placeholder: f.placeholder || '', inputmode: f.inputmode, step: f.step, min: f.min, list: f.list, autocomplete: 'off', required: f.required }); input.value = f.value ?? ''; }
      inputs[f.name] = input;
      const hint = f.hint ? h('small', { id: id + '-hint' }, f.hint) : null;
      if (hint) input.setAttribute('aria-describedby', hint.id);
      form.append(h('div', { class: 'field' }, h('label', { for: id }, f.label), input, hint));
    }
    if (body) form.append(body);
    if (body && describe) { body.id ||= `sheet-${sheets}-text`; dlg.setAttribute('aria-describedby', body.id); }
    if (draft) {
      // what the record holds, then what was typed for it in this tab before (a field it no longer has, or a choice no
      // longer offered, is left as the record has it)
      const was = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]));
      const fits = (el, v) => el.tagName !== 'SELECT' || !el.options || [...el.options].some(o => o.value === v);
      const typed = draftOf(draft) || {}, back = Object.keys(typed).filter(k => inputs[k] && typeof typed[k] === 'string' && typed[k] !== was[k] && fits(inputs[k], typed[k]));
      // only the fields typed into (those that differ from the record): one nobody touched isn't kept, so a draft
      // restored later never puts back a value another device has changed since
      const keep = () => {
        if (closed) return;
        const diff = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value]).filter(([k, v]) => v !== was[k]));
        keepDraft(draft, Object.keys(diff).length ? diff : null);
      };
      if (back.length) {
        for (const k of back) inputs[k].value = typed[k];
        slot.append(h('div', { class: 'notice draft-note', role: 'status' }, h('p', {}, RESTORED),
          h('button', { type: 'button', class: 'btn ghost', onclick: () => {
            for (const [k, el] of Object.entries(inputs)) if (el.value !== was[k]) {
              el.value = was[k];
              el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));
            }
            keepDraft(draft, null); slot.replaceChildren();
          } }, 'Discard')));
      }
      keep();
      form.addEventListener('input', keep); form.addEventListener('change', keep);
      dlg.addEventListener('close', done);
    }
    const said = h('p', { class: 'msg bad sheet-msg', 'aria-live': 'polite' });
    const bar = h('div', { class: 'sheet-bar' }, said,
      danger ? h('button', { type: 'button', class: 'btn danger ghost', onclick: () => { done(); dlg.close(); resolve({ __danger: true }); } }, danger) : null,
      other ? h('button', { type: 'button', class: 'btn ghost', onclick: () => { done(); dlg.close(); resolve({ __other: true }); } }, other) : null,
      h('span', { class: 'grow' }),
      cancel ? h('button', { type: 'button', class: 'btn ghost', onclick: () => { done(); dlg.close(); resolve(null); } }, cancel) : null,
      h('button', { type: 'submit', class: okDanger ? 'btn danger' : 'btn' }, ok));
    form.append(bar);
    let checking = false;
    form.addEventListener('submit', async e => {
      e.preventDefault();
      if (checking) return;
      const out = {};
      for (const [k, el] of Object.entries(inputs)) out[k] = el.value.trim();
      if (check) {
        checking = true;
        let r;
        try { r = await check(out); }
        catch (err) { console.warn(err); r = CHECK_FAILED; }   // a bug in a check: said, not a Save that does nothing
        finally { checking = false; }
        if (!dlg.open) return;                       // cancelled while it was checking
        const { line = '', field = null } = typeof r === 'string' ? { line: r } : r || {};
        said.textContent = line;
        if (line || field) { inputs[field]?.focus(); return; }
      }
      done(); dlg.close(); resolve(out);
    });
    // The field with the focus, in full between the title and the Save bar: when it takes the focus (Chrome shows only
    // a textarea's caret line) and again when the page shrinks above the on-screen keyboard; one taller than the room
    // shows its top.
    const keep = () => {
      const f = document.activeElement;
      if (!dlg.open || !f || !dlg.contains(f) || !/^(INPUT|SELECT|TEXTAREA)$/.test(f.tagName)) return;
      const r = f.getBoundingClientRect(), top = dlg.getBoundingClientRect().top + 8, bottom = bar.getBoundingClientRect().top - 8;
      if (r.top < top || r.height > bottom - top) dlg.scrollTop -= top - r.top;
      else if (r.bottom > bottom) dlg.scrollTop += r.bottom - bottom;
    };
    dlg.addEventListener('focusin', keep);
    addEventListener('resize', keep);
    dlg.addEventListener('cancel', () => { done(); resolve(null); });
    dlg.addEventListener('close', () => { removeEventListener('resize', keep); setTimeout(() => dlg.remove(), 50); });
    const first = Object.values(inputs)[0];
    if (!first || (matchMedia('(pointer: coarse)').matches && !autofocus)) { head.setAttribute('tabindex', '-1'); head.setAttribute('autofocus', ''); }
    else first?.setAttribute('autofocus', '');
    dlg.append(head, form);
    document.body.append(dlg);
    dlg.showModal();
  });
}

// A press whose job waits on something first (New tote asks the ledger for the latest): the button is held until then,
// so a second press doesn't open a second sheet, and says what it's doing ('Checking…', aria-busy) at its own width.
export async function held(btn, p, busy = 'Checking…') {
  if (!btn) return p;
  const kids = [...btn.childNodes], width = btn.style.minWidth;
  btn.style.minWidth = btn.getBoundingClientRect().width + 'px';
  btn.disabled = true; btn.textContent = busy; btn.setAttribute('aria-busy', 'true');
  try { return await p; } finally {
    btn.disabled = false; btn.replaceChildren(...kids); btn.style.minWidth = width; btn.removeAttribute('aria-busy');
  }
}

// Save a copy (Placard, Mothball): data as a JSON file the browser downloads (on Android, to Downloads), named name.
export function saveFile(name, data) {
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(data, null, 1) + '\n'], { type: 'application/json' })), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
// A saved copy being imported has records that were deleted here since it was saved (saved: when, an ISO time), and
// lines, ticks and fields taken out of records here since: which to bring back, each ticked to start with. items:
// [{ key, label }] for a record (listed under Deleted when pieces are asked about too); a piece of one has group (the
// record's name, a heading over its pieces), and may have
// note (a word under it: where a line is now) and checked: false (to start unticked). Resolves to the keys ticked, or []
// for Leave deleted / Leave them out (or the sheet closed).
export async function bringBack(items, saved, [one, many] = ['record', 'records']) {
  const when = Date.parse(saved), stamp = Number.isFinite(when) ? ` (${stampText(when)})` : '', since = `deleted here since this copy was saved${stamp}`;
  const boxes = items.map(it => h('input', { type: 'checkbox', checked: it.checked !== false, value: it.key }));
  const pick = (it, i) => h('label', { class: 'pick' }, boxes[i], h('span', {}, it.label, it.note ? h('small', { class: 'pick-note' }, it.note) : null));
  const groups = [...new Set(items.filter(it => it.group).map(it => it.group))];
  if (groups.length) {
    // records deleted first, under Deleted (a whole tote or page, not a line of one), then each record's pieces under
    // its name (a screen reader hears the heading on the way in)
    const whole = items.map((it, i) => [it, i]).filter(([it]) => !it.group);
    const v = await sheet({ title: `Bring back ${items.length} ${items.length === 1 ? 'thing' : 'things'}?`, ok: 'Bring back', cancel: 'Leave them out',
      body: h('div', {}, h('p', {}, `These were ${whole.length ? 'deleted or ' : ''}taken out here since this copy was saved${stamp}. Untick any you took out on purpose.`),
        whole.length ? h('fieldset', { class: 'picks group' }, h('legend', {}, 'Deleted'), whole.map(([it, i]) => pick(it, i))) : null,
        groups.map(g => h('fieldset', { class: 'picks group' }, h('legend', {}, g),
          items.map((it, i) => [it, i]).filter(([it]) => it.group === g).map(([it, i]) => pick(it, i))))) });
    return v ? items.filter((it, i) => boxes[i].checked).map(it => it.key) : [];
  }
  const v = await sheet({ title: items.length > 1 ? `Bring back ${items.length} ${many}?` : `Bring back ${items[0].label}?`, ok: 'Bring back', cancel: 'Leave deleted',
    body: items.length > 1 ? h('div', {}, h('p', {}, `These ${many} were ${since}. Untick any to leave deleted.`),
      h('ul', { class: 'picks' }, items.map((it, i) => h('li', {}, pick(it, i)))))
      : h('p', {}, `This ${one} was ${since}.`) });
  return v ? items.filter((it, i) => boxes[i].checked).map(it => it.key) : [];
}

// A yes or no. { danger: true } for one that can't be undone (Delete, Lock it, Clear it): its button is red, not the
// app's colour in Save's place.
export function confirmSheet(title, text, ok = 'OK', { danger = false } = {}) {
  return sheet({ title, body: h('p', {}, text), ok, okDanger: danger, describe: true }).then(v => !!v && !v.__danger);
}

// ---- dates (YYYY-MM-DD strings, local time)
export const today = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
// Local midnight of the day. The year is set as written: new Date(26, …) would read year 26 as 1926.
export function parseDay(s) {
  const [y, m, d] = String(s).split('-').map(Number), t = new Date(2000, 0, 1);
  t.setFullYear(y, (m || 1) - 1, d || 1);
  return t;
}
export function monthsSince(day, now = new Date()) {
  if (!day) return null;
  const a = parseDay(day);
  return (now.getFullYear() - a.getFullYear()) * 12 + (now.getMonth() - a.getMonth()) - (now.getDate() < a.getDate() ? 1 : 0);
}
// Whole days from the day to today, counted on the calendar (UTC day numbers from each date's year, month and day), not
// the clock: the spring clock change's 23-hour day would make Mar 1 to Mar 15 read 13. As Frostbite's food.js counts.
const dayNo = t => { const u = new Date(0); u.setUTCFullYear(t.getFullYear(), t.getMonth(), t.getDate()); return u.getTime() / 864e5; };
export function daysSince(day, now = new Date()) {
  if (!day) return null;
  return dayNo(now) - dayNo(parseDay(day));
}
export function ageText(day, now = new Date()) {
  const d = daysSince(day, now);
  if (d == null) return '';
  if (d < 1) return 'today';
  if (d < 14) return d === 1 ? '1 day' : `${d} days`;
  if (d < 61) return `${Math.round(d / 7)} wk`;
  const m = monthsSince(day, now);
  if (m < 24) return `${m} mo`;
  const y = m / 12;
  return `${y.toFixed(y < 10 && m % 12 ? 1 : 0)} yr`;
}
// How long ago, in words that read right from the first day: 'today', 'yesterday', '3 days ago', '5 wk ago', '14 mo ago'.
// (ageText alone gives 'today' under a day, so 'packed ' + ageText + ' ago' read "packed today ago".)
export function agoText(day, now = new Date()) {
  const d = daysSince(day, now);
  if (d == null) return '';
  return d < 1 ? 'today' : d === 1 ? 'yesterday' : `${ageText(day, now)} ago`;
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function dayText(day) { if (!day) return ''; const d = parseDay(day); return `${MON[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`; }
// A moment as 'Nov 27, 6:05 pm', with the year when it isn't this year ('Dec 9, 2025, 6:00 pm').
export function stampText(ms, now = new Date()) {
  const d = new Date(ms), year = d.getFullYear() === now.getFullYear() ? '' : `, ${d.getFullYear()}`;
  return `${MON[d.getMonth()]} ${d.getDate()}${year}, ${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'am' : 'pm'}`;
}

// ---- the address: #<id> is an item, #/<view> is a screen
// An address that can't be decoded (cut short or mistyped, like #%E0%A4%A) is the home page, not a blank one.
export function route(hash = location.hash) {
  let s;
  try { s = decodeURIComponent(hash.replace(/^#/, '')); } catch { return { view: 'home' }; }
  if (!s) return { view: 'home' };
  if (s.startsWith('/')) { const [view, ...rest] = s.slice(1).split('/'); return { view: view || 'home', arg: rest.join('/') }; }
  return { view: 'item', id: s.toLowerCase() };
}
export const go = h => { if (location.hash !== h) location.hash = h; else window.dispatchEvent(new HashChangeEvent('hashchange')); };

// Each app's one handler for a change of address: render(), then back to where the page was for a list (home, Build
// cards, Edit, Reports), or the top for anything else. The browser's own restore raced the app's redraw and lost it
// often (Back from a tote 40 rows down landed at the top), so it's off, and each address's place is kept here as the
// page scrolls: only while that address is the one drawn, so the old page's place isn't overwritten as the new one
// comes in.
// The keyboard's and a screen reader's place moves with it (not on the first load): to the new screen's name, or, back
// on a list, to the row of the screen just left.
const LISTS = new Set(['home', 'builds', 'owner', 'reports']);
export function onRoute(render) {
  try { history.scrollRestoration = 'manual'; } catch {}
  const places = {};
  let drawn = location.hash;
  addEventListener('scroll', () => { if (location.hash === drawn) places[drawn] = scrollY; }, { passive: true });
  addEventListener('hashchange', () => {
    render();
    const left = drawn, list = LISTS.has(route().view), app = document.getElementById('app');
    drawn = location.hash;
    scrollTo(0, list ? places[drawn] || 0 : 0);
    const row = list && left && [...(app?.querySelectorAll('a[href]') || [])].find(a => a.getAttribute('href') === left);
    if (!(row && focusOn(row))) focusOn(nameOf(app));
  });
}

// The way back to a list ('‹ All totes'): the arrow is for the eye, so a screen reader says only where it goes.
export const crumb = (href, text) => h('p', { class: 'crumb' }, h('a', { href }, h('span', { 'aria-hidden': 'true' }, '‹ '), text));

// The way out of an app's sample (?demo), beside "Sample data: nothing is kept" or in Placard's sample note.
export const sampleLink = () => h('a', { class: 'sample-out', href: './' }, 'Leave the sample');

// A link to another site, in a new tab: a screen reader hears that it opens one.
export const newTab = () => h('span', { class: 'vh' }, ' (opens in a new tab)');

export const buzz = p => { try { navigator.vibrate?.(p); } catch {} };

// The QR library (js/kit/qrcode.js, 56 KB) is loaded only by a screen that draws codes (Placard's QR stickers,
// Mothball's label), so a tenant's first tap never waits for it. loadQr() adds it to the page once and resolves when it
// has run; one that failed is tried again on the next call. It stays in the offline copy, so printing works offline.
let qrLoading = null;
export function loadQr() {
  if (window.qrcode) return Promise.resolve();
  return qrLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'js/kit/qrcode.js';
    s.onload = () => resolve();
    s.onerror = () => { s.remove(); qrLoading = null; reject(new Error('qrcode.js did not load')); };
    document.head.append(s);
  });
}

// QR code as an SVG string (after loadQr()). A screen reader hears what it opens ('QR code for
// tag.junkdrawer.works/h/water-heater'); label: null where the code's box names it already.
export function qrSvg(text, { size = 120, margin = 2, label = `QR code for ${String(text).replace(/^https?:\/\//, '')}` } = {}) {
  const q = window.qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), w = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  const named = label ? `role="img" aria-label="${String(label).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`)}"` : 'aria-hidden="true"';
  return `<svg xmlns="http://www.w3.org/2000/svg" ${named} viewBox="0 0 ${w} ${w}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${w}" height="${w}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

// Text with one entry per line, with any typed numbering or bullets taken off: "1. ", "2) ", "- ", "* ", "• ". Only
// with a space after, so a line that starts with a number keeps it ("0.5 inch", "-10°F", "2.5 m extension lead").
export const lines = text => String(text || '').split('\n').map(l => l.replace(/^\s*(?:\d+[.)]|[-*•])(?=\s)\s*/, '').trim()).filter(Boolean);
