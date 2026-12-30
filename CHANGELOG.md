# What changed in each version

The version you are using is at the bottom of [the tracker's page](https://foodpantrytracker.web.app). The code on this branch, `main`, is the code behind that page. GitHub compares the two every day, file by file.

## 4.1.0 (30 December 2026)

It answers a review of the live site by ChatGPT, an AI made by another company. Its 12 points were checked against the code first, and [the project report](PROJECT_REPORT.md) says what came of each one.

**New**

- Recalled food can be put on hold. A package date on hold counts as zero for hand-outs, bags, forecasts and donation requests, on every device, and the screen says how much of it already went out.
- Every coordinator needs two-step sign-in, and so does anyone who starts a pantry. Google enforces it.
- A coordinator who loses their phone can get back in, with a script that only the project's owner can run.
- Backup files can be locked with a password.
- The bottom of the page shows the version, and leads here.

**Fixed**

- The Security page linked to a document that led nowhere.
- "1 cans" is now "1 can", visits are called visits, and each number in a report has a definition.
- Soap and diapers no longer count as meals.
- A few buttons had a name for screen readers and voice control that didn't match the words on them.
- Someone on a team with an altered app could have stopped everyone's app from updating. This was found and fixed before release.
- A page that stayed open while the site was updated only said that its changes were refused. From this version on it says that there is a newer one, and that what was logged is kept until the page is reloaded.

## 4.0.1 (30 December 2026)

- A forgotten password is replaced after signing in with an emailed link. Google refused the setting that the first way needed.

## 4.0.0 (29 December 2026)

Security, and an address of its own: foodpantrytracker.web.app.

- Everyone has their own keys, and a coordinator lets each person in after comparing 12 digits.
- Removing someone changes the key that locks the pantry's data.
- Two-step sign-in, and a log of who got access and when.
- Page rules that refuse any script or address that isn't the tracker's own, and an offline copy that checks every file.
- Attack tests, and a script that takes away each access rule to see that a test notices.

[How it's protected, how that was tested, and where it stops](docs/SECURITY_DESIGN.md)

## 3.0.0 (28 December 2026)

- Says what will run out, what won't be used in time, what to ask donors for and what to put in each bag.
- A new Home, Plan and Reports, and a new look.
- Nutrition ranks from public guidelines, and an optional assistant that uses the pantry's own Claude key.

## 2.2.0 (27 December 2026)

- Volunteers share one inventory from their own phones, each with their own sign-in. Shared data is locked before it's sent.

## 2.1.0 (27 December 2026)

- Setup questions that build a pantry's inventory, targets and first bag.

## 2.0.0 (23 December 2026)

- One Log screen for deliveries, visits, counts and food that is thrown out. Lists can be typed, pasted, spoken or scanned.
- Several package dates for each item, bags, a layout for phones, dark mode, and working offline.

## 1.0.0 (17 December 2026)

- Items, stock coming in and going out, household visits, reports and backups.
