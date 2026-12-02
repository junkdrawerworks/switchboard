// The ledger's Apps Script (ledger/Code.gs) run in Node against a pretend Google Sheet, and the apps' Ledger class
// (js/kit/ledger.js) talking to it, so the whole round trip is tested without Google.
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function fakeGoogle() {
  // What a real Sheet does with a string written into a cell under its Automatic format: one that looks like a number,
  // TRUE/FALSE or a date is stored as that ('01' becomes 1). A cell formatted as plain text ('@') keeps the string.
  const sheetValue = v => {
    if (typeof v !== 'string') return v;
    if (/^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/.test(v)) return Number(v);
    if (/^(true|false)$/i.test(v)) return /^true$/i.test(v);
    const d = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(v) || /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);
    if (d) return v.includes('-') ? new Date(+d[1], d[2] - 1, +d[3]) : new Date(+d[3], d[1] - 1, +d[2]);
    return v;
  };
  const sheets = {};
  const props = {};
  const mail = [];
  mail.quota = 100;                                   // what MailApp says is left today; mail.refuse: sendEmail throws
  const cache = {};
  const locks = [];                                   // the lock and flush calls, in order
  const makeSheet = name => {
    const data = [];
    const fmt = {}, colFmt = {};                       // number formats: by 'row:col', and whole columns ('A:A')
    const put = (r, c, x) => { data[r - 1] ||= []; data[r - 1][c - 1] = (fmt[`${r}:${c}`] ?? colFmt[c]) === '@' ? x : sheetValue(x); };
    const s = {
      name, data, fmt, colFmt,
      getName: () => name,
      getLastRow: () => data.length,
      getMaxRows: () => Math.max(1000, data.length),
      getRange: (r, c, nr = 1, nc = 1) => {
        if (typeof r === 'string') { // 'A1:B5', 'B3' or a whole column 'A:A'
          const col = /^([A-Z]):\1$/.exec(r);
          if (col) return { setNumberFormat(f) { colFmt[col[1].charCodeAt(0) - 64] = f; return this; } };
          const m = /^([A-Z])(\d+)(?::([A-Z])(\d+))?$/.exec(r);
          const c0 = m[1].charCodeAt(0) - 64, r0 = +m[2];
          return s.getRange(r0, c0, m[4] ? +m[4] - r0 + 1 : 1, m[3] ? m[3].charCodeAt(0) - 64 - c0 + 1 : 1);
        }
        return {
          setValues: v => { v.forEach((row, i) => row.forEach((x, j) => put(r + i, c + j, x))); return { setFontWeight() {} }; },
          getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (data[r - 1 + i] || [])[c - 1 + j] ?? '')),
          getValue: () => (data[r - 1] || [])[c - 1] ?? '',
          setNumberFormat(f) { for (let i = 0; i < nr; i++) for (let j = 0; j < nc; j++) fmt[`${r + i}:${c + j}`] = f; return this; },
          setFontWeight() { return this; }, setWrap() { return this; },
          getSheet: () => s, getRow: () => r, getLastRow: () => r + nr - 1, getColumn: () => c, getLastColumn: () => c + nc - 1,
        };
      },
      appendRow: row => { const r = data.length + 1; row.forEach((x, j) => put(r, j + 1, x)); },
      setFrozenRows() {}, setColumnWidth() {},
    };
    return s;
  };
  const ui = { menus: [] };                           // the sheet's menus (onOpen), and its toasts
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet(n)),
    getSheets: () => Object.values(sheets),
    toast: (msg, title) => { ui.toasts = [...(ui.toasts || []), [title, msg]]; },
  };
  let uuid = 0;
  const g = {
    SpreadsheetApp: { getActive: () => ss, flush: () => { locks.push('flush'); },
      getUi: () => ({ createMenu: name => { const m = { name, items: [] }; return { addItem(label, fn) { m.items.push([label, fn]); return this; }, addToUi() { ui.menus.push(m); } }; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; } }) },
    LockService: { getScriptLock: () => ({ waitLock() { locks.push('lock'); }, releaseLock() { locks.push('release'); } }) },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; } }) },
    MailApp: { sendEmail: (...a) => { if (mail.refuse) throw new Error('Service invoked too many times for one day: email.');
      if (mail.noReplyTo && a[3]?.replyTo) throw new Error('Invalid argument: replyTo'); mail.quota--; mail.push(a); },
      getRemainingDailyQuota: () => mail.quota },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getScriptTimeZone: () => mail.tz || 'America/New_York' },
    Utilities: { getUuid: () => `0000000${++uuid}-aaaa-bbbb-cccc-dddddddddddd`.slice(-36),
      // Google's formatDate with the few SimpleDateFormat letters the script uses, in the time zone it's given
      formatDate: (d, tz, f) => {
        const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true })
          .formatToParts(d).map(x => [x.type, x.value]));
        return f.replace(/EEE|MMM|yyyy|mm|d|h|a/g, k => ({ EEE: p.weekday, MMM: p.month, yyyy: p.year, mm: p.minute, d: p.day, h: p.hour, a: p.dayPeriod })[k]);
      } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ text: t, setMimeType() { return this; } }) },
    Logger: { log() {} },
    console, JSON, Date, Math, Object, Array, String, Number,
  };
  vm.createContext(g);
  vm.runInContext(readFileSync(new URL('../ledger/Code.gs', import.meta.url), 'utf8'), g);
  return { g, sheets, props, mail, cache, locks, ui };
}

const post = (g, body) => JSON.parse(g.doPost({ postData: { contents: JSON.stringify(body) } }).text);
// The pretend Google's clock moved on a millisecond at each look, so two writes in one test never share a time.
const ticking = g => { const RealDate = Date; let t = RealDate.now(); g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return ++t; } }; };
const get = (g, q) => JSON.parse(g.doGet({ parameter: q }).text);

test('setup writes a key on the About tab, and ping works with and without it', () => {
  const { g, sheets, props } = fakeGoogle();
  g.setup();
  assert.equal(props.KEY.length, 40);
  assert.equal(sheets.About.data[1][1], props.KEY);
  assert.equal(get(g, {}).app, 'switchboard-ledger');
  assert.equal(post(g, { op: 'ping', key: 'nope' }).error, 'bad key');
  assert.equal(post(g, { op: 'ping', key: props.KEY }).ok, true);
});

test('setup run again keeps the addresses reports go to, and says more than one can go there', () => {
  const { g, props, sheets, mail } = fakeGoogle();
  g.setup();
  assert.deepEqual(sheets.About.data[2], ['Reports go to (more than one: separate with commas)', 'owner@example.com']);
  sheets.About.data[2][1] = 'owner@example.com, manager@example.com';
  const key = props.KEY;
  g.setup();                                                       // the guide's fail rows say to run it again
  assert.equal(sheets.About.data[2][1], 'owner@example.com, manager@example.com', 'setup put back only the owner');
  assert.equal(props.KEY, key);
  post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'Drip' } });
  assert.equal(mail[0][0], 'owner@example.com, manager@example.com');
  // emptied, or something that isn't an address: the owner's again
  sheets.About.data[2][1] = 'nobody';
  g.setup();
  assert.equal(sheets.About.data[2][1], 'owner@example.com');
});

test('a list of a tab that isn\'t in the sheet (deleted or renamed by hand) says so', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  assert.deepEqual(post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 }).none, true);
  post(g, { key, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin' } });
  const l = post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 });
  assert.deepEqual([l.none, l.docs.length], [undefined, 1]);
  // a tab emptied but still there is a real empty list
  sheets['larder.items'].data.splice(1);
  assert.deepEqual([post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 }).none, post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 }).docs.length], [undefined, 0]);
});

test('put, list since, replace, delete and batch', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  assert.equal(post(g, { key, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin', g: 40 } }).ok, true);
  let l = post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 });
  assert.deepEqual(l.docs.map(d => [d.id, d.name]), [['cumin', 'Cumin']]);
  const since = l.time;
  post(g, { key, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin, ground', g: 35 } });
  l = post(g, { key, op: 'list', app: 'larder', coll: 'items', since: since - 1 });
  assert.equal(l.docs.length, 1); assert.equal(l.docs[0].name, 'Cumin, ground');
  post(g, { key, op: 'batch', ops: [
    { op: 'put', app: 'larder', coll: 'items', id: 'paprika', doc: { name: 'Paprika' } },
    { op: 'del', app: 'larder', coll: 'items', id: 'cumin' },
    { op: 'add', app: 'larder', coll: 'queue', doc: { text: 'Cumin', synced: false } },
  ] });
  l = post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 });
  assert.deepEqual(l.docs.map(d => [d.id, !!d._deleted]).sort(), [['cumin', true], ['paprika', false]]);
  const q = post(g, { key, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } });
  assert.equal(q.docs.length, 1); assert.equal(q.docs[0].text, 'Cumin');
  assert.equal(post(g, { key, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: true } }).docs.length, 0);
  assert.match(post(g, { key, op: 'put', app: 'Bad Name', coll: 'x', id: 'a', doc: {} }).error, /bad app/);
});

test('a batch reads each tab\'s ids once, not once a write, and still keeps one row a record', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin' } });
  post(g, { key, op: 'put', app: 'larder', coll: 'weighs', id: 'cumin', doc: { item: 'cumin', gross: 210.4 } });
  v10Totes(g);                                                     // tote 01 as 1.0 left it: the number 1
  const reads = {};
  for (const n of ['larder.items', 'larder.weighs', 'mothball.totes']) {
    const s = sheets[n], range = s.getRange;
    s.getRange = (r, c, nr = 1, nc = 1) => {
      const x = range(r, c, nr, nc);
      if (r === 2 && c === 1 && nc === 1) { const values = x.getValues; x.getValues = () => { reads[n] = (reads[n] || 0) + 1; return values(); }; }
      return x;
    };
  }
  const ops = [];
  for (let i = 0; i < 2; i++) for (const id of ['a', 'b', 'c', 'd', 'e']) ops.push({ op: 'put', app: 'larder', coll: 'items', id, doc: { name: id + i } });
  ops.push({ op: 'del', app: 'larder', coll: 'items', id: 'c' }, { op: 'add', app: 'larder', coll: 'items', doc: { name: 'Added' } });
  for (const id of ['cumin', 'sage', 'cumin']) ops.push({ op: 'put', app: 'larder', coll: 'weighs', id, doc: { item: id, gross: 200 + ops.length } });
  ops.push({ op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Lights' } }, { op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Lights and wreaths' } });
  const res = post(g, { key, op: 'batch', ops }), added = res.results[11].id;
  assert.equal(res.ok, true);
  assert.deepEqual(reads, { 'larder.items': 1, 'larder.weighs': 1, 'mothball.totes': 1 }, 'a tab\'s ids were read for each write in the batch');
  // what the sheet holds is what it held when every write read the column afresh
  const ids = n => sheets[n].data.slice(1).map(r => r[0]);
  assert.deepEqual(ids('larder.items'), ['cumin', 'a', 'b', 'c', 'd', 'e', added], 'a record written twice in one batch got two rows');
  assert.deepEqual(ids('larder.weighs'), ['cumin', 'sage'], 'a jar weighed twice in one batch got two rows');
  assert.deepEqual(ids('mothball.totes'), ['01', 2, '1'], '1.0\'s tote 1: written back as 01 once, with one deleted "1" for the phones');
  const docs = post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 }).docs;
  assert.deepEqual(docs.map(d => [d.id, d.name ?? null, !!d._deleted]), [['cumin', 'Cumin', false], ['a', 'a1', false], ['b', 'b1', false], ['c', 'c1', true], ['d', 'd1', false], ['e', 'e1', false], [added, 'Added', false]]);
  assert.equal(post(g, { key, op: 'get', app: 'larder', coll: 'weighs', id: 'cumin' }).doc.gross, 214, 'the jar\'s newest weighing');
  assert.equal(post(g, { key, op: 'get', app: 'mothball', coll: 'totes', id: '01' }).doc.name, 'Lights and wreaths');
});

test('tote and pack numbers stay text: 01 is saved twice as one row and lists back as 01', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Lights' } });
  post(g, { key, op: 'batch', ops: [{ op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Lights and wreaths' } }] });
  post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id: '2026-12-01', doc: { name: 'A date-shaped id' } });
  assert.deepEqual(sheets['mothball.totes'].data.slice(1).map(r => r[0]), ['01', '2026-12-01'], 'one row for 01, kept as text');
  const docs = post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 }).docs;
  assert.deepEqual(docs.map(d => [d.id, d.name]), [['01', 'Lights and wreaths'], ['2026-12-01', 'A date-shaped id']]);
  assert.equal(post(g, { key, op: 'get', app: 'mothball', coll: 'totes', id: '01' }).doc.name, 'Lights and wreaths');
  // a tab made by the first version of the script, with no column format: each row it writes is made text first
  const old = g.SpreadsheetApp.getActive().insertSheet('packrat.packs');
  old.appendRow(['id', 'updated', 'deleted', 'json']);
  post(g, { key, op: 'put', app: 'packrat', coll: 'packs', id: '07', doc: { label: '5.0 Ah' } });
  post(g, { key, op: 'put', app: 'packrat', coll: 'packs', id: '07', doc: { label: '5.0 Ah #2' } });
  assert.deepEqual(old.data.slice(1).map(r => r[0]), ['07']);
  // a report's made-up id can be all digits too
  const rep = post(g, { key, op: 'add', app: 'placard', coll: 'reports', doc: { text: 'x' } });
  assert.match(rep.id, /^\d+$/, 'the pretend Google makes all-digit ids');
  assert.equal(sheets['placard.reports'].data[1][0], rep.id);
  assert.equal(post(g, { key, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs[0].id, rep.id);
});

// Version 1.0 made tabs with no text format and wrote ids as they came, so the Sheet kept the tote number 01 as 1.
function v10Totes(g, name = 'mothball.totes', rows = [['01', 1000, false, '{"name":"Lights"}'], ['02', 1000, false, '{"name":"Wreaths"}']]) {
  const s = g.SpreadsheetApp.getActive().insertSheet(name);
  s.appendRow(['id', 'updated', 'deleted', 'json']);
  for (const r of rows) s.appendRow(r);
  return s;
}

test('a tote saved as 01 by version 1.0 of the script (stored as the number 1) is the same record once 1.1 is pasted', async () => {
  const { g, props, open } = await world();
  const key = props.KEY;
  const v10 = v10Totes(g);
  assert.deepEqual(v10.data.slice(1).map(r => r[0]), [1, 2], 'the pretend Sheet should store them as numbers, as a real one does');
  // 1.1 pasted over it; tote 01 saved again from a phone: the same row, now the text 01
  const phone = open('mothball');
  await phone.sync(['totes']);
  phone.put('totes', { id: '01', name: 'Lights and wreaths' });
  await phone.sync(['totes']);
  const live = v10.data.slice(1).filter(r => r[2] !== true);
  assert.deepEqual(live.map(r => r[0]), ['01', '02'], 'tote 01 is in the sheet twice (the 1.0 row and a new one)');
  assert.equal(JSON.parse(live[0][3]).name, 'Lights and wreaths');
  assert.deepEqual(post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 }).docs.filter(d => !d._deleted).map(d => d.id), ['01', '02']);
  assert.deepEqual(phone.docs('totes').map(d => d.id).sort(), ['01', '02']);
  // a pack written before anything lists its tab: the same
  const packs = v10Totes(g, 'packrat.packs', [['03', 1000, false, '{"label":"4.0 Ah"}']]);
  post(g, { key, op: 'put', app: 'packrat', coll: 'packs', id: '03', doc: { label: '4.0 Ah #3' } });
  assert.deepEqual(packs.data.slice(1).map(r => [r[0], r[2]]), [['03', false], ['3', true]]);
  // an id that's really "1" (not a v1.0 01) gets its own row, and leaves 01 alone
  post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id: '1', doc: { name: 'One' } });
  assert.equal(post(g, { key, op: 'get', app: 'mothball', coll: 'totes', id: '01' }).doc.name, 'Lights and wreaths');
  assert.equal(post(g, { key, op: 'get', app: 'mothball', coll: 'totes', id: '1' }).doc.name, 'One');
});

