# Project report: Pantry Inventory Tracker v3.0

_28 December 2026. Replaces the v2.2 report of 23 December 2026 (in the git history)._

## Executive summary

The Pantry Inventory Tracker is a free, static web app for small food pantries. Volunteers log deliveries, household visits, shelf counts and throw-outs on a phone. From that log it forecasts how fast each item goes, says what to ask donors for and how much, warns about food that won't be handed out before its date, plans the bags, and reports meals, pounds and households. It keeps no data about the people served. One person can use it entirely in the browser with no account. A team can share one inventory between devices, with a sign-in for each person and the data encrypted before it leaves the device.

Version 3.0 answers a professor's criticism that v2.2 was very remedial. It recorded and flagged, but left every decision to the coordinator. Everything saved in earlier versions carries over. The tracker is covered by 149 unit tests, 29 browser tests and 37 sharing tests that run against Google's own emulators. No pantry has used it yet, and it hasn't been tried on real phones (see [Not tested](#not-tested)).

## What v3.0 adds

| In v2.2 | In v3.0 |
|---|---|
| "Running low" compared stock with a target typed in once | A forecast for each item from the pantry's own hand-outs, with a likely range and a record of past errors |
| A list of items near their date | How many of them won't be handed out in time, and what that is worth in meals |
| Shortfall against the target | An amount to ask for, from expected use, a safety margin and how long the food keeps |
| Bags filled from memory | Bags planned for the expected households, using food close to its date first |
| No nutrition information | Choose often, sometimes or rarely, by the guidelines written for food banks |
| Reports as tables | Meals, comparison with the period before, and a summary in sentences |
| A prompt to paste into Claude | The same, or an optional assistant that answers questions, reads deliveries and rewrites letters, and can't change anything |
| First-time visitors saw an empty app | A front page with the real planner running on made-up data |

### How good are the forecasts?

From `npm run measure` (simulated demand, 4,000 runs per row, four-week totals from 13 weeks of history; the range aims for 80%):

| Made-up demand | In the range | Off by | Repeating last week off by |
|---|---|---|---|
| Steady, 2 to 27 a week | 80.2% | 12.9% | 22.5% |
| Now and then, 0.3 to 2 a week | 80.2% | 46.9% | 80.3% |
| Jumped 60% six weeks ago | 82.0% | 14.2% | 22.6% |
| Climbing 6% every week | 36.9% | 23.2% | 20.7% |

It works for steady, occasional and suddenly higher demand. It fails when demand keeps climbing (DECISIONS.md D18). None of this has been checked against a real pantry's records.

## What was slow in v1.0, and what changed

| In v1.0 | In v2.0 |
|---|---|
| A delivery meant one full form per item | One list for the whole delivery, saved once |
| Every name had to be found in a long drop-down menu | Search, scan a barcode, or type or say the whole list |
| Every new item was a ten-field form | About 100 common foods fill in their own category, unit and weight |
| One date per item, so a new case hid the old one's date | Each package date has its own quantity, and the oldest goes out first |
| Every visit was entered from scratch | Standard bags, and "same as last visit" |
| Recounts were one item at a time | A count screen for the whole shelf, with a "same" button and a printable count sheet |
| Mistakes had to be found in the history | Undo right after saving, for the whole list |
| Needed a connection to open | Opens offline after the first visit |
| Seven tabs across the top | Five buttons at the bottom of the phone, with the four daily jobs first |

## Status of functionality

