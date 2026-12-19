#!/usr/bin/env bash
# Linux: share one webcam between Zoom and the teacher panel.
#
# A USB webcam can usually be opened by only one app at a time, so Zoom shows
# no video while Chrome has it (or the reverse). This script copies the real
# webcam into a virtual camera ("Shared Webcam"), which any number of apps can
# open. Choose "Shared Webcam" in both Zoom and the panel.
#
# One-time setup (needs sudo):
#   sudo apt install v4l2loopback-dkms linux-headers-$(uname -r)
#   echo v4l2loopback | sudo tee /etc/modules-load.d/v4l2loopback.conf
#   echo 'options v4l2loopback video_nr=10 card_label="Shared Webcam" exclusive_caps=1' \
#     | sudo tee /etc/modprobe.d/v4l2loopback.conf
#   sudo modprobe v4l2loopback
#
# Then, before class (leave it running; Ctrl+C to stop):
#   scripts/linux-shared-camera.sh [real camera, default /dev/video0] [virtual camera, default /dev/video10]
#
# exclusive_caps=1 is what lets Chrome list the virtual camera.
set -euo pipefail

SOURCE="${1:-/dev/video0}"
SINK="${2:-/dev/video10}"
SIZE="${SIZE:-1280x720}"
FPS="${FPS:-30}"

if ! command -v ffmpeg >/dev/null; then
  echo "ffmpeg is missing: sudo apt install ffmpeg" >&2; exit 1
fi
if [[ ! -e "$SINK" ]]; then
  echo "No virtual camera at $SINK." >&2
  if grep -q '^v4l2loopback ' /proc/modules; then
    echo "v4l2loopback is loaded but not at $SINK. Check /etc/modprobe.d/v4l2loopback.conf (video_nr=10), then:" >&2
    echo "  sudo modprobe -r v4l2loopback && sudo modprobe v4l2loopback" >&2
  elif /usr/sbin/modinfo v4l2loopback >/dev/null 2>&1; then
    echo "The module is built but not loaded. Run: sudo modprobe v4l2loopback" >&2
  elif dpkg -s v4l2loopback-dkms >/dev/null 2>&1; then
    echo "v4l2loopback-dkms is installed but the module wasn't built, usually because the" >&2
    echo "kernel headers for $(uname -r) are missing. Run:" >&2
    echo "  sudo apt install linux-headers-$(uname -r)" >&2
    echo "  sudo dkms autoinstall && sudo modprobe v4l2loopback" >&2
  else
    echo "Do the one-time setup at the top of this script:" >&2
    sed -n '/^# One-time setup/,/^#   sudo modprobe/p' "$0" | sed 's/^# \{0,1\}//' >&2
  fi
  exit 1
fi
if [[ ! -e "$SOURCE" ]]; then
  echo "No webcam at $SOURCE. Webcams found:" >&2
  ls /dev/video* >&2 || true
  exit 1
fi

# The real webcam must be free: close Zoom's video and the panel first.
if command -v fuser >/dev/null && holders=$(fuser "$SOURCE" 2>/dev/null) && [[ -n "${holders// /}" ]]; then
  echo "$SOURCE is in use by:" >&2
  for pid in $holders; do echo "  $pid $(ps -o comm= -p "$pid" 2>/dev/null)" >&2; done
  echo "Stop video in Zoom and close the panel tab (or switch them to Shared Webcam), then run this again." >&2
  exit 1
fi

echo "Copying $SOURCE ($SIZE @ ${FPS} fps) to $SINK. Choose \"Shared Webcam\" in Zoom and in the panel."
echo "Leave this running during class. Ctrl+C stops it."
# MJPEG keeps USB bandwidth low at 720p; most webcams support it.
exec ffmpeg -hide_banner -loglevel warning \
  -f v4l2 -input_format mjpeg -video_size "$SIZE" -framerate "$FPS" -i "$SOURCE" \
  -vf format=yuv420p -f v4l2 "$SINK"
