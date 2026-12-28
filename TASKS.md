# Tasks

Living tracker so any session can pick up the work. Update it as tasks move. Decisions are in [DECISIONS.md](DECISIONS.md).

## Requirements (source: Claude Corps plan + README)
- R1 Track pantry inventory with expiry flags (use-by vs best-by) — **done (v0.1)**
- R2 Low-stock alerts against par levels; needs list — **done (v0.1)**
- R3 Draft donation requests; AI-assisted polishing — **done (v0.1)**
- R4 Usable by volunteers with no install, any device — **done**
- R5 No data about the people served (privacy by design) — **done**, kept for every new feature
- R6 Record stock coming in (donations by source) and going out (household visits, discards) — **done**
- R7 Reports a pantry can give its food bank or donors (pounds/items in and out, households served, waste) — **done**
- R8 Reliable data: backups, migrations, validation — **done**
- R10 Fast to log on a phone: lists saved once, typed or spoken lists, barcodes, standard bags, several package dates, undo — **done (v2.0)**
- R11 Onboarding questionnaire that sets up the tracker and can be sent to a helper — **done (v2.1)**
- R12 Several people share one pantry's inventory from their own devices, with logins, locked data and removal — **done (v2.2), waiting for a try on two real phones**
- R13 Tell the coordinator what to do: forecasts, amounts to ask for, food at risk, bags, nutrition ranks — **done (v3.0)**
- R14 Optional Claude assistant with the coordinator's own key, read-only — **done (v3.0), not yet tried with a real key**
- R9 README with "How I used AI" — **done** (update after pilot)

## Milestones
| # | Milestone | Status |
|---|---|---|
| M0 | v0.1 tracker, unit tests, CI, README (PR #1) | done |
| M1 | Storage layer: schema v2, migration, JSON backup/restore, quota handling, multi-tab sync | done |
| M2 | Ledger: receive / distribute / discard / adjust transactions | done |
| M3 | Household visit workflow with first-expiring-first-out picks | done |
| M4 | Reports tab + transactions CSV + print | done |
| M5 | Responsive layout + accessibility pass | done |
| M6 | ESLint, Playwright end-to-end tests, CI update | done |
| M7 | Independent code/security review and fixes | done |
| M8 | PROJECT_REPORT.md, README update, push | done |
| M9 | v2.0: Log screen, lots (schema 3), typed lists, barcodes, bags, phone layout, dark mode, offline | done |
| M10 | v2.1: setup questions, one-tap way out of the sample data | done |
| M11 | v2.2: team sharing (sign-in, encryption, sync, roles, offline), connected to Firebase | done |
| M12 | v3.0: forecasting and planning, new look and front page, nutrition ranks, reports with comparisons, optional assistant | done |

## Outstanding tasks (priority order)
- P1 Try team sharing on two real phones on the live site: create the coordinator's account, confirm the email, start sharing, join from the second phone (human)
- P1 Pilot with a real pantry (ODU Monarch Pantry emailed 2026-12-23, no reply yet)
- P1 Try the camera scanner and home-screen install on a real iPhone and a real Android phone (human)
- P1 Try the assistant with a real Claude API key: a question, a photo of a delivery slip, a letter (human, costs a few cents)
- P2 Forecasts that keep up when demand climbs steadily (D18)
- P2 Sharing: let a new device start from a recent summary instead of the whole history, before any pantry reaches about 15,000 changes
- P3 Sharing: Firebase App Check, if strangers start creating accounts
- P3 Spanish translation (roadmap)

## Defects found
- 2026-12-17 independent review: 4 high, 3 medium, 7 low, 2 accessibility. All fixed; the main ones have regression tests, and PROJECT_REPORT.md lists the fixes that do not.

- 2026-12-23, while building v2.0: package named by scanning could count twice; report box clipped at 360 px; "save as a bag" link appeared late; more than 60 dates on one item dropped stock; a date pattern that iPhones before iOS 16.4 can't load. All fixed, each with a test.

- 2026-12-28, v3.0, found before release: a large pantry's bag plan stopped at 40 versions and said there wasn't enough food; expected households were too high in a pantry's first weeks; the forecast range held only 76% instead of 80%. A separate Claude review then found ten more, all fixed with tests: no shortage list for a pantry that doesn't log hand-outs; v2.2 phones silently dropping new fields; the setup answer for weeks ignored; slow items that are out missing from Home; untouched stock called waste too early; weeks with only out-of-date stock counted as no demand; the printed order list cut to 8; the weekly chart reaching outside its period; a typed question erased by a late answer; a finished delivery pulling the user off another screen.

## Test results
- v3.0 (2026-12-28): lint clean; 149/149 unit; 29/29 e2e (Chromium); 37/37 sharing tests against the Firebase emulators.
- v0.1: 13/13 unit; CI green on PR #1.
- v1.0 (2026-12-17): lint clean; 40/40 unit; 11/11 e2e (Chromium); npm audit 0 vulnerabilities.
- v2.1 (2026-12-23): lint clean; 79/79 unit; 23/23 e2e (Chromium); npm audit 0 vulnerabilities.
- v2.2 (2026-12-23): lint clean; 102/102 unit; 24/24 e2e (Chromium); 37/37 sharing tests against the Firebase emulators, including two real browsers. 
- v2.2 on the real Firebase project (2026-12-27): 14/14 checks with a throwaway account: sign-up, sign-in, the 10-character rule, and every refusal for someone who isn't approved. Signing in also works through the real page. Starting and joining a pantry there needs an approved, confirmed email, so it still has to be tried by hand.
- v2.0 (2026-12-23): lint clean; 74/74 unit; 21/21 e2e (Chromium); npm audit 0 vulnerabilities; data saved by the real v1.0 page loads with the same totals.

## Known limitations
- One device per inventory unless a pantry turns on team sharing (D16).
- Forecasts need about three weeks of logged hand-outs, and run behind when demand climbs steadily (D18).
- With sharing, a hand-out logged offline during someone else's shelf count can be missed (D17).
- The app stays signed in, so anyone who can unlock the device can use it.

## Blockers / needs a human
- Repo settings (description, topics) can't be changed from Claude's environment; Alexandros sets them on github.com. GitHub Pages is on and serves `main`.
- Decided 2026-12-17 by Alexandros: stay serverless for the pilot (D1, D6). Changed 2026-12-23: share between devices, with logins and locked data (D16).
