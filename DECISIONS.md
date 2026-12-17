# Decisions

Consequential architecture decisions and assumptions, newest last. Each one is reversible unless noted.

## D1. Static, local-first web app (no server) — 2026-12-17
**Decision:** The app is plain HTML/CSS/JavaScript with no build step and no backend. Data lives in the browser's `localStorage`.
**Why:** The target users are small volunteer-run pantries. A static page is free to host (GitHub Pages), has nothing to install, no server to patch, and no central database that could be breached. A pantry can adopt it without an IT review.
**Trade-off:** No shared data across devices and no logins. Clearing browser data deletes the inventory, so the app offers JSON and CSV backups and asks the browser for persistent storage.
**Revisit when:** the pilot pantry needs several volunteers on different devices at once. Then see D6.

## D2. No personal data about the people served — 2026-12-17
**Decision:** The app has no fields for names, addresses, phone numbers, IDs or any other identifying information about pantry clients. A household visit records only the date, the items handed out and an optional *count* of people in the household (common in food bank reporting).
**Why:** Data minimization. Data the app never collects cannot leak, and it keeps the tool clear of the privacy rules that apply to client intake systems.
**Consequence:** Reports count visits (households served), not unique households. Pantries that need unique-household reporting keep using their food bank's intake system for that.

## D3. AI is a copy-paste prompt, not an API call — 2026-12-17
**Decision:** Donation requests are drafted by a deterministic template. A button builds a prompt to paste into Claude for polishing.
**Why:** A browser app calling an LLM API would have to hold an API key in the page, where anyone can take it. Copy-paste also keeps a person reviewing every message that goes out, and the prompt carries only shortfalls and the pantry's public details.

## D4. Use-by vs. best-by dates — 2026-12-17
**Decision:** Items carry a date type. Past a use-by date = "pull it" and counted as unusable stock. Past a best-by date = "check quality and your food bank's policy", still counted as stock.
**Why:** Many shelf-stable foods remain safe after a best-by date; treating every passed date as waste would throw away good food.

## D5. Stock changes go through a ledger — 2026-12-17
**Decision:** Every change to a quantity (receive, hand out, discard, count correction) is recorded as a transaction with a signed `delta`. Item quantities are the current balance; transactions are the history used by reports.
**Why:** Reports (pounds received, pounds distributed, waste) need history, and an audit trail makes mistakes traceable. Transactions copy the item's name, category and unit so history stays readable after an item is deleted.

## D6. If a server is ever added — 2026-12-17 (not implemented)
Proposed shape: Node.js + SQLite (or a managed Postgres), session-cookie auth with Argon2id password hashes, roles `admin` / `coordinator` / `volunteer`, server-side validation reusing `logic.js` and `ledger.js`, and the same no-client-PII rule. Held until a real pantry asks for multi-user access, because it adds hosting cost and an attack surface. Alexandros confirmed on 2026-12-17: stay serverless for the pilot.

## D7. Versioned storage schema with migration — 2026-12-17
**Decision:** All app data is stored under one key, `pantry.data.v2`, with a `schemaVersion` field. On load, data from the v1 keys (`pantry.items.v1`, `pantry.settings.v1`) is migrated automatically and the old keys are removed only after the new data is saved.
**Why:** Pantries' existing data must survive upgrades.

## D8. Minimal tooling: no framework, dev-only dependencies — 2026-12-17
**Decision:** No runtime dependencies. Dev dependencies are only ESLint (linting) and Playwright (end-to-end tests), pinned in `package-lock.json`.
**Why:** Nothing to update or audit at runtime; a future volunteer developer can read every line.

## D9. Weight tracking via pounds per unit — 2026-12-17
**Decision:** Items have an optional `lbsPerUnit`. Transactions compute pounds from it. Receipts can override with a weighed total.
**Why:** Food banks and grant reports usually ask for pounds, but volunteers count units.
