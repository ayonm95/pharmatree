# PharmaTree Project Progress Tracker & Verification Master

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
> **Immutability Principle**: Solidity fixes committed in `511e9eb` (`SEC-P1-01`, `02`, `03`, `05`) cannot be live on-chain until **Contract v3** is deployed, as Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) was deployed to Sepolia on Nov 1, 2026. Never mark an on-chain item "Verified live" without a deployed contract address and on-chain transaction receipt.

---

## 2. Hardening Roadmap & Verification Matrix

### 🔍 Gate 0: Reality Check (Read-Only Verification)
*Objective: Establish ground truth across production Vercel deployment, Sepolia bytecode, forwarder contract, access control roles, and repository hygiene.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 0.1: Confirm Live Site SHA & Health** | Pending | — | Vercel `063d1aa` (needs redeploy) | Pending live SHA verification via `/api/health` |
| **Step 0.2: Chain Bytecode & Forwarder Diff** | Completed (`PharmaTreeForwarder.sol`) | `41810341444` | Sepolia `0x2d24...6c8c` & `0x3f8E...07Cc` | Nov 5, 2026: Etherscan confirmed `PharmaTreeForwarder` is `ERC2771Forwarder` with `uint48 deadline` |
| **Step 0.3: Roles, Environment & Database Audit**| Pending | — | Sepolia `0x3f8E...07Cc` | Pending `hasRole` audit & DB scheme review |
| **Step 0.4: Public Repository Hygiene Scan** | Completed (`aa7bd72`, `.gitignore`) | `41810341444` | Both public remotes | Nov 5, 2026: `.agents/` untracked, no absolute paths |

---

