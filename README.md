# Pantry Inventory Tracker

[![tests](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/test.yml) [![code scanning](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/codeql.yml/badge.svg?branch=main)](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/codeql.yml) [![live site](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/live.yml/badge.svg?branch=main)](https://github.com/amendrinos/pantry-inventory-tracker/actions/workflows/live.yml)

A free, private inventory tracker for small food pantries. Volunteers log food in a few taps on a phone. From that log it works out what will run out and when, how much to ask donors for, what won't be handed out before its date, and what to put in the bags.

There's nothing to install, and it never asks who a pantry serves. One person can use it with no account, and the data stays on their device. A team can share one inventory from their own phones, with a sign-in for each person and the data locked so that only the team can read it.

**Try it:** https://foodpantrytracker.web.app/ (tap **Try it with a made-up pantry**)

![Home screen: a list of things to do this week with a button for each, and figures for food on hand, food that could go to waste and visits](docs/screenshot-home.png)

> **Status:** v4.1 (December 2026). No pantry has used it yet, so every number in these pictures is made up. The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md) and [PROJECT_REPORT.md](PROJECT_REPORT.md).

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
| How did we do? | **Reports** | Meals, pounds, visits, sources and waste for any period, in sentences a board or funder can read. |

![Plan screen: a table of items with how many are on hand, how many go out a week, how long they last and how many to ask for](docs/screenshot-plan.png)

![Four phone screens: home, what to ask for, bags for the next open day, and how fast peanut butter goes with a forecast range](docs/screenshot-phone.png)

## How it's protected

A pantry's records show what is on the shelf, who volunteers and how busy it is. Version 4 is about protecting them.

![Four phone screens: signing in, a newcomer's 12-digit code, a coordinator typing that code to let them in, and the record of who was given access and when](docs/screenshot-security.png)

- **It never asks who you serve.** There's no field for anyone's name or address. A visit can hold the size of a household, and the note box asks for no personal information.
- **Locked before it leaves.** What a team shares is encrypted on each device (AES-256-GCM). Google stores it and can't read it, and neither can whoever runs the site.
- **Your password never leaves your device.** It is stretched 600,000 times and split in two: a code Google can check, and a key only you have.
- **A link isn't a way in.** Someone with an invite link can only ask. They read 12 digits to a coordinator, which only match if nobody swapped their key on the way, the idea behind Signal's safety numbers.
- **Removing someone changes the lock,** and they never get the new key.
- **Breaking into someone's email isn't enough to read the pantry.** It gets a thief the account, but not the key. A coordinator would have to let them in.
- **The history shows who did what,** including who undid an entry, and nobody on the team can edit the log of who was given access.
- **Two-step sign-in for coordinators.** Without a code from their phone, Google refuses to let anyone start a pantry, let people in or remove them. Passwords have 15 characters or more and are checked against leaked ones, and sign-ins run out.
- **Backups can be locked too,** with a password of their own.
- **A page that is hard to attack.** No scripts from other sites, no cookies or tracking, a browser policy that refuses whatever isn't on a short list, and an offline copy that is checked file by file.

**How that was tested.** The attack tests run against Google's own emulators, including tests where the attacker controls the whole database. To check the tests themselves, a script takes each of the 229 conditions out of the access rules, one at a time, and sees whether a test notices. At first 126 of 234 went unnoticed. Now none do. GitHub's own code scanner raised nothing about the site's scripts. Two more copies of Claude, which hadn't seen the reasoning, then tried to break it. They found no way in for a stranger, but [five real problems](docs/SECURITY_DESIGN.md#what-the-reviews-found), which are fixed. ChatGPT then reviewed the published version, and version 4.1 is the answer to that. Every day, GitHub also checks that the files of the live site are byte for byte the code you see here.

**What it can't do.** No security professional has reviewed it, and no app can protect an unlocked phone or take back what someone already saw. The [security design](docs/SECURITY_DESIGN.md) has the full threat model and an honest list of limits.

## How the numbers are worked out

The full explanation is on the site under [How it works](https://foodpantrytracker.web.app/#how), and the reasoning is in [DECISIONS.md](DECISIONS.md) D18 to D21. In short:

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
- **Recalls.** Put a package date on hold, and nobody can hand it out by tapping, typing, scanning or packing a bag. The screen says how much of it already went out, and when.
- **Undo** right after saving, or later from the history. An unfinished list is still there after the page closes.

**Setup questions.** Six short steps ask what a pantry carries, what goes in a usual bag, how many households come in a week and how much to keep on hand. The answers become the item list, the targets and a standard bag. A pantry can also send a copy of its answers to whoever is helping it. Link straight to it: https://foodpantrytracker.web.app/#setup

**Share with a team.** A coordinator invites people with a link or a QR code. Everyone then works on the same inventory from their own phone or computer, and changes show up for the others within about 15 seconds.

- Each person has their own sign-in, and a coordinator lets each one in. The history shows who logged what, and a coordinator can remove someone at any time.
- An email and a password are all it takes to open the pantry on another device.
- It keeps working without a connection and catches up later. Two people logging at once both count.
- The inventory is locked on the device before it's sent (end-to-end encryption), so neither Google, which stores it, nor whoever runs the site can read it.
- To turn it on for your own copy, see [docs/SHARING_SETUP.md](docs/SHARING_SETUP.md).

**Ask Claude (optional).** With their own Claude API key, a coordinator can ask questions in plain words ("Did we have more visits than last month?"), turn a photo or an emailed list of a delivery into lines to check, and have a donation letter rewritten. Claude can only read the inventory. It has no way to change it, and everything it writes is a draft for a person to check. The rest of the tracker works the same without it.

**Everything else**

| Screen | What it does |
|---|---|
| **Inventory** | Search, filter and sort. Each item can hold several package dates, each with its own quantity, plus category, target amount, weight, shelf, barcodes and nutrition. Prints a count sheet for the clipboard. |
| **Reports** | Compares a period with the one before it, with charts by week, source, category and nutrition. Full history with undo. Export as CSV, or print. |
| **Ask for donations** | A ready-to-send draft for four audiences, built from what the plan says is running short, with or without amounts. |
| **Settings** | Pantry details, backups (with or without a password), spreadsheet (CSV) import and export, sample data, delete all. |

**Safe defaults.** Hand-outs use the oldest in-date packages first and never take food that is on hold or past a use-by date. Past best-by is flagged to check, not treated as waste. It can't hand out more than is on the shelf.

**Works offline** after the first visit, and can be added to a phone's home screen.

![Reports screen: 1,408 meals' worth of food handed out, with a summary in sentences, figures and a weekly chart](docs/screenshot-reports.png)

## Try it

Open the [live site](https://foodpantrytracker.web.app/) and tap **Try it with a made-up pantry** (13 weeks of made-up history). To start for real, tap **Set up my pantry**, answer a few questions, then count the shelves. The forecasts start after about three weeks of hand-outs. Until then it works from the targets. After trying the made-up pantry, **Start my own pantry** on the Home screen clears it.

To run your own copy, download or clone this repository and open `index.html`, or run `npm start` with Node.js 22+ and go to `http://localhost:8000`. The camera scanner and offline use need the second way (or an `https` site).

### Put your own copy online for free

[docs/SHARING_SETUP.md](docs/SHARING_SETUP.md) publishes it at its own address on Google's free hosting, with team sharing and all of the protections above. One line sets it up, and it works from a phone.

Without sharing, any web host will do. Empty `projectId` and `apiKey` in `team-config.js`, and each browser keeps its own data. A host that can't send headers, such as GitHub Pages, leaves out a few of the protections.

## For developers

No framework and no build step. Two libraries are bundled, and each loads only when it's needed: [ZXing](https://github.com/zxing-js/library) 0.21.3 when the scanner opens, for browsers that can't read barcodes themselves, and [Anthropic's SDK](https://github.com/anthropics/anthropic-sdk-typescript) 1.25.0 when someone connects Claude. The dev tools are ESLint and Playwright, fixed in `package-lock.json`, and Google's Firebase tool, fixed in `tools/firebase/`.

```bash
npm ci --ignore-scripts             # install dev tools
npx playwright install chromium     # once, for end-to-end tests
npm run lint                        # ESLint (includes rules that ban innerHTML)
npm test                            # 270 unit tests (Node's built-in runner)
npm run test:e2e                    # 40 browser tests in headless Chromium
npm run test:buttons                # press every button, link, menu and box, on a small and a large screen (about 6 minutes)
npm run check                       # all of the above
npm run firebase                    # once, Google's emulators for the next two (they need Java 25)
npm run test:cloud                  # 151 sharing and attack tests in those emulators
npm run test:mutations              # take out each access condition and see that a test notices (about 6 minutes)
npm run seal                        # after changing a file of the site: update its fingerprint in the offline copy
npm run check:live                  # is the live site exactly this code, with its protections on?
npm run measure                     # how good the forecasts are, on made-up demand
npm run pictures                    # make the pictures on this page again, after a screen has changed
npm start                           # local server on port 8000 (or PORT), with the same headers as the real site
```

GitHub Actions runs the linter, all the tests and the check of the access rules on every push, scans the code for security holes, and checks the live site every day.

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
log-screen.js     the Log screen;  hold-screen.js  putting food on hold
backup-screen.js  saving, sending and restoring a backup, with or without a password
charts.js         small SVG charts
assistant.js      what Claude is told, what it may look up, and how its replies are checked
assistant-screen.js  the Ask Claude screen; holds the key while the page is open
setup.js          turns the setup answers into items, targets and a bag
setup-screen.js   the setup questions
sync.js           combines changes made on several devices
vault.js          every key and lock used for sharing and backups
keychain.js       keeps someone signed in, with a key that can be used but not copied
auth.js           signing in (Firebase Authentication)
cloud.js          the online storage (Cloud Firestore)
team.js           ties those together: join, approve, sync, remove, reset
team-screen.js    the "Share with your team" screen
team-config.js    which Firebase project to use (empty: sharing is off)
firestore.rules   who may read and write what, enforced by Google
firebase.json     the headers sent with every file, and the hosting settings
scan.js           camera and USB barcode scanning
app.js            the other screens
ui.js             small page helpers (elements, messages, dialogs)
sw.js             offline copy of the app, each file checked by its fingerprint (never any pantry data)
sample-data.js    fictional demo data built with the real ledger rules
vendor/           the two bundled libraries, their licenses and versions;  fonts/  two open fonts
scripts/firebase-setup.sh  publishes the site and sets up the Google project behind it
scripts/reset-two-step.sh  lets someone back in who lost their authenticator app;  google.sh  what both share
scripts/site.mjs  which files make up the site;  build-site.mjs, seal.mjs, serve.mjs and check-live.mjs use it
scripts/scan-report.mjs  how much GitHub's code scanner found
scripts/measure-forecast.js  the forecast measurements above
tests/            unit tests;  e2e/  browser tests;  emulator/  sharing and attack tests
tools/firebase/   Google's publishing tool and emulators, every part fixed by its fingerprint
docs/SECURITY_DESIGN.md  how it is protected;  SECURITY.md  how to report a problem
CHANGELOG.md      what changed in each version;  TASKS.md  progress tracker;  DECISIONS.md  architecture decisions
```

To release a change, raise the version in `package.json`, `package-lock.json`, `index.html`, `404.html` and `sw.js` together, so that phones with an offline copy pick it up, and run `npm run seal`. A unit test fails if any of that is forgotten. Say what changed at the top of [CHANGELOG.md](CHANGELOG.md), where the bottom of the page leads. Then merge it, and run the line in [docs/SHARING_SETUP.md](docs/SHARING_SETUP.md) again. Only the owner of the Google project can publish, so nothing on GitHub can change the live site by itself.

### Data formats

Item CSV (only `name` and `quantity` are required; dates are `YYYY-MM-DD`; `dateType` is `best-by` or `use-by`):

```
id,name,category,quantity,unit,par,expires,dateType,location,notes,lbsPerUnit,barcodes
s3,Peanut butter (16 oz),Canned protein,14,jars,40,2027-04-23,best-by,Shelf B2,Top request,1,
s3,Peanut butter (16 oz),Canned protein,12,jars,40,2027-10-20,best-by,Shelf B2,Top request,1,
```

An item with several package dates has one row per date. Rows are matched to the inventory by `id`, or by name and unit. An `onHold` column holds the reason if that date is on hold. When a file with that column is imported, any words there except "no" put it on hold. A file can't take food off hold.

A sample is in [sample-data/sample-inventory.csv](sample-data/sample-inventory.csv). Rows with problems are skipped and listed. Imports ask for confirmation, never empty the inventory because of a bad file, and record quantity changes in the history.

Nutrition label numbers aren't in the spreadsheet, and importing one leaves them as they were.

The JSON backup holds `items`, `transactions`, `bags` and `settings` with a `schemaVersion`. With a password, all of that is locked in one `box`, and [the security design](docs/SECURITY_DESIGN.md#keys) says exactly how, so that it can be opened without this app. Everything in a backup is re-validated on restore. Data and backups from every earlier version still load.

## Security and privacy

The short version is [near the top](#how-its-protected), and the whole design, with its threat model and limits, is in [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md). To report a problem, see [SECURITY.md](SECURITY.md). A few more things worth knowing:

- **No client data, by design.** A visit stores only the date, the items and an optional head count. Note fields say "no personal information".
- **The camera stays private.** Barcode frames are read on the device and thrown away. Barcodes are not looked up online, which is why the app asks for a name the first time.
- **No secrets in the code.** The settings in `team-config.js` are public by design. Google's access rules are what protect the data, not the key.
- **The assistant is off until someone adds their own Claude API key.** The key is kept in the page's memory until it's closed or reloaded. It is never saved, shared with the team or put in a backup (a browser test looks for it everywhere the page can store things). Claude gets four look-up tools and none that change anything, so text hidden on a delivery slip can at worst spoil a draft. It isn't sent notes, contact details or volunteers' names when it answers questions. What it is sent goes to Anthropic, which keeps prompts and answers for up to 30 days for the model used here.
- **Untrusted files are validated.** CSV imports and backups go through the same checks as the forms: types, ranges, lengths, dates, allowed values and sizes. Exported cells get a quote mark before anything that could start a formula, so spreadsheet programs show it as text. Importing takes it off again.
- **Mistakes can be taken back.** Every stock change is an entry in a history. Restores and replace-imports need a second click, and unreadable saved data is set aside rather than overwritten.
- **Keep a backup file.** Clearing browser data deletes that device's copy, and if everyone on a team forgets their password and no signed-in device is left, nobody can open the shared one. Lock it with a password, write that down, and keep it apart from the file.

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
- For v3.0, I showed the tracker to a professor, who found it too basic, and asked for it to be much better. Claude decided what was missing: it recorded what happened but didn't help anyone decide what to do. It then designed, built and tested the forecasting, the plan, the bag builder, the nutrition ranks, the new look and the assistant. A separate Claude review of that work found ten problems, such as a pantry that never logs hand-outs losing its shortage list. Each was fixed, with a test that fails without the fix.
- For v4.0, I asked for the tracker to be made as secure as possible, and to have its own web address. Claude listed twelve weaknesses in v3.0, then designed and built the fixes and wrote attacks to test them. Writing the threat model turned up two more, such as a leaked-password check that let a password through when the list couldn't be reached. Two fresh copies of Claude then attacked it and found five more, such as a removed volunteer getting back in through a teammate's email. Each one became a test that failed, and was then fixed. I set the goal, chose the address, own the Google project, and publish each version myself.
- For v4.1, I had ChatGPT review the live site and passed its report on. Claude checked its 12 points against the code. Most were right, such as recalled food that anyone could still hand out and backup files that anyone could read. Claude designed, built and tested what changed: food on hold, two-step sign-in that coordinators can't skip, and locked backups. The testing for this version turned up more, such as reports that counted soap and diapers as meals. Then I asked whether every button had been checked. Claude pressed about 470 of them with a script, found five things that weren't right, fixed them in 4.1.1, and turned the script into a test that runs on every change. What only a person can settle, an independent security review and a real pantry's feedback, is still to come.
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
