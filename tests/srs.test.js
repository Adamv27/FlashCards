import { test } from './harness.js';
import assert from 'node:assert/strict';
import { schedule, previewIntervals, RATING } from '../js/srs.js';

const now = new Date('2026-12-10T12:00:00');
const noFuzz = () => 0.5;
const minutesUntil = (d) => Math.round((d - now) / 60000);
const newCard = () => ({ state: 'new', step: 0, ease: 2.5, interval_days: 0, due: now, reps: 0, lapses: 0 });

test('new card: Again comes back in 1 minute', () => {
  const n = schedule(newCard(), RATING.AGAIN, now);
  assert.equal(n.state, 'learning');
  assert.equal(minutesUntil(n.due), 1);
});

test('new card: Good moves to the 10 minute step, Good again graduates to 1 day', () => {
  const a = schedule(newCard(), RATING.GOOD, now);
  assert.equal(a.state, 'learning');
  assert.equal(a.step, 1);
  assert.equal(minutesUntil(a.due), 10);
  const b = schedule(a, RATING.GOOD, now, undefined, noFuzz);
  assert.equal(b.state, 'review');
  assert.equal(b.interval_days, 1);
});

test('new card: Easy graduates straight to 4 days', () => {
  const n = schedule(newCard(), RATING.EASY, now, undefined, noFuzz);
  assert.equal(n.state, 'review');
  assert.equal(n.interval_days, 4);
});

test('review card: intervals grow and are ordered hard < good < easy', () => {
  const card = { state: 'review', step: 0, ease: 2.5, interval_days: 10, due: now, reps: 5, lapses: 0 };
  const hard = schedule(card, RATING.HARD, now, undefined, noFuzz);
  const good = schedule(card, RATING.GOOD, now, undefined, noFuzz);
  const easy = schedule(card, RATING.EASY, now, undefined, noFuzz);
  assert.equal(hard.interval_days, 12);
  assert.equal(good.interval_days, 25);
  assert.equal(easy.interval_days, 33);
  assert.ok(hard.ease < 2.5 && easy.ease > 2.5 && good.ease === 2.5);
});

test('review card: Again is a lapse that relearns in 10 minutes', () => {
  const card = { state: 'review', step: 0, ease: 2.5, interval_days: 30, due: now, reps: 5, lapses: 0 };
  const n = schedule(card, RATING.AGAIN, now);
  assert.equal(n.state, 'relearning');
  assert.equal(n.lapses, 1);
  assert.equal(n.ease, 2.3);
  assert.equal(minutesUntil(n.due), 10);
  const back = schedule(n, RATING.GOOD, now, undefined, noFuzz);
  assert.equal(back.state, 'review');
  assert.equal(back.interval_days, 1);
});

test('ease never drops below 1.3', () => {
  let card = { state: 'review', step: 0, ease: 1.35, interval_days: 5, due: now, reps: 5, lapses: 0 };
  card = schedule(card, RATING.AGAIN, now);
  assert.equal(card.ease, 1.3);
});

test('previewIntervals labels', () => {
  assert.deepEqual(previewIntervals(newCard(), now), { 1: '1m', 2: '6m', 3: '10m', 4: '4d' });
});