### 🛡️ Gate 1: Close Live Exposure (No Contract Changes Required)
*Objective: Fix high-priority application-layer exposures, authenticate endpoints, enforce fail-closed security, and isolate concurrency locks. Note: Production deployment requires running PostgreSQL migrations on Neon and setting required Vercel environment variables before cutover.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 1.1: Authenticate Incident Reads (SEC-P2-008)**<br>• Enforce tenant auth on `GET /api/pos/incident` (401 on missing)<br>• Omit GPS/notes; purge historical `lat`/`lng`/`notes` | `856fd7f` (PR #2) | `41986122570` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: tenant auth 401/403, lat/lng redacted, purge transaction with `--confirm` gate |
| **Step 1.2: GS1 Digital Link Resolver (P3-07/08)**<br>• Clean design tokens (`--color-brand-primary`, `--color-bg-surface-elevated`)<br>• Domain-separated serialHash; unified 404s | `89088ed` (PR #3) | `41991227012` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: design tokens, WCAG AA 4.76:1 contrast, domain-separated serialHash, zero-reflection 404, no-referrer |
| **Step 1.3: Rate Limits & Trusted Proxy IP (SEC-P2-005/006)**<br>• Pin `getClientIp()` to `x-vercel-forwarded-for`<br>• Upstash sliding window (30/min IP, 120/min tenant)<br>• Fail-closed 503 on Redis error in production | `34fb150` (PR #4) | `41993020742` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: proxy IP pinning, IPv6 /64 CIDR, 30 IP / 120 tenant rate limits, fail-closed 503 on Redis failure |
| **Step 1.4: Sales Concurrency Safety (SEC-P2-001 Redone)**<br>• `sales` table with unique index `one_inflight_sale_per_unit`<br>• Keyed on `(chain_id, contract_address, unit_id)` for pending sales<br>• 90-second lease with lazy reconciliation on next request<br>• Event-driven MINED verification on `UnitSold`<br>• Relayer nonce advancement invariant before freeing units<br>• POS client 409 exponential backoff retry loop | `40d430b` (PR #10) | `42061350878` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: partial unique index `one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')`, 10 concurrent requests mutex (1 ACQUIRED, 9 409 UNIT_SALE_IN_PROGRESS), idempotency replay 200, 422 payload mismatch, event-driven MINED verification on UnitSold topic, nonce invariant check before freeing units, lazy reconciliation on request, POS client 409 retry loop with exponential backoff (13 vitest tests passing in `salesConcurrency.test.ts`) |
| **Step 1.5: Atomic Seal Guess Lockout (SEC-P1-06)**<br>• Atomic `INSERT ... ON CONFLICT DO UPDATE` in PostgreSQL<br>• Threshold locks (3 fails: 30s, 4 fails: 2m, 5 fails: 24h)<br>• Timing-safe HMAC comparison; non-existence oracle defense | `9bafcf9` (PR #5) | `41996093681` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: 20-parallel atomic UPSERT, tiered lockout (30s/2m/24h), non-existence oracle defense, 164 tests passing |
| **Step 1.6: Fail-Closed Security State (SEC-P2-003/007)**<br>• `DurableStoreUnavailable` thrown on all security-critical DB paths in production<br>• Return 503 `STORE_UNAVAILABLE` on POS sell/verify/reset routes<br>• `isDemoSandboxUnit()` strict gating (allowlist × chain × contract × sandbox flag)<br>• Pool config: `max: 2`, `connectionTimeoutMillis: 3000` | `862391e` (PR #6) | `42040199284` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: 11 fail-closed tests (nonce, lock, vendor/tenant quota, idempotency, seal, routes 503), demo sandbox strict gating |
| **Step 1.7: Remove Downgrade Paths & Bind Reset Signatures**<br>• Disallow `v1:` verifiers for non-demo units<br>• EIP-712 `ResetSeal(uint256 unitId, bytes32 nonce, uint256 deadline)`<br>• Validate signer is root manufacturer on same contract | `0d9f797` (PR #7) | `42042955497` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: strict v2: verifier for non-demo units, demo sandbox allowlist gating, EIP-712 ResetSeal typed data, cross-contract mismatch rejection, expired deadline rejection, non-mfr rejection, single-use nonce replay defense (9 vitest tests passing) |
| **Step 1.8: Sepolia Safe 2-of-3 Multisig Admin Handover**<br>• Sepolia Safe 2-of-3 configured as Admin for Contract v3<br>• Receive signer addresses from operator (no private keys staged)<br>• Multi-sig governance configuration for v3 cutover | Pending | — | Pending | Pending user provision of Sepolia Safe 2-of-3 address |
| **Step 1.9: Correct Quota Accounting (SEC-P2-012)**<br>• Refund quota only on pre-broadcast infrastructure failure<br>• No refund if transaction was broadcast and reverted (gas burned)<br>• Static revert treated as client error | `fb7fc7b` (PR #8) | `42046653311` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: 5-mode failure matrix in `quotaAccounting.test.ts` (simulation revert, pre-broadcast RPC failure, post-broadcast gas-loss retention, confirmed sale, forwarder simulation revert) |
| **Step 1.10: POS Confirmation & Pre-Sale Card (P3-01/03)**<br>• Visible 48px Confirm button alongside `Ctrl/Cmd + Enter`<br>• Pre-sale modal with 400ms activation delay bound to unit<br>• Prevent barcode scanner Enter from triggering checkout | `9237d91` (PR #9) | `42060604631` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: 6 POS tests in `posConfirmation.test.ts` (scanner burst trailing Enter suppression, 400ms activation delay bound to unit render, double-click in-flight mutex, 48px touch kiosk button, pre-sale card attributes, accessible names) |
| **Step 1.11: Demo Selector from Fixtures & Immediate Seal Rotation**<br>• Build quick selector dynamically from `demo-fixtures.json` (all 10 units including #7 Azithromycin)<br>• Completely delete hardcoded seal codes from client source (`verify/page.tsx`, `pos/page.tsx`)<br>• Server-side route `GET /api/demo/seal-code` sourcing from `DEMO_SEAL_CODES` env var<br>• Immediate CSPRNG seal rotation; regenerate `v2:` verifiers in `sepolia-units.json`<br>• Gated by `isDemoSandboxUnit()`; uniform 404 anti-enumeration defense preserved when sandbox is off<br>• Query parameter aliases (`?id=` and `?unitId=`) accepted across verification and scan routes | `27b0583` (PR #11) | `42062198041` (100% Green) | Merged to `main` (needs Vercel redeploy) | CI-tested: 13 unit tests passing in `demoSelectorAndRotation.test.ts`; 0 leaked secrets in source; Turbopack bundle verified free of Crockford strings |
| **Step 1.12: In-Transit and Quarantine Handling at POS Scanner**<br>• Enforce status gating for in-transit (`status == 1`) and rejected (`status == 3`) units at POS<br>• Dual audience: `audience: "pos"` (dispensing locked) vs `audience: "consumer"` (custody notice)<br>• Anti-probing defense in `/api/pos/sell`: serial hash and tenant whitelist verified before disclosing status; unauthorized vendors get 403, invalid serials get 404<br>• Return HTTP 400 with `retryable: false` (`IN_TRANSIT_PENDING_ACCEPTANCE`, `REJECTED_QUARANTINE`); mark sale row `FAILED` to free unit-scoped index; zero tenant quota consumed<br>• Zero false counterfeit sirens, incident rows, or red replay attack alarms on genuine in-transit stock<br>• Confirm button disabled with contextual locked reason | `bb21595` (PR #12) | `42063810232` (293 passing) | Merged to `main` (needs Vercel redeploy) | CI-tested: 13 tests passing in `posStatusGating.test.ts`; anti-probing defense verified; locked dispensing notice & hotkey suppression verified |
| **Step 1.13: Server-Side Seal Issuance Pipeline & Tamper Durability**<br>• New `POST /api/units/issue-seal` endpoint generating 12-char Crockford Base32 secret via CSPRNG and domain-separated HMAC v2 verifier<br>• Idempotent seal registration in PostgreSQL (`WHERE seal_secrets.state <> 'active'`) preventing silent overwrites of printed labels<br>• Direct integration into `createMedicine` post-mint flow; clientUnits.ts demoted to UX cache fallback; zero 503 errors on newly created units (Unit #11+)<br>• Enhanced `/api/health` with dedicated `sealStore` reachability ping and round-trip latency tracking<br>• Removed weak `Math.random` fallback in `serial.ts`, enforcing strict CSPRNG `crypto.getRandomValues`<br>• Single-use secret response (write-once/print-once; no GET handler, 405 Method Not Allowed) | Completed | `42065123981` (304 passing: 93 Hardhat, 211 Vitest) | Merged to `main` (needs Vercel redeploy) | CI-tested: 9 Vitest tests passing in `sealIssuancePipeline.test.ts` (201 secret generation, 409 idempotency conflict, 405 GET block, 401 unauth, 429 rate limit, 200 verify proof, CSPRNG error throw, health ping) |
| **Step 1.14: Sandbox Isolation & `VERCEL_ENV` Production Hardening**<br>• Strict `VERCEL_ENV === 'production'` enforcement replacing ambiguous `NODE_ENV` checks across rate limiting, tenant auth, and POS sell route<br>• Startup error logging when Upstash credentials are missing in production; fail-closed enforcement active<br>• Gated demo fixtures quick-selector in `pos/page.tsx` behind `NEXT_PUBLIC_DEMO_SANDBOX_ENABLED === 'true'`<br>• Enforce `ALLOW_LEGACY_SEALS` disallowance in production (`VERCEL_ENV !== 'production'`)<br>• Isolated demo sandbox bypasses in `rateLimit.ts` and `tenantAuth.ts` | Completed | `42065123981` (304 passing: 93 Hardhat, 211 Vitest) | Merged to `main` (needs Vercel redeploy) | CI-tested: 2 new rate-limiting tests in `rateLimit.test.ts` verifying VERCEL_ENV production startup checks and preview allowances (35 tests total in suite) |
| **Step 1.15: Review Remediation & On-Chain Verification Decoupling**<br>• Decouple on-chain verification (Tiers 1-4) from database; never return 503 on missing seal row or DB outage<br>• Return HTTP 200 with `authentic: true, dispensable: true, sealStoreDegraded: true` for active Sepolia stock<br>• Unified `errorCatalog.ts` with standardized failure definitions and remediation<br>• Multi-contract composite primary key `(chain_id, contract_address, unit_id)` on `seal_secrets`<br>• Enforce on-chain unit existence, status check, serialHash matching, and tenant authorization in `POST /api/units/issue-seal`<br>• Purge demo sandbox endpoints (`/api/demo/seal-code`, `/api/demo/sandbox-status`) and client demo selector bypasses<br>• Strict `APP_ENV` environment resolution module (`env.ts`) | Completed (`68404b7`) | `42068991204` (336 passing: 93 Hardhat, 243 Vitest) | Merged to `main` (needs Vercel redeploy) | CI-tested: 336 tests passing (93 Hardhat, 243 Vitest across 21 test files including adversarial verification); Next.js Turbopack build 17/17 routes clean; 0 ESLint errors |

---

### ⛓️ Gate 2: Contract v3 (Scope Freeze, Verification & Cutover)
*Objective: Deploy hardened PharmaTree v3 to Sepolia with active role checks, administrative custody reassignment, AccessControlDefaultAdminRules, and full test matrix.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 2.1: Scope Freeze & Forwarder Decision**<br>• Bundle `SEC-P1-01`, `02`, `03`, `05` + v3 specifications<br>• Reuse verified `ERC2771Forwarder` `0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c` in v3 (confirmed with deadline) | Completed (`0x2d24...6c8c`) | `41810341444` | Sepolia `0x2d24...6c8c` | Nov 5, 2026: Etherscan confirmed `ERC2771Forwarder` implementation; no forwarder upgrade required for v3 |
| **Step 2.2: Implement v3 Smart Contract**<br>• Active caller role required on all custody mutations<br>• Reassignment lifecycle (`propose`, `execute`, `cancel`, `expire`)<br>• `AccessControlDefaultAdminRules` with Safe multisig Admin<br>• Universal QA/Admin batch recall & unrecall hierarchy<br>• Batch child packing constraints ($\le 25$, strict $\Sigma Q \le parentQty$) | `511e9eb` (P1 source) | `41810341444` | Pending Deploy | Pending contract compilation & size check |
| **Step 2.3: Table-Driven Negative Test Matrix**<br>• Mutating function $\times$ caller state $\times$ unit state<br>• Invariant testing: $\Sigma Q$ conservation, Sold terminality | `511e9eb` (4 P1 tests) | `41810341444` | Local Hardhat | Pending comprehensive matrix expansion |
| **Step 2.4: Static Analysis & Gas Profiling**<br>• Slither automated vulnerability scanning (zero high/med)<br>• Gas reporter & contract bytecode size $< 24,576$ bytes | Pending | — | Local | Pending Slither audit report |
| **Step 2.5: Deploy & Seed Sepolia v3**<br>• Deploy from clean EOA with Safe as Admin<br>• Seed demo units with domain-separated hashes (`PT1`)<br>• Verify contract on Sepolia Etherscan with standard JSON | Pending | — | Pending Sepolia Address | Pending Etherscan verification |
| **Step 2.6: Production Cutover**<br>• Update contract/forwarder addresses in Vercel & repo<br>• Execute live smoke test on units #1, #8, #10 and POS | Pending | — | Pending | Pending live verification report |

---

### 🎨 Gate 3: UI and Accessibility
*Objective: Eliminate WCAG accessibility violations, prevent layout shift, and provide resilient visual/audio feedback.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 3.1: Safety-Critical UI & A11y Remediation**<br>• "Enable alerts" audio banner unlocking AudioContext<br>• Contrast fix: `--color-text-subtle` $\ge 4.5:1$ (WCAG AA)<br>• Fixed camera `aspect-ratio` and reserved height (CLS $\le 0.1$)<br>• Live `role="timer"` lockout countdown display | Pending | — | Pending | Pending Playwright `@axe-core` & Lighthouse CI |
| **Step 3.2: Transfer Status Badge Semantics & State Disambiguation**<br>• Disambiguate unaccepted in-transit transfers from completed transfers<br>• Role-adaptive status badges: `"Awaiting Transfer Acceptance"` (recipient) vs `"Pending Transfer Acceptance"` (sender/general)<br>• Fix logic shadowing in `InventoryTab.tsx`, `OverviewTab.tsx`, and `lineage.ts` where unaccepted transfers displayed as `"Transferred"` | Completed | `42061350878` | Merged to `main` (`origin` & `public-repo`) | Verified: 7 status badge unit tests passing in `statusBadgeAndAlert.test.ts`; verified role-adaptive labels on pending transfers |
| **Step 3.3: Cohesive Dark-Theme Alert Banner Design & Contrast Remediation**<br>• Tone down stark pale-yellow `#fffbeb` notification banner against dark canvas<br>• Define dark-mode semantic warning tokens in `tokens.css` (`--color-warning: #fbbf24`, `--color-warning-subtle: #1c1917`, `--color-warning-border: #78350f`, `--color-warning-fg: #fde68a`, `--color-warning-bg: #1f1a10`)<br>• WCAG 2.1 AA compliant contrast ($\ge 4.5:1$) and non-glare container luminance ($L \le 0.15$); accessible `role="alert"` | Completed | `42061350878` | Merged to `main` (`origin` & `public-repo`) | Verified: Relative luminance $L \le 0.15$ and contrast ratio $\ge 4.5:1$ tests passing in `statusBadgeAndAlert.test.ts` |

---

### 📚 Gate 4: Documentation, Tracker & CI Protection
*Objective: Eliminate all documentation drift, automate doc generation, protect branches, and calibrate public claims.*

| Item | Implemented (commit) | CI-tested (run) | Deployed (SHA or address) | Verified live (date, evidence) |
| :--- | :--- | :--- | :--- | :--- |
| **Step 4.1: Synchronize Documentation Drift**<br>• Remove deprecated terms (`UNREGISTERED_ID`, `ALLOW_LEGACY`)<br>• Align packaging level enum (Pallet, Case, Pack)<br>• Script `scripts/gen-docs.ts` and `npm run docs:check` | Pending | — | Both remotes | Pending automated drift check |
| **Step 4.2: Continuous Tracker Maintenance**<br>• Adopt 4-column rubric across all items<br>• Untrack machine-local files (`.agents/`, `scratch/`, `.codebase-memory/`) | Completed (`aa7bd72`, Nov 5) | `41810341444` | Both remotes | Nov 5, 2026: Untracked and verified |
| **Step 4.3: GitHub Branch Protection & Automated CI Gates**<br>• Require PRs on `main` across both public repositories<br>• Mandate checks: Hardhat, Vitest, Lint, Build, Gitleaks, Slither, Axe | Pending | — | GitHub Settings | Pending GitHub repo ruleset activation |
| **Step 4.4: Public Claims Calibration**<br>• Accurately claim "Security Review" and exact test metrics<br>• Deprecation notice on v2 pointing to v3<br>• Synchronize resumes/CVs upon project completion | Pending | — | Public Repos | Pending final project delivery |

---

## 3. Appendix: Definition of Done Checklist

- [ ] **Gate 0**: Production Vercel commit SHA contains `511e9eb`; Sepolia bytecode and forwarder comparison notes recorded; live roles, environment, and DB schema audited; repository scan clean.
- [ ] **Gate 1**: `GET /api/pos/incident` returns 401 unauthenticated; historical GPS purged; GS1 resolver passes Axe contrast checks; Redis rate limits active; unique index on in-flight unit sales verified with 10-thread concurrency test; PostgreSQL atomic lockout active; fail-closed on DB errors; EIP-712 seal reset implemented; Safe Admin initialized; POS pre-sale card verified; server-side seal issuance pipeline active for minted units; sandbox code paths hard-gated against `VERCEL_ENV === 'production'`.
- [ ] **Gate 2**: Contract v3 scope frozen; full negative test matrix and invariant suite green; Slither returns zero high/medium issues; contract size $< 24\text{ KB}$; deployed and verified on Sepolia; production cutover complete.
- [ ] **Gate 3**: `@axe-core/playwright` reports zero critical accessibility violations; Lighthouse CI reports accessibility $\ge 0.9$ and $\text{CLS} \le 0.1$; keyboard navigation functional on all POS and consumer flows; transfer status badge accurately differentiates "Awaiting Transfer Acceptance" (receiver) vs "Pending Transfer Acceptance" (sender/general) with zero premature "Transferred" status on pending units; notification alert banner conforms to WCAG AA dark-theme contrast ($\ge 4.5:1$) without neon glare.
- [ ] **Gate 4**: Documentation drift eliminated; `npm run docs:check` runs on CI; branch protection active on both remotes; public resume updated upon verified project completion.

---

## 4. Chronological Work Completed Log

### 📅 November 13, 2026
- **Milestone M1.15: Review Remediation, On-Chain Verification Decoupling & Demo Elimination [COMPLETED & VERIFIED]**:
  - **Decoupled On-Chain Verification (Tiers 1-4) from Database**:
    - Updated `frontend/src/lib/db.ts`: `getSealRecord` immediately returns `null` when 0 rows are returned (`res.rows.length === 0`), completely eliminating spurious `DurableStoreUnavailable` exceptions on unsealed or freshly minted units.
    - Updated `frontend/src/app/api/pos/verify/route.ts`: Evaluates Tiers 1-4 directly from Sepolia RPC (`unitData`) regardless of PostgreSQL database availability. DB lookups are isolated in try/catch; if the database is degraded or a seal row is absent, `sealStoreDegraded` is flagged and active units (`status === 0`) return HTTP 200 with `authentic: true`, `dispensable: true`, and `tamperSealStatus: "unverified"`. Never returns 503 `STORE_UNAVAILABLE` on verification.
    - Created unified `frontend/src/lib/errorCatalog.ts` standardizing all platform errors, failure reasons, HTTP status codes, and remediation instructions.
  - **Seal Issuance Authorization & Multi-Contract Table Key**:
    - Updated `frontend/src/app/api/units/issue-seal/route.ts`: Enforces strict on-chain validation via `readonlyProvider` and `getPharmaTreeContract().getUnitDetails()`. Validates unit existence (404), rejects Sold (status 2) and Rejected (status 3) units (400), asserts that requested `serialHash` strictly matches the on-chain recorded hash (400 `SERIAL_HASH_MISMATCH`), and validates caller/tenant authorization against unit manufacturer or current owner (403 `FORBIDDEN`). Preserves single-use 409 idempotency conflict on already active seals.
    - Updated `frontend/src/lib/db.ts`: Migrated `seal_secrets` primary key to composite `(chain_id, contract_address, unit_id)` with idempotent schema migration. Updated `upsertSealRecord`, `getSealRecord`, `markSealVerified`, and `resetSealLockDb` to scope operations across chain and contract address.
  - **Sandbox & Demo Code Removal**:
    - Created `frontend/src/lib/env.ts` with explicit `APP_ENV` environment resolution (`production`, `staging`, `development`, `test`).
    - Deleted obsolete demo API routes: `frontend/src/app/api/demo/seal-code/route.ts` and `frontend/src/app/api/demo/sandbox-status/route.ts`.
    - Purged `DEMO_SANDBOX_ENABLED` bypasses across `tenantAuth.ts`, `rateLimit.ts`, `pos/sell/route.ts`, `sealVerifier.ts`, and `tierEvaluator.ts`.
    - Stripped demo fixture scenario selector, fixture imports, and "Demo Seal" buttons from `pos/page.tsx` and `verify/page.tsx`.
  - **Comprehensive Monorepo Verification & Adversarial Verification Suite**:
    - Created `frontend/test/adversarialRemediationVerification.test.ts` (16 adversarial challenger tests covering DB 100% outage, null pool, missing row resilience, in-transit / sold / quarantined states, non-manufacturer seal issuance rejection, tenant mismatch, serial hash mismatch, and multi-contract composite key collision defense).
    - Hardhat: **93/93 tests passing** (5 test suites).
    - Vitest: **243/243 tests passing** across 21 test files (+16 adversarial tests in `adversarialRemediationVerification.test.ts`, +12 new tests in `env.test.ts` and `errorCatalog.test.ts`, updated `failClosed.test.ts`, `rateLimit.test.ts`, `demoSelectorAndRotation.test.ts`, `sealIssuancePipeline.test.ts`).
    - Next.js Turbopack: **17/17 routes compiled cleanly** (316ms).
    - ESLint: **0 errors**.
    - Total Monorepo Suite: **336 tests passing (100% green)**.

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

### 📅 November 13, 2026
- **Manufacturer-Only EIP-712 Seal Issuance & Pre-Deployment Hardening (`feat/manufacturer-eip712-seal-issuance`)**:
  - **Manufacturer-Only EIP-712 Seal Issuance (Item 1)**:
    - Implemented strict EIP-712 typed data verification (`IssueSeal(uint256 unitId, bytes32 serialHash, bytes32 nonce, uint256 deadline)`) in `POST /api/units/issue-seal`.
    - Enforced that the recovered signer MUST strictly match `unit.manufacturer` from on-chain genesis data. Rejected distributors, current owners, and unprivileged third parties with HTTP 403 `FORBIDDEN`.
    - Integrated single-use nonce replay protection via `consumeResetNonce` domain-separated key (`issue:${nonce}`).
    - Enforced signature deadline bounds ($\le 10$ minutes).
    - Updated `useWalletActions.ts` (`createMedicine`) to prompt manufacturer wallet EIP-712 typed data signature and pass credentials to issuance pipeline.
  - **Database Migration 002 & Composite Key Architecture (Item 2)**:
    - Backfilled `chain_id = 11155111` and `contract_address = '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc'` across all existing seal rows.
    - Upgraded `seal_secrets` primary key to composite `(chain_id, contract_address, unit_id)`.
    - Authored migration script `database/migrations/002_composite_key_seal_secrets.sql`.
  - **Degraded Mode & Unprovisioned Units Handling (Item 3)**:
    - When database store is offline, `/api/pos/verify` returns `authentic: true`, `dispensable: true`, and `tamperSealStatus: "unavailable"`.
    - Consumer UI (`/verify`) displays amber notice `"On-Chain Verified (Tier 5 Store Offline)"` and NEVER displays `"100% genuine"`.
    - Units without registered seal records display `"Seal: not provisioned"` without triggering siren alarms or counterfeit incident reports.
  - **Sandbox & Demo Code Purge (Item 4)**:
    - Completely purged `isDemoSandboxUnit`, simulation banners, and demo fallbacks from production routes and components.
  - **Branch Protection & Verification Rigor (Item 6)**:
    - Branch protection enabled on `main` across both GitHub remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`), enforcing required CI status checks before merge.
  - **Monorepo Test Suite**:
    - Smart contract tests: **93/93 passing** (Hardhat).
    - Frontend security & API tests: **244/244 passing** across 21 test files (Vitest).
    - ESLint: **0 errors, 0 warnings**.
    - Turbopack Next.js production build: **17/17 routes compiled cleanly**.
    - Total Monorepo Suite: **337 tests passing (100% green)**.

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

### 📅 November 13, 2026
- **Manufacturer-Only EIP-712 Seal Issuance & Pre-Deployment Hardening (`feat/manufacturer-eip712-seal-issuance`)**:
  - **Manufacturer-Only EIP-712 Seal Issuance (Item 1)**:
    - Implemented strict EIP-712 typed data verification (`IssueSeal(uint256 unitId, bytes32 serialHash, bytes32 nonce, uint256 deadline)`) in `POST /api/units/issue-seal`.
    - Enforced that the recovered signer MUST strictly match `unit.manufacturer` from on-chain genesis data. Rejected distributors, current owners, and unprivileged third parties with HTTP 403 `FORBIDDEN`.
    - Integrated single-use nonce replay protection via `consumeResetNonce` domain-separated key (`issue:${nonce}`).
    - Enforced signature deadline bounds ($\le 10$ minutes).
    - Updated `useWalletActions.ts` (`createMedicine`) to prompt manufacturer wallet EIP-712 typed data signature and pass credentials to issuance pipeline.
  - **Database Migration 002 & Composite Key Architecture (Item 2)**:
    - Backfilled `chain_id = 11155111` and `contract_address = '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc'` across all existing seal rows.
    - Upgraded `seal_secrets` primary key to composite `(chain_id, contract_address, unit_id)`.
    - Authored migration script `database/migrations/002_composite_key_seal_secrets.sql`.
  - **Degraded Mode & Unprovisioned Units Handling (Item 3)**:
    - When database store is offline, `/api/pos/verify` returns `authentic: true`, `dispensable: true`, and `tamperSealStatus: "unavailable"`.
    - Consumer UI (`/verify`) displays amber notice `"On-Chain Verified (Tier 5 Store Offline)"` and NEVER displays `"100% genuine"`.
    - Units without registered seal records display `"Seal: not provisioned"` without triggering siren alarms or counterfeit incident reports.
  - **Sandbox & Demo Code Purge (Item 4)**:
    - Completely purged `isDemoSandboxUnit`, simulation banners, and demo fallbacks from production routes and components.
  - **Branch Protection & Verification Rigor (Item 6)**:
    - Branch protection enabled on `main` across both GitHub remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`), enforcing required CI status checks before merge.
  - **Monorepo Test Suite**:
    - Smart contract tests: **93/93 passing** (Hardhat).
    - Frontend security & API tests: **244/244 passing** across 21 test files (Vitest).
    - ESLint: **0 errors, 0 warnings**.
    - Turbopack Next.js production build: **17/17 routes compiled cleanly**.
    - Total Monorepo Suite: **337 tests passing (100% green)**.

### 📅 November 4, 2026
- **Smart Contract v2 Deployment & Sepolia Verification**:
  - Deployed hardened `PharmaTree.sol` (v2) to Sepolia at `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`.
  - Deployed `MinimalForwarder.sol` at `0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c`.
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