test('a 1.0 tote or pack row stored as the number 1 lists as 01, so no device offers to set up tote 01 over it', async t => {
  const { g, props, open, locks } = await world();
  const key = props.KEY;
  const v10 = v10Totes(g, 'mothball.totes', [['01', 1000, false, '{"name":"Lights"}'], ['12', 1000, false, '{"name":"Garlands"}']]);
  const packs = v10Totes(g, 'packrat.packs', [['07', 1000, false, '{"label":"5.0 Ah"}']]);
  const items = v10Totes(g, 'larder.items', [['1', 1000, false, '{"name":"One"}']]);
  // a phone that synced under 1.0 listed the number row as "1"; it made tote 01 itself, so its copy has both
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const phone = open('mothball');
  const v10list = { ok: true, time: Date.now(), docs: [{ id: '1', name: 'Lights', _updated: 1000 }, { id: '12', name: 'Garlands', _updated: 1000 }] };
  phone.call = async b => (b.op === 'list' && b.coll === 'totes' ? structuredClone(v10list) : post(g, { ...b, key }));
  await phone.sync(['totes']);
  phone.m('totes').docs['01'] = { id: '01', name: 'Lights', _updated: 900 }; phone.save('totes');
  delete phone.call;
  // a laptop connected once 1.1 is pasted lists the whole tab: tote 01 is there under its own number, and "1" is gone
  const laptop = post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 }).docs;
  assert.ok(laptop.some(d => d.id === '01' && d.name === 'Lights' && !d._deleted), 'the laptop sees no tote 01, so its sticker page offers Set up tote 01');
  assert.deepEqual(laptop.filter(d => !d._deleted).map(d => [d.id, d.name]), [['01', 'Lights'], ['12', 'Garlands']]);
  // the phone's next sync (not a whole one) brings 01 and drops the "1" it listed, as the row changed when it was mended
  await phone.sync(['totes']);
  assert.deepEqual(phone.docs('totes').map(d => [d.id, d.name]).sort(), [['01', 'Lights'], ['12', 'Garlands']]);
  // the next day's whole list keeps 01 on the phone that made it
  t.mock.timers.tick(25 * 3600e3);
  await phone.sync(['totes']);
  assert.deepEqual(phone.docs('totes').map(d => d.id).sort(), ['01', '12']);
  // in the sheet: one row for 01, now text, and a deleted "1" for the phones that listed it; 12 as it was; packs too;
  // other tabs' numbers are left
  assert.deepEqual(v10.data.slice(1).map(r => [r[0], r[2]]), [['01', false], [12, false], ['1', true]]);
  assert.deepEqual(post(g, { key, op: 'list', app: 'packrat', coll: 'packs', since: 0 }).docs.map(d => [d.id, !!d._deleted]), [['07', false], ['7', true]]);
  assert.equal(post(g, { key, op: 'get', app: 'packrat', coll: 'packs', id: '07' }).doc.label, '5.0 Ah');
  assert.deepEqual(post(g, { key, op: 'list', app: 'larder', coll: 'items', since: 0 }).docs.map(d => d.id), ['1']);
  assert.equal(items.data[1][0], 1);
  // mended once: later lists take no lock
  locks.length = 0;
  for (let i = 0; i < 3; i++) post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 });
  assert.deepEqual(locks, [], 'every list of totes waits for the lock');
  assert.ok(packs.data.length >= 2);
});

test('a phone that only listed "1" under 1.0 gets 01 on its next ordinary sync once another device lists the tab', async t => {
  const { g, props, open } = await world();
  const key = props.KEY;
  v10Totes(g, 'mothball.totes', [[1, 1000, false, '{"name":"Lights"}'], [12, 1000, false, '{"name":"Garlands"}']]);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const phone = open('mothball');
  // the phone's list came from 1.0, before the paste: tote 01 as "1"
  const v10list = { ok: true, time: Date.now(), docs: [{ id: '1', name: 'Lights', _updated: 1000 }, { id: '12', name: 'Garlands', _updated: 1000 }] };
  phone.call = async b => (b.op === 'list' && b.coll === 'totes' ? structuredClone(v10list) : post(g, { ...b, key }));
  await phone.sync(['totes']);
  delete phone.call;
  // 1.1 pasted; the laptop lists the tab, which mends the row, then the phone's next sync is an ordinary one (since)
  t.mock.timers.tick(60e3);
  post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 });
  t.mock.timers.tick(60e3);
  await phone.sync(['totes']);
  assert.deepEqual(phone.docs('totes').map(d => d.id).sort(), ['01', '12'], 'no tote 01 until the whole list a day later: its sticker page offers Set up tote 01');
});

test('Switchboard asks for the same script version as ledger/Code.gs is', () => {
  const version = /const VERSION = '([\d.]+)'/.exec(readFileSync(new URL('../ledger/Code.gs', import.meta.url), 'utf8'))?.[1];
  const want = /const WANT = '([\d.]+)'/.exec(readFileSync(new URL('../js/app.js', import.meta.url), 'utf8'))?.[1];
  assert.ok(version && want);
  assert.equal(want, version, 'js/app.js WANT and ledger/Code.gs VERSION differ: Switchboard would call the new script old, or the old one fine');
});

test('only Placard\'s site is public, and public reports are kept, limited and emailed', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'site', doc: { title: 'House manual' } });
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: 'x', doc: { name: 'secret' } });
  assert.equal(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs[0].title, 'House manual');
  assert.equal(get(g, { op: 'pub', app: 'larder', coll: 'items' }).error, 'not public');
  assert.equal(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { system: 'water-heater', text: 'Drip under the tank', name: 'Pat' } }).ok, true);
  assert.equal(mail.length, 1); assert.match(mail[0][2], /^System: general \(sticker h\/water-heater, which has no page in the manual\)$/m);
  assert.equal(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'spam', website: 'x' } }).ok, true);
  assert.equal(mail.length, 1, 'the robot field is dropped');
  assert.equal(post(g, { op: 'report', app: 'larder', coll: 'items', doc: { text: 'x' } }).error, 'not public');
  for (let i = 0; i < 40; i++) post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'n' + i } });
  assert.match(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'one more' } }).error, /too many/);
  const reps = post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs;
  assert.equal(reps.length, 30);
});

test('the tenants\' pages (pub) leave out when each sticker was written or locked, and when a page last changed', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater', where: 'Basement', tagged: '2026-11-20', locked: '2026-11-21', order: 2 } });
  const [page] = get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs;
  assert.deepEqual(page, { id: 'water-heater', name: 'Water heater', where: 'Basement', order: 2 });
  // the owner's own list keeps them
  const own = post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'site', since: 0 }).docs[0];
  assert.deepEqual([own.tagged, own.locked, own._updated > 0], ['2026-11-20', '2026-11-21', true]);
});

test('the tenants\' pages (pub) leave out the spare sticker\'s days too, and the owner\'s list keeps them', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'water-shutoff', doc: { name: 'Main water shutoff', emergency: true, tagged: '2026-11-20', locked: '2026-11-20', spare: '2026-11-22', spareLocked: '2026-11-23' } });
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'house', doc: { title: 'House manual', tagged: '2026-11-20', spare: '2026-11-22', spareLocked: null } });
  const docs = get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs;
  assert.deepEqual(docs.find(d => d.id === 'water-shutoff'), { id: 'water-shutoff', name: 'Main water shutoff', emergency: true }, 'a tenant\'s phone got the spare\'s days');
  assert.deepEqual(docs.find(d => d.id === 'house'), { id: 'house', title: 'House manual' });
  const own = post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'site', since: 0 }).docs.find(d => d.id === 'water-shutoff');
  assert.deepEqual([own.spare, own.spareLocked], ['2026-11-22', '2026-11-23']);
});

test('only a real report counts towards the hour', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  // empty ones (a robot, or a form sent blank) are turned down without using up the hour
  for (let i = 0; i < 40; i++) assert.equal(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: '', name: 'x' } }).error, 'empty report');
  for (let i = 0; i < 5; i++) post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: '  ', website: 'spam.example' } });
  const r = post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'Water under the tank' } });
  assert.equal(r.ok, true, 'a real report after 40 empty ones: ' + r.error);
  assert.equal(post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs.length, 1);
});

test('a report over the hour\'s 30 is turned down without waiting for the lock every save needs', () => {
  const { g, locks } = fakeGoogle();
  g.setup();
  const RealDate = Date, T = RealDate.UTC(2026, 10, 27, 10);   // one hour's reports, whatever the hour the test runs
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
  const send = text => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text } });
  for (let i = 0; i < 30; i++) assert.equal(send('n' + i).ok, true);
  locks.length = 0;
  for (let i = 0; i < 40; i++) assert.match(send('more ' + i).error, /too many/);
  assert.deepEqual(locks, [], 'a report over the cap took the script lock');
});

test('a report\'s email names its page by the page\'s own name, never the name the report carried', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater', kind: 'water' } });
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'old-boiler', doc: { name: 'Old boiler' } });
  post(g, { key, op: 'del', app: 'placard', coll: 'site', id: 'old-boiler' });
  const send = doc => post(g, { op: 'report', app: 'placard', coll: 'reports', doc });
  const line = (m, k) => m[2].split('\n').find(l => l.startsWith(k + ': '));
  // anyone can post one: a made-up name and kind reach neither the subject nor the System line
  send({ system: 'water-heater', systemName: 'URGENT: wire $500 to fix it', kind: 'Pay now', text: 'Drip under the tank' });
  assert.equal(mail[0][1], 'House manual: note — Water heater');
  assert.equal(line(mail[0], 'System'), 'System: Water heater');
  send({ system: 'water-heater', systemName: 'Water heater', kind: 'Service visit', text: 'Flushed the tank' });
  assert.equal(mail[1][1], 'House manual: Service visit — Water heater');
  // the front page, a deleted page and a sticker with no page are general; the sticker's id is said, if it is one
  send({ system: '', kind: 'Problem', text: 'Porch light out' });
  send({ system: 'old-boiler', systemName: 'Old boiler', kind: 'Problem', text: 'It is making a noise' });
  send({ system: 'Click http://example.com', systemName: 'x', kind: 'Question', text: 'Hello' });
  assert.deepEqual(mail.slice(2).map(m => [m[1], line(m, 'System')]), [
    ['House manual: Problem — general', 'System: general'],
    ['House manual: Problem — general', 'System: general (sticker h/old-boiler, which has no page in the manual)'],
    ['House manual: Question — general', 'System: general']]);
  // and what's kept for the Reports screen is the page's own name too
  const kept = post(g, { key, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs;
  assert.deepEqual(kept.map(r => r.systemName || ''), ['Water heater', 'Water heater', '', '', '']);
  assert.equal(kept[0].system, 'water-heater');
});

test('a report\'s email says when in the script\'s own time zone, links to the Reports screen, and Reply goes to an email left in it', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  mail.tz = 'America/Los_Angeles';
  const RealDate = Date, T = RealDate.UTC(2026, 10, 27, 10, 19);
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [T])); } static now() { return T; } };
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'well-pump', doc: { name: 'Well pump' } });
  const send = doc => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { system: 'well-pump', kind: 'Problem', ...doc } });
  send({ text: 'No water pressure', name: 'Pat', contact: 'pat@example.com' });
  send({ text: 'Pump clicking', name: 'Sam', contact: '555-0177' });
  send({ text: 'Pump humming', contact: 'pat@example.com, other@example.com' });
  assert.deepEqual(mail[0][2].split('\n'), ['No water pressure', '', 'From: Pat pat@example.com', 'System: Well pump', 'At: Fri, Nov 27, 2026, 2:19 AM',
    'All reports: https://placard.junkdrawer.works/#/reports']);
  assert.deepEqual({ ...mail[0][3] }, { replyTo: 'pat@example.com' });
  assert.deepEqual({ ...mail[1][3] }, {}, 'a phone number as Reply-To');
  assert.deepEqual({ ...mail[2][3] }, {}, 'two addresses typed by a visitor as Reply-To');
  // an address Google won't take as the Reply-To: the email goes without one, the address still in it
  mail.noReplyTo = true;
  assert.equal(send({ text: 'Pump off', name: 'Pat', contact: 'pat@example.c0m' }).emailed, true, 'a Reply-To Google turned down lost the email');
  assert.deepEqual([mail.length, { ...mail[3][3] }, mail[3][2].split('\n')[2]], [4, {}, 'From: Pat pat@example.c0m']);
  // kept in UTC for the Reports screen, which shows it in the phone's own time
  assert.equal(post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs[0].at, '2026-11-27T10:19:00.000Z');
});

test('the same report from the same page twice in an hour is kept once more but not emailed again, and the page is told when it went', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  const RealDate = Date;
  let t = RealDate.UTC(2026, 10, 27, 7, 19);
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } };
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater' } });
  const send = (text, system = 'water-heater') => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { system, text, kind: 'Problem' } });
  assert.deepEqual(send('No hot water since this morning'), { ok: true, emailed: true });
  t += 20 * 60000;
  assert.deepEqual(send('  no hot water   since this morning '), { ok: true, emailed: false, repeat: true, firstAt: '2026-11-27T07:19:00.000Z', firstEmailed: true });
  assert.equal(mail.length, 1, 'the same report was emailed twice');
  // another page, other words, or after the hour: emailed
  assert.equal(send('No hot water since this morning', 'well-pump').emailed, true);
  assert.equal(send('No hot water at all now').emailed, true);
  t += 45 * 60000;
  assert.deepEqual(send('No hot water since this morning'), { ok: true, emailed: true });
  assert.equal(mail.length, 4);
  const kept = post(g, { key, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs;
  assert.deepEqual(kept.map(r => !!r.repeat), [false, true, false, false, false], 'every report is kept, the repeat marked');
});

test('a repeat of a report that was only kept, never emailed, says so, so the page can tell the tenant to call', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  const RealDate = Date;
  let t = RealDate.UTC(2026, 10, 27, 7, 19);
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } };
  const later = () => { t += 5 * 60000; };
  const send = text => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { system: 'water-heater', text, kind: 'Problem' } });
  // Google has nothing left today: the first is kept, not emailed, and the second says so
  mail.quota = 0;
  assert.deepEqual(send('No hot water'), { ok: true, emailed: false });
  mail.quota = 100; later();
  assert.deepEqual(send('No hot water'), { ok: true, emailed: false, repeat: true, firstAt: '2026-11-27T07:19:00.000Z', firstEmailed: false });
  // Google turned the send itself down: the same
  mail.refuse = true;
  assert.deepEqual(send('The tank drips'), { ok: true, emailed: false });
  mail.refuse = false; later();
  assert.equal(send('The tank drips').firstEmailed, false, 'a send Google turned down counted as emailed');
  // today's 20 emails used up: the same
  props.MAILED = '2026-11-27 20';
  assert.equal(send('Breaker 21 tripped').emailed, false);
  later();
  assert.equal(send('Breaker 21 tripped').firstEmailed, false, 'a report over the day\'s cap counted as emailed');
  // emailed: the repeat says so
  props.MAILED = '';
  assert.equal(send('The pan is wet').emailed, true); later();
  assert.equal(send('The pan is wet').firstEmailed, true);
  assert.equal(mail.length, 1);
  // a report kept before reports said either way was emailed if it could be
  post(g, { key: props.KEY, op: 'add', app: 'placard', coll: 'reports', doc: { system: 'water-heater', text: 'Odd smell', kind: 'Problem', at: new RealDate(t).toISOString(), status: 'new' } });
  later();
  assert.equal(send('Odd smell').firstEmailed, true);
  const kept = post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs;
  assert.deepEqual(kept.filter(r => !r.repeat).map(r => [r.text, r.emailed]),
    [['No hot water', false], ['The tank drips', false], ['Breaker 21 tripped', false], ['The pan is wet', true], ['Odd smell', undefined]], 'what each kept report says about its email');
});

test('a repeat report doesn\'t use up one of the day\'s emails, and a handled report\'s words can be sent again', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  const RealDate = Date;
  let t = RealDate.UTC(2026, 10, 27, 7, 19);
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [t])); } static now() { return t; } };
  const send = text => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { system: 'well-pump', text, kind: 'Problem' } });
  send('No water');
  for (let i = 0; i < 10; i++) { t += 60e3; send('No water'); }
  assert.equal(props.MAILED.split(' ')[1], '1', 'each repeat took one of the day\'s 20 emails');
  const rows = post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs;
  for (const r of rows) post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'reports', id: r.id, doc: { ...r, status: 'handled' } });
  t += 60e3;
  assert.equal(send('No water').emailed, true, 'a report handled since was counted as the first');
});

test('a report says whether the email went: at most 20 a day, never past Google\'s quota, and kept either way', () => {
  const { g, props, mail } = fakeGoogle();
  g.setup();
  const RealDate = Date, d = new RealDate();
  // the pretend Google's clock, moved on a day below; it starts at 10:00 UTC today, so the two hours of reports stay in
  // one day (the day's cap counts UTC days: run after 23:00 UTC, the hour's shift crossed into the next one)
  let shift = RealDate.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10) - RealDate.now();
  g.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [RealDate.now() + shift])); } static now() { return RealDate.now() + shift; } };
  let n = 0;   // each its own words: the same words again within the hour aren't emailed twice
  const send = (text = 'Drip ' + ++n) => post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text } });
  const kept = () => post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs.length;
  assert.deepEqual(send(), { ok: true, emailed: true });
  assert.equal(mail.length, 1);
  // Google has nothing left today (other scripts used it): kept, not emailed, and nothing thrown
  mail.quota = 0;
  assert.deepEqual(send(), { ok: true, emailed: false });
  assert.equal(mail.length, 1); assert.equal(kept(), 2);
  // Google refuses the send itself
  mail.quota = 100; mail.refuse = true;
  assert.deepEqual(send(), { ok: true, emailed: false });
  mail.refuse = false;
  // the day's own cap: 20 tries at an email a day (the two above count), then kept without one
  const answers = [];
  for (let i = 0; i < 25; i++) { if (i === 10) shift += 3600 * 1000; answers.push(send('n' + i).emailed); } // over two hours: under 30 an hour
  assert.equal(answers.filter(Boolean).length, 17, 'emails sent on the first day');
  assert.deepEqual(answers.slice(17), Array(8).fill(false));
  assert.equal(mail.length, 18); assert.equal(kept(), 28);
  // the next day there are emails again
  shift += 24 * 3600 * 1000;
  assert.deepEqual(send('next day'), { ok: true, emailed: true });
  assert.equal(mail.length, 19);
});

test('by GET the ledger answers only ping and pub; anything else says to use POST', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'house', doc: { title: 'House manual' } });
  assert.equal(get(g, {}).app, 'switchboard-ledger');
  assert.equal(get(g, { op: 'ping', key }).ok, true);
  assert.equal(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs[0].title, 'House manual');
  for (const q of [{ op: 'put', app: 'larder', coll: 'items', id: 'x', doc: '{"name":"x"}', key }, { op: 'list', app: 'larder', coll: 'items', key },
    { op: 'del', app: 'placard', coll: 'site', id: 'house', key }, { op: 'report', app: 'placard', coll: 'reports', text: 'x' }])
    assert.deepEqual(get(g, q), { ok: false, error: 'use POST' }, q.op);
  assert.equal(sheets['larder.items'], undefined, 'a GET wrote a record');
  assert.equal(post(g, { key, op: 'get', app: 'placard', coll: 'site', id: 'house' }).doc._deleted, undefined);
});

