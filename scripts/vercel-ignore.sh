#!/usr/bin/env bash
# scripts/vercel-ignore.sh
# Vercel Ignored Build Step
# Skips build (exit 0) if only documentation, evidence, or tracker files changed.
# Proceeds with build (exit 1) if frontend application code or dependencies changed.

set -e

# If this is the initial commit or no parent commit exists, proceed with build
if ! git rev-parse HEAD^ >/dev/null 2>&1; then
  echo "Initial commit or no parent commit found. Proceeding with build."
  exit 1
fi

# Check if there are changes in frontend, root dependencies, or database migrations
CHANGED=$(git diff --name-only HEAD^ HEAD -- frontend/ database/ package.json package-lock.json)

if [ -n "$CHANGED" ]; then
  echo "Application code or dependency changes detected:"
  echo "$CHANGED"
  echo "Proceeding with Vercel build."
  exit 1
else
  echo "Only docs, evidence, or tooling changed. Skipping Vercel build to prevent deployed SHA drift."
  exit 0
fi
