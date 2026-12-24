# Turning on team sharing

Sharing lets everyone at a pantry use one inventory from their own phones and computers. It is off until someone connects this copy of the tracker to a free Google Firebase project. One project serves every pantry that uses the site, and each pantry's data is separate and locked with its own key.

You need a Google account. The free Spark plan is enough for several small pantries, and it never asks for a card. If a daily limit is reached, sharing pauses until the next day and every phone keeps working on its own copy.

## 1. Create the project
1. Open the [Firebase console](https://console.firebase.google.com/) and create a project named `pantry-tracker`. People see this name in sign-in emails. Turn Google Analytics off.
2. **Database:** Databases & Storage → Firestore → Create database. Standard edition, ID `(default)`, the location nearest your pantries (it can't be changed later), **production mode**.
3. **Sign-in:** Security → Authentication → Sign-in method → enable **Email/Password**. Leave "Email link" off.
4. **Password length:** Authentication → Settings → Password policy → require at least 10 characters.
5. **App:** Project Overview → the web icon `</>` → name it `Pantry tracker` → leave Hosting unticked → Register. Copy `projectId` and `apiKey` from the `firebaseConfig` it shows.

Neither value is a secret. Google designs them to be public. What protects the data is the access rules in the next step.

## 2. Add the access rules
Firestore → Rules. Replace everything there with the contents of [`firestore.rules`](../firestore.rules), then Publish. Do this again whenever that file changes.

## 3. Connect the tracker
1. Put `projectId` and `apiKey` in `team-config.js`.
2. In `index.html`, change `connect-src 'none'` to:
   ```
   connect-src https://firestore.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com
   ```
   A unit test fails if these two don't match.
3. Raise the version (see the README), run the tests, and publish.

## 4. Approve a pantry
Only coordinators you approve can start sharing, so strangers can't use up your free storage.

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
