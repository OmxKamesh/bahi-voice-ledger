// Ledger: an append-only list of entries. Balances and stock are always
// derived from it, so "undo" is just marking an entry as undone.
const KEY = 'bahi-ledger-v1';
const DAY = 86400000;

export const norm = (s = '') =>
  s.toLowerCase().replace(/(^|\s)(जी|भाई|भैया|साहब|दीदी)(?=\s|$)/g, ' ').replace(/\b(ji|bhai|bhaiya|sahab|saab|didi|ben|da)\b/g, '').replace(/[^a-z0-9ऀ-ॿঀ-৿ ]/g, '').replace(/\s+/g, ' ').trim();

const title = (s = '') => s.trim().replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

function seed() {
  const now = Date.now();
  const e = (daysAgo, x) => ({ id: crypto.randomUUID(), ts: now - daysAgo * DAY, undone: false, ...x });
  return {
    reorder: { 'parle-g': 5, 'tata salt': 10, 'fortune oil 1l': 6, 'maggi': 8, 'surf excel 1kg': 4 },
    entries: [
      e(20, { type: 'stock_in', item: 'Parle-G', qty: 20, unit: 'carton' }),
      e(20, { type: 'stock_in', item: 'Tata Salt', qty: 40, unit: 'packet' }),
      e(20, { type: 'stock_in', item: 'Fortune Oil 1L', qty: 24, unit: 'bottle' }),
      e(20, { type: 'stock_in', item: 'Maggi', qty: 30, unit: 'packet' }),
      e(20, { type: 'stock_in', item: 'Surf Excel 1kg', qty: 12, unit: 'packet' }),
      e(18, { type: 'credit', name: 'Ramesh', amount: 1200, item: 'rashan' }),
      e(16, { type: 'credit', name: 'Sunita Didi', amount: 640, item: 'tel aur namak' }),
      e(12, { type: 'payment', name: 'Ramesh', amount: 500 }),
      e(9, { type: 'credit', name: 'Mohan', amount: 310, item: 'Maggi' }),
      e(6, { type: 'sale', item: 'Parle-G', qty: 9, unit: 'carton' }),
      e(5, { type: 'sale', item: 'Fortune Oil 1L', qty: 17, unit: 'bottle' }),
      e(4, { type: 'sale', item: 'Maggi', qty: 6, unit: 'packet' }),
      e(3, { type: 'sale', item: 'Parle-G', qty: 7, unit: 'carton' }),
      e(1, { type: 'sale', item: 'Tata Salt', qty: 5, unit: 'packet' }),
    ],
  };
}

export function load() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.entries)) return s;
  } catch { /* fall through */ }
  const s = seed();
  save(s);
  return s;
}
export const save = (s) => localStorage.setItem(KEY, JSON.stringify(s));
export const reset = () => { localStorage.removeItem(KEY); return load(); };

const live = (s) => s.entries.filter((x) => !x.undone);

export function customers(s) {
  const map = new Map();
  for (const x of live(s)) {
    if (x.type !== 'credit' && x.type !== 'payment') continue;
    const k = norm(x.name);
    const c = map.get(k) || { key: k, name: x.name, balance: 0, lastCredit: 0, lastPayment: 0 };
    if (x.type === 'credit') { c.balance += x.amount; c.lastCredit = Math.max(c.lastCredit, x.ts); }
    else { c.balance -= x.amount; c.lastPayment = Math.max(c.lastPayment, x.ts); }
    map.set(k, c);
  }
  return [...map.values()].sort((a, b) => b.balance - a.balance);
}

export function stock(s) {
  const map = new Map();
  for (const x of live(s)) {
    if (x.type !== 'stock_in' && x.type !== 'sale') continue;
    const k = norm(x.item);
    const it = map.get(k) || { key: k, item: x.item, unit: x.unit, qty: 0, sold7: 0 };
    it.qty += x.type === 'stock_in' ? x.qty : -x.qty;
    if (x.type === 'sale' && Date.now() - x.ts < 7 * DAY) it.sold7 += x.qty;
    map.set(k, it);
  }
  return [...map.values()].map((it) => ({ ...it, reorderAt: s.reorder?.[it.key] ?? 5 })).sort((a, b) => a.item.localeCompare(b.item));
}

