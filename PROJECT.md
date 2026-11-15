# Project: PharmaTree Remediation & Hardening Plan

## Architecture
- **Frontend**: Next.js 15 App Router, TypeScript, Tailwind CSS, Wagmi / Ethers.js
- **Backend**: Solidity Hardhat Smart Contracts on Sepolia testnet (`PharmaTree.sol`, `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`)
- **Security & POS**: GS1 DataMatrix & Digital Link parsing, 5-tier cryptographic evaluation, dual-layer anti-replay, rate-limited tenant authentication, fail-closed Redis/PostgreSQL protection.

## Feature Inventory
| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Bounded Bare-Hash Fallback | Restrict bare-hash fallback to `unitId <= 14` via `LEGACY_BARE_HASH_MAX_UNIT_ID = 14` in `pharmaTree.ts`, `tierEvaluator.ts`, and `verify/route.ts` | M1 | survey |
| 2 | PT1 Domain Hash Alignment | Align `createMedicine` in `useWalletActions.ts` to compute domain-separated `computeSerialHash(gtin, lot, serial)` | M1 | survey |
| 3 | Honest Verification Headline | UI in `verify/page.tsx` displays "Provenance Shown — Packaging Not Verified" without false green badge when packaging unverified | M1 | survey |
| 4 | Timing Equalization Removal | Remove artificial 250ms sleep in `/api/pos/verify`; rely on sliding-window rate limit | M1 | survey |
| 5 | T2 Boundary & Invariant Tests | Vitest tests for unit #14 vs #15 bare hash & unverified packaging headline in `unitNotFoundFix.test.ts` | M1 | survey |
| 6 | T3 Verification & Rollback Line | 5-point verification checklist with immediate rollback line to `66ee29f` | M1 | survey |
| 7 | T4 Demo Sandbox Purge | Purge `demo-public-sandbox` and `allowDemoFallback`; update test fixtures to `test-tenant-standard` | M1 | survey |
| 8 | T5 Nightly Oracle Workflow | GitHub Actions workflow `.github/workflows/oracle-nightly.yml` (cron `0 2 * * *`), gate Vitest exclude behind `RUN_ORACLE_TESTS` | M1 | survey |
| 9 | T6 Documentation Reconciliation | Reconcile `PROGRESS_TRACKER.md`, `README.md`, `PROJECT_DOCUMENTATION.md` (§7, §8.1, §8.2, §9, §10, §12) | M1 | survey |

## Milestones
| # | Name | Scope | Dependencies | Status |
|---|------|-------|-------------|--------|
| 1 | Remediation & Hardening | Complete 6-step plan (T1+T2 merged, boundary tests, T3 rollback, T4 purge, T5 nightly workflow, T6 docs) | none | DONE |

## Verification & Outputs
- **Smart Contract Hardhat Suite**: 93/93 tests passed (945ms)
- **Standard Frontend Vitest Suite**: 291/291 tests passed across 24 suites (1.51s)
- **Nightly Sepolia Oracle Vitest Suite**: 63/63 tests passed (288ms)
- **Total Passing Automated Tests**: 447 tests passed (100% green)
- **Frontend Linter**: 0 errors, 0 warnings
- **Turbopack Next.js Build**: 17/17 static targets generated cleanly in 296ms
- **Independent Gate Verifications**:
  - Reviewer 1 (`teamwork_reviewer_m1_1`): APPROVE (Full-suite test:all green)
  - Reviewer 2 (`teamwork_reviewer_m1_2`): APPROVE (Target-scoped tests & code review green)
  - Challenger 1 (`teamwork_challenger_m1_1`): APPROVE (Adversarial boundary #14/#15, timing, and fail-closed tenantAuth passed)
  - Challenger 2 (`teamwork_challenger_m1_2`): APPROVE (12,096 UI state combinations verified without false green leaks, oracle runner decoupled)
  - Forensic Auditor (`teamwork_auditor_m1_1`): CLEAN (Zero integrity violations, zero hardcoded facades, genuine logic verified)

## Code Layout
- `frontend/src/lib/pharmaTree.ts`: Constant exports (`LEGACY_BARE_HASH_MAX_UNIT_ID`), contract ABIs, domain separation re-exports
- `frontend/src/lib/tierEvaluator.ts`: 5-tier evaluation engine with legacy bare-hash bounding
- `frontend/src/app/api/pos/verify/route.ts`: Verification endpoint with timing sleep removed and unitId <= 14 check
- `frontend/src/hooks/useWalletActions.ts`: `createMedicine` with PT1 domain separation
- `frontend/src/app/verify/page.tsx`: Consumer inspection UI with honest headline
- `frontend/test/unitNotFoundFix.test.ts`: Boundary tests & honest headline assertions
- `frontend/src/lib/tenantAuth.ts`: Tenant authentication engine with demo fallback purged
- `frontend/src/app/api/pos/sell/route.ts`: POS sell route with strict tenant auth
- `frontend/src/app/api/pos/incident/route.ts`: Incident reporting with strict tenant auth
- `frontend/src/app/api/units/issue-seal/route.ts`: Issue seal route with strict tenant auth
- `frontend/test/tenantAuth.test.ts`: Tenant auth unit tests using `test-tenant-standard`
- `frontend/test/posSellApi.test.ts`: POS sell tests using `test-tenant-standard`
- `.github/workflows/oracle-nightly.yml`: Nightly automated Sepolia oracle CI workflow
- `frontend/vitest.config.mts`: Vitest configuration gating oracle suite
- `PROGRESS_TRACKER.md`, `README.md`, `PROJECT_DOCUMENTATION.md`: Full project documentation
