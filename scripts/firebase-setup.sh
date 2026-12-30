#!/usr/bin/env bash
# Publishes the tracker at its own address and locks down the Google project behind
# it. Run it in Google Cloud Shell, where you are already signed in:
#
#   git clone https://github.com/amendrinos/pantry-inventory-tracker
#   bash pantry-inventory-tracker/scripts/firebase-setup.sh
#
# It deletes no data, turns on nothing that costs money, and is safe to run again. It does replace the
# project's access rules and sign-in settings, so use a project that has nothing else in it.
# Run it again after changing firestore.rules, firebase.json or the site itself.
# docs/SHARING_SETUP.md says what each step is for, and how to do it by hand.
# To set up another project than the one in team-config.js, add its ID to the end.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."
WAIT="${PANTRY_WAIT:-15}" # Seconds between tries. Google needs a moment to set up a new address.

say() { printf '\n%s\n' "$*"; }
stop() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
summary=""
left=0
ok() { summary+="  ✓ $1"$'\n'; }
todo() { summary+="  ✗ $1"$'\n'"${2:+    $2$'\n'}"; left=1; } # WHAT TO DO [WHAT GOOGLE SAID]

command -v gcloud >/dev/null || stop "run this in Google Cloud Shell, at https://shell.cloud.google.com"
version="$(node -p 'require("./package.json").version')"
site="$(node -p 'JSON.parse(fs.readFileSync("firebase.json")).hosting.site')"
home="https://$site.web.app"
settings() { node -p "globalThis.self = globalThis; require('./team-config.js'); PantryTeamConfig.$1"; }

say "If Google asks you to authorize Cloud Shell, tap Authorize."
token="$(gcloud auth print-access-token)" || stop "Google didn't sign you in. Run this again and tap Authorize."
email="$(gcloud config get-value account 2>/dev/null | tr '[:upper:]' '[:lower:]')"
[[ "$email" == *@* ]] || stop "couldn't tell which Google account you're using."

project="${1:-}"
if [[ -z "$project" ]]; then
  project="$(gcloud projects describe "$(settings projectId)" --format='value(projectId)' 2>/dev/null || true)"
fi
if [[ -z "$project" ]]; then
  found="$(gcloud projects list --filter='name:pantry* OR projectId:pantry*' --format='value(projectId)')" \
    || stop "couldn't list your projects. The message above says why."
  [[ -n "$found" ]] || stop "$email has no project with a name starting with pantry. Create pantry-tracker at https://console.firebase.google.com first."
  [[ "$(wc -l <<<"$found")" -eq 1 ]] || stop "more than one project matches. Run this again with one of these IDs at the end:
$found"
  project="$found"
fi
say "Setting up $project as $email. This takes a few minutes."

# The tool that was tested with this version. The fingerprint of every part is in tools/firebase, so npm refuses
# a part that somebody tampered with. If it can't be fetched, or can't sign in, the tool that Google keeps on
# this computer will do.
say "Fetching the publishing tool. This takes about a minute."
cli=(tools/firebase/node_modules/.bin/firebase)
if ! npm ci --ignore-scripts --no-audit --no-fund --prefix tools/firebase || ! "${cli[@]}" apps:list WEB --project "$project" >/dev/null; then
  installed="$(firebase --version 2>/dev/null | tail -n 1 || true)"
  [[ "$installed" =~ ^[0-9]+\. && "$(printf '15.10.0\n%s\n' "$installed" | sort -V | head -n 1)" == "15.10.0" ]] \
    || stop "couldn't fetch the publishing tool. Try again in a few minutes. If it happens again, send Claude a picture of this."
  say "That didn't work, so this uses the one that Google installed here, version $installed."
  cli=(firebase)
fi

# Calls Google directly for settings that the tools can't change. The sign-in token
# goes in through a pipe, so it never shows up in the list of running programs.
# If Google refuses, the reason is shown and kept in `said`.
google() { # METHOD ADDRESS [BODY]
  local answer
  said=""
  if answer="$(curl -sS --fail-with-body -X "$1" "$2" ${3:+--data "$3"} -H "Content-Type: application/json" \
    -H "X-Goog-User-Project: $project" -H @- <<<"Authorization: Bearer $token")"; then
    printf '%s' "$answer"
  else
    said="$(node -e 'let t = fs.readFileSync(0, "utf8"); try { t = JSON.parse(t).error.message } catch {} console.log("Google said: " + (t.replace(/\s+/g, " ").trim() || "nothing"))' <<<"$answer")"
    printf '%s\n' "$said" >&2
    return 1
  fi
}