| Area | Status | Evidence |
|---|---|---|
| Log screen (four jobs, list saved as one event, undo, unfinished list kept) | Completed, verified | unit + e2e |
| Typed and pasted lists | Completed, verified | `tests/quicklog.test.js`, e2e |
| Spoken lists | Completed through the phone keyboard's microphone. The app only sees text, so what is tested is the text | unit |
| Barcode scanning | Completed, verified with a made-up camera video in Chromium | e2e |
| USB scanner, typed barcode numbers | Completed, verified with simulated typing | e2e |
| Several package dates per item | Completed, verified | `tests/lots.test.js`, e2e |
| Inventory, expiry flags, low stock, common-foods setup | Completed, verified | unit + e2e |
| Setup questions (answers kept partway, copy to send, undo) | Completed, verified. The phone share sheet itself is not tested | `tests/setup.test.js`, e2e |
| Reports, history, CSV export | Completed, verified | unit + e2e |
| Print views | Completed, not tested on paper | |
| Forecasts, amounts to ask for, food at risk, bags, what to do next | Completed, verified on made-up data | `tests/plan.test.js`, `npm run measure`, e2e |
| Nutrition ranks | Completed, verified against the published table's limits | `tests/plan.test.js`, e2e |
| Donation request drafts + Claude prompt | Completed, verified | unit + e2e |
| Claude assistant (questions, reading a delivery, letters) | Completed, verified with a stand-in for Claude. **Not tried with a real key**, so the quality of its answers is unknown | `tests/assistant.test.js`, e2e |
| Backup/restore, CSV import/export, upgrade from schema 1 and 2 | Completed, verified | unit + e2e |
| Offline use | Completed, verified in Chromium | e2e |
| Phone layout, dark mode, keyboard use, text contrast | Completed, verified (every screen at 360 px, WCAG AA contrast in light and dark) | e2e |
| Team sharing: sign-in, roles, invites, removal, encryption, offline and simultaneous changes | Completed, verified against the Firebase emulators with two real browsers. On the real project, sign-in and the access rules' refusals are verified. **Starting and joining a pantry there is not yet tried** | `tests/sync.test.js`, `tests/vault.test.js`, `emulator/` |
| A server of our own | **Not built, by decision** (DECISIONS.md D16) | |
| GitHub Pages | Live at https://amendrinos.github.io/pantry-inventory-tracker/ | |
| Real-pantry pilot | **Not started**: one pantry emailed 23 December 2026 | |

## Architecture

```
index.html ── styles.css
    │
    ├─ logic.js       items, package dates, flags, needs list, drafts, CSV   (pure)
    ├─ ledger.js      movements, visits, undo, reports                       (pure)
    ├─ storage.js     load/save/upgrade/validate/backup                      (pure, injected backend)
    ├─ forecast.js    weekly use per item, range, record of past errors      (pure)
    ├─ plan.js        amounts, food at risk, bags, what to do next           (pure)
    ├─ nutrition.js   ranks from label numbers                               (pure)
    ├─ quicklog.js    typed list to items, using catalog.js                  (pure)
    ├─ setup.js       setup answers to items, targets and a bag              (pure)
    ├─ sample-data.js demo data built with ledger.js                         (pure)
    ├─ sync.js        combines changes from several devices                  (pure)
    ├─ vault.js       encrypts what is shared (WebCrypto)
    ├─ auth.js        sign-in   ──► Firebase Authentication
    ├─ cloud.js       storage   ──► Cloud Firestore, guarded by firestore.rules
    ├─ team.js        join, sync, leave; uses the four above
    ├─ assistant.js   what Claude may look up, and checks on its replies ──► Anthropic, only with the coordinator's key
    ├─ ui.js, charts.js  page helpers and SVG charts
    ├─ scan.js        camera and USB scanning, loads vendor/zxing.min.js when needed
    ├─ home-screen.js, plan-screen.js, reports-screen.js, assistant-screen.js
    ├─ log-screen.js  the Log screen
    ├─ setup-screen.js the setup questions
    ├─ team-screen.js the Share with your team screen
    └─ app.js         the other screens; the only place that saves
sw.js                 offline copy of the files above
```

The pure modules run unchanged in the browser and under Node tests. The data model is `{ schemaVersion: 3, items[], transactions[], bags[], settings }`. An item's quantity is the sum of its lots. Transactions (signed `delta`) are the history that reports read.

## Technology stack

HTML, CSS and vanilla JavaScript with no build step. Two bundled libraries, each loaded only when needed (ZXing 0.21.3 for barcodes, Anthropic SDK 1.25.0 for the assistant), and two bundled fonts. Dev tooling: Node.js 22 built-in test runner, ESLint 9, Playwright 1.63 (Chromium), and GitHub Actions.

## Significant decisions

D1 to D9 are from v1.0. New in v2.0: D10 lots, D11 one Log screen, D12 lists read by rules and not AI, D13 bundled barcode library with no online lookup, D14 offline copy. New in v2.1: D15 setup questions inside the tracker. New in v2.2: D16 team sharing, D17 counts that allow for food logged meanwhile. New in v3.0: D18 forecasts, D19 waste and order amounts, D20 bags, D21 nutrition ranks, D22 the assistant, D23 the new look, D24 versioned team changes. Details and trade-offs are in [DECISIONS.md](DECISIONS.md).

## Testing results (run 28 Dec 2026)

- `npm run lint`: 0 problems
- `npm test`: 149 passed, 0 failed
- `npm run test:e2e`: 29 passed, 0 failed (headless Chromium)
- `npm run test:cloud`: 37 passed, 0 failed (Firebase Authentication and Firestore emulators, real access rules)
- `npm audit`: 0 vulnerabilities (does not cover the bundled library)
- Upgrade check, run by hand on v2.0 (2.1 does not change how data is saved): sample data and a recorded movement saved by the real v1.0 page (15 items, 253 history entries) loaded in v2.0 with the same quantities and report totals. Every old entry could still be undone, and a v1.0 backup restored the same way.

