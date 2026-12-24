# Pantry Inventory Tracker

A free, private inventory tracker for small food pantries, made to be used on a phone while standing at the shelf. It logs deliveries, household visits, shelf counts and throw-outs, flags food that is expiring or running low, produces the reports a food bank or donor asks for, and drafts donation requests from the actual shortfalls.

There's no account, no server and nothing to install. The data stays on the device it's entered on, and it never stores anything about the people a pantry serves.

**Try it:** https://amendrinos.github.io/pantry-inventory-tracker/ (tap **Load sample data**)

![Four phone screens: home, typing a delivery as a list, checking it before saving, and handing out a standard bag](docs/screenshot-phone.png)

> **Status:** v2.1 (December 2026). No pantry has used it yet. The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md) and [PROJECT_REPORT.md](PROJECT_REPORT.md).

## Why

Many small pantries track stock on paper, in a spreadsheet, or by eye. A 2025 local news story about a Norfolk pantry described the director keeping visual notes on what is running low. That works until:

- a case of formula or milk passes its use-by date at the back of a shelf,
- the pantry runs out of peanut butter and no one asked donors for it in time,
- the food bank asks how many pounds went out last month, or
- a volunteer spends an evening writing the same "here's what we need" email again.

## Features

**Logging.** One **Log** screen handles four jobs: food came in, hand out, count shelves, throw out. Build a list, check it, save it once.

- **Tap** plus and minus next to an item, or type a number.
- **Type, paste or say a list.** "40 cans green beans, 12 peanut butter exp Mar 2028, 2 cases of 24 corn" becomes a list to check before anything is saved. To say it, use the microphone on the phone's keyboard.
- **Scan barcodes** with the phone's camera or a USB scanner. The first time a barcode is seen, the app asks what it is. After that it just counts.
- **Standard bags.** Save what usually goes in a bag and put it on a visit with one tap, or repeat the last visit.
- **Undo** right after saving, or later from the history. An unfinished list is still there after the page closes.

**Setup questions.** Six short steps ask what a pantry carries, what goes in a usual bag, how many households come in a week and how much to keep on hand. The answers become the item list, the targets and a standard bag. A pantry can also send a copy of its answers to whoever is helping it. Link straight to it: https://amendrinos.github.io/pantry-inventory-tracker/#setup

**Everything else**

