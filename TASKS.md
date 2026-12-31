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
- R10 Fast to log on a phone: lists saved once, typed or spoken lists, barcodes, standard bags, several package dates, undo — **done (v2.0)**
- R11 Onboarding questionnaire that sets up the tracker and can be sent to a helper — **done (v2.1)**
- R12 Several people share one pantry's inventory from their own devices, with logins, locked data and removal — **done (v2.2), waiting for a try on two real phones**
- R13 Tell the coordinator what to do: forecasts, amounts to ask for, food at risk, bags, nutrition ranks — **done (v3.0)**
- R14 Optional Claude assistant with the coordinator's own key, read-only — **done (v3.0), not yet tried with a real key**
- R15 "Super cybersecurity safe", with a real login and its own web address without "github" in it (Alexandros, 2026-12-28) — **done (v4.0), live since 2026-12-29**
- R16 Recalled food can't be handed out while someone decides what to do with it — **done (v4.1)**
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
| M9 | v2.0: Log screen, lots (schema 3), typed lists, barcodes, bags, phone layout, dark mode, offline | done |
| M10 | v2.1: setup questions, one-tap way out of the sample data | done |
| M11 | v2.2: team sharing (sign-in, encryption, sync, roles, offline), connected to Firebase | done |
| M12 | v3.0: forecasting and planning, new look and front page, nutrition ranks, reports with comparisons, optional assistant | done |
| M13 | v4.0: security release. Own address, personal keys, approvals with a check code, key changes, two-step sign-in, access log, page policy and headers, a checked offline copy, tests that attack, code scanning, daily check of the live site. Attacked by two fresh reviewers, and what they found is fixed (D31) | done, live since 2026-12-29 |
| M14 | v4.0.1: a forgotten password is replaced after signing in with an emailed link, because Google refuses the setting that the first way needed (D35). The key's limits are set in a way that Google accepts | done, live since 2026-12-30 |
| M15 | v4.1.0, from a review of the live v4.0.1 by ChatGPT (2026-12-30): food on hold (D36), two-step sign-in a must for coordinators with a way back in (D37), backups locked with a password (D38), the version shown on the page and published from main (D39). Also "1 can" instead of "1 cans", visits called visits, a definition for every number in a report, soap and diapers no longer counted as meals, and package dates in the history file | done, live since 2026-12-31 |
| M16 | v4.1.1: every button pressed, the ones that said nothing or led to the wrong place fixed, and a test that presses them all by itself | built and tested. To publish: Alexandros runs the line in docs/SHARING_SETUP.md |

