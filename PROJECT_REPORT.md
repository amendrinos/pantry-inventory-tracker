# Project report: Pantry Inventory Tracker v4.1

_30 December 2026. Replaces the v4.0 report of the day before (in the git history)._

## Executive summary

The Pantry Inventory Tracker is a free web app for small food pantries. Volunteers log deliveries, household visits, shelf counts and throw-outs on a phone. From that log it forecasts how fast each item goes, says what to ask donors for and how much, warns about food that won't be handed out before its date, plans the bags, and reports meals, pounds and households. It keeps no data about the people served. One person can use it entirely in the browser with no account. A team can share one inventory, with a sign-in for each person.

Version 4.0 is about security. Alexandros asked for the tracker to be as secure as possible and to have its own web address. The review of v3.0 found twelve weaknesses, listed below with what replaced them. Writing the threat model and re-reading the code against it found two more. Two fresh copies of Claude then attacked the result. They found no way in for a stranger, and five more problems. All nineteen are fixed.

Version 4.1 answers a review of the live site by ChatGPT, an AI made by another company. Recalled food can be put on hold, coordinators can't do without two-step sign-in, and backups can be locked.

The design, who might attack it and how, and what it can't stop are in [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md). **No security professional has reviewed it**, no pantry has used it yet, and some things can only be tried on the real service (see [Not tested](#not-tested)).

## What v4.1 changes

Alexandros had ChatGPT review version 4.0.1 on 30 December. It used the live site with sample data and read the code and the documents, but ran no attack and none of the tests. Its report made 12 points. Each was checked against the code first, because a reviewer can be wrong too.

| Point | What came of it |
|---|---|
| The Security page linked to a document that led nowhere, and the live version was ahead of `main` | Fixed the same afternoon. From now on a version is merged first and published from `main`, the page shows its version and leads to what changed in it, and the daily check follows the page's links (D39) |
| Two-step sign-in was only a must once one coordinator had turned it on, and nothing said how to get back in without the phone | Every coordinator needs it, and so does anyone who starts a pantry. Google enforces it. A script for the owner lets someone back in who lost their codes (D37) |
| Backup files could be read by anyone | They can be locked with a password. A file without one takes a second press (D38) |
| Recalled food could still be handed out | Any package date can be put on hold. It then counts as zero everywhere, and the screen says how much of it already went out (D36) |
| "Households" in reports were really visits, and numbers weren't explained | Renamed, and each number has a definition. Soap and diapers no longer count as meals |
| "1 cans" | "1 can" |
| Only the newest corrections are kept, and backups leave them out | True, and listed under the limits. The history file now also says which package dates came in or went out, so that a recalled one can be followed |
| Donation requests and the plan seemed to cover different times | They use the same amounts. The page now says so |
| Two devices at once, repeated and late changes | Already covered by tests that shuffle the changes of three devices. Trying it on real phones is still to do |
| The assistant should show what it sends, and never store its key | Already the case |
| Forecasts run behind climbing demand | True, measured and disclosed since v3.0. Three fixes were tried then, and none was good enough (D18) |
| Keeping track of what donors promised | Waits until a pantry asks for it |
| The encryption needs an outside reviewer | True. It still needs a person |

Found in a last read-through, and fixed before release: someone on a team with an altered app could have stopped everyone's app from updating, with two changes that were each fine alone. A test now plays 1,500 runs of odd changes to look for more of these.

**Version 4.1.1, the day after.** Alexandros asked whether every button had been checked. So a script pressed every button, link, menu and box, about 470 different ones, each from a fresh start, on a phone-sized and a laptop-sized screen. For the parts that need an account it played made-up people against Google's emulators. Five things weren't right, none of them a hole or lost food: two buttons that said nothing when a name or a question was missing, a "Not now" that led to the wrong page, a new coordinator who saw it only after opening the app again, an inventory that was cleared a moment after the screen said that the person was signed out, and a button that didn't say it was done. The script is now a test. It finds the buttons by itself, so new ones are pressed too.

## What v4.0 changed