say "1 of 6: database, access rules and sign-in"
"${cli[@]}" deploy --only firestore:rules,auth --project "$project" --non-interactive \
  || stop "Firebase refused that step. The message above says why. On a brand new project, waiting a minute and running this again often fixes it."
ok "The access rules are in place"

app="$("${cli[@]}" apps:list WEB --project "$project" --json | node -pe 'JSON.parse(fs.readFileSync(0)).result[0].appId')" \
  || stop "couldn't find the web app."
values="$("${cli[@]}" apps:sdkconfig WEB "$app" --project "$project" --json)" || stop "couldn't read the web app's settings."
value() { node -pe "JSON.parse(fs.readFileSync(0)).result.sdkConfig.$1" <<<"$values"; }
key="$(value apiKey)"
if [[ "$(value projectId) $key" != "$(settings projectId) $(settings apiKey)" ]]; then
  stop "this copy of the tracker is connected to another project. To connect it to yours, put these two values in team-config.js,
choose your own address as docs/SHARING_SETUP.md explains, and run this again. Neither value is a secret.

projectId: $(value projectId)
apiKey: $key"
fi

say "2 of 6: publishing version $version at $home"
"${cli[@]}" hosting:sites:list --project "$project" --json >/tmp/pantry-sites.$$ || stop "couldn't read which addresses this project has. The message above says why."
if ! node -e 'const s = JSON.parse(fs.readFileSync(process.argv[1])).result.sites; process.exit(s.some((x) => x.name.endsWith("/sites/" + process.argv[2])) ? 0 : 1)' "/tmp/pantry-sites.$$" "$site"; then
  "${cli[@]}" hosting:sites:create "$site" --project "$project" --non-interactive \
    || stop "Google wouldn't give out the address $home. If the message above says that the name is taken or reserved, a new name has to be chosen. Send Claude a picture of this."
fi
rm -f "/tmp/pantry-sites.$$"
published=""
for try in 1 2 3 4; do
  "${cli[@]}" deploy --only hosting --project "$project" --non-interactive && published=1 && break
  [[ "$try" -eq 4 ]] || { say "The new address isn't ready yet. Trying again in $WAIT seconds."; sleep "$WAIT"; }
done
[[ -n "$published" ]] || stop "couldn't publish the site. The message above says why. Waiting a few minutes and running this again often fixes it."

say "3 of 6: sign-in settings"
config="https://identitytoolkit.googleapis.com/admin/v2/projects/$project/config"
# Where links in emails lead first: a page of Google's that belongs to this project alone. It uses the site's key too.
page="$project.firebaseapp.com"
# Each one is tried even if another is refused. What counts is what Google says afterwards.
declare -A refused
change() { google PATCH "$config?updateMask=$1" "$2" >/dev/null || refused[$1]="$said"; }
# A forgotten password is reset through a link that signs in, on this site, and then a new one is chosen here.
change signIn.email '{"signIn":{"email":{"enabled":true,"passwordRequired":false}}}'
change authorizedDomains "{\"authorizedDomains\":[\"$site.web.app\",\"$page\"]}"
change emailPrivacyConfig '{"emailPrivacyConfig":{"enableImprovedEmailPrivacy":true}}'
# The app sends a 43-character code made from the password, never the password itself, so nothing shorter has a reason to arrive.
change passwordPolicyConfig '{"passwordPolicyConfig":{"passwordPolicyEnforcementState":"ENFORCE","passwordPolicyVersions":[{"customStrengthOptions":{"minPasswordLength":30}}]}}'
change mfa '{"mfa":{"providerConfigs":[{"state":"ENABLED","totpProviderConfig":{"adjacentIntervals":1}}]}}'
# Links in emails could skip Google's page. Google doesn't allow that for every project, and everything works without it.
google PATCH "$config?updateMask=notification.sendEmail.callbackUri" "{\"notification\":{\"sendEmail\":{\"callbackUri\":\"$home/\"}}}" >/dev/null 2>&1 || true
now="$(google GET "$config")" || now="{}"
is() { # WHAT IS TRUE OF GOOGLE'S LAST ANSWER, c [WHAT IT SHOULD BE, want]
  node -e 'const c = JSON.parse(fs.readFileSync(0)); let yes; try { yes = Function("c", "want", "return " + process.argv[1])(c, process.argv[2]) } catch {} process.exit(yes ? 0 : 1)' "$1" "${2:-}" <<<"$now"
}
console="https://console.firebase.google.com/project/$project/authentication"
if is 'c.signIn.email.enabled && !c.signIn.email.passwordRequired'; then ok "A forgotten password can be reset by email"
else todo "Resetting a forgotten password: open $console/providers, then Email/Password, and turn on Email link" "${refused[signIn.email]:-}"; fi
if is 'c.notification.sendEmail.callbackUri === want' "$home/"; then ok "Links in emails open your site"
else ok "Links in emails open a page of Google's first, and that leads to your site"; fi
if is 'c.authorizedDomains.join() === want' "$site.web.app,$page"; then ok "They can't lead anywhere else"
else todo "Links to this site only: open $console/settings, then Authorized domains, and keep only $site.web.app and $page" "${refused[authorizedDomains]:-}"; fi
if is 'c.emailPrivacyConfig.enableImprovedEmailPrivacy'; then ok "Signing in doesn't reveal who has an account"
else todo "Hiding who has an account: open $console/settings, then User actions, and turn on Email enumeration protection" "${refused[emailPrivacyConfig]:-}"; fi
if is 'c.passwordPolicyConfig.passwordPolicyEnforcementState === "ENFORCE" && c.passwordPolicyConfig.passwordPolicyVersions[0].customStrengthOptions.minPasswordLength === 30'; then ok "Google refuses any password this site didn't scramble first"
else todo "Password length: open $console/settings, then Password policy, and require 30 characters" "${refused[passwordPolicyConfig]:-}"; fi
if is 'c.mfa.providerConfigs.some((p) => p.totpProviderConfig && p.state === "ENABLED")'; then ok "Two-step sign-in is available"
else todo "Two-step sign-in: open $console/settings, tap Upgrade (it's free), then paste the same line here again" "${refused[mfa]:-}"; fi

