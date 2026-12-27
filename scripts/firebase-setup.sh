#!/usr/bin/env bash
# Sets up the Firebase project behind team sharing. Run it in Google Cloud Shell,
# where you are already signed in, after creating a project named "pantry-tracker":
#
#   git clone https://github.com/amendrinos/pantry-inventory-tracker
#   bash pantry-inventory-tracker/scripts/firebase-setup.sh
#
# It creates the database, publishes firestore.rules, turns on email and password
# sign-in, approves you as a coordinator, and prints the two values the tracker
# needs. It deletes nothing, turns on nothing that costs money, and is safe to run
# again. The settings it applies are in firebase.json. To use a project whose name
# doesn't start with "pantry", add its project ID to the end.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
CLI_VERSION="15.40.0" # Used when the installed Firebase tool is too old to set up sign-in.

say() { printf '\n%s\n' "$*"; }
stop() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }

command -v gcloud >/dev/null || stop "run this in Google Cloud Shell, at https://shell.cloud.google.com"

say "If Google asks you to authorize Cloud Shell, tap Authorize."
token="$(gcloud auth print-access-token)" || stop "Google didn't sign you in. Run this again and tap Authorize."
email="$(gcloud config get-value account 2>/dev/null | tr '[:upper:]' '[:lower:]')"
[[ "$email" == *@* ]] || stop "couldn't tell which Google account you're using."

project="${1:-}"
if [[ -z "$project" ]]; then
  found="$(gcloud projects list --filter='name:pantry* OR projectId:pantry*' --format='value(projectId)')" \
    || stop "couldn't list your projects. The message above says why."
  [[ -n "$found" ]] || stop "$email has no project with a name starting with pantry. Create pantry-tracker at https://console.firebase.google.com first."
  [[ "$(wc -l <<<"$found")" -eq 1 ]] || stop "more than one project matches. Run this again with one of these IDs at the end:
$found"
  project="$found"
fi
say "Setting up $project as $email. This takes a minute or two."

installed="$(firebase --version 2>/dev/null | tail -n 1 || true)"
if [[ "$installed" =~ ^[0-9]+\. && "$(printf '15.10.0\n%s\n' "$installed" | sort -V | head -n 1)" == "15.10.0" ]]; then
  cli=(firebase)
else
  say "Fetching a newer Firebase tool. This takes about a minute."
  cli=(npx --yes "firebase-tools@$CLI_VERSION")
fi

say "1 of 4: database, access rules and sign-in"
"${cli[@]}" deploy --only firestore:rules,auth --project "$project" --non-interactive \
  || stop "Firebase refused that step. The message above says why. On a brand new project, waiting a minute and running this again often fixes it."

# Calls Google directly for the two settings the Firebase tool can't change.
google() {
  curl -fsS -o /dev/null -X PATCH "$1" -d "$2" -H "Content-Type: application/json" \
    -H "X-Goog-User-Project: $project" -H @- <<<"Authorization: Bearer $token"
}

say "2 of 4: passwords need at least 10 characters"
google "https://identitytoolkit.googleapis.com/admin/v2/projects/$project/config?updateMask=passwordPolicyConfig" \
  '{"passwordPolicyConfig":{"passwordPolicyEnforcementState":"ENFORCE","passwordPolicyVersions":[{"customStrengthOptions":{"minPasswordLength":10}}]}}' \
  && echo "Done." \
  || echo "Not set. The tracker still asks for 10 characters. You can set it later in Authentication, Settings, Password policy."

say "3 of 4: approving $email to start a pantry"
google "https://firestore.googleapis.com/v1/projects/$project/databases/(default)/documents/approved/$email" '{"fields":{}}' \
  || stop "couldn't add you to the approved list."
echo "Done."

say "4 of 4: reading the two values the tracker needs"
app="$("${cli[@]}" apps:list WEB --project "$project" --json | node -pe 'JSON.parse(fs.readFileSync(0)).result[0].appId')" \
  || stop "couldn't find the web app."
"${cli[@]}" apps:sdkconfig WEB "$app" --project "$project" --json | node -e '
  const { projectId, apiKey } = JSON.parse(fs.readFileSync(0)).result.sdkConfig;
  if (!projectId || !apiKey) process.exit(1);
  console.log(`
All set. Copy these two lines and send them to Claude.
They are safe to share. Google makes them public.

projectId: ${projectId}
apiKey: ${apiKey}
`);' || stop "couldn't read the web app's settings."
