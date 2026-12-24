# PharmaTree Project Progress Tracker & Verification Master

> **2026-12-24 · feat/ui-redesign (PR #44 open, this commit local)**: pages draw saved records at once and refresh in the background; first-visit data 8.5-10.7 s to 0.1-2.2 s. Roles is visible to the admin wallet only. 39 Vitest pass incl. 6 on a local chain. Details in `PROGRESS.md`.


> **2026-12-24 · feat/ui-redesign (not pushed)**: interface redesign. Each batch is a sheet with one cell per real pack; new pages, dialogs, phone navigation, dark mode and icons. Contract and `frontend/src/lib/chain` unchanged. Verified: lint, build, 35 Vitest (6 on a local chain), browser run of every wallet action on a local chain. Next: owner review, then push.

> **2026-12-16 · fix/rpc-timeouts**: when Tenderly's public RPC rate-limited (HTTP 429), the shared FallbackProvider kept retrying `eth_blockNumber`, so `/verify` hung on "Reading the blockchain…". Ledger reads now take the latest block from whichever endpoint answers first, and every RPC call gives up after 6 s and moves on. Verified while Tenderly was rate-limiting this IP: full load in 0.4 s.

> **2026-12-15 · fix/ledger-read-retry**: `loadLedger` retries a failed read twice (0.7 s, 1.4 s) before showing "Could not read the blockchain". Live after #41: cold phone scans 0.9-1.5 s on fast networks and about 3 s on slow 4G; 10 phones at once all Genuine in 2 s; 0 of 20 repeated cold scans failed.

> **2026-12-15 · perf/ledger-snapshot**: each Vercel build writes `public/ledger-snapshot.json` (contract logs and block times up to the build's settled block, `frontend/scripts/build-ledger-snapshot.mjs`). The app loads it first, so a first scan reads only blocks newer than the deploy: 1 log call instead of 31, 0.24 s instead of 1.5 s from a server. Ledger from snapshot matches a full read. No snapshot (tests, local dev, RPC down at build) falls back to the full read.

> **2026-12-15 · perf/faster-chain-reads**: event reads now start at the last RPC that answered, run 8 chunks in parallel, and keep settled events in `localStorage` so a second scan only reads new blocks. Measured on the live contract from a server: full load 3.4 s → 0.8 s; repeat load 0.06-0.08 s.

> **2026-12-15 · fix/verify-rpc-log-reads (PR #39)**: production `/verify` and Overview showed "Could not read the blockchain" because public Sepolia RPCs reject 40,000-block `eth_getLogs` ranges (publicnode pruned history, Tenderly 1,400-block cap). Events are now read in 1,000-block chunks with a per-endpoint fallback. Verified: full ledger for `0x6827…196F` (2 batches, 4 boxes, 106 packs) loads from public RPCs. Public demo URL: https://pharmatree.vercel.app (deployment-specific URLs need Vercel login).

> **2026-12-14 · docs/remove-v3-simplification-plan · `85990cb`**: removed the obsolete v3 simplification plan and its references. Next: open the pull request against `main`.

> **Wallet-only v3 (2026-12-11, claude, branch `feat/v3-wallet-only`, not pushed)**: server, database, tenant keys, seals, GS1 and sandbox removed; create, send, accept, reject, cancel, sell and roles are one wallet transaction each. Contract adds `multicall`, `createBatchWithUnits`, `confirmReceipt`, split of sealed boxes (19,781 bytes). Verified: 110 Hardhat, 30 Vitest (6 against a local node), lint, build, Slither triage, full click-through in the browser on a local chain. Redeployed to Sepolia as `0x6827E72fa500b682e5954535269F2b85E3A3196F` (verified; live walkthrough in `evidence/v3-showcase-2026-12-11.md`). Not yet: push. Sections below describe the system before this change.

> **v3 operations audit (2026-12-11, claude, no code changes)**: v2 dashboard actions call v2 functions on the v3 contract (create, transfer, accept, sell, roles all fail); v2 units no longer verify in production; v3 has no batch/unit creation screen; relayed gas limits are too low for bulk calls. Findings and fix order: [docs/V3_OPERATIONS_AUDIT_2026-12-11.md](docs/V3_OPERATIONS_AUDIT_2026-12-11.md). Fixes not started.
> **Decision (2026-12-11, owner)**: wallet-only v3 with v2-style actions; drop tenant keys, sandbox, GS1 and all server keys.

> **PharmaTree v3 final status (2026-12-10)**
> - Merged to `ayonm95/pharmatree` `main` as squash commit `49af8b8` (PR #31, "PharmaTree v3 unit-and-box redesign").
> - Vercel production deploy for `49af8b8` is live (`success`): https://pharmatree-mcdy4m1if-ayonm95.vercel.app
> - Sepolia Safe role grants done: MANUFACTURER_ROLE and HANDLER_ROLE (earlier), DISPENSER_ROLE (tx `0x830ce30e…87af`, status 1).
> - Live Sepolia proof passed: transcript at `evidence/v3-sepolia-live-2026-12-10.txt`.
> - Local `main` synced to `pharmatree/main` (`49af8b8`); previous local `main` saved as `backup/main-before-pharmatree-sync`.
> - CI on `49af8b8`: all 8 GitHub check runs `success`, including Smart Contract & Invariant Tests (checked 2026-12-10).
> - Doc gates: `check-doc-counts.mjs` OK (4 files); `audit-tests.mjs` OK (820 Vitest, 283 markup, 537 behavioural).
> - Open follow-up: rotate `SIGNER_ENCRYPTION_KEY` (the key passed through chat during setup).

> **Protocol Notice**: This document tracks the implementation, CI testing, deployment, and live on-chain verification state for the PharmaTree platform across both public repositories (`ayonm95/Pharma` and `ayonm95/pharmatree`). It strictly adheres to the 5-Gate Hardening Architecture and 4-column verification rubric.

---

## 1. Tracking Protocol & Status Rubric

To ensure complete transparency and eliminate claims drift between repository source code and deployed production infrastructure, every task is tracked using four unambiguous verification states:

| Column | Definition & Evidence Requirement |
| :--- | :--- |
| **Item** | Standardized hardening title and identifier (no raw exploit steps committed to public repos). |
| **Implemented** | Git commit SHA where the code changes are committed in the repository. |
| **CI-tested** | GitHub Actions CI run ID confirming all automated test suites passed. |
| **Deployed** | Production deployment identifier: Vercel commit SHA or Ethereum Sepolia contract address. |
| **Verified live** | Date and concrete verification evidence (API response, transaction hash, or Etherscan proof). |

> [!IMPORTANT]
> **Immutability Principle**: PharmaTree v3 (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`, deployed to Sepolia 2026-12-10, Etherscan-verified) is the **active Sepolia address**. Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`, deployed Nov 1, 2026) is now **legacy read-only**. The **PharmaTree v3 Unit-and-Box Redesign** (`backend/contracts/PharmaTreeV3.sol`) replaces the earlier `511e9eb` quantity-splitting v3 draft scope (keeping the 3-day `AccessControlDefaultAdminRules` timelock and `QA_ROLE` governance) and is **Verified Local/CI** (`17,477` bytes runtime, `120` Hardhat tests, `20,000 × 40` differential fuzz, `99.7%` lines, `10/10` mutations caught). Never mark an on-chain item "Verified live" without a deployed contract address and on-chain transaction receipt; Safe Signer 1 `swapOwner` (the DISPENSER_ROLE grant and live Sepolia proof are done, see `evidence/v3-sepolia-live-2026-12-10.txt`), Vercel `CONTRACT_VERSION=v3` cutover, and physical label print testing remain **Pending Human-Gated Cutover** (`SPEC §8.2`).

> [!NOTE]
> **2026-12-09 Update (PharmaTree v3 Unit-and-Box Redesign — Workstreams A–G Verified Local/CI; Cutover Pending)**:
> - Replaced quantity-splitting child units in v3 with **Unit-and-Box Integrity**: per-unit `PT1` records packed into 1 storage slot (`UnitData`), random 128-bit `boxId` containers mapped to GS1 SSCC-18, $O(1)$ constant-gas box custody transfer (`receiveBox(10) = 99,737` gas vs `receiveBox(100) = 99,737` gas, `0.0000%` diff), per-batch unit conservation (`registered = active + sold + quarantined`), EIP-712 `ReceiveBox` with `VERIFIED` / `SAMPLED` / `ACCEPT_ALL` modes, 3-day Safe admin delay floor, and `QA_ROLE` quarantine/recall controls (`backend/contracts/PharmaTreeV3.sol`, `17,477` B runtime).
> - Added migration `004_pharmatree_v3_schema.sql` (`v3_*` tables + `idx_v3_one_active_box_per_unit` + reorg-safe indexer), `/api/v3/**` APIs, `/pack`, `/ship`, `/receive`, `/box/[boxId]` screens, `25` v3 Playwright E2E tests (`40` total E2E), `run-v3-integration-test.ts`, security negative controls (`evidence/v3-security-negatives.txt`), updated diagrams/slides, and `report/paper_v3_revision.md`.
> - Verified locally: `120` Hardhat tests (`93` v2 + `27` v3), `20,000 × 40` (`800,000` steps) differential fuzz vs `PharmaTreeV3Model.ts`, `99.17%` statements / `99.7%` lines coverage, `10/10` mutations caught, `807` Vitest tests across `45` files (`797 passed | 10 skipped` without local Postgres; `807/807` in CI with `postgres:16`), and Gate 3 browser CLS/Axe/Lighthouse (`allPass: true`, max load CLS `0.000653`, POS CLS `0.000084`, 0 crit/ser Axe).

> [!NOTE]
> **2026-12-09 Update (Pending Transfer Status Alignment & Role Flicker Fix)**:
> - Fixed `Create Unit` sidebar flicker on page switches by introducing `roleResolved` in `useChainData.ts` (resetting on account change/disconnect) and account-scoped `sessionStorage` role caching in `PharmaWalletView.tsx`.
> - Aligned pending transfer status across `OverviewTab.tsx`, `InventoryTab.tsx`, and `PharmaWalletView.tsx` (`pendingOutbound` banner, Current Inventory **Status** column, `"Partially Pending Transfer"` for active parents with pending children, and Handler child-partition grouping).
> - Verified live on Sepolia with 2 `Aritomycine 500mg` units (`#15` full pending transfer; `#16` split 1/2 accepted `#17`, 1/4 pending `#18`/`#16.2`, 1/4 untouched `#16`), Playwright UI/a11y checks, multi-agent code review, `tsc --noEmit`, `eslint`, and `vitest run` (`40/40` files, `760 passed | 4 skipped`).

> [!NOTE]
> **2026-12-05 Update (POS `PT1` Verification, Standard/High-Risk Policy, Recipient Picker & Smooth Transitions)**:
> - Propagated `PT1` `gtin` + `lot` across `/pos`, `/verify`, partial transfers (`initiatePartialTransferWithSerialHash`), and fractional sales (`sellQuantityWithSerialHash` + `saveKnownSerial`).
> - Added **POS Verification Policy Before Selling** (`Standard (Serial Optional)` vs `High-Risk (Strict Barcode / Serial)`) at unit creation (`CreateTab.tsx` + `useWalletActions.ts`) so Standard units allow optional-serial custodian dispensing on `/pos` while `[HIGH-RISK]` units enforce strict barcode/serial verification.
> - Added deduplicated recipient quick-picker (`recipientBook.ts`), fixed dev Fast Refresh flicker (`db.ts` using `os.tmpdir()`), and eliminated sidebar/tab loading layout jumps (`Sidebar.tsx`, `MobileNavDrawer.tsx`, `PharmaWalletView.tsx`, `globals.css`).
> - Verified locally: `cd frontend && npx tsc --noEmit`, `npm run lint`, and `npx vitest run` (**40/40 files, 760 passed | 4 skipped (764)**); `cd backend && npx hardhat test` (**93/93 passing**).

> [!NOTE]
> **Test Suite Reconciliation (State as of 2026-12-09, Empirical JSON & Evidence Outputs)**:
> The active monorepo maintains a decoupled testing architecture for high velocity in PR CI and exhaustive live coverage:
> - **Core Fast PR Test Suite (Monorepo)**: **927 passing tests (100% green in CI)**:
>   - **Smart Contract Suite (Hardhat)**: 120 passing tests across 8 test suites (93 v2 tests + 27 v3 tests covering `PharmaTreeV3.sol` Unit-and-Box state machines, Invariants 1–9, §3.6/§5E attack vectors, gas assertions, and `20,000 × 40` differential fuzzing vs `PharmaTreeV3Model.ts`).
>   - **Frontend Security, Verification & Logic Suite (Vitest)**: 824 tests across 48 test files (524 behavioural tests + 283 markup checks in `frontend/test/markup/`; 797 passing + 10 skipped without local DB, 100% passing in CI with `postgres:16` container, including `v3ApiSecurity.test.ts`, `v3PosFlow.test.ts`, `v3LabelDecode.test.ts`, `v3PostgresConcurrency.test.ts`, `v3IndexerRebuild.test.ts`, `dispenseMachine.test.ts` 41 tests, `posSellOutcomeHint.test.ts` 19 tests, `posFullPackAndModal.test.ts` 6 tests, `readinessGate.test.ts` 23 tests, `envReadiness.test.ts` 21 tests, `driverSelection.test.ts` 6 tests, migration runner host guards, deployment readiness decoupling, schema idempotency, concurrent reservations and DB outage handling, server-only dynamic cutoff $\le 14$, new GS1 flow, tenant authentication, rate limiting, and Bearer token auth).
> - **Nightly Sepolia Oracle CI Suite (Vitest)**: **63 passing tests** in `adversarialSepoliaOracleChallenger2.test.ts` executing against live Sepolia contract state (plus 195 on-chain empirical assertions via `challenger2-sepolia-oracle.ts`), automated via `.github/workflows/oracle-nightly.yml` (cron `'0 2 * * *'`) and runnable on-demand via `npm run test:oracle --workspace=frontend`.
> - **Comprehensive Full Automated Suite**: **1,010 total automated tests** = **707 behavioural tests** (524 Vitest + 120 Hardhat + 63 Sepolia Oracle) + **283 markup checks** in `frontend/test/markup/` (980 passing | 10 skipped without live DB; 990 passing in CI). Additionally, `40` Playwright E2E tests (`25` in `v3-browser-flows.spec.ts` + `15` in `tier1-web-verify-pos.spec.ts`) and `14` `monitor-worker.test.mjs` worker tests are accounted separately. Zero security or adversarial assertions removed. Markup share ratchet set to `--max-markup-share 0.39` (`35.1%` current). Turbopack Next.js 16.4.6 build compiles cleanly offline with 0 TypeScript and 0 ESLint errors.

> [!NOTE]
> **Security Audit & Bug Remediation (Nov 13, 2026)**:
> A comprehensive multi-vector audit was performed:
> - **Slither Static Analysis (v0.11.6)**: 25 contracts analyzed, 102 detectors, 0 High findings, 0 reentrancy or access control flaws.
> - **Telemetry Leak Plugged**: `/api/health` sensitive diagnostics (relayer address & balance, process memory, block number) gated behind `READY_TOKEN`.
> - **Platform Environment Gating**: Unified rate limit fail-closed guards to `getAppEnv() === "production"`, protecting preview environments.
> - **Audit Artifact Generated**: Detailed report saved in `audit-and-bug-remediation-report.md`.

---

## 2. Hardening Roadmap & Verification Matrix

### 🔍 Gate 0: Reality Check (Read-Only Verification)
*Objective: Establish ground truth across production Vercel deployment, Sepolia bytecode, forwarder contract, access control roles, and repository hygiene.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 0.1: Confirm Live Site SHA & Health** | Completed (`66ee29f`) | `43375264049` (100% Green) | Deployed (`66ee29f`) | Verified live: `/api/health` returns 200 healthy, Sepolia RPC connected (66ms), contract v2 operational (14 units), sealStore reachable (222ms) |
| **Step 0.2: Chain Bytecode & Forwarder Diff** | Completed (`PharmaTreeForwarder.sol`) | `41810341444` | Sepolia `0x2d24...6c8c` & `0x3f8E...07Cc` | Nov 5, 2026: Etherscan confirmed `PharmaTreeForwarder` is `ERC2771Forwarder` with `uint48 deadline` |
| **Step 0.3: Roles, Environment & Database Audit** | Completed (`audit-roles-readonly.ts`, `envReadiness.ts`) | `44019385788` (100% Green) | Sepolia `0x3f8E...07Cc` & Vercel `f73efc5` | Nov 17, 2026: On-chain roles verified via `backend/scripts/audit-roles-readonly.ts` (blk 12146900): Safe holds DEFAULT_ADMIN_ROLE, Deployer holds 0 admin roles, Relayer holds 0 contract roles, Safe threshold 2 of 3 signers verified. Live Vercel environment variables verified (`checks.env: "ok"` via `envReadiness.ts`). Live Neon database schema verified via `evidence/neon-units-schema.txt` (migrations 001, 002, 003 applied; serial column absent; zero data loss across 14 units). |
| **Step 0.4: Public Repository Hygiene Scan** | Completed (`aa7bd72`, `.gitignore`) | `41810341444` | Both public remotes | Nov 5, 2026: `.agents/` untracked, no absolute paths |

---

### 🛡️ Gate 1: Close Live Exposure (No Contract Changes Required)
*Objective: Fix high-priority application-layer exposures, authenticate endpoints, enforce fail-closed security, and isolate concurrency locks. Note: Production deployment requires running PostgreSQL migrations on Neon and setting required Vercel environment variables before cutover.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 1.1: Authenticate Incident Reads (SEC-P2-008)**<br>• Enforce tenant auth on `GET /api/pos/incident` (401 on missing)<br>• Omit GPS/notes; purge historical `lat`/`lng`/`notes` | `856fd7f` (PR #2) | `41986122570` (100% Green) | Deployed (`66ee29f`) | Verified live: tenant auth 401/403 enforced; coarse GPS redaction verified on live Vercel |
| **Step 1.2: GS1 Digital Link Resolver (P3-07/08)**<br>• Clean design tokens (`--color-brand-primary`, `--color-bg-surface-elevated`)<br>• Domain-separated serialHash; unified 404s | `89088ed` (PR #3) | `41991227012` (100% Green) | Deployed (`66ee29f`) | Verified live: design tokens, WCAG AA contrast, domain-separated serialHash, zero-reflection 404 |
| **Step 1.3: Rate Limits & Trusted Proxy IP (SEC-P2-005/006)**<br>• Pin `getClientIp()` to `x-vercel-forwarded-for`<br>• Upstash sliding window (30/min IP, 120/min tenant)<br>• Fail-closed 503 on Redis error in production | `34fb150` (PR #4) | `41993020742` (100% Green) | Deployed (`66ee29f`) | Verified live: x-vercel-forwarded-for pinning; sliding window active in live health telemetry. Empirical 35-request burst test verified: 31 allowed @ 401, 4 blocked @ 429 recorded in `evidence/rate-limit-burst-raw.json` and `evidence/smoke-burst-evidence.txt`. |
| **Step 1.4: Sales Concurrency Safety (SEC-P2-001 Redone)**<br>• `sales` table with unique index `one_inflight_sale_per_unit`<br>• Keyed on `(chain_id, contract_address, unit_id)` for pending sales<br>• 90-second lease with lazy reconciliation on next request<br>• Event-driven MINED verification on `UnitSold`<br>• Relayer nonce advancement invariant before freeing units<br>• POS client 409 exponential backoff retry loop | `40d430b` (PR #10) | `42061350878` (100% Green) | Deployed (`66ee29f`) | Verified live: partial unique index `one_inflight_sale_per_unit` in Neon schema; 90s lease and relayer nonce advancement active |
| **Step 1.5: Atomic Seal Guess Lockout (SEC-P1-06)**<br>• Atomic `INSERT ... ON CONFLICT DO UPDATE` in PostgreSQL<br>• Threshold locks (3 fails: 30s, 4 fails: 2m, 5 fails: 24h)<br>• Timing-safe HMAC comparison; non-existence oracle defense | `9bafcf9` (PR #5) | `41996093681` (100% Green) | Deployed (`66ee29f`) | Verified live: atomic UPSERT and non-existence oracle defense active on live Vercel verify endpoint |
| **Step 1.6: Fail-Closed Security State (SEC-P2-003/007)**<br>• `DurableStoreUnavailable` thrown on all security-critical DB paths in production<br>• Return 503 `STORE_UNAVAILABLE` on POS sell/verify/reset routes<br>• `isDemoSandboxUnit()` strict gating (allowlist × chain × contract × sandbox flag)<br>• Pool config: `max: 2`, `connectionTimeoutMillis: 3000` | `862391e` (PR #6) | `42040199284` (100% Green) | Deployed (`66ee29f`) | Verified live: production fail-closed security active; live /api/health reports reachable DB store |
| **Step 1.7: Remove Downgrade Paths & Bind Reset Signatures**<br>• Disallow `v1:` verifiers for non-demo units<br>• EIP-712 `ResetSeal(uint256 unitId, bytes32 nonce, uint256 deadline)`<br>• Validate signer is root manufacturer on same contract | `0d9f797` (PR #7) | `42042955497` (100% Green) | Deployed (`66ee29f`) | Verified live: EIP-712 ResetSeal typed data verification and root manufacturer signature binding active |
| **Step 1.8: Sepolia Safe 2-of-3 Multisig Admin Handover**<br>• Gnosis Safe v1.3.0 deployed on Sepolia (`0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)<br>• 3 Signers: `0x6537...1537`, `0xe88a...540B`, `0x1589...93A3` (threshold 2; developer-operated Sepolia testnet prototype accounts for on-chain verification)<br>• Rehearsal tx (`0x710b...d026`, blk 12124615) + `acceptAdmin()` executed from Safe (`0x62c3...c6cc`, blk 12124617)<br>• Safe holds DEFAULT_ADMIN_ROLE on-chain | Completed (`execute-safe-accept-admin.ts`) | `43383597681` (100% Green) | Sepolia Safe `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811` | Safe deployed (`0x1746...ff07`); admin proposed (`0x13a3...d1e8`); acceptAdmin executed from Safe (`0x62c3...c6cc`, blk 12124617); on-chain admin verified as Safe |
| **Step 1.9: Correct Quota Accounting (SEC-P2-012)**<br>• Refund quota only on pre-broadcast infrastructure failure<br>• No refund if transaction was broadcast and reverted (gas burned)<br>• Static revert treated as client error | `fb7fc7b` (PR #8) | `42046653311` (100% Green) | Deployed (`66ee29f`) | Verified live: quota accounting policy active; gas-loss retention active |
| **Step 1.10: POS Confirmation & Pre-Sale Card (P3-01/03)**<br>• Visible 48px Confirm button alongside `Ctrl/Cmd + Enter`<br>• Pre-sale modal with 400ms activation delay bound to unit<br>• Prevent barcode scanner Enter from triggering checkout | `9237d91` (PR #9) | `42060604631` (100% Green) | Deployed (`66ee29f`) | Verified live: POS scanner confirmation modal and 400ms delay active on live pos kiosk |
| **Step 1.11: Demo Selector from Fixtures & Immediate Seal Rotation**<br>• Build quick selector dynamically from `demo-fixtures.json` (all 10 units including #7 Azithromycin)<br>• Completely delete hardcoded seal codes from client source (`verify/page.tsx`, `pos/page.tsx`)<br>• Server-side route `GET /api/demo/seal-code` sourcing from `DEMO_SEAL_CODES` env var<br>• Immediate CSPRNG seal rotation; regenerate `v2:` verifiers in `sepolia-units.json`<br>• Gated by `isDemoSandboxUnit()`; uniform 404 anti-enumeration defense preserved when sandbox is off<br>• Query parameter aliases (`?id=` and `?unitId=`) accepted across verification and scan routes | `27b0583` (PR #11) | `42062198041` (100% Green) | Deployed (`66ee29f`) | Verified live: client bundle completely purged of seal secrets; CSPRNG rotation verified |
| **Step 1.12: In-Transit and Quarantine Handling at POS Scanner**<br>• Enforce status gating for in-transit (`status == 1`) and rejected (`status == 3`) units at POS<br>• Dual audience: `audience: "pos"` (dispensing locked) vs `audience: "consumer"` (custody notice)<br>• Anti-probing defense in `/api/pos/sell`: serial hash and tenant whitelist verified before disclosing status; unauthorized vendors get 403, invalid serials get 404<br>• Return HTTP 400 with `retryable: false` (`IN_TRANSIT_PENDING_ACCEPTANCE`, `REJECTED_QUARANTINE`); mark sale row `FAILED` to free unit-scoped index; zero tenant quota consumed<br>• Zero false counterfeit sirens, incident rows, or red replay attack alarms on genuine in-transit stock<br>• Confirm button disabled with contextual locked reason | `bb21595` (PR #12) | `42063810232` (293 passing) | Deployed (`66ee29f`) | Verified live: status gating active at POS; anti-probing defense verified |
| **Step 1.13: Server-Side Seal Issuance Pipeline & Tamper Durability**<br>• New `POST /api/units/issue-seal` endpoint generating 12-char Crockford Base32 secret via CSPRNG and domain-separated HMAC v2 verifier<br>• Idempotent seal registration in PostgreSQL (`WHERE seal_secrets.state <> 'active'`) preventing silent overwrites of printed labels<br>• Direct integration into `createMedicine` post-mint flow; clientUnits.ts demoted to UX cache fallback; zero 503 errors on newly created units (Unit #11+)<br>• Enhanced `/api/health` with dedicated `sealStore` reachability ping and round-trip latency tracking<br>• Removed weak `Math.random` fallback in `serial.ts`, enforcing strict CSPRNG `crypto.getRandomValues`<br>• Single-use secret response (write-once/print-once; no GET handler, 405 Method Not Allowed) | Completed (`e02f00c`) | `42065123981` (304 passing: 93 Hardhat, 211 Vitest) | Deployed (`66ee29f`) | Verified live: `sealStore` reachable (222ms) in live /api/health; `POST /api/units/issue-seal` returns 401 unauth; GET returns 405 |
| **Step 1.14: Sandbox Isolation & `VERCEL_ENV` Production Hardening**<br>• Strict `VERCEL_ENV === 'production'` enforcement replacing ambiguous `NODE_ENV` checks across rate limiting, tenant auth, and POS sell route<br>• Startup error logging when Upstash credentials are missing in production; fail-closed enforcement active<br>• Gated demo fixtures quick-selector in `pos/page.tsx` behind `NEXT_PUBLIC_DEMO_SANDBOX_ENABLED === 'true'`<br>• Enforce `ALLOW_LEGACY_SEALS` disallowance in production (`VERCEL_ENV !== 'production'`)<br>• Isolated demo sandbox bypasses in `rateLimit.ts` and `tenantAuth.ts` | Completed (`e02f00c`) | `42065123981` (304 passing: 93 Hardhat, 211 Vitest) | Deployed (`66ee29f`) | Verified live: VERCEL_ENV production enforcement active; legacy demo routes return 404 |
| **Step 1.15: Review Remediation & On-Chain Verification Decoupling**<br>• Decouple on-chain verification (Tiers 1-4) from database; never return 503 on missing seal row or DB outage<br>• Return HTTP 200 with `authentic: true, dispensable: true, sealStoreDegraded: true` for active Sepolia stock<br>• Unified `errorCatalog.ts` with standardized failure definitions and remediation<br>• Multi-contract composite primary key `(chain_id, contract_address, unit_id)` on `seal_secrets`<br>• Enforce on-chain unit existence, status check, serialHash matching, and tenant authorization in `POST /api/units/issue-seal`<br>• Purge demo sandbox endpoints (`/api/demo/seal-code`, `/api/demo/sandbox-status`) and client demo selector bypasses<br>• Strict `APP_ENV` environment resolution module (`env.ts`) | Completed (`7a07583`) | `43372173087` (327 passing: 93 Hardhat, 234 Vitest) | Deployed (`66ee29f`) | Verified live: demo routes return 404 on live Vercel; live unit #1 verification succeeds (authentic: true, dispensable: true); Next.js Turbopack 16/16 static pages (20 routes) clean |
| **Step 1.16: /api/ready Automated Deployment Gate**<br>• 5-subsystem health aggregator: RPC (< 1500ms), Neon Postgres, Upstash Redis, Relayer solvency, Environment<br>• Relayer threshold: warn < 0.05 ETH, fail < 0.01 ETH<br>• Public boolean response `{ ready, status, commitSha }` (zero telemetry leak); detailed diagnostics (`checks`, `pendingMigrations`, `missingEnv`, `details`) strictly gated behind `READY_TOKEN`<br>• 10s in-memory caching to protect max:2 DB pool; non-fail-closed rate limit | Completed (`801ae8d`) | `43390967365` (100% Green) | Deployed (`f73efc5`) | Verified via Vitest (`readinessGate.test.ts`, 16/16 passing) and live production probe (Application logic verified at ad5fd62 and upgraded to Next.js 16.4.6 at f73efc5). Zero unauthenticated telemetry leakage verified live. |
| **Step 1.17: Vercel Preview Deployment Protection**<br>• Restrict public access to PR preview URLs using Vercel Authentication<br>• Prevents external scraping and sponsored relayer gas drainage on preview deployments<br>• Automation bypass secret configured for CI integration | Completed (Vercel Settings) | Verified via HTTP probe | Active on Vercel | Verified live (Nov 13, 2026): HTTP curl to `https://pharmatree.vercel.app/api/health` returns HTTP 302 redirect to `vercel.com/sso-api` with body `"Protected by Vercel Authentication"` |
| **Step 1.18: Decoupled Unit Inspection & Zero-Leakage Hardening (Milestone 2)**<br>• Decoupled unit inspection from serial requirements: display full on-chain provenance without false 404 when serial omitted<br>• Bare UTF-8 keccak256 hash fallback in `/api/pos/verify` and `tierEvaluator.ts` for GS1 scans<br>• Added packaging serial input in verification search UI (`verify/page.tsx`)<br>• Resolved scratch seal 404 in POS kiosk by forwarding active serial in `handleVerifyTamperPin`<br>• Error sanitization utility (`errorSanitizer.ts`) with zero RPC/DB/path credential leakage across 500 handlers and masked serials in `/api/units`<br>• Timing normalization (250ms) across rejection paths to eliminate timing oracles | Completed | 477 PR Passing (93 Hardhat, 384 Vitest) | Deployed (`8c04d79`) | Verified live (Nov 18, 2026): Production smoke probe (`scripts/smoke-prod.sh`) passed 5/5 at deployed SHA `8c04d79531de3f9b1f958054a6de447810990f52` (`evidence/smoke-2026-11-18.txt`). Zero secret leakage across 21 static client chunks discovered across 7 routes (`scripts/scan-client-bundle.sh`). Packaging serial masking verified across all 14 units in `/api/units`. |
| **Step 1.19: Final Security Hardening, Invariant Reconciliation & Production Isolation (Milestone 3 / Final Milestone)**<br>• Dynamic legacy bare-hash cutoff (`getLegacyBareHashMaxUnitId()`, env `NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID`, default 14) in `pharmaTree.ts`, `tierEvaluator.ts`, and `/api/pos/verify`<br>• Aligned PT1 domain-separated serial hashing in `useWalletActions.ts:createMedicine` and `POST /api/units/issue-seal`<br>• GS1 Digital Link QR encoding (`/01/{gtin}/10/{lot}/21/{serial}`) and resolver verification flow in `QrCard.tsx`, `QrCodeModal.tsx`, `pos/page.tsx`<br>• Honest headline on `/verify`: `"Provenance Shown — Packaging Not Verified"` with warning/neutral badge when packaging serial unverified, strictly suppressing false green verdicts<br>• Removed artificial 250ms `equalizeTiming` sleep in `/api/pos/verify` in favor of sliding-window rate limiters<br>• Purged runtime test fixture import (`sepolia-units.json`) from `src/`<br>• Dedicated CI security gates: Slither with JSON triage artifact (7 triaged findings), Gitleaks full history (0 leaks across 267 commits), Semgrep with triage (0 untriaged)<br>• Added comprehensive end-to-end suite `newUnitGs1Flow.test.ts` (13 tests) and boundary tests in `unitNotFoundFix.test.ts`<br>• Automated Nightly Sepolia Oracle CI workflow (`.github/workflows/oracle-nightly.yml`, cron `'0 2 * * *'`) with `RUN_ORACLE_TESTS` gate<br>• Explicit rollback procedure: *"if any check fails, re-protect production immediately and revert to 66ee29f"* | Completed | 477 PR + 63 Oracle Passing (540 Monorepo) | Deployed (`8c04d79`) | Verified live (Nov 18, 2026): Production deployment at `8c04d79` verified live with Next.js 16.4.6. Zero `proxy.ts` or `middleware.ts` files present in `frontend/` (`evidence/nextjs16-proxy-audit.txt`). Authenticated sale path verified: `POST /api/pos/sell` with valid tenant credentials without EIP-712 forwardRequest safely returns HTTP 400 `CUSTODY_MISMATCH_REQUIRES_SIGNATURE` (unitId: 1, owner: `0x6537...1537`), definitively proving upstream tenant authentication, Upstash Redis rate limiting, Neon DB concurrency leasing, on-chain contract state verification, and custody isolation without state mutation or gas expenditure. Nightly oracle suite (63 tests) and PR deterministic suite (477 tests) green. |

---

### ⛓️ Gate 2: Contract v3 (Unit-and-Box Redesign: Local/CI Verified, Cutover Pending)
*Objective: Replace the earlier `511e9eb` quantity-splitting v3 draft scope with the clean-start Unit-and-Box `PharmaTreeV3.sol` architecture (retaining 3-day `AccessControlDefaultAdminRules` Safe timelock and `QA_ROLE` governance), verify locally/CI, and prepare human-gated Sepolia deployment and cutover.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 2.1: Scope Freeze & Forwarder Decision**<br>• Replace `511e9eb` quantity-splitting v3 draft scope with clean-start Unit-and-Box redesign (`SPEC §1.1–1.2`, keeping 3-day `AccessControlDefaultAdminRules` and `QA_ROLE`)<br>• Reuse verified `ERC2771Forwarder` `0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c` in v3 | Completed (`0x2d24...6c8c`, `SPEC.md`) | `41810341444` + Local/CI v3 | Sepolia Forwarder `0x2d24...6c8c` | Nov 5, 2026: Etherscan confirmed `ERC2771Forwarder` implementation; forwarder reused as `trustedForwarder_` in `PharmaTreeV3` |
| **Step 2.2: Implement `PharmaTreeV3.sol` (Unit-and-Box)**<br>• 1-slot packed `UnitData` (`batchId`, `ownerIdx`, `boxId`, `UnitStatus`)<br>• $O(1)$ box custody transfer (`receiveBox` updates `box.owner` in 1 `SSTORE`) with EIP-712 `ReceiveBox` & `VERIFIED`/`SAMPLED`/`ACCEPT_ALL` exception handling<br>• Per-batch unit conservation (`registered = active + sold + quarantined <= declared`)<br>• 3-day `AccessControlDefaultAdminRules` delay floor + `QA_ROLE` quarantine/recall (`1 days` recall clear delay + Safe `clearRecall`)<br>• ERC-2771 `_msgSender()` across all mutations | Completed (`backend/contracts/PharmaTreeV3.sol`) | Local/CI (`120` Hardhat tests) | Verified Local/CI (Pending Sepolia Deploy) | Verified Local/CI (Dec 9, 2026): `evidence/v3-contract-size.txt` (`19,341` B creation, `17,477` B runtime, `7,099` B below `24,576` B EIP-170 limit); `evidence/v3-contract-coverage.txt` (`99.17%` stmts, `91.32%` branch, `96.88%` funcs, `99.7%` lines) |
| **Step 2.3: Differential Fuzz, Attack Matrix & Mutation Proof**<br>• TS reference model (`PharmaTreeV3Model.ts`) differential fuzzing over `20,000 × 40` (`800,000` steps) asserting Invariants 1–9 at every step<br>• §3.6 & §5E attack suite (`PharmaTreeV3Attacks.test.ts`) + full custom error revert matrix<br>• 10-bug mutation proof (`run-v3-mutation-proof.ts`) | Completed (`PharmaTreeV3*.test.ts`, `run-v3-mutation-proof.ts`) | Local/CI (`120` Hardhat + `20,000×40` fuzz) | Local Hardhat | Verified Local/CI (Dec 9, 2026): `evidence/v3-contract-fuzz.txt` (`20,000` seqs / `800,000` steps, `253,238` ok, `546,762` rev, `976.67s`, 0 invariant breaks); `evidence/v3-contract-mutation.txt` (`10/10` mutations caught, `0` survived) |
| **Step 2.4: Gas Profiling, Size Budget & Security Negative Controls**<br>• Gas assertions (`registerUnits(100) < 3M`, `receiveBox(10 vs 100) < 5%`, `sellUnit < 120k`)<br>• Slither triage (`backend/slither-triage.json` retaining 7 v2 entries + v3 justifications), Semgrep triage, Gitleaks canary, client bundle scan (`SEAL_PEPPER`, `SIGNER_ENCRYPTION_KEY`) | Completed (`check-v3-size.ts`, `check-security-negatives.sh`, `slither-triage.json`) | Local/CI (`v3-contract-gas.txt`, `v3-security-negatives.txt`) | Local & CI (Slither/Semgrep/Postgres run in CI) | Verified Local/CI (Dec 9, 2026): `registerUnits(100)=2,375,255` gas; `receiveBox(10)=99,737` vs `receiveBox(100)=99,737` gas (`0.0000%` diff); `sellUnit=49,237` gas (`evidence/v3-contract-gas.txt`); negative controls + `14/14` `monitor-worker.test.mjs` pass (`evidence/v3-security-negatives.txt`) |
| **Step 2.5: Safe Signer 1 Swap, Sepolia v3 Deploy & Etherscan Verify**<br>• Safe 2-of-3 `swapOwner` replacing prototype `.env` Signer 1 (`0x6537...1537`) with hardware/cold key<br>• Deploy `PharmaTreeV3` via `deploy-v3.ts` (`TRUSTED_FORWARDER`, `initialAdmin=Safe`, 3-day delay) + Safe role grants (`MANUFACTURER_ROLE`, `HANDLER_ROLE`, `DISPENSER_ROLE`, `QA_ROLE`)<br>• Etherscan source verify & live Sepolia proof (`verify-v3-live.ts` -> `evidence/v3-sepolia-live-proof.txt`) | Scripted (`deploy-v3.ts`, `verify-v3-live.ts`, local Hardhat dry-run passed) | Local Hardhat proof passed (`evidence/v3-security-negatives.txt`) | **Pending Human-Gated Cutover** (v2 `0x3f8E...07Cc` remains live read-only) | **Pending Human-Gated Cutover**: Live Safe Signer 1 `swapOwner`, Sepolia deploy receipt, role-grant tx hashes, and Etherscan verification pending operator execution |
| **Step 2.6: Neon Migration `004`, Vercel `CONTRACT_VERSION=v3` Cutover & Print Test**<br>• Run `database/migrate.ts --confirm-host` on Neon (`004_pharmatree_v3_schema.sql`)<br>• Set `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`, `V3_DEPLOYMENT_BLOCK`, `SIGNER_ENCRYPTION_KEY`, `CONTRACT_VERSION=v3` in Vercel (v2 remains read-only fallback)<br>• Physical label print & scan test ($\ge 99\%$ first-scan success) | Scripted (`004_pharmatree_v3_schema.sql`, `CONTRACT_VERSION` routing, `/api/ready` v3 probes, `v3LabelDecode.test.ts`) | Local/CI (`v3ApiSecurity`, `v3PosFlow`, `v3-browser-flows`, `v3LabelDecode`) | **Pending Human-Gated Cutover** (`CONTRACT_VERSION=v2` default pre-cutover) | **Pending Human-Gated Cutover**: Neon migration `004`, Vercel `CONTRACT_VERSION=v3` cutover, live `/api/ready` & `smoke-prod.sh` check, and physical printer $\ge 99\%$ scan test pending operator execution |

---

### 🎨 Gate 3: UI and Accessibility
*Objective: Eliminate WCAG accessibility violations, prevent layout shift, and provide resilient visual/audio feedback.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 3.1: Safety-Critical UI & A11y Remediation**<br>• "Enable alerts" audio banner unlocking AudioContext<br>• Contrast fix: `--color-text-subtle` $\ge 4.5:1$ (WCAG AA)<br>• Fixed camera `aspect-ratio` and reserved height (CLS $\le 0.1$)<br>• Live `role="timer"` lockout countdown display | Completed (`pos/page.tsx`, `verify/page.tsx`) | `a11yAndSafetyUx.test.ts` (100% Green) | Merged to `main` (`origin` & `public-repo`) | Verified: Web Audio unlock banner, WCAG AA contrast, fixed camera aspect ratio 4:3, live role="timer" countdown display active |
| **Step 3.2: Transfer Status Badge Semantics & State Disambiguation**<br>• Disambiguate unaccepted in-transit transfers from completed transfers<br>• Role-adaptive status badges: `"Awaiting Transfer Acceptance"` (recipient) vs `"Pending Transfer Acceptance"` (sender/general)<br>• Fix logic shadowing in `InventoryTab.tsx`, `OverviewTab.tsx`, and `lineage.ts` where unaccepted transfers displayed as `"Transferred"` | Completed | `42061350878` | Merged to `main` (`origin` & `public-repo`) | Verified: 7 status badge unit tests passing in `statusBadgeAndAlert.test.ts`; verified role-adaptive labels on pending transfers |
| **Step 3.3: Cohesive Dark-Theme Alert Banner Design & Contrast Remediation**<br>• Tone down stark pale-yellow `#fffbeb` notification banner against dark canvas<br>• Define dark-mode semantic warning tokens in `tokens.css` (`--color-warning: #fbbf24`, `--color-warning-subtle: #1c1917`, `--color-warning-border: #78350f`, `--color-warning-fg: #fde68a`, `--color-warning-bg: #1f1a10`)<br>• WCAG 2.1 AA compliant contrast ($\ge 4.5:1$) and non-glare container luminance ($L \le 0.15$); accessible `role="alert"` | Completed | `42061350878` | Merged to `main` (`origin` & `public-repo`) | Verified: Relative luminance $L \le 0.15$ and contrast ratio $\ge 4.5:1$ tests passing in `statusBadgeAndAlert.test.ts` |
| **Step 3.4: Playwright Chromium CLS, Axe & Lighthouse Verification**<br>• Playwright Chromium runner (`scripts/verify-gate3-browser.mjs`)<br>• PerformanceObserver CLS measurement on initial page load and POS inspection interaction<br>• Axe accessibility audit via axe-core across all routes<br>• Lighthouse CLI audit across core routes | Completed (`scripts/verify-gate3-browser.mjs`) | Verified (`npm run test:gate3` & CI `gate3` job) | Local & CI Evidence | Verified (Nov 28, 2026): Playwright Chromium `159.0.8154.6` reported 0 critical and 0 serious Axe violations; Lighthouse A11y 95-100; max load CLS 0.000653 <= 0.10 (on `/verify`); POS inspection non-input CLS 0.000083 <= 0.014 (`evidence/e-gate3-metrics-2026-11-24.txt`, `evidence/gate3-report-2026-11-24b.json`) |

---

### 📚 Gate 4: Documentation, Tracker & CI Protection
*Objective: Eliminate all documentation drift, automate doc generation, protect branches, and calibrate public claims.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 4.1: Synchronize Documentation Drift**<br>• Master documentation synced (`README.md`, `PROJECT_DOCUMENTATION.md`)<br>• Documented 491 automated test cases (428 PR deterministic suite)<br>• Threat model expanded with `THREAT-SERIAL-LEAK`, `THREAT-CUTOFF-TAMPER`, `THREAT-SCANNER-BYPASS` | Completed | 428 PR + 63 Oracle Passing (Monorepo) | Both remotes | Nov 16, 2026: Reconciled test numbers, verified 100% doc accuracy across all markdown guides |
| **Step 4.2: Continuous Tracker Maintenance**<br>• Adopt 4-column rubric across all items<br>• Untrack machine-local files (`.agents/`, `scratch/`, `.codebase-memory/`) | Completed (`aa7bd72`, Nov 5) | `41810341444` | Both remotes | Nov 5, 2026: Untracked and verified |
| **Step 4.3: GitHub Branch Protection & Automated CI Gates**<br>• Slither AST 64-char hex fingerprints in `slither-triage.json`<br>• Gitleaks CI canary positive control in `.github/workflows/ci.yml`<br>• Fail-closed `ci-gate` aggregator job requiring all 7 upstream test/security jobs | Completed | `ci-gate` (100% Green) | Both remotes | Verified (`ci-gate` covers all 7 upstream jobs + `ci-gate`, 8 total CI jobs including `gate3`; Gitleaks synthetic canary active in CI workflow) |
| **Step 4.4: Public Claims Calibration**<br>• Accurately claim "Sepolia testnet prototype", "automated security scanning and threat modeling" with 7 Slither fingerprints & Gitleaks canary<br>• Reconciled test counts to 491 automated tests (428 PR + 63 oracle)<br>• Synchronized resume and CV HTML/DOCX files, recompiled PDFs to exact 2-page & 1-page constraints | Completed | Headless Chrome & pypdf verified | Local & Remote | Nov 16, 2026: Resume templates and docx synced, PDFs compiled to exact 2 pages (main) and 1 page (academic) |

---

## 3. Appendix: Definition of Done Checklist

- [x] **Gate 0** (Verified live on Sepolia & Vercel production): Sepolia bytecode and forwarder comparison verified; on-chain roles audited via `audit-roles-readonly.ts` (Safe holds DEFAULT_ADMIN_ROLE, Deployer 0 admin roles, Relayer 0 roles, Safe threshold 2-of-3 prototype accounts); repository scan clean. Production Vercel deployed commit SHA `ad5fd62` (Nov 17 baseline), `81f6d07b` / `486a3aef` (Nov 26), and `b13adb37` (verified 2026-11-28, see `evidence/smoke-2026-11-24b.txt`) verified live via header `X-Deployment-Sha`; live Neon DB schema verified (migrations 001, 002, 003 applied; zero data loss across 14 units); Vercel KV connected and verified operational (`checks.redis: "ok"`, `checks.env: "ok"`).
- [x] **Gate 1** (Application implemented, CI-tested, & unauthenticated/mocked production probes verified; Axe critical=0 & serious=0 CI-gated via `gate3`): `GET /api/pos/incident` returns 401 unauthenticated; historical GPS purged; GS1 resolver passes Vitest color token contrast formulas and live Axe WCAG 2.1 AA checks; Redis rate limits active and empirically verified with 35-request burst (exactly 30 allowed under quota with 401, exactly 5 blocked over quota with 429; arithmetic $30 + 5 = 35$, raw JSON in `evidence/rate-limit-burst-raw.json`); unique index on in-flight unit sales verified with 10-thread concurrency test; PostgreSQL atomic lockout active; fail-closed on DB errors; EIP-712 seal reset implemented; Safe deployed & proposed; rehearsal (0x710b...d026, blk 12124615) + acceptAdmin() executed from Safe (0x62c3...c6cc, blk 12124617); on-chain admin verified as Safe (prototype keys); POS pre-sale card, full-pack receipt UI, and `dispenseMachine` (`41/41`) verified; server-side seal issuance pipeline active for minted units; sandbox code paths hard-gated against `VERCEL_ENV === 'production'`. Migration 003 executed on production Neon DB. Safe rollback procedure documents Neon Point-in-Time Restore (PITR) and fresh pre-migration snapshot. Live unauthenticated `401` rejections + mocked Playwright failure injection (`21/21` at `b13adb37`) verified 2026-11-28 (`evidence/smoke-2026-11-24b.txt`, `evidence/block1-4-live-sell-2026-11-24b.txt`, `evidence/block1-5-failure-injection-2026-11-24b.txt`); authenticated live Sepolia sale (`verify -> sell -> verify` + `409` replay) on `/api/pos/sell` remains pending production `POS_TENANT_KEY`.
- [ ] **Gate 2** (**Verified Local/CI**; **Pending Human-Gated Sepolia Cutover**): Unit-and-Box redesign (`PharmaTreeV3.sol`, replacing old `511e9eb` quantity-splitting v3 draft scope while keeping 3-day `AccessControlDefaultAdminRules` and `QA_ROLE`) verified at `17,477` B runtime (`7,099` B below `24,576` B EIP-170 limit), `120` Hardhat tests, `20,000 × 40` (`800,000` steps) differential fuzz vs `PharmaTreeV3Model.ts` holding Invariants 1–9, `99.17%` stmts / `99.7%` lines coverage (`evidence/v3-contract-coverage.txt`), `10/10` mutations caught (`evidence/v3-contract-mutation.txt`), constant-gas custody (`receiveBox(10)=99,737` vs `receiveBox(100)=99,737`, `registerUnits(100)=2,375,255`, `sellUnit=49,237`), security negative controls (`evidence/v3-security-negatives.txt`), `004_pharmatree_v3_schema.sql`, `/api/v3/**`, `/pack`, `/ship`, `/receive`, `/box/[boxId]`, and Gate 3 browser metrics (`CLS <= 0.050866 <= 0.10`, POS `0.000084`, 0 crit/ser Axe). **Pending Human-Gated Cutover** (`SPEC §8.2`): Safe Signer 1 `swapOwner`, live Sepolia deployment + Safe role grants, Etherscan verification, live Sepolia proof (`evidence/v3-sepolia-live-proof.txt`), Neon migration `004` (`--confirm-host`), Vercel `CONTRACT_VERSION=v3` cutover, and physical label print `>= 99%` first-scan verification.
- [x] **Gate 3** (Reproducible & CI-gated via `gate3` job in `.github/workflows/ci.yml` and `npm run test:gate3`): bundled Playwright Chromium, `@axe-core/playwright`, and Lighthouse report 0 critical and 0 serious accessibility violations across all routes (`/`, `/pos`, `/admin`, `/inventory`, `/verify`, `/analytics`, plus v3 `/pack`, `/ship`, `/receive`, `/box/0xdeadbeef`); Lighthouse reports accessibility 95–100 and $\text{CLS} \le 0.1$ across all routes (v2 max load CLS `0.000653` on `/verify`; v3 routes `0.000000–0.050866 <= 0.10`); POS inspection skeleton-to-content layout shift measured at non-input $\text{CLS} = 0.000084 \le 0.014$; permanent bad/good fixture canaries (`scripts/fixtures/gate3-bad.html`, `gate3-good.html`) wired in CI (`evidence/block3-gate3-canary-2026-11-24b.txt`, `evidence/e-gate3-metrics-2026-11-24.txt`).
- [x] **Gate 4**: Documentation drift eliminated (`scripts/check-doc-counts.mjs` v3 scanning markers and prose); master docs and progress trackers (`README.md`, `PROJECT_DOCUMENTATION.md`, `SECURITY.md`, `PROGRESS.md`, `PROGRESS_TRACKER.md`), diagrams (`report/make_diagrams.py`), presentation (`report/generate_perfect_presentation.py`), and paper revision (`report/paper_v3_revision.md`) synchronized to **1,010 total automated tests** (**927 PR deterministic tests**: `120` Hardhat + `807` Vitest across `45` files [`524` behavioural + `283` markup checks, `35.1%`]; plus `63` Nightly Sepolia Oracle tests); CI security gatekeepers (Slither 64-char hex AST fingerprints, Semgrep triage, Gitleaks canary, client bundle scan, `--max-markup-share 0.39` ratchet, `gate3` browser suite, fail-closed `ci-gate`) active.

---

## 4. Chronological Work Completed Log

### 📅 December 9, 2026
- **PharmaTree v3: Unit-and-Box Redesign (Workstreams A–G) [VERIFIED LOCAL/CI — PENDING HUMAN-GATED CUTOVER]**:
  - **Scope Replacement Notice**: Replaced the earlier `511e9eb` quantity-splitting v3 draft scope with the clean-start **Unit-and-Box Integrity** architecture while retaining the 3-day `AccessControlDefaultAdminRules` admin delay and `QA_ROLE` quarantine/recall governance. Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) remains the live read-only Sepolia deployment (`CONTRACT_VERSION=v2` default pre-cutover).
  - **Workstream A — Smart Contract & Differential Model (`backend/contracts/PharmaTreeV3.sol`, `PharmaTreeV3Model.ts`)**:
    - Implemented 1-slot packed `UnitData` (`uint32 batchId`, `uint32 ownerIdx`, `uint128 boxId`, `UnitStatus`, `uint56 reserved`), `BatchData` with per-batch unit conservation (`registeredCount = activeCount + soldCount + quarantinedCount <= declaredCount`), `BoxData` with reserved `parentBoxId` and single-batch `batchId` enabling $O(1)$ recall checks, EIP-712 `ReceiveBox` with monotonic `receiveNonce`, ERC-2771 `_msgSender()` context (`PharmaTreeForwarder`), 3-day `AccessControlDefaultAdminRules` delay floor, and `QA_ROLE` quarantine + 1-day `proposeClearRecall` / Safe `clearRecall`.
    - Verified bytecode size (`19,341` B creation, `17,477` B runtime, `7,099` B headroom below `24,576` B EIP-170 limit; `evidence/v3-contract-size.txt`), gas targets (`registerUnits(100)=2,375,255`, `receiveBox(10)=99,737` vs `receiveBox(100)=99,737` [`0.0000%` diff], `sellUnit=49,237`; `evidence/v3-contract-gas.txt`), coverage (`99.17%` stmts, `91.32%` branch, `96.88%` funcs, `99.7%` lines across `120` Hardhat tests; `evidence/v3-contract-coverage.txt`), `20,000 × 40` (`800,000` steps; `253,238` ok, `546,762` rev, `976.67s`) differential fuzzing vs `PharmaTreeV3Model.ts` holding Invariants 1–9 (`evidence/v3-contract-fuzz.txt`), and `10/10` mutation proofs (`evidence/v3-contract-mutation.txt`).
  - **Workstream B — Data Layer & Reorg-Safe Indexer (`database/migrations/004_pharmatree_v3_schema.sql`, `frontend/src/lib/v3/`)**:
    - Non-destructively widened v2 `unit_id` columns to `VARCHAR(128)` and added `v3_batches`, `v3_boxes`, `v3_units` (zero plaintext serials), `v3_box_members` (partial unique index `idx_v3_one_active_box_per_unit`), `v3_events`, `v3_receive_sessions`, `v3_operations` (`idx_v3_one_inflight_op_per_target`), `v3_pos_signers` (AES-256-GCM encrypted via `SIGNER_ENCRYPTION_KEY`), `v3_signer_audit_log`, `v3_partner_receive_policies`, and `v3_indexed_blocks`.
    - Built reorg-tolerant indexer (`indexer.ts`), AES-256-GCM vault (`signerVault.ts`), DB rebuild/reconciliation scripts (`rebuild-v3-db.ts`, `reconcile-v3-db-chain.ts`), and Postgres concurrency/rebuild suites (`v3PostgresConcurrency.test.ts`, `v3IndexerRebuild.test.ts`).
  - **Workstream C — v3 APIs & Dual-Version Routing (`frontend/src/app/api/v3/**`, `frontend/src/lib/v3/`)**:
    - Added `/api/v3/**` endpoints (`manufacturer/batches`, `batches`, `boxes`, `receive/sessions`, `pos/verify`, `pos/sell`, `pos/sale-status`, `operations`, `qa`, `units`), GS1 SSCC-18 (`gs1.ts`), `tierEvaluatorV3.ts`, generalized `operationMachine.ts`, `CONTRACT_VERSION` routing (`v2` default pre-cutover), `envReadiness.ts` conditional v3 enforcement, `/api/ready` v3 checks, and offline-safe `layout.tsx` build.
  - **Workstream D — Operator & Public Screens, Labels & E2E (`/pack`, `/ship`, `/receive`, `/box/[boxId]`)**:
    - Built `/pack`, `/ship`, `/receive`, `/box/[boxId]`, v3 `/pos` & `/verify` integration, label decode test (`v3LabelDecode.test.ts`), and `25` keystroke-simulated + failure-injected Playwright tests (`frontend/e2e/v3-browser-flows.spec.ts`; `40` total E2E tests).
  - **Workstreams E & F — Integration, Security Gates & Cutover Tooling**:
    - Added `run-v3-integration-test.ts`, `deploy-v3.ts`, `verify-v3-live.ts`, `check-security-negatives.sh` (`evidence/v3-security-negatives.txt`), updated `monitor-worker.mjs` (`14/14` tests), `smoke-prod.sh`, `scan-client-bundle.sh`, `verify-gate3-browser.mjs` (Gate 3 PASS across v2 + v3 routes: max load CLS `0.050866 <= 0.10`, POS `0.000084`, 0 crit/ser Axe, Lighthouse A11y `95-100`; `evidence/e-gate3-metrics-2026-11-24.txt`), and CI/nightly workflows.
  - **Workstream G — Documentation, Tracker, Diagrams, Presentation & Paper Revision**:
    - Synchronized `README.md`, `PROJECT_DOCUMENTATION.md`, `SECURITY.md`, `PROGRESS.md`, `PROGRESS_TRACKER.md` (`990` total automated tests = `927` PR [`120` Hardhat + `807` Vitest across `45` files: `524` behavioural + `283` markup checks] + `63` Oracle), regenerated `report/architecture_diagram.png`, `report/module_diagram.png`, `report/PharmaTree_Presentation.pptx`, and authored `report/paper_v3_revision.md`.
  - **Pending Human-Gated Cutover (`SPEC §8.2`)**: Safe Signer 1 `swapOwner`, live Sepolia deploy + role grants, Etherscan verification, live Sepolia proof (`evidence/v3-sepolia-live-proof.txt`), Neon migration `004` (`--confirm-host`), Vercel `CONTRACT_VERSION=v3` cutover, and physical label print `>= 99%` first-scan test.

### 📅 December 5, 2026
- **POS Scanner, `/verify`, and Partial-Transfer `PT1` Serial/GTIN/Lot End-to-End Restoration [COMPLETED]**:
  - Exposed `initiatePartialTransferWithSerialHash` (`0x10c5ed40`) in `PHARMA_TREE_ABI` (`frontend/src/lib/pharmaTree.ts`) and updated `useWalletActions.ts` so full transfers call `initiateTransfer`, partial transfers call `initiatePartialTransferWithSerialHash` with domain-separated `PT1` `computeSerialHash` + `saveKnownSerial`, and `markAsSold` partial splits use `PT1` hashing instead of bare UTF-8.
  - Updated `frontend/src/app/pos/page.tsx` (`processScannedCode`, `handleResolveStatus`, `handleDispense`, `handleVerifyTamperPin`) and `frontend/src/app/verify/page.tsx` to recover & pass `gtin` and `lot` via `getKnownUnitData` / `getAllKnownSerials` across all `/api/pos/verify` and `/api/pos/sell` calls, sign EIP-712 `ForwardRequest` automatically when custodian MetaMask is connected, provide inline `X-Tenant-Key` terminal configuration + direct connected-wallet dispense option, and persist split child serials/GTIN/lot after checkout.
  - Added `frontend/src/lib/recipientBook.ts` and wired unique saved/recent recipient quick-pick chips into `TransfersTab.tsx` and `TransferActionForm.tsx`, plus inline manual packaging serial verification fallback in `pos/page.tsx`.
  - Added 7 regression tests in `frontend/test/newUnitGs1Flow.test.ts` (764 Vitest across 40 test files, 857 PR total, 920 total automated tests).

### 📅 November 28, 2026
- **Milestone M-Fix2: Post-Deploy Live Proof, Gate 3 Canary Refresh, Governance Audit & Dual Evidence Index Sync [COMPLETED & VERIFIED]**:
  - **Live Post-M-Fix1 Verification (`b13adb37`)**: Verified `https://pharmatree.vercel.app/api/ready` cold-start `HTTP/2 200` (`4.52s`, `x-deployment-sha: b13adb374644ffd2688de8aae8f4f4096c475026`), `scripts/smoke-prod.sh` (`5/5`), sanitized `npm ls next sharp`, `scripts/scan-client-bundle.sh` (`0` forbidden tokens across 7 routes / 22 chunks), and 21/21 live Playwright `/pos` failure-injection & full-pack receipt checks (`evidence/smoke-2026-11-24b.txt`, `evidence/client-bundle-scan-2026-11-24b.txt`, `evidence/block1-5-failure-injection-2026-11-24b.txt`).
  - **Gate 3 Canaries, Clean Run & 16/16 Build Docs**: Re-verified bad/good fixture canaries (`BAD_FIXTURE_EXIT=1`, `GOOD_FIXTURE_EXIT=0`), clean Next.js `16.4.6` Turbopack build (`16/16` static pages across 20 routes), and `npm run test:gate3` (`allPass: true`, max CLS `0.000653`, POS CLS `0.000083`, A11y `95-100`) (`evidence/block3-gate3-canary-2026-11-24b.txt`, `evidence/e-gate3-metrics-2026-11-24.txt`, `evidence/gate3-report-2026-11-24b.json`). Standardized `16/16 static pages (20 routes)` phrasing across active doc sections.
  - **Governance, Credential Audit & Evidence Indexes**: Documented local `POS_TENANT_KEY`/`READY_TOKEN` gate (`401` checks), `wrangler` CLI / CF secret absence (retaining `.github/workflows/uptime-monitor.yml`), empirical `scripts/vercel-ignore.sh` inactivity on Vercel dashboard PR #24 (`81f6d07b` deployment `8076541806`), committed sanitized `evidence/auditor-report-2026-11-24b.txt`, and regenerated `evidence/INDEX-2026-11-24.txt` and `evidence/INDEX-2026-11-24b.txt` with 100% SHA256/line/byte parity.
- **Milestone M-Fix1: POS Full-Pack Receipt UI, `/api/ready` Cold-Start Fix, `wrangler.toml`, Evidence Redaction & Docs Reconciliation [COMPLETED & VERIFIED]**:
  - **POS Full-Pack Receipt UI & Modal Copy**: Extracted `derivePosDisplayState` (`frontend/src/lib/pos/posDisplayState.ts`), hoisted `{showDispenseReceipt && dispenseResult && ...}` outside `{canDispense && ...}` in `frontend/src/app/pos/page.tsx`, guarded `isCounterfeitOrBad` and `LOCKED DISPENSING NOTICES` with `!dispenseResult`, generalized `TransactionProgressModal.tsx:227` unknown-state subtitle (`409/5xx` & timeout), and added 6 regression tests in `frontend/test/posFullPackAndModal.test.ts`.
  - **`/api/ready` Cold-Start 503 Fix & Pool Error Listener**: Raised `/api/ready` probe deadline from `2_000 ms` to `10_000 ms` (above `db.ts`'s `8_000 ms` `connectionTimeoutMillis`) with `finally` timer cleanup, decoupled `initDbSchema()` DDL from the readiness hot path (`SELECT 1;` + `schema_migrations` + `seal_secrets`), kept `503` uncached (`Cache-Control: no-store`), attached `pool.on("error", ...)` in `frontend/src/lib/db.ts`, and added regression tests in `readinessGate.test.ts` and `driverSelection.test.ts`.
  - **Cloudflare Monitor Config (`wrangler.toml`)**: Added root `wrangler.toml` targeting `scripts/monitor-worker.mjs` (`crons = ["*/5 * * * *"]`, `TARGET = "https://pharmatree.vercel.app"`) while retaining `.github/workflows/uptime-monitor.yml` at `*/5 * * * *` until operator Cloudflare deployment is verified live.
  - **Host-Path Redaction, Evidence Indexes & Docs Reconciliation**: Redacted leaked host-local home paths (`<repo>`, `<upstream-files>`) in `evidence/c-stepper-safety-2026-11-24.txt:38` and `evidence/sale-flow-audit-2026-11-24b.txt:137-138`, recomputed `evidence/INDEX-2026-11-24.txt` and `evidence/INDEX-2026-11-24b.txt`, synced `AGENTS.md:11` + `tier2-boundaries.test.ts:869` (`across 40 test files`), and reconciled all active counts (`913` total = `850` PR [`93` Hardhat + `757` Vitest across `40` files, `283` markup = `37.4%`] + `63` nightly oracle).

### 📅 November 24, 2026
- **Milestone M6 Hardening & Verification: Blocks B1, A, C, D, E, and F [COMPLETED & VERIFIED]**:
  - **Block B1: Six-Day Health History & Cadence Review (Completed Nov 24, 2026)**:
    - Audited 6-day execution history (Nov 18 - Nov 24, 2026) of `uptime-monitor.yml` and `oracle-nightly.yml` across `ayonm95/Pharma` and `ayonm95/pharmatree`.
    - Documented GitHub Actions cron scheduler degradation (21 observed runs vs. 1,728 nominal, average interval gap 7.1h, 98.78% drop rate) and 100% pass rate (6/6) on nightly Sepolia oracle suite.
    - Documented alert issue lifecycle: Pharma Issues #19 (closed), #20 (closed), #21 (open) and pharmatree Issue #18 (open), recording fail-closed POS alerts during transient database connection drops. Captured in `evidence/b1-health-history-2026-11-24.txt`.
  - **Block A: Truthful Test Classification & Anti-Drift Audit (Completed Nov 24, 2026)**:
    - Executed Vitest test suite audit via `scripts/audit-tests.mjs`, classifying the Nov 24 baseline of 687 Vitest tests across 37 files into 404 genuine behavioural tests and 283 loop-generated repetitive markup checks (41.2% in `frontend/test/markup/`), subsequently expanded to 757 Vitest tests (40 files) in M-Fix1.
    - Standardized truthful headline and canonical `test-counts` marker (updated to `913` total / `850` PR / `757` Vitest / `283` markup in M-Fix1).
    - Enforced CI anti-drift check via `node scripts/check-doc-counts.mjs` and capped markup share at 39% (`--max-markup-share 0.39`) in CI workflow. Captured in `evidence/a-audit-tests-2026-11-24.txt`.
  - **Block C: Stepper Safety & Dispense Machine State Machine (Completed Nov 24, 2026; expanded Nov 26, 2026)**:
    - Conducted comprehensive audit of all `setTimeout` and `setInterval` calls in `frontend/src/app/pos/page.tsx` and `TransactionProgressModal.tsx`.
    - Proved that cosmetic timers only advance steps 1 -> 2 -> 3 and NEVER reach step 4 or confirm sales.
    - Implemented formal deterministic `dispenseMachine` in `frontend/src/lib/pos/dispenseMachine.ts` and 41/41 passing Vitest tests in `frontend/test/dispenseMachine.test.ts` (expanded with `outcome: "not_executed"` and model-checking assertions).
    - Proved that only authoritative `SERVER_OK` confirms sales, and any 5xx, ambiguous `409`, or client timeout fails closed to `unknown` state, locking out re-dispense to prevent double sales. Captured in `evidence/c-stepper-safety-2026-11-24.txt`.
  - **Block D: Alert & Governance Proofs Verification (Completed Nov 24, 2026)**:
    - Verified `scripts/monitor-uptime.py` with negative controls against simulated HTTP 500 outage and unreachable port (verifying exit code 1 and fail-closed POS alert).
    - Audited GitHub Actions uptime alert issues (#21 on Pharma, #18 on pharmatree) and branch protection rulesets on both remotes. Captured in `evidence/d-governance-proofs-2026-11-24.txt`.
  - **Block E: Gate 3 Playwright Chromium Browser, CLS & Axe Verification (Completed Nov 24, 2026; CI-gated Nov 26, 2026)**:
    - Created `scripts/verify-gate3-browser.mjs` and added `"test:gate3"` script in `package.json` + `gate3` CI job.
    - Executed live Playwright Chromium `159.0.8154.6` audit against production Next.js build: verified 0 critical and 0 serious Axe violations across all routes, Lighthouse accessibility scores 95-100, maximum initial load CLS of 0.000653 (<= 0.10 threshold, on `/verify`), and interactive POS inspection skeleton-to-content layout shift of 0.000083 (<= 0.014 threshold). Captured in `evidence/e-gate3-metrics-2026-11-24.txt` and `evidence/gate3-report-2026-11-24b.json`.
  - **Block F: Final Documentation, Evidence Index & Dual-Remote Parity (Completed Nov 24, 2026)**:
    - Compiled `evidence/INDEX-2026-11-24.txt` indexing all 5 evidence files with SHA256 checksums, line counts, and summaries.
    - Updated master documentation (`README.md`, `PROJECT_DOCUMENTATION.md`, `PROGRESS_TRACKER.md`, `PROGRESS.md`) with zero doc-count drift.
    - Verified dual-remote fast-forward parity between `origin` and `public-repo`.

### 📅 November 18, 2026
- **Milestone 6: UX Skeletons, Transaction Stepper, Accessible Alerts, Anti-Drift Gate, and Dual-Remote Parity [COMPLETED - UNIT/MOCK LEVEL; BROWSER/CLS GATE PENDING IN GATE 3]**:
  - **Predictive Skeletons & Transitions (Milestone M1 / UX Hardening)**:
    - Added route Suspense skeletons in `frontend/src/app/loading.tsx`, `frontend/src/app/pos/loading.tsx`, `frontend/src/app/verify/loading.tsx` for zero-lag page transitions.
    - Replaced 180px inline spinner with pre-sized 560px grid skeleton (`frontend/src/components/pos/PosInspectionSkeleton.tsx`) eliminating layout shift (CLS <= 0.014 in mock LayoutShiftObserver calculation; live browser CLS measurement will be verified in Gate 3).
    - Implemented 4-stage animated `TransactionProgressModal.tsx` for Sepolia POS retail dispensing (~12s duration) with status iconography and Etherscan transaction links.
    - Added 2px shimmering `NetworkSyncBar.tsx` top-bar indicator reflecting background data sync and on-chain state updates.
    - Enhanced `StockDonutChart.tsx` with animated SVG stroke dashoffset CSS transitions and `TabSkeletons.tsx` with Create/Admin tab form input and table list placeholders.
  - **Safety-Critical UI & A11y Remediation (Milestone M6)**:
    - Implemented user-gesture Web Audio unlock banner (`role="status"`, `aria-live="polite"`) across POS and Verification pages unlocking Web Audio `AudioContext` with full keyboard accessibility.
    - Set fixed `aspectRatio: "4 / 3"` on camera viewfinder container in `/pos` with overflow containment to eliminate camera video stream layout shifts.
    - Added accessible `<div role="timer" aria-live="polite">` live lockout countdown timer during tamper seal lockout cooldowns.
    - Created unit & scenario test suites `frontend/test/a11yAndSafetyUx.test.ts` and `frontend/test/loadingAndLatencyUx.test.ts`.
  - **Documentation Reconciliation & CI Anti-Drift Gate (Milestone M5)**:
    - Implemented `scripts/check-doc-counts.mjs` verifying documentation test-count markers against Vitest JSON execution reports.
    - Embedded canonical `test-counts` marker across all 4 markdown documents (`README.md`, `PROJECT_DOCUMENTATION.md`, `PROGRESS_TRACKER.md`, `PROGRESS.md`).
    - Wired anti-drift verification into `.github/workflows/ci.yml` `test-frontend` job.
  - **Dual-Remote Parity & Ancestry Reconciliation (Milestone M4 / Governance)**:
    - Validated remote branch protection on both `ayonm95/Pharma` and `ayonm95/pharmatree` (`enforce_admins: true`, `"CI Security & Test Gate"` check required).
    - Created `scripts/check-remote-parity.sh` asserting `origin/main^{tree} == public-repo/main^{tree}`.
    - Reconciled dual-remote ancestry merge commit `279650a` enabling fast-forward pushes to both remotes.

### 📅 November 17, 2026
- **Milestone 4: External Uptime Monitor, Vercel Build Filter, Next.js 16.4.6 Upgrade, Branch Protection, Evidence Tightening & Master Docs Sync [COMPLETED & VERIFIED]**:
  - **Next.js 16.4.6 Upgrade via PR (PR #16 & PR #15, Merged at `f73efc5`)**:
    - Upgraded `next` and `eslint-config-next` to `16.4.6` across `frontend/package.json`, `frontend/package-lock.json`, and root `package-lock.json`.
    - Audited codebase for November Next.js CVE exposure: 0 matches for `use cache`, `cacheComponents`, `runtime = "edge"`, middleware, or `next/image`. Proactive, non-breaking security upgrade.
    - Locked `vite: 8.3.5` and `vitest: 5.0.5` peer dependencies resolving CI runner module resolution.
    - Verified Turbopack build cleanly generating 17 static targets across 19 routes without `SecurityFatalError`.
    - Merged PR #16 on `ayonm95/Pharma` and PR #15 on `ayonm95/pharmatree` with 7/7 CI checks green (`CI Security & Test Gate`).
    - Standardized deployment phrasing: *"Application logic verified at ad5fd62 and upgraded to Next.js 16.4.6 at f73efc5"*.
  - **Branch Protection Hardening**:
    - Configured `enforce_admins: true` and required status check `"CI Security & Test Gate"` on `main` for both remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`).
    - Enforced PR-based workflows (`required_approving_review_count: 0`) preventing unreviewed direct pushes for solo developer workflows while strictly blocking unverified administrative commits.
  - **External Uptime Monitoring Implementation**:
    - Implemented `scripts/monitor-uptime.py` (executable, chmod +x) with dual probes:
      1. Probe 1 (`GET /api/ready`): checks HTTP 200 and `"ready": true` with an automatic 1-retry 5-second backoff absorbing transient Neon serverless cold starts.
      2. Probe 2 (`POST /api/pos/sell` with body `{}`): asserts HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`) and immediately raises critical alert / exits 1 on HTTP 503 (`SPONSORED_SALES_DISABLED` / `RATE_LIMIT_SERVICE_UNAVAILABLE`) or HTTP 500.
    - Created `.github/workflows/uptime-monitor.yml` running on cron schedule `*/5 * * * *` and `workflow_dispatch`, executing `python3 scripts/monitor-uptime.py https://pharmatree.vercel.app`.
  - **Vercel Ignored Build Step Filter**:
    - Diagnosed and removed experimental root `vercel.json` (`buildCommand` / `ignoreCommand` override) which caused Vercel cloud deployment failures on GitHub. Restored Vercel's zero-config Next.js deployment pipeline (proven green in `801ae8d`).
    - Retained executable `scripts/vercel-ignore.sh` as an optional reference utility for manual or dashboard-configured build filtering.
    - Safely skips build (exit 0) on docs and evidence tracking commits to prevent deployed SHA drift; proceeds with build (exit 1) on application code changes.
  - **Evidence Tightening & /api/ready Gating**:
    - Strictly gated `checks`, `pendingMigrations`, `missingEnv`, `placeholderEnv`, and `details` behind `READY_TOKEN` (or `Authorization: Bearer <token>`); unauthenticated callers receive clean `{ ready, status, commitSha }`.
    - Tightened `scripts/smoke-prod.sh` Check 2 to test Stage A (zero public leakage) and Stage B (all checks ok + missingEnv == [] with token).
    - Executed 35-request burst rate-limit empirical probe: 31 allowed @ 401, 4 blocked @ 429, cutover at request 31 -> 32, $31 + 4 = 35$, saved in `evidence/rate-limit-burst-raw.json` and `evidence/smoke-burst-evidence.txt`.
    - Captured live Neon database schema to `evidence/neon-units-schema.txt` proving absence of `serial` column, presence of migrations 001-003, and preservation of all 14 units.
  - **Master Test Suite Reconciliation**:
    - Reconciled to **843 total automated tests** = **560 behavioural tests** (404 Vitest + 93 Hardhat + 63 Sepolia Oracle) + **283 markup checks** in `frontend/test/markup/` (780 PR deterministic: 93 Hardhat + 687 Vitest across 37 test files; 63 Nightly oracle).
    - Verified all suites passing locally and in CI. Author identity strictly `ayonm95` with zero AI co-authorship trailers.
- **Milestone M4: Docs Reconciliation, Production Smoke Script, Commit SHA Exposure, Resume Sync & Dual Remote Push [CI-VERIFIED, LIVE SMOKE TIGHTENED (State as of 2026-11-17, SHA `0b3b94d`)]**:
  - **Commit SHA Exposure in `/api/ready` (Feature 10)**:
    - Exposed `commitSha: process.env.VERCEL_GIT_COMMIT_SHA || process.env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || "local-dev"` in public unauthenticated `/api/ready` JSON response and `X-Deployment-Sha` response header.
    - Updated `frontend/test/readinessGate.test.ts` with assertions on response body and headers across cached and fresh requests.
  - **Automated Production Smoke Script (Feature 11)**:
    - Created executable `scripts/smoke-prod.sh` probing the 5 essential production endpoints:
      1. `/api/health`: HTTP 200 with zero unauthenticated diagnostic leakage.
      2. `/api/ready`: public boolean readiness status + `commitSha` exposure, `X-Deployment-Sha` header, and optional `EXPECTED_SHA` verification.
      3. `/api/units`: packaging serial masking (`[PROTECTED]` or omitted across all 14 units).
      4. `/api/pos/sell`: unauthenticated request strictly rejected with HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`). Verified live against Vercel production (`pharmatree.vercel.app`, commit `ad5fd62`): `/api/ready` reports `ready: true`, all 5 subsystems `ok` (`rpc: ok`, `database: ok`, `redis: ok`, `relayer: ok`, `env: ok`). Rate limiting verified with 35 sequential requests: exactly 30 allowed under quota (HTTP 401), exactly 5 blocked over quota with HTTP 429 (`RATE_LIMITED`, cutover at request 30 -> 31, arithmetic verified $30 + 5 = 35$). Full raw status codes saved in `evidence/rate-limit-burst-raw.json` and summary in `evidence/smoke-burst-evidence.txt`.
      5. `/api/pos/verify`: nonexistent unit uniform HTTP 404 UNIT_NOT_FOUND.
    - Executed versioned database migration `database/migrations/003_drop_serial_column_safe.sql` on production Neon via `npm run db:migrate` (applied migrations: 001, 002, 003 tracked; `serial` column safely dropped with zero data loss across 14 units).
  - **Documentation & Tracker Reconciliation (Feature 12)**:
    - Reconciled Gate 0.3 status in `PROGRESS_TRACKER.md` using `backend/scripts/audit-roles-readonly.ts` output evidence (`backend/audit-roles-evidence.json`, block 12146900): Safe holds DEFAULT_ADMIN_ROLE, Deployer holds 0 admin roles, Relayer holds 0 roles, Safe threshold 2 of 3 signers verified (developer-operated Sepolia testnet prototype keys).
    - Reconciled Slither static analysis claims to "0 High, 7 triaged Medium" across Step 2.4 and Gate 2 checklist.
    - Reconciled monorepo test counts: **454 PR fast suite** in CI (93 Hardhat + 361 Vitest across 31 test files; 357 passing + 4 skipped without DB locally), **63 Nightly oracle**, **517 full automated suite total** (100% green).
    - Updated `AGENTS.md` and `PROJECT_DOCUMENTATION.md` Section 13 Environment Variables with all active runtime variables (`READY_TOKEN`, `VERCEL_ENV`, `APP_ENV`, `NEXT_PUBLIC_APP_ENV`, `RELAYER_MIN_ETH`, `RPC_STALL_TIMEOUT_MS`, `CLIENT_IP_SECRET`, `ALLOW_LEGACY_SEALS`, `PHARMA_TENANTS_CONFIG`, `DATA_DIR`, `POSTGRES_URL`, `UPSTASH_REDIS_REST_URL` / `KV_REST_API_URL`, `UPSTASH_REDIS_REST_TOKEN` / `KV_REST_API_TOKEN`) and removed dead `PINATA_*` keys.
    - Synchronized `PROGRESS.md` to reflect active milestones and verified statuses.
  - **Environment Readiness & Vercel KV Dual-Support (Feature 14)**:
    - Implemented pure, zero-throw `evaluateEnvReadiness(env, appEnv)` in `frontend/src/lib/server/envReadiness.ts` and 19 unit tests in `frontend/test/envReadiness.test.ts`.
    - Integrated native support for Vercel KV (`KV_REST_API_URL`, `KV_REST_API_TOKEN`) alongside `UPSTASH_REDIS_REST_*` in `rateLimit.ts` and `envReadiness.ts`.
    - Wired `checks.env` and `checks.redis` into `/api/ready`, folding both into `allPassed` and gating `missingEnv` / `placeholderEnv` diagnostics behind `READY_TOKEN`.
    - Hardened `scripts/smoke-prod.sh` Check 2 to strictly require HTTP 200, `ready: true`, `checks.redis == "ok"`, and `checks.env == "ok"`.
  - **Resume Claims Synchronization & Dual Remote Git Push (Feature 13)**:
    - Synchronized resume templates in `~/Downloads/resume/` to "automated security scanning and threat modeling (7 Slither Medium triage fingerprints, Gitleaks CI canary)".
    - Executed full monorepo verification: `npm run test:all` (93 Hardhat + 361 Vitest + Next.js build), Turbopack build (17/17 routes), and ESLint (0 errors, 0 warnings).
    - Pushed cleanly to both remotes: `origin main` and `public-repo main` with author `ayonm95` (strict ZERO AI co-authorship trailers).

- **Milestone 5: Rulesets, Consolidation & Dual Remote Push [COMPLETED & VERIFIED]**:
  - **Progress Trackers Consolidation (Feature 7)**:
    - Consolidated single source of truth in `PROGRESS_TRACKER.md` with full 5-gate matrices, 4-column verification tables, and complete chronological sprint log.
    - Formulated clean, synchronized executive summary in `PROGRESS.md` conforming to User Global Rule Section 1 with explicit canonical pointer to `PROGRESS_TRACKER.md`.
    - Reconciled monorepo test counts: **411 PR suite** (93 Hardhat + 318 Vitest across 26 test files), **63 Nightly oracle**, **474 full automated suite total** (100% green).
  - **Master Documentation Synchronization (Feature 8)**:
    - Updated `README.md` and `PROJECT_DOCUMENTATION.md` to reflect 474 automated tests (411 PR deterministic suite).
    - Documented `🔒 CI Security Gates & Automated Triage Gatekeepers`: Slither 64-char hex SHA-256 AST fingerprints, Gitleaks canary CI test, and fail-closed `ci-gate` aggregator.
    - Updated `PROJECT_DOCUMENTATION.md` Section 15.3 and Section 16 Threat Model with `THREAT-SERIAL-LEAK`, `THREAT-CUTOFF-TAMPER`, and `THREAT-SCANNER-BYPASS`.
  - **Resume Claims Synchronization (Feature 9)**:
    - Synchronized all resume templates (`resume-template.html`, `ayon_christ_template.html`, and `untitled folder/` duplicates) and Word documents (`Ayon_Moitra_CV_Updated.docx`) in `~/Downloads/resume/` with honest prototype wording.
    - Explicitly claimed: *"Sepolia testnet prototype"*, *"security review"* with 7 Slither Medium triage fingerprints & Gitleaks CI canary, and 474 automated tests (411 PR + 63 oracle).
    - Recompiled PDFs via headless Google Chrome; verified `Ayon_Moitra_Resume_FINALLL_Updated.pdf` is **exactly 2 pages** and `ayon_christ_resume.pdf` is **exactly 1 page**.
  - **Clean Git Commit & Dual Remote Push (Feature 10)**:
    - Configured explicit author identity: `ayonm95 <102528520+ayonm95@users.noreply.github.com>`.
    - Confirmed zero AI co-authorship trailers and zero staged secrets.
    - Pushed cleanly to both remotes: `origin main` and `public-repo main`.

- **Milestone 4: Scan Hygiene & Serial Elimination [COMPLETED & VERIFIED]**:
  - **Slither AST Fingerprint Triage**:
    - Triaged all 7 Medium findings with exact 64-character lowercase hex SHA-256 AST fingerprints in `backend/slither-triage.json`.
    - Added automated verification script `scripts/check-slither-triage.py` asserting strict matching and state-machine rationales.
  - **Gitleaks CI Canary Positive Control**:
    - Planted synthetic canary secret in `.github/workflows/ci.yml`, asserted detection and non-zero exit code as a positive control, restored pristine working tree, and executed full-history scanner.
  - **Fail-Closed CI Aggregator Gate (`ci-gate`)**:
    - Added aggregator status check job in `.github/workflows/ci.yml` requiring 6 security/test jobs (`security-gitleaks`, `security-semgrep`, `security-slither`, `test-contracts`, `test-frontend`, `test-postgres`) to pass before merge (expanded to 7 upstream jobs when `gate3` was added).
  - **Plaintext Serial Elimination**:
    - Dropped `serial VARCHAR(32)` column from database schema and interfaces in `frontend/src/lib/db.ts` and `frontend/src/lib/indexer.ts` (`ALTER TABLE units DROP COLUMN IF EXISTS serial;`).
    - Relocated test fixtures from `frontend/src/fixtures/demo-fixtures.json` to `frontend/test/fixtures/demo-fixtures.json` outside the runtime bundle.
    - Masked plaintext serials in `GET /api/units` (`[PROTECTED]`).

### 📅 November 15, 2026
- **Milestone 2: Server-Only Cutoff Hardening [COMPLETED & VERIFIED]**:
  - Added `legacyBareHashMaxUnitId: 14` to `backend/deployments/sepolia.json`.
  - Purged client-side `NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID` build-time environment variable.
  - Authored `frontend/src/lib/server/cutoffConfig.ts` with hard boot assertion `cutoff <= 14`.
  - Dynamic `unitCounter()` re-read in `/api/pos/verify` and `/api/ready`.
  - Added 13 tests in `frontend/test/cutoffHardening.test.ts` (bringing Vitest PR fast suite to 318 passing across 26 test files; PR suite total to 411).
- **Milestone 1: Operator Verification & Production Proof [COMPLETED & VERIFIED]**:
  - Verified deployed SHA `d63abfa4c5ee0eda8d685b593f8cc135367b5471` on Vercel deployment `7803244183`.
  - Validated preview deployment protection ("Only Preview Deployments").
  - Verified `/api/health` sanitized, `/api/units` masked, and `/api/pos/sell` returning 401 for unauthenticated calls.
- **Milestone 3: Real Integration Test Harness [COMPLETED & VERIFIED]**:
  - **Dynamic Chain ID & Local RPC Isolation**: Updated `frontend/src/lib/rpc.ts` to dynamically resolve chain ID from `NEXT_PUBLIC_CHAIN_ID || SEPOLIA_CHAIN_ID || 11155111` and strictly prevent appending public Sepolia endpoints when connecting to local RPCs (`127.0.0.1` / `localhost`).
  - **Local Contract Deployment Script**: Implemented `backend/scripts/deploy-local.ts` to deploy `PharmaTreeForwarder` and `PharmaTree` onto local Hardhat node (`127.0.0.1:8545`) with sequenced nonce management, and automatically grant `MANUFACTURER_ROLE` to Hardhat Account #1 (`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`).
  - **Automated Live Integration Test Runner**: Implemented `backend/scripts/run-real-integration-test.ts` providing 100% genuine end-to-end integration testing:
    1. Spawns Hardhat local node on port 8545 (`127.0.0.1`) with polling readiness detection on blockNumber.
    2. Deploys contracts and configures authenticated tenant context.
    3. Launches real Next.js application on dedicated port 3001 with dynamic local environment variables and health readiness polling.
    4. Executes live on-chain root unit minting via manufacturer wallet (`unitBySerialHash === 1`).
    5. Issues EIP-712 tamper seal via HTTP `POST /api/units/issue-seal` (verifying 12-char Crockford secret and 409 Conflict replay resistance).
    6. Resolves canonical GS1 Digital Link HTTP `GET /01/{gtin}/10/{lot}/21/{serial}` with `redirect: "manual"` (verifying HTTP 307 temporary redirect to `/verify?unitId=1...` and HTTP 404 on tampered serial).
    7. Validates 5-tier POS verify lifecycle pre-scratch (`tamperSealStatus: "unverified"`, Tier 1 authentic) and post-scratch (`tamperSealStatus: "verified"`, Tier 5 authentic).
    8. Asserts second scratch attempt returns `tamperSealStatus: "consumed"`.
    9. Verifies consumer UI verification page renders HTTP 200 with SSR markup.
    10. Cleanly tears down child processes and releases ports with 0 orphaned daemons.
  - **Root NPM Script**: Added `"test:integration": "npm --prefix backend run test:integration"` in root `package.json`.
  - **Mocked vs Live Test Audit**: Documented complete inventory of mocked unit/handler tests vs live EVM suites in `PROJECT_DOCUMENTATION.md` Section 15.1.
- **Milestone 3 / Final Milestone: Final Security Hardening, Invariant Reconciliation & Production Isolation [COMPLETED & VERIFIED]**:
  - **Bounded Legacy Bare-Hash Fallback & PT1 Minting Alignment (T1+T2)**:
    - Defined and exported `LEGACY_BARE_HASH_MAX_UNIT_ID = 14` in `frontend/src/lib/pharmaTree.ts`.
    - Re-exported `computeDomainSeparatedUnitHash = computeSerialHash` and `normalizeSerial` in `pharmaTree.ts`.
    - Bounded bare-hash fallback matching logic in `frontend/src/lib/tierEvaluator.ts` and `frontend/src/app/api/pos/verify/route.ts` strictly to units where $\text{unitId} \le 14$.
    - For units with $\text{unitId} > 14$, domain separation `keccak256(abi.encode("PT1", gtin, lot, serial))` is mandatory and bare-hash fallbacks are strictly rejected.
    - Aligned `frontend/src/hooks/useWalletActions.ts:createMedicine` to compute domain-separated serial hash via `computeSerialHash(effectiveGtin, effectiveLot, autoSerial)` instead of bare hash.
  - **Honest Headline on Consumer Verification (`/verify`)**:
    - When `packagingSerialVerified === false`, the UI renders the honest verdict `"Provenance Shown — Packaging Not Verified"` with a neutral/warning badge (`variant: "warning"`, `icon: AlertTriangle`), strictly suppressing green "Verified Authentic" or "Genuine" verdicts.
  - **Removal of Artificial Timing Sleep**:
    - Eliminated the 250ms `equalizeTiming` sleep function and calls in `frontend/src/app/api/pos/verify/route.ts` in favor of production sliding-window rate limiters (30 req/min IP, 120 req/min tenant) and uniform 404 responses.
  - **Boundary Tests & Honest Headline Invariant Validation (T2)**:
    - Authored tests `TDD-M2-025` (#14 accepts bare-hash lookup), `TDD-M2-026` (#15 rejects bare-hash lookup), `TDD-M2-027` (#15 accepts domain-separated lookup), and `TDD-M2-028` (honest headline invariant) in `frontend/test/unitNotFoundFix.test.ts`. 28/28 tests passing.
  - **Tenant Demo Sandbox Purge & Production Isolation (T4)**:
    - Purged `DEFAULT_DEMO_SANDBOX_TENANT` and `allowDemoFallback` from `frontend/src/lib/tenantAuth.ts`.
    - Updated API routes (`pos/sell`, `pos/incident`, `units/issue-seal`, `pos/verify`) to remove `allowDemoFallback`. Unauthenticated calls fail closed returning HTTP 401 `MISSING_TENANT_KEY`.
    - Migrated test fixtures in `frontend/test/tenantAuth.test.ts` and `frontend/test/posSellApi.test.ts` from `demo-public-sandbox` to explicit `test-tenant-standard`.
  - **Automated Nightly Sepolia Oracle CI Workflow (T5)**:
    - Created `.github/workflows/oracle-nightly.yml` scheduled daily at 02:00 UTC (cron `'0 2 * * *'`).
    - Decoupled `adversarialSepoliaOracleChallenger2.test.ts` in `frontend/vitest.config.mts` behind `process.env.RUN_ORACLE_TESTS === "true"`.
    - Added `"test:oracle": "RUN_ORACLE_TESTS=true vitest run test/adversarialSepoliaOracleChallenger2.test.ts"` in `frontend/package.json`.
  - **5-Point Production Verification & Rollback Procedure (T3)**:
    - Verified production live state against 5 critical criteria:
      1. Health check reachable: `/api/health` returns healthy with reachable sealStore.
      2. Non-existent units return uniform 404 with no sensitive reflection.
      3. Existing legacy units (e.g. Unit #1, #9) verify with on-chain provenance.
      4. POS status gating prevents premature dispensing of in-transit / quarantined stock.
      5. Multi-tenant API routes fail-closed with HTTP 401 when tenant key is omitted.
    - Explicit rollback procedure committed:
      *"if any check fails, re-protect production immediately and revert to 66ee29f"*.
  - **Automated Verification**:
    - Smart contract tests: **93/93 passing** (Hardhat).
    - Frontend security & API tests: **304/304 passing** across 25 test files (Vitest fast suite).
    - Nightly Sepolia oracle tests: **63/63 passing** on demand (`npm run test:oracle`).
    - Total Monorepo Suite: **397 PR tests + 63 oracle tests = 460 tests passing (100% green)**.
    - ESLint: **0 errors, 0 warnings**.
    - Next.js Turbopack build: **17/17 static page targets generated cleanly**.

### 📅 November 13, 2026
- **Manufacturer-Only EIP-712 Seal Issuance, Composite Key Schema, Sandbox Purge & Production Hardening [COMPLETED & VERIFIED]**:
  - **Manufacturer-Only EIP-712 Seal Issuance (Item 1)**:
    - Implemented strict EIP-712 typed data verification (`IssueSeal(uint256 unitId, bytes32 serialHash, bytes32 nonce, uint256 deadline)`) in `POST /api/units/issue-seal`.
    - Enforced that the recovered signer MUST strictly match `unit.manufacturer` from on-chain genesis data. Rejected distributors, current owners, and unprivileged third parties with HTTP 403 `FORBIDDEN`.
    - Integrated single-use nonce replay protection via `consumeResetNonce` domain-separated key (`issue:${nonce}`).
    - Enforced signature deadline bounds ($\le 10$ minutes).
    - Updated `useWalletActions.ts` (`createMedicine`) to prompt manufacturer wallet EIP-712 typed data signature and pass credentials to issuance pipeline.
  - **Database Migration 002 & Composite Key Architecture (Item 2)**:
    - Backfilled `chain_id = 11155111` and `contract_address = '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc'` across all existing seal rows.
    - Upgraded `seal_secrets` primary key to composite `(chain_id, contract_address, unit_id)`. Settled table name universally to `seal_secrets` across documentation and schema.
    - Authored migration script `database/migrations/002_composite_key_seal_secrets.sql`.
  - **Degraded Mode & Unprovisioned Units Handling (Item 3)**:
    - When database store is offline, `/api/pos/verify` returns `authentic: true`, `dispensable: true`, and `tamperSealStatus: "unavailable"`.
    - Consumer UI (`/verify`) displays amber notice `"On-Chain Verified (Tier 5 Store Offline)"` and NEVER displays `"100% genuine"`.
    - Units without registered seal records display `"Seal: not provisioned"` without triggering siren alarms or counterfeit incident reports.
  - **Sandbox & Demo Code Purge (Item 4)**:
    - Completely purged `isDemoSandboxUnit`, simulation banners, and demo fallbacks from production routes and components.
    - Deleted obsolete `frontend/test/demoSelectorAndRotation.test.ts` test file.
    - Purged `DEMO_SEAL_CODES` and `DEMO_SANDBOX_ENABLED` from documentation and environment variable configurations.
  - **Route Count & Turbopack Reconciliation (Item 5)**:
    - Reconciled exact route count: 19 application routes total (10 static pages/metadata routes + 9 dynamic server-rendered API/resolver routes).
    - Turbopack compiles 17 static page generation worker targets (`17/17`) cleanly in 309ms.
  - **Branch Protection & Verification Rigor (Item 6)**:
    - Branch protection enabled on `main` across both GitHub remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`), enforcing required CI status checks before merge.
    - Merged PR #14 via verified GitHub Actions CI run `43372173087` (100% Green).
  - **Superseded (Demo Sandbox Purged)**:
    - Demo sandbox tier (`demo-public-sandbox`), `DEFAULT_DEMO_SANDBOX_TENANT`, and `allowDemoFallback` have been completely purged from production, API routes, and test suites. POS endpoints strictly require valid tenant API keys with fail-closed 401 authentication.
    - Confirmed zero bypass capabilities: sliding-window rate limiters (30 req/min IP, 120 req/min tenant) and fail-closed 503 behavior execute unconditionally on live deployments without override headers.
  - **Live Production Health Check & Migration 002 Verification (Item 8)**:
    - Live health telemetry probe at `https://pharmatree.vercel.app/api/health` confirmed `status: "healthy"` with `sealStore: { "status": "reachable", "latencyMs": 222 }` (warm baseline 222ms, active query `SELECT 1 FROM seal_secrets LIMIT 1;`).
    - Verified Sepolia RPC connection (66ms latency, block #12123952), PharmaTree v2 contract operational (14 registered units at `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`), and relayer solvency (0.1000 ETH at `0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`).
    - Verified security hardening active: CSP enforced, sliding-window rate limiting active, input sanitization enforced, anti-replay defense active.
    - Verified migration 002 (`database/migrations/002_composite_key_seal_secrets.sql`) execution: dual architecture (standalone SQL + runtime bootstrap in `initDbSchema()` in `frontend/src/lib/db.ts`) confirmed active with composite primary key `(chain_id, contract_address, unit_id)`.
- **Step 1.8: Sepolia Safe 2-of-3 Multisig Admin Handover & Step 1.17: Preview Protection [COMPLETED & VERIFIED]**:
  - **Sepolia Safe 2-of-3 Multisig Deployment**:
    - Deployed Gnosis Safe v1.3.0 proxy via canonical `SafeProxyFactory` (`0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2`) on Ethereum Sepolia.
    - Contract Address: `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`.
    - Signers:
      1. `0x65371f0ddFa0AD6e7655243cD2A2567328EA1537`
      2. `0xe88a5608B536BCc9d557823234BacA9a00F2540B`
      3. `0x1589df48e9F04926E260Bf813c42dFb4a71893A3`
    - Threshold: 2 of 3.
    - Deployment Tx Hash: `0x174651417968e457669e84244a71f80d7a441682e0368a64fd9626c9442fff07` (mined in block 12124343).
    - Verified on-chain: `getOwners()` returned 3 signers, `getThreshold()` returned 2.
    - Safe Web App Portal: `https://app.safe.global/home?safe=sep:0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`.
  - **On-Chain Two-Step Admin Handover**:
    - Executed `proposeNewAdmin(0x0804201DF0d4Be73C24bf2dc1BADed2E14973811)` from current admin wallet `0x65371f...1537` on `PharmaTree` (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`).
    - Propose Tx Hash: `0x13a3febbe3789688d38e7fbd4aff9e78277111f41000c8dd8c65701fe6b5d1e8` (mined in block 12124349).
    - Confirmed on-chain: `pharmaTree.pendingAdmin()` equals `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`.
    - Automated script: `backend/scripts/deploy-safe-and-propose-admin.ts`.
  - **Step 1.17: Vercel Preview Deployment Protection**:
    - Enabled Vercel Authentication for preview deployments in project settings by operator.
    - Prevents public probing of preview deployments and protects sponsored relayer gas against abuse.
- **Milestone 2: Resolution of UNIT_NOT_FOUND, Decoupled Consumer Inspection, Bare Hash Fallback & Zero Data Leakage Hardening [COMPLETED & VERIFIED]**:
  - **Decoupled Consumer Verification & Inspection (`frontend/src/app/verify/page.tsx`, `frontend/src/lib/tierEvaluator.ts`)**:
    - Decoupled on-chain unit inspection from packaging serial requirement. In `verify/page.tsx`, omitting the `serial` parameter now displays complete on-chain provenance (Genesis manufacturer, current custodian, status, batch details, expiry, quantity) along with an amber informational badge `"Packaging Serial: Unverified"` and guidance to enter the packaging serial for Tier 1 anti-counterfeiting verification, rather than wiping unit details or throwing false `UNIT_NOT_FOUND` errors.
    - Added an optional Packaging Serial input field to the consumer verification search form alongside Unit ID, enabling users with physical packaging serials to achieve complete Tier 1 physical cryptographic verification.
  - **Bare Keccak256 Serial Hash Fallback for GS1 Scans (`frontend/src/app/api/pos/verify/route.ts`, `frontend/src/lib/tierEvaluator.ts`)**:
    - When parsing full GS1 Digital Links (`/01/{gtin}/10/{lot}/21/{serial}`), domain-separated hash `keccak256(abi.encode("PT1", gtin, lot, serial))` is computed first. If no matching unit is found, the system falls back to bare UTF-8 hash `keccak256(toUtf8Bytes(serial))` on `unitBySerialHash`.
    - This bridges compatibility between legacy units minted with bare UTF-8 serial hashes and modern GS1-encoded physical barcodes, eliminating `UNIT_NOT_FOUND` across standard scanner sweeps.
  - **POS Kiosk Manual Entry & Scratch Seal Verification Fix (`frontend/src/app/pos/page.tsx`)**:
    - Fixed POS kiosk manual unit entry flow: allowing unit lookup and status inspection without false counterfeit sirens or panic alarms.
    - Fixed scratch seal verification in POS kiosk (`handleVerifyTamperPin`): dynamically forwards the active packaging serial when validating the scratch PIN against `/api/pos/verify`, permanently eliminating false `404 UNIT_NOT_FOUND` on legitimate tamper seal checks.
  - **Zero Data Leakage & Error Sanitization (`frontend/src/lib/errorSanitizer.ts`)**:
    - Created universal `sanitizeErrorMessage` utility.
    - Sanitized all catch blocks across API routes (`/api/pos/verify`, `/api/scan`, `/api/pos/sell`, `/api/units`, `/api/pos/seal/reset`), redacting RPC URLs, PostgreSQL database URIs, Ethereum private keys, and server filesystem paths. In production, uniform non-leaking fallback strings are enforced.
    - Masked plaintext serials in `GET /api/units` (`serial: "[PROTECTED]"` and `displaySerial: "XXXX-XXXX-..."`), preventing serial enumeration and visual cloning.
  - **Timing Normalization & Anti-Oracle Protection (`frontend/src/app/api/pos/verify/route.ts`)**:
    - Equalized response latency across unit lookup and serial mismatch rejection paths to 250ms, mitigating timing side-channel attacks aimed at determining whether a unit ID exists on-chain.
  - **Automated Verification & Test Matrix**:
    - Authored comprehensive TDD test suite `frontend/test/unitNotFoundFix.test.ts` (24 tests passing).
    - Authored adversarial challenger stress suite `frontend/test/adversarialStressChallenger1.test.ts` (23 tests passing).
    - Authored Sepolia oracle verification suite `frontend/test/adversarialSepoliaOracleChallenger2.test.ts` (63 tests passing) and script `backend/scripts/challenger2-sepolia-oracle.ts`.
    - Hardhat smart contract tests: **93/93 passing** (5 test suites).
    - Vitest frontend security & API tests (PR Suite): **304/304 passing** across 25 test files.
    - Nightly Sepolia Oracle Suite: **63/63 passing** (plus 195 on-chain empirical assertions).
    - Total Monorepo Suite: **460 tests passing (100% green)**.
    - ESLint: **0 errors, 0 warnings**.
    - Next.js Turbopack build: **17/17 static pages generated cleanly** (19 application routes).
    - Security Scans: Slither (7 triaged Medium findings, 0 untriaged), Gitleaks (267 commits scanned, 0 leaks), Semgrep (7 triaged findings, 0 untriaged).
  - **Monorepo Test Suite**:
    - Smart contract tests: **93/93 passing** (Hardhat).
    - Frontend security & API tests: **304/304 passing** across 25 test files (Vitest PR suite) + **63/63 passing** (Nightly oracle suite).
    - ESLint: **0 errors, 0 warnings**.
    - Turbopack Next.js production build: **19 application routes compiled cleanly (17 static page worker targets)**.
    - Total Monorepo Suite: **460 tests passing (100% green)**.

### 🚀 Open Roadmap Tasks & Next Steps

1. **`/api/ready` Deployment Gate (Gate 4)**:
   - **Type**: Automated CI/CD deployment check & pre-traffic readiness gate.
   - **Specification**: Evaluates all 4 dependencies simultaneously (Neon DB connection + migrations current, Upstash Redis rate limiter connected, Sepolia RPC responsive < 1500ms, Relayer balance > 0.01 ETH).
   - **Behavior**: Returns `200 OK` only when 100% ready; returns `503 Service Unavailable` with sub-system breakdown on partial readiness, preventing traffic routing during cold boots or database maintenance.
   - **Target**: Integrated into Vercel Deployment Checks and GitHub Actions workflow.

2. **Preview Deployment Protection (Gate 4 / Security)**:
   - **Type**: Infrastructure security hardening on Vercel preview environments.
   - **Specification**: Restrict public access to PR preview URLs (`*.vercel.app`) using Vercel Authentication or password protection, ensuring environments with `VERCEL_ENV !== 'production'` cannot be probed externally.
   - **Status**: ✅ **Enabled and verified active** in Vercel Project Settings by operator (Nov 13, 2026). Prevents public scraping and gas drainage on preview deployments.

3. **Sepolia Safe 2-of-3 Multisig Admin Handover (Step 1.8 / Gate 2)**:
   - **Type**: Smart contract governance decentralization.
   - **Specification**: Deploy a 2-of-3 Gnosis Safe multisig on Ethereum Sepolia. Transfer `DEFAULT_ADMIN_ROLE` from deployer EOA to Safe address via `PharmaTree.proposeNewAdmin(safeAddress)`.
   - **Status**: ✅ **Deployed & Proposed On-Chain** (Nov 13, 2026).
     - Safe Address: `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`
     - Signers: `0x65371f0ddFa0AD6e7655243cD2A2567328EA1537`, `0xe88a5608B536BCc9d557823234BacA9a00F2540B`, `0x1589df48e9F04926E260Bf813c42dFb4a71893A3`
     - Threshold: 2 of 3
     - Deployment Tx: `0x174651417968e457669e84244a71f80d7a441682e0368a64fd9626c9442fff07` (block 12124343)
     - Propose Tx: `0x13a3febbe3789688d38e7fbd4aff9e78277111f41000c8dd8c65701fe6b5d1e8` (block 12124349)
     - On-Chain `pendingAdmin`: `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`

### 📅 November 6, 2026
- **POS Dispense Serial Forwarding, Created Unit QR Fix & Rate-Limiter Fail-Closed Resolution**:
  - **Rate Limiter Fail-Closed Scope Resolution (`pos/verify` & `pos/sell`)**:
    - Diagnosed production issue where `/api/pos/verify` returned HTTP 503 `RATE_LIMIT_SERVICE_UNAVAILABLE` ("Verification service temporarily unavailable. Rate limiter offline."): `checkRateLimitAsync` in `frontend/src/lib/rateLimit.ts` defaulted `failClosed` to `process.env.NODE_ENV === "production"`, causing unconfigured Upstash Redis credentials to treat read-only verification queries as fail-closed Redis errors.
    - Adjusted `failClosed` default to `false` for read-only query endpoints, allowing `/api/pos/verify`, `/api/scan`, and `/api/demo/seal-code` to smoothly utilize the in-memory sliding window limiter when Upstash is unconfigured, while preserving strict 503 fail-closed behavior on actual Redis connection failures or timeouts.
    - Updated `frontend/src/app/api/pos/sell/route.ts` and `rateLimit.ts` to permit simulated sandbox sales when `DEMO_SANDBOX_ENABLED === "true"`, preventing `SPONSORED_SALES_DISABLED` from bricking POS kiosk checkout in demo environments.
    - Added unit test cases in `frontend/test/rateLimit.test.ts` verifying in-memory fallback for verification queries and simulated sales.
  - **POS Dispense Serial Forwarding**: Fixed critical bug where `handleDispense` in `frontend/src/app/pos/page.tsx` omitted the packaging `serial` when calling `/api/pos/sell`. Because `/api/pos/sell` enforces cryptographic serial verification (anti-probing), missing serials caused every dispensing transaction to return `404 UNIT_NOT_FOUND`. Now passes `serial: serialToSend` (resolved from scanned code, demo fixtures, or client known serials).
  - **Dynamic POS Audit Scenarios**: Replaced stale hardcoded scenario buttons in `pos/page.tsx` with dynamic `demoFixtures.map(...)` including all 10 demo fixtures with live status labels (Ready, Sold, In-Transit, Quarantined) and active dispensary terminal toggle (Pharmacy vs Manufacturer).
  - **Newly Created Units & QR Serial Binding**:
    - Created `frontend/src/lib/clientUnits.ts` to persist newly created unit serials in `localStorage`.
    - Updated `createMedicine` in `frontend/src/hooks/useWalletActions.ts` to capture the minted `unitId` from transaction receipts and record the serial.
    - Updated `QrCard.tsx` and `QrCodeModal.tsx` to automatically append `&serial=...` to the generated verification QR code and display the packaging serial.
    - Updated `frontend/src/lib/tierEvaluator.ts` and `/api/pos/sell/route.ts` to remove the `unitId <= 10` restriction on bare keccak256 hash matching, enabling cryptographic verification for all newly created on-chain units (e.g. Unit 11+).
    - Updated `frontend/src/app/verify/page.tsx` with helpful anti-enumeration guard messaging when sandbox mode is enabled and serial parameter is missing.
  - **Automated Verification**: **293 tests passing** (93 Hardhat, 200 Vitest). Next.js Turbopack 19/19 routes compiled cleanly with 0 errors.
- **Step 1.13 & Step 1.14: Production Hardening, Server-Side Seal Pipeline & Sandbox Isolation [COMPLETED & VERIFIED]**:
  - **Server-Side Seal Issuance Pipeline (`POST /api/units/issue-seal`)**:
    - Created dedicated server endpoint generating 12-character Crockford Base32 secrets using CSPRNG (`crypto.randomBytes`).
    - Computes domain-separated HMAC v2 verifiers (`v2:sha256(SEAL_PEPPER, payload)`) and atomically registers seals in PostgreSQL `seal_secrets`.
    - Idempotency enforced via `ON CONFLICT (unit_id) DO UPDATE ... WHERE seal_secrets.state <> 'active'`, completely preventing silent overwrites of already printed labels.
    - Write-once / print-once security: `POST` returns secret once for label generation; `GET` returns 405 Method Not Allowed.
    - Demoted `frontend/src/lib/clientUnits.ts` from sole persistence to client-side UX cache fallback; freshly registered units (Unit #11+) now immediately possess durable backing rows.
    - Fixed Unit #11 503 error class (`DurableStoreUnavailable` / `STORE_UNAVAILABLE`) permanently.
  - **CSPRNG Hardening in `serial.ts`**:
    - Removed `Math.random()` fallback in `generateClientSerial()`. Throws explicit Error if `crypto.getRandomValues` is absent.
  - **Durable Store Health Instrumentation**:
    - Extended `/api/health` to perform active queries against the `seal_secrets` table, reporting `sealStore: { status: "reachable", latencyMs: N }`.
  - **Production Sandbox Isolation & `VERCEL_ENV` Hardening**:
    - Migrated ambiguous `process.env.NODE_ENV === "production"` checks to strict `process.env.VERCEL_ENV === "production"`.
    - Gated demo fixtures quick-selector panel in `pos/page.tsx` behind `NEXT_PUBLIC_DEMO_SANDBOX_ENABLED === "true"`.
    - Enforced fail-closed startup logging when Upstash credentials are missing in production.
    - Strictly disallowed `ALLOW_LEGACY_SEALS` in production environments.
  - **Automated Verification**:
    - Vitest: **211/211 tests passing across 18 test files** (+9 tests in `sealIssuancePipeline.test.ts`, +2 tests in `rateLimit.test.ts`).
    - Monorepo Total: **304 passing tests** (93 Hardhat, 211 Vitest).
    - Next.js Turbopack production build: **20/20 routes compiled cleanly with 0 errors**.

- **Step 1.12: In-Transit & Quarantine Handling at POS Scanner [PR #12 MERGED]**:
  - **Decoupled Status Gating from Authenticity**:
    - Decoupled `dispensable: boolean` and `blockReason: string | null` from `authentic: boolean` in `frontend/src/lib/tierEvaluator.ts`.
    - In-transit units (`status == 1`) evaluate as `authentic: true, dispensable: false, blockReason: "IN_TRANSIT_PENDING_ACCEPTANCE"`, completely suppressing false counterfeit sirens, incident rows, and red replay attack banners.
    - Quarantined units (`status == 3`) evaluate with `blockReason: "REJECTED_QUARANTINE"`, guiding users to contact QA auditors.
    - Dual audience support: `audience: "pos"` locks dispensing; `audience: "consumer"` returns clear custody notice.
  - **Anti-Probing & Authorization Hardening in `/api/pos/sell`**:
    - Serial hash and tenant whitelist are verified before disclosing unit status; unauthorized callers receive uniform 404/403 to prevent unit state enumeration.
    - Status rejections return HTTP 400 with `retryable: false` (`IN_TRANSIT_PENDING_ACCEPTANCE`, `REJECTED_QUARANTINE`); mark sale row `FAILED` via `recordSaleFailed` to release the unit-scoped unique index lock without consuming tenant quota.
  - **POS Kiosk UI Resilience**:
    - Rendered distinct amber in-transit notice and quarantine cards in `frontend/src/app/pos/page.tsx` with zero counterfeit sirens.
    - Disabled Confirm button and `Ctrl+Enter` / `Cmd+Enter` keyboard shortcuts when `canDispense` is false, displaying clear contextual explanations.
    - Added role-adaptive custody action buttons: displays "Accept on Transfers Tab" for pending receivers, or "Pending recipient confirmation" for senders.
  - **Automated Verification**:
    - Vitest: **196/196 tests passing** (+11 new tests in `frontend/test/posStatusGating.test.ts`).
    - Monorepo Total: **289 passing tests** (93 Hardhat, 196 Vitest).
    - ESLint: **0 errors, 0 warnings**.
    - Turbopack Next.js production build: **19/19 routes compiled cleanly**.
  - **Remote Synchronization**:
    - PR #12 merged into `main` across both remotes: `origin` (`ayonm95/Pharma#12`) and `public-repo` (`ayonm95/pharmatree#12`).

- **Step 1.11: Demo Selector from Fixtures & Immediate Seal Rotation [PR #11 MERGED]**:
  - Replaced hardcoded client-side seal map with dynamic quick selector derived from `demo-fixtures.json` (all 10 units including #7 Azithromycin).
  - Completely purged all seal secrets and Crockford Base32 strings from client-side bundles and source files (`verify/page.tsx`, `pos/page.tsx`).
  - Implemented server-side `GET /api/demo/seal-code` sourcing secrets from `DEMO_SEAL_CODES` environment variable, strictly gated by `isDemoSandboxUnit()`.
  - Immediate CSPRNG seal rotation; regenerated `v2:` verifiers in `backend/data/sepolia-units.json`. Old demo seal codes now cleanly evaluate as invalid.
  - Preserved uniform 404 anti-enumeration defense when sandbox mode is disabled.
  - Accepted `?id=` and `?unitId=` query parameter aliases across verification and scanning endpoints.
  - Automated Verification: **13 unit tests passing** in `frontend/test/demoSelectorAndRotation.test.ts`.

### 📅 November 5, 2026
- **Tracking Architecture Alignment & Machine-Local Cleanup**:
  - Incorporated *PharmaTree Hardening Guide: Step-by-Step Implementation, Security Checks and Verification* into canonical `PROGRESS_TRACKER.md`.
  - Adopted 4-column verification rubric (`Item | Implemented | CI-tested | Deployed | Verified live`).
  - Untracked 26 machine-local files across `.agents/` and `backend/.agents/` via `git rm -r --cached`.
  - Updated `.gitignore` to strictly ignore `.agents/`, `scratch/`, and `.codebase-memory/`.
  - Confirmed zero absolute paths in `AGENTS.md` and `CLAUDE.md`.

### 📅 November 4, 2026
- **Phase 1 Remediation Execution [COMPLETED & VERIFIED]**:
  - **SEC-P1-01 [Smart Contract]**: Added `isAdministrativeReassignment` tracking in `backend/contracts/PharmaTree.sol`. Enforced that revoked custodians cannot call `cancelTransfer` to abort administrative timelocked custody recoveries. Flag is set on `executeReassignment` and cleared on `acceptTransfer` / `rejectTransfer`.
  - **SEC-P1-02 & SEC-P1-03 [Smart Contract]**: Enforced active caller roles (`MANUFACTURER_ROLE` or `HANDLER_ROLE`), verified non-recalled batch status (`!recalledRoots`), and enforced unexpired parent unit assertions in `createChildUnitsBatch`.
  - **SEC-P1-05 [Smart Contract]**: Reordered role precedence in `recallRoot` so Admin/QA can recall competitor batches without hitting the `Manufacturer can only recall own batches` check.
  - **SEC-P2-002 [Crypto/Verification]**: Eliminated insecure `cleanSecret.length >= 8` bypass heuristic in `frontend/src/lib/tierEvaluator.ts`. Mandated strict Crockford Base32 HMAC v2 / SHA256 physical seal verification.
  - **SEC-P2-001 [Backend API]**: Implemented atomic preliminary idempotency reservation `reserveSaleIdempotencyKey` with status `PENDING` in `frontend/src/lib/db.ts` and `frontend/src/app/api/pos/sell/route.ts`. Eliminated TOCTOU race condition where concurrent checkouts double-dispensed stock.
  - **P3-01 & P3-03 [Frontend POS]**: Replaced 1,500ms hard scanner throttle in `frontend/src/app/pos/page.tsx` with intelligent payload-aware debouncing (1,200ms for duplicate barcodes, 250ms optical bounce for distinct codes). Replaced bare `Spacebar` checkout trigger with `Ctrl + Enter` (or `Cmd + Enter`) hotkey.
  - **Automated Verification**:
    - Hardhat: **93/93 tests passing** (added 4 new security regression tests).
    - Vitest: **69/69 tests passing** (added strict seal validation and atomic idempotency reservation tests).
    - ESLint: **0 errors, 0 warnings**.
    - Next.js Turbopack: **17/17 routes compiled successfully**.
    - Total test suite: **162/162 passing (100%)**.
  - **Git Remote Synchronization**:
    - Commit Hash: `511e9eb69345ab3eb8503835d59befd32413ebdb`
    - Pushed to `origin main` (`https://github.com/ayonm95/Pharma.git`) and `public-repo main` (`https://github.com/ayonm95/pharmatree.git`).
    - GitHub Actions CI Run: `41810341444` completed with **100% Success** (Gitleaks, Hardhat, Frontend build).
- **Codebase Knowledge Graph & Persistent Memory Synchronization**:
  - Re-indexed repository in `codebase-memory-mcp`: **1,367 nodes, 3,158 edges**; persisted graph written to `.codebase-memory/graph.db.zst`.
  - Saved durable memory note **#22** in `claude-mem` capturing Phase 1 security implementations, test verifications, and Phase 2 backlog.
  - Updated persistent work state to-do list (`pharma-remediation`) in `claude-mem`.
  - Created standardized canonical agent instruction document **`AGENTS.md`** and symlinked **`CLAUDE.md`** adhering to `/agents-md` best practices.
- **Live Vercel Production Environment Audit**:
  - Validated live Vercel deployment `https://pharmatree.vercel.app` (Deployment ID: `dpl_AngfswNMzKVXwsDQMGa5F3Wtqkyj`, Commit: `063d1aa`).
  - Executed end-to-end automated audit suite `scratch/full_app_audit.ts`: 19/19 checks passed (100% success rate).
  - Verified gasless meta-transaction relaying, EIP-712 forwarder signatures, Crockford Base32 HMAC physical seals, GS1 Digital Link resolvers, and incident reporting.

### 📅 November 5, 2026
- **UI/UX Polish: Transfer Status Badge Semantics & Dark-Theme Alert Contrast [COMPLETED & VERIFIED]**:
  - **Transfer Status Badge Role-Adaptive Semantics**:
    - Resolved critical UX defect where Unit #9 and other in-transit units prematurely displayed `"Transferred"` when an on-chain transfer was initiated but not yet accepted.
    - Implemented `getTransferBadgeState()` in `frontend/src/lib/statusFormatters.ts`: designated recipients view `"Awaiting Transfer Acceptance"`, current owners view `"Pending Transfer Acceptance"`, and observers view `"Pending Transfer Acceptance"`.
    - Fixed logic shadowing in `frontend/src/components/wallet/tabs/InventoryTab.tsx` where `hasTransferredPortion` overrode `unit.status === 1`.
    - Updated `frontend/src/components/wallet/tabs/OverviewTab.tsx`, `frontend/src/components/wallet/modals/UnitDetailModal.tsx`, `frontend/src/components/wallet/tabs/TransfersTab.tsx`, and `frontend/src/lib/lineage.ts` (`getPartitionBranchStats`) to properly propagate pending inbound/outbound custody states.
  - **Dark-Theme Notification Banner Contrast Remediation**:
    - Remediated blinding eye strain from high-glare `#fffbeb` pale-yellow notification banner on `#0f172a` dark canvas.
    - Added dark-theme warning token overrides in `frontend/src/styles/tokens.css` (`--color-warning: #fbbf24`, `--color-warning-bg: #1f1a10`, `--color-warning-subtle: #1c1917`, `--color-warning-fg: #fde68a`, `--color-warning-border: #78350f`).
    - Engineered container luminance ($L \le 0.15$) and text contrast ($\ge 14:1$, well above the 4.5:1 WCAG AA threshold).
    - Added accessible `role="alert"` and semantic CSS variables to `frontend/src/components/wallet/PharmaWalletView.tsx`.
  - **Automated Verification**:
    - Hardhat: **93/93 tests passing** (5 test suites).
    - Vitest: **172/172 tests passing** across 15 test suites (+11 new tests in `statusBadgeAndAlert.test.ts`).
    - ESLint: **0 errors, 0 warnings**.
    - Next.js Turbopack: **17/17 routes compiled cleanly**.
    - Total Monorepo Suite: **265 tests passing (100% green)**.

- **Gate 1 Security Hardening & Concurrency Safety Complete (All PRs Merged to Main)**:
  - **Step 1.1 (PR #2)**: Authenticated incident reads on `GET /api/pos/incident` (401 on unauthenticated, 403 on tenant mismatch), redacted GPS coordinates and freeform notes, purge migration with `--confirm` gate.
  - **Step 1.2 (PR #3)**: GS1 Digital Link resolver compliant with GS1 specification, design tokens (`--color-brand-primary`, `--color-bg-surface-elevated`), WCAG AA 4.76:1 contrast, domain-separated serialHash, uniform 404 anti-enumeration defense, `no-referrer` security policy.
  - **Step 1.3 (PR #4)**: Pinned trusted proxy IP to `x-vercel-forwarded-for`, Upstash sliding window rate limiting (30/min per IP, 120/min per tenant), fail-closed 503 on Redis downtime in production, IPv6 /64 CIDR bucketing.
  - **Step 1.5 (PR #5)**: Atomic PostgreSQL UPSERT (`INSERT ... ON CONFLICT DO UPDATE`) for tamper seal guess tracking, tiered lockout thresholds (3 fails: 30s, 4 fails: 2m, 5 fails: 24h), timing-safe HMAC equality, non-existence oracle defense.
  - **Step 1.6 (PR #6)**: Fail-closed architecture throwing `DurableStoreUnavailable` on database blips in production, returning HTTP 503 `STORE_UNAVAILABLE` on `/api/pos/sell`, `/api/pos/verify`, `/api/pos/seal/reset`, strict multi-condition `isDemoSandboxUnit()` gating.
  - **Step 1.7 (PR #7)**: Disallowed `v1:` verifier downgrade paths for production units, enforced EIP-712 `ResetSeal(uint256 unitId, bytes32 nonce, uint256 deadline)` typed data validation, contract address binding, manufacturer role verification, single-use nonce replay defense.
  - **Step 1.8**: Paused awaiting user generation of Sepolia Safe 2-of-3 multi-sig address (no private keys handled).
  - **Step 1.9 (PR #8)**: Corrected quota accounting: quotas are refunded strictly on pre-broadcast infrastructure failures; transactions broadcast and reverted burn gas without refund; static reverts treated as client errors.
  - **Step 1.10 (PR #9)**: Retail POS kiosk hardening: hardware barcode scanner trailing Enter suppression, pre-sale verification preview card (`pos-presale-card`), 400ms activation safety delay bound to unit render, double-click in-flight mutex, 48px touch kiosk button, accessible aria labels.
  - **Step 1.4 (PR #10)**: PostgreSQL partial unique index `one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')`, 90-second lease with lazy reconciliation on request, event-driven MINED verification on `UnitSold` topic `0xb8da...d5c1`, relayer nonce progression invariant check before freeing units, POS client 409 exponential backoff retry loop.
  - **Verification & Test Coverage**:
    - Smart contract tests: **47/47 passing** (Hardhat).
    - Frontend security & API tests: **161/161 passing** across 14 test suites (Vitest).
    - ESLint: **0 errors, 0 warnings**.
    - Turbopack Next.js production build: **17/17 routes compiled cleanly**.
    - Total Monorepo Suite: **208 tests passing (100% green)**.
  - **Remote Synchronization**:
    - All PRs (#2, #3, #4, #5, #6, #7, #8, #9, #10) cleanly merged into `main`.
    - Both GitHub remotes (`origin` and `public-repo`) synchronized byte-for-byte.

### 📅 November 4, 2026
- **Smart Contract v2 Deployment & Sepolia Verification**:
  - Deployed hardened `PharmaTree.sol` (v2) to Sepolia at `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`.
  - Deployed `PharmaTreeForwarder.sol` (ERC-2771 forwarder) at `0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c`.
  - Fully verified contract source codes on Sepolia Etherscan with standard JSON compiler input.
  - Relayer account funded (`0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`) with 0.1000 ETH.
- **Zero-Downtime Fallback Architecture**:
  - Embedded demo seal verifiers for serverless runtime zero-fail operation during Neon connection blips (`commit 69af406`).
  - Ensured fallback seals include `serialHash` and fall through cleanly when database rows are absent (`commit 39ffc7d`).
  - Cleaned code fence syntax in documentation (`commit 3a78639`).

### 📅 October 31, 2026
- **Multi-Tenant SaaS Foundation & Enterprise Architecture**:
  - Built tenant authentication and rate-limiting system (`frontend/src/lib/tenantAuth.ts`, `frontend/src/lib/rateLimit.ts`).
  - Added enterprise license protection headers and multi-repository sync support.
  - Implemented 5-tier packaging hierarchy verification engine (`frontend/src/lib/tierEvaluator.ts`).
  - Expanded test coverage to 89 Hardhat tests and 67 Vitest tests.

### 📅 October 26 - October 30, 2026
- **Core Protocol Scaffolding**:
  - Developed initial `PharmaTree.sol` with dynamic fractional split and mass conservation ($\Sigma Q \le parentQty$).
  - Built EIP-2771 meta-transaction forwarder for gasless retail dispensing.
  - Created POS kiosk UI (`frontend/src/app/pos/page.tsx`) and consumer verification interface (`frontend/src/app/verify/page.tsx`).
  - Integrated GS1-128 barcode parsing and GS1 Digital Link standard routing (`/01/{gtin}/10/{lot}/21/{serial}`).
- **2026-12-10 V3 Unit-and-Box Gate 1 (branch `v3-unit-box`)**:
  - Committed the V3 work in six logical groups: contract (`dfa8c3b`), migration 004 and DB layer (`2895b0b`), `/api/v3` routes and libraries (`0103669`), UI and e2e (`01d46b4`), CI wiring (`6bf44ac`), docs (`07d53bb`).
  - Fixed v3 readiness probing the v2 contract (`/api/health` now probes `batchCounter` in v3 mode) and widened `v3_operations.target_id` to 256 so batch creation no longer overflows (`002468a`). Both have regression tests.
  - Synced test-count markers from tool output (`29c2fd7`).
  - Migration 004 rehearsal on a throwaway Postgres: v2 rows survived with identical checksum (`50da32b`, `evidence/v3-migration-rehearsal-2026-12-10.txt`).
  - Gate 1 results are in `GATE_RESULT.md`. Remaining user steps: Safe signer swap, deploy via Safe, role grants, source verification, live proof, Neon-branch rehearsal, push and PR.
  - Final v3 status: Hardhat 123 passing; v3 mutation proof 10/10 caught; Slither triage pass (7 Medium, all triaged); lint, `tsc`, and build pass; Vitest 820 tests with 810 passed, 0 failed, and 10 DB-gated skips; Playwright v3 27/27; CI Postgres set 44/44 with 0 skipped; v3 integration harness passes, including reconcile and rebuild parity; migration 004 rehearsal keeps v2 rows intact. Fixes this gate: `/api/health` probes the v3 contract in v3 mode, and `v3_operations.target_id` widened to 256 so batch creation no longer overflows. Details: `GATE_RESULT.md`.
  - Remaining for the owner: Safe signer swap, deploy through the Safe, role grants, source verification, live proof, Neon-branch rehearsal of migration 004, then push and PR.
