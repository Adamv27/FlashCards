import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { schedule, previewIntervals, formatInterval, DEFAULTS, RATING } from './srs.js';

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const app = document.getElementById('app');

let session = null;
let routeToken = 0;          // increments on each navigation; stale async renders bail out
let cleanup = () => {};      // teardown for the current view (e.g. keyboard handlers)
let pendingWrites = Promise.resolve();   // study answers still being saved

// ---------- helpers ----------

function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'disabled' || k === 'checked' || k === 'hidden') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function mount(token, ...nodes) {
  if (token !== routeToken) return false;
  app.replaceChildren(...nodes.filter((n) => n != null && n !== false));
  return true;
}

// Stroke icons (Lucide-style paths, 24×24 grid).
const ICONS = {
  plus: ['M12 5v14', 'M5 12h14'],
  search: ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16z', 'm21 21-4.3-4.3'],
  pencil: ['M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z', 'm15 5 4 4'],
  trash: ['M3 6h18', 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6', 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2', 'M10 11v6', 'M14 11v6'],
  arrowLeft: ['m12 19-7-7 7-7', 'M19 12H5'],
  chevronRight: ['m9 18 6-6-6-6'],
  play: ['M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z'],
  layers: ['M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z', 'm2 12.65 9.17 4.16a2 2 0 0 0 1.66 0L22 12.65', 'm2 17.65 9.17 4.16a2 2 0 0 0 1.66 0L22 17.65'],
  check: ['M20 6 9 17l-5-5'],
  clock: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 6v6l4 2'],
  alert: ['M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z', 'M12 8v4', 'M12 16h.01'],
  logOut: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4', 'm16 17 5-5-5-5', 'M21 12H9'],
};
const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  const filled = name === 'play';
  const attrs = {
    viewBox: '0 0 24 24', width: size, height: size, class: 'icon', 'aria-hidden': 'true',
    fill: filled ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': filled ? 1.5 : 2,
    'stroke-linecap': 'round', 'stroke-linejoin': 'round',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const d of ICONS[name]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

function brandMark(size = 28) {
  const span = h('span', { class: 'brand-mark', 'aria-hidden': 'true' });
  span.innerHTML = `<svg viewBox="0 0 32 32" width="${size}" height="${size}"><rect width="32" height="32" rx="8" fill="currentColor"/><rect x="11.5" y="7" width="15" height="11" rx="2" fill="#fff" opacity=".5" transform="rotate(12 19 12.5)"/><rect x="5.5" y="11.5" width="16" height="12" rx="2" fill="#fff"/><rect x="8.5" y="15.25" width="9" height="1.75" rx=".875" fill="currentColor"/><rect x="8.5" y="18.75" width="5.5" height="1.75" rx=".875" fill="currentColor" opacity=".45"/></svg>`;
  return span;
}

let toastTimer;
function toast(message, kind = '') {
  const el = document.getElementById('toast');
  el.replaceChildren(icon(kind === 'error' ? 'alert' : 'check'), h('span', null, message));
  el.className = `toast ${kind}`;
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), kind === 'error' ? 5000 : 2500);
}

function fail(err) {
  console.error(err);
  toast(err?.message || String(err), 'error');
}

/**
 * A modal dialog with Cancel / confirm buttons. Resolves true once onConfirm succeeds,
 * false if dismissed. onConfirm may return false to keep the dialog open, or throw to
 * show the error inside the dialog.
 */
function modal({ title, message, body, confirmLabel = 'Confirm', danger = false, onConfirm = () => {} }) {
  return new Promise((resolve) => {
    let result = false;
    const error = h('div', { class: 'msg error', hidden: true });
    const ok = h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'submit' }, confirmLabel);
    const cancel = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => dlg.close() }, 'Cancel');
    const dlg = h('dialog', { class: 'modal', onclose: () => { dlg.remove(); resolve(result); } },
      h('form', {
        class: 'modal-panel',
        onsubmit: async (e) => {
          e.preventDefault();
          ok.disabled = true;
          error.hidden = true;
          try {
            if ((await onConfirm()) === false) return;
            result = true;
            dlg.close();
          } catch (err) {
            error.textContent = err?.message || String(err);
            error.hidden = false;
          } finally {
            ok.disabled = false;
          }
        },
      },
        h('div', { class: 'modal-head' }, h('h2', null, title), message ? h('p', null, message) : null),
        body ? h('div', { class: 'modal-content' }, body) : null,
        error,
        h('div', { class: 'modal-actions' }, cancel, ok),
      ),
    );
    // Click on the backdrop (outside the panel) dismisses.
    let downOnBackdrop = false;
    dlg.addEventListener('pointerdown', (e) => (downOnBackdrop = e.target === dlg));
    dlg.addEventListener('click', (e) => { if (downOnBackdrop && e.target === dlg) dlg.close(); });
    document.body.append(dlg);
    dlg.showModal();
    (dlg.querySelector('input, textarea') || (danger ? cancel : ok)).focus();
  });
}