test('the apps\' Ledger class syncs through it, keeps an outbox while offline, and sends it later', async () => {
  globalThis.localStorage = { s: {}, getItem(k) { return this.s[k] ?? null; }, setItem(k, v) { this.s[k] = String(v); }, removeItem(k) { delete this.s[k]; } };
  const { Ledger } = await import('../js/kit/ledger.js');
  const { g, props } = fakeGoogle();
  g.setup();
  let up = true;
  const fetchImpl = async (url, o) => {
    if (!up) throw new Error('offline');
    return { ok: true, json: async () => post(g, JSON.parse(o.body)) };
  };
  const a = new Ledger('frostbite', { fetchImpl });
  a.setConfig('https://script.google.com/macros/s/X/exec', props.KEY);
  a.put('items', { id: 'i1', name: 'Chicken thighs', zone: 'z1' });
  await a.flush();
  assert.equal(a.pending, 0);
  const b = new Ledger('frostbite-b', { fetchImpl });
  b.app = 'frostbite';
  b.setConfig('https://script.google.com/macros/s/X/exec', props.KEY);
  await b.sync(['items']);
  assert.equal(b.doc('items', 'i1').name, 'Chicken thighs');
  up = false;
  a.put('items', { id: 'i2', name: 'Peas' });
  a.del('items', 'i1');
  await a.flush();
  assert.equal(a.state, 'offline'); assert.equal(a.pending, 2);
  up = true;
  await a.sync(['items']);
  assert.equal(a.pending, 0);
  await b.sync(['items']);
  assert.equal(b.doc('items', 'i1'), null);
  assert.equal(b.doc('items', 'i2').name, 'Peas');
});

// ---- Invariants the ledger lab (full treatment, round 1) found broken. Each is the shortest sequence that breaks
// it, against the pretend Sheet. Marked todo until the fix lands; drop the todo with the fix.
const opened = [];                                  // every Ledger a test opens is stopped after it (its retry timer)
afterEach(() => { for (const l of opened.splice(0)) l.stop(); });
const store = () => ({ s: {}, getItem(k) { return this.s[k] ?? null; }, setItem(k, v) { this.s[k] = String(v); }, removeItem(k) { delete this.s[k]; },
  get length() { return Object.keys(this.s).length; }, key(i) { return Object.keys(this.s)[i] ?? null; } });
const URL_ = 'https://script.google.com/macros/s/X/exec';
async function world() {
  globalThis.localStorage = store();
  const { Ledger } = await import('../js/kit/ledger.js');
  const { g, props, sheets, locks, mail, cache, ui } = fakeGoogle();
  g.setup();
  const net = { up: true, hold: null, hang: false, calls: 0, fail: null };
  // hold(body) may return a promise: the request is applied when it resolves, then answered. hang: Google takes the
  // request and never answers (only the page's own timeout ends it).
  const fetchImpl = async (url, o) => {
    net.calls++;
    if (!net.up || net.fail?.(JSON.parse(o.body))) throw new TypeError('Failed to fetch');
    if (net.hang) return new Promise((res, rej) => o.signal?.addEventListener('abort', () => rej(new DOMException('The operation was aborted.', 'AbortError'))));
    const body = JSON.parse(o.body);
    const early = net.hold ? await net.hold(body) : null;
    const text = typeof early === 'string' ? early : JSON.stringify(post(g, body));
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  const open = (app = 'frostbite') => { const l = new Ledger(app, { fetchImpl }); opened.push(l); if (!l.connected) l.setConfig(URL_, props.KEY); return l; };
  const sheet = (app, coll) => Object.fromEntries(post(g, { key: props.KEY, op: 'list', app, coll, since: 0 }).docs.map(d => [d.id, d]));
  return { g, props, sheets, locks, mail, cache, ui, net, open, sheet, Ledger };
}
const tick = () => new Promise(r => setImmediate(r));

test('a save made offline goes out by itself once the signal is back', async t => {
  const { net, open, sheet } = await world();
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const a = open();
  net.up = false;
  a.put('items', { id: 'peas', name: 'Peas' });
  await a.flush();
  t.mock.timers.tick(400); await tick();
  net.up = true;
  globalThis.dispatchEvent?.(new Event('online'));
  for (let i = 0; i < 120; i++) { t.mock.timers.tick(1000); await tick(); }
  assert.equal(a.pending, 0);
  assert.ok(sheet('frostbite', 'items').peas);
});

test('the retries back off, and stop once nothing is waiting', async t => {
  const { net, open } = await world();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = open();
  net.up = false;
  a.put('items', { id: 'peas', name: 'Peas' });
  t.mock.timers.tick(400); await tick(); await tick();
  const at = [];
  for (let s = 1; s <= 600; s++) { const n = net.calls; t.mock.timers.tick(1000); await tick(); await tick(); if (net.calls > n) at.push(s); }
  assert.deepEqual(at.slice(0, 7), [5, 20, 50, 110, 230, 350, 470], 'tries 5 s, 15 s, 30 s, a minute, then every two minutes');
  net.up = true;
  t.mock.timers.tick(120000); await tick(); await tick(); await tick();
  assert.equal(a.pending, 0);
  const n = net.calls;
  for (let s = 0; s < 600; s++) { t.mock.timers.tick(1000); await tick(); }
  assert.equal(net.calls, n, 'no more requests once the outbox is empty');
});

test('a request Google never answers ends as offline after 45 s, and the save goes on the next try', async t => {
  const { net, open, sheet } = await world();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = open();
  net.hang = true;
  a.put('items', { id: 'peas', name: 'Peas' });
  t.mock.timers.tick(400); await tick();
  t.mock.timers.tick(44000); await tick();
  assert.equal(a.state, 'pending', 'still waiting on the answer');
  t.mock.timers.tick(1000); await tick(); await tick();
  assert.equal(a.state, 'offline');
  net.hang = false;
  a.put('items', { id: 'corn', name: 'Corn' });                   // a new save is not held up by the stuck one
  t.mock.timers.tick(400); await tick(); await tick(); await tick();
  assert.equal(a.pending, 0);
  assert.ok(sheet('frostbite', 'items').peas && sheet('frostbite', 'items').corn);
});

test('a sync whose send fails but whose lists come back still tries the send again', async t => {
  const { net, open, sheet } = await world();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = open();
  a.keepUp(['items'], () => {});
  for (let i = 0; i < 5; i++) await tick();
  net.fail = b => b.op === 'batch';                               // the send's answer is lost; lists are fine
  a.put('items', { id: 'peas', name: 'Peas' });
  t.mock.timers.tick(400); for (let i = 0; i < 5; i++) await tick();   // its own send fails: a retry in 5 s
  await a.sync(['items']);                                        // fails to send again (retry in 15 s), lists fine
  assert.equal(a.pending, 1);
  net.fail = null;
  for (let s = 0; s < 20; s++) { t.mock.timers.tick(1000); for (let i = 0; i < 5; i++) await tick(); }
  assert.equal(a.pending, 0);
  assert.ok(sheet('frostbite', 'items').peas);
});

test('a retry that joins a sync already on its way tries again after it, if things are still waiting', async t => {
  const { net, open, sheet } = await world();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const a = open();
  a.keepUp(['items', 'zones'], () => {});
  for (let i = 0; i < 5; i++) await tick();
  let release;
  net.fail = b => b.op === 'batch';
  a.put('items', { id: 'peas', name: 'Peas' });
  t.mock.timers.tick(400); for (let i = 0; i < 5; i++) await tick();   // its own send fails: a retry in 5 s
  net.hold = b => (b.op === 'list' && b.coll === 'zones' ? new Promise(r => { release = r; }) : null);
  const s1 = a.sync(['items', 'zones']);                         // fails to send (retry in 15 s); its second list is slow
  for (let i = 0; i < 5; i++) await tick();
  for (let s = 0; s < 16; s++) { t.mock.timers.tick(1000); for (let i = 0; i < 5; i++) await tick(); }   // the retry joins it
  net.fail = null; net.hold = null; release(); await s1;
  for (let s = 0; s < 60; s++) { t.mock.timers.tick(1000); for (let i = 0; i < 5; i++) await tick(); }
  assert.equal(a.pending, 0, 'the change went on a later try');
  assert.ok(sheet('frostbite', 'items').peas);
});

test('a new phone that can\'t reach the ledger says so, then fills in by itself', async t => {
  const { net, open, g, props } = await world();
  post(g, { key: props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '04', doc: { name: 'Wreaths' } });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  net.up = false;
  const a = open('mothball');
  let draws = 0;
  assert.equal(a.notReady('totes'), 'Loading…');
  a.keepUp(['totes', 'builds'], () => draws++);
  for (let i = 0; i < 5; i++) await tick();
  t.mock.timers.tick(20); await tick();
  assert.equal(a.notReady('totes'), "Can't reach the ledger yet. This opens as soon as it can.");
  assert.equal(draws, 1, 'the page draws the note');
  net.up = true;
  for (let s = 0; s < 6; s++) { t.mock.timers.tick(1000); for (let i = 0; i < 5; i++) await tick(); }
  t.mock.timers.tick(20); await tick();
  assert.equal(a.notReady('totes', 'builds'), '');
  assert.equal(a.doc('totes', '04').name, 'Wreaths');
  assert.equal(draws, 2, 'and draws again with the tote');
});

test('New waits until a list has come back once on this phone, and that holds across a reload with no signal', async () => {
  const { net, open, g, props } = await world();
  const { CANT_REACH } = await import('../js/kit/ledger.js');
  post(g, { key: props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Porch lights', items: ['Timer plug'] } });
  net.up = false;
  const a = open('mothball');
  assert.equal(a.synced('totes'), false);
  await a.sync(['totes', 'builds']);
  assert.deepEqual([a.synced('totes'), a.notReady('totes')], [false, CANT_REACH], 'no answer yet');
  net.up = true;
  await a.sync(['totes', 'builds']);
  assert.deepEqual([a.synced('totes'), a.synced('builds'), a.notReady('totes', 'builds')], [true, true, ''], 'an empty collection counts once listed');
  // a record only made on this phone is there (has), but the phone still hasn't heard from the ledger
  const b = open('larder');
  b.put('items', { id: 'olive-oil', name: 'Olive oil' });
  assert.deepEqual([b.has('items'), b.synced('items'), b.notReady('items')], [true, false, 'Loading…']);
  // the next day, no signal: what this phone heard yesterday still counts
  net.up = false;
  const c = open('mothball');
  assert.deepEqual([c.synced('totes'), c.notReady('totes', 'builds')], [true, '']);
  // a copy kept by the kit before it marked a list (since alone) counts too
  const was = JSON.parse(localStorage.getItem('mothball.m.totes'));
  delete was.listed; localStorage.setItem('mothball.m.totes', JSON.stringify(was));
  assert.equal(open('mothball').synced('totes'), true);
  // connected to another ledger: nothing heard from it yet
  c.setConfig('https://script.google.com/macros/s/Y/exec', props.KEY);
  assert.equal(c.synced('totes'), false);
  // the sample has nothing to wait for once it has answered
  const { Ledger } = await import('../js/kit/ledger.js');
  const d = new Ledger('mothball', { demo: { 'mothball.totes': [] } }); opened.push(d);
  await d.sync(['totes']);
  assert.equal(d.synced('totes'), true);
});

test('before a new record, a page that has heard nothing from the ledger for 30 s asks again, for up to 4 s', async t => {
  const { net, open, g, props } = await world();
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  const a = open('packrat');
  await a.sync(['packs']);
  post(g, { key: props.KEY, op: 'put', app: 'packrat', coll: 'packs', id: '01', doc: { label: '5.0 Ah #1', rom: '28BBBB0C1B0000A1' } });
  const calls = net.calls;
  await a.catchUp(['packs']);
  assert.equal(net.calls, calls, 'it asked again within 30 s of a list');
  t.mock.timers.tick(31000);
  await a.catchUp(['packs']);
  assert.equal(a.doc('packs', '01')?.label, '5.0 Ah #1', 'the pack another device made in the meantime');
  // Google takes the request and never answers: after 4 s it goes on with the copy it has
  t.mock.timers.tick(31000);
  net.hang = true;
  let done = false;
  a.catchUp(['packs']).then(() => { done = true; });
  for (let i = 0; i < 5; i++) await tick();
  t.mock.timers.tick(3999); await tick();
  assert.equal(done, false);
  t.mock.timers.tick(1); await tick(); await tick();
  assert.equal(done, true, 'New waited on for a ledger that never answers');
});

test('a list answer read before a save does not put the old copy back after the save is answered', async () => {
  const { net, open, sheet, g, props } = await world();
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin', state: 'ok' } });
  const a = open('larder');
  await a.sync(['items']);
  let release;
  net.hold = b => (b.op === 'list' ? new Promise(r => { release = r; }) : null);   // the list is read now, answered later
  const syncing = a.sync(['items']);
  await tick();
  // the list was sent; Google reads it before the save arrives
  const readEarly = JSON.stringify(post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'items', since: 0 }));
  net.hold = null;
  a.put('items', { ...a.doc('items', 'cumin'), state: 'out' });
  await a.flush();
  assert.equal(a.pending, 0);
  // answer the list with what Google read before the save
  release(readEarly);
  await syncing;
  assert.ok(readEarly.includes('"state":"ok"'));
  assert.equal(sheet('larder', 'items').cumin.state, 'out');
  assert.equal(a.doc('items', 'cumin').state, 'out', 'the screen must keep the saved state');
});

test('a list asked for while a save was still waiting, and answered after the save went, does not put the old copy back', async t => {
  const { net, open, sheet, g, props } = await world();
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin', state: 'ok' } });
  const a = open('larder');
  await a.sync(['items']);
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  let release;
  net.hold = b => (b.op === 'list' ? new Promise(r => { release = r; }) : null);
  const syncing = a.sync(['items']);                               // nothing to send: it goes on to the list
  a.put('items', { ...a.doc('items', 'cumin'), state: 'out' });    // a save made just before the list is asked for
  t.mock.timers.tick(10);
  await tick();                                                    // the list is asked for, the save still waiting
  const readEarly = JSON.stringify(post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'items', since: 0 }));
  net.hold = null;
  await a.flush();                                                 // the save goes, and is answered first
  assert.equal(a.pending, 0);
  release(readEarly);                                              // then the list, as Google read it before the save
  await syncing;
  assert.ok(readEarly.includes('"state":"ok"'));
  assert.equal(sheet('larder', 'items').cumin.state, 'out');
  assert.equal(a.doc('items', 'cumin').state, 'out', 'the screen must keep the saved state');
});

test('two tabs of one app on one phone never drop each other\'s waiting changes', async () => {
  const { net, open } = await world();
  const a = open();
  net.up = false;
  a.put('items', { id: 'peas', name: 'Peas' });
  const b = open();                         // a sticker tap opens a second tab
  b.put('items', { id: 'corn', name: 'Corn' });
  a.put('items', { id: 'ice', name: 'Ice cream' });
  const c = open();                         // what a reload would find
  assert.deepEqual(c.outbox.map(o => o.id).sort(), ['corn', 'ice', 'peas']);
});

test('a tab whose change another tab sent reads Saved, not "Saving 0…"', async () => {
  const { open, sheet } = await world();
  const a = open('mothball'), b = open('mothball');
  a.put('totes', { id: '01', name: 'Lights' });                   // within a's wait before it sends,
  b.put('totes', { id: '02', name: 'Wreaths' }); await b.flush();  // b sends both
  assert.deepEqual(Object.keys(sheet('mothball', 'totes')).sort(), ['01', '02']);
  assert.equal(a.statusText(), 'Saved');
  assert.equal(a.pending, 0);
});

test('an open tab sees a change made in another tab before its next edit', async () => {
  const { open, sheet, g, props } = await world();
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin', state: 'low' } });
  const win = open('larder'); await win.sync(['items']);
  const tab = open('larder'); await tab.sync(['items']);
  tab.put('items', { ...tab.doc('items', 'cumin'), state: 'ok' }); await tab.flush();
  globalThis.dispatchEvent?.(new Event('visibilitychange'));
  await tick(); await tick();
  win.put('items', { ...win.doc('items', 'cumin'), note: 'Penzeys' }); await win.flush();
  assert.equal(sheet('larder', 'items').cumin.state, 'ok');
});

test('one record the ledger refuses does not hold back the others, and the status says so', async () => {
  const { open, sheet } = await world();
  const a = open('mothball');
  // refused before it's queued, with the ledger's own reason, so nothing is stuck behind it
  assert.throws(() => a.put('builds', { id: 'Tree topper', name: 'from an import file' }), e => e.refused === 'bad id');
  assert.throws(() => a.put('builds', { id: 'manual', steps: 'x'.repeat(46000) }), e => e.refused === 'too big');
  assert.throws(() => a.del('builds', 'Tree topper'), /bad id/);
  assert.equal(a.pending, 0);
  await a.flush();
  a.put('totes', { id: '02', name: 'Halloween' });
  await a.sync(['totes', 'builds']); await a.sync(['totes', 'builds']);
  assert.ok(sheet('mothball', 'totes')['02'], 'the good record reaches the sheet');
  assert.doesNotMatch(a.statusText(), /^Saving/);
});

