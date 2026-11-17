#!/usr/bin/env bash
# ==============================================================================
# PharmaTree Vercel Ignored Build Step
# Exit 0 = Skip / cancel build (no application code changes)
# Exit 1 = Proceed with build (application code or dependencies changed)
# ==============================================================================
set -uo pipefail

BUILD_PATHS="frontend database package.json package-lock.json vercel.json"
BASE_SHA="${VERCEL_GIT_PREVIOUS_SHA:-}"

if [ -z "$BASE_SHA" ]; then
  echo "[vercel-ignore] No previous deployment SHA provided. Defaulting to HEAD^."
  BASE_SHA="HEAD^"
fi

# Verify base commit exists (handles shallow clone edge case)
if ! git cat-file -e "${BASE_SHA}^{commit}" 2>/dev/null; then
  echo "[vercel-ignore] Base commit ${BASE_SHA} not reachable in clone. Building safely."
  exit 1
fi

# Check if any application files changed
if git diff "${BASE_SHA}" HEAD --quiet -- $BUILD_PATHS; then
  echo "[vercel-ignore] 🛑 No application changes detected in [${BUILD_PATHS}]. Skipping build."
  exit 0
else
  echo "[vercel-ignore] 🚀 Code changes detected in [${BUILD_PATHS}]. Proceeding with build."
  exit 1
fi
