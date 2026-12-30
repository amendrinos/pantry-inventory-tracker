# Publishing the site and turning on sharing

This puts the tracker at its own web address and lets everyone at a pantry use one inventory from their own phones and computers. The [live site](https://foodpantrytracker.web.app/) is already set up this way. To run your own copy, use your own free Google Firebase project and these steps. One project serves every pantry that uses the site. Each pantry's data is separate and locked with its own key.

You need a Google account. The free Spark plan is enough for several small pantries, and it never asks for a card. If a daily limit is reached, sharing pauses until the next day and every phone keeps working on its own copy.

## 1. Create the project
Open the [Firebase console](https://console.firebase.google.com/) and create a project named `pantry-tracker`. Turn Google Analytics off. Then open **Project settings → General** and set the **Public-facing name** to what people know the site by. Google [shows it in the emails](https://support.google.com/firebase/answer/9137752) it sends them.

**Running your own copy?** Fork this repository first, and choose an address: up to 30 letters, numbers and hyphens, and nobody else can be using it. Replace `foodpantrytracker` with it in `firebase.json`, `team-config.js`, `index.html`, `.well-known/security.txt` and `README.md`. A unit test fails if one is left out. The first run of the script gives you the `projectId` and `apiKey` to put in `team-config.js`.

## 2. Allow two-step sign-in
In the console, open **Authentication → Settings** and tap **Upgrade** under "Firebase Authentication with Identity Platform". It is free up to 3,000 people a day on the Spark plan. Without it everything works except two-step sign-in.

## 3. Run the script
Open Cloud Shell, the `>_` icon at the top of the Firebase console, paste this, and press return. It works from a phone too.

```
rm -rf pantry-tracker-publish; git clone --depth 1 https://github.com/amendrinos/pantry-inventory-tracker pantry-tracker-publish; bash pantry-tracker-publish/scripts/firebase-setup.sh
```

[The script](../scripts/firebase-setup.sh) takes a few minutes and ends with a list of what is done. If something is marked ✗, the list says what to tap. It deletes no data, turns on nothing that costs money, and is safe to run again. It does replace the project's access rules and sign-in settings, so use a project that has nothing else in it.

It publishes with the exact version of Google's tool that the tracker was tested with. If any part of that isn't the expected one, it uses the copy that Google keeps in Cloud Shell instead.

Run it again to publish a new version, or after changing `firestore.rules` or `firebase.json`.

| It sets | So that |
|---|---|
| The database and its access rules | Only the right people get anything, whatever app they use |
| The site at its own address, with its headers | Browsers keep its data apart from other sites and enforce its limits |
| Links that sign in | A forgotten password is replaced on your site, where it is stretched and split on the device, and not on a page of Google's |
| This address, and your project's own page at Google, as the only ones that links in emails may lead to | Nobody can use your project to send people to a fake site |
| Hiding who has an account | Signing in and resetting a password don't reveal whether an email has one |
| At least 30 characters for what the app sends as a password | The app always sends a 43-character code made from the real one. Anything shorter didn't come from it |
| Codes from an authenticator app | Coordinators can turn on two-step sign-in |
| Your own email on the approved list | You can start a pantry |
| Protection against deleting the database | One wrong tap can't erase it |
| The site's key limited to those same two addresses and three services | Other websites can't use it, and it opens no other Google service |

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
- **On GitHub,** open the repository's **Settings**. Under "Security and quality", tap **Advanced Security**, and next to "Private vulnerability reporting" tap **Enable**. Then people can tell you about a problem without telling everyone.
- **Read what changed** before you publish a new version. Whatever is in the code at that moment goes live.

## What you can see, and what you're responsible for
- **You can see** the email address of each person with an account, who manages whom, the log of who was given access, and when each account made changes.
- **You can't see** the inventory, the history, or people's names. They are locked with a key that only the pantry's own people have. You could only get at them by publishing a changed version of the site. That is why the code is public, and why the site's files are compared with it every day.
- **You can't reset** someone's access. If they forget their password and have no signed-in device left, a coordinator lets them in again.
- **If someone wants their account deleted,** they can do it themselves at the bottom of the Team screen, or you can under Authentication → Users.
- **If a coordinator loses their authenticator app,** another coordinator can let them in with a different email. To use the same one, delete the old account first, under Authentication → Users.

## Limits of the free plan
50,000 reads and 20,000 writes a day, 1 GiB stored, 3,000 people signing in a day, 1,000 confirmation emails a day, and 360 MB of downloads a day from the site (December 2026; see the limits for [Firestore](https://firebase.google.com/docs/firestore/quotas), [Authentication](https://firebase.google.com/docs/auth/limits) and [Hosting](https://firebase.google.com/docs/hosting/usage-quotas-pricing)).

For forgotten passwords Google sends 5 links a day that open your site. When those are used up, the site asks for its other kind, of which there are 150 a day. That link has to be copied and pasted into the page, and the page says so.

A phone with the app open and in use checks about 5 times a minute, and each check costs about 2 reads. Ten phones in use for four hours is roughly 24,000 reads. Phones that sit idle check less often, and closed ones not at all.

A new device reads every change ever made by its pantry, once. At 50 saves a day that is about 18,000 reads after a year. Before a pantry gets that far, add a way to start from a recent summary instead (see TASKS.md).
