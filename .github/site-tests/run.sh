#!/bin/bash
# Browser tests for the writings site, against a local stand-in for GitHub
# Pages (pages_sim.py), a fake GitHub API and a fake raw-file host.
#
# Needs node, npm, python3, openssl and a Chromium (CHROMIUM=/path/to/chrome,
# default /opt/pw-browsers/chromium). The redirect site is expected next to
# this repository as penpaper0878.github.io (or set REDIRECT_SITE).
#
#   .github/site-tests/run.sh            all suites
#   .github/site-tests/run.sh redirect   one suite
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
export SITE_TESTS_WORK=${SITE_TESTS_WORK:-${TMPDIR:-/tmp}/writings-site-tests}
export SIM_STATE="$SITE_TESTS_WORK/state.json"
REDIRECT_SITE=${REDIRECT_SITE:-$(dirname "$ROOT")/penpaper0878.github.io}
mkdir -p "$SITE_TESTS_WORK/deployed"

if [ ! -d "$SITE_TESTS_WORK/node_modules/playwright-core" ]; then
  (cd "$SITE_TESTS_WORK" && npm init -y >/dev/null && npm install --silent playwright-core)
fi
export NODE_PATH="$SITE_TESTS_WORK/node_modules"

# The site is tested under its real name over HTTPS, with a throwaway certificate.
if [ ! -f "$SITE_TESTS_WORK/cert.pem" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 30 -subj "/CN=penpaper0878.github.io" \
    -addext "subjectAltName=DNS:penpaper0878.github.io" \
    -keyout "$SITE_TESTS_WORK/key.pem" -out "$SITE_TESTS_WORK/cert.pem" 2>/dev/null
fi

echo '{}' > "$SIM_STATE"
python3 "$HERE/pages_sim.py" 8840 "$SITE_TESTS_WORK/deployed" "$REDIRECT_SITE" &
plain=$!
python3 "$HERE/pages_sim.py" 8443 "$SITE_TESTS_WORK/deployed" "$REDIRECT_SITE" \
  "$SITE_TESTS_WORK/cert.pem" "$SITE_TESTS_WORK/key.pem" &
tls=$!
trap 'kill $plain $tls 2>/dev/null' EXIT
sleep 1

status=0
for suite in "${@:-problem1 publishing photo-burst home-mix redirect}"; do
  for name in $suite; do
    echo "=== $name"
    node "$HERE/$name.js" || status=1
  done
done
exit $status