function field(label, input, hint) {
  return h('div', { class: 'field' },
    h('label', { for: input.id || null }, label),
    input,
    hint ? h('div', { class: 'hint' }, hint) : null,
  );
}

function stat(label, value, cls = '') {
  return h('div', { class: `stat ${cls}` },
    h('div', { class: 'stat-label' }, cls ? h('span', { class: 'dot' }) : null, label),
    h('div', { class: 'stat-value' }, value),
  );
}

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function endOfToday() { const d = new Date(); d.setHours(23, 59, 59, 999); return d; }
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Fetch every row of a query, paging past PostgREST's row limit. */
async function fetchAll(build, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

/** New cards already introduced today, keyed by deck id. */
async function newIntroducedToday(deckId) {
  let q = () => {
    let query = sb.from('reviews')
      .select('card_id, cards!inner(deck_id)')
      .eq('prev_state', 'new')
      .gte('reviewed_at', startOfToday().toISOString());
    if (deckId) query = query.eq('cards.deck_id', deckId);
    return query;
  };
  const rows = await fetchAll(q);
  const seen = new Map();
  for (const r of rows) {
    const d = r.cards.deck_id;
    if (!seen.has(d)) seen.set(d, new Set());
    seen.get(d).add(r.card_id);
  }
  return new Map([...seen].map(([d, set]) => [d, set.size]));
}

/** New / Learning / Due pills. With labels on the deck list, numbers only while studying. */
function countPills(n, l, r, withLabels = false) {
  const pill = (count, cls, label) => h('span', { class: `count ${cls}${count ? '' : ' zero'}`, title: label },
    count, withLabels ? h('span', { class: 'lbl' }, label.toLowerCase()) : null);
  return [pill(n, 'new', 'New'), pill(l, 'learn', 'Learning'), pill(r, 'due', 'Due')];
}

function dueLabel(card) {
  if (card.state === 'new') return 'Not studied yet';
  const ms = new Date(card.due) - Date.now();
  if (card.state === 'review') {
    const days = Math.floor((new Date(card.due) - startOfToday()) / 86400000);
    if (days <= 0) return 'Due today';
    return `Due in ${formatInterval(days * 86400000)}`;
  }
  return ms <= 0 ? 'Due now' : `Due in ${formatInterval(ms)}`;
}

/** A stable hue per deck name, for its avatar tile. */
function deckHue(name) {
  const hues = [222, 262, 152, 28, 335, 190, 45];
  let sum = 0;
  for (const ch of name) sum = (sum * 31 + ch.codePointAt(0)) >>> 0;
  return hues[sum % hues.length];
}

function notFound(token) {
  mount(token, h('div', { class: 'panel empty-state' },
    h('div', { class: 'empty-icon' }, icon('alert', 22)),
    h('h3', null, 'Deck not found'),
    h('p', null, 'It may have been deleted.'),
    h('a', { class: 'btn btn-secondary', href: '#/' }, icon('arrowLeft'), 'Back to decks'),
  ));
}

// ---------- router ----------

async function route() {
  cleanup();
  cleanup = () => {};
  const token = ++routeToken;

  const topbar = document.getElementById('topbar');
  topbar.hidden = !session;
  document.body.classList.toggle('signed-out', !session);
  const email = session?.user?.email ?? '';
  document.getElementById('user-email').textContent = email;
  document.getElementById('user-avatar').textContent = (email[0] || '?').toUpperCase();

  if (!session) return renderAuth(token);

  let hash = location.hash.slice(1);
  if (hash.includes('access_token') || hash.includes('error=')) {
    history.replaceState(null, '', location.pathname);
    hash = '';
  }
  const [, view, id] = (hash || '/').split('/');
  try {
    if (view === 'deck' && id) return await renderDeck(token, id);
    if (view === 'study' && id) return await renderStudy(token, id);
    return await renderDecks(token);
  } catch (err) {
    fail(err);
    mount(token, h('div', { class: 'panel empty-state' },
      h('div', { class: 'empty-icon' }, icon('alert', 22)),
      h('h3', null, 'Something went wrong'),
      h('p', null, 'The page couldn’t be loaded. Check your connection and try again.'),
      h('a', { class: 'btn btn-secondary', href: '#/' }, 'Back to decks'),
    ));
  }
}

// ---------- auth ----------

function renderAuth(token) {
  let mode = 'signin';
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'email', placeholder: 'you@example.com', required: true });
  const password = h('input', { type: 'password', id: 'password', minlength: '6', required: true });
  const pwHint = h('div', { class: 'hint' }, 'At least 6 characters.');
  const msg = h('div', { class: 'msg', hidden: true });
  const submit = h('button', { class: 'btn btn-primary btn-lg btn-block', type: 'submit' });
  const heading = h('h1');
  const sub = h('p', { class: 'subtitle' });
  const tabIn = h('button', { type: 'button', onclick: () => setMode('signin') }, 'Sign in');
  const tabUp = h('button', { type: 'button', onclick: () => setMode('signup') }, 'Create account');

  function setMode(m) {
    mode = m;
    tabIn.classList.toggle('active', m === 'signin');
    tabUp.classList.toggle('active', m === 'signup');
    heading.textContent = m === 'signin' ? 'Welcome back' : 'Create your account';
    sub.textContent = m === 'signin' ? 'Sign in to pick up where you left off.' : 'Start learning with spaced repetition.';
    submit.textContent = m === 'signin' ? 'Sign in' : 'Create account';
    password.autocomplete = m === 'signin' ? 'current-password' : 'new-password';
    pwHint.hidden = m === 'signin';
    msg.hidden = true;
  }
  function show(text, kind) {
    msg.textContent = text;
    msg.className = `msg ${kind}`;
    msg.hidden = false;
  }

  async function onSubmit(e) {
    e.preventDefault();
    submit.disabled = true;
    try {
      if (mode === 'signin') {
        const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
        if (error) throw error;
      } else {
        const { data, error } = await sb.auth.signUp({
          email: email.value.trim(),
          password: password.value,
          options: { emailRedirectTo: location.origin + location.pathname },
        });
        if (error) throw error;
        if (!data.session) show('Account created. Check your email to confirm it, then sign in.', 'info');
      }
    } catch (err) {
      show(err.message, 'error');
    } finally {
      submit.disabled = false;
    }
  }

  setMode('signin');
  mount(token, h('div', { class: 'auth' },
    h('div', { class: 'auth-brand' }, brandMark(44)),
    heading,
    sub,
    h('form', { class: 'panel auth-card', onsubmit: onSubmit },
      h('div', { class: 'segmented', role: 'group', 'aria-label': 'Account' }, tabIn, tabUp),
      field('Email', email),
      h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), password, pwHint),
      submit,
      msg,
    ),
    h('p', { class: 'auth-foot' }, 'Anki-style spaced repetition, synced across your devices.'),
  ));
  email.focus();
}