test('an import fills in and never blanks or replaces: fillIn, what the toast says, and a record deleted here', async () => {
  const { open } = await world();
  const { fillIn, importSummary } = await import('../js/kit/ledger.js');
  const here = { id: '01', _updated: 5, name: 'Porch lights', place: 'Garage', items: ['Timer plug', 'Clips'], out: false, note: '',
    contact: { name: 'Lab Owner', phone: '', email: '' } };
  const r = fillIn(here, { id: '01', _deleted: true, name: 'Porch Lights!', place: '', items: ['clips ', 'Spare fuses', ''], note: 'Check the timer.', season: 'christmas',
    contact: { name: '', phone: '555-0144', email: '' }, box: '' });
  assert.deepEqual(r.doc, { id: '01', _updated: 5, name: 'Porch lights', place: 'Garage', items: ['Timer plug', 'Clips', 'Spare fuses'], out: false, note: 'Check the timer.',
    contact: { name: 'Lab Owner', phone: '555-0144', email: '' }, season: 'christmas', box: '' });
  assert.deepEqual(r.filled.sort(), ['contact', 'items', 'note', 'season']);
  assert.deepEqual(r.kept.sort(), ['contact', 'items', 'name', 'out', 'place']);
  assert.deepEqual(here.items, ['Timer plug', 'Clips'], 'the copy here was changed in place');
  assert.deepEqual(fillIn({ id: 'x', facts: [['a', '']] }, { facts: [['a', 'b']] }, { facts: (h, f) => ({ value: f, filled: true, kept: false }) }),
    { doc: { id: 'x', facts: [['a', 'b']] }, filled: ['facts'], kept: [] });
  // a saved copy's: take is asked about each thing the file would bring back (a line, a field blank here, a field of a
  // card, a custom rule's own), and only what it takes goes in; what it turns down is left as it is here
  const asked = [], file = { id: '01', items: ['clips ', 'Spare fuses', 'Hooks', 'Hooks'], note: 'Check the timer.', season: 'christmas', contact: { phone: '555-0144', email: 'a@b.c' },
    list: ['Fan', 'Cooler'], facts: [['a', 'b']] };
  const t = fillIn({ ...here, list: [] }, file, { facts: (h, f, take) => ({ value: take({ line: 'a: b' }) ? f : h, filled: true, kept: false }) },
    p => { asked.push(p); return !['Spare fuses', 'Cooler'].includes(p.line) && p.path.join('.') !== 'contact.email' && p.path[0] !== 'note'; });
  assert.deepEqual(asked, [{ path: ['items'], line: 'Spare fuses', n: 1 }, { path: ['items'], line: 'Hooks', n: 1 }, { path: ['items'], line: 'Hooks', n: 2 },
    { path: ['note'], value: 'Check the timer.' }, { path: ['season'], value: 'christmas' }, { path: ['contact', 'phone'], value: '555-0144' },
    { path: ['contact', 'email'], value: 'a@b.c' }, { path: ['list'], line: 'Fan', n: 1 }, { path: ['list'], line: 'Cooler', n: 1 }, { path: ['facts'], line: 'a: b' }]);
  assert.deepEqual(t.doc, { ...here, items: ['Timer plug', 'Clips', 'Hooks', 'Hooks'], season: 'christmas', contact: { name: 'Lab Owner', phone: '555-0144', email: '' },
    list: ['Fan'], facts: [['a', 'b']] });
  const no = fillIn(here, { note: 'Check the timer.', items: ['Spare fuses'], contact: { phone: '555-0144' }, list: ['Fan'] }, {}, () => false);
  assert.deepEqual([no.doc, no.filled], [here, []], 'turned down, and it went in anyway');
  assert.deepEqual(here.items, ['Timer plug', 'Clips'], 'the copy here was changed in place');
  assert.equal(importSummary({ added: 2, filled: 3, kept: 4 }), 'Added 2, filled in 3, kept your edits.');
  assert.equal(importSummary({ added: 1, skipped: ['id "Tote 6"'] }, ['page', 'pages']), 'Added 1 page; skipped 1 (id "Tote 6").');
  assert.equal(importSummary({ added: 16 }, ['page', 'pages']), 'Added 16 pages.');
  // a saved copy's records brought back, and the ones left deleted
  assert.equal(importSummary({ filled: 1, back: 2, gone: 1 }, ['page', 'pages']), 'Filled in 1, brought back 2; left out 1 you deleted.');
  assert.equal(importSummary({ back: 1 }), 'Brought back 1.');
  assert.equal(importSummary({ kept: 2, gone: 1 }), 'Nothing new in the file; your edits stay; left out 1 you deleted.');
  assert.equal(importSummary({ skipped: ['a', 'b', 'c', 'd'] }), 'Nothing new in the file; skipped 4 (a, b, c, …).');
  const a = open('mothball');
  a.put('totes', { id: '06', name: 'Tree skirt' }); a.del('totes', '06');
  assert.deepEqual([a.gone('totes', '06'), a.gone('totes', '07'), a.doc('totes', '06')], [true, false, null]);
});

test('refusal() follows the ledger script: what it accepts and refuses', async () => {
  const { refusal } = await import('../js/kit/ledger.js');
  const { g, props } = fakeGoogle();
  g.setup();
  const docs = [{ id: '01' }, { id: 'pinch-cumin-2026-09-01' }, { id: 'a:b.c_d' }, { id: 'x'.repeat(60) }, { id: 'x'.repeat(61) }, { id: 'Tree topper' },
    { id: '' }, {}, { id: 'p', note: 'é'.repeat(44990) }, { id: 'p', note: 'x'.repeat(44991) }, { id: 'p', _updated: 1, note: 'x'.repeat(44990) }];
  for (const d of docs) {
    const r = post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: d.id, doc: d });
    assert.equal(refusal(d) === '', r.ok === true, `${JSON.stringify(d).slice(0, 40)}: kit says "${refusal(d)}", ledger says ${r.error || 'ok'}`);
  }
});

test('a tenant\'s read gives up after 12 s and a report after 20 s, as no signal; answered, both work as before', async t => {
  globalThis.localStorage = store();
  const { publicRead, publicReport } = await import('../js/kit/ledger.js');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const never = (url, o) => new Promise((res, rej) => o.signal.addEventListener('abort', () => rej(new DOMException('The operation was aborted.', 'AbortError'))));
  const watch = p => { const w = { done: false }; p.then(v => Object.assign(w, { done: true, v }), e => Object.assign(w, { done: true, e })); return w; };
  const read = watch(publicRead(URL_, 'placard', 'site', { fetchImpl: never }));
  const report = watch(publicReport(URL_, 'placard', 'reports', { text: 'Water on the floor' }, { fetchImpl: never }));
  t.mock.timers.tick(11999); await tick();
  assert.equal(read.done, false);
  t.mock.timers.tick(1); await tick();
  assert.equal(read.e?.kind, 'offline', 'a first visit waits on a read Google never answers');
  assert.equal(report.done, false, 'a report gets longer');
  t.mock.timers.tick(8000); await tick();
  assert.equal(report.e?.kind, 'offline', 'Send waits on a report Google never answers');
  const { g, props } = fakeGoogle();
  g.setup();
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'house', doc: { title: 'House manual' } });
  const google = async (url, o) => ({ json: async () => (o.method === 'POST' ? post(g, JSON.parse(o.body)) : get(g, Object.fromEntries(new URL(url).searchParams))) });
  assert.deepEqual((await publicRead(URL_, 'placard', 'site', { fetchImpl: google })).map(d => d.title), ['House manual']);
  assert.equal((await publicReport(URL_, 'placard', 'reports', { text: 'Water on the floor' }, { fetchImpl: google })).ok, true);
  await assert.rejects(publicRead(URL_, 'placard', 'reports', { fetchImpl: google }), /not public/);
});

test('a wrong key does not read as "Offline"', async () => {
  const { open } = await world();
  const a = open();
  a.setConfig(URL_, 'not-the-key');
  a.put('items', { id: 'peas', name: 'Peas' });
  await a.sync(['items']);
  assert.doesNotMatch(a.statusText(), /Offline/);
  assert.equal(a.statusText(), 'Wrong key — connect again from Switchboard');
  assert.equal(a.state, 'badkey');
  assert.equal(a.pending, 1, 'the change waits for the right key');
  const b = open('larder');                                       // with nothing waiting, too
  b.setConfig(URL_, 'not-the-key');
  await b.sync(['items']);
  assert.equal(b.statusText(), 'Wrong key — connect again from Switchboard');
  assert.equal(b.notReady('items'), "The ledger turned down this phone's key. Press Connect beside this app in Switchboard again.", 'an empty page doesn\'t promise to open by itself');
});

test('the status line says what the ledger is doing: no signal, a broken deployment, a refusal, saved, up to date', async () => {
  const { net, open, Ledger, props, g } = await world();
  const a = open('larder');
  assert.equal(a.statusText(), 'Connected', 'just connected (Switchboard\'s guide quotes it)');
  await a.sync(['items']);
  assert.equal(a.statusText(), 'Up to date');
  a.put('items', { id: 'cumin', name: 'Cumin' });
  assert.equal(a.statusText(), 'Saving 1…');
  await a.flush();
  assert.equal(a.statusText(), 'Saved');
  net.up = false;
  a.put('items', { id: 'dill', name: 'Dill' });
  await a.flush();
  assert.equal(a.statusText(), 'Offline — 1 waiting');
  a.put('items', { id: 'mace', name: 'Mace' });
  assert.equal(a.statusText(), 'Offline — 2 waiting', 'a new change while offline still says offline');
  net.up = true;
  await a.sync(['items']);
  assert.equal(a.statusText(), 'Saved');
  // a deployment set to "Only myself", or deleted: Google answers with its own page
  const page = { ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); } };
  const html = new Ledger('larder', { fetchImpl: async () => page });
  await html.sync(['items']);
  assert.equal(html.statusText(), 'The ledger isn\'t answering — check the deployment');
  // ...which a browser usually reports as a network error, since Google's page doesn't allow the app to read it: a
  // plain request that does get through tells it apart from no signal
  const cors = new Ledger('larder', { fetchImpl: async (u, o) => { if (o.mode === 'no-cors') return { ok: false, status: 0, type: 'opaque' }; throw new TypeError('Failed to fetch'); } });
  await cors.sync(['items']);
  assert.equal(cors.statusText(), 'The ledger isn\'t answering — check the deployment');
  const none = new Ledger('larder', { fetchImpl: async () => { throw new TypeError('Failed to fetch'); } });
  await none.sync(['items']);
  assert.equal(none.statusText(), 'Offline', 'nothing waiting: not "Offline — 0 waiting"');
  // one bar of signal: a request's answer is lost on the way, though the deployment is fine (its ping reads)
  const flaky = new Ledger('larder', { fetchImpl: async (u, o) => {
    if (o.method === 'POST') throw new TypeError('Failed to fetch');
    return o.mode === 'no-cors' ? { ok: false, status: 0, type: 'opaque' } : { ok: true, status: 200, json: async () => JSON.parse(g.doGet({ parameter: {} }).text) };
  } });
  await flaky.sync(['items']);
  assert.equal(flaky.statusText(), 'Offline', 'not "check the deployment"');
  // the ledger refuses a batch (a lock it couldn't get in 20 s, say): it keeps saying so after a list comes back
  const busy = new Ledger('larder', { fetchImpl: async (u, o) => {
    const b = JSON.parse(o.body);
    const text = b.op === 'batch' ? JSON.stringify({ ok: false, error: 'Lock timeout' }) : JSON.stringify(post(g, b));
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  } });
  busy.put('items', { id: 'sage', name: 'Sage' });
  await busy.sync(['items']);
  assert.equal(busy.statusText(), 'The ledger said no (Lock timeout) — 1 waiting');
  // a list the ledger refuses, with nothing waiting: no "0 waiting" either
  const no = new Ledger('packrat', { fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: false, error: 'Lock timeout' }) }) });
  no.setConfig(URL_, props.KEY);
  await no.sync(['packs']);
  assert.equal(no.statusText(), 'The ledger said no (Lock timeout)');
  no.stop();
  for (const l of [html, cors, none, flaky, busy]) l.stop();
});

test('a sheet with two rows for one id shows the newer, and a row with broken json stays out of the app', async () => {
  const { open, g, props, sheets } = await world();
  post(g, { key: props.KEY, op: 'put', app: 'frostbite', coll: 'zones', id: 'top', doc: { name: 'Top basket' } });
  post(g, { key: props.KEY, op: 'put', app: 'frostbite', coll: 'zones', id: 'bin', doc: { name: 'Bin' } });
  const s = sheets['frostbite.zones'];
  s.data[2][3] = '{"name": "Bin", oops';                          // a hand edit that broke the json
  const a = open();
  const docs = [{ id: 'top', name: 'Top basket, old', _updated: 5 }, { id: 'top', name: 'Top basket', _updated: 9 }, { id: 'top', name: 'Top basket, older', _updated: 1 }];
  a.call = async b => (b.op === 'list' && b.coll === 'items' ? { ok: true, time: 10000, docs } : post(g, { ...b, key: props.KEY }));
  await a.sync(['items', 'zones']);
  assert.equal(a.doc('items', 'top').name, 'Top basket');
  assert.deepEqual(a.docs('zones').map(z => z.name), ['Top basket']);
  assert.equal(a.doc('zones', 'bin'), null);
});

test('moving a phone to a different ledger shows only the new sheet, and says how many waiting changes were dropped', async () => {
  globalThis.localStorage = store();
  const { Ledger } = await import('../js/kit/ledger.js');
  const A = fakeGoogle(), B = fakeGoogle();
  A.g.setup(); B.g.setup();
  post(B.g, { key: B.props.KEY, op: 'put', app: 'frostbite', coll: 'items', id: 'stew', doc: { name: 'Beef stew' } });   // the real sheet, older
  post(A.g, { key: A.props.KEY, op: 'put', app: 'frostbite', coll: 'items', id: 'test', doc: { name: 'Test item' } });   // a trial sheet
  let up = true;
  const fetchImpl = async (url, o) => {
    if (!up) throw new TypeError('Failed to fetch');
    const G = url.includes('/A/') ? A : B;
    const text = JSON.stringify(post(G.g, JSON.parse(o.body)));
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  const t = new Ledger('frostbite', { fetchImpl }); opened.push(t);
  t.setConfig('https://script.google.com/macros/s/A/exec', A.props.KEY);
  await t.sync(['items']);
  assert.deepEqual(t.docs('items').map(d => d.name), ['Test item']);
  up = false;
  t.put('items', { id: 'peas', name: 'Peas' });
  await t.flush();
  up = true;
  // a new key for the same address (setup run again on the same sheet): everything stays, the change goes
  A.props.KEY = 'k2'.repeat(20);
  assert.equal(t.setConfig('https://script.google.com/macros/s/A/exec', A.props.KEY), 0);
  assert.equal(t.pending, 1);
  up = false;
  t.put('items', { id: 'corn', name: 'Corn' });
  await t.flush();
  up = true;
  // the real sheet: the trial sheet's records and its two waiting changes go
  assert.equal(t.setConfig('https://script.google.com/macros/s/B/exec', B.props.KEY), 2);
  assert.equal(t.pending, 0);
  await t.sync(['items']);
  assert.deepEqual(t.docs('items').map(d => d.name), ['Beef stew']);
  const reload = new Ledger('frostbite', { fetchImpl }); opened.push(reload);
  assert.deepEqual(reload.docs('items').map(d => d.name), ['Beef stew'], 'what a reload finds');
  assert.equal(reload.pending, 0);
  // Forget clears it all
  reload.forget();
  assert.equal(reload.connected, false);
  assert.deepEqual(Object.keys(localStorage.s).filter(k => /^frostbite\.(m\.|outbox|ledger|touched)/.test(k)), []);
});

test('connect links: a good one reads back, a cut-short or foreign one doesn\'t', async () => {
  const { connectLink, readConnectLink } = await import('../js/kit/ledger.js');
  const link = connectLink('https://larder.junkdrawer.works/', 'https://script.google.com/macros/s/AKfy/exec', 'k'.repeat(40));
  assert.deepEqual(readConnectLink(new URL(link).hash), { url: 'https://script.google.com/macros/s/AKfy/exec', key: 'k'.repeat(40) });
  assert.equal(readConnectLink(''), null);
  assert.equal(readConnectLink('#cumin'), null);
  assert.equal(readConnectLink(new URL(link).hash.slice(0, 30)), false, 'cut short');
  assert.equal(readConnectLink('#connect=not base64!'), false);
  assert.equal(readConnectLink('#connect=' + btoa(JSON.stringify({ u: 'https://example.com/exec', k: 'x' }))), false, 'not a Google address');
});

test('an older request from a reloaded page that lands late does not overwrite a newer save', { todo: 'Code.gs applies writes in arrival order; needs a per-device order check' }, async () => {
  const { net, open, sheet } = await world();
  const a = open('mothball');
  let release;
  net.hold = b => (b.op === 'batch' && !release ? new Promise(r => { release = r; }) : null);
  a.put('totes', { id: '01', name: 'Lights', place: 'Garage' });
  const first = a.flush();                                         // on its way, Google slow to start
  await tick();
  a.put('totes', { ...a.doc('totes', '01'), place: 'Attic' });
  const b = open('mothball');                                      // reload: the new page resends the newer copy
  a.fetch = () => new Promise(() => {});                           // the old page is gone: nothing more from it
  net.hold = null;
  await b.flush();
  release(); await first;                                          // the old page's request finally runs
  assert.equal(sheet('mothball', 'totes')['01'].place, 'Attic');
});

test('a duplicate row for one id: writes reach it, lists show one record, deletes stick', async () => {
  const { g, props, sheets } = await world();
  // Two rows for one id made by hand (a row copied, then one copy edited), before anything writes to them: lists and
  // gets answer with the one changed last, wherever it is, which is what Home Assistant and Dispatch read.
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'queue', id: 'q0', doc: { text: 'Dill', synced: true } });
  const q = sheets['larder.queue'].data;
  q.push(['h1', 2000, false, '{"text":"Cumin","synced":true}'], ['h1', 1000, false, '{"text":"Cumin","synced":false}']);
  q.push(['h2', 1000, false, '{"text":"Sage","synced":false}'], ['h2', 2000, false, '{"text":"Sage","synced":true}']);
  const hand = post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs;
  assert.deepEqual(hand.map(d => d.id), [], 'Home Assistant would add a hand-copied entry it already has');
  for (const id of ['h1', 'h2']) assert.equal(post(g, { key: props.KEY, op: 'get', app: 'larder', coll: 'queue', id }).doc.synced, true);
  assert.deepEqual(post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0 }).docs.map(d => d.id), ['q0', 'h1', 'h2']);
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'queue', id: 'q1', doc: { text: 'Cumin', synced: false } });
  q.push([...q.find(r => r[0] === 'q1')]);                                 // a row copied by hand, or two writes racing the lock
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'queue', id: 'q1', doc: { text: 'Cumin', synced: true } });
  const waiting = post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs.filter(d => !d._deleted);
  assert.equal(waiting.length, 0, 'Home Assistant would add it to the list again every five minutes');
  assert.deepEqual(q.filter(r => r[0] === 'q1').map(r => JSON.parse(r[3]).synced), [true, true], 'a write reached only one of the two rows');
  post(g, { key: props.KEY, op: 'del', app: 'larder', coll: 'queue', id: 'q1' });
  assert.deepEqual(q.filter(r => r[0] === 'q1').map(r => r[2]), [true, true], 'a delete reached only one of the two rows');
  const all = post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0 }).docs.filter(d => d.id === 'q1');
  assert.ok(all.every(d => d._deleted), 'a new phone must not see it come back');
});