| In v3.0 | In v4.0 |
|---|---|
| The address was shared with every other project on the same GitHub account, so a hole in one could have read the tracker's data | Its own address, foodpantrytracker.web.app, which browsers keep apart from all others |
| No protective headers, because GitHub Pages can't send them | Headers on every file: scripts from the site only, no framing, 23 browser features switched off. Browsers open `.app` addresses over HTTPS only |
| The invite link held the key to the inventory, and whoever had an open link was in | The link holds no key. It lets someone ask. A coordinator sees their confirmed email, hears 12 digits from them and decides |
| Removing someone left the key as it was | The pantry gets a new key that the removed person never receives |
| A second phone needed the invite link again | Email and password are enough |
| A script in the page could have copied the pantry's key from the browser's storage and used it from anywhere | The key that opens everything can be used there but not copied out |
| A sign-in never ran out | 30 days at most, or 30 minutes without use on a shared computer |
| Changing who has access asked for nothing | The password again, unless it was typed in the last 12 minutes. Google refuses after 15 |
| A password was the only step | Codes from an authenticator app. Once one coordinator uses it, all of that pantry's coordinators must |
| Passwords of 10 characters or more, sent to Google | 15 or more, checked against leaked ones, and never sent. Google gets a code made from it |
| No record of who gave access to whom | A log that nobody on the team can change or delete |
| Other websites could use the project's key. Nothing scanned the code, and the tools could change without notice | Other websites are refused. Every tool is fixed by its fingerprint, every change is scanned, and the live site is compared with the code every day |

Found while writing it up, and fixed: the check for leaked passwords let a password through when the list couldn't be reached, and the one-time code in an email link stayed behind in the offline copy.

