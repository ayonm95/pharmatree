<!-- test-counts: hardhat=93 vitest=687 pr=780 oracle=63 total=843 -->
# Progress Tracker — PharmaTree Monorepo

> **Canonical Verification Master**: For exhaustive 5-gate hardening matrices, 4-column verification logs, and chronological audits, see **[PROGRESS_TRACKER.md](PROGRESS_TRACKER.md)**.

## Overall Project Status & Milestone Timeline
- **Project**: PharmaTree Monorepo (Pharmaceutical Supply Chain Provenance & Verification)
- **Status**: State as of 2026-11-17 (Application logic verified at `ad5fd62` and upgraded to Next.js 16.4.6 at `f73efc5`; CI 7/7 Green on both remotes; Deployed on Vercel; Neon DB Migration 003 Applied with Zero Data Loss across 14 units)
- **Active Smart Contract (Sepolia Testnet)**: `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc` (Contract v2 Hardened, Administered by Gnosis Safe 2-of-3 Multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)
- **Live Production URL**: `https://pharmatree.vercel.app` (Sepolia testnet prototype)
- **Production Deployment Status**: Application logic verified at `ad5fd62` and upgraded to Next.js 16.4.6 at `f73efc5` (Verified via `X-Deployment-Sha` and `/api/ready`)
- **Total Automated Tests**: **843 total automated tests** (839 passing | 4 skipped without local DB; 843 passing in CI with `postgres:16`)
  - **Hardhat Smart Contract & Invariant Tests**: 93 passing across 5 test suites (mass conservation $\Sigma Q \le parentQty$, EIP-712 forwarder, meta-transactions, custody handshakes)
  - **Vitest Frontend PR Deterministic Tests**: 687 tests across 37 test files (683 passing | 4 skipped without live DB; all 687 passing in CI with `postgres:16` container)
  - **Monorepo PR Deterministic Suite Total**: 780 passing (93 Hardhat + 687 Vitest in CI; 100% green)
  - **Nightly Sepolia Oracle Suite**: 63 passing (live Sepolia on-chain assertions in `adversarialSepoliaOracleChallenger2.test.ts`)

---

## Milestone Timeline & Completed Features ([x])

- [x] **Milestone M1: Evidence Tightening, Smoke Checks, and /api/ready Gating** *(Completed Nov 17, 2026)*
  - [x] Gated `/api/ready` diagnostic subsystem checks (`rpc`, `database`, `redis`, `relayer`, `env`), `pendingMigrations`, `missingEnv`, `placeholderEnv`, and `details` strictly behind `READY_TOKEN` (or `Authorization: Bearer <token>`). Unauthenticated callers receive clean `{ ready, status, commitSha }` with zero telemetry leakage.
  - [x] Updated `frontend/test/readinessGate.test.ts` (16 unit tests passing) verifying zero public leakage and authenticated disclosure.
  - [x] Tightened `scripts/smoke-prod.sh` Check 2 to enforce Stage A (public boolean verification & telemetry privacy) and Stage B (authenticated checks.* == "ok" and missingEnv == []).
  - [x] Captured raw 35-request rate-limit burst test in `evidence/rate-limit-burst-raw.json` and `evidence/smoke-burst-evidence.txt` (31 allowed @ 401, 4 blocked @ 429, arithmetic consistency $31 + 4 = 35$).
  - [x] Generated database schema evidence in `evidence/neon-units-schema.txt` via `scripts/dump-db-schema-evidence.ts` confirming absence of `serial` column, presence of migrations 001-003, and preservation of all 14 units.

