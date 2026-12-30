# Security policy

## Reporting a problem
Please report it privately with [**Report a vulnerability**](https://github.com/amendrinos/pantry-inventory-tracker/security/advisories/new) on GitHub, not in a public issue. Say what you found, how to repeat it and what someone could do with it.

One person runs this project, so please allow up to a week for an answer. If the problem is real, it will be fixed first and then described publicly, with credit to you if you want it.

## What counts
- The live site, https://foodpantrytracker.web.app, and the code in this repository.
- Anything that lets someone read or change a pantry's data, sign in as someone else, stay on a team after being removed, or run their own code in the page.
- Anything that [the security design](docs/SECURITY_DESIGN.md) says is prevented but isn't.

The design also lists [what it can't protect against](docs/SECURITY_DESIGN.md#what-it-cant-protect-against). Ideas for shortening that list are welcome too.

## Testing safely
Use your own accounts and made-up data. Better still, run it on your own computer, where nothing you do can affect anyone:

```bash
npm ci --ignore-scripts
npx playwright install chromium
npm run firebase          # Google's emulators. They need Java 25
npm run test:cloud        # the whole sign-in and sharing system, attacked
```

Please don't try to use up the live site's daily limits, guess other people's passwords, or send email through it.

## Versions
Only the live version gets fixes. It updates itself in the browser.
