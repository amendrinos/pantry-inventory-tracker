# Project report: Pantry Inventory Tracker v1.0

_17 December 2026. Branch `claude/project-thread-7rxts9`, pull request #1._

## Executive summary

The Pantry Inventory Tracker is a free, static web app that lets a small food pantry track stock, catch expiring food, record donations and household visits, report pounds and households served, and draft donation requests. It runs entirely in the browser with no server, no accounts and no data about the people served. All core workflows work end to end and are covered by 40 unit tests and 11 browser tests, which pass locally and run in CI.

Alexandros decided to keep it serverless for the pilot; a server with logins waits until a pilot pantry needs multi-user access.

## Status of functionality

| Area | Status | Evidence |
|---|---|---|
| Inventory: add/edit/remove, categories, par, pounds per unit, dates, locations, search, filter, print | Completed, verified | unit tests, e2e "full workflow", "editing an item…" |
| Expiry flags (use-by vs best-by), low stock, dashboard | Completed, verified | `tests/logic.test.js`, screenshots |
| Receive by source, discard by reason, recount | Completed, verified | `tests/ledger.test.js`, e2e |
| Household visits (first-expiring-first-out list, all-or-nothing, no PII) | Completed, verified | unit + e2e |
| Undo (single entry, whole visit) | Completed, verified | unit + e2e |
| Reports (ranges, totals, weekly chart + table, breakdowns, CSV, print) | Completed, verified (print layout checked by CSS only) | unit + e2e |
| Donation request drafts + Claude prompt | Completed, verified | unit tests |
| Backup/restore (JSON), CSV import/export, v1 migration | Completed, verified | unit + e2e |
| Multi-tab safety, storage-full and blocked-storage handling | Completed; multi-tab verified by e2e, storage-full verified by unit test only | |
| Phone layout, keyboard access, screen-reader labels | Completed, partly verified (overflow and focus checks automated; no screen-reader test run) | e2e |
| Authentication, roles, server, database | **Not implemented, by decision** (DECISIONS.md D1, D6) | |
| GitHub Pages deployment | **Not done**: needs repo settings access (see below) | |
| Real-pantry pilot | **Not started**: outreach drafted, not sent | |

## Architecture

```
index.html ── styles.css
    │
    ├─ logic.js    items, flags, needs list, drafts, CSV            (pure)
    ├─ ledger.js   movements, visits, undo, reports                 (pure, uses logic.js)
    ├─ storage.js  load/save/migrate/validate/backup                (pure, injected backend)
    ├─ sample-data.js  demo data built with ledger.js
    └─ app.js      DOM wiring only → localStorage
```

The modules use a UMD wrapper so the same files run in the browser and under Node tests. The data model is `{ schemaVersion: 2, items[], transactions[], settings }`. Item quantities are the current balance, and transactions (signed `delta`) are the history that reports read.

## Technology stack

HTML, CSS and vanilla JavaScript (ES2022), with no runtime dependencies. Dev tooling: Node.js 22 built-in test runner, ESLint 9, Playwright 1.63 (Chromium), and GitHub Actions.

## Repository structure

See README "For developers". Planning and state are in `TASKS.md` (progress) and `DECISIONS.md` (decisions D1–D9).

## Significant decisions

D1 static/local-first, D2 no client PII, D3 AI via copy-paste prompt (no API key in the browser), D4 use-by vs best-by, D5 ledger for every stock change, D6 server design deferred, D7 versioned storage with migration, D8 minimal tooling, D9 pounds per unit. Details and trade-offs are in DECISIONS.md.

## Testing results (run 17 Dec 2026)

- `npm run lint`: 0 problems
- `npm test`: 40 passed, 0 failed
- `npm run test:e2e`: 11 passed, 0 failed (headless Chromium: workflows, XSS, CSP network block, backup/restore, CSV import safety, v1 migration, stale edit, multi-tab, keyboard file pickers, phone layout on all tabs)
- `npm audit`: 0 vulnerabilities
- GitHub Actions on PR #1: green for v0.1. Results for the latest push are on the PR.

## Security assessment

Method: threat review against OWASP Top 10 categories that apply to a client-only app, and a code/security review by a separate Claude agent. The main data-loss findings have regression tests. These fixes do not have their own test: the frame guard, report preset refresh, stale confirm-button removal, item id and import count limits, confirm-button announcements and the chart focus ring. The other-tab test covers the reload path, not two tabs saving at the same instant.

| Risk | Status |
|---|---|
| XSS (A03) | Mitigated: `textContent` only, lint rule bans HTML sinks, CSP `script-src 'self'`, e2e payload test |
| Injection via CSV/backup files | Mitigated: shared validators, size limits, type/sign/range checks, prototype-key probe tested |
| CSV formula injection | Mitigated: export prefixing, unit test |
| Sensitive data exposure (A02/A04) | Mitigated by design: no client PII fields; data never leaves the device (CSP `connect-src 'none'`, e2e test) |
| Broken access control / auth (A01/A07) | **Accepted risk**: no logins. Anyone with the device can edit. Mitigation is device-level (OS login). Fix requires D6 |
| Security misconfiguration (A05) | CSP via meta tag. `frame-ancestors` can't be set by meta, so a JS frame guard is used. GitHub Pages can't set headers |
| Vulnerable components (A06) | No runtime dependencies; `npm audit` in CI |
| Integrity failures (A08) | Ledger + undo, confirmed restore/replace, other-tab conflict check, quarantine of unreadable data |
| Logging (A09) | The transaction ledger is an audit trail of stock changes. No security event logging (no server) |
| Path traversal (dev server) | Mitigated: allow-list of files, 127.0.0.1 only |

Review findings fixed in this release: undo with an empty visit id wiping history; replace-import emptying the inventory; stale edit reverting stock; keyboard-inaccessible file inputs; unreadable data being overwritten; crafted dates crashing the app; other-tab overwrites; sign-mismatched imported entries; tiny quantities rounding to zero; stale restore button; stale report presets; unbounded item ids; confirm-button screen-reader text; chart focus ring.

## Git

Branch `claude/project-thread-7rxts9` → PR #1 into `main`. Commits:
1. First working version of the pantry inventory tracker
2. Add stock ledger, versioned storage and planning docs
3. Add hand-out, stock in/out and report screens, backups, e2e tests
4. Fix review findings; docs, report and screenshots

## Deployment

1. Merge PR #1.
2. Settings → Pages → Deploy from branch `main` / root.
3. Open `https://amendrinos.github.io/pantry-inventory-tracker/`.

No build step, environment variables or secrets are needed.

## Known limitations

- One device per inventory; no sync, no logins or roles.
- Browser data clearing deletes the inventory. Backups are manual (the app shows the last backup date).
- Visits are counted, not unique households.
- Print layout and screen-reader behavior were reviewed by hand in code, not tested with real devices or assistive technology.
- localStorage is about 5 MB, which is roughly 20,000+ history entries. History is capped at 50,000 entries on load.

## Recommendations

1. Recruit a pilot pantry (outreach emails are drafted) and let their feedback drive the next features.
2. Ask the pilot pantry whether volunteers share one device. If not, design D6 (server, accounts, roles) with them.
3. Add an installable offline mode (service worker) and a Spanish translation if the pilot needs them.

## Actions requiring a human

- ~~Decide server vs. serverless~~: decided 2026-12-17, serverless for the pilot.
- **Merge PR #1** and **enable GitHub Pages**. Claude's environment can't change repository settings.
- Set the repo description and topics (About ⚙️).
- Send the pantry outreach emails (drafts in the project files).
