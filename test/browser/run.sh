#!/bin/sh
# Browser checks for the review page and the extension: npm run test:browser (needs uv; Playwright's Chromium; Firefox).
set -e
here=$(cd "$(dirname "$0")" && pwd); root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
AGENT_OBF_EMBED_ORIGINS=http://127.0.0.1:4189 node "$root/scripts/build-web.mjs" >/dev/null && node "$root/scripts/build-extension.mjs" --test >/dev/null && node "$root/scripts/build-extension.mjs" --firefox --test >/dev/null && node "$root/scripts/build-office.mjs" >/dev/null
cp "$root/dist/review.html" "$here/host.html" "$work/" && cp "$here/chat.html" "$work/"
model="${AGENT_OBF_MODELS:-$HOME/.cache/agent-obf/models}/knowledgator/gliner-pii-base-v1.0/onnx/model_quint8.onnx"
[ -f "$model" ] && ln -s "$model" "$work/model.onnx"
cd "$work"
python3 -m http.server 4189 --bind 127.0.0.1 >/dev/null 2>&1 & a=$!
python3 -m http.server 4190 --bind 127.0.0.1 >/dev/null 2>&1 & b=$!
python3 -m http.server 4192 --bind 127.0.0.1 >/dev/null 2>&1 & c=$!
trap 'kill $a $b $c' EXIT
sleep 1
echo "== review page"; uv run -q --with playwright python "$here/review.py" "$work"
echo "== agent-obf review"; uv run -q --with playwright python "$here/review-local.py" "$root" "$work"
echo "== extension";   uv run -q --with playwright python "$here/extension.py" "$root/dist/extension" "$work"
if command -v firefox >/dev/null || [ -d /Applications/Firefox.app ]; then echo "== extension in Firefox"; SE_AVOID_STATS=true uv run -q --with selenium python "$here/firefox.py" "$root/dist/extension-firefox" "$work"
else echo "== extension in Firefox: skipped (Firefox is not installed)"; fi
echo "== Word add-in (office.js stand-in)"; uv run -q --with playwright python "$here/office.py" "$root/dist/office" "$here/office-stub.js" "$here/fixture.docx"
echo "== gateway review page"; uv run -q --with playwright python "$here/review-admin.py" "$root"
if [ -f "$model" ]; then echo "== extension with the local model"; uv run -q --with playwright python "$here/extension-model.py" "$root/dist/extension"
else echo "== extension with the local model: skipped (agent-obf models pull gliner-pii)"; fi
