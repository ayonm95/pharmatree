# Vercel Ignored Build Step Configuration & Verification

## Overview
To prevent unnecessary deployments, billable compute minutes, and spurious production release cycles when committing documentation, test proofs, or governance scripts, PharmaTree utilizes Vercel's **Ignored Build Step** filter.

A key operational insight in Next.js production deployments is that manually documented "live SHAs" in documentation become instantly obsolete if doc commits trigger a new production build, as the doc commit changes the deployment SHA. The Ignored Build Step decouples non-application commits from production builds.

---

## 1. Vercel Dashboard Configuration
In the Vercel Project Dashboard for `pharmatree`:
1. Navigate to: **Project Settings** > **Git**.
2. Locate the section: **Ignored Build Step**.
3. Select option: **Custom**.
4. Enter the command:
   ```bash
   bash scripts/vercel-ignore.sh
   ```
5. Click **Save**.

> **Note on `vercel.json` vs Dashboard**:
> In previous iterations, specifying `ignoreCommand` inside root `vercel.json` conflicted with Vercel's zero-config Next.js cloud container runner. Configuring the command via the Vercel Project Settings Dashboard is the canonical and supported method for Next.js App Router monorepos.

---

## 2. Filter Logic (`scripts/vercel-ignore.sh`)

The script inspects the Git diff between the previous deployment SHA (`$VERCEL_GIT_PREVIOUS_SHA` or `HEAD^`) and current `HEAD`:
```bash
BUILD_PATHS="frontend database package.json package-lock.json"
```

- **Exit 0 (Skip Build)**:
  Returned when the diff does not touch any path in `$BUILD_PATHS` (e.g. commits touching only `docs/`, `evidence/`, `scripts/`, or `.github/`). Vercel marks the deployment as *Canceled* or *Skipped* with zero build seconds consumed.
- **Exit 1 (Proceed with Build)**:
  Returned when changes are detected in `frontend/`, `database/`, or dependency lockfiles (`package.json`, `package-lock.json`), or when the base commit is unreachable (safe fallback).

---

## 3. Empirical Test Matrix

| Scenario | Target Commit / Range | Detected Diff | Script Output | Exit Code | Vercel Action |
|:---|:---|:---|:---|:---:|:---|
| **Doc / Script Diff** | `005a2d3` (HEAD vs HEAD^) | `PROGRESS.md`, `README.md`, `vercel-ignore.sh` | `🛑 No application changes detected in [frontend database package.json package-lock.json]. Skipping build.` | `0` | **Skip Build** |
| **Frontend Code Diff** | `801ae8d` vs `707e034` | `frontend/test/readinessGate.test.ts`, `frontend/src/app/api/ready/route.ts` | `🚀 Code changes detected in [frontend database package.json package-lock.json]. Proceeding with build.` | `1` | **Trigger Build** |
| **Missing Base SHA** | Shallow clone fallback | Base commit unreachable | `Base commit not reachable in clone. Building safely.` | `1` | **Trigger Safe Build** |

---

## 4. Verification Evidence
- Tested locally with:
  ```bash
  bash scripts/vercel-ignore.sh
  # Output: [vercel-ignore] 🛑 No application changes detected in [frontend database package.json package-lock.json]. Skipping build. (Exit code: 0)
  ```
- Tested against historical frontend commit:
  ```bash
  VERCEL_GIT_PREVIOUS_SHA=707e034 bash scripts/vercel-ignore.sh
  # Output: [vercel-ignore] 🚀 Code changes detected in [frontend database package.json package-lock.json]. Proceeding with build. (Exit code: 1)
  ```
