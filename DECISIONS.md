# Decisions

Consequential architecture decisions and assumptions, newest last. Each one is reversible unless noted.

## D1. Static, local-first web app (no server) — 2026-12-17
**Decision:** The app is plain HTML/CSS/JavaScript with no build step and no backend. Data lives in the browser's `localStorage`.
**Why:** The target users are small volunteer-run pantries. A static page is free to host (GitHub Pages), has nothing to install, no server to patch, and no central database that could be breached. A pantry can adopt it without an IT review.
**Trade-off:** No shared data across devices and no logins. Clearing browser data deletes the inventory, so the app offers JSON and CSV backups and asks the browser for persistent storage.
**Changed on 2026-12-23 by D16:** a team can now share one inventory between devices. The app still has no server of its own, and still works alone on one device with no account.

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
**Trade-off:** One runtime library to keep an eye on. `npm audit` does not cover vendored files, so check for a new ZXing release by hand.

## D14. Offline copy with a service worker — 2026-12-23
**Decision:** `sw.js` keeps a copy of the app's own files, named by version. It never stores pantry data. The page asks the network first, so an update arrives on the next online visit.
**Why:** Pantries are often in basements and church halls with poor signal. On iPhones, a site added to the home screen is also exempt from Safari's rule that can clear a site's data after 7 days of use without a visit.
**Trade-off:** The version number must be raised with each release (a unit test checks that the files agree).

## D15. The onboarding questionnaire is part of the tracker — 2026-12-23
**Decision:** Setup questions live at `#setup` and turn into items, targets and a standard bag. Suggested targets are the usual bag, times households a week, times weeks to keep, and every number can be changed. Answers stay on the device (`pantry.setup.v1`). The pantry can share or copy them as text for whoever is helping, and nothing is sent automatically.
**Why:** A separate form (Google Forms, for example) would collect the same answers in another company's system and someone would still have to type them in. It also keeps the promise that data stays on the device.
**Trade-off:** Whoever is helping sees the answers only if the pantry sends them.

## D16. Team sharing: a sign-in for each person, and data locked end to end — 2026-12-23 (replaces D1's single device and D6)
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
**Context:** Alexandros showed v2.2 to a professor, who called it very remedial. It recorded what happened and flagged it, but left every decision to the coordinator. v3.0 is about the decisions: what to use, what to ask for, what to pack.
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
**Trade-offs:** Few pantry volunteers have an API key, so most will use the copy-and-paste prompt. `npm audit` doesn't cover vendored files, so check for new releases by hand.

## D23. New look, and a front page that shows the real thing — 2026-12-28
**Decision:** A front page for first-time visitors runs the actual planner on made-up data, not a picture. Home is a list of things to do, with reasons. Desktop gets a side menu, phones keep the bottom one. Two open fonts (Bricolage Grotesque and Figtree, SIL OFL 1.1) are kept in `fonts/`, so no font service sees who visits.
**Checked:** text contrast in light and dark, and chart colors for color-blind readers.
**Trade-off:** 65 KB more on the first visit.

## D24. Team changes are version 2 — 2026-12-28 (adds to D16)
**Decision:** Items can now carry nutrition numbers, and settings the weeks to plan for. A phone still running v2.2 would silently drop both, so changes are now marked version 2. An older page asks its user to reload. Version 1 changes are still read.
