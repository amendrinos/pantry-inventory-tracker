# Decisions

Consequential architecture decisions and assumptions, newest last. Each one is reversible unless noted.

## D1. Static, local-first web app (no server) — 2026-12-17
**Decision:** The app is plain HTML/CSS/JavaScript with no build step and no backend. Data lives in the browser's `localStorage`.
**Why:** The target users are small volunteer-run pantries. A static page is free to host (GitHub Pages), has nothing to install, no server to patch, and no central database that could be breached. A pantry can adopt it without an IT review.
**Trade-off:** No shared data across devices and no logins. Clearing browser data deletes the inventory, so the app offers JSON and CSV backups and asks the browser for persistent storage.
**Changed on 2026-12-23 by D16:** a team can now share one inventory between devices. The app still has no server of its own, and still works alone on one device with no account. **Changed on 2026-12-28 by D25:** hosted on Firebase, not GitHub Pages.

## D2. No personal data about the people served — 2026-12-17
**Decision:** The app has no fields for names, addresses, phone numbers, IDs or any other identifying information about pantry clients. A household visit records only the date, the items handed out and an optional *count* of people in the household (common in food bank reporting).
**Why:** Data minimization. Data the app never collects cannot leak, and it keeps the tool clear of the privacy rules that apply to client intake systems.
**Consequence:** Reports count visits (households served), not unique households. Pantries that need unique-household reporting keep using their food bank's intake system for that.

## D3. AI is a copy-paste prompt, not an API call — 2026-12-17 (D22 adds an optional second way)
**Decision:** Donation requests are drafted by a deterministic template. A button builds a prompt to paste into Claude for polishing.
**Why:** A browser app calling an LLM API would have to hold an API key in the page, where anyone can take it. Copy-paste also keeps a person reviewing every message that goes out, and the prompt carries only shortfalls and the pantry's public details.

## D4. Use-by vs. best-by dates — 2026-12-17
**Decision:** Items carry a date type. Past a use-by date = "pull it" and counted as unusable stock. Past a best-by date = "check quality and your food bank's policy", still counted as stock.
**Why:** Many shelf-stable foods remain safe after a best-by date; treating every passed date as waste would throw away good food.

## D5. Stock changes go through a ledger — 2026-12-17
**Decision:** Every change to a quantity (receive, hand out, discard, count correction) is recorded as a transaction with a signed `delta`. Item quantities are the current balance; transactions are the history used by reports.
**Why:** Reports (pounds received, pounds distributed, waste) need history, and an audit trail makes mistakes traceable. Transactions copy the item's name, category and unit so history stays readable after an item is deleted.

## D6. If a server is ever added — 2026-12-17 (not implemented)
Proposed shape: Node.js + SQLite (or a managed Postgres), session-cookie auth with Argon2id password hashes, roles `admin` / `coordinator` / `volunteer`, server-side validation reusing `logic.js` and `ledger.js`, and the same no-client-PII rule. Held until a real pantry asks for multi-user access, because it adds hosting cost and an attack surface. Alexandros confirmed on 2026-12-17: stay serverless for the pilot. **Replaced on 2026-12-23 by D16.**

## D7. Versioned storage schema with migration — 2026-12-17
**Decision:** All app data is stored under one key, `pantry.data.v2`, with a `schemaVersion` field. On load, data from the v1 keys (`pantry.items.v1`, `pantry.settings.v1`) is migrated automatically and the old keys are removed only after the new data is saved.
**Why:** Pantries' existing data must survive upgrades.

## D8. Minimal tooling: no framework, dev-only dependencies — 2026-12-17
**Decision:** No runtime dependencies. Dev dependencies are only ESLint (linting) and Playwright (end-to-end tests), pinned in `package-lock.json`.
**Why:** Nothing to update or audit at runtime; a future volunteer developer can read every line.

