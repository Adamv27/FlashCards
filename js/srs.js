// Anki-style spaced repetition scheduler (SM-2 variant, matching Anki's default settings).
//
// Card states:
//   new         -> never studied
//   learning    -> going through short learning steps (minutes)
//   review      -> graduated; interval measured in days
//   relearning  -> a review card you forgot, going back through short steps
//
// Ratings: 1 = Again, 2 = Hard, 3 = Good, 4 = Easy

export const RATING = { AGAIN: 1, HARD: 2, GOOD: 3, EASY: 4 };

export const DEFAULTS = {
  learningSteps: [1, 10],      // minutes
  relearningSteps: [10],       // minutes
  graduatingInterval: 1,       // days, after finishing learning steps with Good
  easyInterval: 4,             // days, when pressing Easy on a new/learning card
  startingEase: 2.5,
  minEase: 1.3,
  easyBonus: 1.3,
  hardMultiplier: 1.2,
  lapseMultiplier: 0,          // fraction of old interval kept after a lapse
  minLapseInterval: 1,         // days
  maxInterval: 36500,          // days
  newCardsPerDay: 20,
  learnAheadMinutes: 20,
};

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;

function startOfDay(date) {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Due date for a review interval: whole days counted from the start of today. */
function dueInDays(now, days) {
  const d = startOfDay(now);
  d.setDate(d.getDate() + Math.round(days));
  return d;
}

/** Small random spread so cards added together don't stay clumped together forever. */
function fuzz(days, rng) {
  if (days < 2.5) return days;
  const spread = days < 7 ? 1 : days < 30 ? Math.max(2, days * 0.15) : Math.max(4, days * 0.05);
  return Math.round(days - spread + rng() * (spread * 2 + 1) - 0.5);
}

function clampInterval(days, cfg) {
  return Math.min(cfg.maxInterval, Math.max(1, Math.round(days)));
}

/** Delay (minutes) for Hard while on a learning step, matching Anki. */
function hardStepDelay(steps, step) {
  const current = steps[step] ?? steps[steps.length - 1];
  if (step === 0 && steps.length > 1) return (steps[0] + steps[1]) / 2;
  if (step === 0) return Math.min(current * 1.5, current + 1440);
  return current;
}

/**
 * Compute a card's next scheduling state.
 * @param {object} card  { state, step, ease, interval_days, due, reps, lapses }
 * @param {number} rating 1..4
 * @param {Date}   now
 * @returns {object} updated scheduling fields
 */
export function schedule(card, rating, now = new Date(), cfg = DEFAULTS, rng = Math.random) {
  const state = card.state ?? 'new';
  const ease = card.ease ?? cfg.startingEase;
  const interval = card.interval_days ?? 0;
  const next = {
    state,
    step: card.step ?? 0,
    ease,
    interval_days: interval,
    due: now,
    reps: (card.reps ?? 0) + 1,
    lapses: card.lapses ?? 0,
    last_reviewed_at: now,
  };

  const graduate = (days) => {
    next.state = 'review';
    next.step = 0;
    next.interval_days = clampInterval(days, cfg);
    next.due = dueInDays(now, next.interval_days);
  };
  const toStep = (minutes) => {
    next.due = new Date(now.getTime() + minutes * MINUTE);
  };

  if (state === 'new' || state === 'learning') {
    const steps = cfg.learningSteps;
    const step = state === 'new' ? 0 : next.step;
    next.state = 'learning';
    next.ease = cfg.startingEase;
    switch (rating) {
      case RATING.AGAIN:
        next.step = 0;
        toStep(steps[0]);
        break;
      case RATING.HARD:
        next.step = step;
        toStep(hardStepDelay(steps, step));
        break;
      case RATING.GOOD:
        if (step + 1 < steps.length) {
          next.step = step + 1;
          toStep(steps[step + 1]);
        } else {
          graduate(cfg.graduatingInterval);
        }
        break;
      case RATING.EASY:
        graduate(cfg.easyInterval);
        break;
    }
    return next;
  }

  if (state === 'relearning') {
    const steps = cfg.relearningSteps;
    const step = next.step;
    switch (rating) {
      case RATING.AGAIN:
        next.step = 0;
        toStep(steps[0]);
        break;
      case RATING.HARD:
        toStep(hardStepDelay(steps, step));
        break;
      case RATING.GOOD:
        if (step + 1 < steps.length) {
          next.step = step + 1;
          toStep(steps[step + 1]);
        } else {
          graduate(interval);
        }
        break;
      case RATING.EASY:
        graduate(interval + 1);
        break;
    }
    return next;
  }

  // state === 'review'
  const dueDate = new Date(card.due);
  const daysLate = Math.max(0, Math.floor((startOfDay(now) - startOfDay(dueDate)) / DAY));

  if (rating === RATING.AGAIN) {
    next.lapses += 1;
    next.ease = Math.max(cfg.minEase, ease - 0.2);
    next.interval_days = Math.max(cfg.minLapseInterval, Math.round(interval * cfg.lapseMultiplier));
    if (cfg.relearningSteps.length) {
      next.state = 'relearning';
      next.step = 0;
      toStep(cfg.relearningSteps[0]);
    } else {
      graduate(next.interval_days);
    }
    return next;
  }

  // Each answer must give a strictly longer interval than the one below it.
  const hardIvl = clampInterval(Math.max(interval * cfg.hardMultiplier, interval + 1), cfg);
  const goodIvl = clampInterval(Math.max((interval + daysLate / 2) * ease, hardIvl + 1), cfg);
  const easyIvl = clampInterval(Math.max((interval + daysLate) * ease * cfg.easyBonus, goodIvl + 1), cfg);

  if (rating === RATING.HARD) {
    next.ease = Math.max(cfg.minEase, ease - 0.15);
    graduate(fuzz(hardIvl, rng));
  } else if (rating === RATING.GOOD) {
    graduate(fuzz(goodIvl, rng));
  } else {
    next.ease = ease + 0.15;
    graduate(fuzz(easyIvl, rng));
  }
  return next;
}

/** Preview the interval each button would give, without fuzz, as display text. */
export function previewIntervals(card, now = new Date(), cfg = DEFAULTS) {
  const noFuzz = () => 0.5;
  const out = {};
  for (const r of [1, 2, 3, 4]) {
    const n = schedule(card, r, now, cfg, noFuzz);
    out[r] = n.state === 'review'
      ? formatInterval(n.interval_days * DAY)
      : formatInterval(n.due - now);
  }
  return out;
}

export function formatInterval(ms) {
  const min = ms / MINUTE;
  if (min < 1) return '<1m';
  if (min < 60) return `${Math.round(min)}m`;
  const hrs = min / 60;
  if (hrs < 24) return `${Math.round(hrs)}h`;
  const days = hrs / 24;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${+(days / 30).toFixed(1)}mo`;
  return `${+(days / 365).toFixed(1)}y`;
}