| Screen | What it does |
|---|---|
| **Home** | The four jobs, food to use first with a button to hand it out or throw it out, and what's running low. |
| **Inventory** | Search, filter and sort. Each item can hold several package dates, each with its own quantity, plus category, target amount, weight, shelf and barcodes. Prints a count sheet for the clipboard. |
| **Reports** | Any period: household visits, people served, items and pounds received, handed out and thrown out, a weekly chart (with a table), and breakdowns. Full history with undo. Export as CSV, or print. |
| **Ask for donations** | A needs list built from shortfalls, a ready-to-send draft for four audiences, and a "polish with Claude" prompt. See [How I used AI](#how-i-used-ai). |
| **Settings** | Pantry details, backup and restore, spreadsheet (CSV) import and export, sample data, delete all. |

**Safe defaults.** Hand-outs use the oldest in-date packages first and never take food past a use-by date. Past best-by is flagged to check, not treated as waste. It can't hand out more than is on the shelf.

**Works offline** after the first visit, and can be added to a phone's home screen.

![Inventory screen](docs/screenshot-inventory.png)

![Reports screen](docs/screenshot-reports.png)

## Try it

Open the [live site](https://amendrinos.github.io/pantry-inventory-tracker/) and tap **Load sample data** (a fictional pantry with six weeks of made-up history). To start for real, tap **Answer a few questions**, then count the shelves. If you loaded the sample data, **Start my own pantry** on the Home screen clears it.

To run your own copy, download or clone this repository and open `index.html`, or run `npm start` with Node.js 20+ and go to `http://localhost:8000`. The camera scanner and offline use need the second way (or an `https` site).

### Put it online for free (GitHub Pages)

Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save. The app is then at `https://<user>.github.io/pantry-inventory-tracker/`. Each browser that opens it keeps its own data.

## For developers

No framework and no build step. One library is bundled, [ZXing](https://github.com/zxing-js/library) 0.21.3, which reads barcodes in browsers that can't do it themselves. It loads only when the scanner opens. The dev tools are ESLint and Playwright, pinned in `package-lock.json`.

```bash
npm ci                              # install dev tools
npx playwright install chromium     # once, for end-to-end tests
npm run lint                        # ESLint (includes rules that ban innerHTML)
npm test                            # 79 unit tests (Node's built-in runner)
npm run test:e2e                    # 23 browser tests in headless Chromium
npm run check                       # all of the above
npm start                           # local server on port 8000 (or PORT)
```

GitHub Actions runs lint, unit tests, end-to-end tests and `npm audit` on every push.

```
index.html        page structure
styles.css        layout (phone first), dark mode, print styles
logic.js          items: package dates, flags, needs list, donation drafts, CSV
ledger.js         stock movements, visits, undo, activity reports
storage.js        saving, schema versions and upgrades, backups, unfinished lists
quicklog.js       reads a typed or spoken list into items, quantities and dates
catalog.js        common pantry foods with category, unit and weight
log-screen.js     the Log screen
setup.js          turns the setup answers into items, targets and a bag
setup-screen.js   the setup questions
scan.js           camera and USB barcode scanning
app.js            the other screens
ui.js             small page helpers (elements, messages, dialogs)
sw.js             offline copy of the app (never any pantry data)
sample-data.js    fictional demo data built with the real ledger rules
vendor/           the bundled barcode library and its license
scripts/serve.mjs tiny static server for development and tests
tests/            unit tests;  e2e/  browser tests
TASKS.md          progress tracker;  DECISIONS.md  architecture decisions
```

To release a change, raise the version in `package.json`, `index.html`, `sw.js` and `scan.js` together, so that phones with an offline copy pick it up. A unit test fails if they differ.

### Data formats

Item CSV (only `name` and `quantity` are required; dates are `YYYY-MM-DD`; `dateType` is `best-by` or `use-by`):

```
id,name,category,quantity,unit,par,expires,dateType,location,notes,lbsPerUnit,barcodes
s3,Peanut butter (16 oz),Canned protein,14,jars,40,2027-04-23,best-by,Shelf B2,Top request,1,
s3,Peanut butter (16 oz),Canned protein,12,jars,40,2027-10-20,best-by,Shelf B2,Top request,1,
```

An item with several package dates has one row per date. Rows are matched to the inventory by `id`, or by name and unit.

A sample is in [sample-data/sample-inventory.csv](sample-data/sample-inventory.csv). Rows with problems are skipped and listed. Imports ask for confirmation, never empty the inventory because of a bad file, and record quantity changes in the history.

The JSON backup holds `items`, `transactions`, `bags` and `settings` with a `schemaVersion`. Everything in a backup is re-validated on restore. Data and backups from every earlier version still load.

## Security and privacy

The tool is designed to hold as little sensitive data as possible. The full assessment is in [PROJECT_REPORT.md](PROJECT_REPORT.md#security-assessment).

- **No client data, by design.** There are no fields for the names, addresses, phone numbers or IDs of the people served. A visit stores only the date, the items and an optional head count. Note fields say "no personal information".
- **Data stays local.** Everything is in the browser's `localStorage`. A Content Security Policy with `connect-src 'none'` blocks the page's scripts from sending data over the network, and an end-to-end test checks it.
- **The camera stays private.** Barcode frames are read on the device and thrown away. Barcodes are not looked up online, which is why the app asks for a name the first time.
- **No secrets anywhere.** No API keys, no accounts, nothing in `.env` (see `.env.example`). The AI step is copy-and-paste, so there is no key in the page to steal.
- **XSS-safe rendering.** All text is added with `textContent`. ESLint fails the build on `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`. A test adds an item named `<img src=x onerror=alert(1)>` and checks that it shows as text.
- **Untrusted files are validated.** CSV imports and backups go through the same validators as the forms: types, ranges, lengths, dates, allowed values, sizes (2 MB CSV, 10 MB backup, 5,000 items), and sign checks on history entries.
- **CSV injection defense.** Exported cells starting with `=`, `+`, `-` or `@` are prefixed so Excel and Sheets won't run them as formulas.
- **Integrity.** Every stock change is a ledger entry. Restores and replace-imports need a second click. A change saved in another tab is never silently overwritten, and unreadable saved data is set aside rather than overwritten.
- **Framing.** The app refuses to run inside another site's frame (clickjacking).
- **Trade-offs to know about:** anyone who can use the device can use the app (no logins), and clearing browser data deletes it, so export backups. A multi-user version would need a server, accounts and roles; see [DECISIONS.md](DECISIONS.md) D6.

## How I used AI

Claude (Anthropic) wrote this tool from my briefs, and the tool itself uses AI in one deliberate place.

**Building it**
- I chose the project (a pantry tracker that flags expiring stock and drafts donation requests) and wrote the brief for v1.0, which asked for security, privacy, testing and documentation.
- Claude proposed the design: a single-page app with no server, no data about the people served, and the rules in testable modules. I was given the choice of adding a server with logins and decided to stay serverless for the pilot. The design decisions are written down in [DECISIONS.md](DECISIONS.md).
- Claude wrote the code, the unit tests and the browser tests, and ran them, including a check that a script-injection item name shows as plain text.
- For v1.0, a separate Claude agent acted as code and security reviewer. It found real bugs: an undo that could wipe the history when given a hand-crafted backup, a spreadsheet import that could empty the inventory, and an edit form that could silently undo a hand-out. Each one was fixed along with a test that reproduces it.
- For v2.0, I asked for the site to be much easier to use for logging inventory. Claude worked out what was slow (one form per item, one date per item, typing every name), then designed, built and tested the Log screen, typed lists, barcode scanning and the phone layout.
- For v2.1, I asked for an onboarding questionnaire for pantries. Claude chose the questions and built it into the tracker, so the answers do the setup.
- Claude also proposed treating use-by and best-by dates differently. Treating every passed date as "throw it out" would waste good food.

**In the tool**
- Reading a typed or spoken list is done with ordinary rules on the device, not AI, so it works offline and nothing is sent anywhere.
- Donation drafts come from a fixed template, so they work offline and are predictable.
- The **"Copy polish-with-Claude prompt"** button builds a prompt from the live shortfalls. It tells Claude the audience, asks for a short, specific request, and tells it *not to invent facts* such as the number of families served, using [brackets] for anything a volunteer should fill in. A person always reviews and sends the final message.

*(Update this section after the pantry pilot with what volunteers asked for and what changed.)*

## Roadmap

Driven by the pilot pantry's feedback. Ideas so far:

- Optional shared data for pantries with several volunteers on different devices (needs the server design in DECISIONS.md D6)
- Spanish translation

## License

MIT. Free for any pantry or nonprofit to use and change. The bundled ZXing library has its own license in [vendor/](vendor/).
