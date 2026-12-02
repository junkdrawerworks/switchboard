#!/usr/bin/env python3
"""Needs a look's Packs, Larder and Totes lines for the Dispatch morning slip, beside frostbite_slip.py and placard_slip.py.

  python3 look_slip.py URL KEY     prints the lines (32 characters wide, for a 58 mm printer), or (nothing needs a
                                   look), or a line starting Ledger: when it can't read the ledger (a wrong key or
                                   address), and then exits 1

From Dispatch's own code:  from look_slip import look_lines;  lines = look_lines(url, key)
The lines are the ones Switchboard's Needs a look card shows for Packrat, Larder and Mothball, by the apps' own rules
(each app's js/attention.js):
  Packs: 03 weak; 02 out with Neighbor 5 weeks   a pack Packrat calls weak, discharged or too high (from its newest
                                                 reading whose cells read), then a pack lent out 32 days or more
  Larder: 2 on the list                          what's on the shopping list, and Larder's notice when Home Assistant
                                                 has stopped picking the list up
  Totes: Christmas is next month. Tote 02 comes down.   the season here or next month, while a tote of it is put away
It returns [] when none of them needs a look, and never raises: an app it can't read is one line in place of its
section, such as "Packs: ledger didn't answer" (as Frostbite's "Freezer: ledger didn't answer"), so a missing section
isn't read as nothing due. An app not in use yet (no tab in the sheet) adds nothing. It gives up after about 25 seconds.
It only reads (the ledger's list, with its key), as Switchboard does."""
import datetime, functools, json, math, re, socket, sys, textwrap, threading, time, urllib.error, urllib.request

DEADLINE = 25   # seconds for every read together, so a slow ledger can't hold up the slip
APPS = (('packrat', ('packs', 'reads', 'loans')), ('larder', ('items', 'queue')), ('mothball', ('totes',)))
NO_ANSWER = {'packrat': "Packs: ledger didn't answer", 'larder': "Larder: ledger didn't answer", 'mothball': "Totes: ledger didn't answer"}

def ledger(url, key, app, coll, timeout=20):
    body = json.dumps({'op': 'list', 'app': app, 'coll': coll, 'since': 0, 'key': key}).encode()
    req = urllib.request.Request(url, data=body, headers={'Content-Type': 'text/plain'})
    with urllib.request.urlopen(req, timeout=timeout) as r:   # urllib follows Google's redirect as a GET
        j = json.load(r)
    if not j.get('ok'): raise RuntimeError(j.get('error') or 'it said no')
    return [d for d in j.get('docs') or [] if isinstance(d, dict) and not d.get('_deleted')]   # a row typed as a list isn't a record

def read(url, key, deadline=DEADLINE):
    """Each app's records from the ledger, within the deadline: {app: {coll: [records]}}, or {app: the error} for an app
    it couldn't read (the first to fail can leave the rest no time)."""
    box, end = {}, time.monotonic() + deadline
    def go():
        for app, colls in APPS:
            try:
                box[app] = {coll: ledger(url, key, app, coll, timeout=max(1, end - time.monotonic())) for coll in colls}
            except BaseException as e:
                box[app] = e
    t = threading.Thread(target=go, daemon=True)
    t.start(); t.join(deadline)
    got = dict(box)
    return {app: got.get(app, TimeoutError(f'no answer in {deadline} s')) for app, _ in APPS}

# ---- the apps' rules read records as JavaScript does: these say what it makes of a value
NAN, UNDEF = float('nan'), object()   # UNDEF: a field the record doesn't have (JavaScript's undefined)
NUM = re.compile(r'[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?')
def num(v):
    """Number(v): what JavaScript compares and subtracts (nan for what it can't read)."""
    if isinstance(v, bool): return float(v)
    if isinstance(v, (int, float)): return float(v)
    if v is None: return 0.0
    if isinstance(v, str):
        s = v.strip()
        if not s: return 0.0
        if NUM.fullmatch(s): return float(s)
        if re.fullmatch(r'0[xX][0-9a-fA-F]+', s): return float(int(s, 16))
        if re.fullmatch(r'[+-]?Infinity', s): return float(s.replace('Infinity', 'inf'))
        return NAN
    if isinstance(v, list) and len(v) < 2: return num(v[0]) if v and v[0] is not None else 0.0
    return NAN
def truthy(v):
    if v is UNDEF or v is None or v is False or v == '': return False
    if isinstance(v, (int, float)) and not isinstance(v, bool): return v == v and v != 0
    return True
def cmp(a, b):
    """1, 0 or -1 as JavaScript's > and < say for a and b, or None when both say no (a value that's no number)."""
    if isinstance(a, str) and isinstance(b, str): return (a > b) - (a < b)
    x, y = num(a), num(b)
    return None if x != x or y != y else (x > y) - (x < y)