// ---------- deck list ----------

async function renderDecks(token) {
  const [decks, cards, introduced] = await Promise.all([
    fetchAll(() => sb.from('decks').select('id, name, description, created_at').order('created_at')),
    fetchAll(() => sb.from('cards').select('deck_id, state, due')),
    newIntroducedToday(),
  ]);

  const eod = endOfToday();
  const stats = new Map(decks.map((d) => [d.id, { total: 0, new: 0, learn: 0, review: 0 }]));
  for (const c of cards) {
    const s = stats.get(c.deck_id);
    if (!s) continue;
    s.total++;
    if (c.state === 'new') s.new++;
    else if (new Date(c.due) <= eod) c.state === 'review' ? s.review++ : s.learn++;
  }
  const totals = { cards: 0, new: 0, due: 0 };
  for (const [id, s] of stats) {
    s.new = Math.min(s.new, Math.max(0, DEFAULTS.newCardsPerDay - (introduced.get(id) ?? 0)));
    totals.cards += s.total;
    totals.new += s.new;
    totals.due += s.learn + s.review;
  }

  async function newDeck() {
    const name = h('input', { id: 'deck-name', maxlength: '200', placeholder: 'e.g. Spanish vocabulary', autocomplete: 'off', required: true });
    const desc = h('input', { id: 'deck-desc', maxlength: '500', placeholder: 'Optional', autocomplete: 'off' });
    let id;
    const created = await modal({
      title: 'New deck',
      message: 'Group related cards together. You can rename it any time.',
      body: [field('Name', name), field('Description', desc)],
      confirmLabel: 'Create deck',
      onConfirm: async () => {
        const n = name.value.trim();
        if (!n) { name.focus(); return false; }
        const { data, error } = await sb.from('decks').insert({ name: n, description: desc.value.trim() }).select('id').single();
        if (error) throw error;
        id = data.id;
      },
    });
    if (created) location.hash = `#/deck/${id}`;
  }

  const ready = totals.new + totals.due;
  const subtitle = !decks.length
    ? 'Create a deck to start studying.'
    : ready
      ? `${plural(ready, 'card')} ready to study today.`
      : 'You’re all caught up for today.';

  const list = decks.length
    ? h('ul', { class: 'deck-list' }, decks.map((d) => {
        const s = stats.get(d.id);
        const anything = s.new + s.learn + s.review > 0;
        return h('li', { class: 'deck-row' },
          h('div', { class: 'deck-tile', style: `--hue:${deckHue(d.name)}`, 'aria-hidden': 'true' }, [...d.name.trim()][0]?.toUpperCase() ?? '?'),
          h('div', { class: 'deck-info' },
            h('a', { class: 'deck-name', href: `#/deck/${d.id}` }, d.name),
            h('div', { class: 'deck-sub' }, plural(s.total, 'card'), d.description ? ` · ${d.description}` : ''),
          ),
          h('div', { class: 'counts deck-counts' }, countPills(s.new, s.learn, s.review, true)),
          h('button', {
            class: `btn btn-sm ${anything ? 'btn-primary' : 'btn-secondary'}`, disabled: !anything,
            onclick: () => (location.hash = `#/study/${d.id}`),
          }, 'Study'),
        );
      }))
    : h('div', { class: 'panel empty-state' },
        h('div', { class: 'empty-icon' }, icon('layers', 22)),
        h('h3', null, 'No decks yet'),
        h('p', null, 'A deck holds a set of related cards. Create your first one, then add cards to study.'),
        h('button', { class: 'btn btn-primary', onclick: newDeck }, icon('plus'), 'Create a deck'),
      );

  mount(token,
    h('div', { class: 'page-head' },
      h('div', { class: 'page-title' }, h('h1', null, 'Decks'), h('p', { class: 'subtitle' }, subtitle)),
      decks.length ? h('div', { class: 'page-actions' },
        h('button', { class: 'btn btn-primary', onclick: newDeck }, icon('plus'), 'New deck')) : null,
    ),
    decks.length ? h('div', { class: 'stats' },
      stat('Due today', totals.due, 'due'),
      stat('New today', totals.new, 'new'),
      stat('Total cards', totals.cards),
    ) : null,
    list,
  );
}

