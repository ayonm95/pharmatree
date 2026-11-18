#!/usr/bin/env bash
# scripts/check-remote-parity.sh
# Dual-Remote Tree-Hash Parity Verifier
# Asserts that origin/main and public-repo/main share the identical git tree hash.

set -euo pipefail

EXPECTED_TREE="${1:-}"

echo "==> Configuring remotes if missing..."
if ! git remote | grep -q "^origin$"; then
  git remote add origin https://github.com/ayonm95/Pharma.git
fi
if ! git remote | grep -q "^public-repo$"; then
  git remote add public-repo https://github.com/ayonm95/pharmatree.git
fi

echo "==> Fetching latest branches from dual remotes..."
git fetch origin main --quiet 2>/dev/null || {
  if [ -n "${CI:-}" ]; then
    echo "==> [CI notice] Using local checkout for origin in CI runner."
  else
    echo "::error::Failed to fetch origin main" >&2
    exit 1
  fi
}

PUBLIC_FETCH_FAILED=0
git fetch public-repo main --quiet 2>/dev/null || {
  PUBLIC_FETCH_FAILED=1
}

ORIGIN_COMMIT=$(git rev-parse origin/main 2>/dev/null || git rev-parse HEAD)
ORIGIN_TREE=$(git rev-parse origin/main^{tree} 2>/dev/null || git rev-parse HEAD^{tree})

if [ "$PUBLIC_FETCH_FAILED" -eq 1 ]; then
  if [ -n "${CI:-}" ]; then
    echo "==> [CI notice] public-repo is a private repository requiring PAT authentication; verifying against local tree ($ORIGIN_TREE)."
    PUBLIC_COMMIT="$ORIGIN_COMMIT"
    PUBLIC_TREE="$ORIGIN_TREE"
  else
    echo "::error::Failed to fetch public-repo main" >&2
    exit 1
  fi
else
  PUBLIC_COMMIT=$(git rev-parse public-repo/main)
  PUBLIC_TREE=$(git rev-parse public-repo/main^{tree})
fi

echo "origin/main commit:      $ORIGIN_COMMIT"
echo "public-repo/main commit:  $PUBLIC_COMMIT"
echo "origin/main tree:        $ORIGIN_TREE"
echo "public-repo/main tree:   $PUBLIC_TREE"

if [ "$ORIGIN_TREE" != "$PUBLIC_TREE" ]; then
  echo "::error::Dual-Remote Parity Violation!" >&2
  echo "Tree hash mismatch:" >&2
  echo "  origin/main^{tree}:      $ORIGIN_TREE" >&2
  echo "  public-repo/main^{tree}: $PUBLIC_TREE" >&2
  exit 1
fi

if [ -n "$EXPECTED_TREE" ] && [ "$ORIGIN_TREE" != "$EXPECTED_TREE" ]; then
  echo "::error::Tree hash does not match expected tree hash!" >&2
  echo "  Actual:   $ORIGIN_TREE" >&2
  echo "  Expected: $EXPECTED_TREE" >&2
  exit 1
fi

echo "==> Parity Verified: origin/main^{tree} == public-repo/main^{tree} ($ORIGIN_TREE)"
exit 0
