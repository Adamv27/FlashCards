# Flash Cards

A flash card site with Anki-style spaced repetition. It's plain JavaScript with no build step, and Supabase handles login and storage.

## Run it

```
npm start            # serves the folder at http://localhost:5173 (needs Python)
npm test             # scheduler unit tests
```

Any static file server works. The page uses ES modules, so open it over `http://`, not `file://`.

## Install on your phone

The site is a Progressive Web App, so it can sit on your home screen and open full screen like a regular app.

- **iPhone (Safari):** tap Share → **Add to Home Screen**.
- **Android (Chrome):** tap the menu → **Install app** (or accept the install prompt).

`manifest.webmanifest` holds the app name, colors and icons (in `icons/`). `sw.js` is the service worker. It fetches from the network first, so new deploys show up straight away, and it only uses its cache when the network fails. Supabase requests always go straight to the network.

## Layout

| Path | What it is |
|---|---|
| `index.html`, `css/styles.css` | Page shell and styles |
| `js/app.js` | Auth, routing, the deck list, deck editor and study session |
| `js/srs.js` | The spaced repetition scheduler (no dependencies, unit tested) |
| `js/config.js` | Supabase URL and publishable key |
| `supabase/migrations/` | Database schema and row-level security policies |
| `tests/ui/` | The same app running against an in-memory fake Supabase, for UI testing without an account |

## How scheduling works

`js/srs.js` uses Anki's default SM-2 settings:

- **New cards** go through learning steps of 1 min and 10 min. Good moves to the next step, and finishing the steps graduates the card to a 1-day interval. Easy graduates it straight to 4 days. Hard repeats the step, and Again goes back to the first step.
- **Review cards:** Hard multiplies the interval by 1.2 and lowers ease by 0.15. Good multiplies it by ease (starts at 2.5). Easy multiplies it by ease × 1.3 and raises ease by 0.15. Intervals get a small random spread so cards don't stay bunched together.
- **Again on a review card** is a lapse: ease drops by 0.2 (never below 1.3), and the card relearns with a 10-minute step before coming back at 1 day.
- Up to 20 new cards per deck per day. Learning cards due within 20 minutes are shown early when nothing else is left.

Keyboard: **Space** shows the answer, then **1–4** rates it (Again / Hard / Good / Easy). Space also counts as Good.

## Database

- `decks`, `cards` (with scheduling state) and `reviews` (one row per answer).
- Row-level security means each user can only read or write their own rows.
