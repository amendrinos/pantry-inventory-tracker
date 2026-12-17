# Pantry Inventory Tracker

A free, private inventory tracker for small food pantries. It flags food that is expiring or past date, shows what is running low, and drafts donation requests from the actual shortfalls, with an optional AI step to polish the wording.

It is a single web page. There's no account, no server and no install, and inventory never leaves the device it's entered on.

![Dashboard with sample data](docs/screenshot-dashboard.png)

> **Status:** first working version (December 2026). The next step is a pilot with a local pantry in Norfolk, VA, so that the features follow what volunteers actually need. See [docs/pilot-plan.md](docs/pilot-plan.md).

## Why

Many small pantries track stock on paper, in a spreadsheet, or by eye. A 2025 local news story about a Norfolk pantry described the director keeping visual notes on what is running low. That works until:

- a case of formula or milk passes its use-by date at the back of a shelf,
- the pantry runs out of peanut butter and no one asked donors for it in time, or
- a volunteer spends an evening writing the same "here's what we need" email again.

This tool tackles those three problems and keeps the rest simple enough for any volunteer to use.

## Features

| | |
|---|---|
| **Expiry flags** | Every item gets a status: *past use-by* (pull it), *past best-by* (check quality and your food bank's policy), *distribute first* (within 7 days), or *watch* (within 30 days). The windows can be changed. |
| **Use-by vs. best-by** | Safety dates and quality dates are tracked separately. Many shelf-stable foods are still good after a best-by date, so they get a softer flag than a use-by date. |
| **First-expiring-first-out** | Lists are sorted by date, so the dashboard reads as a "hand these out first" list. |
| **Low-stock alerts** | Each item can have a target (par) level. Items under half of it, or out, are flagged. |
| **Needs list** | Shortfalls grouped by category, urgent ones first. Stock past its use-by date counts as zero. |
| **Donation request drafts** | One click writes a request for a grocery store, a church, a school group or a public post, listing the actual most-needed items. |
| **"Polish with Claude" prompt** | Copies a ready-made prompt with the shortfalls and the draft, to paste into Claude for a warmer, tailored version. See [How I used AI](#how-i-used-ai). |
| **Quick counts** | +1 / −1 buttons for handing out or receiving items during a shift. |
| **CSV import/export** | Back up, move between devices, or open in Excel / Google Sheets. |

## Try it

1. Download or clone this repository.
2. Open `index.html` in any modern browser. Or serve the folder (`python3 -m http.server`) and go to `http://localhost:8000`.
3. Go to **Data & settings** and click **Load sample data** to see it with a realistic inventory.

It can also be published for free with GitHub Pages (Settings → Pages → deploy from `main`).

## How it works

```
index.html     page layout (4 tabs: Dashboard, Inventory, Donation request, Data & settings)
logic.js       all the rules: dates, flags, needs list, donation drafts, CSV (no DOM, unit-tested)
app.js         connects the page to logic.js and saves to the browser's localStorage
sample-data.js demo inventory with dates relative to today
tests/         unit tests for logic.js (Node's built-in test runner)
```

Run the tests with Node.js 18 or newer:

```bash
node --test
```

Tests also run on every push through GitHub Actions.

### CSV format

```
id,name,category,quantity,unit,par,expires,dateType,location,notes
s3,Peanut butter (16 oz),Canned protein,6,jars,40,2027-04-16,best-by,Shelf B2,Top request
```

Only `name` and `quantity` are required. Dates use `YYYY-MM-DD`, and `dateType` is `best-by` or `use-by`. A sample is in [sample-data/sample-inventory.csv](sample-data/sample-inventory.csv). Rows with problems are skipped and listed, so one bad row doesn't stop an import.

## Security and privacy

I'm a cybersecurity student, so I designed this the way I'd want a tool used by a nonprofit to work:

- **No client data, by design.** The tool tracks food, not people. There is no field for the names, addresses or household details of the people a pantry serves, and the AI prompt only ever includes shortfalls and the pantry's public contact details.
- **Data stays local.** Inventory is stored in the browser's `localStorage`. Nothing is sent anywhere, and a Content Security Policy (`connect-src 'none'`) blocks the page from making network requests even if a bug tried to.
- **No API keys in the browser.** The AI step is copy-and-paste into Claude rather than an API call from the page, so there is no key to leak or bill to run up.
- **Safe rendering.** All text is added with `textContent`, never `innerHTML`, so an item name like `<img onerror=...>` in an imported CSV shows up as plain text instead of running.
- **CSV injection defense.** Exported cells starting with `=`, `+`, `-` or `@` are prefixed so Excel and Sheets won't run them as formulas.
- **Input validation.** Every item from the form, a CSV or storage goes through one `normalizeItem` function that checks types, dates and lengths.
- **Trade-off to know about:** because data lives in one browser, clearing browser data deletes it. Export a CSV backup regularly. A shared, multi-device version would need accounts and a server, which brings its own security work (see the roadmap).

## How I used AI

I built this with Claude (Anthropic) as a pair programmer, and the tool itself uses AI in one deliberate place.

**Building it**
- I described the problem (small pantries losing food to expiry and running out of staples) and the constraints I cared about: free, no install, usable by any volunteer, and no data about the people served. Claude proposed a single-page app with the rules separated into a testable module, and I agreed with that structure.
- Claude wrote the first version of the code and the unit tests. I reviewed it, ran the tests, and tested it in the browser, including trying a script-injection item name to confirm it renders as text.
- The use-by vs. best-by split came out of working through how pantries actually handle dates. Treating every passed date as "throw it out" would waste good food.
- The security decisions (CSP, no API key in the page, CSV injection, no client fields) came from my security coursework. I used Claude to check each one and to write tests for them.

**In the tool**
- The donation draft itself is a fixed template, so it works offline and is predictable.
- The **"Copy polish-with-Claude prompt"** button builds a prompt from the live shortfalls. It tells Claude the audience, asks for a short, specific request, and tells it *not to invent facts* such as numbers of families served, using [brackets] for anything a volunteer should fill in. A person always reviews and sends the final message.

**What I checked myself:** every flag rule against real dates, the CSV round trip, the security behavior above, and the wording of the drafts.

*(Update this section after the pantry pilot with what volunteers asked for and what changed.)*

## Roadmap

Driven by the pilot pantry's feedback. Ideas so far:

- Print view of the "distribute first" list for the shelf crew
- Log of what came in and went out each week (pounds distributed is a common food bank report)
- Barcode scanning with a phone camera
- Optional shared data (e.g. a Google Sheet) for pantries with several volunteers on different devices

## License

MIT. Free for any pantry or nonprofit to use and change.
