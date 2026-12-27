# Pantry Inventory Tracker

A free, private inventory tracker for small food pantries, made to be used on a phone while standing at the shelf. It logs deliveries, household visits, shelf counts and throw-outs, flags food that is expiring or running low, produces the reports a food bank or donor asks for, and drafts donation requests from the actual shortfalls.

There's nothing to install, and it never stores anything about the people a pantry serves. One person can use it with no account, and the data stays on their device. A team can share one inventory from their own phones, with a sign-in for each person and the data locked so that only the team can read it.

**Try it:** https://amendrinos.github.io/pantry-inventory-tracker/ (tap **Load sample data**)

![Four phone screens: home, typing a delivery as a list, checking it before saving, and handing out a standard bag](docs/screenshot-phone.png)

> **Status:** v2.2 (December 2026). Team sharing is built and tested, and is switched off on the live site until its online storage is connected. No pantry has used it yet. The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md) and [PROJECT_REPORT.md](PROJECT_REPORT.md).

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

**Share with a team.** A coordinator invites people with a link or a QR code. Everyone then works on the same inventory from their own phone or computer, and changes show up for the others within about 15 seconds.

- Each person has their own sign-in. The history shows who logged what, and the coordinator can remove someone at any time.
- It keeps working without a connection and catches up later. Two people logging at once both count.
- The inventory is locked on the device before it's sent (end-to-end encryption), so neither Google, which stores it, nor whoever runs the site can read it.
- To turn it on for your own copy, see [docs/SHARING_SETUP.md](docs/SHARING_SETUP.md).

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

Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save. The app is then at `https://<user>.github.io/pantry-inventory-tracker/`. Each browser that opens it keeps its own data unless you [turn on team sharing](docs/SHARING_SETUP.md).

## For developers

