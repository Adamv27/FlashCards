import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js';
import { schedule, previewIntervals, formatInterval, DEFAULTS, RATING } from './srs.js';

const sb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY);
const app = document.getElementById('app');

let session = null;
let routeToken = 0;          // increments on each navigation; stale async renders bail out
let cleanup = () => {};      // teardown for the current view (e.g. keyboard handlers)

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
  app.replaceChildren(...nodes);
  return true;
}

let toastTimer;
function toast(message, kind = '') {
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = `toast ${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), kind === 'error' ? 5000 : 2500);
}

function fail(err) {
  console.error(err);
  toast(err?.message || String(err), 'error');
}

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }
function endOfToday() { const d = new Date(); d.setHours(23, 59, 59, 999); return d; }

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

function countSpan(n, cls) {
  return h('span', { class: n ? cls : `${cls} zero` }, n);
}

function dueLabel(card) {
  if (card.state === 'new') return 'new';
  const ms = new Date(card.due) - Date.now();
  if (card.state === 'review') {
    const days = Math.round((new Date(card.due) - startOfToday()) / 86400000);
    if (days <= 0) return 'due today';
    return `in ${formatInterval(days * 86400000)}`;
  }
  return ms <= 0 ? 'due now' : `in ${formatInterval(ms)}`;
}

// ---------- router ----------

async function route() {
  cleanup();
  cleanup = () => {};
  const token = ++routeToken;

  const topbar = document.getElementById('topbar');
  topbar.hidden = !session;
  document.getElementById('user-email').textContent = session?.user?.email ?? '';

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
    mount(token, h('div', { class: 'empty' }, 'Something went wrong. ', h('a', { href: '#/' }, 'Back to decks')));
  }
}

// ---------- auth ----------

function renderAuth(token) {
  let mode = 'signin';
  const email = h('input', { type: 'email', id: 'email', autocomplete: 'email', required: true });
  const password = h('input', { type: 'password', id: 'password', minlength: '6', required: true });
  const msg = h('div', { class: 'msg', hidden: true });
  const submit = h('button', { class: 'btn', type: 'submit', style: 'width:100%;margin-top:1rem' });
  const tabIn = h('button', { type: 'button', class: 'tab', onclick: () => setMode('signin') }, 'Sign in');
  const tabUp = h('button', { type: 'button', class: 'tab', onclick: () => setMode('signup') }, 'Create account');

  function setMode(m) {
    mode = m;
    tabIn.classList.toggle('active', m === 'signin');
    tabUp.classList.toggle('active', m === 'signup');
    submit.textContent = m === 'signin' ? 'Sign in' : 'Create account';
    password.autocomplete = m === 'signin' ? 'current-password' : 'new-password';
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
    h('h1', null, 'Flash Cards'),
    h('form', { class: 'panel', onsubmit: onSubmit },
      h('div', { class: 'tabs' }, tabIn, tabUp),
      h('div', { class: 'field' }, h('label', { for: 'email' }, 'Email'), email),
      h('div', { class: 'field' }, h('label', { for: 'password' }, 'Password'), password),
      submit,
      msg,
    ),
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
  for (const [id, s] of stats) {
    s.new = Math.min(s.new, Math.max(0, DEFAULTS.newCardsPerDay - (introduced.get(id) ?? 0)));
  }

  const nameInput = h('input', { placeholder: 'New deck name', maxlength: '200', required: true });
  const createForm = h('form', {
    class: 'row', style: 'flex-wrap:nowrap',
    onsubmit: async (e) => {
      e.preventDefault();
      const name = nameInput.value.trim();
      if (!name) return;
      const { data, error } = await sb.from('decks').insert({ name }).select('id').single();
      if (error) return fail(error);
      location.hash = `#/deck/${data.id}`;
    },
  }, nameInput, h('button', { class: 'btn', type: 'submit', style: 'white-space:nowrap' }, 'Create deck'));

  const list = decks.length
    ? h('ul', { class: 'deck-list' }, decks.map((d) => {
        const s = stats.get(d.id);
        const anything = s.new + s.learn + s.review > 0;
        return h('li', { class: 'deck-item' },
          h('div', { class: 'name' },
            h('a', { href: `#/deck/${d.id}` }, d.name),
            h('div', { class: 'muted small' }, `${s.total} card${s.total === 1 ? '' : 's'}`),
          ),
          h('div', { class: 'counts', title: 'New · Learning · Due' },
            countSpan(s.new, 'c-new'), countSpan(s.learn, 'c-learn'), countSpan(s.review, 'c-review')),
          h('button', {
            class: 'btn btn-sm', disabled: !anything,
            onclick: () => (location.hash = `#/study/${d.id}`),
          }, 'Study'),
        );
      }))
    : h('div', { class: 'panel empty' }, 'No decks yet. Create one above to get started.');

  mount(token,
    h('div', { class: 'row spread' },
      h('h1', null, 'Your decks'),
      decks.length ? h('div', { class: 'legend muted' },
        h('span', { class: 'c-new' }, 'New'), ' · ',
        h('span', { class: 'c-learn' }, 'Learning'), ' · ',
        h('span', { class: 'c-review' }, 'Due')) : null,
    ),
    h('div', { class: 'panel', style: 'margin-top:0.75rem' }, createForm),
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
  if (!deck) {
    mount(token, h('div', { class: 'empty' }, 'Deck not found. ', h('a', { href: '#/' }, 'Back to decks')));
    return;
  }

  let filter = '';

  // Header (view / edit)
  const header = h('div');
  function renderHeader(editing) {
    if (!editing) {
      header.replaceChildren(
        h('div', { class: 'row spread' },
          h('div', null,
            h('a', { href: '#/', class: 'small' }, '← All decks'),
            h('h1', { style: 'margin-top:0.25rem' }, deck.name),
            deck.description ? h('p', { class: 'muted', style: 'margin:0' }, deck.description) : null,
          ),
          h('div', { class: 'row deck-actions' },
            h('button', { class: 'btn', disabled: !cards.length, onclick: () => (location.hash = `#/study/${deck.id}`) }, 'Study'),
            h('button', { class: 'btn btn-ghost', onclick: () => renderHeader(true) }, 'Edit'),
            h('button', { class: 'btn btn-danger', onclick: deleteDeck }, 'Delete'),
          ),
        ),
      );
      return;
    }
    const name = h('input', { value: deck.name, maxlength: '200', required: true });
    const desc = h('input', { value: deck.description, placeholder: 'Optional description' });
    header.replaceChildren(h('form', {
      class: 'panel stack',
      onsubmit: async (e) => {
        e.preventDefault();
        const patch = { name: name.value.trim(), description: desc.value.trim() };
        if (!patch.name) return;
        const { error } = await sb.from('decks').update(patch).eq('id', deck.id);
        if (error) return fail(error);
        Object.assign(deck, patch);
        renderHeader(false);
      },
    },
      h('div', null, h('label', null, 'Deck name'), name),
      h('div', null, h('label', null, 'Description'), desc),
      h('div', { class: 'row' },
        h('button', { class: 'btn', type: 'submit' }, 'Save'),
        h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => renderHeader(false) }, 'Cancel'),
      ),
    ));
    name.focus();
  }

  async function deleteDeck() {
    if (!confirm(`Delete "${deck.name}" and all ${cards.length} of its cards? This can't be undone.`)) return;
    const { error } = await sb.from('decks').delete().eq('id', deck.id);
    if (error) return fail(error);
    toast('Deck deleted');
    location.hash = '#/';
  }

  // Add card form
  const front = h('textarea', { placeholder: 'Question / prompt', id: 'front' });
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
    renderHeader(false);
    renderTable();
    toast('Card added');
  }
  const ctrlEnter = (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addCard(e); };
  front.addEventListener('keydown', ctrlEnter);
  back.addEventListener('keydown', ctrlEnter);

  const addForm = h('form', { class: 'panel', onsubmit: addCard },
    h('h2', null, 'Add a card'),
    h('div', { class: 'grid-2' },
      h('div', null, h('label', { for: 'front' }, 'Front'), front),
      h('div', null, h('label', { for: 'back' }, 'Back'), back),
    ),
    h('div', { class: 'row spread', style: 'margin-top:0.75rem' },
      h('span', { class: 'muted small key-hint' }, 'Ctrl+Enter to add'),
      h('button', { class: 'btn', type: 'submit' }, 'Add card'),
    ),
  );

  // Card table
  const tableWrap = h('div');
  const search = h('input', {
    type: 'search', placeholder: 'Search cards', style: 'max-width:240px',
    oninput: () => { filter = search.value.toLowerCase(); renderTable(); },
  });

  function cardRow(card) {
    return h('tr', null,
      h('td', { class: 'text front', 'data-label': 'Front' }, card.front),
      h('td', { class: 'text back', 'data-label': 'Back' }, card.back),
      h('td', { class: 'status' }, h('span', { class: `badge ${card.state}` }, card.state), h('div', { class: 'muted small' }, dueLabel(card))),
      h('td', { class: 'actions' },
        h('button', { class: 'btn-link small', onclick: (e) => editRow(card, e.target.closest('tr')) }, 'Edit'),
        h('span', { class: 'sep' }, ' · '),
        h('button', { class: 'btn-link small', style: 'color:var(--again)', onclick: () => deleteCard(card) }, 'Delete'),
      ),
    );
  }

  function editRow(card, tr) {
    const f = h('textarea', { value: card.front });
    const b = h('textarea', { value: card.back });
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
      h('td', { class: 'actions' },
        h('button', { class: 'btn btn-sm', onclick: save }, 'Save'), ' ',
        h('button', { class: 'btn btn-ghost btn-sm', onclick: renderTable }, 'Cancel'),
      ),
    );
    tr.replaceWith(row);
    f.focus();
  }

  async function deleteCard(card) {
    if (!confirm('Delete this card?')) return;
    const { error } = await sb.from('cards').delete().eq('id', card.id);
    if (error) return fail(error);
    cards.splice(cards.indexOf(card), 1);
    renderHeader(false);
    renderTable();
  }

  function renderTable() {
    const shown = filter
      ? cards.filter((c) => c.front.toLowerCase().includes(filter) || c.back.toLowerCase().includes(filter))
      : cards;
    tableWrap.replaceChildren(
      h('div', { class: 'row spread cards-head', style: 'margin-bottom:0.5rem' },
        h('h2', { style: 'margin:0' }, `Cards (${cards.length})`),
        cards.length ? search : null,
      ),
      cards.length === 0
        ? h('div', { class: 'empty' }, 'No cards yet. Add your first one above.')
        : shown.length === 0
          ? h('div', { class: 'empty' }, 'No cards match your search.')
          : h('table', { class: 'card-table' },
              h('thead', null, h('tr', null, h('th', null, 'Front'), h('th', null, 'Back'), h('th', null, 'Status'), h('th', null))),
              h('tbody', null, shown.map(cardRow)),
            ),
    );
  }

  renderHeader(false);
  renderTable();
  mount(token, header, h('div', { style: 'height:1rem' }), addForm, h('div', { class: 'panel', style: 'margin-top:1rem' }, tableWrap));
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
  if (!deck) {
    mount(token, h('div', { class: 'empty' }, 'Deck not found. ', h('a', { href: '#/' }, 'Back to decks')));
    return;
  }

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

  const counts = h('div', { class: 'counts' });
  const cardBox = h('div', { class: 'panel study-card', onclick: () => reveal() });
  const actions = h('div', { class: 'study-actions' });
  const body = h('div', null, cardBox, actions);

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
    counts.replaceChildren(countSpan(n, 'c-new'), countSpan(l, 'c-learn'), countSpan(r, 'c-review'));
  }

  function showNext() {
    [currentFrom, current] = pickNext();
    revealed = false;
    renderCounts();
    if (!current) return renderDone();
    cardBox.replaceChildren(h('div', { class: 'face' }, current.front));
    actions.replaceChildren(
      h('button', { class: 'btn show', onclick: reveal }, 'Show answer ', h('kbd', null, 'Space')),
    );
    actions.querySelector('button').focus();
  }

  function reveal() {
    if (!current || revealed) return;
    revealed = true;
    cardBox.replaceChildren(
      h('div', { class: 'face' }, current.front),
      h('hr'),
      h('div', { class: 'face back' }, current.back),
    );
    const ivl = previewIntervals(current, new Date());
    const btn = (rating, cls, label) => h('button', { class: `btn rate ${cls}`, onclick: () => answer(rating) },
      h('span', { class: 'label' }, label),
      h('span', { class: 'ivl' }, ivl[rating], ' ', h('kbd', null, rating)),
    );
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

    showNext();
  }

  function renderDone() {
    const waiting = q.learning.length
      ? new Date(Math.min(...q.learning.map((c) => new Date(c.due))))
      : null;
    cardBox.replaceChildren(h('div', { class: 'done' },
      h('div', { class: 'big' }, waiting ? '⏳' : '🎉'),
      h('h2', null, waiting ? 'Nothing due right now' : 'Deck finished for today'),
      h('p', { class: 'muted' },
        studied ? `You reviewed ${studied} card${studied === 1 ? '' : 's'} this session. ` : '',
        waiting
          ? `${q.learning.length} learning card${q.learning.length === 1 ? ' is' : 's are'} due again in ${formatInterval(waiting - Date.now())}.`
          : 'Come back tomorrow for your next reviews.'),
    ));
    actions.replaceChildren(...[
      waiting && h('button', { class: 'btn', onclick: showNext }, 'Check again'),
      h('a', { class: 'btn btn-ghost', href: `#/deck/${deckId}` }, 'Back to deck'),
      h('a', { class: 'btn btn-ghost', href: '#/' }, 'All decks'),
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
    h('div', null, h('a', { href: `#/deck/${deckId}`, class: 'small' }, `← ${deck.name}`)),
    counts,
  );
  if (!mount(token, h('div', { class: 'study' }, header, body))) return;
  showNext();
}

// ---------- boot ----------

document.getElementById('sign-out').addEventListener('click', async () => {
  const { error } = await sb.auth.signOut();
  if (error) fail(error);
});

window.addEventListener('hashchange', route);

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
