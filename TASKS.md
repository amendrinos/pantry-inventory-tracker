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

## Outstanding tasks (priority order)
- P1 Pilot with a real pantry (human: send outreach)
- P2 Decide server/logins (D6) after pilot feedback
- P3 Offline/installable mode, Spanish translation, barcode scanning (roadmap)

## Defects found
- 2026-12-17 independent review: 4 high, 3 medium, 7 low, 2 accessibility. All fixed; the main ones have regression tests, and PROJECT_REPORT.md lists the fixes that do not.

## Test results
- v0.1: 13/13 unit; CI green on PR #1.
- v1.0 (2026-12-17): lint clean; 40/40 unit; 11/11 e2e (Chromium); npm audit 0 vulnerabilities.

## Known limitations
- Single device per inventory (see D1).
- No logins/roles (see D1, D6). Anyone with the device can edit.

## Blockers / needs a human
- Repo settings (description, topics, GitHub Pages) can't be changed from Claude's environment; Alexandros sets them on github.com.
- Decided 2026-12-17 by Alexandros: stay serverless for the pilot (D1, D6).
- PR #1 needs merging by Alexandros.
- Pilot pantry not yet recruited (outreach emails drafted, not sent).