test('every write commits before the lock is released', () => {
  const { g, props, locks } = fakeGoogle();
  g.setup();
  post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'items', id: 'cumin', doc: { name: 'Cumin' } }] });
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'items', id: 'dill', doc: { name: 'Dill' } });
  assert.deepEqual(locks, ['lock', 'flush', 'release', 'lock', 'flush', 'release']);
});

test('a json cell changed by hand reaches a phone that has already synced, and the About tab is left alone', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'frostbite', coll: 'items', id: 'stew', doc: { name: 'Beef stew', qty: 2 } });
  post(g, { key, op: 'put', app: 'frostbite', coll: 'items', id: 'peas', doc: { name: 'Peas', qty: 1 } });
  const s = sheets['frostbite.items'];
  s.data[1][1] = s.data[2][1] = 1000;                            // saved a while ago
  const since = 2000;                                            // and the phone has synced since
  s.data[1][3] = '{"name":"Beef stew","qty":1}';                 // typed into D2
  g.onEdit({ range: s.getRange(2, 4) });
  assert.ok(s.data[1][1] > since, 'the hand-edited row has a new updated time');
  assert.equal(s.data[2][1], 1000, 'the row nobody touched keeps its time');
  assert.equal(s.data[0][1], 'updated', 'the header row is left alone');
  const l = post(g, { key, op: 'list', app: 'frostbite', coll: 'items', since }).docs;
  assert.deepEqual(l.map(d => [d.id, d.qty]), [['stew', 1]]);
  // a paste over several rows, one of them empty below the records
  g.onEdit({ range: s.getRange(1, 1, 4, 4) });
  assert.equal(s.data[3], undefined, 'an empty row gets no stamp');
  const keyCell = sheets.About.data[1][1];
  g.onEdit({ range: sheets.About.getRange(2, 2) });
  assert.equal(sheets.About.data[1][1], keyCell);
  g.onEdit({ range: s.getRange(2, 6) });                         // a note in column F
  g.onEdit({});
});

test('after an earlier version of the sheet is restored, Ledger, Send everything to the phones again brings it to a synced phone', async () => {
  const { g, sheets, open, ui, locks } = await world();
  ticking(g);
  g.onOpen();
  assert.deepEqual(ui.menus.map(m => [m.name, m.items]), [['Ledger', [['Send everything to the phones again', 'sendAgain']]]]);
  const phone = open('frostbite');
  phone.put('items', { id: 'stew', name: 'Beef stew', qty: 2 }); phone.put('zones', { id: 'top', name: 'Top basket' }); await phone.flush();
  const s = sheets['frostbite.items'];
  for (const t of [s, sheets['frostbite.zones']]) t.data[1][1] -= 3600e3;   // saved an hour ago
  const was = structuredClone(s.data);                                      // the version from before a mistake
  phone.put('items', { id: 'stew', name: 'Beef stew', qty: 0 }); phone.put('items', { id: 'peas', name: 'Peas' }); await phone.flush();
  await new Promise(r => setTimeout(r, 5));                       // a sync a moment after the phone's own change
  await phone.sync(['items', 'zones']);
  // File, Version history, restore: the rows go back as they were, their updated times too
  s.data.splice(0, s.data.length, ...structuredClone(was));
  await phone.sync(['items', 'zones']);
  assert.equal(phone.doc('items', 'stew').qty, 0, 'the restored row reached the phone without the menu (the test is wrong)');
  const before = Object.fromEntries(Object.values(sheets).map(t => [t.name, t.data.map(r => r[1])]));
  locks.length = 0;
  g.sendAgain();
  assert.deepEqual(locks, ['lock', 'flush', 'release'], 'it changes the rows outside the lock');
  for (const t of Object.values(sheets)) {
    if (t.name === 'About') { assert.deepEqual(t.data.map(r => r[1]), before.About, 'the About tab changed'); continue; }
    assert.equal(t.data[0][1], 'updated', 'the header row changed');
    for (const r of t.data.slice(1)) assert.ok(r[1] > Math.max(...before[t.name].slice(1)), `${t.name} ${r[0]} keeps its old time`);
  }
  assert.deepEqual(ui.toasts.at(-1), ['Ledger', '2 records go to every phone at its next sync.']);
  await phone.sync(['items', 'zones']);
  assert.equal(phone.doc('items', 'stew').qty, 2, 'the restored version never reached the phone');
  assert.equal(phone.doc('zones', 'top').name, 'Top basket');
  // a row someone left empty under the records stays empty
  s.data.push(['', '', '', '']);
  g.sendAgain();
  assert.deepEqual(s.data.at(-1), ['', '', '', '']);
  // what the About tab says about it
  assert.equal(sheets.About.data[3][1], 'Change a json cell and the apps pick it up at their next sync; keep it valid JSON. To remove a record, put TRUE in its deleted cell; to bring one back, FALSE. After restoring an earlier version, use Ledger › Send everything to the phones again.');
});

test('a deleted record keeps its json, every reader leaves it out, and FALSE in its deleted cell brings it back', async () => {
  const { g, props, sheets, open } = await world();
  const key = props.KEY;
  ticking(g);
  const phone = open('placard');
  phone.put('site', { id: 'well-pump', name: 'Well pump', where: 'Basement, north wall' }); phone.put('site', { id: 'house', title: 'House manual' });
  await phone.flush();
  phone.del('site', 'well-pump'); phone.del('site', 'never-made'); await phone.flush();
  const s = sheets['placard.site'], row = s.data.find(r => r[0] === 'well-pump');
  assert.equal(row[2], true);
  assert.deepEqual(JSON.parse(row[3] || '{}'), { name: 'Well pump', where: 'Basement, north wall' }, 'the delete threw the record away');
  assert.equal(s.data.find(r => r[0] === 'never-made')[3], '', 'a delete of a record the sheet never had made one up');
  // deleted again: still kept
  post(g, { key, op: 'del', app: 'placard', coll: 'site', id: 'well-pump' });
  assert.equal(JSON.parse(s.data.find(r => r[0] === 'well-pump')[3]).name, 'Well pump');
  // what every reader sees: deleted, so out (the phones, the tenants' pages, a list with match as Home Assistant asks)
  const listed = post(g, { key, op: 'list', app: 'placard', coll: 'site', since: 0 }).docs.find(d => d.id === 'well-pump');
  assert.equal(listed._deleted, true);
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs.map(d => d.id), ['house']);
  await phone.sync(['site']);
  assert.equal(phone.doc('site', 'well-pump'), null);
  assert.deepEqual(phone.docs('site').map(d => d.id), ['house']);
  post(g, { key, op: 'put', app: 'larder', coll: 'queue', id: 'q1', doc: { item: 'rice', text: 'Rice', synced: false } });
  post(g, { key, op: 'del', app: 'larder', coll: 'queue', id: 'q1' });
  const pull = post(g, { key, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs;
  assert.deepEqual(pull.map(d => [d.id, d._deleted, d.text]), [['q1', true, undefined]], 'a deleted entry must come with _deleted, which Home Assistant skips');
  // FALSE typed into its deleted cell: onEdit stamps it, and the page is back on the phone and the tenants' pages
  s.data.find(r => r[0] === 'well-pump')[2] = false;
  g.onEdit({ range: s.getRange(s.data.findIndex(r => r[0] === 'well-pump') + 1, 3) });
  await new Promise(r => setTimeout(r, 5));                       // a moment after the phone's own delete
  await phone.sync(['site']);
  assert.equal(phone.doc('site', 'well-pump')?.where, 'Basement, north wall', 'FALSE in the deleted cell didn\'t bring the page back');
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs.map(d => d.id).sort(), ['house', 'well-pump']);
});

test('a list with match (Home Assistant\'s pull, Pinch\'s look) sends a deleted entry as its id alone, so the tab\'s taken-back entries don\'t triple its size; the apps\' list keeps the json', () => {
  const { g, props } = fakeGoogle();
  g.setup();
  ticking(g);
  const key = props.KEY;
  for (let i = 0; i < 200; i++) {
    post(g, { key, op: 'put', app: 'larder', coll: 'queue', id: 'q' + i, doc: { item: 'rice', text: 'Rice, 5 lb bag (basmati)', why: 'out', at: 1764200000000 + i, synced: true } });
    post(g, { key, op: 'del', app: 'larder', coll: 'queue', id: 'q' + i });
  }
  post(g, { key, op: 'put', app: 'larder', coll: 'queue', id: 'live', doc: { item: 'rice', text: 'Rice', why: 'pinch', at: 1764300000000, synced: false } });
  const list = match => post(g, { key, op: 'list', app: 'larder', coll: 'queue', since: 0, ...(match ? { match } : {}) });
  for (const match of [{ synced: false }, { item: 'rice' }]) {
    const docs = list(match).docs, gone = docs.find(d => d.id === 'q7');
    assert.deepEqual(Object.keys(gone).sort(), ['_deleted', '_updated', 'id'], `a deleted entry came with its json (match ${JSON.stringify(match)})`);
    assert.equal(gone._deleted, true);
    assert.equal(docs.find(d => d.id === 'live').text, 'Rice');
    assert.ok(JSON.stringify(list(match)).length < JSON.stringify(list(null)).length / 2, 'the answer is as big as the whole tab');
  }
  // the apps' own list: the json stays, so FALSE in the deleted cell (and Larder's take-back check) has it
  assert.equal(list(null).docs.find(d => d.id === 'q7').text, 'Rice, 5 lb bag (basmati)');
});

test('a put naming the version it is for (ifUpdated) is made only on that version: Home Assistant\'s mark never brings back a taken-back entry', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  ticking(g);
  const key = props.KEY, q = sheets => sheets['larder.queue'].data.slice(1);
  const put = (id, doc, ifUpdated) => post(g, { key, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'queue', id, doc, ...(ifUpdated !== undefined ? { ifUpdated } : {}) }] }).results[0];
  for (const [id, text] of [['q1', 'Rice'], ['q2', 'Oats'], ['q3', 'Flour']]) post(g, { key, op: 'put', app: 'larder', coll: 'queue', id, doc: { item: text.toLowerCase(), text, synced: false } });
  const read = Object.fromEntries(post(g, { key, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs.map(d => [d.id, d]));
  // Home Assistant read q1-q3; then Restocked took q1 back, and Larder renamed q2
  post(g, { key, op: 'del', app: 'larder', coll: 'queue', id: 'q1' });
  post(g, { key, op: 'put', app: 'larder', coll: 'queue', id: 'q2', doc: { item: 'oats', text: 'Rolled oats', synced: false } });
  const mark = d => ({ op: 'put', app: 'larder', coll: 'queue', id: d.id, doc: { ...d, synced: true }, ifUpdated: d._updated });
  const ops = ['q1', 'q2', 'q3'].map(id => mark(read[id]));
  const r = post(g, { key, op: 'batch', ops }).results;
  assert.deepEqual(r.map(x => [x.id, !!x.skipped]), [['q1', true], ['q2', true], ['q3', false]]);
  const rows = Object.fromEntries(q(sheets).map(x => [x[0], x]));
  assert.equal(rows.q1[2], true, 'the mark brought back the entry Restocked deleted');
  assert.equal(JSON.parse(rows.q2[3]).text, 'Rolled oats', 'the mark wrote over the rename');
  assert.equal(JSON.parse(rows.q2[3]).synced, false);
  assert.equal(JSON.parse(rows.q3[3]).synced, true);
  // the same mark again (its answer lost on the way): counts as made, and changes nothing
  const stamp = rows.q3[1];
  assert.deepEqual(post(g, { key, op: 'batch', ops }).results.map(x => [x.id, !!x.skipped]), [['q1', true], ['q2', true], ['q3', false]]);
  assert.equal(q(sheets).find(x => x[0] === 'q3')[1], stamp, 'the mark made again stamped the row');
  // the next read: the renamed q2 is marked from its new version
  const q2 = post(g, { key, op: 'get', app: 'larder', coll: 'queue', id: 'q2' }).doc;
  assert.equal(put('q2', { ...q2, synced: true }, q2._updated).skipped, undefined);
  // a row deleted by hand, or never there: skipped; FALSE typed in a deleted cell, then the version read: made
  assert.equal(put('nope', { text: 'x', synced: true }, 5).skipped, true);
  assert.equal(sheets['larder.queue'].data.some(x => x[0] === 'nope'), false, 'a skipped put made a row');
  // a put that names no version, as every app sends: as before, whatever the row holds
  assert.equal(put('q1', { item: 'rice', text: 'Rice', synced: false }).skipped, undefined);
  assert.equal(q(sheets).find(x => x[0] === 'q1')[2], false);
  // as one op on its own, too
  const one = post(g, { key, op: 'put', app: 'larder', coll: 'queue', id: 'q3', doc: { text: 'Flour', synced: true }, ifUpdated: 1 });
  assert.deepEqual([one.ok, one.skipped], [true, true]);
});

test('a delete, or a put on a deleted row, naming the version it is for is made only on that version: an app\'s Undo', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  ticking(g);
  const key = props.KEY, row = id => sheets['packrat.loans'].data.find(r => r[0] === id);
  const one = o => post(g, { key, op: 'batch', ops: [{ app: 'packrat', coll: 'loans', ...o }] }).results[0];
  // Lend, then Undo: the loan goes only while it is as the press left it
  const lent = one({ op: 'put', id: 'l1', doc: { pack: '03', who: 'Neighbor', out: '2026-11-27', back: null } });
  assert.equal(one({ op: 'del', id: 'l1', ifUpdated: lent.updated - 1 }).skipped, true, 'a delete naming another version was made');
  assert.equal(row('l1')[2], false);
  const gone = one({ op: 'del', id: 'l1', ifUpdated: lent.updated });
  assert.equal(gone.skipped, undefined); assert.equal(row('l1')[2], true);
  assert.equal(JSON.parse(row('l1')[3]).who, 'Neighbor', 'the delete threw the loan away');
  // the same delete sent again, its answer lost: counts as made, and changes nothing
  const stamp = row('l1')[1];
  assert.deepEqual([one({ op: 'del', id: 'l1', ifUpdated: lent.updated }).skipped, row('l1')[1]], [undefined, stamp]);
  // Delete, then Undo: the record comes back only on the version the delete left
  const back = one({ op: 'put', id: 'l1', doc: { pack: '03', who: 'Neighbor', out: '2026-11-27', back: null }, ifUpdated: gone.updated });
  assert.equal(back.skipped, undefined); assert.equal(row('l1')[2], false);
  // another device changed it in between (here: marked it back, then deleted it again): nothing is undone
  const theirs = one({ op: 'put', id: 'l1', doc: { pack: '03', who: 'Neighbor', out: '2026-11-27', back: '2026-11-28' } });
  assert.equal(one({ op: 'del', id: 'l1', ifUpdated: back.updated }).skipped, true, 'Undo of the put took back the other device\'s change');
  assert.equal(JSON.parse(row('l1')[3]).back, '2026-11-28');
  const again = one({ op: 'del', id: 'l1' });
  assert.equal(one({ op: 'put', id: 'l1', doc: { pack: '03', who: 'Neighbor', back: null }, ifUpdated: theirs.updated }).skipped, true, 'a put brought back what another device deleted since');
  assert.equal(row('l1')[2], true);
  assert.equal(one({ op: 'put', id: 'l1', doc: { pack: '03', who: 'Neighbor', back: '2026-11-28', out: '2026-11-27' }, ifUpdated: again.updated }).skipped, undefined);
  // a row that isn't there: skipped either way, and no row is made
  assert.equal(one({ op: 'del', id: 'never', ifUpdated: 5 }).skipped, true);
  assert.equal(one({ op: 'put', id: 'never', doc: { who: 'x' }, ifUpdated: 5 }).skipped, true);
  assert.equal(row('never'), undefined);
  // as one op on its own, too
  assert.equal(post(g, { key, op: 'del', app: 'packrat', coll: 'loans', id: 'l1', ifUpdated: 1 }).skipped, true);
  assert.equal(row('l1')[2], false);
});

