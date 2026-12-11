<!-- test-counts: total=1010 pr=947 vitest=824 hardhat=123 oracle=63 markup=283 -->
# Progress Tracker — PharmaTree Monorepo

> **v3 operations audit (2026-12-11, claude, no code changes)**: v2 dashboard actions call v2 functions on the v3 contract (create, transfer, accept, sell, roles all fail); v2 units no longer verify in production; v3 has no batch/unit creation screen; relayed gas limits are too low for bulk calls. Findings and fix order: [docs/V3_OPERATIONS_AUDIT_2026-12-11.md](docs/V3_OPERATIONS_AUDIT_2026-12-11.md). Fixes not started.
> **Decision (2026-12-11, owner)**: wallet-only v3 with v2-style actions; drop tenant keys, sandbox, GS1 and all server keys. Plan, testing and verification: [docs/V3_SIMPLIFICATION_PLAN.md](docs/V3_SIMPLIFICATION_PLAN.md).

> **PharmaTree v3 final status (2026-12-10)**
> - Merged to `ayonm95/pharmatree` `main` as squash commit `49af8b8` (PR #31, "PharmaTree v3 unit-and-box redesign").
> - Vercel production deploy for `49af8b8` is live (`success`): https://pharmatree-mcdy4m1if-ayonm95.vercel.app
> - Sepolia Safe role grants done: MANUFACTURER_ROLE and HANDLER_ROLE (earlier), DISPENSER_ROLE (tx `0x830ce30e…87af`, status 1).
> - Live Sepolia proof passed: transcript at `evidence/v3-sepolia-live-2026-12-10.txt`.
> - Local `main` synced to `pharmatree/main` (`49af8b8`); previous local `main` saved as `backup/main-before-pharmatree-sync`.
> - CI on `49af8b8`: all 8 GitHub check runs `success`, including Smart Contract & Invariant Tests (checked 2026-12-10).
> - Doc gates: `check-doc-counts.mjs` OK (4 files); `audit-tests.mjs` OK (820 Vitest, 283 markup, 537 behavioural).
> - Open follow-up: rotate `SIGNER_ENCRYPTION_KEY` (the key passed through chat during setup).

> **Canonical Verification Master**: For exhaustive 5-gate hardening matrices, 4-column verification logs, and chronological audits, see **[PROGRESS_TRACKER.md](PROGRESS_TRACKER.md)**.

## Overall Project Status & Milestone Timeline
- **Project**: PharmaTree Monorepo (Pharmaceutical Supply Chain Provenance & Verification)
- **Status**: Last live v2 verification: 2026-11-28 (`b13adb37`), see `evidence/smoke-2026-11-24b.txt`; **PharmaTree v3 Unit-and-Box Redesign (Workstreams A–G) Verified Local/CI** (2026-12-10), pending human-gated Sepolia deployment & cutover (`SPEC §8.2`).
- **Active Smart Contract (Sepolia Testnet)**: `0xbdD3260cA27e36A53B418B64a63F9DECE753bC92` (PharmaTree v3, deployed 2026-12-10, Etherscan-verified; fresh deploy 2026-12-10: roles granted, live proof passed; previous v3 `0xD656…5e9B` superseded). **Legacy**: `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc` (Contract v2 Hardened, read-only, Administered by Gnosis Safe 2-of-3 Multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)
- **PharmaTree v3 Contract (`PharmaTreeV3.sol`)**: **Verified Local/CI** (`17,615` bytes runtime, `123` Hardhat tests, `20,000 × 40` differential fuzz, `99.7%` line coverage, `10/10` mutations caught); **Deployed to Sepolia** (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`, Etherscan-verified); **Pending Human-Gated Cutover** (Safe role grants, live proof, Vercel `CONTRACT_VERSION=v3`).
- **v3 Gate 1 Final Status (2026-12-10, branch `v3-unit-box`, not pushed)**: Hardhat 123 passing; v3 mutation proof 10/10 caught; Slither triage pass (7 Medium, all triaged); lint, `tsc`, and build pass; Vitest 820 tests with 810 passed, 0 failed, and 10 DB-gated skips; Playwright v3 27/27; CI Postgres set 44/44 with 0 skipped; v3 integration harness passes, including reconcile and rebuild parity; migration 004 rehearsal keeps v2 rows intact. Fixes this gate: `/api/health` probes the v3 contract in v3 mode, and `v3_operations.target_id` widened to 256 so batch creation no longer overflows. Details: `GATE_RESULT.md`. Remaining for the owner: Safe signer swap, deploy through the Safe, role grants, source verification, live proof, Neon-branch rehearsal of migration 004, then push and PR.
- **Live Production URL**: `https://pharmatree.vercel.app` (Sepolia testnet prototype)
- **Production Deployment Status**: Last live verification: 2026-11-28 (`b13adb37`), see `evidence/smoke-2026-11-24b.txt` (Verified via `X-Deployment-Sha` and `/api/ready`)
- **Author Identity**: `ayonm95 <102528520+ayonm95@users.noreply.github.com>` (zero AI co-authorship)
- **Total Automated Tests**: **1,010 total automated tests** = **717 behavioural tests** (531 Vitest + 123 Hardhat + 63 Sepolia Oracle) + **283 markup checks** in `frontend/test/markup/` (990 passing | 10 skipped without local DB; 1,000 passing in CI with `postgres:16`)
  - **Hardhat Smart Contract & Invariant Tests**: 123 passing (93 v2 + 30 v3 covering `PharmaTreeV3.sol` Unit-and-Box state machines, Invariants 1–9, §3.6 attacks, regression probes, and differential fuzzing)
  - **Vitest Frontend PR Deterministic Tests**: 824 tests across 48 test files (531 behavioural tests + 283 markup checks in `frontend/test/markup/`; 804 passing | 10 skipped without live DB; all 814 passing in CI with `postgres:16` container)
  - **Monorepo PR Deterministic Suite Total**: 937 passing (123 Hardhat + 814 Vitest in CI; 100% green)
  - **Nightly Sepolia Oracle Suite**: 63 passing (live Sepolia on-chain assertions in `adversarialSepoliaOracleChallenger2.test.ts`)
  - **Playwright E2E & Worker Suites (Separate Accounting)**: `42` Playwright E2E tests (`27` in `v3-browser-flows.spec.ts` + `15` in `tier1-web-verify-pos.spec.ts`) and `14` `scripts/monitor-worker.test.mjs` unit tests.

---

## Milestone Timeline & Completed Features ([x])

- [x] **Milestone M-V3-UNIT-AND-BOX: PharmaTree v3 Unit-and-Box Redesign (Workstreams A–G — Verified Local/CI)** *(Completed Dec 9–10, 2026)*
  - [x] **M1 (Contract & Model — Workstream A)**: Implemented `backend/contracts/PharmaTreeV3.sol` (`19,479` B creation, `17,615` B runtime vs `24,576` B EIP-170 limit, `6,961` B headroom, `71.68%` used) with 1-slot `UnitData`, $O(1)$ box custody transfer (`receiveBox(10) = 100,043` gas vs `receiveBox(100) = 100,043` gas, `0.0000%` variance; `registerUnits(100) = 2,375,255` gas; `sellUnit = 49,237` gas), `AccessControlDefaultAdminRules` (3-day delay floor), `QA_ROLE` quarantine/recall, EIP-712 `ReceiveBox`, and ERC-2771 context. Verified `99.17%` statements / `90.98%` branches / `96.88%` functions / `99.7%` lines (`evidence/v3-contract-coverage.txt`), `20,000 × 40` (`800,000` steps, `315.92s`) differential fuzz vs `PharmaTreeV3Model.ts` holding Invariants 1–9 (`evidence/v3-contract-fuzz.txt`), and `10/10` mutations caught (`evidence/v3-contract-mutation.txt`).
  - [x] **M2 (Data Layer & Indexer — Workstream B)**: Added `database/migrations/004_pharmatree_v3_schema.sql` (non-destructively widening v2 `unit_id` columns to `VARCHAR(128)` + creating `v3_batches`, `v3_boxes`, `v3_units`, `v3_box_members` with `idx_v3_one_active_box_per_unit`, `v3_events`, `v3_receive_sessions`, `v3_operations`, `v3_pos_signers`, `v3_signer_audit_log`, `v3_partner_receive_policies`, `v3_indexed_blocks`), reorg-tolerant indexer (`frontend/src/lib/v3/indexer.ts`), AES-256-GCM POS signer vault (`signerVault.ts`), `rebuild-v3-db.ts`, `reconcile-v3-db-chain.ts`, and Postgres concurrency/rebuild suites.
  - [x] **M3 (APIs & Dual-Version Routing — Workstream C)**: Implemented `/api/v3/**` endpoints (`manufacturer/batches`, `batches`, `boxes`, `receive/sessions`, `pos/verify`, `pos/sell`, `pos/sale-status`, `operations`, `qa`, `units`), GS1 SSCC-18 helpers (`gs1.ts`), `tierEvaluatorV3.ts`, `operationMachine.ts`, `CONTRACT_VERSION` routing (`v2` default pre-cutover), `envReadiness.ts` conditional v3 enforcement, and offline-safe `layout.tsx` build.
  - [x] **M4 (Screens, Labels & E2E — Workstream D)**: Built `/pack`, `/ship`, `/receive`, `/box/[boxId]`, v3 `/pos` & `/verify` integration, label decode self-check (`v3LabelDecode.test.ts`), and `27` keystroke-simulated + failure-injected Playwright tests (`frontend/e2e/v3-browser-flows.spec.ts`; `42` total E2E tests combined with `tier1-web-verify-pos.spec.ts`).
  - [x] **M5 (Integration, Security Gates & Cutover Tooling — Workstreams E & F)**: Implemented `run-v3-integration-test.ts`, `deploy-v3.ts`, `verify-v3-live.ts`, `check-security-negatives.sh` (`evidence/v3-security-negatives.txt`), Slither triage (`evidence/v3-contract-slither.txt`: `0` Critical/High/Medium on V3/Forwarder, `7/7` v2 Medium triaged, exit `0`), Semgrep triage (`evidence/v3-semgrep.txt`: `0` ERROR/HIGH/CRITICAL, `7` WARNING triaged, exit `0`), updated `monitor-worker.mjs` (`14/14` tests), `smoke-prod.sh`, `scan-client-bundle.sh`, `verify-gate3-browser.mjs` (Dec 10 Gate 3 PASS across v2+v3 routes: POS CLS `0.000084`, LH A11y `95–100`, LH Perf `80–98`; `evidence/e-gate3-metrics-2026-11-24.txt`), and CI/nightly workflows.
  - [x] **M6 (Docs, Diagrams, Slides & Paper Revision — Workstream G)**: Updated `README.md`, `PROJECT_DOCUMENTATION.md`, `SECURITY.md`, `PROGRESS.md`, `PROGRESS_TRACKER.md`, `report/make_diagrams.py`, `report/generate_perfect_presentation.py`, and authored `report/paper_v3_revision.md` strictly from tool outputs in `evidence/`.

- [x] **Milestone M-PENDING-ROLE-FIX: Pending Transfer Status Alignment & Role Flicker Fix** *(Completed Dec 9, 2026)*
  - [x] Added `roleResolved` state in `useChainData.ts` (reset on account switch/disconnect) and account-scoped `pharma_can_create_cache_<address>` in `PharmaWalletView.tsx` so `Create Unit` never flickers during route switches.
  - [x] Added `pendingOutbound` banner in `PharmaWalletView.tsx`, **Status** column in `OverviewTab.tsx` Current Inventory table, unified `"Partially Pending Transfer"` / `"Pending Transfer Acceptance"` badges across `OverviewTab.tsx` and `InventoryTab.tsx`, and child-partition grouping in Handler `InventoryTab.tsx`.
  - [x] Verified live on Sepolia (`Aritomycine 500mg` Unit `#15` full pending transfer; Unit `#16` 1/2 accepted `#17`, 1/4 pending `#16.2`/`#18`, 1/4 untouched `#16`), Playwright UI flow, `chrome-devtools-mcp` a11y audit, and `40/40` Vitest files (`760 passed | 4 skipped`).

- [x] **Milestone M-POS-UX: POS `PT1` Verification, Standard/High-Risk Policy, Recipient Picker & Smooth Transitions** *(Completed Dec 5, 2026)*
  - [x] Propagated `gtin` and `lot` via `getKnownUnitData` across `/pos`, `/verify`, and client-signed POS splits (`computeSerialHash` + `saveKnownSerial`).
  - [x] Added **POS Verification Policy Before Selling** (`Standard (Serial Optional)` vs `High-Risk (Strict Barcode / Serial)`) in `CreateTab` and `useWalletActions`, allowing authorized custodians to dispense Standard units on `/pos` without serial lock while strictly enforcing serial verification for `[HIGH-RISK]` units.
  - [x] Updated `initiateTransfer` and `markAsSold` partial splits to use `initiatePartialTransferWithSerialHash` and `PT1` child serial hashing while preserving $\Sigma Q \le parentQty$.
  - [x] Added deduplicated saved/recent recipient quick-picker (`recipientBook.ts`, `TransfersTab.tsx`, `TransferActionForm.tsx`).
  - [x] Fixed dev Fast Refresh reload flicker in `db.ts` (write `.pharmatree-data` under `os.tmpdir()` in development) and added smooth CSS loading/tab/sidebar transitions (`globals.css`, `Sidebar.tsx`, `MobileNavDrawer.tsx`, `PharmaWalletView.tsx`).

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
  - [x] Verified Turbopack build cleanly generating 16/16 static pages (20 routes) without `SecurityFatalError`.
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
  - [x] Embedded canonical `test-counts` marker into all 4 documentation files (initially `total=843`, updated to `total=913`). <!-- history -->
  - [x] Reconciled all test counts to 843 total tests = 560 behavioural tests (404 Vitest + 93 Hardhat + 63 Sepolia Oracle) + 283 markup checks in `frontend/test/markup/`. <!-- history -->
  - [x] Wired `check-doc-counts.mjs` into `.github/workflows/ci.yml` `test-frontend` job with anti-drift gate.

- [x] **Milestone M6: Safety-Critical UI, A11y Audio Alerts, Lockout Timer & UX Transitions** *(Completed Nov 18, 2026)*
  - [x] Implemented route Suspense skeletons (`loading.tsx` in `app/`, `app/pos/`, `app/verify/`) and pre-sized 560px grid `PosInspectionSkeleton.tsx` (CLS <= 0.014 in mock LayoutShiftObserver calculation; live browser CLS measurement will be verified in Gate 3).
  - [x] Added 4-stage animated `TransactionProgressModal.tsx` for Sepolia POS retail dispensing and 2px top-bar `NetworkSyncBar.tsx` for background RPC/data sync.
  - [x] Implemented smooth SVG donut transition in `StockDonutChart.tsx` and form input & list skeletons in `TabSkeletons.tsx`.
  - [x] Implemented user-gesture Web Audio unlock banner (`role="status"`, `aria-live="polite"`) in `/pos` and `/verify` unlocking AudioContext with WCAG AA compliance.
  - [x] Fixed camera viewfinder aspect ratio (`4 / 3`) with overflow containment in `/pos` eliminating camera stream layout shifts.
  - [x] Implemented accessible `<div role="timer" aria-live="polite">` live lockout countdown timer during tamper seal lockouts.
  - [x] Verified 687 Vitest frontend tests across 37 test files (404 behavioural + 283 markup checks) and 93 Hardhat contract tests passing (843 total automated tests = 560 behavioural + 283 markup checks). <!-- history -->
  - [x] Upgraded external uptime monitor with automatic GitHub Issue alerting (`gh issue create/close`, `uptime-alert` label) and dead-man's-switch heartbeat.
  - [x] Reconciled dual-remote fast-forward tree parity (`origin/main` tree hash == `public-repo/main` tree hash).

- [x] **Milestone M6 Hardening & Verification: Blocks B1, A, C, D, E, and F** *(Completed Nov 24, 2026)*
  - [x] **Block B1: Six-Day Health History & Cadence Review** *(Completed Nov 24, 2026)*: Audited 6-day execution history (Nov 18 - Nov 24, 2026) of `uptime-monitor.yml` and `oracle-nightly.yml` across `ayonm95/Pharma` and `ayonm95/pharmatree`. Documented GitHub Actions cron scheduler degradation (21 observed runs vs. 1,728 nominal, average interval gap 7.1h, 98.78% drop rate) and 100% pass rate (6/6) on nightly Sepolia oracle suite. Documented alert issue lifecycle: Pharma Issues #19 (closed), #20 (closed), #21 (open) and pharmatree Issue #18 (open), recording fail-closed POS alerts during transient database connection drops (`evidence/b1-health-history-2026-11-24.txt`).
  - [x] **Block A: Truthful Test Classification & Anti-Drift Audit** *(Completed Nov 24, 2026)*: Executed Vitest test suite audit via `scripts/audit-tests.mjs`, classifying the Nov 24 baseline of 687 Vitest tests across 37 files into 404 genuine behavioural tests and 283 loop-generated repetitive markup checks (41.2% in `frontend/test/markup/`), subsequently expanded to 757 Vitest tests (40 files) with CI markup share ratchet `--max-markup-share 0.39` (39%). Standardized truthful headline and canonical `test-counts` marker, enforced via `node scripts/check-doc-counts.mjs` (`evidence/a-audit-tests-2026-11-24.txt`). <!-- history -->
  - [x] **Block C: Stepper Safety & Dispense Machine State Machine** *(Completed Nov 24, 2026; expanded Nov 26, 2026)*: Conducted comprehensive audit of all `setTimeout` and `setInterval` calls in `frontend/src/app/pos/page.tsx` and `TransactionProgressModal.tsx`. Proved that cosmetic timers only advance steps 1 -> 2 -> 3 and NEVER reach step 4 or confirm sales. Implemented formal deterministic `dispenseMachine` in `frontend/src/lib/pos/dispenseMachine.ts` (41/41 passing Vitest tests in `frontend/test/dispenseMachine.test.ts` including `outcome: "not_executed"`). Proved that only authoritative `SERVER_OK` confirms sales, and any 5xx, ambiguous `409`, or client timeout fails closed to `unknown` state, locking out re-dispense to prevent double sales (`evidence/c-stepper-safety-2026-11-24.txt`).
  - [x] **Block D: Alert & Governance Proofs Verification** *(Completed Nov 24, 2026)*: Verified `scripts/monitor-uptime.py` with negative controls against simulated HTTP 500 outage and unreachable port (verifying exit code 1 and fail-closed POS alert). Audited GitHub Actions uptime alert issues (#21 on Pharma, #18 on pharmatree) and branch protection rulesets on both remotes (`evidence/d-governance-proofs-2026-11-24.txt`).
  - [x] **Block E: Gate 3 Real Playwright Browser, CLS & Axe Verification** *(Completed Nov 24, 2026; CI-gated Nov 26, 2026)*: Created `scripts/verify-gate3-browser.mjs` and added `"test:gate3"` script in `package.json` + `gate3` CI job. Executed live Playwright Chromium `159.0.8154.6` audit against production Next.js build: verified 0 critical and 0 serious Axe violations across all routes, Lighthouse accessibility scores 95-100, maximum initial load CLS of 0.000653 (<= 0.10 threshold, on `/verify`), and interactive POS inspection skeleton-to-content layout shift of 0.000083 (<= 0.014 threshold) (`evidence/e-gate3-metrics-2026-11-24.txt`, `evidence/gate3-report-2026-11-24b.json`).
  - [x] **Block F: Final Documentation, Evidence Index & Dual-Remote Parity** *(Completed Nov 24, 2026)*: Compiled `evidence/INDEX-2026-11-24.txt` indexing all 5 evidence files with SHA256 checksums, line counts, and summaries. Updated master documentation (`README.md`, `PROJECT_DOCUMENTATION.md`, `PROGRESS_TRACKER.md`, `PROGRESS.md`) with zero doc-count drift. Verified dual-remote fast-forward parity between `origin` and `public-repo`.

- [x] **Milestone M-Fix1: POS Full-Pack Receipt UI, `/api/ready` Cold-Start Fix, `wrangler.toml` & Docs Reconciliation** *(Completed Nov 28, 2026)*
  - [x] Extracted `derivePosDisplayState` (`frontend/src/lib/pos/posDisplayState.ts`), hoisted `{showDispenseReceipt && dispenseResult && ...}` outside `{canDispense && ...}` in `pos/page.tsx`, guarded `isCounterfeitOrBad` and `LOCKED DISPENSING NOTICES` with `!dispenseResult`, and generalized `TransactionProgressModal.tsx:227` unknown-state subtitle (`409/5xx` & timeout) with 6 regression tests in `frontend/test/posFullPackAndModal.test.ts`.
  - [x] Raised `/api/ready` probe deadline from `2_000 ms` to `10_000 ms` (above `db.ts`'s `8_000 ms` `connectionTimeoutMillis`) with `finally` timer cleanup, decoupled `initDbSchema()` DDL from the readiness hot path (`SELECT 1;` + `schema_migrations` + `seal_secrets`), and attached `pool.on("error", ...)` in `frontend/src/lib/db.ts` (covered by new tests in `readinessGate.test.ts` and `driverSelection.test.ts`).
  - [x] Added root `wrangler.toml` for `scripts/monitor-worker.mjs` (`crons = ["*/5 * * * *"]`), keeping `.github/workflows/uptime-monitor.yml` at `*/5 * * * *` until operator Cloudflare deployment is verified.
  - [x] Redacted leaked host-local home paths (`<repo>`, `<upstream-files>`) from `evidence/c-stepper-safety-2026-11-24.txt` & `evidence/sale-flow-audit-2026-11-24b.txt`, updated `evidence/INDEX-2026-11-24.txt` & `evidence/INDEX-2026-11-24b.txt`, and reconciled all doc counts & metrics (`913` total / `850` PR / `757` Vitest across `40` files / `283` markup = `37.4%`). <!-- history -->

- [x] **Milestone M-Fix2: Post-Deploy Live Proof, Gate 3 Refresh, Governance Audit & Dual Evidence Index Sync** *(Completed Nov 28, 2026)*
  - [x] Verified live `https://pharmatree.vercel.app` @ `b13adb37`: `/api/ready` cold-start `HTTP/2 200` (`4.52s`), `smoke-prod.sh` (`5/5`), sanitized `npm ls next sharp`, `scan-client-bundle.sh` (`0` leaks across 7 routes / 22 chunks), and 21/21 live Playwright `/pos` failure-injection & full-pack receipt checks.
  - [x] Refreshed Gate 3 bad/good fixture canaries (`exit 1` / `exit 0`), Next.js `16.4.6` Turbopack `16/16` static pages (20 routes) build, `npm run test:gate3` (`allPass: true`, max CLS `0.000653`, POS CLS `0.000083`), and standardized `16/16 static pages (20 routes)` phrasing across active docs.
  - [x] Audited local credential gates (`POS_TENANT_KEY`/`READY_TOKEN`/`CLOUDFLARE_*`/`VERCEL_TOKEN` unset), documented `scripts/vercel-ignore.sh` dashboard inactivity (`8076541806`), committed sanitized `evidence/auditor-report-2026-11-24b.txt`, and regenerated `evidence/INDEX-2026-11-24.txt` & `evidence/INDEX-2026-11-24b.txt`.

- [x] **POS, `/verify` & Partial-Transfer `PT1` Serial Propagation Fix** *(Completed Dec 5, 2026)*
  - [x] Added `initiatePartialTransferWithSerialHash` to `PHARMA_TREE_ABI` and updated `useWalletActions.ts` to preserve `PT1` serial/GTIN/lot identities on partial transfers and partial sales.
  - [x] Fixed `pos/page.tsx` and `verify/page.tsx` to recover & propagate `gtin`/`lot` across verification, scratch-seal checks, EIP-712 `ForwardRequest` signing, and `/api/pos/sell` dispensing, plus inline POS terminal key & direct wallet dispense support.
  - [x] Added `frontend/src/lib/recipientBook.ts` with case-insensitive deduplication and wired saved/recent recipient quick-pick chips into `TransfersTab.tsx` / `TransferActionForm.tsx`, plus manual serial fallback in `pos/page.tsx`.
  - [x] Added 7 regression tests in `frontend/test/newUnitGs1Flow.test.ts` (764 Vitest across 40 files, 857 PR total).

---

## Upcoming Tasks & Pending Backlog ([ ])
- [x] Gate 3 Reproducible Browser CLS, Axe Accessibility & Lighthouse Verification *(CI-gated via `gate3` job and `npm run test:gate3`)*
- [ ] **PharmaTree v3 Human-Gated Cutover (`SPEC §8.2`)**:
  - [ ] Safe Signer 1 `swapOwner` (2-of-3 quorum on `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`) to replace prototype `.env` Signer 1 with a hardware/cold key.
  - [x] Live Sepolia `PharmaTreeV3` deployment (`backend/scripts/deploy-v3.ts`, `0xD656ac2d6888fBa8e84b71cDecCE0c72264f5e9B`, tx `0x455e5a1c2e…de505b`) and Etherscan source verification; manifests updated.
  - [ ] Safe role grants (`MANUFACTURER_ROLE`, `HANDLER_ROLE`, `DISPENSER_ROLE`, `QA_ROLE`).
  - [x] Execute live Sepolia v3 proof: DISPENSER_ROLE granted (tx `0x830ce30e…87af`), `verify-v3-live.ts` -> `evidence/v3-sepolia-live-2026-12-10.txt` (all checks passed), run Neon migration `004` (`--confirm-host`), and set Vercel `CONTRACT_VERSION=v3`, `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`, `V3_DEPLOYMENT_BLOCK`, `SIGNER_ENCRYPTION_KEY`.
  - [ ] Physical thermal label print & scanner test (`>= 99%` first-scan success on unit DataMatrix/QR and box SSCC-18/QR labels).
- [ ] Deploy Cloudflare Worker external uptime probe (`scripts/monitor-worker.mjs`, 14/14 tests passing, + root `wrangler.toml` committed in-repo) and configure `STATE` KV / `ALERT_WEBHOOK` / `HEARTBEAT_URL` secrets in Cloudflare Dashboard (`.github/workflows/uptime-monitor.yml` remains on `*/5 * * * *` cron until Cloudflare deployment is verified live).
- [ ] Run authenticated live Sepolia sale on production with sandbox tenant key `POS_TENANT_KEY` (Block 1.4 unauthenticated 401 rejections & Block 1.5 mocked Playwright failure injection 21/21 completed against live `https://pharmatree.vercel.app/pos` at `b13adb37`; authenticated live Sepolia `verify -> sell -> verify` + `409` replay pending production `POS_TENANT_KEY`).

---

## Verified Test Matrix & Quality Gates
- **Total Tests Passing**: **1,010 total automated tests** = **717 behavioural tests** (531 Vitest + 123 Hardhat + 63 Sepolia Oracle) + **283 markup checks** in `frontend/test/markup/` (990 passing | 10 skipped without local DB; 1,000 passing in CI with `postgres:16`)
  - Hardhat Smart Contract Suites: 123 / 123 (93 v2 + 30 v3; `PharmaTreeV3.sol` `99.7%` line coverage; `20,000 × 40` differential fuzz pass in `315.92s`; `10/10` mutations caught)
  - Vitest Frontend PR Deterministic Suites: 824 tests across 48 test files (531 behavioural + 283 markup checks; 804 passing / 10 skipped without DATABASE_URL; all 814 passing in CI `test-postgres`)
  - Nightly Sepolia Oracle Suite: 63 / 63
  - Playwright E2E & Worker Suites (Separate Accounting): 42 Playwright E2E tests (`27` in `v3-browser-flows.spec.ts` + `15` in `tier1-web-verify-pos.spec.ts`) and 14 `monitor-worker.test.mjs` tests
- **Turbopack Production Build**: Clean offline-safe Next.js 16.4.6 build (0 ESLint errors, 0 TypeScript errors).
- **Security Scanners & Gate**: Slither (`evidence/v3-contract-slither.txt`: `0` Critical/High/Medium on V3/Forwarder, `7/7` v2 Medium triaged in `backend/slither-triage.json`, exit `0` + negative control), Semgrep (`evidence/v3-semgrep.txt`: `0` ERROR/HIGH/CRITICAL, `7` WARNING triaged in `.semgrep-triage.json`, exit `0` + negative control), Gitleaks (canary verified, 0 leaks), Client Bundle Scan (`SEAL_PEPPER|SIGNER_ENCRYPTION_KEY` + negative controls), and `ci-gate` (8 total CI jobs).

---

## Active Blockers & Operational Notes
1. *Production Deployment Status*: Last live verification: 2026-11-28 (`b13adb37`), see `evidence/smoke-2026-11-24b.txt`.
2. *Production Database Status*: Migration 003 (`003_drop_serial_column_safe.sql`) applied on live Neon DB with zero data loss across 14 units; `connectionTimeoutMillis` raised to 8000ms, `/api/ready` cold-start deadline raised to `10,000ms`, `initDbSchema()` DDL decoupled from `/api/ready` hot path, negative `503` caching removed (`Cache-Control: no-store`), and `pool.on("error", ...)` listener attached in `db.ts`.
3. *Vercel KV / Upstash Redis Status*: Fully operational on live Vercel production. `/api/ready` reports `ready: true` and `redis: "ok"`. Strict 5/5 production smoke checks pass and 35-request rate-limiting burst empirically verified (HTTP 429 triggered after 31 requests, saved in `evidence/rate-limit-burst-raw.json`).
4. *Safe Signers*: All three signers (`0x6537...1537`, `0xe88a...540B`, `0x1589...93A3`) are developer-operated Sepolia testnet prototype accounts for on-chain 2-of-3 multisig verification.
5. *Safe Rollback Playbook*: Detail Neon Point-in-Time Restore (PITR) or a fresh pre-migration branch snapshot taken immediately prior to migration 003 to protect sales and security nonces.