## Outstanding tasks (priority order)
- P1 Try "Forgot your password?" on the live site with a real mailbox, because its link leads through a page of Google's that the tests can't use (human)
- P1 Try team sharing on two real phones on the live site: create the coordinator's account, confirm the email, start sharing, ask to join from the second phone, set up two-step sign-in on the way, read out the code and type it in (human)
- P1 Try `scripts/reset-two-step.sh` on a test account of your own before a coordinator needs it (human)
- P1 Review by a security professional, a professor or a class before a pantry relies on sharing
- P1 Pilot with a real pantry (ODU Monarch Pantry emailed 2026-12-23, no reply yet)
- P1 Try the camera scanner and home-screen install on a real iPhone and a real Android phone (human)
- P1 Try the assistant with a real Claude API key: a question, a photo of a delivery slip, a letter (human, costs a few cents)
- P2 Forecasts that keep up when demand climbs steadily (D18)
- P2 Sharing: let a new device start from a recent summary instead of the whole history, before any pantry reaches about 15,000 changes
- P2 Newer development tools (Dependabot's pull request 10). The two harmless lines that ESLint 10 pointed at are changed in v4.1.1, so it can go in after that
- P3 When a button removes itself, such as "Throw out" on Home, the keyboard goes back to the page instead of to the next button
- P3 Keep track of what donors promised, so that nobody asks for it twice (from the review; waits until a pantry wants it)
- P3 Look at passkeys as a way to sign in without a password
- P3 Spanish translation (roadmap)

## Defects found
- 2026-12-31, in the daily check of the live site only: it failed each time a new version was merged, until that version was published. Now it compares the live site with the version before for up to three days (D39).
- 2026-12-31, v4.1.0, found by pressing every button, link, menu and box, with a script on a phone-sized and a laptop-sized screen, and with made-up people for the parts that need an account: "Save bag" without a name and "Ask" without a question said nothing; "Not now" after opening an invite link led back to the box for pasting one; a new coordinator saw it only after closing and opening the app; signing out cleared the inventory a moment after the screen said so, and not at all if the browser's own storage got stuck; "Rebuild draft" didn't say that it was done; a few buttons that couldn't change anything weren't greyed out. All fixed in v4.1.1, with tests. One test depended on chance: it looked for the word "Rice" in scrambled text, which has it by accident about once in 190 times. It looks for a longer name now.
- 2026-12-30, v4.1.0, found in a last read-through and a rehearsal of the update before release: someone on a team with an altered app could stop everyone's app from updating. It took two changes that were each fine alone, about an item with a name that every JavaScript object already has, such as "constructor". A name like that also made a phone forget who undid an entry, which v4.0 did too. Such names are now refused as ids everywhere: in changes, in the saved record and in files. A backup file with odd values inside did nothing when it was opened, and now says that it's damaged. One new test depended on chance. And an accessibility scanner, axe-core, found buttons on the Plan and Team pages whose name for a screen reader didn't match the words on them. And a page that stayed open while the site was updated said only that its changes were refused, until a teammate saved something in the new version. All fixed. One of the new tests plays 1,500 runs of odd changes in three orders, and checks that no app stops and that every phone ends up the same.
- 2026-12-30, v4.0.1, found by ChatGPT's review of the live site: the Security page linked to a document that wasn't on `main` yet; messages said "1 cans". Found while checking its other points: reports counted soap and diapers with a weight as meals. All fixed in v4.1.0, with tests.
- 2026-12-29, v4.0.0, found when it went live: Google refused to let this project's emails open the site directly, so a forgotten password couldn't be replaced; Google's command-line tool refused to limit a key that was used in the last 7 days; and the list at the end didn't say why. The tests hadn't noticed, because their pretend Google allowed all of it. Fixed in v4.0.1, with a pretend Google that refuses what the real one refuses.
- 2026-12-29, in the tests only: one read a chart before the browser had drawn it, and two that ran side by side could read each other's copied invite link, because a browser has one clipboard. Each showed up once. The first now waits, and the others take turns.

- 2026-12-17 independent review: 4 high, 3 medium, 7 low, 2 accessibility. All fixed; the main ones have regression tests, and PROJECT_REPORT.md lists the fixes that do not.

- 2026-12-23, while building v2.0: package named by scanning could count twice; report box clipped at 360 px; "save as a bag" link appeared late; more than 60 dates on one item dropped stock; a date pattern that iPhones before iOS 16.4 can't load. All fixed, each with a test.

- 2026-12-29, v4.0, found before release by two fresh Claude reviewers: a removed person who got into a teammate's email was handed the pantry's new key; a coordinator could delete single lines from the access log; an old invite link helped whoever controlled the storage; the history didn't show who undid an entry or changed stock without one; one change dated far ahead spoiled everyone's counts. Smaller ones: bad code could have stayed in the offline copy, the publishing tool's parts weren't fixed, half an update could be published, exported spreadsheet cells could hold a formula after a semicolon or a tab, and the write-up promised too much in places. All fixed, with tests. docs/SECURITY_DESIGN.md has the list.

- 2026-12-28, v4.0, found before release: a leaked-password check that let a password through when the list couldn't be reached; one-time codes from emails kept in the offline copy; two limits in the access rules that worked in Google's emulator but couldn't be relied on for real; 126 conditions in the access rules that no test would have missed; and four bugs in the new sign-in screens. All fixed, with tests.

- 2026-12-28, v3.0, found before release: a large pantry's bag plan stopped at 40 versions and said there wasn't enough food; expected households were too high in a pantry's first weeks; the forecast range held only 76% instead of 80%. A separate Claude review then found ten more, all fixed with tests: no shortage list for a pantry that doesn't log hand-outs; v2.2 phones silently dropping new fields; the setup answer for weeks ignored; slow items that are out missing from Home; untouched stock called waste too early; weeks with only out-of-date stock counted as no demand; the printed order list cut to 8; the weekly chart reaching outside its period; a typed question erased by a late answer; a finished delivery pulling the user off another screen.

## Test results
- v4.1.1 (2026-12-31): lint clean; 268/268 unit; 40/40 e2e (Chromium); every button, link, menu and box that doesn't need an account pressed, 387 different ones on a phone-sized screen and 390 on a laptop-sized one; 151/151 sharing and attack tests against the Firebase emulators. The access rules didn't change.
- v4.1.0 (2026-12-30): lint clean; 265/265 unit; 40/40 e2e (Chromium); 144/144 sharing and attack tests against the Firebase emulators; 229 of 229 removed access conditions noticed. The same on GitHub's own machines after the merge. CodeQL on all of the code: 0 in the site, 1 in a test script that is meant to be that way.
- v4.0.1 (2026-12-29): lint clean; 212/212 unit; 33/33 e2e (Chromium); 130/130 sharing and attack tests against the Firebase emulators. The access rules didn't change.
- v4.0 (2026-12-29): lint clean; 210/210 unit; 33/33 e2e (Chromium); 121/121 sharing and attack tests against the Firebase emulators; 232 of 232 removed access conditions noticed; CodeQL 0 alerts in the site's scripts, 1 open for a test script that is meant to be that way; npm audit 0 vulnerabilities in the bundled libraries and the test tools; in Google's publishing tool 0 high and 7 moderate entries, from 2 packages it doesn't use to publish (D34).
- v3.0 (2026-12-28): lint clean; 149/149 unit; 29/29 e2e (Chromium); 37/37 sharing tests against the Firebase emulators.
- v0.1: 13/13 unit; CI green on PR #1.
- v1.0 (2026-12-17): lint clean; 40/40 unit; 11/11 e2e (Chromium); npm audit 0 vulnerabilities.
- v2.1 (2026-12-23): lint clean; 79/79 unit; 23/23 e2e (Chromium); npm audit 0 vulnerabilities.
- v2.2 (2026-12-23): lint clean; 102/102 unit; 24/24 e2e (Chromium); 37/37 sharing tests against the Firebase emulators, including two real browsers. 
- v2.2 on the real Firebase project (2026-12-27): 14/14 checks with a throwaway account: sign-up, sign-in, the 10-character rule, and every refusal for someone who isn't approved. Signing in also works through the real page. Starting and joining a pantry there needs an approved, confirmed email, so it still has to be tried by hand.
- v2.0 (2026-12-23): lint clean; 74/74 unit; 21/21 e2e (Chromium); npm audit 0 vulnerabilities; data saved by the real v1.0 page loads with the same totals.

## Known limitations
- One device per inventory unless a pantry turns on team sharing (D16).
- Forecasts need about three weeks of logged hand-outs, and run behind when demand climbs steadily (D18).
- With sharing, a hand-out logged offline during someone else's shelf count can be missed (D17).
- The app stays signed in for up to 30 days, so anyone who can unlock the device can use it. On a shared computer it signs out after 30 minutes without use.
- The full list for sharing is in docs/SECURITY_DESIGN.md, "What it can't protect against".

## Blockers / needs a human
- Repo settings (description, topics) can't be changed from Claude's environment; Alexandros sets them on github.com. GitHub Pages is on and serves `main` at the old address. The new one is published by Alexandros from Google Cloud Shell.
- Decided 2026-12-17 by Alexandros: stay serverless for the pilot (D1, D6). Changed 2026-12-23: share between devices, with logins and locked data (D16).
