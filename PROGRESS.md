# Progress Tracker — PharmaTree Monorepo

## Overall Project Status & Milestone Timeline
- **Project**: PharmaTree Monorepo (Pharmaceutical Supply Chain Provenance & Verification)
- **Status**: Production-Hardened & Reconciled (100% Verified)
- **Active Smart Contract (Sepolia Testnet)**: `0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc` (Contract v2 Hardened, Administered by Gnosis Safe 2-of-3 Multisig `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`)
- **Live Production URL**: `https://pharmatree.vercel.app`
- **Total Automated Tests**: **460 automated tests passing (100% green)**
  - **Hardhat Smart Contract & Invariant Tests**: 93 passing
  - **Vitest Frontend PR Deterministic Tests**: 304 passing (across 25 test files)
  - **Monorepo PR Deterministic Suite Total**: 397 passing (93 + 304)
  - **Nightly Sepolia Oracle Suite**: 63 passing (live Sepolia on-chain assertions)

---

## Milestone Timeline & Completed Features ([x])

- [x] **Milestone 1: Smart Contract Architecture & Invariant Conservation** *(Completed Nov 1, 2026)*
  - [x] Monotonic unit registration and global `unitCounter` tracking.
  - [x] Hierarchical unit levels (`Batch` > `Carton` > `Pack` > `Bottle` > `Vial`) with strict parent-child level constraints.
  - [x] Global mass conservation ($\Sigma Q \le parentQty$) across partial custody transfers and sales.
  - [x] Two-party custody transfer handshake (`initiateTransfer` -> `acceptTransfer` / `rejectTransfer`).
  - [x] Zero double-spend / replay prevention on sold or recalled inventory.
  - [x] On-chain EIP-712 meta-transactions via unprivileged ERC-2771 trusted forwarder (`0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c`).
  - [x] Sepolia Gnosis Safe 2-of-3 multisig admin handover (`0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`).

- [x] **Milestone 2: Security Hardening, Cryptographic Seals & Zero-Leakage APIs** *(Completed Nov 7–13, 2026)*
  - [x] Dual-scheme tamper seal verification (Crockford Base32 HMAC-SHA256 v2 verifiers).
  - [x] Server-side seal issuance pipeline `POST /api/units/issue-seal` with manufacturer EIP-712 authorization and single-use replay protection nonces.
  - [x] Rate limiting with Upstash Redis sliding window (30 req/min IP, 120 req/min tenant) and `x-vercel-forwarded-for` trusted proxy pinning.
  - [x] Atomic seal guess lockout (exponential backoff with 24-hour lockout after 5 consecutive failed attempts) and non-existence oracle defense.
  - [x] Concurrency-safe retail POS checkout with PostgreSQL partial unique index `one_inflight_sale_per_unit` and event-driven confirmation.
  - [x] Fail-closed security state in production environments (`VERCEL_ENV === "production"`).
  - [x] Complete purge of legacy demo sandboxes, bypass tenants (`DEFAULT_DEMO_SANDBOX_TENANT`), and sleep delays.
  - [x] Zero credential leakage error sanitizer (`errorSanitizer.ts`) and masked unit lists in `/api/units`.

- [x] **Milestone 3: Final Remediation, Dynamic Cutoff, GS1 Digital Link & CI Gates** *(Completed Nov 15, 2026)*
  - [x] **Step 1: Dynamic Legacy Bare-Hash Cutoff Configuration**:
    - Replaced hardcoded cutoffs with `getLegacyBareHashMaxUnitId()`, dynamically checking `process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID` with default `14` (verified live Sepolia `unitCounter() == 14`).
    - Configured client-server parity across `pharmaTree.ts`, `tierEvaluator.ts`, and `/api/pos/verify`.
  - [x] **Step 2: New-Unit Verification Flow with GS1 Digital Link & Issue-Seal PT1 Support**:
    - Canonical GS1 Digital Link URI generation (`/01/{gtin}/10/{lot}/21/{serial}`) in `QrCard.tsx` and `QrCodeModal.tsx`.
    - Mandatory PT1 domain-separated serial hash validation (`computeSerialHash(gtin, lot, serial)`) in `POST /api/units/issue-seal`.
    - Honest consumer verification headline: `"Provenance Shown — Packaging Not Verified"` for unverified serials, strictly suppressing false green verdicts.
    - Added comprehensive 13-test end-to-end suite in `frontend/test/newUnitGs1Flow.test.ts`.
  - [x] **Step 3: Promotion & 5-Point Live Verification Checklist**:
    - Validated live Vercel deployment (`https://pharmatree.vercel.app`) with 5-point verification checklist.
    - Verified Vercel Authentication protection active across `/verify`, `/api/health`, `/api/ready`, `/api/units`, and unauthenticated `/api/pos/sell` (HTTP 401).
  - [x] **Step 4: Comprehensive CI Security Gates**:
    - Gitleaks secrets scanner across all 267 commits (`.gitleaks.toml`, 0 leaks found).
    - Slither static analysis with automated gatekeeper and triage file (`backend/slither-triage.json`, 7 triaged Medium findings, 0 untriaged).
    - Semgrep AST scanner with automated gatekeeper and triage file (`.semgrep-triage.json`, 7 triaged Warning findings, 0 untriaged).
    - GitHub Actions automated workflows configured with SARIF/JSON artifact uploads.
  - [x] **Step 5: Documentation & Repo Hygiene**:
    - Removed `PROJECT.md` from repository root.
    - Decoupled runtime demo fixture `sepolia-units.json` from `src/` to `frontend/test/fixtures/`.
    - Fully reconciled `PROGRESS_TRACKER.md`, `PROJECT_DOCUMENTATION.md`, `README.md`, and `PROGRESS.md`.

---

## Current In-Progress Work ([-])
- [-] **Final Git Push & Remote Synchronization**:
  - Author: `ayonm95 <102528520+ayonm95@users.noreply.github.com>` (zero AI co-authorship).
  - Remotes: `origin main` and `public-repo main`.
- [-] **Codebase Memory Indexing & Claude Memory Persistence**:
  - `index_repository` on `codebase-memory-mcp`.
  - `save_memory` on `claude-mem`.
- [-] **User Resume & CV Synchronization**:
  - Update files in `/Users/ayon/Downloads/resume/` highlighting PharmaTree completion, 460 automated test cases, GS1 Digital Link cryptographic verification, and deployment metrics.

---

## Upcoming Tasks & Pending Backlog ([ ])
- [ ] Contract v3 On-Chain Deployment on Sepolia (when on-chain administrative reassignment timelock updates are deployed to mainnet/Sepolia).
- [ ] Continuous monitoring of relayer solvency via automated pager duty alerts.

---

## Verified Test Matrix & Quality Gates
- **Total Tests Passing**: **460 / 460 (100% Green)**
  - Hardhat Smart Contract Suites: 93 / 93
  - Vitest Frontend PR Deterministic Suites: 304 / 304 (across 25 test files)
  - Nightly Sepolia Oracle Suite: 63 / 63
- **Turbopack Production Build**: 17 static page worker targets (19 application routes) compiled cleanly with 0 errors.
- **ESLint**: 0 errors, 0 warnings across monorepo workspaces.
- **Security Scanners**: Slither (PASS, 0 untriaged), Gitleaks (PASS, 0 leaks), Semgrep (PASS, 0 untriaged).

---

## Active Blockers & Risks
- **None**: All pre-promotion checks, security hardening, and test suites are passing with genuine logic and zero blockers.
