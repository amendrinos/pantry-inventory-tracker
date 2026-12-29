# Publishing the site and turning on sharing

This puts the tracker at its own web address and lets everyone at a pantry use one inventory from their own phones and computers. The [live site](https://foodpantrytracker.web.app/) is already set up this way. To run your own copy, use your own free Google Firebase project and these steps. One project serves every pantry that uses the site. Each pantry's data is separate and locked with its own key.

You need a Google account. The free Spark plan is enough for several small pantries, and it never asks for a card. If a daily limit is reached, sharing pauses until the next day and every phone keeps working on its own copy.

## 1. Create the project
Open the [Firebase console](https://console.firebase.google.com/) and create a project named `pantry-tracker`. People see this name in emails from the site. Turn Google Analytics off.

**Running your own copy?** Fork this repository first, and choose an address: up to 30 letters, numbers and hyphens, and nobody else can be using it. Replace `foodpantrytracker` with it in `firebase.json`, `team-config.js`, `index.html`, `.well-known/security.txt` and `README.md`. A unit test fails if one is left out. The first run of the script gives you the `projectId` and `apiKey` to put in `team-config.js`.

## 2. Allow two-step sign-in
In the console, open **Authentication → Settings** and tap **Upgrade** under "Firebase Authentication with Identity Platform". It is free up to 3,000 people a day on the Spark plan. Without it everything works except two-step sign-in.

## 3. Run the script
Open Cloud Shell, the `>_` icon at the top of the Firebase console, paste this, and press return. It works from a phone too.

```
rm -rf pantry-tracker-publish; git clone --depth 1 https://github.com/amendrinos/pantry-inventory-tracker pantry-tracker-publish; bash pantry-tracker-publish/scripts/firebase-setup.sh
```

[The script](../scripts/firebase-setup.sh) takes about three minutes and ends with a list of what is done. It deletes nothing, turns on nothing that costs money, and is safe to run again. If something is marked ✗, the list says what to tap.

Run it again to publish a new version, or after changing `firestore.rules` or `firebase.json`.

| It sets | So that |
|---|---|
| The database and its access rules | Only the right people get anything, whatever app they use |
| The site at its own address, with its headers | Browsers keep its data apart from other sites and enforce its limits |
| Links in emails open your site | A new password is stretched and split on the device, as it should be |
| Sign-in for this one address only | Links from Google can't lead anywhere else |
| Hiding who has an account | Signing in and resetting a password don't reveal whether an email has one |
| At least 30 characters for what the app sends as a password | The app always sends a 43-character code made from the real one. Anything shorter didn't come from it |
| Codes from an authenticator app | Coordinators can turn on two-step sign-in |
| Your own email on the approved list | You can start a pantry |
| Protection against deleting the database | One wrong tap can't erase it |
| The site's key limited to this site and three services | The key can't be used for anything else on your account |

The database goes in Northern Virginia, which can't be changed later. For another place, edit `location` in `firebase.json` first.

## 4. Approve a pantry
Only coordinators you approve can start sharing, so strangers can't use up your free storage. The script already approved your own email.

Firestore → Data → open `approved` → Add document:
- Document ID: the coordinator's email, **in lowercase**
- No fields are needed.

The coordinator then taps **Sign in** in the tracker, creates an account with that email, confirms it from the email they get, and invites everyone else. You don't approve volunteers. The coordinator does.

To stop a coordinator from starting another pantry, delete the document. It doesn't affect one already shared.

## 5. Protect what protects it
- **Your Google account** can publish the site, change the rules and delete everything. Turn on [2-Step Verification](https://myaccount.google.com/signinoptions/two-step-verification).
- **Your GitHub account** holds the code that gets published. Turn on [two-factor authentication](https://github.com/settings/security).
- **On GitHub,** open Settings → Advanced Security and turn on **Private vulnerability reporting**, so that people can tell you about a problem without telling everyone.
- **Read what changed** before you publish a new version.

## What you can see, and what you're responsible for
- **You can see** the email address of each person with an account, who manages whom, and when each account made changes.
- **You can't see** the inventory, the history, or people's names. They are locked with a key that only the pantry's own people have.
- **You can't reset** someone's access. If they forget their password and have no signed-in device left, a coordinator lets them in again.
- **If someone wants their account deleted,** they can do it themselves at the bottom of the Team screen, or you can under Authentication → Users.
- **If a coordinator loses their authenticator app,** another coordinator can let them in with a different email. To use the same one, delete the old account first, under Authentication → Users.

## Limits of the free plan
50,000 reads and 20,000 writes a day, 1 GiB stored, 3,000 people signing in a day, 1,000 confirmation emails and 150 password resets a day, and 360 MB of downloads a day from the site (December 2026; see the limits for [Firestore](https://firebase.google.com/docs/firestore/quotas), [Authentication](https://firebase.google.com/docs/auth/limits) and [Hosting](https://firebase.google.com/docs/hosting/usage-quotas-pricing)).

A phone with the app open and in use checks about 5 times a minute, and each check costs about 2 reads. Ten phones in use for four hours is roughly 24,000 reads. Phones that sit idle check less often, and closed ones not at all.

A new device reads every change ever made by its pantry, once. At 50 saves a day that is about 18,000 reads after a year. Before a pantry gets that far, add a way to start from a recent summary instead (see TASKS.md).