## D9. Weight tracking via pounds per unit — 2026-12-17
**Decision:** Items have an optional `lbsPerUnit`. Transactions compute pounds from it. Receipts can override with a weighed total.
**Why:** Food banks and grant reports usually ask for pounds, but volunteers count units.

## D10. An item holds lots, one per package date — 2026-12-23
**Decision:** An item's stock is a list of `{ expires, quantity }` lots. The item's quantity is their sum. Hand-outs take from the oldest lot that isn't past a use-by date. Counts and throw-outs can name a date. Each history entry records which lots it touched, so undo puts food back under the right date. Storage schema 3; schema 1 and 2 data becomes one lot per item on load.
**Why:** v1.0 kept one date per item, so a new delivery of corn either hid the old cans' date or got the wrong one. Real shelves hold several dates.
**Trade-off:** Going back to v1.0 after upgrading is not supported. Backups made in v1.0 still load.

## D11. One Log screen with a list that saves once — 2026-12-23
**Decision:** Receiving, handing out, counting and throwing out share one screen. Entries collect in a list that is saved as a single event and can be undone as one. Unfinished lists are kept in `localStorage` under `pantry.draft.v1`.
**Why:** A delivery is 10 to 40 items. v1.0 needed a full form for each. It also stops half-saved deliveries.

## D12. Typed and spoken lists are read by rules, not AI — 2026-12-23
**Decision:** `quicklog.js` parses quantities, cases, units and dates, then matches names against the inventory and a built-in list of common foods. Anything it isn't sure about is marked, and nothing saves until the volunteer has looked at the list. Dictation uses the phone keyboard's own microphone.
**Why:** Same reasons as D3 (no API key, nothing sent), plus it works offline and gives the same answer every time.

## D13. Barcode scanning with a bundled library, no online lookup — 2026-12-23 (changes D8)
**Decision:** Use the browser's barcode reader where it exists, otherwise ZXing 0.21.3, copied into `vendor/` and loaded only when the scanner opens. A new barcode is named once by the volunteer.
**Why:** Many browsers, including Safari on iPhones, have no usable built-in reader. Copying the file keeps the "no outside requests" policy (CSP `script-src 'self'`). An online product lookup would send what the pantry stocks to another company.
**Trade-off:** One runtime library to keep an eye on. `npm audit` does not cover vendored files, so check for a new ZXing release by hand. (Since v4.0, known weaknesses are looked up every day: D34.)

## D14. Offline copy with a service worker — 2026-12-23 (each file checked since D32)
**Decision:** `sw.js` keeps a copy of the app's own files, named by version. It never stores pantry data. The page asks the network first, so an update arrives on the next online visit.
**Why:** Pantries are often in basements and church halls with poor signal. On iPhones, a site added to the home screen is also exempt from Safari's rule that can clear a site's data after 7 days of use without a visit.
**Trade-off:** The version number must be raised with each release (a unit test checks that the files agree).

## D15. The onboarding questionnaire is part of the tracker — 2026-12-23
**Decision:** Setup questions live at `#setup` and turn into items, targets and a standard bag. Suggested targets are the usual bag, times households a week, times weeks to keep, and every number can be changed. Answers stay on the device (`pantry.setup.v1`). The pantry can share or copy them as text for whoever is helping, and nothing is sent automatically.
**Why:** A separate form (Google Forms, for example) would collect the same answers in another company's system and someone would still have to type them in. It also keeps the promise that data stays on the device.
**Trade-off:** Whoever is helping sees the answers only if the pantry sends them.

