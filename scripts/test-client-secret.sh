#!/usr/bin/env bash
# Mint one Sign-Speak client secret through the deployed backend.
#
# Usage:
#   scripts/test-client-secret.sh ['<options json>']
#   (asks for the Worker URL unless BACKEND_URL is set, e.g.
#    export BACKEND_URL=https://asl-class-captions.<you>.workers.dev)
# Examples:
#   scripts/test-client-secret.sh
#   scripts/test-client-secret.sh '{"sign_activity_detection":true}'
#
# The app token is read from $APP_TOKEN, or asked for without echo so it stays
# out of shell history. Minting does not start recognition; the secret just
# expires unused.
set -euo pipefail

if [[ -z "${BACKEND_URL:-}" ]]; then
  read -rp "Worker URL (printed by wrangler deploy, https://...workers.dev): " BACKEND_URL
fi
if [[ -z "${APP_TOKEN:-}" ]]; then
  read -rsp "App token: " APP_TOKEN; echo
fi
DEFAULT_OPTIONS="{}"
OPTIONS="${1:-$DEFAULT_OPTIONS}"

response=$(curl -sS -w '\n%{http_code}' -X POST "${BACKEND_URL%/}/client-secret" \
  -H "Content-Type: application/json" \
  -H "X-App-Token: ${APP_TOKEN}" \
  --data "$OPTIONS")
status=${response##*$'\n'}
body=${response%$'\n'*}

echo "HTTP $status"
echo "$body"
echo
if [[ "$status" == "201" || "$status" == "200" ]] && grep -q '"s8k_cs_' <<<"$body"; then
  echo "OK: got an s8k_cs_ client secret."
else
  echo "FAILED. Common causes: 401 invalid_app_token (wrong APP_TOKEN), 403 beta_required,"
  echo "400 invalid_model, 402 insufficient_credits. Run scripts/list-models.sh to check your key."
  exit 1
fi
