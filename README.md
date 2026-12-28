# Pantry Inventory Tracker

A free, private inventory tracker for small food pantries. Volunteers log food in a few taps on a phone. From that log it works out what will run out and when, how much to ask donors for, what won't be handed out before its date, and what to put in the bags.

There's nothing to install, and it never stores anything about the people a pantry serves. One person can use it with no account, and the data stays on their device. A team can share one inventory from their own phones, with a sign-in for each person and the data locked so that only the team can read it.

**Try it:** https://amendrinos.github.io/pantry-inventory-tracker/ (tap **Try it with a made-up pantry**)

![Home screen: a list of things to do this week with a button for each, and figures for food on hand, food that could go to waste and households](docs/screenshot-home.png)

> **Status:** v3.0 (December 2026). No pantry has used it yet, so every number in these pictures is made up. The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md) and [PROJECT_REPORT.md](PROJECT_REPORT.md).

## Why

Many small pantries track stock on paper, in a spreadsheet, or by eye. A 2025 local news story about a Norfolk pantry described the director keeping visual notes on what is running low. That works until:

- a case of formula or milk passes its use-by date at the back of a shelf,
- the pantry runs out of peanut butter and no one asked donors for it in time,
- the food bank asks how many pounds went out last month, or
- a volunteer spends an evening writing the same "here's what we need" email again.

## What it answers

| Question | Where | How |
|---|---|---|
| What needs doing today? | **Home** | One list, most urgent first, with the reason and a button for each: take this off the shelf, give out 53 lbs of apples by Friday, ask for tuna. |
| What will run out, and when? | **Plan**, each item | A forecast from the pantry's own hand-outs, with a likely range instead of a single number. |
| How much should we ask for? | **Plan** | Expected use for the weeks you choose, plus a margin for busy weeks, less what's on the shelf and will still be good. |
| What won't be used in time? | **Plan** | Each package date is checked against how fast the item goes. |
| What goes in the bags? | **Plan** | Balanced bags for the households you expect, using food close to its date first, then healthier food. |
| How did we do? | **Reports** | Meals, pounds, households, sources and waste for any period, in sentences a board or funder can read. |

![Plan screen: a table of items with how many are on hand, how many go out a week, how long they last and how many to ask for](docs/screenshot-plan.png)

![Four phone screens: home, what to ask for, bags for the next open day, and how fast peanut butter goes with a forecast range](docs/screenshot-phone.png)

## How the numbers are worked out

