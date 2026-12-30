#!/usr/bin/env bash
# For someone who lost the phone with their authenticator app. It turns two-step sign-in off for one account,
# so that they can sign in with their password and set it up again. Run it in Google Cloud Shell, where you are
# signed in as the owner of the Google project:
#
#   bash pantry-tracker-publish/scripts/reset-two-step.sh
#
# Make sure first that it's really them who is asking. It shows what it found, and changes nothing until you type
# the email address a second time. It doesn't show you the inventory, and it can't change anyone's password.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
source scripts/google.sh
project="$(settings projectId)"
accounts="https://identitytoolkit.googleapis.com/v1/projects/$project/accounts"

ask() { # Prints what somebody typed, as Google keeps email addresses.
  local typed=""
  read -r typed || true
  printf '%s' "$typed" | tr -d '[:space:]' | tr '[:upper:]' '[:lower:]'
}
look() { # Sets `id` to the account's own number, `steps` to how many second steps it has, and `since` to the day of the first.
  local answer
  answer="$(google POST "$accounts:lookup" "$(node -p 'JSON.stringify({ email: [process.argv[1]] })' -- "$who")")" || return 1
  read -r id steps since <<<"$(node -e 'const u = (JSON.parse(fs.readFileSync(0)).users || []).find((x) => x.email === process.argv[1]);
    const factors = u?.mfaInfo || [];
    const day = new Date(factors[0]?.enrolledAt || NaN);
    if (u) console.log(u.localId, factors.length, isNaN(day) ? "an unknown day" : day.toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" }))' -- "$who" <<<"$answer")"
}

say "Who lost their authenticator app? Type the email address they sign in with, and press Enter."
who="$(ask)"
[[ "$who" == *@* ]] || stop "that isn't an email address. Nothing was changed."
look || stop "couldn't look up that account. The message above says why."
[[ -n "$id" ]] || stop "Nobody has an account with $who. Nothing was changed."
[[ "$steps" -gt 0 ]] || stop "$who doesn't use two-step sign-in. If they can't sign in, they need \"Forgot your password?\" on the site."

say "$who has used two-step sign-in since $since."
say "Someone who knows their password could be the one asking you for this. Call them on a number you already
had, or see them in person. An email or a text message isn't enough.

To turn it off, type the email address again and press Enter. To stop, just press Enter."
again="$(ask)"
if [[ -z "$again" ]]; then say "Nothing was changed."; exit 0; fi
[[ "$again" == "$who" ]] || stop "that isn't the same address. Nothing was changed."

# An empty list of second steps, and no sign-in from before this moment counts any more. The lost phone may still have one.
google POST "$accounts:update" "$(node -p 'JSON.stringify({ localId: process.argv[1], mfa: {}, validSince: Math.floor(Date.now() / 1000) })' -- "$id")" >/dev/null \
  || stop "Google refused. The message above says why. Nothing was changed."
look && [[ "$steps" == 0 ]] \
  || stop "Google didn't turn it off: two-step sign-in is still on for $who. Try again in a few minutes."

say "  ✓ Two-step sign-in is off for $who
  ✓ Every device they were signed in on, the lost one too, asks for their password now

Tell them to sign in with their password on the Team screen and set up two-step sign-in again, straight away.
Until they have, the password is all that protects the account. If the lost phone could be opened by someone
else, they should change the password there too."
