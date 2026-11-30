#!/usr/bin/env bash
set -eu
TEST_DIR="$(cd "$(dirname "$0")" && pwd)"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
cd "$TMP_DIR"
ffmpeg -hide_banner -loglevel error -f lavfi -i sine=frequency=440:duration=1 -codec:a libmp3lame sample.mp3
ffmpeg -hide_banner -loglevel error -f lavfi -i sine=frequency=660:duration=20 -codec:a libmp3lame -b:a 128k radio.mp3
unshare -Urn bash -eu -c '
  ip link set lo up multicast on
  ip addr add 192.168.207.9/24 dev lo
  ip route add 224.0.0.0/4 dev lo src 192.168.207.9
  # Without WAYLAND_DISPLAY the engine draws on Xvfb, not on the desktop, and
  # without a session bus no notification reaches the desktop either.
  env -u WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS=unix:path=/nonexistent xvfb-run -a node "$1/integration.cjs"
' -- "$TEST_DIR"
for received in embedded-received.mp3 radio-received.mp3; do
ffmpeg -v error -i "$received" -f s16le - | python3 -c '
from array import array
from sys import stdin
audio=array("h",stdin.buffer.read())
assert len(audio)>44100 and max(audio)>1000, "Brak zdekodowanego sygnału"
print("Potwierdzono sygnał audio w odebranym strumieniu.")
'
done