The full explanation is on the site under [How it works](https://amendrinos.github.io/pantry-inventory-tracker/#how), and the reasoning is in [DECISIONS.md](DECISIONS.md) D18 to D21. In short:

- **Empty shelves are allowed for.** A week with no peanut butter to give isn't a week when nobody wanted any, so weeks when an item was out are left out of its average.
- **Four simple methods compete.** Each one forecasts every past week from only the weeks before it, and the closest is used for the weeks ahead. One of them is Teunter, Syntetos and Babai's method for things people take only now and then.
- **Every forecast has a range**, set by how wrong the forecasts have been for that item.
- **Food is used oldest date first** at that rate, and whatever is left when its date comes is at risk.
- **Nutrition ranks** (choose often, sometimes, rarely) follow the [guidelines written for food banks](https://healthyeatingresearch.org/research/healthy-eating-research-nutrition-guidelines-for-the-charitable-food-system/), from three numbers on the package label. Nothing is guessed.

### How good are the forecasts?

`npm run measure` makes up demand where the true rate is known, then forecasts four weeks from thirteen weeks of history, 4,000 times for each row. The range is meant to hold the real total 80% of the time.

| Made-up demand | Real total fell in the range | Forecast off by | Repeating last week off by |
|---|---|---|---|
| Steady, 2 to 27 a week | 80.2% | 12.9% | 22.5% |
| Now and then, 0.3 to 2 a week | 80.2% | 46.9% | 80.3% |
| Jumped 60% six weeks ago | 82.0% | 14.2% | 22.6% |
| Climbing 6% every week | **36.9%** | 23.2% | 20.7% |

The last row is a real weakness: when demand keeps climbing, the forecast runs behind it, and the site says so. These are simulations. How it does with a real pantry's history isn't known yet, so the **Plan** screen checks itself against that pantry's own past weeks and shows the result.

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

**Ask Claude (optional).** With their own Claude API key, a coordinator can ask questions in plain words ("Are we serving more households than last month?"), turn a photo or an emailed list of a delivery into lines to check, and have a donation letter rewritten. Claude can only read the inventory. It has no way to change it, and everything it writes is a draft for a person to check. The rest of the tracker works the same without it.

**Everything else**

| Screen | What it does |
|---|---|
| **Inventory** | Search, filter and sort. Each item can hold several package dates, each with its own quantity, plus category, target amount, weight, shelf, barcodes and nutrition. Prints a count sheet for the clipboard. |
| **Reports** | Compares a period with the one before it, with charts by week, source, category and nutrition. Full history with undo. Export as CSV, or print. |
| **Ask for donations** | A ready-to-send draft for four audiences, built from what the plan says is running short, with or without amounts. |
| **Settings** | Pantry details, backup and restore, spreadsheet (CSV) import and export, sample data, delete all. |

**Safe defaults.** Hand-outs use the oldest in-date packages first and never take food past a use-by date. Past best-by is flagged to check, not treated as waste. It can't hand out more than is on the shelf.

**Works offline** after the first visit, and can be added to a phone's home screen.

![Reports screen: 1,322 meals' worth of food handed out, with a summary in sentences, figures and a weekly chart](docs/screenshot-reports.png)

## Try it

Open the [live site](https://amendrinos.github.io/pantry-inventory-tracker/) and tap **Try it with a made-up pantry** (13 weeks of made-up history). To start for real, tap **Set up my pantry**, answer a few questions, then count the shelves. The forecasts start after about three weeks of hand-outs. Until then it works from the targets. After trying the made-up pantry, **Start my own pantry** on the Home screen clears it.

To run your own copy, download or clone this repository and open `index.html`, or run `npm start` with Node.js 20+ and go to `http://localhost:8000`. The camera scanner and offline use need the second way (or an `https` site).

### Put it online for free (GitHub Pages)

Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save. The app is then at `https://<user>.github.io/pantry-inventory-tracker/`. Each browser that opens it keeps its own data unless you [turn on team sharing](docs/SHARING_SETUP.md).

## For developers

No framework and no build step. Two libraries are bundled, and each loads only when it's needed: [ZXing](https://github.com/zxing-js/library) 0.21.3 when the scanner opens, for browsers that can't read barcodes themselves, and [Anthropic's SDK](https://github.com/anthropics/anthropic-sdk-typescript) 1.25.0 when someone connects Claude. The dev tools are ESLint and Playwright, pinned in `package-lock.json`.

```bash
npm ci                              # install dev tools
npx playwright install chromium     # once, for end-to-end tests
npm run lint                        # ESLint (includes rules that ban innerHTML)
npm test                            # 149 unit tests (Node's built-in runner)
npm run test:e2e                    # 29 browser tests in headless Chromium
npm run check                       # all of the above
npm run measure                     # how good the forecasts are, on made-up demand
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
forecast.js       how fast each item goes, with a range and a record of past errors
plan.js           what to ask for, what won't be used in time, bags, what to do next
nutrition.js      the choose often / sometimes / rarely ranks
quicklog.js       reads a typed or spoken list into items, quantities and dates
catalog.js        common pantry foods with category, unit and weight
home-screen.js    the front page and Home;  plan-screen.js  Plan;  reports-screen.js  Reports
log-screen.js     the Log screen
charts.js         small SVG charts
assistant.js      what Claude is told, what it may look up, and how its replies are checked
assistant-screen.js  the Ask Claude screen; holds the key while the page is open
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
vendor/           the two bundled libraries and their licenses;  fonts/  two open fonts
scripts/serve.mjs tiny static server for development and tests
scripts/measure-forecast.js  the forecast measurements above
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

Nutrition label numbers aren't in the spreadsheet, and importing one leaves them as they were.

The JSON backup holds `items`, `transactions`, `bags` and `settings` with a `schemaVersion`. Everything in a backup is re-validated on restore. Data and backups from every earlier version still load.

## Security and privacy

The tool is designed to hold as little sensitive data as possible. The full assessment is in [PROJECT_REPORT.md](PROJECT_REPORT.md#security-assessment).

- **No client data, by design.** There are no fields for the names, addresses, phone numbers or IDs of the people served. A visit stores only the date, the items and an optional head count. Note fields say "no personal information".
- **Data stays local unless a team shares it.** Everything is in the browser's `localStorage`. A Content Security Policy lets the page's scripts talk only to the three Google addresses sharing uses, after someone signs in, and to Anthropic's address, after someone connects Claude. In a copy that uses neither, the policy can be set to `connect-src 'none'`, which blocks everything.
- **Shared data is end-to-end encrypted.** Each pantry has a random 128-bit secret that travels only in the part of the invite link after `#`, which browsers don't send to servers. An AES-256-GCM key is derived from it on each device. Item names, quantities, history, settings and people's names are encrypted before they leave.
- **Getting in takes three things:** the key, a sign-in, and an invite that is still open (7 days, or until the coordinator cancels it). The [access rules](firestore.rules) are enforced by Google's servers. Removing someone blocks them at once and cancels open invites. The tests run the real rules against Google's emulator, including attempts to join without an invite, use someone else's email, edit or back-date a change, and log under another name.
- **What isn't hidden when sharing:** each person's email address, and when each account made changes. Volunteers can't see each other's emails, only the coordinator can. The owner of the Firebase project can too.
- **The camera stays private.** Barcode frames are read on the device and thrown away. Barcodes are not looked up online, which is why the app asks for a name the first time.
- **No secrets in the code.** The Firebase settings in `team-config.js` are public by design, passwords go straight to Google and are never stored by the app, and there is nothing in `.env` (see `.env.example`).
- **The assistant is off until someone adds their own Claude API key.** The key is kept in the page's memory until it's closed or reloaded. It is never saved, shared with the team or put in a backup (a browser test looks for it everywhere the page can store things). Claude gets four look-up tools and none that change anything, so text hidden on a delivery slip can at worst spoil a draft. It isn't sent notes, contact details or volunteers' names when it answers questions. What it is sent goes to Anthropic unencrypted by this app, which keeps prompts and answers for up to 30 days for the model used here.
- **XSS-safe rendering.** All text is added with `textContent`. ESLint fails the build on `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write`. A test adds an item named `<img src=x onerror=alert(1)>` and checks that it shows as text.
- **Untrusted files are validated.** CSV imports and backups go through the same validators as the forms: types, ranges, lengths, dates, allowed values, sizes (2 MB CSV, 10 MB backup, 5,000 items), and sign checks on history entries.
- **CSV injection defense.** Exported cells starting with `=`, `+`, `-` or `@` are prefixed so Excel and Sheets won't run them as formulas.
- **Integrity.** Every stock change is a ledger entry. Restores and replace-imports need a second click. A change saved in another tab is never silently overwritten, and unreadable saved data is set aside rather than overwritten.
- **Framing.** The app refuses to run inside another site's frame (clickjacking).
- **Trade-offs to know about:** anyone who can unlock the device can use the app, because it stays signed in. Clearing browser data deletes that device's copy. Nobody can recover a lost key, so a team should keep a backup file, which is not encrypted. A removed person's phone is cleared the next time it connects, but no app can take back what someone already saw or copied. See [DECISIONS.md](DECISIONS.md) D16.

## How I used AI

Claude (Anthropic) wrote this tool from my briefs, and the tool itself uses AI only where it helps and only when someone turns it on.

**Building it**
- I chose the project (a pantry tracker that flags expiring stock and drafts donation requests) and wrote the brief for v1.0, which asked for security, privacy, testing and documentation.
- Claude proposed the design: a single-page app with no server, no data about the people served, and the rules in testable modules. I was given the choice of adding a server with logins and decided to stay serverless for v1.0. The design decisions are written down in [DECISIONS.md](DECISIONS.md).
- Claude wrote the code, the unit tests and the browser tests, and ran them, including a check that a script-injection item name shows as plain text.
- For v1.0, a separate Claude agent acted as code and security reviewer. It found real bugs: an undo that could wipe the history when given a hand-crafted backup, a spreadsheet import that could empty the inventory, and an edit form that could silently undo a hand-out. Each one was fixed along with a test that reproduces it.
- For v2.0, I asked for the site to be much easier to use for logging inventory. Claude worked out what was slow (one form per item, one date per item, typing every name), then designed, built and tested the Log screen, typed lists, barcode scanning and the phone layout.
- For v2.1, I asked for an onboarding questionnaire for pantries. Claude chose the questions and built it into the tracker, so the answers do the setup.
- For v2.2, I decided that a pantry shouldn't be tied to one device, and chose separate sign-ins plus locked data over a simple shared link. Claude proposed the options, then designed, built and tested the sharing.
- For v3.0, I showed the tracker to a professor, who called it very remedial, and asked for it to be much better. Claude decided what was missing: it recorded what happened but didn't help anyone decide what to do. It then designed, built and tested the forecasting, the plan, the bag builder, the nutrition ranks, the new look and the assistant. A separate Claude review of that work found ten problems, such as a pantry that never logs hand-outs losing its shortage list. Each was fixed, with a test that fails without the fix.
- Claude also proposed treating use-by and best-by dates differently. Treating every passed date as "throw it out" would waste good food.

**In the tool**
- Forecasts, order amounts, bags and nutrition ranks are ordinary code, not AI. They give the same answer every time, work offline, and can be checked by hand.
- Reading a typed or spoken list is done with ordinary rules on the device too.
- **Ask Claude** is a separate layer on top, off by default. Claude answers questions by calling look-up tools, is told to take every number from them, and the screen shows what it looked at and about what it cost. It reads delivery slips and photos into a list that nothing saves until a person has checked it.
- When Claude rewrites a donation letter, the app compares the numbers and points out any that went missing. Without a key, a button copies a prompt to paste into Claude instead. Both tell it *not to invent facts* and to use [brackets] for anything a volunteer should fill in. A person always reviews and sends the final message.
- **Not tested yet:** the assistant with a real key. The tests use a stand-in for Claude, so they show the app handles replies properly, not how good the answers are.

*(Update this section after the pantry pilot with what volunteers asked for and what changed.)*

## Roadmap

Driven by the pilot pantry's feedback. Ideas so far:

- Spanish translation
- Forecasts that keep up when demand climbs steadily

## License

MIT. Free for any pantry or nonprofit to use and change. The bundled libraries and fonts have their own licenses, in [vendor/](vendor/) and [fonts/](fonts/).
