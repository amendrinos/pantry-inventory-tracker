# Tasks

Living tracker so any session can pick up the work. Update it as tasks move. Decisions are in [DECISIONS.md](DECISIONS.md).

## Requirements (source: Claude Corps plan + README)
- R1 Track pantry inventory with expiry flags (use-by vs best-by) — **done (v0.1)**
- R2 Low-stock alerts against par levels; needs list — **done (v0.1)**
- R3 Draft donation requests; AI-assisted polishing — **done (v0.1)**
- R4 Usable by volunteers with no install, any device — in progress (mobile pass)
- R5 No data about the people served (privacy by design) — **done**, kept for every new feature
- R6 Record stock coming in (donations by source) and going out (household visits, discards) — in progress
- R7 Reports a pantry can give its food bank or donors (pounds/items in and out, households served, waste) — in progress
- R8 Reliable data: backups, migrations, validation — in progress
- R9 README with "How I used AI" — **done**, update at the end

## Milestones
| # | Milestone | Status |
|---|---|---|
| M0 | v0.1 tracker, unit tests, CI, README (PR #1) | done |
| M1 | Storage layer: schema v2, migration, JSON backup/restore, quota handling, multi-tab sync | todo |
| M2 | Ledger: receive / distribute / discard / adjust transactions | todo (needs M1) |
| M3 | Household visit workflow with first-expiring-first-out picks | todo (needs M2) |
| M4 | Reports tab + transactions CSV + print | todo (needs M2) |
| M5 | Responsive layout + accessibility pass | todo |
| M6 | ESLint, Playwright end-to-end tests, CI update | todo |
| M7 | Independent code/security review and fixes | todo |
| M8 | PROJECT_REPORT.md, README update, push | todo |

## Outstanding tasks (priority order)
- P1 M1–M4 core workflows
- P2 M5–M6 quality
- P2 M7 review
- P3 M8 docs

## Defects found
- (none open)

## Test results
- v0.1: `node --test` 13/13 pass; manual headless browser run, no console errors; CI green on PR #1.

## Known limitations
- Single device per inventory (see D1).
- No logins/roles (see D1, D6). Anyone with the device can edit.

## Blockers / needs a human
- Repo settings (description, topics, GitHub Pages) can't be changed from Claude's environment; Alexandros sets them on github.com.
- Decision pending: serverless vs. server with logins (recommended: serverless until a pilot pantry asks).
- Pilot pantry not yet recruited (outreach emails drafted, not sent).