// ---------- deck detail ----------

async function renderDeck(token, deckId) {
  const [{ data: deck, error }, cards] = await Promise.all([
    sb.from('decks').select('id, name, description').eq('id', deckId).maybeSingle(),
    fetchAll(() => sb.from('cards')
      .select('id, front, back, state, due, interval_days, created_at')
      .eq('deck_id', deckId)
      .order('created_at', { ascending: false })),
  ]);
  if (error) throw error;
  if (!deck) return notFound(token);

  let filter = '';

  // Header: breadcrumb, title, actions and stats
  const header = h('div');
  function renderHeader() {
    const eod = endOfToday();
    let nNew = 0, nLearn = 0, nDue = 0;
    for (const c of cards) {
      if (c.state === 'new') nNew++;
      else if (c.state === 'review') { if (new Date(c.due) <= eod) nDue++; }
      else nLearn++;
    }
    header.replaceChildren(
      h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
        h('a', { href: '#/' }, 'Decks'), icon('chevronRight', 14), h('span', null, deck.name)),
      h('div', { class: 'page-head' },
        h('div', { class: 'page-title' },
          h('h1', null, deck.name),
          deck.description ? h('p', { class: 'subtitle' }, deck.description) : null,
        ),
        h('div', { class: 'page-actions deck-actions' },
          h('button', { class: 'btn btn-secondary', onclick: editDeck }, icon('pencil'), 'Edit'),
          h('button', { class: 'btn btn-secondary btn-icon danger', title: 'Delete deck', 'aria-label': 'Delete deck', onclick: deleteDeck }, icon('trash')),
          h('button', { class: 'btn btn-primary', disabled: !cards.length, onclick: () => (location.hash = `#/study/${deck.id}`) },
            icon('play', 14), 'Study now'),
        ),
      ),
      h('div', { class: 'stats stats-4' },
        stat('Total cards', cards.length),
        stat('New', nNew, 'new'),
        stat('Learning', nLearn, 'learn'),
        stat('Due today', nDue, 'due'),
      ),
    );
  }

  async function editDeck() {
    const name = h('input', { id: 'deck-name', value: deck.name, maxlength: '200', autocomplete: 'off', required: true });
    const desc = h('input', { id: 'deck-desc', value: deck.description, maxlength: '500', placeholder: 'Optional', autocomplete: 'off' });
    await modal({
      title: 'Edit deck',
      body: [field('Name', name), field('Description', desc)],
      confirmLabel: 'Save changes',
      onConfirm: async () => {
        const patch = { name: name.value.trim(), description: desc.value.trim() };
        if (!patch.name) { name.focus(); return false; }
        const { error } = await sb.from('decks').update(patch).eq('id', deck.id);
        if (error) throw error;
        Object.assign(deck, patch);
        renderHeader();
      },
    });
  }

  async function deleteDeck() {
    const deleted = await modal({
      title: 'Delete this deck?',
      message: `“${deck.name}” and all ${plural(cards.length, 'card')} in it will be permanently deleted. This can’t be undone.`,
      confirmLabel: 'Delete deck',
      danger: true,
      onConfirm: async () => {
        const { error } = await sb.from('decks').delete().eq('id', deck.id);
        if (error) throw error;
      },
    });
    if (!deleted) return;
    toast('Deck deleted');
    location.hash = '#/';
  }

  // Add card form
  const front = h('textarea', { placeholder: 'Question or prompt', id: 'front' });
  const back = h('textarea', { placeholder: 'Answer', id: 'back' });
  async function addCard(e) {
    e?.preventDefault();
    const f = front.value.trim(), b = back.value.trim();
    if (!f || !b) return toast('Both sides need some text', 'error');
    const { data, error } = await sb.from('cards')
      .insert({ deck_id: deck.id, front: f, back: b })
      .select('id, front, back, state, due, interval_days, created_at').single();
    if (error) return fail(error);
    cards.unshift(data);
    front.value = back.value = '';
    front.focus();
    renderHeader();
    renderTable();
    toast('Card added');
  }
  const ctrlEnter = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addCard(e); };
  front.addEventListener('keydown', ctrlEnter);
  back.addEventListener('keydown', ctrlEnter);

  const addForm = h('form', { class: 'panel', onsubmit: addCard },
    h('div', { class: 'panel-head' }, h('h2', null, 'Add a card')),
    h('div', { class: 'panel-body' },
      h('div', { class: 'grid-2' }, field('Front', front), field('Back', back)),
      h('div', { class: 'form-foot' },
        h('span', { class: 'key-hint' }, h('kbd', null, 'Ctrl'), h('kbd', null, 'Enter'), 'to add'),
        h('button', { class: 'btn btn-primary', type: 'submit', style: 'margin-left:auto' }, icon('plus'), 'Add card'),
      ),
    ),
  );

  // Card table
  const search = h('input', {
    type: 'search', placeholder: 'Search cards', 'aria-label': 'Search cards',
    oninput: () => { filter = search.value.toLowerCase(); renderTable(); },
  });
  const searchBox = h('div', { class: 'search' }, icon('search', 15), search);
  const cardCount = h('span', { class: 'chip' });
  // The head stays in the DOM and only the list re-renders: detaching the search
  // input, even to re-insert it right away, would drop its focus.
  const cardList = h('div');
  const cardsPanel = h('div', { class: 'panel' },
    h('div', { class: 'panel-head cards-head' }, h('h2', null, 'Cards', cardCount), searchBox),
    cardList,
  );

  function cardRow(card) {
    return h('tr', null,
      h('td', { class: 'text front', 'data-label': 'Front' }, card.front),
      h('td', { class: 'text back', 'data-label': 'Back' }, card.back),
      h('td', { class: 'status' }, h('div', { class: 'status-cell' },
        h('span', { class: `badge ${card.state}` }, card.state),
        h('span', { class: 'due-label' }, dueLabel(card)))),
      h('td', { class: 'actions' }, h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn-ghost btn-icon btn-sm', title: 'Edit card', 'aria-label': 'Edit card', onclick: (e) => editRow(card, e.currentTarget.closest('tr')) }, icon('pencil', 15)),
        h('button', { class: 'btn btn-ghost btn-icon btn-sm danger', title: 'Delete card', 'aria-label': 'Delete card', onclick: () => deleteCard(card) }, icon('trash', 15)),
      )),
    );
  }

  function editRow(card, tr) {
    const f = h('textarea', { value: card.front, 'aria-label': 'Front' });
    const b = h('textarea', { value: card.back, 'aria-label': 'Back' });
    async function save() {
      const patch = { front: f.value.trim(), back: b.value.trim() };
      if (!patch.front || !patch.back) return toast('Both sides need some text', 'error');
      const { error } = await sb.from('cards').update(patch).eq('id', card.id);
      if (error) return fail(error);
      Object.assign(card, patch);
      renderTable();
    }
    const row = h('tr', { class: 'editing' },
      h('td', { class: 'text front', 'data-label': 'Front' }, f),
      h('td', { class: 'text back', 'data-label': 'Back' }, b),
      h('td', { class: 'status' }),
      h('td', { class: 'actions' }, h('div', { class: 'row-actions' },
        h('button', { class: 'btn btn-primary btn-sm', onclick: save }, 'Save'),
        h('button', { class: 'btn btn-secondary btn-sm', onclick: renderTable }, 'Cancel'),
      )),
    );
    tr.replaceWith(row);
    f.focus();
  }

  async function deleteCard(card) {
    const deleted = await modal({
      title: 'Delete this card?',
      message: 'The card and its review progress will be permanently deleted.',
      confirmLabel: 'Delete card',
      danger: true,
      onConfirm: async () => {
        const { error } = await sb.from('cards').delete().eq('id', card.id);
        if (error) throw error;
      },
    });
    if (!deleted) return;
    cards.splice(cards.indexOf(card), 1);
    renderHeader();
    renderTable();
  }

  function renderTable() {
    const shown = filter
      ? cards.filter((c) => c.front.toLowerCase().includes(filter) || c.back.toLowerCase().includes(filter))
      : cards;
    cardCount.textContent = cards.length;
    searchBox.hidden = cards.length === 0;
    cardList.replaceChildren(
      cards.length === 0
        ? h('div', { class: 'empty' }, 'No cards yet. Add your first one above.')
        : shown.length === 0
          ? h('div', { class: 'empty' }, 'No cards match your search.')
          : h('table', { class: 'card-table' },
              h('thead', null, h('tr', null,
                h('th', null, 'Front'), h('th', null, 'Back'), h('th', null, 'Status'),
                h('th', null, h('span', { class: 'sr-only' }, 'Actions')))),
              h('tbody', null, shown.map(cardRow)),
            ),
    );
  }

  renderHeader();
  renderTable();
  mount(token, header, h('div', { class: 'stack' }, addForm, cardsPanel));
}

