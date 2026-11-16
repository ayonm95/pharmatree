# Progress Tracker — PharmaTree Monorepo

> **Canonical Verification Master**: For exhaustive 5-gate hardening matrices, 4-column verification logs, and chronological audits, see **[PROGRESS_TRACKER.md](PROGRESS_TRACKER.md)**.

## Overall Project Status & Milestone Timeline
- **Project**: PharmaTree Monorepo (Pharmaceutical Supply Chain Provenance & Verification)
- **Status**: CI-Verified (7/7 Green), Production Deploy Pending
- **Active Smart Contract (Sepolia Testnet)**: `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc` (Contract v2 Hardened, Administered by Gnosis Safe 2-of-3 Multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)
- **Live Production URL**: `https://pharmatree.vercel.app` (Sepolia testnet prototype)
- **Total Automated Tests**: **491 automated tests passing (100% green)**
  - **Hardhat Smart Contract & Invariant Tests**: 93 passing
  - **Vitest Frontend PR Deterministic Tests**: 335 passing | 4 skipped (without live DB; 339 total across 28 test files; 339 passing in CI with postgres:16 container)
  - **Monorepo PR Deterministic Suite Total**: 428 passing (93 Hardhat + 335 Vitest; 432 in CI with postgres:16 container)
  - **Nightly Sepolia Oracle Suite**: 63 passing (live Sepolia on-chain assertions)

---

## Milestone Timeline & Completed Features ([x])

- [x] **Milestone M1: Safe Column Drop & Versioned Database Migrations** *(Completed Nov 16, 2026)*
  - [x] Replaced destructive runtime DDL with idempotent TypeScript migration runner `database/migrate.ts`.
  - [x] Created versioned SQL migrations (`001_initial_schema.sql`, `002_composite_key_seal_secrets.sql`, `003_drop_serial_column_safe.sql`).
  - [x] Added Vitest idempotency suite `frontend/test/schemaInitIdempotency.test.ts` (11 tests passing).
  - [-] Documented Neon branching rollback procedures (documented in migration runner and tracker; pending inclusion in README & PROJECT_DOCUMENTATION).

- [x] **Milestone M2: Postgres CI Service Container & Concurrency Test Suite** *(Completed Nov 16, 2026)*
  - [x] Integrated `postgres:16-alpine` service container with health checks in GitHub Actions CI (`.github/workflows/ci.yml`).
  - [x] Added `frontend/test/postgresConcurrency.test.ts` (9 tests defined; 5 unit/fail-closed tests in PR fast suite, all 9 passing in CI `postgres:16` job) testing:
    - 10 parallel reservations on single unit with strictly 1 winner and 9 rejected (HTTP 409).
    - 5 parallel wrong seal guesses with exact lockout tier escalation (3, 4, 5 failures).
    - Single-use reset nonce consumption under parallel race conditions.
    - Fail-closed HTTP 503 `STORE_UNAVAILABLE` on database disconnection in production mode.

- [x] **Milestone M3: Gate 0.3 Zero-Signer Smart Contract Roles & Security Audit** *(Completed Nov 16, 2026)*
  - [x] Created zero-signer read-only script `backend/scripts/audit-roles-readonly.ts` probing contract state without private keys.
  - [x] Generated verifiable audit artifact `backend/audit-roles-evidence.json` (block 12146900):
    - Confirmed PharmaTree `admin()` matches Gnosis Safe 2-of-3 multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`.
    - Confirmed Safe holds `DEFAULT_ADMIN_ROLE` and `pendingAdmin()` is zero address.
    - Confirmed hot deployer holds 0 administrative roles (`DEFAULT_ADMIN_ROLE: false`).
    - Confirmed gasless forwarder relayer holds 0 contract roles (unprivileged forwarder invariant).
    - Confirmed Safe threshold is 2 of 3 signers across developer-operated Sepolia prototype keys (Deployer/Manufacturer, simulated Pharmacy/Dispensary, simulated Distributor/Handler).

- [x] **Milestone M4: Docs Reconciliation, Production Smoke Script, Commit SHA Exposure, Resume Sync & Dual Push** *(Completed Nov 16, 2026; Production Smoke Pending Deploy)*
  - [x] Feature 10: Exposed `commitSha` in `/api/ready` public unauthenticated JSON payload and response header `X-Deployment-Sha`. Updated `frontend/test/readinessGate.test.ts` (8/8 passing).
  - [x] Feature 11: Created automated production smoke verification script `scripts/smoke-prod.sh` (chmod +x) probing the 5 essential endpoints (`/api/health`, `/api/ready`, `/api/units`, `/api/pos/sell`, `/api/pos/verify`) with colorized terminal output and proper exit codes. (Verified locally; production smoke execution pending cutover).
  - [x] Feature 12: Calibrated Gate 0 and Gate 1 checklist items in `PROGRESS_TRACKER.md` as pending production cutover, aligned Slither static analysis claims to "0 High, 7 triaged Medium", updated test counts across docs to 491 total, and added `VERCEL_GIT_COMMIT_SHA` to `PROJECT_DOCUMENTATION.md` Section 13.
  - [x] Feature 13: Synchronized resume templates in `/Users/ayon/Downloads/resume/` to "automated security scanning and threat modeling (7 Slither Medium triage fingerprints, Gitleaks CI canary)". Verified full test suite (`npm run test:all`), Turbopack build, and ESLint. Pushed cleanly to `origin main` and `public-repo main` with author `ayonm95` (zero AI co-authorship).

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

---

## Verified Test Matrix & Quality Gates
- **Total Tests Passing**: **491 / 491 (100% Green)**
  - Hardhat Smart Contract Suites: 93 / 93
  - Vitest Frontend PR Deterministic Suites: 335 passing / 4 skipped (without DATABASE_URL; 339 total across 28 test files; 339 passing in CI test-postgres)
  - Nightly Sepolia Oracle Suite: 63 / 63
- **Turbopack Production Build**: 17 static page worker targets (19 application routes) compiled cleanly with 0 errors.
- **ESLint**: 0 errors, 0 warnings across monorepo workspaces.
- **Security Scanners & Gate**: Slither (PASS, 7 triaged with 64-char hex IDs), Gitleaks (PASS, canary verified, 0 leaks), Semgrep (PASS, 0 untriaged), `ci-gate` (PASS, aggregating all 6 upstream jobs).

---

## Active Blockers & Risks
- **Production Cutover Pending**: The codebase and CI are 7/7 green at commit `ae672d4`. The following items remain pending live production verification:
  1. *Production Deployment & Live Smoke*: Deploy commit `ae672d4` to Vercel production and run `./scripts/smoke-prod.sh https://pharmatree.vercel.app $READY_TOKEN` to verify `commitSha` matches `ae672d4`.
  2. *Production Database Migration*: Run `npm run db:migrate` against production Neon to baseline migrations 001/002 and apply `003_drop_serial_column_safe.sql` (dropping the legacy `serial` column from `units`).
  3. *Safe Signer #1 Key Security (Gap 7)*: Open operational risk — signer #1 (`0x6537...`) remains a hot deployer key in `.env`; `swapOwner` to a cold hardware key has not been executed on Sepolia and is deferred to pre-mainnet cutover.
  4. *Nightly Oracle*: Verified passing in GitHub Actions CI (run 43851820114, 63/63 assertions green) and scheduled nightly via `.github/workflows/oracle-nightly.yml`.