test('a write sent again after its answer was lost is not applied twice (Home Assistant\'s mark stays)', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const entry = { op: 'put', app: 'larder', coll: 'queue', id: 'q7x2ab', doc: { item: 'cumin', text: 'Cumin', synced: false }, q: 'mic3x0g0abcde' };
  post(g, { key: props.KEY, op: 'batch', ops: [entry] });
  post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'queue', id: 'q7x2ab', doc: { item: 'cumin', text: 'Cumin', synced: true } }] });
  const again = post(g, { key: props.KEY, op: 'batch', ops: [entry] });
  assert.equal(again.results[0].again, true);
  assert.equal(post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs.length, 0, 'Home Assistant would add Cumin again');
  const other = { ...entry, q: 'mic3x0g1fghij', doc: { ...entry.doc, text: 'Cumin, 2 oz' } };
  post(g, { key: props.KEY, op: 'batch', ops: [other] });
  assert.equal(JSON.parse(sheets['larder.queue'].data[1][3]).text, 'Cumin, 2 oz');
  // a delete sent again doesn't take away the tote another device made since under the same number
  const del = { op: 'del', app: 'mothball', coll: 'totes', id: '03', q: 'mic3x0g2klmno' };
  post(g, { key: props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '03', doc: { name: 'Lights' } });
  post(g, { key: props.KEY, op: 'batch', ops: [del] });
  post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'mothball', coll: 'totes', id: '03', doc: { name: 'Halloween' }, q: 'mic3x0g3pqrst' }] });
  post(g, { key: props.KEY, op: 'batch', ops: [del] });
  assert.equal(post(g, { key: props.KEY, op: 'get', app: 'mothball', coll: 'totes', id: '03' }).doc._deleted, undefined, 'the repeated delete wiped the new tote 03');
  // writes without a stamp (Home Assistant, Pinch, Cellmate) are always made; only the last 500 stamps are kept, and
  // one that isn't a stamp the apps make is never kept
  for (let i = 0; i < 520; i++) post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'items', id: 'i' + (i % 3), doc: { n: i }, q: 'zz' + i.toString(36).padStart(11, '0') }] });
  const kept = props.APPLIED.split(' ');
  assert.equal(kept.length, 500);
  assert.ok(props.APPLIED.length < 9000, `${props.APPLIED.length} characters: over Google's 9 KB a property`);
  post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'items', id: 'odd', doc: {}, q: 'x'.repeat(200) }] });
  assert.ok(!props.APPLIED.includes('xxxx'), 'a long stamp was kept');
});

test('an add sent twice with the same id (a retry) keeps one row and does not undo later changes', { todo: 'add with an id overwrites; Pinch and Cellmate send no id' }, async () => {
  const { g, props, sheets } = await world();
  const add = () => post(g, { key: props.KEY, op: 'add', app: 'larder', coll: 'queue', doc: { id: 'pinch-cumin-2026-09-01', item: 'cumin', synced: false } });
  add();
  post(g, { key: props.KEY, op: 'put', app: 'larder', coll: 'queue', id: 'pinch-cumin-2026-09-01', doc: { item: 'cumin', synced: true } });
  add();
  assert.equal(sheets['larder.queue'].data.length - 1, 1);
  assert.equal(post(g, { key: props.KEY, op: 'list', app: 'larder', coll: 'queue', since: 0, match: { synced: false } }).docs.length, 0);
});

// ---- Round 3's ledger lab (full treatment): each is the shortest sequence its fuzzer or walks found.
test('a delete made again while an earlier send of the same delete is still on its way goes too', async () => {
  const { net, open, sheet, g } = await world();
  const a = open('mothball'), b = open('mothball');               // the installed app and a tab a sticker tap opened
  a.put('totes', { id: '01', name: 'Lights' }); await a.flush();
  let answer;
  net.hold = body => { if (body.op !== 'batch' || answer) return null; const text = JSON.stringify(post(g, body)); return new Promise(r => { answer = () => r(text); }); };
  a.del('totes', '01');
  const first = a.flush();                                         // Google applies the delete; its answer is slow
  await tick(); await tick();
  b.put('totes', { id: '01', name: 'Lights and wreaths' }); await b.flush();   // made again in the other tab, and sent
  b.del('totes', '01');                                            // and deleted again: the same op as the first
  answer(); await first;                                           // the first answer takes away the second delete
  await b.flush(); await a.flush();
  assert.equal(b.pending, 0);
  assert.equal(sheet('mothball', 'totes')['01']._deleted, true, 'the second delete never reached the sheet');
});

test('a sync on its way in another tab when the phone moves to a different ledger brings nothing of the old sheet', async () => {
  globalThis.localStorage = store();
  const { Ledger, adopt } = await import('../js/kit/ledger.js');
  const trial = fakeGoogle(), real = fakeGoogle();
  trial.g.setup(); real.g.setup();
  post(real.g, { key: real.props.KEY, op: 'put', app: 'frostbite', coll: 'items', id: 'stew', doc: { name: 'Beef stew' } });
  real.sheets['frostbite.items'].data[1][1] = Date.now() - 86400e3;   // saved on the real sheet yesterday
  post(trial.g, { key: trial.props.KEY, op: 'put', app: 'frostbite', coll: 'items', id: 'test', doc: { name: 'Test item' } });
  const TRIAL = 'https://script.google.com/macros/s/TRIAL/exec', REAL = 'https://script.google.com/macros/s/REAL/exec';
  let slow = null;
  const fetchImpl = async (url, o) => {
    const body = JSON.parse(o.body), G = url === TRIAL ? trial : real;
    const text = JSON.stringify(post(G.g, body));                    // Google reads it now...
    if (slow && url === TRIAL && body.op === 'list') await slow;      // ...and the answer is slow to come back
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  const a = new Ledger('frostbite', { fetchImpl }); opened.push(a);
  a.setConfig(TRIAL, trial.props.KEY); await a.sync(['items']);
  const b = new Ledger('frostbite', { fetchImpl }); opened.push(b); b.colls = ['items'];   // a second tab of the app
  let release; slow = new Promise(r => { release = r; });
  const onItsWay = b.sync(['items']);                               // b's list has reached the trial sheet
  await tick(); await tick();
  adopt('frostbite', REAL, real.props.KEY);                         // a connect link for the real ledger, taken in a (it reloads)
  b.reconfig();                                                     // b hears of it (the storage event)
  release();
  assert.equal(await onItsWay, false, 'the old sheet\'s answer counted as a sync');
  assert.equal(JSON.parse(localStorage.getItem('frostbite.m.items') || '{"docs":{}}').docs.test, undefined, 'the old sheet\'s record was kept for the new ledger');
  for (let i = 0; i < 20 && !b._syncing; i++) await tick();   // the new ledger's sync starts by itself (reconfig)
  await b._syncing;
  assert.deepEqual(b.docs('items').map(d => d.name), ['Beef stew'], 'the tab did not sync the new ledger by itself');
  const a2 = new Ledger('frostbite', { fetchImpl }); opened.push(a2); await a2.sync(['items']);   // a after its reload
  assert.deepEqual(a2.docs('items').map(d => d.name), ['Beef stew'], 'what the phone shows for the real ledger');
  assert.deepEqual(b.docs('items').map(d => d.name), ['Beef stew']);
  assert.ok(b.synced('items'));
});

test('a list answered from the old sheet after this tab missed the new address is dropped, and the next sync starts fresh', async () => {
  globalThis.localStorage = store();
  const { Ledger, adopt } = await import('../js/kit/ledger.js');
  const trial = fakeGoogle(), real = fakeGoogle();
  trial.g.setup(); real.g.setup();
  post(real.g, { key: real.props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Porch lights' } });
  post(trial.g, { key: trial.props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Trial tote' } });
  post(trial.g, { key: trial.props.KEY, op: 'put', app: 'mothball', coll: 'totes', id: '02', doc: { name: 'Another trial tote' } });
  const TRIAL = 'https://script.google.com/macros/s/TRIAL/exec', REAL = 'https://script.google.com/macros/s/REAL/exec';
  let slow = null;
  const fetchImpl = async (url, o) => {
    const body = JSON.parse(o.body), G = url === TRIAL ? trial : real;
    const text = JSON.stringify(post(G.g, body));
    if (slow && url === TRIAL && body.op === 'list') await slow;
    return { ok: true, status: 200, json: async () => JSON.parse(text) };
  };
  const b = new Ledger('mothball', { fetchImpl }); opened.push(b);
  b.setConfig(TRIAL, trial.props.KEY);
  let release; slow = new Promise(r => { release = r; });
  const onItsWay = b.sync(['totes', 'builds']);
  await tick(); await tick();
  adopt('mothball', REAL, real.props.KEY);   // another tab took a connect link; this one hasn't had the storage event yet
  release();
  assert.equal(await onItsWay, false, 'the old sheet\'s answer counted as a sync');
  assert.equal(b.cfg.url, REAL, 'the tab still talks to the old sheet');
  assert.equal(b.synced('totes'), false, 'the new ledger counts as heard from');
  assert.deepEqual(JSON.parse(localStorage.getItem('mothball.m.totes') || 'null')?.docs || {}, {}, 'the old sheet\'s records were saved for the new one');
  await b.sync(['totes', 'builds']);
  assert.deepEqual(b.docs('totes').map(d => d.name), ['Porch lights']);
});

test('a row cleared or deleted by hand in the sheet leaves the phones too, by the next day', async t => {
  const { open, sheets, g } = await world();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = open('frostbite');
  a.put('items', { id: 'test', name: 'Test record' }); a.put('items', { id: 'stew', name: 'Beef stew' }); await a.flush();
  await a.sync(['items']);
  const s = sheets['frostbite.items'], r = s.data.findIndex(x => x[0] === 'test') + 1;
  for (let c = 0; c < 4; c++) s.data[r - 1][c] = '';               // select the row, Delete: onEdit runs, the id is gone
  g.onEdit({ range: s.getRange(r, 1, 1, 4) });
  t.mock.timers.tick(60e3);   // a minute on: no longer "changed here since the list was asked for"
  await a.sync(['items']);
  assert.deepEqual(a.docs('items').map(d => d.name).sort(), ['Beef stew', 'Test record'], 'the same day: a list of changes can\'t say it went');
  t.mock.timers.tick(25 * 3600e3);
  await a.sync(['items']);
  assert.deepEqual(a.docs('items').map(d => d.name), ['Beef stew']);
});

test('a tab deleted or renamed by hand: the next day\'s whole list keeps the phone\'s copy rather than clearing it', async t => {
  const { open, sheets } = await world();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = open('frostbite');
  a.put('items', { id: 'stew', name: 'Beef stew' }); a.put('zones', { id: 'top', name: 'Top basket' }); await a.flush();
  await a.sync(['items', 'zones']);
  delete sheets['frostbite.items'];                                 // the tab renamed (or deleted) in the sheet
  sheets['frostbite.zones'].data.splice(1);                        // and every row of another tab deleted
  t.mock.timers.tick(25 * 3600e3);
  await a.sync(['items', 'zones']);
  assert.deepEqual(a.docs('items').map(d => d.name), ['Beef stew'], 'a tab that isn\'t there emptied the phone');
  assert.deepEqual(a.docs('zones'), [], 'rows deleted by hand stayed on the phone');
});

test('a tab renamed or deleted by hand, then a save: the save waits and says why, nothing leaves the phones, and it goes once the tab is back', async t => {
  const { open, sheets, sheet } = await world();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = open('mothball');
  for (const [id, name] of [['01', 'Lights'], ['02', 'Wreaths'], ['03', 'Inflatables']]) a.put('totes', { id, name });
  await a.flush(); await a.sync(['totes']);
  const kept = sheets['mothball.totes']; delete sheets['mothball.totes'];
  t.mock.timers.tick(25 * 3600e3); await a.sync(['totes']);
  a.put('totes', { ...a.doc('totes', '02'), note: 'top shelf' }); await a.flush();
  assert.equal(sheets['mothball.totes'], undefined, 'the save started the tab again with only its record');
  assert.equal(a.statusText(), 'The ledger said no (the sheet has no mothball.totes tab: rename it back, or add an empty tab named mothball.totes) — 1 waiting');
  t.mock.timers.tick(60e3); await a.sync(['totes']);
  assert.deepEqual(a.docs('totes').map(d => d.id).sort(), ['01', '02', '03'], 'records left the phone');
  assert.equal(a.pending, 1);
  sheets['mothball.totes'] = kept;                                  // renamed back
  await a.flush(); t.mock.timers.tick(25 * 3600e3); await a.sync(['totes']);
  assert.equal(a.pending, 0);
  assert.equal(sheet('mothball', 'totes')['02'].note, 'top shelf');
  assert.deepEqual(a.docs('totes').map(d => d.id).sort(), ['01', '02', '03']);
});

test('the tabs the script made are kept as it makes them, setup adds the sheet\'s own, and reports start theirs again', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  // a tab from before the script kept its list: setup run again (as the merge note says) adds it
  g.SpreadsheetApp.getActive().insertSheet('frostbite.items').appendRow(['id', 'updated', 'deleted', 'json']);
  post(g, { key, op: 'put', app: 'packrat', coll: 'packs', id: '01', doc: { label: '5.0 Ah' } });
  assert.deepEqual(props.TABS.split(' '), ['packrat.packs']);
  g.setup();
  assert.deepEqual(props.TABS.split(' ').sort(), ['frostbite.items', 'packrat.packs'], 'setup didn\'t list the sheet\'s own tabs');
  delete sheets['frostbite.items'];
  assert.deepEqual(post(g, { key, op: 'put', app: 'frostbite', coll: 'items', id: 'k3m9p', doc: { name: 'Beef stew' } }),
    { ok: false, error: 'the sheet has no frostbite.items tab: rename it back, or add an empty tab named frostbite.items' });
  assert.equal(sheets['frostbite.items'], undefined);
  // a collection no app has saved to yet still gets its tab
  assert.equal(post(g, { key, op: 'put', app: 'frostbite', coll: 'zones', id: 'top', doc: { name: 'Top basket' } }).ok, true);
  // anyone's report starts its tab again
  post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'No hot water' } });
  delete sheets['placard.reports'];
  assert.equal(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'Still no hot water' } }).ok, true);
  assert.equal(post(g, { key, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs.length, 1);
});

test('an empty tab added by hand in place of a deleted one is set up as a new one: the waiting save goes into it, and it lists', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY, put = id => post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id, doc: { name: 'Tote ' + id } });
  assert.equal(put('01').ok, true);
  delete sheets['mothball.totes'];                                   // deleted by hand: nothing to rename back
  assert.deepEqual(put('02'), { ok: false, error: 'the sheet has no mothball.totes tab: rename it back, or add an empty tab named mothball.totes' });
  g.SpreadsheetApp.getActive().insertSheet('mothball.totes');        // the + at the bottom of the sheet: a blank tab
  assert.equal(put('02').ok, true, 'the waiting save was turned down again');
  assert.equal(put('03').ok, true);
  assert.deepEqual(post(g, { key, op: 'list', app: 'mothball', coll: 'totes', since: 0 }).docs.map(d => d.id), ['02', '03'], 'a record went into the header row');
  const s = sheets['mothball.totes'];
  assert.deepEqual(s.data[0], ['id', 'updated', 'deleted', 'json']);
  assert.deepEqual([s.colFmt[1], s.colFmt[4]], ['@', '@'], 'its id and json columns aren\'t plain text');
});

test('a sheet 1.0 set up, with 1.1 pasted and setup not run again: a save notes its tab, so once renamed it is refused, not started again', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  const key = props.KEY;
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater' } });
  post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id: '01', doc: { name: 'Lights' } });
  delete props.TABS;                                                 // 1.0 kept no list of its tabs
  // a save to a tab that's there notes it, reading the list once for a whole batch
  const real = g.PropertiesService;
  let reads = 0;
  g.PropertiesService = { getScriptProperties: () => { const p = real.getScriptProperties(); return { ...p, getProperty: k => { if (k === 'TABS') reads++; return p.getProperty(k); } }; } };
  assert.equal(post(g, { key, op: 'batch', ops: ['01', '02', '03'].map(id => ({ op: 'put', app: 'mothball', coll: 'totes', id, doc: { name: 'Tote ' + id } })) }).ok, true);
  g.PropertiesService = real;
  assert.equal(reads, 1, 'the list of tabs was read for each write in the batch');
  post(g, { key, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater', where: 'Basement' } });
  assert.deepEqual(String(props.TABS).split(' ').sort(), ['mothball.totes', 'placard.site'], 'a save didn\'t note the tab it went to');
  // renamed by hand: the tenants' read is an error (their phones keep the manual), and a save waits
  sheets['placard.site (old)'] = sheets['placard.site']; delete sheets['placard.site'];
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }), { ok: false, error: 'the sheet has no placard.site tab' }, 'every tenant\'s manual would be emptied');
  delete sheets['mothball.totes'];
  assert.equal(post(g, { key, op: 'put', app: 'mothball', coll: 'totes', id: '02', doc: { name: 'Wreaths' } }).ok, false);
  assert.equal(sheets['mothball.totes'], undefined, 'the save started the tab again with only its record');
});