// ---------- study ----------

const SCHED_FIELDS = 'id, front, back, state, step, ease, interval_days, due, reps, lapses';

async function renderStudy(token, deckId) {
  const eod = endOfToday().toISOString();
  const [{ data: deck, error }, dueCards, introduced] = await Promise.all([
    sb.from('decks').select('id, name').eq('id', deckId).maybeSingle(),
    fetchAll(() => sb.from('cards').select(SCHED_FIELDS)
      .eq('deck_id', deckId).neq('state', 'new').lte('due', eod).order('due')),
    newIntroducedToday(deckId),
  ]);
  if (error) throw error;
  if (!deck) return notFound(token);

  const newLimit = Math.max(0, DEFAULTS.newCardsPerDay - (introduced.get(deckId) ?? 0));
  let fresh = [];
  if (newLimit > 0) {
    const { data, error: e } = await sb.from('cards').select(SCHED_FIELDS)
      .eq('deck_id', deckId).eq('state', 'new').order('created_at').limit(newLimit);
    if (e) throw e;
    fresh = data;
  }

  const q = {
    learning: dueCards.filter((c) => c.state !== 'review'),
    review: dueCards.filter((c) => c.state === 'review'),
    fresh,
  };
  let current = null;
  let currentFrom = null;
  let revealed = false;
  let studied = 0;
  let saveChain = Promise.resolve();

  const counts = h('div', { class: 'study-counts' });
  const progressBar = h('div', { class: 'progress-bar' });
  const progress = h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Session progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, progressBar);
  const cardBox = h('div', { class: 'study-card', onclick: () => reveal() });
  const actions = h('div', { class: 'study-actions' });

  function pickNext() {
    const now = Date.now();
    q.learning.sort((a, b) => new Date(a.due) - new Date(b.due));
    const firstLearn = q.learning[0];
    if (firstLearn && new Date(firstLearn.due) <= now) return ['learning', q.learning.shift()];
    if (q.review.length) return ['review', q.review.shift()];
    if (q.fresh.length) return ['fresh', q.fresh.shift()];
    if (firstLearn && new Date(firstLearn.due) <= now + DEFAULTS.learnAheadMinutes * 60000) {
      return ['learning', q.learning.shift()];
    }
    return [null, null];
  }

  function renderCounts() {
    const n = q.fresh.length + (currentFrom === 'fresh' ? 1 : 0);
    const l = q.learning.length + (currentFrom === 'learning' ? 1 : 0);
    const r = q.review.length + (currentFrom === 'review' ? 1 : 0);
    counts.replaceChildren(...countPills(n, l, r));
    const total = studied + n + l + r;
    const pct = total ? Math.round((studied / total) * 100) : 100;
    progressBar.style.width = `${pct}%`;
    progress.setAttribute('aria-valuenow', pct);
  }

  function showNext() {
    [currentFrom, current] = pickNext();
    revealed = false;
    renderCounts();
    if (!current) return renderDone();
    cardBox.className = 'study-card';
    cardBox.replaceChildren(
      h('span', { class: `badge card-badge ${current.state}` }, current.state),
      h('div', { class: 'face front' }, current.front),
      h('div', { class: 'tap-hint' }, 'Tap to show answer'),
    );
    actions.className = 'study-actions';
    actions.replaceChildren(
      h('button', { class: 'btn btn-primary btn-lg show', onclick: reveal }, 'Show answer', h('kbd', null, 'Space')),
    );
    actions.querySelector('button').focus();
  }

  function reveal() {
    if (!current || revealed) return;
    revealed = true;
    cardBox.className = 'study-card revealed';
    cardBox.replaceChildren(
      h('span', { class: `badge card-badge ${current.state}` }, current.state),
      h('div', { class: 'face front' }, current.front),
      h('div', { class: 'divider' }, 'Answer'),
      h('div', { class: 'face back' }, current.back),
    );
    const ivl = previewIntervals(current, new Date());
    const btn = (rating, cls, label) => h('button', { class: `rate ${cls}`, onclick: () => answer(rating) },
      h('span', { class: 'rate-label' }, label),
      h('span', { class: 'rate-ivl' }, ivl[rating]),
      h('kbd', null, rating),
    );
    actions.className = 'study-actions rating';
    actions.replaceChildren(
      btn(RATING.AGAIN, 'again', 'Again'),
      btn(RATING.HARD, 'hard', 'Hard'),
      btn(RATING.GOOD, 'good', 'Good'),
      btn(RATING.EASY, 'easy', 'Easy'),
    );
  }

  function answer(rating) {
    if (!current || !revealed) return;
    const card = current;
    const prev = { state: card.state, interval_days: card.interval_days };
    const next = schedule(card, rating, new Date());
    Object.assign(card, next);
    card.due = next.due.toISOString();
    studied++;

    // Learning cards due again today stay in this session's queue.
    if (card.state !== 'review' && next.due <= endOfToday()) q.learning.push(card);

    const update = {
      state: card.state, step: card.step, ease: card.ease, interval_days: card.interval_days,
      due: card.due, reps: card.reps, lapses: card.lapses, last_reviewed_at: next.last_reviewed_at.toISOString(),
    };
    const log = {
      card_id: card.id, rating, prev_state: prev.state, new_state: card.state,
      prev_interval_days: prev.interval_days, new_interval_days: card.interval_days,
    };
    saveChain = saveChain.then(async () => {
      const { error: e1 } = await sb.from('cards').update(update).eq('id', card.id);
      if (e1) throw e1;
      const { error: e2 } = await sb.from('reviews').insert(log);
      if (e2) throw e2;
    }).catch(fail);
    pendingWrites = saveChain;

    showNext();
  }

  function renderDone() {
    const waiting = q.learning.length
      ? new Date(Math.min(...q.learning.map((c) => new Date(c.due))))
      : null;
    cardBox.className = 'study-card is-done';
    cardBox.replaceChildren(h('div', { class: 'done' },
      h('div', { class: `done-icon ${waiting ? 'wait' : ''}` }, icon(waiting ? 'clock' : 'check', 26)),
      h('h2', null, waiting ? 'Nothing due right now' : 'All done for today'),
      h('p', null,
        studied ? `You reviewed ${plural(studied, 'card')} this session. ` : '',
        waiting
          ? `${q.learning.length} learning card${q.learning.length === 1 ? ' is' : 's are'} due again in ${formatInterval(waiting - Date.now())}.`
          : 'Come back tomorrow for your next reviews.'),
    ));
    actions.className = 'study-actions done-actions';
    actions.replaceChildren(...[
      waiting && h('button', { class: 'btn btn-primary', onclick: showNext }, 'Check again'),
      h('a', { class: `btn ${waiting ? 'btn-secondary' : 'btn-primary'}`, href: `#/deck/${deckId}` }, 'Back to deck'),
      h('a', { class: 'btn btn-secondary', href: '#/' }, 'All decks'),
    ].filter(Boolean));
  }

  function onKey(e) {
    if (e.target.closest?.('input, textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (!revealed && (e.code === 'Space' || e.key === 'Enter')) {
      e.preventDefault();
      reveal();
    } else if (revealed && ['1', '2', '3', '4'].includes(e.key)) {
      e.preventDefault();
      answer(Number(e.key));
    } else if (revealed && e.code === 'Space') {
      e.preventDefault();
      answer(RATING.GOOD);
    }
  }
  document.addEventListener('keydown', onKey);
  cleanup = () => document.removeEventListener('keydown', onKey);

  const header = h('div', { class: 'study-head' },
    h('a', { href: `#/deck/${deckId}`, class: 'back-link' }, icon('arrowLeft'), h('span', null, deck.name)),
    counts,
  );
  if (!mount(token, h('div', { class: 'study' }, header, progress, cardBox, actions))) return;
  showNext();
}

