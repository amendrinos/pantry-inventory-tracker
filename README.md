# Pantry Inventory Tracker

A free, private inventory tracker for small food pantries. It flags food that is expiring or past date, shows what is running low, records donations and household visits, produces the reports a food bank or donor asks for, and drafts donation requests from the actual shortfalls, with an optional AI step to polish the wording.

It is a single web page. There's no account, no server and no install, and the data never leaves the device it's entered on. It never stores anything about the people a pantry serves.

![Dashboard with sample data](docs/screenshot-dashboard.png)

> **Status:** v1.0 (December 2026). The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md) and [PROJECT_REPORT.md](PROJECT_REPORT.md).

## Why

Many small pantries track stock on paper, in a spreadsheet, or by eye. A 2025 local news story about a Norfolk pantry described the director keeping visual notes on what is running low. That works until:

- a case of formula or milk passes its use-by date at the back of a shelf,
- the pantry runs out of peanut butter and no one asked donors for it in time,
- the food bank asks how many pounds went out last month, or
- a volunteer spends an evening writing the same "here's what we need" email again.

## Features

| Screen | What it does |
|---|---|
| **Dashboard** | Counts and lists: past use-by (pull it), past best-by (check it), distribute first (within 7 days), watch (within 30 days), out of stock, running low. |
| **Hand out** | Record a household visit. The item list is sorted first-expiring-first; enter how many of each, and optionally the number of people. All-or-nothing: it can't hand out more than is on the shelf, or anything past a use-by date. |
| **Stock in / out** | Record donations by source (food bank, grocery rescue, food drive, donor, purchased), throw-outs by reason, and shelf recounts. Recent history with two-step undo. |
| **Inventory** | Add and edit items with category, unit, target (par) level, pounds per unit, package date and date type, and shelf location. Search, filter, print. |
| **Reports** | Any date range: household visits, people served, items and pounds received / handed out / thrown out, a weekly chart (with a table view), and breakdowns by source, category and reason. Export history as CSV, or print. |
| **Donation request** | A needs list built from shortfalls, a ready-to-send draft for four audiences, and a "polish with Claude" prompt. See [How I used AI](#how-i-used-ai). |
| **Data & settings** | Pantry details and flag windows, full JSON backup and restore, spreadsheet (CSV) import and export, sample data, delete all. |

![Hand out screen](docs/screenshot-handout.png)

![Reports screen](docs/screenshot-reports.png)

## Try it

1. Download or clone this repository.
2. Open `index.html` in a modern browser (Chrome, Edge, Firefox, Safari). Or, with Node.js 20+, run `npm start` and go to `http://localhost:8000`.
3. Go to **Data & settings** and click **Load sample data** (a fictional pantry with six weeks of synthetic history).

### Put it online for free (GitHub Pages)

Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save. The app is then at `https://<user>.github.io/pantry-inventory-tracker/`. Each browser that opens it keeps its own data.

## For developers

No framework and no runtime dependencies. The dev tools are ESLint and Playwright, pinned in `package-lock.json`.

```bash
npm ci                              # install dev tools
npx playwright install chromium     # once, for end-to-end tests
npm run lint                        # ESLint (includes rules that ban innerHTML)
npm test                            # 40 unit tests (Node's built-in runner)
npm run test:e2e                    # 11 browser tests in headless Chromium
npm run check                       # all of the above
npm start                           # local server on port 8000 (or PORT)
```

GitHub Actions runs lint, unit tests, end-to-end tests and `npm audit` on every push.

```
index.html        page structure (7 tabs)
styles.css        layout, phone layout, print styles
logic.js          items: dates, expiry and stock flags, needs list, donation drafts, CSV
ledger.js         stock movements, household visits, undo, activity reports
storage.js        localStorage persistence, schema versions and migration, backups
app.js            connects the page to the modules above (no business rules)
sample-data.js    fictional demo data built with the real ledger rules
scripts/serve.mjs tiny static server for development and tests
tests/            unit tests;  e2e/  browser tests
TASKS.md          progress tracker;  DECISIONS.md  architecture decisions
```

### Data formats

Item CSV (only `name` and `quantity` are required; dates are `YYYY-MM-DD`; `dateType` is `best-by` or `use-by`):

```
id,name,category,quantity,unit,par,expires,dateType,location,notes,lbsPerUnit
s3,Peanut butter (16 oz),Canned protein,35,jars,40,2027-04-16,best-by,Shelf B2,Top request,1
```

A sample is in [sample-data/sample-inventory.csv](sample-data/sample-inventory.csv). Rows with problems are skipped and listed. Imports ask for confirmation, never empty the inventory because of a bad file, and record quantity changes in the history.

The JSON backup holds `items`, `transactions` and `settings` with a `schemaVersion`. Everything in a backup is re-validated on restore.

## Security and privacy

The tool is designed to hold as little sensitive data as possible. The full assessment is in [PROJECT_REPORT.md](PROJECT_REPORT.md#security-assessment).

- **No client data, by design.** There are no fields for the names, addresses, phone numbers or IDs of the people served. A visit stores only the date, the items and an optional head count. Note fields say "no personal information".
- **Data stays local.** Everything is in the browser's `localStorage`. A Content Security Policy with `connect-src 'none'` blocks the page from sending anything over the network, and an end-to-end test checks it.
- **No secrets anywhere.** No API keys, no accounts, nothing in `.env` (see `.env.example`). The AI step is copy-and-paste, so there is no key in the page to steal.
- **XSS-safe rendering.** All text is added with `textContent`. ESLint fails the build on `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`. A test adds an item named `<img src=x onerror=alert(1)>` and checks that it shows as text.
- **Untrusted files are validated.** CSV imports and backups go through the same validators as the forms: types, ranges, lengths, dates, allowed values, sizes (2 MB CSV, 10 MB backup, 5,000 items), and sign checks on history entries.
- **CSV injection defense.** Exported cells starting with `=`, `+`, `-` or `@` are prefixed so Excel and Sheets won't run them as formulas.
- **Integrity.** Every stock change is a ledger entry. Restores and replace-imports need a second click. A change saved in another tab is never silently overwritten, and unreadable saved data is set aside rather than overwritten.
- **Framing.** The app refuses to run inside another site's frame (clickjacking).
- **Trade-offs to know about:** anyone who can use the device can use the app (no logins), and clearing browser data deletes it, so export backups. A multi-user version would need a server, accounts and roles; see [DECISIONS.md](DECISIONS.md) D6.

## How I used AI

I built this with Claude (Anthropic) as a pair programmer, and the tool itself uses AI in one deliberate place.

**Building it**
- I chose the project (a pantry tracker that flags expiring stock and drafts donation requests) and wrote the brief for v1.0, which asked for security, privacy, testing and documentation.
- Claude proposed the design: a single-page app with no server, no data about the people served, and the rules in testable modules. I was given the choice of adding a server with logins and decided to stay serverless for the pilot. The design decisions are written down in [DECISIONS.md](DECISIONS.md).
- Claude wrote the code, the unit tests and the browser tests, and ran them, including a check that a script-injection item name shows as plain text.
- A separate Claude agent acted as code and security reviewer. It found real bugs: an undo that could wipe the history when given a hand-crafted backup, a spreadsheet import that could empty the inventory, and an edit form that could silently undo a hand-out. Each one was fixed along with a test that reproduces it.
- Claude also proposed treating use-by and best-by dates differently. Treating every passed date as "throw it out" would waste good food.

**In the tool**
- Donation drafts come from a fixed template, so they work offline and are predictable.
- The **"Copy polish-with-Claude prompt"** button builds a prompt from the live shortfalls. It tells Claude the audience, asks for a short, specific request, and tells it *not to invent facts* such as the number of families served, using [brackets] for anything a volunteer should fill in. A person always reviews and sends the final message.

*(Update this section after the pantry pilot with what volunteers asked for and what changed.)*

## Roadmap

Driven by the pilot pantry's feedback. Ideas so far:

- Barcode scanning with a phone camera
- Optional shared data for pantries with several volunteers on different devices (needs the server design in DECISIONS.md D6)
- Installable offline app (service worker)
- Spanish translation

## License

MIT. Free for any pantry or nonprofit to use and change.