test('with "Reports go to" (B3) emptied after setup, a report is kept and says it wasn\'t emailed, and nothing is sent', () => {
  const { g, props, sheets, mail } = fakeGoogle();
  g.setup();
  sheets.About.data[2][1] = '';
  assert.deepEqual(post(g, { op: 'report', app: 'placard', coll: 'reports', doc: { text: 'No hot water', contact: '555-0101' } }), { ok: true, emailed: false });
  assert.equal(mail.length, 0, 'an email was sent to no address');
  assert.deepEqual(post(g, { key: props.KEY, op: 'list', app: 'placard', coll: 'reports', since: 0 }).docs.map(d => [d.text, d.emailed]), [['No hot water', false]]);
});

test('the house manual\'s tab renamed or deleted: a tenant\'s read fails (so the phone keeps its copy); a manual not started yet reads as empty', () => {
  const { g, props, sheets } = fakeGoogle();
  g.setup();
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }), { ok: true, docs: [] }, 'a manual not started yet');
  post(g, { key: props.KEY, op: 'put', app: 'placard', coll: 'site', id: 'water-heater', doc: { name: 'Water heater' } });
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs.map(d => d.id), ['water-heater']);
  const kept = sheets['placard.site']; delete sheets['placard.site'];
  assert.deepEqual(get(g, { op: 'pub', app: 'placard', coll: 'site' }), { ok: false, error: 'the sheet has no placard.site tab' },
    'every tenant\'s copy of the manual would be replaced with an empty one');
  sheets['placard.site'] = kept;
  assert.equal(get(g, { op: 'pub', app: 'placard', coll: 'site' }).docs.length, 1);
});

test('the day\'s whole list keeps a record that is waiting to go, or changed here after the list was asked for', async t => {
  const { net, open, sheets, g } = await world();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = open('mothball');
  a.put('totes', { id: '01', name: 'Lights' }); await a.flush(); await a.sync(['totes']);
  t.mock.timers.tick(25 * 3600e3);
  net.up = false;
  a.put('totes', { id: '02', name: 'Wreaths' });                   // made with no signal: not on the sheet yet
  await a.flush();
  net.up = true;
  let release;
  net.hold = body => body.op === 'list' ? new Promise(r => { release = () => r(null); }) : null;
  net.fail = body => body.op === 'batch';                          // the send fails, so 02 is still waiting at the list
  const syncing = a.sync(['totes']);
  for (let i = 0; i < 20 && !release; i++) await tick();
  a.put('totes', { id: '03', name: 'Garlands' });                  // made while the whole list was on its way
  release(); await syncing;
  assert.deepEqual(a.docs('totes').map(d => d.id).sort(), ['01', '02', '03']);
  net.fail = null; net.hold = null;
  await a.flush(); await a.sync(['totes']);
  assert.deepEqual(a.docs('totes').map(d => d.id).sort(), ['01', '02', '03']);
  assert.equal(sheets['mothball.totes'].data.length - 1, 3);
});

test('the day\'s whole list: each of its three guards keeps a record on its own', async t => {
  const { net, open, g } = await world();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const a = open('mothball');
  a.put('totes', { id: '01', name: 'Lights' }); await a.flush(); await a.sync(['totes']);
  const day = () => t.mock.timers.tick(25 * 3600e3), later = () => t.mock.timers.tick(1000);
  // the list is read when it's asked for, and its answer held back until release()
  let release = null;
  const holdList = () => { net.hold = body => { if (body.op !== 'list') return null; const text = JSON.stringify(post(g, body)); return new Promise(r => { release = () => r(text); }); }; };
  const asked = async () => { for (let i = 0; i < 50 && !release; i++) await tick(); assert.ok(release, 'the list was never asked for'); };
  // 1. waiting when the answer comes: 02 made with no signal, its send still failing
  day(); net.up = false; a.put('totes', { id: '02', name: 'Wreaths' }); await a.flush(); net.up = true; later();
  net.fail = body => body.op === 'batch';
  await a.sync(['totes']);
  assert.ok(a.doc('totes', '02'), 'a record still waiting to go left the copy');
  net.fail = null; await a.flush();
  // 2. changed here after the list was asked for, and sent before its answer came: 03
  day(); holdList(); release = null;
  let syncing = a.sync(['totes']); await asked();
  later(); a.put('totes', { id: '03', name: 'Garlands' }); await a.flush();
  assert.equal(a.pending, 0);
  release(); await syncing; net.hold = null;
  assert.ok(a.doc('totes', '03'), 'a record changed here after the list was asked for left the copy');
  // 3. waiting when the list was asked for, and sent before its answer came: 04
  day(); net.up = false; a.put('totes', { id: '04', name: 'Inflatables' }); await a.flush(); net.up = true; later();
  holdList(); release = null; net.fail = body => body.op === 'batch';
  syncing = a.sync(['totes']); await asked();
  net.fail = null; await a.flush();
  assert.equal(a.pending, 0);
  release(); await syncing; net.hold = null;
  assert.ok(a.doc('totes', '04'), 'a record waiting when the list was asked for left the copy');
  await a.sync(['totes']);
  assert.deepEqual(a.docs('totes').map(d => d.id).sort(), ['01', '02', '03', '04']);
});

test('a sync asks for every collection at once: three lists Google holds 1 s each end in about 1 s', async () => {
  const { net, open } = await world();
  const a = open('larder');
  await a.sync(['items', 'weighs', 'queue']);
  let asked = 0;
  net.hold = body => body.op === 'list' ? (asked++, new Promise(r => setTimeout(() => r(null), 1000))) : null;
  const t0 = Date.now();
  assert.equal(await a.sync(['items', 'weighs', 'queue']), true);
  const took = Date.now() - t0;
  assert.equal(asked, 3);
  assert.ok(took < 1800, `the sync took ${took} ms: the lists went one after another`);
});

test('lists asked at once are taken in order: each keeps its own asked time and what was waiting then', async () => {
  const { net, open, sheet } = await world();
  const a = open('mothball'), b = open('mothball');
  a.put('totes', { id: '01', name: 'Lights' }); a.put('builds', { id: 'train', name: 'Porch train' }); await a.flush();
  await a.sync(['totes', 'builds']);
  b.put('builds', { id: 'train', name: 'Porch train, v2' }); await b.flush();   // another device changes the card
  const answers = [];
  net.hold = body => body.op === 'list' ? new Promise(r => answers.push(() => r(null))) : null;
  const syncing = a.sync(['totes', 'builds']);
  for (let i = 0; i < 20 && answers.length < 2; i++) await tick();
  assert.equal(answers.length, 2, 'both lists asked before either answered');
  a.put('totes', { id: '01', name: 'Lights and timers' });          // changed here while the lists are on their way
  answers[1](); await tick(); answers[0]();                          // the second answer is back first
  assert.equal(await syncing, true);
  assert.equal(a.doc('totes', '01').name, 'Lights and timers', 'a list asked before the change put the old copy back');
  assert.equal(a.doc('builds', 'train').name, 'Porch train, v2');
  net.hold = null; await a.flush();
  assert.equal(sheet('mothball', 'totes')['01'].name, 'Lights and timers');
});

