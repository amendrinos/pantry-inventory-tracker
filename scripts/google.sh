# What firebase-setup.sh and reset-two-step.sh share. Both read it once they are in the project's folder.
# shellcheck shell=bash

say() { printf '\n%s\n' "$*"; }
stop() { printf '\nStopped: %s\n' "$*" >&2; exit 1; }
settings() { node -p "globalThis.self = globalThis; require('./team-config.js'); PantryTeamConfig.$1"; }

command -v gcloud >/dev/null || stop "run this in Google Cloud Shell, at https://shell.cloud.google.com"
say "If Google asks you to authorize Cloud Shell, tap Authorize."
token="$(gcloud auth print-access-token)" || stop "Google didn't sign you in. Run this again and tap Authorize."
email="$(gcloud config get-value account 2>/dev/null | tr '[:upper:]' '[:lower:]')"
[[ "$email" == *@* ]] || stop "couldn't tell which Google account you're using."

# Calls Google directly for what the tools can't change. The sign-in token goes in through
# a pipe, so it never shows up in the list of running programs.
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