say "4 of 6: approving $email to start a pantry"
google PATCH "https://firestore.googleapis.com/v1/projects/$project/databases/(default)/documents/approved/$email" '{"fields":{}}' >/dev/null \
  && ok "$email can start a pantry" || todo "Approving $email: paste the same line here again. If it stays like this, docs/SHARING_SETUP.md says how to do it by hand" "$said"

say "5 of 6: protecting the database from being deleted by accident"
google PATCH "https://firestore.googleapis.com/v1/projects/$project/databases/(default)?updateMask=deleteProtectionState" '{"deleteProtectionState":"DELETE_PROTECTION_ENABLED"}' >/dev/null \
  && ok "The database can't be deleted by accident" || todo "Protecting the database from being deleted: paste the same line here again" "$said"

say "6 of 6: tying the site's key to this site"
# The key isn't a secret, and this isn't what protects the data. It keeps other websites from using it, and it opens no other service.
limits="$(node -p 'const [site, page] = process.argv.slice(1); JSON.stringify({
  browserKeyRestrictions: { allowedReferrers: [site, site + "/*", page, page + "/*"] },
  apiTargets: ["identitytoolkit", "securetoken", "firestore"].map((s) => ({ service: s + ".googleapis.com" })),
})' "$site.web.app" "$page")"
tied=""
said=""
if gcloud services enable apikeys.googleapis.com --project "$project" --quiet \
  && name="$(gcloud services api-keys lookup "$key" --project "$project" --format='value(name)')" && [[ -n "$name" ]] \
  && google PATCH "https://apikeys.googleapis.com/v2/$name?updateMask=restrictions&checkExistingUsage=SKIP" "{\"restrictions\":$limits}" >/dev/null; then
  # Google answers before it is done. What counts is what the key says afterwards.
  for try in 1 2 3 4; do
    now="$(google GET "https://apikeys.googleapis.com/v2/$name")" || now="{}"
    if is '[c.restrictions, JSON.parse(want)].map((r) => [...r.browserKeyRestrictions.allowedReferrers, ...r.apiTargets.map((t) => t.service)].sort().join()).every((x, i, all) => x === all[0])' "$limits"; then tied=1; break; fi
    [[ "$try" -eq 4 ]] || sleep "$WAIT"
  done
fi
if [[ -n "$tied" ]]; then ok "Other websites can't use this site's key"
else todo "Tying the key to this site: paste the same line here again. The site works without it" "$said"; fi

say "Checking $home"
live=""
for try in 1 2 3 4 5 6 7 8; do
  page="$(curl -fsS -D - "$home/" 2>/dev/null || true)"
  if grep -qi "^content-security-policy: default-src 'none'" <<<"$page" && grep -qF "?v=$version" <<<"$page"; then live=1; break; fi
  [[ "$try" -eq 8 ]] || sleep "$WAIT"
done
if [[ -n "$live" ]]; then ok "Version $version is live, with its protections on"
else todo "Opening the site: it was published, but version $version isn't showing yet. Open $home in a few minutes."; fi

printf '\n%s\n\n%s\n' "$home" "$summary"
if [[ "$left" -eq 0 ]]; then echo "All set. Send Claude a picture of this list."
else echo "Almost there. Do what is marked ✗, then send Claude a picture of this list."; fi