// ---------- updates ----------
// A home screen app (iOS especially) resumes the page already in memory rather than
// reloading it, so it never fetches a new deploy. Each time the app comes back to the
// foreground, compare the app's files with the server's copies and reload if they
// changed. If reloading now would lose something (a study session, an open dialog,
// typed text), wait until the next navigation instead.

const APP_FILES = ['../index.html', '../css/styles.css', './app.js', './srs.js', './config.js']
  .map((path) => new URL(path, import.meta.url).href);
const UPDATED_FLAG = 'flashcards-updated';
let loadedVersion = null;
let updateReady = false;
let lastUpdateCheck = 0;

async function fetchAppVersion() {
  const texts = await Promise.all(APP_FILES.map(async (url) => {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`${res.status} ${url}`);
    return res.text();
  }));
  return texts.join('\u0000');
}

function safeToReload() {
  if (location.hash.startsWith('#/study/')) return false;
  if (document.querySelector('dialog[open]')) return false;
  return ![...app.querySelectorAll('input, textarea')].some((el) => el.value.trim());
}

async function applyUpdate() {
  await pendingWrites;   // never cut off a review that is still saving
  sessionStorage.setItem(UPDATED_FLAG, '1');
  location.reload();
}

async function checkForUpdate() {
  if (updateReady || !loadedVersion || Date.now() - lastUpdateCheck < 30000) return;
  lastUpdateCheck = Date.now();
  navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
  let latest;
  try {
    latest = await fetchAppVersion();
  } catch {
    return;   // offline or a server error: try again next time
  }
  if (latest === loadedVersion) return;
  updateReady = true;
  if (safeToReload()) applyUpdate();
}

fetchAppVersion().then((v) => (loadedVersion = v)).catch(() => {});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkForUpdate();
});

// ---------- boot ----------

document.getElementById('sign-out').addEventListener('click', async () => {
  const { error } = await sb.auth.signOut();
  if (error) fail(error);
});

// With an update waiting, the next navigation loads the new version at its destination.
window.addEventListener('hashchange', () => (updateReady ? applyUpdate() : route()));

// Service worker makes the site installable to the home screen. Resolved relative to
// this file so it always registers at the site root.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register(new URL('../sw.js', import.meta.url)).catch((err) => console.warn('Service worker:', err));
}

const { data } = await sb.auth.getSession();
session = data.session;
sb.auth.onAuthStateChange((_event, s) => {
  const changed = (s?.user?.id ?? null) !== (session?.user?.id ?? null);
  session = s;
  if (changed) {
    if (!s) history.replaceState(null, '', location.pathname);
    route();
  }
});
route();

if (sessionStorage.getItem(UPDATED_FLAG)) {
  sessionStorage.removeItem(UPDATED_FLAG);
  toast('Updated to the latest version');
}
