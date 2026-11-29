#!/bin/bash
# Starts Salon.app on a Mac and checks that the engine opens Salon's panel
# with the bridge extension. Leaves a screenshot in $2.
set -euo pipefail
app=$(cd "$1" && pwd)
shot=${2:-salon-macos.png}
home=$(mktemp -d)
codesign --verify --strict --verbose=2 "$app"
SALON_HOME="$home" "$app/Contents/MacOS/Salon" > "$home/salon.log" 2>&1 &
salon=$!
trap 'kill $salon 2>/dev/null || true; pkill -f -- "--user-data-dir=$home" || true' EXIT
engine=""
for _ in $(seq 90); do
  engine=$(ps -axww -o args= | grep -F -- "--user-data-dir=$home/engine" | grep -F -- "--app=" | grep -v grep | head -1 || true)
  [ -n "$engine" ] && break
  kill -0 $salon 2>/dev/null || { cat "$home/salon.log"; echo "Salon exited"; exit 1; }
  sleep 1
done
[ -n "$engine" ] || { cat "$home/salon.log"; echo "The engine did not start"; exit 1; }
echo "$engine" | grep -Fq -- "--load-extension=$app/Contents/Resources/bridge" || { echo "Wrong bridge path: $engine"; exit 1; }
address=$(echo "$engine" | grep -o -- '--app=[^ ]*' | cut -d= -f2-)
curl -fsS "$address" | grep -q '<title>Salon' || { echo "The panel did not answer at $address"; exit 1; }
sleep 20
kill -0 $salon 2>/dev/null || { cat "$home/salon.log"; echo "Salon exited early"; exit 1; }
screencapture -x "$shot" || true
ls "$home"
cat "$home/salon.log"
echo "Salon.app started the engine at $address"
