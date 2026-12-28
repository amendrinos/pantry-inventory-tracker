# Turning on team sharing

Sharing lets everyone at a pantry use one inventory from their own phones and computers. The [live site](https://amendrinos.github.io/pantry-inventory-tracker/) is already connected. If you run your own copy, connect it to your own free Google Firebase project with these steps. One project serves every pantry that uses the site, and each pantry's data is separate and locked with its own key.

You need a Google account. The free Spark plan is enough for several small pantries, and it never asks for a card. If a daily limit is reached, sharing pauses until the next day and every phone keeps working on its own copy.

## 1. Create the project
Open the [Firebase console](https://console.firebase.google.com/) and create a project named `pantry-tracker`. People see this name in sign-in emails. Turn Google Analytics off.

## 2. Set it up
Open Cloud Shell, the `>_` icon at the top of the Firebase console, paste this, and press return. It works from a phone too.

```
git clone https://github.com/amendrinos/pantry-inventory-tracker; bash pantry-inventory-tracker/scripts/firebase-setup.sh
```

[The script](../scripts/firebase-setup.sh) creates the database, publishes the access rules, turns on email and password sign-in, asks for passwords of at least 10 characters, approves you as a coordinator, and prints `projectId` and `apiKey`. Neither value is a secret. Google designs them to be public. What protects the data is the access rules.

The database goes in Northern Virginia, which can't be changed later. For another place, edit `location` in `firebase.json` first. Run the script again whenever `firestore.rules` changes, after `git pull`.

<details>
<summary>Doing it by hand instead</summary>

1. **Database:** Databases & Storage → Firestore → Create database. Standard edition, ID `(default)`, the location nearest your pantries, **production mode**.
2. **Rules:** Firestore → Rules. Replace everything there with the contents of [`firestore.rules`](../firestore.rules), then Publish.
3. **Sign-in:** Security → Authentication → Sign-in method → enable **Email/Password**. Leave "Email link" off.
4. **Password length:** Authentication → Settings → Password policy → require at least 10 characters.
5. **App:** Project Overview → the web icon `</>` → name it `Pantry tracker` → leave Hosting unticked → Register. Copy `projectId` and `apiKey` from the `firebaseConfig` it shows.

</details>

## 3. Connect the tracker
1. Put `projectId` and `apiKey` in `team-config.js`.
2. In `index.html`, check that `connect-src` includes these (it does, unless you took them out):
   ```
   connect-src https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com
   ```
   A unit test fails if these two don't match.
3. Raise the version (see the README), run the tests, and publish.

## 4. Approve a pantry
Only coordinators you approve can start sharing, so strangers can't use up your free storage. The setup script already approved your own email, for testing.

Firestore → Data → Start collection (the first time) or open `approved` → Add document:
- Collection ID: `approved`
- Document ID: the coordinator's email, **in lowercase**
- No fields are needed.

The coordinator then opens **Share with your team** in the tracker, creates an account with that email, and invites everyone else. You don't approve volunteers. The coordinator does that by sending the invite link.

To stop a coordinator from starting another pantry, delete the document. It doesn't affect one already shared.

## What you can see, and what you're responsible for
- **You can see** the email address of each person with an account, and when each account made changes. Firebase shows these to the project's owner.
- **You can't see** the inventory, the history, or people's names. They are locked with a key that only the pantry's devices hold.
- **If someone asks you to delete their account,** they can do it under Share with your team → You → Leave, or you can delete it under Authentication → Users.
- **Protect the Google account that owns the project** with 2-step verification. Its owner can change the rules or delete everything.

## Limits of the free plan
50,000 reads and 20,000 writes a day, 1 GiB stored, 3,000 people signing in a day, 1,000 confirmation emails and 150 password resets a day (December 2026; see [Firestore](https://firebase.google.com/docs/firestore/quotas) and [Authentication](https://firebase.google.com/docs/auth/limits) limits).

A phone with the app open and in use checks about 5 times a minute, and each check costs about 2 reads. Ten phones in use for four hours is roughly 24,000 reads. Phones that sit idle check less often, and closed ones not at all.

A new device reads every change ever made by its pantry, once. At 50 saves a day that is about 18,000 reads after a year. Before a pantry gets that far, add a way to start from a recent summary instead (see TASKS.md).
