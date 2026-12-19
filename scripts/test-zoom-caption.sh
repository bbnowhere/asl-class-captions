#!/usr/bin/env bash
# Send one caption to a Zoom meeting through Zoom's third-party caption API.
#
# Usage:
#   scripts/test-zoom-caption.sh <token-url> <seq> "<text>"
#   scripts/test-zoom-caption.sh <seq> "<text>"   # token URL from $ZOOM_TOKEN_URL,
#                                                 # or asked for (keeps it out of history)
# Example:
#   scripts/test-zoom-caption.sh 1 "Hello class"
#   scripts/test-zoom-caption.sh 2 "Second caption"
#
# Get the token URL in Zoom (host only): Captions > Set up manual captioner >
# use a third-party CC service > Copy the API token.
# seq must be higher than any seq already sent with this token. Use small
# numbers (1, 2, 3) for tests, and get a fresh token for real class.
set -euo pipefail

if [[ $# -eq 3 ]]; then
  ZOOM_TOKEN_URL="$1"; shift
elif [[ $# -eq 2 ]]; then
  if [[ -z "${ZOOM_TOKEN_URL:-}" ]]; then
    read -rsp "Zoom API token URL: " ZOOM_TOKEN_URL; echo
  fi
else
  sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
  exit 2
fi
SEQ="$1"
TEXT="$2"

if ! [[ "$SEQ" =~ ^[0-9]+$ ]]; then
  echo "seq must be a whole number, got: $SEQ" >&2; exit 2
fi
if ! [[ "$ZOOM_TOKEN_URL" =~ ^https://[a-z0-9-]*wmcc\.zoom\.us/ ]]; then
  echo "Warning: that doesn't look like a Zoom token URL (expected https://wmcc.zoom.us/... or a regional host like us04wmcc.zoom.us)" >&2
fi
sep='&'; [[ "$ZOOM_TOKEN_URL" == *\?* ]] || sep='?'
URL="${ZOOM_TOKEN_URL}${sep}seq=${SEQ}&lang=en-US"

response=$(curl -sS -w '\n%{http_code}' -X POST "$URL" \
  -H "Content-Type: text/plain" \
  --data-binary "$TEXT")
status=${response##*$'\n'}
body=${response%$'\n'*}
[[ -n "$body" ]] && echo "$body"

echo "HTTP $status"
case "$status" in
  200) echo "OK: the caption should show in Zoom (participants need CC turned on)." ;;
  403) echo "403: turn OFF Zoom's automatic captions for this meeting, or get a fresh API token." ;;
  404) echo "404: token expired or meeting ended. Copy a fresh API token from Zoom." ;;
  400) echo "400: check seq (must be higher than any earlier one for this token) and the text." ;;
  *)   echo "Unexpected response. Is the meeting running and the token current?" ;;
esac
[[ "$status" == "200" ]]
