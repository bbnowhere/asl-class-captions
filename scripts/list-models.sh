#!/usr/bin/env bash
# List the sign recognition models your Sign-Speak key can use, and check for
# iris.5.glance (final) and iris.5.glimpse (interim).
#
# Usage: scripts/list-models.sh
# The secret key is read from $SIGN_SPEAK_SECRET_KEY, or asked for without echo.
# This calls Sign-Speak directly; it does not use the backend.
set -euo pipefail

if [[ -z "${SIGN_SPEAK_SECRET_KEY:-}" ]]; then
  read -rsp "Sign-Speak secret key (s8k_sk_...): " SIGN_SPEAK_SECRET_KEY; echo
fi

response=$(curl -sS -w '\n%{http_code}' "https://api.sign-speak.com/v1/models?modality=slr" \
  -H "Authorization: Bearer ${SIGN_SPEAK_SECRET_KEY}")
status=${response##*$'\n'}
body=${response%$'\n'*}

echo "HTTP $status"
if command -v jq >/dev/null; then
  jq -r '.data[]? | "\(.id)\tstatus=\(.status)\trealtime=\(.realtime)\tfps=\(.fps)"' <<<"$body" || echo "$body"
else
  echo "$body"
fi
echo
for model in iris.5.glance iris.5.glimpse; do
  if grep -q "\"$model" <<<"$body"; then echo "found:   $model"; else echo "MISSING: $model"; fi
done
echo
echo "Sign activity detection isn't listed as a model. To check it, run:"
echo "  scripts/test-client-secret.sh '{\"sign_activity_detection\":true}'"
echo "403 beta_required there means the preview isn't enabled for your key."