// Match a spoken name or item to an existing one so "Ramesh ji" and "ramesh" are the same person.
export function match(list, field, spoken) {
  const k = norm(spoken);
  if (!k) return null;
  return list.find((x) => x.key === k) || list.find((x) => x.key.startsWith(k) || k.startsWith(x.key)) || null;
}

// Validate and normalise a proposed entry. Returns { entry, readback, warnings } or { error }.
export function propose(s, p) {
  const type = p.type;
  const amount = p.amount != null ? Math.round(Number(p.amount)) : undefined;
  const qty = p.qty != null ? Number(p.qty) : undefined;
  if (type === 'credit' || type === 'payment') {
    if (!p.name) return { error: 'Customer name missing. Ask who.' };
    if (!(amount > 0)) return { error: 'Amount missing or not a positive number. Ask the amount.' };
    if (amount > 200000) return { error: 'Amount above ₹2,00,000 looks wrong. Ask again.' };
    const known = match(customers(s), 'name', p.name);
    const name = known ? known.name : title(p.name);
    const warnings = [];
    if (!known) warnings.push('new_customer');
    if (type === 'payment' && known && amount > known.balance) warnings.push('payment_exceeds_due');
    const entry = { type, name, amount, item: p.item ? String(p.item) : undefined };
    const after = (known?.balance || 0) + (type === 'credit' ? amount : -amount);
    return { entry, warnings, balanceAfter: after };
  }
  if (type === 'stock_in' || type === 'sale') {
    if (!p.item) return { error: 'Item name missing. Ask which item.' };
    if (!(qty > 0)) return { error: 'Quantity missing. Ask how many.' };
    const known = match(stock(s), 'item', p.item);
    const item = known ? known.item : title(p.item);
    const unit = p.unit || known?.unit || 'piece';
    const warnings = [];
    if (!known) warnings.push('new_item');
    if (type === 'sale' && known && qty > known.qty) warnings.push('sale_exceeds_stock');
    const after = (known?.qty || 0) + (type === 'stock_in' ? qty : -qty);
    return { entry: { type, item, qty, unit }, warnings, stockAfter: after };
  }
  return { error: 'Unknown entry type.' };
}

export function commit(s, entry) {
  const full = { id: crypto.randomUUID(), ts: Date.now(), undone: false, ...entry };
  const next = { ...s, entries: [...s.entries, full] };
  save(next);
  return { state: next, entry: full };
}

export function undoLast(s) {
  const idx = [...s.entries].reverse().findIndex((x) => !x.undone);
  if (idx < 0) return { state: s, entry: null };
  const i = s.entries.length - 1 - idx;
  const entries = s.entries.map((x, j) => (j === i ? { ...x, undone: true } : x));
  const next = { ...s, entries };
  save(next);
  return { state: next, entry: s.entries[i] };
}

export function brief(s) {
  const now = Date.now();
  const st = stock(s);
  const low = st.filter((x) => x.qty <= x.reorderAt).map((x) => ({ item: x.item, qty: x.qty, unit: x.unit }));
  const slow = st.filter((x) => x.qty > x.reorderAt && x.sold7 === 0).map((x) => ({ item: x.item, qty: x.qty, unit: x.unit }));
  const overdue = customers(s)
    .filter((c) => c.balance > 0 && now - Math.max(c.lastPayment, c.lastCredit) > 7 * DAY)
    .map((c) => ({ name: c.name, due: c.balance, days: Math.floor((now - Math.max(c.lastPayment, c.lastCredit)) / DAY) }));
  const top = [...st].sort((a, b) => b.sold7 - a.sold7).filter((x) => x.sold7 > 0).slice(0, 3).map((x) => ({ item: x.item, sold7: x.sold7, unit: x.unit }));
  const totalDue = customers(s).reduce((a, c) => a + Math.max(0, c.balance), 0);
  return { low, slow, overdue, top, totalDue };
}

export const rupees = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

export function describe(e) {
  if (!e) return '';
  switch (e.type) {
    case 'credit': return `${e.name} ko ${rupees(e.amount)} udhaar${e.item ? ` (${e.item})` : ''}`;
    case 'payment': return `${e.name} se ${rupees(e.amount)} wapas mile`;
    case 'stock_in': return `${e.item}: ${e.qty} ${e.unit} aaye`;
    case 'sale': return `${e.item}: ${e.qty} ${e.unit} bike`;
    default: return '';
  }
}