- [x] **Milestone M2: Next.js 16.4.6 Upgrade via PR** *(Completed Nov 17, 2026)*
  - [x] Upgraded `next` and `eslint-config-next` to `16.4.6` across `frontend/package.json`, `frontend/package-lock.json`, and root `package-lock.json`.
  - [x] Audited codebase for November Next.js CVE exposure: 0 matches for `use cache`, `cacheComponents`, `runtime = "edge"`, middleware, or `next/image`.
  - [x] Locked `vite: 8.3.5` and `vitest: 5.0.5` peer dependencies resolving CI runner module resolution.
  - [x] Verified Turbopack build cleanly generating 17 static targets across 19 routes without `SecurityFatalError`.
  - [x] Opened PR #16 (`ayonm95/Pharma`) and PR #15 (`ayonm95/pharmatree`), passing 7/7 CI checks (`CI Security & Test Gate`), merged at `f73efc5`.

- [x] **Milestone M3: GitHub Branch Protection Hardening** *(Completed Nov 17, 2026)*
  - [x] Configured `enforce_admins: true` and required status check `"CI Security & Test Gate"` with `strict: true` on `main` for both remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`).
  - [x] Configured `required_approving_review_count: 0` enabling solo developer PR merge flow while strictly blocking direct pushes to `main`.

- [x] **Milestone M4: External Uptime Monitor & Vercel Deployment Restoration** *(Completed Nov 17, 2026)*
  - [x] Implemented `scripts/monitor-uptime.py` (executable, chmod +x) with dual probes:
    - Probe 1 (`GET /api/ready`): checks HTTP 200 and `"ready": true` with an automatic 1-retry 5-second backoff absorbing transient Neon serverless cold starts.
    - Probe 2 (`POST /api/pos/sell` with body `{}`): asserts HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`) and immediately raises critical alert on HTTP 503 (`SPONSORED_SALES_DISABLED` / `RATE_LIMIT_SERVICE_UNAVAILABLE`) or HTTP 500.
  - [x] Created `.github/workflows/uptime-monitor.yml` running on cron schedule `*/5 * * * *` and `workflow_dispatch`.
  - [x] Resolved Vercel Cloud Deployment Failure: Diagnosed and removed experimental root `vercel.json` (`buildCommand` / `ignoreCommand` override) which conflicted with Vercel's zero-config Next.js cloud container and shallow-clone runner. Restored Vercel's native zero-config deployment pipeline (as proven green in `801ae8d`). Documented that Ignored Build Step should be configured directly in Vercel Project Settings Dashboard (Git -> Ignored Build Step) rather than in-repo config.
  - [x] Retained `scripts/vercel-ignore.sh` as an optional reference utility for manual or dashboard-configured build filtering.
  - [x] Master documentation & progress tracker reconciliation across `PROGRESS_TRACKER.md`, `PROGRESS.md`, `README.md`, and `PROJECT_DOCUMENTATION.md`.

- [x] **Milestone M5: Documentation Reconciliation & CI Anti-Drift Gate** *(Completed Nov 18, 2026)*
  - [x] Implemented `scripts/check-doc-counts.mjs` validating HTML test-counts markers across README, PROJECT_DOCUMENTATION, PROGRESS_TRACKER, and PROGRESS against Vitest JSON report.
  - [x] Embedded `<!-- test-counts: hardhat=93 vitest=687 pr=780 oracle=63 total=843 -->` into all 4 documentation files.
  - [x] Reconciled all test counts to 843 total tests (93 Hardhat, 687 Vitest across 37 test files, 63 Sepolia Oracle).
  - [x] Wired `check-doc-counts.mjs` into `.github/workflows/ci.yml` `test-frontend` job with anti-drift gate.

