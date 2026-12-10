#!/usr/bin/env bash
# ==============================================================================
# scripts/scan-client-bundle.sh
# Crawls production HTML routes and scans emitted JS chunks for secret leakage.
# ==============================================================================
set -euo pipefail

export NO_PROXY="${NO_PROXY:-127.0.0.1,localhost}"
export no_proxy="${no_proxy:-127.0.0.1,localhost}"

BASE="${1:-https://pharmatree.vercel.app}"
BASE="${BASE%/}"
ROUTES="${ROUTES:-/ /verify /pos /inventory /create /admin /transfers /pack /ship /receive /box/0xdeadbeef}"
FORBIDDEN="${FORBIDDEN:-LEGACY_BARE_HASH|SEAL_SECRET|SEAL_PEPPER|SIGNER_ENCRYPTION_KEY|RELAYER_PRIVATE_KEY|READY_TOKEN|CLIENT_IP_SECRET|UPSTASH_REDIS_REST_TOKEN|KV_REST_API_TOKEN|DATABASE_URL|POSTGRES_URL|BEGIN (RSA |EC )?PRIVATE KEY}"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
: > "$tmp/chunks.txt"

pages=0
echo "=== PharmaTree Client Bundle Secret Scanner ==="
echo "Target Base: $BASE"
echo "Routes:      $ROUTES"

for r in $ROUTES; do
  if curl -fsSL --noproxy '127.0.0.1,localhost' --max-time 20 "$BASE$r" -o "$tmp/page.html"; then
    pages=$((pages + 1))
    sed 's#\\/#/#g' "$tmp/page.html" \
      | grep -oE '/_next/static/[^"'"'"' )\\?]+\.js' >> "$tmp/chunks.txt" || true
  else
    echo "WARN: $r not reachable, skipped"
  fi
done
[ "$pages" -gt 0 ] || { echo "FAIL: no page could be fetched"; exit 2; }

sort -u "$tmp/chunks.txt" -o "$tmp/chunks.txt"
total="$(wc -l < "$tmp/chunks.txt" | tr -d ' ')"
[ "$total" -gt 0 ] || { echo "FAIL: found 0 JS chunks (crawler broke?)"; exit 2; }

hits=0
while IFS= read -r path; do
  curl -fsSL --noproxy '127.0.0.1,localhost' --max-time 30 "$BASE$path" -o "$tmp/chunk.js" || { echo "WARN: $path unreachable"; continue; }
  found="$(grep -oE "$FORBIDDEN" "$tmp/chunk.js" | sort -u | tr '\n' ' ' || true)"
  if [ -n "$found" ]; then
    echo "LEAK DETECTED: $path -> $found"
    hits=$((hits + 1))
  fi
done < "$tmp/chunks.txt"

echo "Scanned $pages page(s), $total chunk(s), $hits with forbidden names."
if [ "$hits" -eq 0 ]; then
  echo "✓ SUCCESS: Zero forbidden secrets or tokens found in client bundles."
  exit 0
else
  echo "✗ FAILURE: Client bundle leaks forbidden secrets!"
  exit 1
fi
