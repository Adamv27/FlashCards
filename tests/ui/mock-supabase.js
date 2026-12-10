// In-memory stand-in for supabase-js, used by tests/ui/index.html to exercise the UI
// without a real account. Supports only the query-builder calls the app uses.

const USER = { id: 'u1', email: 'demo@example.com' };
const now = Date.now();
const iso = (ms) => new Date(ms).toISOString();
let seq = 0;
const uid = () => `id${++seq}`;

const db = {
  decks: [{ id: 'd1', user_id: 'u1', name: 'Spanish basics', description: 'Common words', created_at: iso(now - 1e6) }],
  cards: [],
  reviews: [],
};
const words = [['hola', 'hello'], ['gato', 'cat'], ['perro', 'dog'], ['casa', 'house'], ['agua', 'water']];
words.forEach(([f, b], i) => db.cards.push(cardRow({ deck_id: 'd1', front: f, back: b, created_at: iso(now - 1e5 + i) })));
// One review card already due
db.cards.push(cardRow({ deck_id: 'd1', front: 'libro', back: 'book', state: 'review', interval_days: 10, ease: 2.5, due: iso(now - 3600e3), reps: 4 }));
window.__db = db;

function cardRow(p) {
  return {
    id: uid(), user_id: 'u1', state: 'new', step: 0, ease: 2.5, interval_days: 0, due: iso(Date.now()),
    reps: 0, lapses: 0, last_reviewed_at: null, created_at: iso(Date.now()), ...p,
  };
}

const defaults = {
  decks: (p) => ({ id: uid(), user_id: 'u1', description: '', created_at: iso(Date.now()), ...p }),
  cards: cardRow,
  reviews: (p) => ({ id: ++seq, user_id: 'u1', reviewed_at: iso(Date.now()), ...p }),
};

const val = (v) => (typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) ? Date.parse(v) : v);

class Query {
  constructor(table) { Object.assign(this, { table, op: 'select', filters: [], sel: '', mode: null }); }
  select(s = '*') { this.sel = s; return this; }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  _f(col, fn) { this.filters.push((r) => fn(val(col.includes('.') ? r[col.split('.')[0]]?.[col.split('.')[1]] : r[col]))); return this; }
  eq(c, v) { return this._f(c, (x) => x === val(v)); }
  neq(c, v) { return this._f(c, (x) => x !== val(v)); }
  lte(c, v) { return this._f(c, (x) => x <= val(v)); }
  gte(c, v) { return this._f(c, (x) => x >= val(v)); }
  order(c, { ascending = true } = {}) { this.ord = [c, ascending]; return this; }
  range(a, b) { this.rng = [a, b]; return this; }
  limit(n) { this.lim = n; return this; }
  single() { this.mode = 'single'; return this; }
  maybeSingle() { this.mode = 'maybe'; return this; }
  then(res, rej) { return Promise.resolve().then(() => this.exec()).then(res, rej); }

  exec() {
    const rows = db[this.table];
    const join = (r) => (this.table === 'reviews' && this.sel.includes('cards!inner')
      ? { ...r, cards: { deck_id: db.cards.find((c) => c.id === r.card_id)?.deck_id } } : { ...r });
    let out;
    if (this.op === 'insert') {
      out = [].concat(this.payload).map((p) => { const r = defaults[this.table](p); rows.push(r); return r; });
    } else {
      let matched = rows.map(join).filter((r) => this.filters.every((f) => f(r)));
      if (this.op === 'update') {
        matched.forEach((m) => Object.assign(rows.find((r) => r.id === m.id), this.payload));
      } else if (this.op === 'delete') {
        const ids = new Set(matched.map((m) => m.id));
        db[this.table] = rows.filter((r) => !ids.has(r.id));
        if (this.table === 'decks') db.cards = db.cards.filter((c) => !ids.has(c.deck_id));
      }
      out = matched;
    }
    out = out.map((r) => ({ ...r }));
    if (this.ord) {
      const [c, asc] = this.ord;
      out.sort((a, b) => (val(a[c]) > val(b[c]) ? 1 : val(a[c]) < val(b[c]) ? -1 : 0) * (asc ? 1 : -1));
    }
    if (this.rng) out = out.slice(this.rng[0], this.rng[1] + 1);
    if (this.lim != null) out = out.slice(0, this.lim);
    if (this.mode) return { data: out[0] ?? null, error: this.mode === 'single' && !out[0] ? { message: 'no rows' } : null };
    return { data: out, error: null };
  }
}

export function createClient() {
  let session = { user: USER };
  const listeners = [];
  return {
    from: (t) => new Query(t),
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: (fn) => listeners.push(fn),
      signOut: async () => { session = null; listeners.forEach((fn) => fn('SIGNED_OUT', null)); return { error: null }; },
      signInWithPassword: async () => { session = { user: USER }; listeners.forEach((fn) => fn('SIGNED_IN', session)); return { error: null }; },
      signUp: async () => ({ data: { session: null }, error: null }),
    },
  };
}