def same(a, b):
    """a === b, for values from JSON."""
    if isinstance(a, (int, float)) and isinstance(b, (int, float)) and not isinstance(a, bool) and not isinstance(b, bool): return a == b
    return type(a) is type(b) and not isinstance(a, (list, dict)) and a == b
def text(v):
    """String(v), and what a template `${v}` writes."""
    if v is UNDEF: return 'undefined'
    if v is None: return 'null'
    if isinstance(v, bool): return 'true' if v else 'false'
    if isinstance(v, float) and v == int(v) and abs(v) < 1e21: return str(int(v))
    if isinstance(v, list): return ','.join('' if x is None else text(x) for x in v)
    if isinstance(v, dict): return '[object Object]'
    return str(v)
def byid(rs):
    """The records by number, as localeCompare(…, { numeric: true }) orders them: 2 before 10, 01 with 1."""
    def key(r):
        out = []
        for d, c in re.findall(r'([0-9]+)|(.)', text(r.get('id', UNDEF)), re.S):
            out.append((1, int(d), '') if d else (2 if c.isalnum() else 0, 0, c.casefold()))
        return out
    return sorted(rs, key=key)
def get(r, k): return r.get(k, UNDEF) if isinstance(r, dict) else UNDEF

# ---- days, as the kit's ui.js counts them (local time, whole days on the calendar)
def parse_day(s):
    """parseDay(): local midnight of the day written, each part as Number() reads it (a month or day of 0, or none, is
    1; one past the end rolls on), or None for one JavaScript can't place."""
    p = text(s).split('-')
    y, m, d = num(p[0]), num(p[1]) if len(p) > 1 else NAN, num(p[2]) if len(p) > 2 else NAN
    m, d = (m if truthy(m) else 1), (d if truthy(d) else 1)
    if any(x != x or math.isinf(x) for x in (y, m, d)): return None
    months = int(y) * 12 + int(m) - 1
    try: return datetime.date(months // 12, months % 12 + 1, 1) + datetime.timedelta(days=int(d) - 1)
    except (ValueError, OverflowError): return None
def days_since(day, today):
    """daysSince(): whole days from the day to today, None for none (or one it can't place)."""
    if not truthy(day): return None
    a = parse_day(day)
    return None if a is None else (today - a).days
def months_since(day, today):
    a = parse_day(day)
    return (today.year - a.year) * 12 + (today.month - a.month) - (1 if today.day < a.day else 0)
def age_text(day, today):
    """ageText(): 'today', '3 days', '5 wk', '2 mo', '2.5 yr'."""
    d = days_since(day, today)
    if d is None: return ''
    if d < 1: return 'today'
    if d < 14: return '1 day' if d == 1 else f'{d} days'
    if d < 61: return f'{math.floor(d / 7 + 0.5)} wk'
    m = months_since(day, today)
    if m < 24: return f'{m} mo'
    if m % 12 and m < 120: t = (20 * m + 12) // 24; return f'{t // 10}.{t % 10} yr'   # toFixed(1), halves up
    return f'{(m + 6) // 12} yr'

# ---- Packrat (js/packs.js, js/attention.js)
SPREAD_WEAK, CELL_LOW, CELL_HIGH = 100, 2500, 4250   # mV: Cellmate's own limits (packs.js SPREAD and CELL)
LONG_LOAN = 32   # days: out over a month (packs.js LONG_LOAN, the first day the kit says 5 wk)
def has_cells(r):
    c = get(r, 'cells')
    return (isinstance(c, (list, str)) and len(c) > 0) or get(r, 'spreadmV') not in (None, UNDEF)
def bad(r):
    """health()'s short word when Packrat calls the reading bad (discharged, too high, weak), or None."""
    if r is None: return None
    c, spread = get(r, 'cells'), get(r, 'spreadmV')
    cs = c if isinstance(c, (list, str)) and len(c) > 0 else None
    if spread in (None, UNDEF) and cs is None: return None
    vals = [num(x) for x in (list(cs) if isinstance(cs, str) else cs or [])]
    lo = NAN if any(v != v for v in vals) else min(vals, default=0.0)
    hi = NAN if any(v != v for v in vals) else max(vals, default=0.0)
    s = (hi - lo) if spread in (None, UNDEF) else spread
    if cs is not None and lo < CELL_LOW: return 'discharged'
    if cs is not None and hi > CELL_HIGH: return 'too high'
    if cmp(s, SPREAD_WEAK) == 1: return 'weak'
    if same(get(r, 'verdict'), 'bad'): return 'weak'
    return None
def pack_when(r):
    for k in ('at', '_updated'):
        if truthy(get(r, k)): return get(r, k)
    return 0
def newest_first(rs, when):
    diff = lambda a, b: num(when(b)) - num(when(a))
    return sorted(rs, key=functools.cmp_to_key(lambda a, b: 0 if diff(a, b) != diff(a, b) else (diff(a, b) > 0) - (diff(a, b) < 0)))
def last_cells(pack, reads):
    """lastCells(readsFor()): the pack's newest reading whose cells read."""
    if not truthy(get(pack, 'rom')): return None
    return next((r for r in newest_first([r for r in reads if same(get(r, 'rom'), get(pack, 'rom'))], pack_when) if has_cells(r)), None)
def open_loan(pack, loans):
    mine = [l for l in loans if same(get(l, 'pack'), get(pack, 'id')) and not truthy(get(l, 'back'))]
    return sorted(mine, key=lambda l: text(get(l, 'out')), reverse=True)[0] if mine else None
def packs_lines(packs, reads, loans, today):
    """attention.js look(): 'Packs: 03 weak; 02 out with Neighbor 5 weeks', or nothing."""
    live, parts = byid([p for p in packs if not truthy(get(p, 'retired'))]), []
    for p in live:
        try:
            word = bad(last_cells(p, reads))
            if word: parts.append(f"{text(get(p, 'id'))} {word}")
        except Exception: continue   # one odd record leaves only itself off
    for p in live:
        try:
            l = open_loan(p, loans)
            d = days_since(get(l, 'out'), today) if l else None
            if d is not None and d >= LONG_LOAN:
                words = re.sub(r' yr$', ' years', re.sub(r' mo$', ' months', re.sub(r' wk$', ' weeks', age_text(get(l, 'out'), today))))
                parts.append(f"{text(get(p, 'id'))} out with {text(get(l, 'who'))} {words}")
        except Exception: continue
    return ['Packs: ' + '; '.join(parts)] if parts else []

# ---- Larder (js/stock.js, js/attention.js)
REAL = 1577836800000          # 1 Jan 2020 in ms: an older time isn't one (Pinch before its clock)
HA_LATE = 30 * 60000          # an entry waiting half an hour: Home Assistant has stopped picking the list up
MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
def stock_when(r):
    """stock.js when(): an entry's own time, or when the ledger got it (a Pinch with no clock sends at 1)."""
    if cmp(get(r, 'at'), 1) == 1: return get(r, 'at')
    return get(r, '_updated') if truthy(get(r, '_updated')) else 0
def since_at(item): return get(item, 'stateAt') if truthy(get(item, 'stateAt')) else 0
def listed(item, queue):
    """On the list: marked low or out, or listed by Pinch since its last restock (pinchLow), unless ticked off Home
    Assistant's list since it went on (listBought)."""
    state, iid = get(item, 'state'), get(item, 'id')
    low = same(state, 'low') or same(state, 'out')
    mine = [q for q in queue if same(get(q, 'item'), iid) and not truthy(get(q, '_deleted'))]
    if low and any(cmp(get(q, 'bought'), 0) == 1 and cmp(stock_when(q), since_at(item)) in (0, 1) for q in mine): return False
    if low: return True
    if (state if truthy(state) else 'ok') != 'ok': return False
    return any(same(get(q, 'why'), 'pinch') and cmp(stock_when(q), since_at(item)) == 1 for q in mine)
def clock(d): return f'{d.hour % 12 or 12}:{d.minute:02d} {"am" if d.hour < 12 else "pm"}'
def ha_notice(queue, now):
    """haStatus()'s first line when Home Assistant has stopped picking the list up, or None. now: a local datetime."""
    live = [q for q in queue if not truthy(get(q, '_deleted'))]
    stamp = lambda q: get(q, '_updated') if cmp(get(q, '_updated'), REAL) == 1 else stock_when(q)
    sent = [num(stamp(q)) for q in live if not truthy(get(q, 'synced'))]
    picked = [num(t) for t in (stamp(q) for q in live if truthy(get(q, 'synced'))) if cmp(t, REAL) == 1]
    last = (NAN if any(t != t for t in picked) else max(picked)) if picked else 0
    ms = now.timestamp() * 1000
    low = NAN if any(t != t for t in sent) else min(sent, default=NAN)
    if not (sent and ms - low > HA_LATE and ms - last > HA_LATE): return None
    if not truthy(last): return 'Home Assistant hasn\'t picked anything up yet.'
    d = datetime.datetime.fromtimestamp(last / 1000)
    days = (now.date() - d.date()).days
    when = clock(d) if days < 1 else f'{MON[d.month - 1]} {d.day}{"" if d.year == now.year else ", " + str(d.year)} ({"1 day" if days == 1 else str(days) + " days"})'
    return f'Home Assistant hasn\'t picked up the list since {when}.'
def larder_lines(items, queue, now):
    """attention.js look(): 'Larder: 2 on the list', then Larder's notice when Home Assistant has stopped picking up."""
    n = 0
    for it in items:
        try: n += listed(it, queue)
        except Exception: continue
    notice = ha_notice(queue, now)
    return ([f'Larder: {n} on the list'] if n else []) + ([f'Larder: {notice}'] if notice else [])

# ---- Mothball (js/totes.js, js/sample.js, js/attention.js)
SEASONS = [('halloween', 'Halloween', 10), ('thanksgiving', 'Thanksgiving', 11), ('christmas', 'Christmas', 12), ('winter', 'Winter', 1),
           ('spring', 'Spring', 4), ('summer', 'Summer', 6), ('other', 'Any time', 0)]
def months_until(month, today): return (month - 1 - (today.month - 1) + 12) % 12 if month else 99
def is_out(t):
    """Out of storage: the last I unpacked it / I packed it, or, saved before those, the later of its two dates."""
    if isinstance(get(t, 'out'), bool): return get(t, 'out')
    return truthy(get(t, 'unpacked')) and (not truthy(get(t, 'packed')) or cmp(get(t, 'unpacked'), get(t, 'packed')) == 1)
def totes_lines(totes, today):
    """attention.js look() (totes.js comingDown): 'Totes: Christmas is next month. Totes 01 and 02 come down.'"""
    totes = byid(totes)
    for key, name, month in sorted([s for s in SEASONS if months_until(s[2], today) <= 1], key=lambda s: months_until(s[2], today)):
        ids = []
        for t in totes:
            try:
                if same(get(t, 'season'), key) and not is_out(t): ids.append(text(get(t, 'id')))
            except Exception: continue
        if ids:
            names = f'Tote {ids[0]}' if len(ids) < 2 else f'Totes {", ".join(ids[:-1])} and {ids[-1]}'
            return [f'Totes: {name} {"is here" if months_until(month, today) == 0 else "is next month"}. {names} {"come" if len(ids) > 1 else "comes"} down.']
    return []

# ---- the slip
NB = '\xa0'   # a space the wrap won't break at
def wrap(line, width):
    """32 columns, the rest indented; a number stays with the word after it ('03 weak', '5 weeks', '02 comes')."""
    return [l.replace(NB, ' ') for l in textwrap.wrap(re.sub(r'(?<=[0-9]) (?=\S)', NB, line), width, subsequent_indent='  ', break_on_hyphens=False)]

def sections(data, now):
    """Each app's lines from what read() gave (an app's error: its one line), unwrapped, in the card's order."""
    rules = {'packrat': lambda d: packs_lines(d['packs'], d['reads'], d['loans'], now.date()),
             'larder': lambda d: larder_lines(d['items'], d['queue'], now), 'mothball': lambda d: totes_lines(d['totes'], now.date())}
    out = []
    for app, _ in APPS:
        if isinstance(data.get(app), BaseException) or app not in data: out.append(NO_ANSWER[app]); continue
        try: out += rules[app](data[app])
        except Exception: continue
    return out

def slip(data, width=32, now=None):
    """The slip's lines from what read() gave: each app's, wrapped, or []."""
    now = now or datetime.datetime.now()
    return [l for s in sections(data, now) for l in wrap(s, width)]

def look_lines(url, key, width=32, now=None, deadline=DEADLINE):
    try:
        return slip(read(url, key, deadline), width=width, now=now)
    except Exception:
        return []

def why(e):
    """What went wrong reading the ledger, in a few words for the Ledger: line."""
    if isinstance(e, RuntimeError): return str(e)                                   # the ledger's own answer: bad key, ...
    if isinstance(e, urllib.error.HTTPError): return f"couldn't reach it (HTTP {e.code})"
    if isinstance(e, urllib.error.URLError): return f"couldn't reach it ({e.reason})"
    if isinstance(e, (TimeoutError, socket.timeout)): return f"couldn't reach it ({e or 'timed out'})"
    if isinstance(e, ValueError): return 'got a web page, not the ledger (check the address ends /exec and access is Anyone)'
    return f"couldn't reach it ({e})"

if __name__ == '__main__':
    if len(sys.argv) != 3: sys.exit(__doc__)
    data = read(sys.argv[1], sys.argv[2])
    errors = [e for e in data.values() if isinstance(e, BaseException)]
    if errors:
        print('Ledger: ' + why(errors[0])); sys.exit(1)
    print('\n'.join(slip(data)) or '(nothing needs a look)')