No framework and no build step. One library is bundled, [ZXing](https://github.com/zxing-js/library) 0.21.3, which reads barcodes in browsers that can't do it themselves. It loads only when the scanner opens. The dev tools are ESLint and Playwright, pinned in `package-lock.json`.

```bash
npm ci                              # install dev tools
npx playwright install chromium     # once, for end-to-end tests
npm run lint                        # ESLint (includes rules that ban innerHTML)
npm test                            # 102 unit tests (Node's built-in runner)
npm run test:e2e                    # 24 browser tests in headless Chromium
npm run check                       # all of the above
npm run test:cloud                  # 37 sharing tests against Google's Firebase emulators (needs Java 21)
npm start                           # local server on port 8000 (or PORT)
```

GitHub Actions runs lint, unit tests, end-to-end tests, sharing tests and `npm audit` on every push.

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
sync.js           combines changes made on several devices
vault.js          locks and unlocks what is shared
auth.js           signing in (Firebase Authentication)
cloud.js          the online storage (Cloud Firestore)
team.js           ties those together: join, sync, leave
team-screen.js    the "Share with your team" screen
team-config.js    which Firebase project to use (empty: sharing is off)
firestore.rules   who may read and write what
scan.js           camera and USB barcode scanning
app.js            the other screens
ui.js             small page helpers (elements, messages, dialogs)
sw.js             offline copy of the app (never any pantry data)
sample-data.js    fictional demo data built with the real ledger rules
vendor/           the bundled barcode library and its license
scripts/serve.mjs tiny static server for development and tests
scripts/firebase-setup.sh  sets up the Firebase project behind team sharing
tests/            unit tests;  e2e/  browser tests;  emulator/  sharing tests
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
- **Data stays local unless a team shares it.** Everything is in the browser's `localStorage`. With sharing switched off, a Content Security Policy with `connect-src 'none'` blocks the page's scripts from sending anything over the network, and an end-to-end test checks it. With it on, the policy allows Google's three service addresses and nothing else.
- **Shared data is end-to-end encrypted.** Each pantry has a random 128-bit secret that travels only in the part of the invite link after `#`, which browsers don't send to servers. An AES-256-GCM key is derived from it on each device. Item names, quantities, history, settings and people's names are encrypted before they leave.
- **Getting in takes three things:** the key, a sign-in, and an invite that is still open (7 days, or until the coordinator cancels it). The [access rules](firestore.rules) are enforced by Google's servers. Removing someone blocks them at once and cancels open invites. The tests run the real rules against Google's emulator, including attempts to join without an invite, use someone else's email, edit or back-date a change, and log under another name.
- **What isn't hidden when sharing:** each person's email address, and when each account made changes. Volunteers can't see each other's emails, only the coordinator can. The owner of the Firebase project can too.
- **The camera stays private.** Barcode frames are read on the device and thrown away. Barcodes are not looked up online, which is why the app asks for a name the first time.
- **No secrets in the code.** The Firebase settings in `team-config.js` are public by design, passwords go straight to Google and are never stored by the app, and there is nothing in `.env` (see `.env.example`). The AI step is copy-and-paste, so there is no key in the page to steal.
- **XSS-safe rendering.** All text is added with `textContent`. ESLint fails the build on `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`. A test adds an item named `<img src=x onerror=alert(1)>` and checks that it shows as text.
- **Untrusted files are validated.** CSV imports and backups go through the same validators as the forms: types, ranges, lengths, dates, allowed values, sizes (2 MB CSV, 10 MB backup, 5,000 items), and sign checks on history entries.
- **CSV injection defense.** Exported cells starting with `=`, `+`, `-` or `@` are prefixed so Excel and Sheets won't run them as formulas.
- **Integrity.** Every stock change is a ledger entry. Restores and replace-imports need a second click. A change saved in another tab is never silently overwritten, and unreadable saved data is set aside rather than overwritten.
- **Framing.** The app refuses to run inside another site's frame (clickjacking).
- **Trade-offs to know about:** anyone who can unlock the device can use the app, because it stays signed in. Clearing browser data deletes that device's copy. Nobody can recover a lost key, so a team should keep a backup file, which is not encrypted. A removed person's phone is cleared the next time it connects, but no app can take back what someone already saw or copied. See [DECISIONS.md](DECISIONS.md) D16.

## How I used AI

Claude (Anthropic) wrote this tool from my briefs, and the tool itself uses AI in one deliberate place.

**Building it**
- I chose the project (a pantry tracker that flags expiring stock and drafts donation requests) and wrote the brief for v1.0, which asked for security, privacy, testing and documentation.
- Claude proposed the design: a single-page app with no server, no data about the people served, and the rules in testable modules. I was given the choice of adding a server with logins and decided to stay serverless for v1.0. The design decisions are written down in [DECISIONS.md](DECISIONS.md).
- Claude wrote the code, the unit tests and the browser tests, and ran them, including a check that a script-injection item name shows as plain text.
- For v1.0, a separate Claude agent acted as code and security reviewer. It found real bugs: an undo that could wipe the history when given a hand-crafted backup, a spreadsheet import that could empty the inventory, and an edit form that could silently undo a hand-out. Each one was fixed along with a test that reproduces it.
- For v2.0, I asked for the site to be much easier to use for logging inventory. Claude worked out what was slow (one form per item, one date per item, typing every name), then designed, built and tested the Log screen, typed lists, barcode scanning and the phone layout.
- For v2.1, I asked for an onboarding questionnaire for pantries. Claude chose the questions and built it into the tracker, so the answers do the setup.
- For v2.2, I decided that a pantry shouldn't be tied to one device, and chose separate sign-ins plus locked data over a simple shared link. Claude proposed the options, then designed, built and tested the sharing.
- Claude also proposed treating use-by and best-by dates differently. Treating every passed date as "throw it out" would waste good food.

**In the tool**
- Reading a typed or spoken list is done with ordinary rules on the device, not AI, so it works offline and nothing is sent anywhere.
- Donation drafts come from a fixed template, so they work offline and are predictable.
- The **"Copy polish-with-Claude prompt"** button builds a prompt from the live shortfalls. It tells Claude the audience, asks for a short, specific request, and tells it *not to invent facts* such as the number of families served, using [brackets] for anything a volunteer should fill in. A person always reviews and sends the final message.

*(Update this section after the pantry pilot with what volunteers asked for and what changed.)*

## Roadmap

Driven by the pilot pantry's feedback. Ideas so far:

- Spanish translation

## License

MIT. Free for any pantry or nonprofit to use and change. The bundled ZXing library has its own license in [vendor/](vendor/).
