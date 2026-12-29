# Security design

How the tracker protects a pantry's records: what it defends against, how, how that was tested, and where it stops. This describes version 4.0 (December 2026).

**It has not had an independent security review.** The project designed, attacked and tested it itself. If you'd like to check it, [start here](#check-it-yourself). To report a problem privately, see [SECURITY.md](../SECURITY.md).

- [The idea in one minute](#the-idea-in-one-minute)
- [What there is to protect](#what-there-is-to-protect)
- [Keys](#keys)
- [What happens when…](#what-happens-when)
- [Who may do what](#who-may-do-what)
- [The page itself](#the-page-itself)
- [Threat model](#threat-model)
- [What it can't protect against](#what-it-cant-protect-against)
- [Standards used as a guide](#standards-used-as-a-guide)
- [How it was tested](#how-it-was-tested)
- [Check it yourself](#check-it-yourself)

## The idea in one minute

1. **Collect less.** There is no field for anything about the people a pantry serves, so that can't leak.
2. **Stay local.** Used alone, the tracker sends nothing. The inventory lives in the browser.
3. **Lock before sending.** When a team shares, everything is encrypted on the device first. Google stores the locked copy and doesn't have the key. Neither does whoever runs the site.
4. **Two separate walls.** Google's servers check who is asking before they hand anything over. If that wall failed, what came out would still be locked.
5. **Access is given by people.** An invite link only lets someone ask. A coordinator sees their confirmed email and decides.
6. **Assume something goes wrong.** A lost phone, a guessed password, a stolen inbox, a copied database and a planted script each run into something else that still holds.

## What there is to protect

| What | Why it matters |
|---|---|
| Inventory, history and notes | They show what is on the shelves, how busy the pantry is and when |
| Volunteers' names and email addresses | Personal information |
| Passwords and keys | They lead to everything above |
| That the numbers are right | A forged or deleted entry means food ordered or thrown out by mistake |

## Keys

Your password does two jobs, and is split so that neither job gives away the other.

```mermaid
flowchart TD
  P["Your password: typed, never sent or saved"] -->|"stretched 600,000 times"| S["Two unrelated halves"]
  S --> L["Sign-in code: all that Google gets"]
  S --> U["Unlock key: stays on your device"]
  U -->|opens| K["Your own private key"]
  K -->|"opens your sealed copy of"| N["The pantry's key"]
  N -->|"locks and unlocks"| D["Inventory, history and names"]
```

| Step | Exactly |
|---|---|
| Password to two halves | PBKDF2 with HMAC-SHA-256, 600,000 rounds, 32 bytes. The salt is `pantry-inventory-tracker/v2/password/` and the email in lowercase. HKDF-SHA-256 then gives the sign-in code (label `login`, 32 bytes) and an AES-256 key (label `unlock`). |
| A person's own keys | An ECDH key pair on P-256, made on the device. Online, the private half is stored only after AES-256-GCM locks it with the unlock key. In the browser it is kept as a key that can be used but not read out, not even by this app. |
| The pantry's key | 32 random bytes. It is replaced, and its number goes up, whenever someone leaves or is removed. Each new key locks away the one before it, so whoever has the newest can still read the past. |
| Sealing the pantry's key to a person | A throwaway P-256 key pair agrees a secret with the person's public key. A second secret that only the team has is mixed in through HKDF, along with both public keys and what the key is for. The result locks the pantry's key with AES-256-GCM. This follows the pre-shared key mode of HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)), but isn't HPKE itself. |
| Invite link | The pantry's name and a code, 128 random bits each, after the `#`. Browsers don't send that part to any server. Google stores a fingerprint of the code, and the code itself locked with the pantry's key so that coordinators can show the link again. The link holds no key to the inventory. |
| Every lock | AES-256-GCM with a new random 96-bit nonce. What the piece is, which pantry and key it belongs to and who made it are part of the lock, so a piece that is moved, renamed or credited to someone else no longer opens. |

All of it uses the browser's built-in cryptography (Web Crypto), through one file: [`vault.js`](../vault.js).

## What happens when…

**Someone makes an account.** The password must be at least 15 characters, not mostly the person's email, and not on [Have I Been Pwned's](https://haveibeenpwned.com/Passwords) list of leaked passwords. That check sends the first 5 characters of the password's SHA-1 fingerprint, and gets back hundreds of possible matches to compare on the device. The email address has to be confirmed before it is good for anything.

**They sign in on another device.** Google checks the sign-in code, and a code from an authenticator app if they use one. Their locked private key comes down, and the password opens it there. An entry goes in the access log.

**They open an invite link.** They can ask, and that's all. Links stop working after 7 days or when a coordinator cancels them.

**A coordinator lets them in.** The coordinator's device seals the pantry's key to the new person's public key. The code from the invite link is mixed into the first thing it seals. Google never saw that code, so it couldn't have swapped in a public key of its own.

**Someone is removed.** In one step that can't half-happen: their access ends, the pantry gets a new key sealed to everyone who is left, the invite closes, and the log says who did it. Their device clears itself when it next connects.

**Someone forgets their password.** A new password can't open the old private key. If they still have a device that was signed in, it hands the pantry over to their new key. If not, a coordinator has to let them in again. That is deliberate: getting into someone's email is enough to reset their password, but not to read the pantry.

**A coordinator turns on two-step sign-in.** From then on Google refuses to let any coordinator of that pantry manage people without it. It can't be switched off again for the pantry.

**A device isn't used.** On a shared computer, the tracker signs out after 30 minutes without use, or when the browser is closed. Everywhere, the password is needed again after 30 days, and before changing who has access if it was typed more than 12 minutes ago. Google enforces both (30 days and 15 minutes).

## Who may do what

[`firestore.rules`](../firestore.rules) runs on Google's servers. A changed or fake copy of the app gets the same answers.

| | Stranger | Asked to join | Volunteer | Coordinator |
|---|---|---|---|---|
| Read the (locked) inventory and add changes | no | no | yes | yes |
| Edit or delete a past change | no | no | no | no |
| Add a change in someone else's name, or back-date one | no | no | no | no |
| See anyone's email address | no | own | own | team |
| Make or cancel an invite link | no | no | no | yes |
| Let in, promote, remove | no | no | no | yes, with a password typed in the last 15 minutes |
| Read the access log | no | no | no | yes |
| Change or delete a log entry | no | no | no | no |
| Start a pantry | no | no | no | only emails on a list kept by hand |

Turning sharing off for good is the one way to delete. It needs a coordinator who just typed their password, and it deletes everything.

## The page itself

Most ways to steal from a web app start with getting a script to run in it. These stand in the way:

| Protection | What it does |
|---|---|
| Text is only ever added as text | A name like `<img src=x onerror=…>` shows up as those characters. The linter fails the build if anyone uses the unsafe functions. |
| [Trusted Types](https://web.dev/articles/trusted-types) | The browser itself refuses those functions too, even if one slipped through. |
| Content Security Policy | Scripts only from the site itself, none written into the page, no `eval`. Connections only to the listed addresses of Google, the leaked-password list and Anthropic, each used only for its feature. Everything not listed is refused. |
| No one else's code | No analytics, ads, fonts or scripts from elsewhere. Two libraries are kept in the repository, and a test compares them with their known fingerprints. |
| Can't be shown inside another site | `frame-ancestors 'none'` and `X-Frame-Options: DENY`, so another site can't lay buttons over it. |
| Its own address | Browsers keep each address's data apart. The old address was shared with every other project on the same GitHub account, so the tracker moved, and nobody can sign in at the old one. |
| Always encrypted | Browsers are told to use only HTTPS (HSTS). |
| Everything else off | Microphone, location, USB, payments and 19 more are switched off. Only the camera is allowed, for barcodes, and pictures stay on the device. |
| No cookies | Sign-in goes in a header that other sites can't make a browser send, so cross-site request forgery has nothing to use. |

The exact headers are in [`firebase.json`](../firebase.json).

## Threat model

| Someone who… | What stops them | Shown by |
|---|---|---|
| **finds the site and its public settings** and asks Google for the data | The access rules refuse everything without a confirmed email, a recent sign-in and a place on that pantry's team | [`rules.test.mjs`](../emulator/rules.test.mjs), [`rules-exact.test.mjs`](../emulator/rules-exact.test.mjs), and every day on the live project |
| **guesses passwords**, or tries leaked ones | 15 characters, the leaked-password check, Google's limits on tries, and two-step sign-in | [`auth.test.js`](../tests/auth.test.js), [`team.test.mjs`](../emulator/team.test.mjs) |
| **wants to know who has an account** | Signing in and resetting a password give the same answer for an unknown email. Trying to create an account does still show whether that email is taken | [`auth.test.mjs`](../emulator/auth.test.mjs) |
| **gets hold of an invite link** | They can only ask, with a confirmed email that the coordinator sees | `rules.test.mjs`, [`browser.test.mjs`](../emulator/browser.test.mjs) |
| **breaks into a volunteer's email** and resets the password | The new password doesn't open the old key, so the pantry stays closed until a coordinator lets them in | `team.test.mjs` |
| **is on the team and means harm** | Volunteers can't see emails, manage people, or alter anything already logged. What they add carries their name, checked by Google and by every device, and can be undone | `rules.test.mjs`, `team.test.mjs` |
| **was removed** | Refused at once, and never gets the new key | `rules.test.mjs`, `team.test.mjs` |
| **copies or controls the whole database**, Google included | They get locked data. Swapping someone's public key, inventing a pantry, putting an old key back or crediting a change to someone else is either useless or noticed | `team.test.mjs`, where the test plays the attacker with full control of the storage |
| **gets a script into the page** | It should never run. If one did, it couldn't load more code or copy the private key out, and the usual ways of sending data out are refused. It isn't airtight: see [the limits](#what-it-cant-protect-against) | [`app.e2e.mjs`](../e2e/app.e2e.mjs): 6 ways to run more code and 8 ways to send data out, each refused by a real browser |
| **tampers with the code or its tools** | Versions are fixed by fingerprint, updates wait a week, every change is scanned, and GitHub holds no key that can publish the site. Every day the live site is compared byte for byte with the public code | [`release.test.js`](../tests/release.test.js), [`live.yml`](../.github/workflows/live.yml) |

## What it can't protect against

- **An unlocked phone, or a device with malware.** It sees what its owner sees. Lost a phone? Change your password from another device, which signs out the rest.
- **Someone you let in.** They can copy what they see before they are removed. Coordinators can let in anyone and remove anyone, so choose them with care.
- **Whoever controls the site.** The person who runs it could publish a version that steals passwords, and so could anyone who took over their Google account, or got a change into the code on GitHub before it was published. Google hosts the site, so it could too. The daily comparison would show a site that differs from the public code. It wouldn't show a bad change made in the code itself, or a site altered for one person only.
- **A script that gets into the page anyway.** While the page is open it could do and read what the person can. It could also send that out by opening another page with the data in the address, which browsers give a site no way to forbid, or by hiding it in a request to an address that is allowed. That is why most of the work went into not letting one in.
- **A stolen inbox with a live invite link in it.** The thief could reset the password and ask to join again under a familiar email. A coordinator who wasn't expecting it should call the person before saying yes.
- **A coordinator's email being taken over, without two-step sign-in.** The thief still couldn't read the inventory. But they could remove people or delete the online copy. Two-step sign-in stops this, and backups undo it.
- **Someone who was once on the team and also controls the storage.** Together those two could trick the team's devices into using a key they know.
- **Changes being held back.** Whoever controls the storage could stop delivering new changes. Devices would look up to date without being so.
- **What Google can see:** email addresses, who manages whom, when each account made a change and how big it was, and the internet address it came from.
- **A fake site.** A copy at another address could ask for a password. Check that the address is `foodpantrytracker.web.app`.
- **Being kept busy.** The free plan has a daily limit, shared by every pantry. Someone determined could use it up, and sharing would pause until the next day. Every device keeps working on its own. A volunteer could also fill the access log with entries about their own devices, though they couldn't remove or change any.
- **A lost authenticator app.** Without its codes, that account can't sign in. Another coordinator can let the person back in with a different email, so a pantry should have two coordinators.
- **Backup files.** They aren't encrypted, so that a pantry can always open its own. Keep them somewhere private.
- **Quantum computers.** The way keys are exchanged (P-256) isn't safe against a future one.

## Standards used as a guide

This is not a certification or an audit. It shows what was followed and where to look.

| Guidance | Here |
|---|---|
| [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators), passwords | At least 15 characters, checked against leaked passwords, no rules about symbols, pasting and password managers allowed |
| [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) | PBKDF2-HMAC-SHA-256 with 600,000 rounds, before Google adds its own hashing |
| [Firebase security checklist](https://firebase.google.com/support/guides/security-checklist) | Rules first, tested in the emulator, enumeration protection, limited API key |

| [OWASP Top 10:2025](https://top10.owasp.org/2025/0x00_2025-Introduction/) | Here |
|---|---|
| A01 Broken access control | Everything is refused unless a rule allows it, checked by Google. Each condition is proven to matter |
| A02 Security misconfiguration | Headers and Google's settings are in code, set by a script and checked daily |
| A03 Software supply chain failures | Pinned versions and fingerprints, a week's wait for updates, code scanning, no install scripts, no outside code in the page |
| A04 Cryptographic failures | Encryption on the device with standard parts, and a key that changes when someone leaves |
| A05 Injection | Text is never read as code. Trusted Types and a strict policy back that up. Imported files are checked, and exported spreadsheet cells can't start a formula |
| A06 Insecure design | This document. No data about the people served |
| A07 Authentication failures | Long passwords checked for leaks, two-step sign-in, sign-ins that run out, the password again before changing access |
| A08 Software or data integrity failures | Changes can't be edited, and altered ones don't open. The live site is compared with the code |
| A09 Logging and alerting failures | A log of who gave and took access that nobody can edit. A failed daily check shows on GitHub. There is no alert for a strange sign-in |
| A10 Mishandling of exceptional conditions | When something can't be checked, the answer is no: a refused key, an old key coming back or a leaked-password list that can't be reached all stop the action |

## How it was tested

TESTNUMBERS

**Removing the protections on purpose.** Tests that pass can still miss things. So a script takes each condition out of the access rules, one at a time, and runs the attack tests against the weakened rules. If none fails, that condition wasn't really tested. The first time, 126 of 234 went unnoticed. That led to simpler rules, and to tests that start from a request that is allowed and spoil exactly one thing. MUTATIONNUMBERS GitHub repeats this on every change.

**Playing the attacker.** The sharing tests include a storage service that lies: it swaps public keys, brings back old ones, invents pantries and changes who wrote what.

**Not tested:** two-step sign-in against Google's real service before release (the tests use a stand-in), Safari and Firefox, and anything nobody has thought of yet.

## Check it yourself

You need Node.js 22, and Java 21 for the emulator tests. Everything runs on your own computer with made-up data.

```bash
npm ci --ignore-scripts
npm test                  # unit tests, including the locking code checked against Node's own cryptography
npm run test:cloud        # attacks on sign-in, sharing and the access rules, in Google's emulators
npm run test:mutations    # take away each access condition and see that a test notices (about 5 minutes)
npm run test:e2e          # planted scripts, framing and headers, in a real browser
npm run check:live        # is the live site exactly this code?
```

Good places to start reading: [`firestore.rules`](../firestore.rules) (who may do what), [`vault.js`](../vault.js) (every key and lock) and [`team.js`](../team.js) (when each one is used).