// Every send goes with fetch's keepalive, so it outlives a page that goes away while it's on its way (the tab closed, the
// phone locked), but Chromium refuses a keepalive body of 64 KiB or more: only what fits under 60,000 bytes goes that
// way, the rest by ordinary sends.
async function pageWorld() {
  const w = await world();
  const was = { window: globalThis.window, document: globalThis.document };
  const win = new EventTarget(), doc = new EventTarget();
  doc.visibilityState = 'visible';
  globalThis.window = win; globalThis.document = doc;
  const sends = [];
  const { Ledger } = w;
  const open = app => {
    const l = new Ledger(app, { fetchImpl: async (url, o) => {
      const body = JSON.parse(o.body), bytes = new TextEncoder().encode(o.body).length;
      sends.push({ op: body.op, n: body.ops?.length || 0, keepalive: !!o.keepalive, bytes });
      if (o.keepalive && bytes >= 65536) throw new TypeError('Failed to fetch');   // as Chromium does
      return { ok: true, status: 200, json: async () => post(w.g, body) };
    } });
    opened.push(l); l.setConfig(URL_, w.props.KEY); return l;
  };
  const hide = () => { doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange')); };
  const restore = () => { globalThis.window = was.window; globalThis.document = was.document; };
  return { ...w, open, sends, win, hide, restore };
}

test('every send that fits goes with keepalive, so one on its way when the page hides or closes still arrives; lists never do', async () => {
  const p = await pageWorld();
  try {
    const a = p.open('larder');
    a.keepUp(['items', 'queue'], () => {});
    await a._syncing;
    // Restocked sends at once; the phone locks, and the tab is swiped away, while Google answers
    a.put('items', { id: 'rice', name: 'Rice', state: 'ok' }); a.del('queue', 'q3');
    const sending = a.flush();
    p.hide(); p.win.dispatchEvent(new Event('pagehide'));
    await sending;
    assert.deepEqual(p.sends.filter(s => s.op === 'batch').map(s => [s.n, s.keepalive]), [[2, true]], 'the send on its way when the page hid went without keepalive');
    // a change left waiting when the page hides goes too, and ordinary saves and syncs as well
    a.put('items', { id: 'rice', name: 'Rice', state: 'low' });
    p.win.dispatchEvent(new Event('pagehide'));
    await a.flush();
    a.put('items', { id: 'oats', name: 'Oats' }); await a.flush();
    await a.sync(['items', 'queue']);
    assert.ok(p.sends.filter(s => s.op === 'batch').every(s => s.keepalive), 'a send that fits went without keepalive');
    assert.ok(p.sends.filter(s => s.op === 'list').length > 0 && p.sends.filter(s => s.op === 'list').every(s => !s.keepalive), 'a list used keepalive');
    assert.equal(a.pending, 0);
    assert.equal(p.sheet('larder', 'items').rice.state, 'low');
  } finally { p.restore(); }
});

test('a body over 64 KiB is never sent with keepalive: the first writes that fit go, the rest by ordinary sends', async () => {
  const p = await pageWorld();
  try {
    const a = p.open('placard');
    a.keepUp(['site'], () => {});
    await a._syncing;
    const page = n => ({ id: 'page-' + n, name: 'Page ' + n, care: 'é'.repeat(20000) });   // 40,000 bytes of UTF-8 each
    for (let n = 1; n <= 4; n++) a.put('site', page(n));
    a.put('site', { id: 'huge', name: 'Huge', care: 'é'.repeat(44000) });              // 88,000 bytes on its own
    p.hide();
    await a.flush();
    for (let i = 0; i < 20 && a.pending; i++) { await a.flush(); await tick(); }
    const ka = p.sends.filter(s => s.keepalive);
    assert.ok(ka.length >= 1, 'nothing went with keepalive');
    assert.ok(ka.every(s => s.bytes < 60000), `a keepalive body of ${Math.max(...ka.map(s => s.bytes))} bytes`);
    assert.equal(a.pending, 0, 'what didn\'t fit was left waiting');
    assert.deepEqual(Object.keys(p.sheet('placard', 'site')).sort(), ['huge', 'page-1', 'page-2', 'page-3', 'page-4']);
    // a record too big for keepalive on its own goes by an ordinary send
    a.put('site', { id: 'huge', name: 'Huge, again', care: 'é'.repeat(44000) });
    p.win.dispatchEvent(new Event('pagehide'));
    await a.flush();
    assert.equal(p.sheet('placard', 'site').huge.name, 'Huge, again');
    assert.ok(p.sends.filter(s => s.keepalive).every(s => s.bytes < 60000));
  } finally { p.restore(); }
});

// ---- Undo: a press taken back through the ledger, never over a change another device made since
// A phone with no connection at all: Chrome fails the request before it leaves (navigator.onLine is false).
const noConnection = on => Object.defineProperty(globalThis, 'navigator', { value: on ? { onLine: false } : { onLine: true }, configurable: true });

test('Undo of a press the sheet has answered puts each record back as it was, a delete and a new record too', async () => {
  const { g, open, sheet } = await world();
  ticking(g);
  const a = open('packrat'), b = open('packrat-b');
  a.put('packs', { id: '03', label: '5.0 Ah #1' }); a.put('loans', { id: 'l0', pack: '03', who: 'Neighbor', out: '2026-10-01', back: '2026-10-09' });
  await a.flush();
  // Lend (a new loan) and It came back (a change), then Delete (a delete): each answered, then undone
  let rec = a.undoable(() => a.put('loans', { id: 'l1', pack: '03', who: 'Sister', out: '2026-11-27', back: null }));
  await a.flush();
  assert.deepEqual(await a.undo(rec), []);
  assert.equal(a.doc('loans', 'l1'), null, 'the copy here still has the loan');
  await a.flush();
  assert.equal(sheet('packrat', 'loans').l1._deleted, true, 'the sheet still has the loan');
  rec = a.undoable(() => a.put('loans', { ...a.doc('loans', 'l0'), back: '2026-11-27' }));
  await a.flush();
  await a.undo(rec); await a.flush();
  assert.equal(sheet('packrat', 'loans').l0.back, '2026-10-09');
  rec = a.undoable(() => { a.del('loans', 'l0'); a.put('packs', { id: '03', retired: true, gone: [] }); });
  await a.flush();
  assert.deepEqual(await a.undo(rec), []);
  assert.deepEqual([a.doc('packs', '03').label, a.doc('loans', 'l0').who], ['5.0 Ah #1', 'Neighbor']);
  await a.flush();
  assert.equal(a.pending, 0);
  const s = sheet('packrat', 'loans'), p = sheet('packrat', 'packs');
  assert.deepEqual([s.l0._deleted, s.l0.back, p['03'].label, p['03'].retired], [undefined, '2026-10-09', '5.0 Ah #1', undefined], 'the delete wasn\'t taken back on the sheet');
  b.app = 'packrat'; await b.sync(['packs', 'loans']);
  assert.deepEqual([b.doc('loans', 'l0')?.who, b.doc('loans', 'l1'), b.doc('packs', '03').label], ['Neighbor', null, '5.0 Ah #1'], 'another phone doesn\'t see it undone');
});

test('Undo never takes back a change another device has made since: the sheet keeps it, and this copy gets it back', async () => {
  const { g, open, sheet } = await world();
  ticking(g);
  const a = open('frostbite'), b = open('frostbite-b'); b.app = 'frostbite';
  a.put('items', { id: 'c1', name: 'Chicken thighs', qty: 3 }); await a.flush();
  await b.sync(['items']);
  const rec = a.undoable(() => a.put('items', { ...a.doc('items', 'c1'), qty: 2 }));   // Took one out
  await a.flush();
  b.put('items', { ...b.doc('items', 'c1'), qty: 2, note: 'the big bag' }); await b.flush();   // another phone, meanwhile
  const late = [];
  assert.deepEqual(await a.undo(rec, f => late.push(f)), []);
  assert.equal(a.doc('items', 'c1').qty, 3, 'Undo didn\'t show at once here');
  await a.flush();
  for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(late.map(f => [f.coll, f.id, f.why]), [['items', 'c1', 'changed']], 'nobody was told it wasn\'t undone');
  assert.deepEqual([sheet('frostbite', 'items').c1.qty, sheet('frostbite', 'items').c1.note], [2, 'the big bag'], 'Undo took back the other phone\'s change');
  assert.equal(a.doc('items', 'c1').note, 'the big bag', 'this copy kept the undone version over the sheet\'s');
  // a delete: deleted again on the other phone after it was brought back there, and not brought back by Undo
  const del = a.undoable(() => a.del('items', 'c1')); await a.flush();
  await b.sync(['items']);
  b.put('items', { id: 'c1', name: 'Chicken thighs', qty: 1 }); await b.flush(); b.del('items', 'c1'); await b.flush();
  assert.deepEqual(await a.undo(del, f => late.push(f)), []);
  await a.flush(); for (let i = 0; i < 5; i++) await tick();
  assert.equal(sheet('frostbite', 'items').c1._deleted, true, 'Undo brought back what the other phone deleted');
  assert.equal(a.doc('items', 'c1'), null);
});

test('Undo of a press that never left the phone sends nothing: the outbox is as it was, and a later change elsewhere stays', async () => {
  const { g, net, open, sheet } = await world();
  ticking(g);
  try {
    const a = open('larder'), b = open('larder-b'); b.app = 'larder';
    a.put('items', { id: 'rice', name: 'Rice', state: 'ok' }); await a.flush();
    noConnection(true); net.up = false;
    a.put('items', { ...a.doc('items', 'rice'), buy: 'Rice, 5 lb bag' });            // an edit waiting to go
    await a.flush();
    // Running low, made with no connection: the item and a new list entry
    const rec = a.undoable(() => { a.put('queue', { id: 'q1', item: 'rice', text: 'Rice, 5 lb bag', why: 'low', synced: false }); a.put('items', { ...a.doc('items', 'rice'), state: 'low' }); });
    await a.flush();
    const sends = net.calls;
    assert.deepEqual(await a.undo(rec), []);
    assert.equal(net.calls, sends, 'Undo of writes that never left asked the ledger');
    assert.deepEqual([a.doc('items', 'rice').state, a.doc('items', 'rice').buy, a.doc('queue', 'q1')], ['ok', 'Rice, 5 lb bag', null]);
    assert.deepEqual(a.outbox.map(o => [o.coll, o.id, o.doc?.state, o.doc?.buy]), [['items', 'rice', 'ok', 'Rice, 5 lb bag']], 'the edit before the press didn\'t stay waiting');
    // another phone changes the item meanwhile; this one gets its connection back
    b.put('items', { id: 'rice', name: 'Rice', state: 'ok', place: 'Pantry' }); await b.flush();
    noConnection(false); net.up = true;
    await a.flush();
    assert.equal(sheet('larder', 'queue').q1, undefined, 'the undone entry reached the sheet');
    assert.equal(sheet('larder', 'items').rice.state, 'ok');
  } finally { noConnection(false); }
});

test('Undo of a write on its way waits for its answer; one whose answer was lost is looked up first', async () => {
  const { g, net, open, sheet } = await world();
  ticking(g);
  const a = open('mothball'), b = open('mothball-b'); b.app = 'mothball';
  a.put('totes', { id: '02', name: 'Halloween', out: true }); await a.flush();
  let answer;
  net.hold = body => { if (body.op !== 'batch' || answer) return null; const text = JSON.stringify(post(g, body)); return new Promise(r => { answer = () => r(text); }); };
  let rec = a.undoable(() => a.put('totes', { ...a.doc('totes', '02'), out: false, packed: '2026-11-27' }));   // I packed it
  const going = a.flush(); await tick(); await tick();
  const undone = a.undo(rec);
  assert.equal(a.doc('totes', '02').out, false, 'undone before the sheet had answered');
  answer(); await going;
  assert.deepEqual(await undone, []);
  await a.flush();
  assert.equal(sheet('mothball', 'totes')['02'].out, true);
  // the answer lost on the way (Google made the write; the page never heard): looked up, and the sheet has it as sent
  net.hold = null;
  net.fail = body => body.op === 'batch' && (post(g, body), true);
  rec = a.undoable(() => a.put('totes', { ...a.doc('totes', '02'), out: false }));
  await a.flush();
  net.fail = null;
  assert.equal(sheet('mothball', 'totes')['02'].out, false);
  assert.deepEqual(await a.undo(rec), []);
  await a.flush();
  assert.equal(sheet('mothball', 'totes')['02'].out, true, 'the lost write wasn\'t taken back');
  // lost again, and another phone changed it before the look-up: not undone
  net.fail = body => body.op === 'batch' && (post(g, body), true);
  rec = a.undoable(() => a.put('totes', { ...a.doc('totes', '02'), place: 'Attic' }));
  await a.flush();
  net.fail = null;
  await b.sync(['totes']); b.put('totes', { ...b.doc('totes', '02'), place: 'Garage' }); await b.flush();
  assert.deepEqual((await a.undo(rec)).map(f => f.why), ['changed']);
  assert.equal(sheet('mothball', 'totes')['02'].place, 'Garage');
  // and with no answer to the look-up either: said, and nothing changes
  net.fail = body => body.op === 'batch' && (post(g, body), true);
  rec = a.undoable(() => a.put('totes', { ...a.doc('totes', '02'), place: 'Shed' }));
  await a.flush();
  net.up = false;
  assert.deepEqual((await a.undo(rec)).map(f => f.why), ['offline']);
  assert.equal(a.doc('totes', '02').place, 'Shed');
});

test('Undo of a write to another app\'s collection (Frostbite\'s shopping list entry) takes it back only while Home Assistant hasn\'t got it', async () => {
  const { g, props, open, sheet } = await world();
  ticking(g);
  const a = open('frostbite');
  a.put('items', { id: 'p1', name: 'Pork shoulder', qty: 1 }); await a.flush();
  const used = () => a.undoable(() => { a.queue({ op: 'put', app: 'larder', coll: 'queue', id: 'fq' + Math.random().toString(36).slice(2, 6), doc: { text: 'Pork shoulder', why: 'out', from: 'frostbite', synced: false, _updated: Date.now() } }); a.del('items', 'p1'); });
  let rec = used(); await a.flush();
  assert.deepEqual(await a.undo(rec), []); await a.flush();
  const id = rec[0].id;
  assert.deepEqual([sheet('larder', 'queue')[id]._deleted, sheet('frostbite', 'items').p1._deleted], [true, undefined]);
  // Home Assistant claims the entry before Undo: the item comes back, the entry stays, and the page is told which
  rec = used(); await a.flush();
  const e = Object.values(sheet('larder', 'queue')).find(d => d.id === rec[0].id);
  post(g, { key: props.KEY, op: 'batch', ops: [{ op: 'put', app: 'larder', coll: 'queue', id: e.id, doc: { ...e, synced: true }, ifUpdated: e._updated }] });
  const late = [];
  await a.undo(rec, f => late.push(f)); await a.flush(); for (let i = 0; i < 5; i++) await tick();
  assert.deepEqual(late.map(f => [f.app, f.coll, f.why]), [['larder', 'queue', 'changed']]);
  assert.deepEqual([sheet('larder', 'queue')[e.id].synced, sheet('larder', 'queue')[e.id]._deleted, sheet('frostbite', 'items').p1._deleted], [true, undefined, undefined]);
});

// ---- Switchboard's Needs a look (js/look.js): each app's records read through the ledger with Switchboard's key, and
// handed to the app's own attention file (here, stand-ins that say what they were given).
const stand = (colls, say) => ({ COLLS: colls, look: say });
const standIns = () => ({
  f: stand(['items', 'zones'], read => read('items').map(i => ({ text: `Freezer: ${i.name} on ${read('zones').find(z => z.id === i.zone)?.name}`, href: '#' + i.zone }))),
  m: stand(['packs'], read => read('packs').filter(p => p.weak).map(p => ({ text: `Packs: ${p.id} weak`, href: '#' + p.id }))),
  h: stand(['reports'], read => read('reports').length ? [{ text: `Rental: ${read('reports').length} new report`, href: '#/reports' }] : []),
  p: stand(['items'], read => read('items').length ? [{ text: `Larder: ${read('items').length} on the list`, href: './' }] : []),
  t: stand(['totes'], () => []),
});
async function lookWorld({ mods = standIns(), now = () => Date.now() } = {}) {
  const w = await world();
  const { Look } = await import('../js/look.js');
  const sw = w.open('switchboard'), asked = [], loads = [];
  const look = new Look({ call: b => { asked.push(structuredClone(b)); return sw.call(b); }, now,
    load: async (l, tries) => { loads.push([l, tries]); if (mods[l] instanceof Error) throw mods[l]; return mods[l]; } });
  return { ...w, sw, look, asked, loads, mods, Look };
}

test('Needs a look reads every app\'s records through the ledger, only listing them, and each app says its own lines', async () => {
  const { open, look, asked, sheets, Look } = await lookWorld();
  const f = open('frostbite'), l = open('larder'), m = open('packrat');
  f.put('zones', { id: 'top', name: 'Top basket' }); f.put('items', { id: 'a', name: 'Chili', zone: 'top' }); f.put('items', { id: 'b', name: 'Peas', zone: 'top' }); f.del('items', 'b');
  l.put('items', { id: 'rice', name: 'Rice' });   // the same collection name as Frostbite's: each app's own tab
  m.put('packs', { id: '03', weak: true }); m.put('packs', { id: '04' });
  await Promise.all([f.flush(), l.flush(), m.flush()]);
  const before = JSON.stringify(sheets);
  await look.checkAll();
  assert.deepEqual(look.lines().map(x => [x.text, x.href]), [
    ['Freezer: Chili on Top basket', 'https://frostbite.junkdrawer.works/#top'], ['Packs: 03 weak', 'https://packrat.junkdrawer.works/#03'],
    ['Larder: 1 on the list', 'https://larder.junkdrawer.works/']], 'a deleted record was handed on, or an app\'s lines are out of order');
  assert.deepEqual([...new Set(asked.map(b => b.op))], ['list'], 'Needs a look asked the ledger for something other than lists');
  assert.deepEqual(asked.map(b => `${b.app}.${b.coll}`).sort(), ['frostbite.items', 'frostbite.zones', 'larder.items', 'mothball.totes', 'packrat.packs', 'placard.reports']);
  assert.equal(JSON.stringify(sheets), before, 'the sheet changed while Switchboard read it');
  assert.deepEqual(look.down, []); assert.deepEqual(look.missing, []);
  // what each app said is kept: a page opened later shows it at once, before anything is asked
  const later = new Look({ call: () => { throw new Error('asked'); }, load: () => { throw new Error('loaded'); } });
  assert.deepEqual(later.lines().map(x => x.text), ['Freezer: Chili on Top basket', 'Packs: 03 weak', 'Larder: 1 on the list']);
  assert.ok(later.results.f.at > 0);
});

test('Needs a look asks only for what changed since, takes a delete at once, and a row cleared by hand by the next day', async t => {
  const { open, look, asked, sheets, g } = await lookWorld();
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const l = open('larder');
  l.put('items', { id: 'rice', name: 'Rice' }); l.put('items', { id: 'oats', name: 'Oats' }); l.put('items', { id: 'beans', name: 'Beans' }); await l.flush();
  await look.checkAll();
  assert.equal(look.lines().find(x => x.l === 'p').text, 'Larder: 3 on the list');
  t.mock.timers.tick(60e3);
  asked.length = 0;
  l.del('items', 'oats'); await l.flush();
  await look.checkAll();
  assert.ok(asked.every(b => b.since > 0), 'the whole of every collection was asked for again within the day');
  assert.equal(look.lines().find(x => x.l === 'p').text, 'Larder: 2 on the list', 'a record deleted in the app stayed on the card');
  const s = sheets['larder.items'], r = s.data.findIndex(x => x[0] === 'beans') + 1;
  for (let c = 0; c < 4; c++) s.data[r - 1][c] = '';
  g.onEdit({ range: s.getRange(r, 1, 1, 4) });
  t.mock.timers.tick(60e3);
  await look.checkAll();
  assert.equal(look.lines().find(x => x.l === 'p').text, 'Larder: 2 on the list', 'the same day: a list of what changed can\'t say a row went');
  t.mock.timers.tick(25 * 3600e3);
  asked.length = 0;
  await look.checkAll();
  assert.ok(asked.every(b => b.since === 0), 'not listed whole after a day');
  assert.equal(look.lines().find(x => x.l === 'p').text, 'Larder: 1 on the list');
  // a tab renamed or deleted by hand: the copy stays, as the apps keep theirs
  delete sheets['larder.items'];
  t.mock.timers.tick(25 * 3600e3);
  await look.checkAll();
  assert.equal(look.lines().find(x => x.l === 'p').text, 'Larder: 1 on the list');
});

test('with no signal, or an app whose file doesn\'t load, the last word stays with its time and the error; the others go on', async () => {
  const mods = standIns();
  const { open, look, net, loads } = await lookWorld({ mods });
  const m = open('packrat');
  m.put('packs', { id: '03', weak: true }); await m.flush();
  await look.checkAll();
  const at = look.results.m.at;
  net.up = false;
  await look.checkAll();
  assert.deepEqual(look.down, ['f', 'm', 'h', 'p', 't']);
  assert.equal(look.results.m.error.kind, 'offline');
  assert.equal(look.results.m.at, at, 'the time of the last word changed with no answer');
  assert.deepEqual(look.lines().map(x => x.text), ['Packs: 03 weak'], 'the last word went with the signal');
  assert.equal(look.oldest(look.down), at);
  net.up = true;
  // Packrat's site doesn't answer: its last word stays; the rest are up to date; asked again at a new address next time
  mods.m = new TypeError('Failed to fetch dynamically imported module');
  const fresh = new (look.constructor)({ call: b => look.call(b), load: async (l, tries) => { loads.push([l, tries]); if (mods[l] instanceof Error) throw mods[l]; return mods[l]; } });
  await fresh.checkAll();
  assert.deepEqual(fresh.down, ['m']);
  assert.equal(fresh.results.m.error.kind, 'app');
  assert.deepEqual(fresh.lines().map(x => x.text), ['Packs: 03 weak']);
  mods.m = standIns().m;
  await fresh.checkAll();
  assert.deepEqual(fresh.down, []);
  assert.deepEqual(loads.filter(([l]) => l === 'm').map(([, n]) => n).slice(-2), [0, 1], 'a file that failed was asked for at the same address again');
  // a file that isn't an attention file (a page, an older release) counts as not answering
  mods.t = { look: () => [] };
  const odd = new (look.constructor)({ call: b => look.call(b), load: async l => mods[l] });
  await odd.checkAll();
  assert.deepEqual(odd.down, ['t']);
});

test('Forget, or another ledger, drops what Switchboard read and what the apps said', async () => {
  const { open, look, sw } = await lookWorld();
  const l = open('larder');
  l.put('items', { id: 'rice', name: 'Rice' }); await l.flush();
  await look.checkAll();
  const kept = () => Object.keys(localStorage.s).filter(k => k.startsWith('switchboard.m.'));
  assert.ok(kept().includes('switchboard.m.look') && kept().includes('switchboard.m.larder.items'), kept().join());
  sw.setConfig(URL_.replace('/X/', '/Y/'), sw.cfg.key);
  assert.deepEqual(kept(), [], 'another ledger\'s card kept the old one\'s records');
  sw.setConfig(URL_, sw.cfg.key);
  await look.checkAll();
  assert.ok(kept().length > 0);
  sw.forget();
  assert.deepEqual(kept(), [], 'Forget kept the apps\' records on this device');
});

test('Forget, or another ledger saved, while a check is still asking writes nothing of the old one, and the next check reads the new one', async () => {
  const { open, sw, props, Look } = await lookWorld();
  const l = open('larder');
  l.put('items', { id: 'rice', name: 'Rice' }); await l.flush();
  // each list is asked at once and answered only when the test lets it; the other ledger (Y) is an empty sheet
  const held = [], release = () => { for (const go of held.splice(0)) go(); };
  const look = new Look({ load: async l => standIns()[l], call: async b => {
    const answer = sw.cfg.url.includes('/Y/') ? { ok: true, docs: [], time: Date.now() } : await sw.call(b);
    await new Promise(go => held.push(go));
    return answer;
  } });
  const asking = async n => { for (let i = 0; i < 200 && held.length < n; i++) await tick(); assert.equal(held.length, n, 'the lists weren\'t all asked'); };
  const kept = () => Object.keys(localStorage.s).filter(k => k.startsWith('switchboard.m.'));
  // Forget while the lists are out: their answers come back after it, and nothing is written back
  let run = look.checkAll();
  await asking(6);
  sw.forget(); look.clear();
  release(); await run;
  assert.deepEqual(kept(), [], 'the old sheet\'s records were written back after Forget');
  assert.deepEqual([look.lines(), look.down], [[], []]);
  // connected again; a check starts, and another sheet's address is saved (Test and save) before it answers
  sw.setConfig(URL_, props.KEY);
  run = look.checkAll();
  await asking(6);
  look.clear(); sw.setConfig(URL_.replace('/X/', '/Y/'), props.KEY);
  const next = look.checkAll();
  assert.notEqual(next, run, 'the check after the new address joined the old sheet\'s run');
  let done = false; Promise.all([run, next]).then(() => { done = true; });
  for (let i = 0; i < 200 && !done; i++) { release(); await tick(); }
  assert.ok(done);
  assert.deepEqual(look.lines(), [], 'the card shows the old sheet\'s lines');
  assert.deepEqual(look.get('switchboard.m.larder.items')?.docs, {}, 'the old sheet\'s records became the new one\'s copy');
  assert.ok(look.checkedAt > 0 && !look.running);
});

test('Find anything searches what each app says it holds, the kit\'s way, and Check a tag knows what each sticker is for', async () => {
  const mods = standIns();
  mods.p = { ...mods.p, things: read => read('items').map(i => ({ name: i.name, where: i.place, href: '#' + i.id, texts: [i.name, i.place] })),
    tags: read => Object.fromEntries(read('items').map(i => [i.id, { name: i.name, where: i.place }])) };
  mods.t = { ...mods.t, COLLS: ['totes'], things: read => read('totes').flatMap(t => (t.items || []).map(line => ({ name: line, where: `Tote ${t.id}`, href: '#' + t.id, texts: [line] }))),
    tags: read => Object.fromEntries(read('totes').map(t => [t.id, { name: t.name, where: `Tote ${t.id}` }])) };
  const { open, look, net } = await lookWorld({ mods });
  const l = open('larder'), m = open('mothball');
  l.put('items', { id: 'cumin', name: 'Cumin, ground', place: 'Spice drawer' }); l.put('items', { id: 'chiles', name: 'Jalapeño flakes', place: 'Spice drawer' });
  l.put('items', { id: 'gone', name: 'Spare fuses', place: 'Hall' }); l.del('items', 'gone');
  m.put('totes', { id: '03', name: 'Christmas lights', items: ['Spare fuses', 'Extension cord'] });
  await Promise.all([l.flush(), m.flush()]);
  await look.checkAll();
  const find = q => look.find(q).map(x => [x.l, x.name, x.where, x.href]);
  assert.deepEqual(find('fuses'), [['t', 'Spare fuses', 'Tote 03', 'https://mothball.junkdrawer.works/#03']], 'a deleted record was found');
  assert.deepEqual(find('jalapeno'), [['p', 'Jalapeño flakes', 'Spice drawer', 'https://larder.junkdrawer.works/#chiles']], 'accents');
  assert.deepEqual(find('drawer ground').map(x => x[1]), ['Cumin, ground'], 'words in any order, across a thing\'s texts');
  assert.deepEqual(find('zzz'), []);
  // Check a tag: a record's sticker, one with no record (not set up yet), and an app whose file doesn't say
  assert.deepEqual(look.named('p', 'cumin'), { name: 'Cumin, ground', where: 'Spice drawer' });
  assert.equal(look.named('p', 'saffron'), null);
  assert.equal(look.named('p', 'constructor'), null, 'an id that is a name every object has');
  assert.equal(look.named('f', 'top'), undefined, 'an app that doesn\'t name its stickers');
  // with no signal it searches what each app said last
  net.up = false;
  await look.checkAll();
  assert.deepEqual(look.down.length, 5);
  assert.deepEqual(find('fuses').map(x => x[1]), ['Spare fuses']);
  assert.deepEqual(look.named('t', '03'), { name: 'Christmas lights', where: 'Tote 03' });
});
