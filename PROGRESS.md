# Progress Tracker — PharmaTree Monorepo

> **Canonical Verification Master**: For exhaustive 5-gate hardening matrices, 4-column verification logs, and chronological audits, see **[PROGRESS_TRACKER.md](PROGRESS_TRACKER.md)**.

## Overall Project Status & Milestone Timeline
- **Project**: PharmaTree Monorepo (Pharmaceutical Supply Chain Provenance & Verification)
- **Status**: State as of 2026-11-17, SHA `0b3b94d` (CI 7/7 Green on both remotes; Deployed on Vercel; Neon DB Migration 003 Applied with Zero Data Loss across 14 units)
- **Active Smart Contract (Sepolia Testnet)**: `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc` (Contract v2 Hardened, Administered by Gnosis Safe 2-of-3 Multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)
- **Live Production URL**: `https://pharmatree.vercel.app` (Sepolia testnet prototype)
- **Deployed Production Commit**: `0b3b94d812fb4bc1a77ed99943f143907ff68009` (Verified via `X-Deployment-Sha` and `/api/ready`)
- **Total Automated Tests**: **508 automated tests** (504 passing | 4 skipped without DB; 508 passing in CI with `postgres:16`)
  - **Hardhat Smart Contract & Invariant Tests**: 93 passing across 5 test suites
  - **Vitest Frontend PR Deterministic Tests**: 352 tests across 29 test files (348 passing | 4 skipped without live DB; all 352 passing in CI with `postgres:16` container)
  - **Monorepo PR Deterministic Suite Total**: 445 passing (93 Hardhat + 352 Vitest in CI; 100% green)
  - **Nightly Sepolia Oracle Suite**: 63 passing (live Sepolia on-chain assertions)

---

## Milestone Timeline & Completed Features ([x])

- [x] **Milestone M1: Safe Column Drop & Versioned Database Migrations** *(Completed Nov 16–17, 2026)*
  - [x] Replaced destructive runtime DDL with idempotent TypeScript migration runner `database/migrate.ts`.
  - [x] Created versioned SQL migrations (`001_initial_schema.sql`, `002_composite_key_seal_secrets.sql`, `003_drop_serial_column_safe.sql`).
  - [x] Added Vitest idempotency suite `frontend/test/schemaInitIdempotency.test.ts` (11 tests passing).
  - [x] Added migration runner host safety guards (`extractHostFromConnectionString`, `isLocalDatabaseHost`, required `--confirm-host` for non-local targets) and unit test suite `frontend/test/migrateGuard.test.ts`.
  - [x] Documented Neon Point-in-Time Restore (PITR) and immediate pre-migration branch snapshot rollback procedures in `README.md` and `PROJECT_DOCUMENTATION.md`.

- [x] **Milestone M2: Postgres CI Service Container & Concurrency Test Suite** *(Completed Nov 16–17, 2026)*
  - [x] Integrated `postgres:16-alpine` service container with health checks in GitHub Actions CI (`.github/workflows/ci.yml`).
  - [x] Added `frontend/test/postgresConcurrency.test.ts` (15 tests defined; 11 unit/fail-closed tests in PR fast suite, all 15 passing in CI `postgres:16` job) testing:
    - 10 parallel reservations on single unit with strictly 1 winner and 9 rejected (HTTP 409).
    - 5 parallel wrong seal guesses with exact lockout tier escalation (3, 4, 5 failures).
    - Single-use reset nonce consumption under parallel race conditions.
    - Fail-closed HTTP 503 `STORE_UNAVAILABLE` on database disconnection in production mode.
    - Hardened `assertSafeTestDatabase` guard enforcing `NODE_ENV`, `VERCEL_ENV`, and `APP_ENV` production protection and non-local host rejection.