## D16. Team sharing: a sign-in for each person, and data locked end to end — 2026-12-23 (replaces D1's single device and D6; keys, invites and removal changed by D26 and D27)
**Decision:** A pantry's inventory can be shared between devices. Alexandros decided that a pantry shouldn't depend on one device, and chose per-person logins together with encrypted data over a shared link alone.
- **Storage and sign-in:** Google Cloud Firestore and Firebase Authentication (email and password), called over plain HTTPS. No SDK, no server of our own, no build step.
- **Encryption:** each pantry has a random secret, carried after the `#` in the invite link. HKDF-SHA256 turns it into a storage address and an AES-256-GCM key. The storage sees only locked bytes, account ids, emails and times.
- **Access:** `firestore.rules` decides who can do what. Roles are coordinator and volunteer. Joining needs an open invite. Changes can only be added, never edited, and the server stamps the author and time. A coordinator must be on a hand-kept `approved` list to start a pantry, so strangers can't use up the free plan.
- **Combining changes:** every save becomes a small change that all devices apply. Movements add up, a shelf count is the truth at its moment, and for everything else the latest edit wins. Every device ends with the same result in any order (tested with random changes on three devices). Each device works offline and sends later.
**Alternatives:**
- *Link only, no logins:* simpler, but no way to remove one person or say who logged what.
- *Our own server (D6):* hosting cost, patches, and a database of readable data to protect.
- *Supabase:* its free projects pause after a week without activity, which is a bad fit for a pantry that opens twice a month.
**Trade-offs:** A lost key can't be recovered, so backups matter. The person who runs the site holds volunteers' email addresses. Reports can't be made on the server. Firestore's free limits are shared by every pantry on the site. A new device reads the whole change history once, which will need a summary to start from after a year or so of heavy use.

## D17. A shelf count allows for food logged while counting — 2026-12-23
**Decision:** Each number typed in a count remembers when it was typed. Food received, handed out or thrown out after that moment is added to or taken from the number when the count is saved, and the message says so.
**Why:** With several people working at once, a visit logged halfway through a count would otherwise be wiped out by it.
**Limit:** A hand-out logged on a phone without signal during the count, and sent after the count is saved, is treated as already included.

## D18. Forecasts from simple methods that are scored on the pantry's own past — 2026-12-28
**Context:** Alexandros showed v2.2 to a professor, who found it too basic. It recorded what happened and flagged it, but left every decision to the coordinator. v3.0 is about the decisions: what to use, what to ask for, what to pack.
**Decision:** `forecast.js` cuts the history into weeks counted back from today and forecasts each item's weekly use. Four methods run side by side (8-week average, 4-week average, exponential smoothing, and Teunter, Syntetos and Babai's method for items taken now and then). Each past week is forecast from only the weeks before it, and the method with the least error so far is used.
- **Empty shelves hide demand.** The stock is walked back day by day. Weeks with none on the shelf (or only food past a use-by date) are unknown, not zero, and weeks with some empty open days are scaled up.
- **The range** comes from the errors of that replay, widened because only a few weeks are known, and grows with the number of weeks added together.
- A pantry that logs no hand-outs gets no forecast, and everything works from its targets.
**Why not something cleverer:** a pantry has weeks of history, not years, and dozens of slow items. There isn't enough data to fit seasons or a learned model, and a coordinator should be able to check the number by hand. An AI model isn't used because it would give a different answer each time and couldn't be scored this way.
**Evidence:** `npm run measure`. On steady made-up demand the 80% range holds the real four-week total 80% of the time.
**Known weakness:** when demand climbs 6% every week, the range holds the real total only 37% of the time, and the forecast is slightly worse than repeating last week. Tried on 2026-12-28, in a run where it started at 35%: a damped trend method (45%), widening the range when errors lean one way (47%), and both (50%). None fixed it and the trend method made steady items slightly worse, so neither was added. The site says it runs behind.
**Source:** Teunter RH, Syntetos AA, Babai MZ. Intermittent demand: linking forecasting to inventory obsolescence. European Journal of Operational Research 214(3):606–615, 2011.

## D19. Waste and order amounts come from the same simulation — 2026-12-28
**Decision:** `plan.js` uses up each item's stock oldest date first at the forecast rate. What is left when a date comes is "at risk". The amount to ask for is expected use for the chosen weeks plus the forecast's margin, less stock that will still be good. Food that keeps for less time than that is planned one delivery at a time, judged from the dates on past deliveries. Donation letters list only what will run out within three weeks.
**Why:** v2.2 compared stock with a target typed in once. Targets go stale, and a full shelf of bread that dates on Friday isn't a full shelf.
**Trade-off:** It assumes the oldest food really goes out first. The app suggests that order but can't enforce it.

