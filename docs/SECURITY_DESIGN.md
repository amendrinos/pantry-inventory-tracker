# Security design

How the tracker protects a pantry's records: what it defends against, how, how that was tested, and where it stops. This describes version 4.1 (December 2026).

**No security professional has reviewed it.** Claude, the AI that wrote the code, also attacked and tested it. Two more copies of Claude, which hadn't seen the reasoning, then tried to break it and found [five real problems](#what-the-reviews-found). Those are fixed. If you'd like to look for more, [start here](#check-it-yourself). To report a problem privately, see [SECURITY.md](../SECURITY.md).

- [The idea in one minute](#the-idea-in-one-minute)
- [What there is to protect](#what-there-is-to-protect)
- [Keys](#keys)
- [What happens when…](#what-happens-when)
- [Who may do what](#who-may-do-what)
- [The page itself](#the-page-itself)
- [Threat model](#threat-model)
- [What it can't protect against](#what-it-cant-protect-against)
- [What the reviews found](#what-the-reviews-found)
- [Standards used as a guide](#standards-used-as-a-guide)
- [How it was tested](#how-it-was-tested)
- [Check it yourself](#check-it-yourself)

## The idea in one minute

1. **Collect less.** There is no field for the name, address or anything else that identifies someone a pantry serves. A visit can hold the size of a household, and the note box asks for no personal information.
2. **Stay local.** Used alone, the tracker sends nothing. The inventory lives in the browser. The one exception is the optional assistant, which sends questions and what it looks up to Anthropic, once someone adds their own Claude key.
3. **Lock before sending.** When a team shares, the inventory, history and names are encrypted on the device first. Google stores the locked copy and doesn't have the key. Neither does whoever runs the site.
4. **Two separate walls.** Google's servers check who is asking before they hand anything over. If that wall failed, what came out would still be locked.
5. **People decide who gets in.** An invite link only lets someone ask. A coordinator sees their confirmed email, hears 12 digits from them, and decides.
6. **Assume something goes wrong.** A copied database is still locked. A stolen inbox is enough to sign in, but not to open the pantry. A coordinator's password isn't enough to change who has access, because Google also asks for a code from their phone. A lost phone is only as safe as its screen lock, until its sign-in is cancelled from another device.

## What there is to protect

| What | Why it matters |
|---|---|
| Inventory, history and notes | They show what is on the shelves, how busy the pantry is and when |
| Volunteers' names and email addresses | Personal information |
| Passwords and keys | They lead to everything above |
| That the numbers are right | A forged or deleted entry means food ordered or thrown out by mistake |

## Keys

Your password does two jobs, and is split so that neither half can be worked out from the other.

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
| A person's own keys | An ECDH key pair on P-256, made on the device. Online, the private half is stored only after AES-256-GCM locks it with the unlock key. In the browser it is kept as a key that can be used but not read out, not even by this app. It is readable only for the moment while a password is being checked or changed. |
| The pantry's key | 32 random bytes. Removing someone replaces it in the same step. When someone leaves on their own, it is replaced the next time a coordinator types their password. Each new key locks away the one before it, so whoever has the newest can still read the past. |
| The team's second secret | 32 random bytes, made when a pantry starts and handed to each person who is let in. It is never replaced, so everyone who was ever on the team knows it. Google doesn't. |
| Sealing the pantry's key to a person | A throwaway P-256 key pair agrees a secret with the person's public key. The team's second secret is mixed in through HKDF, along with both public keys and what the key is for. The result locks the pantry's key with AES-256-GCM. This follows the pre-shared key mode of HPKE ([RFC 9180](https://www.rfc-editor.org/rfc/rfc9180)), but isn't HPKE itself. |
| Vouching for a public key | Beside each sealed copy is the public key it was made for, locked with the pantry's key. Only someone on the team can make that. When the key changes, the app makes copies for those public keys and no others, whatever the storage says. |
| Invite link | The pantry's name and a code, 128 random bits each, after the `#`. Browsers don't send that part to any server. Google stores a fingerprint of the code. It also stores the code and its last day, locked with the pantry's key, so that coordinators can show the link again. The link holds no key to the inventory. |
| Check code | 12 digits worked out from the newcomer's public key, their account, the pantry and the code in the link, with 600,000 rounds of PBKDF2. The newcomer's device uses its own public key. The coordinator's uses the one the storage sent. The digits only match if nobody swapped it. Signal's safety numbers rest on the same idea. |
| A locked backup file | A JSON file with a `salt` (16 random bytes, written as 22 characters), the time it was made (`exportedAt`) and a `box`. The key: PBKDF2 with HMAC-SHA-256 on the file's own password, 600,000 rounds, 32 bytes, with the salt `pantry-inventory-tracker/v2/backup/` and the file's `salt`. Then HKDF-SHA-256 (salt `pantry-inventory-tracker/v2`, label `backup`) to an AES-256 key. The `box`, in base64url: a 12-byte nonce, the locked bytes and the 16-byte tag, with `pantry-inventory-tracker/v2/backup/` and `exportedAt` as additional data. Once open, a first byte of 1 means that the rest is packed with gzip, and what's left is the inventory as JSON. [A test](../tests/vault.test.js) opens one from this description alone, without the app. |
| Every lock | AES-256-GCM with a new random 96-bit nonce. What the piece is, and which pantry and key it belongs to, are part of the lock, so a piece that is moved or renamed no longer opens. For changes and names, so is the account that made them. |

All of it uses the browser's built-in cryptography (Web Crypto), through one file: [`vault.js`](../vault.js).

## What happens when…

**Someone makes an account.** The password must be at least 15 characters, not mostly the person's email, and not on [Have I Been Pwned's](https://haveibeenpwned.com/Passwords) list of leaked passwords. That check sends the first 5 characters of the password's SHA-1 fingerprint, and gets back hundreds of possible matches to compare on the device. The email address has to be confirmed before it is good for anything.

**They sign in on another device.** Google checks the sign-in code, and a code from an authenticator app if they use one. Their locked private key comes down, and the password opens it there. The app adds an entry to the access log.

**They open an invite link.** They can ask, and that's all. A link stops working after 7 days or when a coordinator cancels it.

**A coordinator lets them in.** The newcomer's screen shows the 12-digit check code. They read it out, face to face or on the phone, and the coordinator types it in. Only if it matches does the coordinator's device seal the pantry's keys to the newcomer's public key. The code from the invite link is mixed into the first thing it seals, so a newcomer's device accepts nothing from someone who doesn't have that code.

**Someone is removed.** In one step that can't half-happen: their access ends, the pantry gets a new key sealed to everyone who is left, the invite closes, and the log says who did it. Their device clears itself when it next connects.

**Someone forgets their password.** They get a link by email. It leads through a page of Google's to this site, where they type their address again and choose a new password, so Google never gets to see that one either. With two-step sign-in on, the link alone isn't enough: nothing changes without a code from the authenticator app.

A new password can't open the old private key. If they still have a device that was signed in, it hands the pantry over to their new key. If not, a coordinator has to let them in again. That is deliberate: getting into someone's email is enough to sign in as them, but not to read the pantry.

**Someone's password changes.** Their other devices stop getting anything within an hour, and hide the inventory until the new password is typed.

**Someone starts a pantry, or is made a coordinator.** They need two-step sign-in. Google notes in each sign-in whether there was a second step. Without one it refuses to let anyone start a pantry, make invites, let people in, remove them or turn sharing off. Until a new coordinator has set it up, or if they turn it off, Google treats them like a volunteer.

**A coordinator loses the phone with their codes.** Many authenticator apps keep a copy, and the key shown at set-up brings the codes back on any phone. Without either, the person who runs the site can help. They call the coordinator to be sure who is asking, then run [a script](SHARING_SETUP.md#if-someone-loses-their-authenticator-app) that turns the codes off and ends every sign-in of that account. That doesn't let the helper into the inventory, and the coordinator still needs their password.

**Someone saves a backup.** The app asks for a password to lock the file with, at least 15 characters, or makes one up. It is a password of its own, so that it also works without an account, and so that the pantry can still open the file when the person who saved it has left. The password isn't kept or sent anywhere, and nobody can reset it. A file without one takes a second press. A file that was changed, or a wrong password, opens nothing and leaves what's in the browser alone.

**A device isn't used.** A shared computer signs out and clears the inventory after 30 minutes without use, or the next time the page is opened if the browser was closed. Everywhere, the password is needed again after 30 days, and the inventory is hidden until then. Changing who has access also needs a password typed in the last 12 minutes. Google enforces both, at 30 days and 15 minutes.

## Who may do what

[`firestore.rules`](../firestore.rules) runs on Google's servers. A changed or fake copy of the app gets the same answers.

| | Stranger | Asked to join | Volunteer | Coordinator, signed in with two steps |
|---|---|---|---|---|
| Read the (locked) inventory and add changes | no | no | yes | yes |
| Edit or delete a change that was sent | no | no | no | no |
| Send a change from someone else's account | no | no | no | no |
| See anyone's email address | no | own | own | team |
| Make or cancel an invite link | no | no | no | yes |
| Let in, promote, remove | no | no | no | yes, with a password typed in the last 15 minutes |
| Read the access log | no | no | no | yes |
| Edit or delete a log entry | no | no | no | no |
| Start a pantry | no | no | no | only emails on a list kept by hand, and only with two steps |
| Look up who is on that list | no | own email | own email | own email |

A coordinator who signed in with only a password can do what a volunteer can, and no more.

Turning sharing off for good is the one way to delete. It needs a coordinator who just typed their password, it can't be taken back once it has begun, and it deletes everything.

**Volunteers are trusted with the numbers.** Anyone on the team can undo an entry or correct a count, because that is how mistakes get fixed. What they can't do is hide it. The history keeps an undone entry, crossed out, with who undid it. If an altered copy of the app changes stock without an entry, the history shows that too, with the account that did it.

**Only coordinators are offered to take food off hold.** That is a rule of the app and not of Google's, because the entries are locked and Google can't tell what one says. Someone on the team with an altered app could do it anyway. The history would show it, with their account.

**Dates are what people typed.** Google records which account sent a change, and when. The date beside an entry is the one its author chose, so that yesterday's delivery can be logged today.

## The page itself

Most ways to steal from a web app start with getting a script to run in it. These stand in the way:

| Protection | What it does |
|---|---|
| Text is only ever added as text | A name like `<img src=x onerror=…>` shows up as those characters. The code checker fails the build on 17 ways of turning text into code, and [a test](../tests/lint.test.js) makes sure that it does. |
| [Trusted Types](https://web.dev/articles/trusted-types) | The browser itself refuses those functions too, even if one slipped through. Chrome and Edge, Safari 26 and Firefox 148 or newer do this. |
| Content Security Policy | Scripts only from the site itself, none written into the page, no `eval`. Ordinary requests only to the listed addresses of Google, the leaked-password list and Anthropic. |
| No one else's code | No analytics, ads, fonts or scripts from elsewhere. Two libraries are kept in the repository. A test compares them with their known fingerprints, and known weaknesses in them are looked up every day. |
| The offline copy is checked | A script that ran on the page could put itself in place of the saved files and be back the next day. So each saved file is only used if its fingerprint (SHA-256) is the expected one, every time. |
| Can't be shown inside another site | `frame-ancestors 'none'` and `X-Frame-Options: DENY`, so another site can't lay buttons over it. |
| Its own address | Browsers keep each address's data apart. The old address was shared with every other project on the same GitHub account, so the tracker moved, and nobody can sign in at the old one. |
| Always encrypted | Browsers only open addresses ending in `.app` [over HTTPS](https://www.registry.google/domains/app/). |
| Everything else off | Microphone, location, USB, payments and 19 more are switched off. The camera is allowed, for barcodes, and so is copying to the clipboard. Barcode pictures stay on the device. A photo of a delivery goes to Anthropic if someone gives it to the assistant. |
| No cookies | Sign-in goes in a header that other sites can't make a browser send, so cross-site request forgery has nothing to use. |

The exact headers are in [`firebase.json`](../firebase.json).

## Threat model

| Someone who… | What stops them | Shown by |
|---|---|---|
| **finds the site and its public settings** and asks Google for the data | The access rules refuse everything without a confirmed email, a recent sign-in and a place on that pantry's team | [`rules.test.mjs`](../emulator/rules.test.mjs), [`rules-exact.test.mjs`](../emulator/rules-exact.test.mjs). Asking without a sign-in is also tried every day on the live project |
| **guesses passwords**, or tries leaked ones | 15 characters, the leaked-password check, Google's limits on tries, and two-step sign-in, which coordinators have to use | [`auth.test.js`](../tests/auth.test.js), [`team.test.mjs`](../emulator/team.test.mjs) |
| **wants to know who has an account** | Signing in and resetting a password give the same answer for an unknown email. Trying to create an account does still show whether that email is taken | [`auth.test.mjs`](../emulator/auth.test.mjs) |
| **gets hold of an invite link** | They can only ask. The coordinator sees their confirmed email, and expects a person to read out the code | `rules.test.mjs`, [`browser.test.mjs`](../emulator/browser.test.mjs) |
| **breaks into a volunteer's email** and signs in with a link, or sets a new password | Neither opens the old key, so the pantry stays closed until a coordinator lets them in | `team.test.mjs`, `browser.test.mjs` |
| **sends someone a link of their own**, so that the person ends up in the wrong account | Google only accepts a link together with the address it was sent to, and the page asks for that address instead of filling it in | `auth.test.mjs`, `browser.test.mjs` |
| **finds a backup file** | It is locked with its own password, unless whoever saved it chose not to | [`vault.test.js`](../tests/vault.test.js), [`storage.test.js`](../tests/storage.test.js), [`app.e2e.mjs`](../e2e/app.e2e.mjs) |
| **is on the team and means harm** | Volunteers can't see emails, manage people, or change or delete anything that was sent. They can make wrong entries and undo right ones, but each shows the account it came from, and a coordinator can put the numbers right | `rules.test.mjs`, `team.test.mjs` |
| **was removed** | Refused at once, and never given the new key, even if they get into a teammate's email | `rules.test.mjs`, `team.test.mjs` |
| **copies or controls the whole database**, Google included | They get locked data. Swapping someone's public key, inventing a pantry or bringing back an old key or invite is useless or gets noticed. Someone who was ever on the team could do more: see [the limits](#what-it-cant-protect-against) | `team.test.mjs`, where the test plays the attacker with full control of the storage |
| **gets a script into the page** | It should never run. If one did, it couldn't load more code, copy the private key out or stay in the offline copy, and ordinary ways of sending data out are refused. While it ran, it could do and read what the person can | [`app.e2e.mjs`](../e2e/app.e2e.mjs): 6 ways to run more code and 8 ways to send data out, each refused by a real browser |
| **tampers with the code or its tools** | Everything built in, or used to test and publish, is fixed by fingerprint. Updates wait a week, the app's code is scanned for weaknesses, and GitHub holds no key that can publish the site. Every day the site's files are compared byte for byte with the public code | [`release.test.js`](../tests/release.test.js), [`setup-script.test.js`](../tests/setup-script.test.js), [`live.yml`](../.github/workflows/live.yml) |

## What it can't protect against

**Devices and people**
- **An unlocked phone, or a device with malware.** It sees what its owner sees. The copy on a device isn't encrypted, so it is as safe as the device. Lost a phone? Change your password from another one, and the lost phone's sign-in stops within an hour. To cut it off at once, ask a coordinator to remove you and let you in again.
- **A device that stays offline.** It can't hear that its owner was removed or that its sign-in was cancelled, so it keeps showing what it had.
- **Someone you let in.** They can copy what they see before they are removed. Someone who leaves on their own still has the key until a coordinator next types their password, though Google refuses to give them anything new. Coordinators can let in anyone and remove anyone, so choose them with care.
- **Someone on the team who gets into a teammate's email.** They could take over that account as well as their own. The access log shows that the teammate set a new password. Removing them means removing both.
- **A stolen inbox with a live invite link in it.** The thief could reset the password and ask to join under a familiar email. The check code only helps if the coordinator hears it from the person. Never take it by email or text.
- **A coordinator's email being taken over.** Two-step sign-in keeps the thief out, with two gaps. When someone sets it up, Google sends them an email with a link that turns it off again, and doesn't say how long that link works. The app asks people to delete that email. And a coordinator who hasn't set it up yet has no second step, so the thief could set up their own. Either way they couldn't read the inventory, but could remove people or delete the online copy. Backups undo that.
- **Someone who sounds like a coordinator on the phone.** If the person who runs the site believes them, and turns that coordinator's codes off, one step is gone. They would still need the password or the email.
- **A confirmed address that nobody confirmed.** Some mail systems open every link to check it, and that can be enough to confirm an address. So "confirmed" is a hint, not proof. What counts is hearing the 12 digits from the person.

**Whoever controls the site or the storage**
- **Whoever controls the site.** The person who runs it could publish a version that steals passwords, and so could anyone who took over their Google account, or got a change into the code on GitHub before it was published. Google hosts the site, so it could too. The person who runs the site, and Google, can also take over any account with Google's own tools. That gives them what a coordinator's stolen email does. The daily comparison would show listed files that differ from the public code. It wouldn't show a bad change made in the code itself, a page that was added, or a site altered for one person only.
- **Someone who copies the database and tests passwords.** Each guess is slow, but one of today's fastest graphics cards still manages about 19,000 a second. That finds a well-known phrase quickly. Four random words would take it about 3,000 years.
- **Someone who controls the storage and has the invite link.** They could look for a key of their own with the same 12 digits. That would take the same graphics card about 20 months on average, and an invite can be answered for 14 days at most, so they would need dozens of them.
- **Someone who controls the storage and was once on the team.** They know the team's second secret, so they could trick the team's devices into using a key they know.
- **Changes being held back.** Whoever controls the storage could stop delivering new changes. Devices would look up to date without being so.
- **What Google can see:** email addresses, who manages whom, the access log, when each account made a change and how big it was, and the internet address it came from.

**The page**
- **A script that gets into the page anyway.** While the page is open it could do and read what the person can. It could also send that out by opening another page with the data in the address, by a direct connection like the ones video calls use (WebRTC), or by hiding it in a request to an address that is allowed. Today's browsers give a site no way to forbid the first two. That is why most of the work went into not letting one in.
- **A fake site.** A copy at another address could ask for a password. Check that the address is `foodpantrytracker.web.app`.

**The records**
- **Times made up by an altered app.** It can date its own changes up to 10 minutes ahead, or in the past. One that arrives more than a day after its date is shown with the day it was sent.
- **What the history doesn't keep.** Undone entries and changes without an entry are kept for the newest 500 of each. They aren't in backups or in the spreadsheet of the history, and they end when sharing does. For an item's details, the bags and the settings, only the latest version is kept, without who changed it.
- **Look-alike names.** Two people can't use the same name, and characters that don't show are removed. Letters from other alphabets that look the same aren't caught.
- **Backup files.** One that was saved without a password can be read by anyone who has it. So can the spreadsheets, which are made to be opened elsewhere. A locked one is as strong as its password, because someone who has the file can try as many as they like, up to about 19,000 a second. If that password is lost, nobody can open the file.

**Everything else**
- **Being kept busy.** The free plan has a daily limit, shared by every pantry. Someone determined could use it up, and sharing would pause until the next day. Every device keeps working on its own. A volunteer could also fill the access log with entries about their own devices, though they couldn't remove or change any.
- **A lost authenticator app.** Without its codes, that account can't sign in until the person who runs the site has turned them off, and they may not be around. So a pantry should have two coordinators, and keep the key from set-up on paper.
- **Quantum computers.** The way keys are exchanged (P-256) isn't safe against a future one.

## What the reviews found

Before release, two more copies of Claude read the code without being told how it was meant to work, and tried to break it. They found no way in for a stranger, a hostile file or a hostile link. They did find these, and showed each one by doing it:

| Problem | Now |
|---|---|
| Someone who was removed, and then got into a teammate's email, was handed the new key at the next change | Teammates vouch for each other's public keys, and a key that nobody vouched for gets nothing |
| A coordinator could begin to turn sharing off, delete single entries from the log, and carry on | Once begun it can't be taken back, and the pantry's record can't be made again |
| Someone who controlled the storage and had any old invite link got the keys the next time someone was approved | The check code, and a last day for each invite that the storage can't change |
| A volunteer could undo others' entries, or change stock with an altered app, without the history showing who | The history shows both, with the account |
| One change dated far in the future made everyone's counts wrong for good | Changes more than 10 minutes ahead of Google's clock are refused |

They also caught sentences in this document that promised too much. Those were corrected or moved to the limits above.

On December 30, 2026 ChatGPT, an AI made by another company, reviewed the published version 4.0.1. It used the app with sample data and read the code and the documents, but didn't attack it or run its tests. These of its 12 points were about security:

| Its point | Now |
|---|---|
| Two-step sign-in was only a must once one coordinator had turned it on | Every coordinator needs it from the start, and so does anyone who starts a pantry |
| Nothing said how a coordinator gets back in after losing the phone with their codes | [A script](SHARING_SETUP.md#if-someone-loses-their-authenticator-app) for the person who runs the site |
| Anyone who found a backup file could read it | Backups can be locked with a password, and saving one without takes a second press |
| The page linked to a document that wasn't on GitHub yet | Fixed by publishing from the main branch, and the daily check follows the page's links |
| The assistant should show what it sends, never store its key, and change nothing by itself | It already worked that way |
| Only the newest corrections are kept, and backups leave them out | Still true, and listed under [the limits](#what-it-cant-protect-against) |
| The way the encryption is put together is the project's own, and needs an outside reviewer | Still true. No person with that training has looked at it |

## Standards used as a guide

This is not a certification or an audit. It shows what was followed and where to look.

| Guidance | Here |
|---|---|
| [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b/authenticators), passwords | At least 15 characters, checked against leaked passwords, no rules about symbols, pasting and password managers allowed |
| [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) | PBKDF2-HMAC-SHA-256 with 600,000 rounds, before Google adds its own hashing |
| [OWASP on CSV injection](https://community.owasp.org/attacks/CSV_Injection) | A quote mark goes before every sign that could start a formula in an exported spreadsheet |
| [Firebase security checklist](https://firebase.google.com/support/guides/security-checklist) | Rules first, tested in the emulator, enumeration protection, limited API key |

| [OWASP Top 10:2025](https://top10.owasp.org/2025/0x00_2025-Introduction/) | Here |
|---|---|
| A01 Broken access control | Everything is refused unless a rule allows it, checked by Google. A test notices if any one condition is missing |
| A02 Security misconfiguration | Headers and Google's settings are in code, and set by a script that lists what took effect. The headers, the password rule, the key's limits and where links in emails may lead are checked daily |
| A03 Software supply chain failures | Versions and fingerprints for everything built in or used to test and publish, a week's wait for updates, a daily look for known weaknesses in the built-in libraries, code scanning, no install scripts, no outside code in the page |
| A04 Cryptographic failures | Encryption on the device with standard parts, a key that changes when someone leaves, and backups locked with a password |
| A05 Injection | Text is never read as code. Trusted Types and a strict policy back that up. Imported files are checked, and exported spreadsheet cells can't start a formula |
| A06 Insecure design | This document. Nothing that identifies the people served |
| A07 Authentication failures | Long passwords checked for leaks, two-step sign-in that coordinators can't do without, sign-ins that run out, the password again before changing access |
| A08 Software or data integrity failures | Changes can't be edited once sent, and altered ones don't open. Saved files are checked against their fingerprints, and the live site against the code |
| A09 Logging and alerting failures | A log of who gave and took access that nobody on the team can edit, and a history that keeps what was undone. A failed daily check shows on GitHub. There is no alert for a strange sign-in |
| A10 Mishandling of exceptional conditions | When something can't be checked, the answer is no: a refused key, an old key coming back or a leaked-password list that can't be reached all stop the action |

## How it was tested

On December 31, 2026 these all passed on version 4.1.1:

| What was tested | Tests |
| --- | --- |
| The access rules and Google's sign-in, attacked directly in Google's own emulators | 54 |
| Keys, approvals, changing the lock and the history, against the same emulators, with a storage service that lies and apps that have been altered | 72 |
| Sharing between real browsers | 25 |
| The rest of the app in a real browser, including its protections | 40 |
| The parts on their own: encryption, password checks, locked backups, the offline copy, the setup line, the sums | 268 |

**Removing the protections on purpose.** Tests that pass can still miss things. So a script takes each condition out of the access rules, one at a time, and runs the attack tests against the weakened rules. If none fails, that condition wasn't really tested. The first time, 126 of 234 went unnoticed. That led to simpler rules, and to tests that start from a request that is allowed and spoil exactly one thing. Now there are 229 conditions, and no removal goes unnoticed. A test fails for 226 of them. The other 3 are checked in two places on purpose, and a test fails when both are gone. GitHub repeats this on every change.

**Playing the attacker.** The sharing tests include a storage service that lies: it swaps public keys, brings back old ones, invents pantries and changes who wrote what. Others play a volunteer whose app has been altered to send anything it likes. One of them plays 1,500 runs of odd changes in different orders, and checks that no app stops and that every phone ends up the same. It was written after a last read-through of version 4.1 showed that two such changes together could have stopped everyone's app, which was fixed before that version went out.

**A scanner that isn't Claude.** GitHub's CodeQL reads all of the code after every merge and once a week, and what changes on every pull request, with its larger set of security checks. It has raised nothing about the site itself. Only the repository's owner can open its findings, so each scan says in its public log how many there are, and fails if one is in the site. In the tests it pointed at four lines. Three were rewritten. The fourth is meant to be that way: the script that weakens the access rules has to send them to the emulator, and it refuses to talk to any other computer.

**Not tested:** two-step sign-in, the script for a lost authenticator app and the emails on Google's real service (the tests use Google's emulators, and a stand-in for the parts they lack), Safari and Firefox, and anything nobody has thought of yet.

## Check it yourself

You need Node.js 22 or newer, and Java 25 for the emulator tests. Everything runs on your own computer with made-up data.

```bash
npm ci --ignore-scripts
npx playwright install chromium   # a browser for the tests that use one
npm run firebase          # Google's emulators, every part checked by its fingerprint
npm test                  # unit tests, including the locking code checked against Node's own cryptography
npm run test:cloud        # attacks on sign-in, sharing and the access rules
npm run test:mutations    # take away each access condition and see that a test notices (about 6 minutes)
npm run test:e2e          # planted scripts, framing, headers and a tampered offline copy, in a real browser
npm run check:live        # is the live site exactly this code?
```

Good places to start reading: [`firestore.rules`](../firestore.rules) (who may do what), [`vault.js`](../vault.js) (every key and lock) and [`team.js`](../team.js) (when each one is used).

The speeds above come from [a public benchmark](https://gist.github.com/Chick3nman/09bac0775e6393468c2925c1e1363d5c) of an RTX 5090: 11.16 million guesses a second at 999 rounds, which is about 18,600 at 600,000. A match for 12 digits takes 10¹² tries on average. Four words from a list of 7,776 have 3.7 × 10¹⁵ combinations, and half of them have to be tried on average.