Found by the two reviewers, and fixed: a removed person who got into a teammate's email was handed the new key, deleting single lines from the access log was possible for a coordinator, an old invite link could be misused by whoever controls the storage, the history hid who undid an entry or changed stock without one, and one change dated far ahead made everyone's counts wrong. [The full list](docs/SECURITY_DESIGN.md#what-the-reviews-found) says how each works now. Their smaller finds were fixed too. The biggest: every saved file is now checked before it is used, so bad code can't stay in the offline copy.

**Version 4.0.1, the same day.** Publishing 4.0.0 on Google's real service showed two things that the tests, with their pretend Google, had taken for granted. Google refused to let the project's emails open the site directly, so a forgotten password couldn't have been replaced. And its command-line tool now refuses to limit a key that was used in the last 7 days. A forgotten password is now replaced after signing in with an emailed link, which needs neither setting (DECISIONS.md D35), and the setup line asks for the key's limits in a way that Google accepts. The setup line also shows Google's own reason beside anything it refuses. This version went live on 30 December.

## Status of functionality

| Area | Status | Evidence |
|---|---|---|
| Sign in, create an account, confirm the email, reset the password, change it, delete the account | Completed, verified against Google's emulators | `tests/auth.test.js`, `emulator/auth.test.mjs`, `emulator/browser.test.mjs` |
| Two-step sign-in, a must for coordinators, and getting back in without the phone | Completed, verified with a stand-in for the part Google's emulator doesn't have. **Not yet tried against the real service** | `emulator/browser.test.mjs`, `emulator/team.test.mjs`, `tests/reset-script.test.js` |
| Putting food on hold for a recall, alone and on a team | Completed, verified | `tests/holds.test.js`, `tests/sync.test.js`, e2e |
| Asking to join, the 12-digit check code, letting in, promoting, removing with a new key, leaving, the access log | Completed, verified with several real browsers at once | `emulator/` |
| Offline and simultaneous changes from several devices | Completed, verified | `tests/sync.test.js`, `emulator/` |
| Access rules | Completed, every condition shown to matter | `emulator/rules.test.mjs`, `rules-exact.test.mjs`, `mutate-rules.mjs` |
| Page policy, headers, framing | Completed, verified in Chromium | `e2e/app.e2e.mjs` |
| An offline copy that can't be tampered with | Completed, verified in Chromium | `tests/sw.test.js`, `e2e/app.e2e.mjs` |
| Publishing at foodpantrytracker.web.app | Completed. Alexandros published 4.0.0 on 29 December 2026 and 4.0.1 on 30 December. Every day GitHub compares the live site with this code, and asks Google for things that a stranger must not get | `scripts/check-live.mjs`, `tests/setup-script.test.js`, `tests/check-live.test.js` |
| Log screen (four jobs, list saved as one event, undo, unfinished list kept) | Completed, verified | unit + e2e |
| Typed, pasted and spoken lists | Completed, verified. Speech comes from the phone keyboard's microphone, so what is tested is the text | `tests/quicklog.test.js`, e2e |
| Barcode scanning by camera or USB scanner | Completed, verified with a made-up camera video and simulated typing | e2e |
| Inventory, several package dates per item, expiry flags, common foods | Completed, verified | `tests/lots.test.js`, e2e |
| Setup questions | Completed, verified. The phone's share sheet itself is not tested | `tests/setup.test.js`, e2e |
| Forecasts, amounts to ask for, food at risk, bags, what to do next | Completed, verified on made-up data | `tests/plan.test.js`, `npm run measure`, e2e |
| Nutrition ranks | Completed, verified against the published table's limits | `tests/plan.test.js`, e2e |
| Reports, history, CSV export, donation drafts | Completed, verified | unit + e2e |
| Claude assistant (questions, reading a delivery, letters) | Completed, verified with a stand-in for Claude. **Not tried with a real key**, so the quality of its answers is unknown | `tests/assistant.test.js`, e2e |
| Backup with or without a password, restore, CSV import, upgrade from every earlier version | Completed, verified. One test opens a locked backup without the app | unit + e2e |
| Offline use, phone layout, dark mode, keyboard use, text contrast | Completed, verified in Chromium (every screen at 360 px, WCAG AA contrast) | e2e |
| Print views | Completed, not tested on paper | |
| Real-pantry pilot | **Not started**: one pantry emailed 23 December 2026 | |

## Testing results (31 December 2026)

All of these ran on version 4.1.1, and none failed:

| What | Tests |
| --- | --- |
| Unit tests | 270 |
| The app in a real browser (Chromium) | 40 |
| Every button, link, menu and box that doesn't need an account, pressed on a small and on a large screen | 2, with almost 400 presses each |
| Access rules and sign-in, attacked directly in Google's emulators | 54 |
| Team sharing against the emulators, including a storage service that lies | 72 |
| Sharing between real browsers | 25 |

The code checker reports nothing. GitHub's CodeQL scanner raised nothing about the site itself, and one thing about a test script that is meant to be that way (docs/SECURITY_DESIGN.md). Only the repository's owner can open its findings, so each scan says in its public log how many there are, and fails if one is in the site. Five other scanners were run by hand for 4.1.0: njsscan and ESLint's security rules on the code, zizmor and actionlint on GitHub's own scripts, and shellcheck on the setup scripts. They found no security mistakes. `npm audit` knows of no weakness in the two libraries built into the site, or in the tools that test it. In Google's publishing tool it lists two packages with moderate ones, in parts that this project doesn't use to publish (DECISIONS.md D34).

**Checking the tests.** A script takes each condition out of the access rules, one at a time, and runs the attack tests on what's left. The first time, 126 of 234 removals went unnoticed. Now there are 229, and none goes unnoticed: a test fails for 226 of them, and the other 3 are checked in two places on purpose.

**Accessibility.** On 30 December a scanner that wasn't written for this project, axe-core 4.14.1, looked at every screen: on a phone and a laptop, light and dark, and at the sign-in and team screens on a phone. It found one kind of problem, buttons whose name for a screen reader didn't match the words on them. After the fix, 133 scans found nothing. This was done by hand and isn't part of the tests that run on every change, but those now check these names on every screen of the app. A scanner can't tell whether the app makes sense to someone who listens to it.

**Upgrades.** Data saved by v2.2 and by the real v1.0 page was loaded in the versions after them, with the same quantities and totals. v4.1 saves inventories in version 4 of the format, because food can be on hold. Data and backups from before load as they are.

The update from 4.0.1 to 4.1.0 was also rehearsed by hand, on this computer, with Google's emulators and five browsers that were in the middle of using the old version. They kept their inventories, a half-finished list and their sign-ins. Food that was logged on an old page, or without a connection, arrived once. It showed one thing to improve: a page of the old version that is still open says only that its change was refused, until a teammate saves something in the new version. Nothing is lost, and reloading the page sends it. The page of 4.0.1 can't be changed any more, but from 4.1.0 on a page like that notices by itself. That was rehearsed too, with a made-up next version.

## Not tested

- Two-step sign-in, the script for someone who lost their codes, the emails and the page of Google's that their links lead through, starting and joining a pantry on Google's real service, and the free plan's limits.
- Real phones, real cameras, real barcodes on packages, or a USB scanner.
- Safari and Firefox. The automated tests run in Chromium only.
- Screen readers. Labels, focus and announcements are in place, but nobody has used the app with one.
- Printed pages.
- The assistant with a real Claude API key.
- Forecasts against a real pantry's history.
- Real volunteers. The claim that logging is faster comes from counting steps, not from timing people.

## Security assessment

**Method.** A list of what is worth protecting and who might want it, checked against the code, NIST SP 800-63B-4 for passwords, OWASP's password advice and Top 10 (2025), and Firebase's own security checklist. Then attack tests: strangers, invited people, volunteers, removed people, a stolen inbox, a planted script and a storage service that lies. The full tables are in [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md#threat-model).

**Who reviewed it.** The Claude session that wrote it, and two more copies of Claude that hadn't seen its reasoning. v1.0 and v3.0 had separate Claude reviews. No security professional has looked at it. That should happen before a pantry relies on sharing.

**Accepted risks**, each explained in [what it can't protect against](docs/SECURITY_DESIGN.md#what-it-cant-protect-against): an unlocked or infected device, people who were let in, whoever controls the site or the accounts behind it, a coordinator's inbox being taken over with Google's email about two-step sign-in still in it, a script that gets into the page anyway, limits of the free plan being used up on purpose, and backup files saved without a password.

**Parts that sharing doesn't touch**

| Risk | How it's handled |
|---|---|
| Text that tries to be code, from a name, a note, a file or Claude | Shown as text everywhere. A lint rule and the browser itself refuse the functions that would run it |
| Harmful CSV or backup files | Same checks as the forms: types, ranges, lengths, dates and sizes. Exported cells can't start a formula |
| The camera | Asked for only when the scanner opens. Pictures are read on the device and thrown away |
| Hidden instructions to Claude on a slip or in an item name | Claude can only look things up, and what it writes is a draft a person has to save. It can still make an answer or a draft wrong |
| The coordinator's Claude API key | Kept in memory until the page closes. Never saved, shared or backed up |

## How good are the forecasts?

From `npm run measure` (simulated demand, 4,000 runs per row, four-week totals from 13 weeks of history; the range aims for 80%):

| Made-up demand | In the range | Off by | Repeating last week off by |
|---|---|---|---|
| Steady, 2 to 27 a week | 80.2% | 12.9% | 22.5% |
| Now and then, 0.3 to 2 a week | 80.2% | 46.9% | 80.3% |
| Jumped 60% six weeks ago | 82.0% | 14.2% | 22.6% |
| Climbing 6% every week | 36.9% | 23.2% | 20.7% |

It works for steady, occasional and suddenly higher demand. It fails when demand keeps climbing (DECISIONS.md D18). None of this has been checked against a real pantry's records.

## Architecture

```
index.html ── styles.css
    │
    ├─ logic.js       items, package dates, flags, needs list, drafts, CSV   (pure)
    ├─ ledger.js      movements, visits, undo, reports                       (pure)
    ├─ storage.js     load/save/upgrade/validate/backup                      (pure, injected backend)
    ├─ forecast.js    weekly use per item, range, record of past errors      (pure)
    ├─ plan.js        amounts, food at risk, bags, what to do next           (pure)
    ├─ nutrition.js   ranks from label numbers                               (pure)
    ├─ quicklog.js    typed list to items, using catalog.js                  (pure)
    ├─ setup.js       setup answers to items, targets and a bag              (pure)
    ├─ sample-data.js demo data built with ledger.js                         (pure)
    ├─ sync.js        combines changes from several devices                  (pure)
    ├─ vault.js       every key and lock (WebCrypto)
    ├─ keychain.js    keeps someone signed in, with a key that can't be copied out (IndexedDB)
    ├─ auth.js        sign-in   ──► Firebase Authentication, and the leaked-password list
    ├─ cloud.js       storage   ──► Cloud Firestore, guarded by firestore.rules
    ├─ team.js        ask, approve, sync, remove, reset; uses the five above
    ├─ assistant.js   what Claude may look up, and checks on its replies ──► Anthropic, only with the coordinator's key
    ├─ ui.js, charts.js  page helpers and SVG charts
    ├─ scan.js        camera and USB scanning, loads vendor/zxing.min.js when needed
    ├─ home-screen.js, plan-screen.js, reports-screen.js, assistant-screen.js
    ├─ log-screen.js  the Log screen;  hold-screen.js  putting food on hold
    ├─ backup-screen.js saving, sending and restoring backups
    ├─ setup-screen.js the setup questions
    ├─ team-screen.js signing in, the team, the access log
    └─ app.js         the other screens; the only place that saves
sw.js                 offline copy of the files above, each checked by its fingerprint
firebase.json         headers and hosting ──► foodpantrytracker.web.app
tools/firebase/       Google's publishing tool and emulators, every part fixed by its fingerprint
```

The pure modules run unchanged in the browser and under Node tests. The data model is `{ schemaVersion: 4, items[], transactions[], bags[], settings }`. An item's quantity is the sum of its lots. Transactions (signed `delta`) are the history that reports read.

**Built with** HTML, CSS and vanilla JavaScript, with no build step. Two bundled libraries, each loaded only when needed (ZXing 0.21.3 for barcodes, Anthropic SDK 1.25.0 for the assistant), and two bundled fonts. For development: Node.js 22's test runner, ESLint 9, Playwright 1.63 (Chromium), Firebase's tool and emulators 16.0 (which need Java 25), GitHub Actions and CodeQL.

**Why it is built this way** is in [DECISIONS.md](DECISIONS.md). New in v4.0: D25 its own address, D26 the split password and personal keys, D27 invites and removal, D28 what Google enforces, D29 the page policy, D30 testing the tests, D31 what the reviewers found, D32 the checked offline copy, D33 the publishing tool, D34 the daily look for known weaknesses, D35 replacing a forgotten password. New in v4.1: D36 food on hold, D37 two-step sign-in for every coordinator, D38 locked backups, D39 publishing from `main`.

## Known limitations

- One device per inventory unless a pantry turns on sharing.
- If everyone on a team forgets their password and has no signed-in device, the online copy can't be opened. Backups help.
- A removed person's phone is cleared when it next connects. What they already saw or copied can't be taken back.
- Forecasts need about three weeks of logged hand-outs, and run behind when demand climbs steadily.
- Clearing browser data deletes that device's inventory. Backups are manual (the app reminds). A locked one can't be opened without its password.
- On an iPhone, the home screen version and the Safari version keep separate data. The Settings page explains how to move it.
- Visits are counted, not unique households.
- Barcodes are not looked up, so each one is named by hand the first time.
- Browser storage is about 5 MB. History is capped at 50,000 entries on load.

## Recommendations

1. Try sharing on two real phones, with two-step sign-in, before showing it to a pantry.
2. Get a security review from a person: a professor, a class or a professional.
3. Try the scanner and home screen install on one iPhone and one Android phone.
4. Recruit a pilot pantry and time a real delivery being logged.
5. Try the assistant with a real key before showing it to anyone.