## D20. Bags are built by a quick rule, not an optimizer — 2026-12-28
**Decision:** Bags are filled group by group (starting from MyPlate's proportions, which can be changed). Within a group, food that would otherwise pass its date goes first, then better nutrition ranks, then what there is plenty of. When something runs out, the next bags change.
**Why:** It runs instantly, and a volunteer can see why each item is there. An exact optimizer would need a library and would be hard to explain.
**Trade-off:** It isn't proven to be the best packing. The page says so.

## D21. Nutrition ranks from the label, never guessed — 2026-12-28
**Decision:** Ranks follow the Healthy Eating Research Nutrition Guidelines for the Charitable Food System (2020). A volunteer copies saturated fat, sodium and sugar from the label. The food takes the rank of its worst number. Without all three it stays unranked, except fresh produce, which carries no label. Barcodes are still not looked up online (D13).
**Limit:** Plant-based milks, which the guidelines treat separately, aren't covered.

## D22. An optional Claude assistant that can look but not touch — 2026-12-28 (adds to D3)
**Decision:** A coordinator can connect their own Claude API key to ask questions, read a delivery slip or photo, and rewrite a donation letter. Without a key nothing changes: the forecasts don't use AI, and the copy-and-paste prompt from D3 stays.
- **Read-only.** Claude gets four look-up tools and none that write. A delivery becomes lines on the Food in list, which a person checks and saves. Hidden instructions on a slip or in an item name can spoil a draft but not the inventory.
- **The key** stays in the page's memory until it is closed or reloaded. It isn't stored, because anything saved in the browser could be read by a script that got into the page. The cost is pasting it again each visit.
- **What is sent:** the question, item names, amounts, dates, shelves and totals. No notes and no volunteers' names. A letter also includes the pantry's public contact details. Anthropic keeps prompts and answers for 30 days for this model.
- **The page's security policy** now also allows `https://api.anthropic.com`. This is a real cost: until now a page that didn't share could reach nothing at all.
- **The SDK** is Anthropic's official one, version 1.25.0, bundled into `vendor/anthropic-sdk.min.js` so that the page still loads no outside code. It is fetched only when someone connects. To rebuild it, install `@anthropic-ai/sdk@1.25.0` and `esbuild@0.28.2` in an empty folder, save this as `entry.js`:
  ```js
  export { default as Anthropic } from "@anthropic-ai/sdk";
  export { betaTool } from "@anthropic-ai/sdk/helpers/beta/json-schema";
  ```
  and run `npx esbuild entry.js --bundle --minify --format=iife --global-name=PantryAnthropic --platform=browser --target=safari15 --legal-comments=none --outfile=out.js`. The checked-in file adds a license notice at the top. A unit test checks its SHA-256 so that it can't change unnoticed.
**Alternatives:** *A shared key on a server* would mean hosting, a bill for whoever runs the site, and pantry data passing through it. *A shared key in the page* would be stolen.
**Trade-offs:** Few pantry volunteers have an API key, so most will use the copy-and-paste prompt. `npm audit` doesn't cover vendored files, so check for new releases by hand. (Since v4.0, known weaknesses are looked up every day: D34.)

## D23. New look, and a front page that shows the real thing — 2026-12-28
**Decision:** A front page for first-time visitors runs the actual planner on made-up data, not a picture. Home is a list of things to do, with reasons. Desktop gets a side menu, phones keep the bottom one. Two open fonts (Bricolage Grotesque and Figtree, SIL OFL 1.1) are kept in `fonts/`, so no font service sees who visits.
**Checked:** text contrast in light and dark, and chart colors for color-blind readers.
**Trade-off:** 65 KB more on the first visit.

## D24. Team changes are version 2 — 2026-12-28 (adds to D16)
**Decision:** Items can now carry nutrition numbers, and settings the weeks to plan for. A phone still running v2.2 would silently drop both, so changes are now marked version 2. An older page asks its user to reload. Version 1 changes are still read.

## D25. Its own web address, on Google's free hosting — 2026-12-28 (replaces GitHub Pages in D1; how a version goes out changed by D39)
**Decision:** The live site is https://foodpantrytracker.web.app, on Firebase Hosting. The code stays on GitHub. Alexandros asked for an address without "github" in it, for the site to look professional on LinkedIn, and chose this one.
**Why it is also safer:**
- Everything under `amendrinos.github.io` counts as one site to a browser. A hole in any other project there could have read the tracker's data. An address under `web.app` is kept apart from all others.
- GitHub Pages can't send security headers. Firebase Hosting can (D29).
- It is the company and project that sign-in already uses, so there is nobody new to trust.

**Publishing:** the owner of the Google project pastes one line. GitHub holds no key that could publish, so someone who got into the repository couldn't change the live site directly. They could still get a change into the code and wait for the owner to publish it, so read what changed first.
**The old address** sends new visitors on and has no sign-in. Someone with an inventory saved there still sees it, with a way to take it along.
**Trade-offs:** Publishing isn't automatic after a merge. The free plan sends 360 MB a day, enough for several hundred first visits. An own domain would look better still, costs about $10 to $15 a year, and can be added later without changing anything else.

## D26. The password is split, and each person has their own keys — 2026-12-28 (replaces the key in the link, D16)
**Context:** In v2.2 the invite link carried the key to everything. Whoever saw the link could open the pantry's data, the key could never change, and a second device needed the link again.
**Decision:** The password is stretched on the device and split into two unrelated halves: a code that Google checks, and a key that never leaves. That key opens the person's own private key, which opens their sealed copy of the pantry's key. [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md) has the details.
**Alternatives:**
- *Google holds the key:* a forgotten password would be no trouble, but Google could read everything.
- *A separate passphrase for the pantry:* one more secret that a team of volunteers would write on the wall.
- *Argon2id* for stretching the password, which resists guessing with graphics cards better. Browsers don't have it built in, so it would need a WebAssembly library and a looser page policy. NIST allows PBKDF2, and 600,000 rounds is the number OWASP recommends for it.
- *Passkeys instead of passwords:* worth looking at later.

**Trade-offs:** Google can't restore access. Someone who forgets their password and has no signed-in device left needs a coordinator, and if that happens to everyone at once, the online copy can't be opened (each device's own copy and the backups still can). Sharing started in v2.2 or v3.0 isn't carried over; no pantry was known to be using it. Accounts made there need "Forgot your password?" once.

## D27. An invite is permission to ask, and removing someone changes the key — 2026-12-28 (changes D16)
**Decision:** Opening a link and signing in makes a request. A coordinator sees the person's confirmed email, hears 12 digits from them, and lets them in. Removing someone, in one step, takes their access, gives the pantry a new key they never get, closes the open invite and writes to a log nobody on the team can edit.
**Why:** Links get forwarded and posted in group chats. And before this, someone who was removed still knew the key, so only Google's rules stood between them and new data.
**The hard part:** with public keys kept on Google's servers, whoever controls the servers could swap in their own key and be let in instead. The code from the invite link is mixed into the first thing sealed to a new person, but links go through email, and an old one can leak. So the newcomer also reads out 12 digits worked out from their key, the idea behind Signal's safety numbers. They only match if nobody swapped it. The tests play a server that tries.
**Trade-offs:** A step more for both, and it only works if the coordinator hears the digits from the person, not in an email or a text.

## D28. What Google is told to enforce — 2026-12-28 (two-step sign-in changed by D37)
**Decision:** Sign-ins count for 30 days, and for 15 minutes when changing who has access. Two-step sign-in with an authenticator app, which a pantry's coordinators all need once one of them turns it on. Links in emails can lead to this site only, or to the project's own page at Google (D35). Other websites can't use the project's key, and it opens three services. (A program can pretend to be this site, so the key's limits aren't what protects the data.) Signing in and resetting a password don't show whether an email has an account. All of it is set by a script that lists what took effect.
**Cost:** Two-step sign-in needs the project upgraded to Identity Platform. That is free up to 3,000 people a day on the plan without a card. D16 had assumed it needed a paid plan, which was wrong.
**Left out:**
- *Codes by text message:* they cost money, and phone numbers get hijacked.
- *Firebase App Check:* it would make it harder to use the service without the site, but it needs Google's reCAPTCHA script in the page, and running no one else's code is worth more here (D29). The access rules, not the app, are what protect the data.

## D29. The page refuses everything it doesn't need — 2026-12-28
**Decision:** A Content Security Policy that starts from "nothing" and lists what is allowed, Trusted Types, no framing, and 23 browser features switched off. HTTPS comes with the address: browsers don't open `.app` sites without it. One file (`scripts/site.mjs`) lists what gets published, and the headers live in `firebase.json`, which the test server reads too, so the tests run under the real ones.
**Why:** The locks run in the page. A script that got into it would be past all of them, so this is the wall that matters most.
**Limit:** A policy like this can't stop a script from opening another page with stolen data in the address, or from making a direct connection like the ones video calls use. The work goes into not letting one in.

## D30. Test the tests — 2026-12-28
**Decision:** A script removes each condition from the access rules, one at a time, and runs the attack tests on what's left. A removal that no test notices fails the build.
**Why:** The rules are the only thing between a stranger and the storage, and a condition nobody tests can be broken by the next edit without anyone knowing. The first run showed how much was assumed: 126 of 234 removals went unnoticed, with every test passing.
**What it changed:** Conditions that another line already guaranteed were deleted, and a new set of tests takes a request that is allowed, spoils exactly one thing, and expects a refusal.
**Cost:** About 4 minutes on every push.

## D31. What two fresh reviewers found, and what changed — 2026-12-29 (changes D16, D26 and D27)
**Context:** Two more copies of Claude, which hadn't seen the reasoning behind version 4, tried to break it before release. They found no way in for a stranger, and five real problems. Each one was turned into a test that failed, then fixed.
**Decisions:**
- *Teammates vouch for each other's keys.* When the pantry's key changes, the app hands the new one only to public keys that someone on the team has locked a record of. Before, it took the storage's word. A person who was removed and then got into a teammate's email was handed the new key.
- *Twelve digits, read out* (D27). Before, whoever controlled the storage and had any old invite link could get the keys the next time someone was let in. Invites now also end on a day that the storage can't change.
- *Turning sharing off can't be taken back once it has begun.* Otherwise a coordinator could begin, delete single lines from the access log, and carry on.
- *The history shows what was undone and what changed without an entry,* with the account. Volunteers can still undo and correct, because that is how mistakes get fixed. Leaving that to coordinators would leave wrong numbers standing until one is around.
- *Changes dated more than 10 minutes ahead of Google's clock are refused.* The latest edit wins, so one dated next year would have won for good. The app sets its own changes by Google's clock, so a phone with a wrong one still counts right.

**Trade-offs:** Letting someone in takes a conversation. Someone whose public key nobody vouched for has to be let in again after the next key change.

## D32. The offline copy is checked every time it's used — 2026-12-29 (changes D14)
**Decision:** `sw.js` holds the fingerprint (SHA-256) of every file. A saved file is only used if it matches, and always with the site's own headers. `npm run seal` writes the list. A unit test and the publishing step both stop if it is out of date.
**Why:** Browsers let any script on a page write to the saved copy. One that got in once could have replaced the app there and been back the next day, after the hole was closed.
**Trade-off:** One more command after changing a file of the site.

## D33. Publish with the tool that was tested — 2026-12-29 (changes D25)
**Decision:** Google's publishing tool has its own folder, `tools/firebase`, with the fingerprint of each of its 580 parts. The setup line installs exactly those, and runs none of their install scripts. If that fails, it uses the copy that Google keeps in Cloud Shell.
**Why:** The usual way, `npx`, fetches whatever version of those parts is newest, and they then run signed in as the owner of the project. Popular packages do get taken over.
**Trade-offs:** A minute more to publish, and a second list of parts to keep up to date. Dependabot proposes updates to both every week, after a week's wait.

## D34. Known weaknesses in the bundled libraries are looked up every day — 2026-12-29 (changes D13 and D22)
**Decision:** `vendor/package.json` names the two libraries built into the site and their versions, with a lock file for the parts they were made from. Nothing is installed from it. GitHub runs `npm audit` on it on every change and once a day, and any known weakness, however small, fails the check. A test makes sure that the list matches the files.
**Why:** These two files run in every visitor's browser, and npm can't see inside them. Until now somebody had to remember to look.
**What it found:** Nothing, on 29 December 2026.
**What is accepted:** In Google's publishing tool, `npm audit` lists two packages with moderate weaknesses, `glob` and `minimatch`. With a hostile file pattern they can be slowed down or match too much. The tool uses them to pack server code, which this project doesn't have, and in the test emulator for sign-in. Neither reaches the site. A weakness rated high or critical there fails the check.

## D35. A forgotten password is replaced after signing in with a link — 2026-12-29 (changes D26 and D28)
**Context:** The app never sends a password, only a code made from it. So a new password has to be chosen on this site, and not on the page of Google's that its emails lead to. The plan was to have those emails open this site directly. When version 4.0.0 was published, Google refused that setting. [Two](https://github.com/stevenfarless/rss-reader/issues/369) [other projects](https://github.com/ac-navalta/hold-high-the-shop/pull/14) report the same this year, in the console as well as through the API, and no way around it.
**Decision:** "Forgot your password?" asks Google for its other kind of link, the one that signs someone in. Google's page passes that kind on to the site it came from. There the person types their address again, which Google requires so that nobody can be signed in to a stranger's account by a link, and chooses a new password. With two-step sign-in on, the code from the app comes first. Google's free plan sends five of these a day. When they are used up, the older kind goes out, and the page says to copy the link and paste it instead of opening it. Pasting also works for the app on an iPhone's home screen, which doesn't share its sign-in with Safari.
**Alternatives:**
- *Let Google's page set the new password:* it would get the real one, and nobody could sign in with it, because this site sends something else.
- *Only pasting:* no limit of five, but "don't open this link" is an odd thing to ask, and many people will have opened it before they read it.
- *A mail server or a function of our own:* both need a paid plan or one more account to protect.

**Trade-offs:** Whoever gets into someone's inbox can now sign in without changing the password, so its owner might not notice. The pantry stays closed to them all the same, and two-step sign-in stops them completely. If Google ever allows the setting, links open this site directly, and that route still works and is still tested.

## D36. Food can be put on hold — 2026-12-30 (adds to D4 and D10)
**Context:** Alexandros had ChatGPT review version 4.0.1. One of its points: nothing kept recalled food from being handed out while someone decides what to do with it. "Recalled" was only a reason for throwing food away.
**Decision:** Any package date of an item can be put on hold, with a reason and a note. Food on hold stays in the stock but counts as zero for handing out, bags, forecasts and donation requests. Every way of handing something out (tapping, typing, scanning, a standard bag, the plan) leaves it alone and says why. The form also says how much food with that date already went out, in how many visits and when, because a recall is about that too.
- **A hold is on the date, not the packages.** More food that comes in with that date is on hold as well, and the hold stays when the last can is gone.
- **Anyone can put food on hold,** because stopping is always safe. On a team, only coordinators are offered to take it off.
- Every hold and every end of one is in the history, with who did it. Neither can be undone there. A hold is ended in the item's own window, which asks why the food is fine.

**Alternatives:**
- *A field for lot numbers:* recall notices name them, but nobody at a small pantry writes one down for every can. It fits in the note, and the package date is already there.
- *Putting the whole item on hold:* simpler, but it stops good food as well.
- *Letting only coordinators start a hold:* then a volunteer who hears of a recall at 9 am has to wait for someone.

**Trade-offs:** Who may take food off hold is a rule of the app. Google can't enforce it, because it can't read the entries, but the history shows who did it. Inventories are now saved in version 4 of the format and team changes are version 3. Version 4.0 says that it needs an update instead of losing the holds.

## D37. Coordinators can't do without two-step sign-in — 2026-12-30 (changes D28)
**Context:** D28 left it to each pantry: once one coordinator turned it on, all of them needed it. Until then a stolen password, or a stolen inbox, was enough to remove people or delete the shared copy. ChatGPT's review said the same.
**Decision:** Google's access rules treat a coordinator who signed in without a second step like a volunteer. Starting a pantry needs it too. The Team screen asks for it at the moment it is needed, and not when someone makes an account, so volunteers aren't bothered with it.
**Getting back in:** Google has no way to do that by itself, on purpose. Many authenticator apps keep a copy, and the app now says to keep the key on paper. Otherwise the owner of the project runs `scripts/reset-two-step.sh`, which turns it off for one account and ends its sign-ins. It asks for the email twice and tells the owner to call the person first, because this is what a thief would ask for.
**Alternatives:**
- *Backup codes:* the usual answer, but they would have to be made and checked on a server, and there is none.
- *Letting another coordinator turn it off:* the same problem. It would also mean that one stolen account opens the others.

**Trade-offs:** One more app before the first pantry can start. A pantry with a single coordinator depends on the owner answering the phone, so the screen suggests a second one. Google's email about it has a link that turns it off again. No setting was found that changes this, so the app asks people to delete that email.

## D38. Backups can be locked with a password — 2026-12-30
**Context:** The shared copy was locked, but a backup file with the same contents was plain text. The write-up said so and advised keeping it private. ChatGPT's review asked for better.
**Decision:** Saving or sending a backup asks for a password for the file, or makes one up (20 random characters). It is stretched like the sign-in password and locks the file with AES-256-GCM. [docs/SECURITY_DESIGN.md](docs/SECURITY_DESIGN.md#keys) describes the file well enough to open one without the app, and a test does that. Saving without a password is still possible, takes a second press, and gives the same readable file as before. Every older backup still opens.
**Why not always locked:** For a small pantry, a file that nobody can open in two years is probably a bigger risk than a thief who finds it. So it is a choice, with the safer one first.
**Why a password of its own:** it works for someone without an account, and the pantry can still open the file after the person who saved it has left.
**Trade-offs:** A lost password can't be reset, and the window says so before the file is made. The app doesn't check this password against the list of leaked ones, because used alone the tracker sends nothing to anyone.

## D39. What is live is what is on main, and says which version it is — 2026-12-30 (changes D25)
**Context:** Version 4.0.1 went live from a branch, about half an hour before its code was merged. Meanwhile the Security page linked to a document that wasn't on `main` yet. ChatGPT's review found the dead link.
**Decision:** A version is merged first and published from `main`, which is what the line in the setup guide does. The bottom of the page shows the version and leads to CHANGELOG.md, which says what changed in it. The daily check compares the live site with `main` file by file, and now also follows the page's links to GitHub.
**Trade-off:** One more thing to write for each version. A unit test fails if it is forgotten.
**Between merging and publishing (since 2026-12-31):** the live site is one version behind until Alexandros has published, and the daily check used to fail all that time. An alarm that goes off with every release is one that people learn to ignore. Now the check takes the version before from the history and has that version's own check look at the live site, so a single changed byte still fails. After three days it fails anyway, as a reminder. So does an older version that comes back, because someone could be putting an old weakness back.