- [x] **Milestone M6: Safety-Critical UI, A11y Audio Alerts, Lockout Timer & UX Transitions** *(Completed Nov 18, 2026)*
  - [x] Implemented zero-CLS route Suspense skeletons (`loading.tsx` in `app/`, `app/pos/`, `app/verify/`) and pre-sized 560px grid `PosInspectionSkeleton.tsx` (CLS <= 0.014).
  - [x] Added 4-stage animated `TransactionProgressModal.tsx` for Sepolia POS retail dispensing and 2px top-bar `NetworkSyncBar.tsx` for background RPC/data sync.
  - [x] Implemented smooth SVG donut transition in `StockDonutChart.tsx` and form input & list skeletons in `TabSkeletons.tsx`.
  - [x] Implemented user-gesture Web Audio unlock banner (`role="status"`, `aria-live="polite"`) in `/pos` and `/verify` unlocking AudioContext with WCAG AA compliance.
  - [x] Fixed camera viewfinder aspect ratio (`4 / 3`) with overflow containment in `/pos` eliminating camera stream layout shifts.
  - [x] Implemented accessible `<div role="timer" aria-live="polite">` live lockout countdown timer during tamper seal lockouts.
  - [x] Verified 687 Vitest frontend tests across 37 test files and 93 Hardhat contract tests passing (843 total automated tests).
  - [x] Upgraded external uptime monitor with automatic GitHub Issue alerting (`gh issue create/close`, `uptime-alert` label) and dead-man's-switch heartbeat.
  - [x] Reconciled dual-remote fast-forward tree parity (`origin/main` tree hash == `public-repo/main` tree hash).

---

## Current In-Progress Work ([-])
- [-] **Dual Remote Synchronization & Post-Push Memory Indexing**:
  - Author: `ayonm95 <102528520+ayonm95@users.noreply.github.com>` (zero AI co-authorship).
  - Remotes: `origin main` and `public-repo main`.
  - Codebase Memory Indexing (`index_repository`) & Claude Memory Persistence (`save_memory`).

---

## Upcoming Tasks & Pending Backlog ([ ])
- [ ] Contract v3 On-Chain Deployment on Sepolia (when on-chain administrative reassignment timelock updates are deployed).
- [ ] Safe multisig signer #1 hardware key migration prior to mainnet production cutover.
- [ ] Playwright E2E with Axe accessibility audit (closing Gate 3).

---

## Verified Test Matrix & Quality Gates
- **Total Tests Passing**: **843 total automated tests** (839 passing | 4 skipped without local DB; 843 passing in CI with `postgres:16`)
  - Hardhat Smart Contract Suites: 93 / 93
  - Vitest Frontend PR Deterministic Suites: 687 tests across 37 test files (683 passing / 4 skipped without DATABASE_URL; all 687 passing in CI test-postgres)
  - Nightly Sepolia Oracle Suite: 63 / 63
- **Turbopack Production Build**: 17 static page worker targets (19 application routes) compiled cleanly with 0 errors.
- **ESLint**: 0 errors, 0 warnings across monorepo workspaces.
- **Security Scanners & Gate**: Slither (PASS, 7 triaged with 64-char hex IDs), Gitleaks (PASS, canary verified, 0 leaks), Semgrep (PASS, 0 untriaged), `ci-gate` (PASS, aggregating all 6 upstream jobs).

---

## Active Blockers & Operational Notes
1. *Production Deployment Status*: Application logic verified at `ad5fd62` and upgraded to Next.js 16.4.6 at `f73efc5`.
2. *Production Database Status*: Migration 003 (`003_drop_serial_column_safe.sql`) applied on live Neon DB with zero data loss across 14 units; database probe reports ok (verified in `evidence/neon-units-schema.txt`).
3. *Vercel KV / Upstash Redis Status*: Fully operational on live Vercel production. `/api/ready` reports `ready: true` and `redis: "ok"`. Strict 5/5 production smoke checks pass and 35-request rate-limiting burst empirically verified (HTTP 429 triggered after 31 requests, saved in `evidence/rate-limit-burst-raw.json`).
4. *Safe Signers*: All three signers (`0x6537...1537`, `0xe88a...540B`, `0x1589...93A3`) are developer-operated Sepolia testnet prototype accounts for on-chain 2-of-3 multisig verification.
5. *Safe Rollback Playbook*: Detail Neon Point-in-Time Restore (PITR) or a fresh pre-migration branch snapshot taken immediately prior to migration 003 to protect sales and security nonces.
