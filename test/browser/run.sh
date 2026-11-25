#!/bin/sh
# Browser checks for the review page and the extension: npm run test:browser (needs uv; Playwright's Chromium).
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
node "$root/scripts/build-web.mjs" >/dev/null && node "$root/scripts/build-extension.mjs" --test >/dev/null && node "$root/scripts/build-office.mjs" --host https://addin.test >/dev/null
cp "$root/dist/review.html" "$here/host.html" "$work/" && cp "$here/chat.html" "$work/"
cd "$work"
python3 -m http.server 4189 --bind 127.0.0.1 >/dev/null 2>&1 & a=$!
python3 -m http.server 4190 --bind 127.0.0.1 >/dev/null 2>&1 & b=$!
python3 -m http.server 4192 --bind 127.0.0.1 >/dev/null 2>&1 & c=$!
trap 'kill $a $b $c' EXIT
sleep 1
echo "== review page"; uv run -q --with playwright python "$here/review.py" "$work"
echo "== extension";   uv run -q --with playwright python "$here/extension.py" "$root/dist/extension" "$work"
echo "== Word add-in (office.js stand-in)"; uv run -q --with playwright python "$here/office.py" "$root/dist/office" "$here/office-stub.js" "$here/fixture.docx"
echo "== gateway review page"; uv run -q --with playwright python "$here/review-admin.py" "$root"