- [x] **Milestone M3: Gate 0.3 Zero-Signer Smart Contract Roles & Security Audit** *(Completed Nov 16, 2026)*
  - [x] Created zero-signer read-only script `backend/scripts/audit-roles-readonly.ts` probing contract state without private keys.
  - [x] Generated verifiable audit artifact `backend/audit-roles-evidence.json` (block 12146900):
    - Confirmed PharmaTree `admin()` matches Gnosis Safe 2-of-3 multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`.
    - Confirmed Safe holds `DEFAULT_ADMIN_ROLE` and `pendingAdmin()` is zero address.
    - Confirmed hot deployer holds 0 administrative roles (`DEFAULT_ADMIN_ROLE: false`).
    - Confirmed gasless forwarder relayer holds 0 contract roles (unprivileged forwarder invariant).
    - Confirmed Safe threshold is 2 of 3 signers across developer-operated Sepolia prototype keys (Deployer/Manufacturer `0x6537...1537`, simulated Pharmacy/Dispensary `0xe88a...540B`, simulated Distributor/Handler `0x1589...93A3`).

- [x] **Milestone M4: Docs Reconciliation, Production Smoke Script, Commit SHA Exposure, Resume Sync & Dual Push** *(Completed Nov 16–17, 2026; State as of 2026-11-17, SHA `0b3b94d`)*
  - [x] Feature 10: Exposed `commitSha` in `/api/ready` public unauthenticated JSON payload and response header `X-Deployment-Sha`. Decoupled readiness check from optional clean-up migrations (reporting `pendingMigrations` array) with comprehensive Vitest coverage in `frontend/test/readinessGate.test.ts` (12 tests passing).
  - [x] Feature 11: Created and tightened automated production smoke verification script `scripts/smoke-prod.sh` (chmod +x) probing the 5 essential endpoints (`/api/health`, `/api/ready`, `/api/units`, `/api/pos/sell`, `/api/pos/verify`) with optional `EXPECTED_SHA` validation, strict `[PROTECTED]` masking across all units, and strict HTTP 401 (`MISSING_TENANT_KEY`) requirement.
  - [x] Feature 12: Executed versioned database migration `database/migrations/003_drop_serial_column_safe.sql` on live Neon DB via `npm run db:migrate` (`serial` column safely dropped with zero data loss across 14 units). Gated `/api/ready` on required migrations (001, 002) reporting database: ok.
  - [x] Feature 13: Reconciled documentation across `PROGRESS_TRACKER.md`, `README.md`, `PROJECT_DOCUMENTATION.md`, and `PROGRESS.md` with reconciled test metrics (445 PR deterministic, 63 Nightly oracle, 508 total monorepo automated tests). Synchronized resume templates in `/Users/ayon/Downloads/resume/` with sole authorship `ayonm95` (strict ZERO AI co-authorship).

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
- [x] Upstash Redis / Vercel KV environment variables configured in Vercel project dashboard (enabled live production sponsored sales rate limiting; verified with 35-request empirical burst: 30 allowed, 5 blocked).

---

## Verified Test Matrix & Quality Gates
- **Total Tests Passing**: **539 automated tests** (535 passing | 4 skipped without live DB; 539 passing in CI with `postgres:16`)
  - Hardhat Smart Contract Suites: 93 / 93
  - Vitest Frontend PR Deterministic Suites: 383 tests across 31 test files (379 passing / 4 skipped without DATABASE_URL; all 383 passing in CI test-postgres)
  - Nightly Sepolia Oracle Suite: 63 / 63
- **Turbopack Production Build**: 17 static page worker targets (19 application routes) compiled cleanly with 0 errors.
- **ESLint**: 0 errors, 0 warnings across monorepo workspaces.
- **Security Scanners & Gate**: Slither (PASS, 7 triaged with 64-char hex IDs), Gitleaks (PASS, canary verified, 0 leaks), Semgrep (PASS, 0 untriaged), `ci-gate` (PASS, aggregating all 6 upstream jobs).

---

## Active Blockers & Operational Notes
1. *Production Deployment Status*: Deployed commit SHA `ad5fd62922867141c9b6415ca3ba9f14f27c9445` verified on `main` and green on CI on both remotes (`origin` and `public-repo`).
2. *Production Database Status*: Migration 003 (`003_drop_serial_column_safe.sql`) applied on live Neon DB with zero data loss across 14 units; database probe reports ok.
3. *Vercel KV / Upstash Redis Status*: Fully operational on live Vercel production. `/api/ready` reports `ready: true` and `redis: "ok"`. Strict 5/5 production smoke checks pass and 35-request rate-limiting burst empirically verified (HTTP 429 triggered after 30 requests).
4. *Safe Signers*: All three signers (`0x6537...1537`, `0xe88a...540B`, `0x1589...93A3`) are developer-operated Sepolia testnet prototype accounts for on-chain 2-of-3 multisig verification.
5. *Safe Rollback Playbook*: Detail Neon Point-in-Time Restore (PITR) or a fresh pre-migration branch snapshot taken immediately prior to migration 003 to protect sales and security nonces.