## Not tested

- A real phone, a real camera, real barcodes on real packages, or a USB scanner. The scanner test uses generated video.
- Starting, joining and syncing a pantry on the real Firebase project, on two real phones: real confirmation emails, real delays, and the free plan's limits.
- Safari and Firefox. The automated tests run in Chromium only.
- Screen readers. Labels, focus and announcements are in place but nobody has used the app with one.
- Printed pages.
- The assistant with a real Claude API key or a real connection to Anthropic.
- Forecasts against a real pantry's history.
- Real volunteers. The claim that logging is faster comes from counting steps, not from timing people.

## Security assessment

Method: threat review against OWASP Top 10 categories that apply to a client-only app. v1.0 also had a review by a separate Claude agent. v2.0 to v2.2 were reviewed only by the Claude session that wrote them. v3.0 had a separate Claude code review, which found ten bugs (none of them security holes), all fixed. Team sharing should get an independent review before a pantry relies on it.

| Risk | Status |
|---|---|
| XSS (A03) | Mitigated: `textContent` only, lint rule bans HTML sinks, CSP `script-src 'self'`, e2e test with hostile names, notes and typed lists |
| Injection via CSV/backup files | Mitigated: shared validators, size limits, type/sign/range checks |
| CSV formula injection | Mitigated: export prefixing, unit test |
| Sensitive data exposure (A02/A04) | Mitigated by design: no client PII fields; CSP `connect-src` allows only Google's three service addresses and Anthropic's, each used only after someone signs in or adds a key. Shared data is encrypted with AES-256-GCM on the device; a test searches everything the storage holds for readable text. Emails, account ids and times are not encrypted |
| Camera | Asked for only when the scanner opens, frames read on the device and discarded, camera released when it closes (e2e test) |
| Service worker | Fetches and keeps only this app's own files; never handles pantry data |
| Broken access control / auth (A01/A07) | Sharing: per-person sign-in, server-enforced rules, roles, 7-day cancellable invites, removal that takes effect at once, 15 rule tests including attacks. **Accepted risks:** the app stays signed in on each device, there is no second factor (it needs a paid plan), and a device that isn't sharing has no login |
| Security misconfiguration (A05) | CSP via meta tag. `frame-ancestors` can't be set by meta, so a JS frame guard is used. GitHub Pages can't set headers |
| Prompt injection (text on a slip or in an item name that tries to instruct Claude) | Limited by design: Claude has only read tools, its output is shown as plain text, and a delivery it reads is a draft a person must save. It can still make an answer or a draft wrong |
| Claude API key | Belongs to the coordinator, kept in memory only, never stored, synced or backed up (e2e test). A script that got into the page could still read it while the page is open; CSP and `textContent` guard against that |
| Vulnerable components (A06) | Two bundled libraries, pinned, with their checksums tested. Check for new releases by hand. `npm audit` in CI for dev tools |
| Integrity failures (A08) | Ledger and undo, confirmed restore/replace, other-tab conflict check, unreadable data set aside |
| Logging (A09) | The transaction ledger is an audit trail of stock changes. When sharing, the author of each change is checked by the server. No security event logging |
| Denial of service | The free plan's daily limits are shared by every pantry. Only approved coordinators can start one, and a member who floods it can be removed. Phones keep working offline if a limit is hit |

## Known limitations

- One device per inventory unless a pantry turns on team sharing.
- Forecasts need about three weeks of logged hand-outs, and run behind when demand climbs steadily.
- A lost team key can't be recovered. The coordinator is reminded to save backups, which are not encrypted.
- A removed person's phone is cleared when it next connects. What they already saw or copied can't be taken back.
- Clearing browser data deletes the inventory. Backups are manual (the app reminds).
- On an iPhone, the home screen version and the Safari version keep separate data. The Settings page explains how to move it.
- Visits are counted, not unique households.
- Barcodes are not looked up, so each one is named by hand the first time.
- Browser storage is about 5 MB. History is capped at 50,000 entries on load.

## Recommendations

1. Try the scanner and home screen install on one iPhone and one Android phone before showing it to a pantry.
2. Recruit a pilot pantry and time a real delivery being logged.
3. Try team sharing on two real phones. Get an independent security review before a pantry relies on it.
4. Try the assistant with a real key before showing it to anyone.
5. Add a Spanish translation if the pilot needs it.
