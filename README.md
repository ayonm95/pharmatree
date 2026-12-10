<!-- test-counts: total=1006 pr=943 vitest=820 hardhat=123 oracle=63 markup=283 -->
# PharmaTree ✚

> **PharmaTree v3 final status (2026-12-10)**
> - Merged to `ayonm95/pharmatree` `main` as squash commit `49af8b8` (PR #31, "PharmaTree v3 unit-and-box redesign").
> - Vercel production deploy for `49af8b8` is live (`success`): https://pharmatree-mcdy4m1if-ayonm95.vercel.app
> - Sepolia Safe role grants done: MANUFACTURER_ROLE and HANDLER_ROLE (earlier), DISPENSER_ROLE (tx `0x830ce30e…87af`, status 1).
> - Live Sepolia proof passed: transcript at `evidence/v3-sepolia-live-2026-12-10.txt`.
> - Local `main` synced to `pharmatree/main` (`49af8b8`); previous local `main` saved as `backup/main-before-pharmatree-sync`.
> - CI on `49af8b8`: all 8 GitHub check runs `success`, including Smart Contract & Invariant Tests (checked 2026-12-10).
> - Doc gates: `check-doc-counts.mjs` OK (4 files); `audit-tests.mjs` OK (820 Vitest, 283 markup, 537 behavioural).
> - Open follow-up: rotate `SIGNER_ENCRYPTION_KEY` (the key passed through chat during setup).
### Pharmaceutical Supply Chain Provenance & Verification Engine

[![PharmaTree CI](https://github.com/ayonm95/pharmatree/actions/workflows/ci.yml/badge.svg)](https://github.com/ayonm95/pharmatree/actions/workflows/ci.yml)
[![Live Demo](https://img.shields.io/badge/Demo-Vercel%20Staging-black?logo=vercel)](https://pharmatree.vercel.app)
[![Solidity](https://img.shields.io/badge/Solidity-^0.8.24_(0.8.24_Cancun)-blue?logo=solidity)](https://soliditylang.org/)
[![Ethereum](https://img.shields.io/badge/Ethereum-Sepolia%20Testnet-627EEA?logo=ethereum)](https://sepolia.etherscan.io/address/0xbdD3260cA27e36A53B418B64a63F9DECE753bC92)
[![Next.js](https://img.shields.io/badge/Next.js-16.4.6-black?logo=next.js)](https://nextjs.org/)
[![License: Proprietary](https://img.shields.io/badge/License-Proprietary-red.svg)](LICENSE)

> [!NOTE]
> **Testnet Prototype & Architecture Specification (Ethereum Sepolia)**  
> PharmaTree is an end-to-end pharmaceutical provenance platform demonstrating hybrid on-chain custody tracking, EIP-712 gasless meta-transactions, GS1 Digital Link packaging standards, and tamper-evident physical seal verification.  
> Detailed formal proofs, mathematical invariant theorems, API references, and audit logs are documented in **[PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md)**. Security policy and vulnerability disclosure procedures are in **[SECURITY.md](SECURITY.md)**.
>
> **Contract v1 Deprecation Notice**: Contract instance `0xa51Fe74519fFdd2f167e74780Be7AAD155eEF345` is deprecated and superseded. Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) is now **legacy read-only** on Sepolia (the active contract is PharmaTree v3, below), featuring domain-separated serial hashing (`keccak256(abi.encode("PT1", gtin, lot, serial))`), quantitative mass conservation, and uniform 404 anti-enumeration defenses.
>
> **PharmaTree v3 (Unit-and-Box Redesign — Deployed on Sepolia, Pending Human-Gated Cutover)**: `PharmaTreeV3.sol` (`17,477` bytes runtime, `7,099` bytes under the `24,576`-byte EIP-170 limit) implements the clean-start Unit-and-Box architecture with single-slot per-unit storage, $O(1)$ constant-gas box custody transfer, 3-day `AccessControlDefaultAdminRules` Safe governance, `QA_ROLE` quarantine/recall controls, `004_pharmatree_v3_schema.sql`, `/api/v3/**` APIs, and `/pack`, `/ship`, `/receive`, `/box/[boxId]` UI screens. Sepolia deployment is **done** at `0xbdD3260cA27e36A53B418B64a63F9DECE753bC92` (deploy tx `0x455e5a1c2e6b6c0ef263433996cf5903edc474e2454bbc859dca4d8ea9de505b`, block 12307834, source verified on Etherscan; record in `evidence/v3-sepolia-deploy-2026-12-10.txt`). Safe role grants (manufacturer and handler), Safe Signer 1 `swapOwner`, the live Sepolia proof, Vercel `CONTRACT_VERSION=v3` cutover, and physical label print testing remain pending human-gated execution (`SPEC §8.2`).
> **v3 Gate 1 status (2026-12-10, branch `v3-unit-box`, not pushed)**: Hardhat 123 passing; v3 mutation proof 10/10 caught; Slither triage pass (7 Medium, all triaged); lint, `tsc`, and build pass; Vitest 820 tests with 810 passed, 0 failed, and 10 DB-gated skips; Playwright v3 27/27; CI Postgres set 44/44 with 0 skipped; v3 integration harness passes, including reconcile and rebuild parity; migration 004 rehearsal keeps v2 rows intact. Fixes this gate: `/api/health` probes the v3 contract in v3 mode, and `v3_operations.target_id` widened to 256 so batch creation no longer overflows. Details: `GATE_RESULT.md`.
>
> **Remaining for the owner:** Safe signer swap, deploy through the Safe, role grants, source verification, live proof, Neon-branch rehearsal of migration 004, then push and PR.

---

## 🌟 Key Capabilities

- **Role-Based Access Control (RBAC)**: On-chain authorization for **Admin**, **Manufacturer**, **Handler** (Distributor, Wholesaler), **Dispenser** (Hospital, Pharmacy), and **QA Auditor** roles. Compromised entities can be revoked immediately, freezing their on-chain custody and dispensing privileges. To prevent administrative seizure, orphaned stock can only be reassigned through a strict multi-party workflow: an independent **QA Auditor** proposes (`proposeReassignment`), the **Admin** executes (`executeReassignment`) after a 1-hour timelock, and the target **Handler** must explicitly accept (`acceptTransfer`). Neither Admin nor QA can assign stock to themselves.
- **Hierarchical Lineage Tracking**: Models pharmaceutical packaging hierarchy:
  $$\text{Container} \longrightarrow \text{Shipment} \longrightarrow \text{Batch} \longrightarrow \text{Box} \longrightarrow \text{Individual Item}$$
- **Two-Party Custody Handshake & Audit Trail**: Inbound shipments require mutual acceptance by the authorized recipient. In-transit custody handshakes display role-adaptive status indicators: designated recipients view **Awaiting Transfer Acceptance**, while senders and general handlers view **Pending Transfer Acceptance**, preventing premature or misleading "Transferred" state indicators while shipments await confirmation. Receivers can reject damaged or compromised shipments, recording an immutable audit trail (`TransferRejected`). Quarantined stock can only be cleared back to active status through verifiable QA audit clearance (`clearRejected(unitId, evidenceHash)`).
- **v3 Unit-and-Box Redesign (Verified Local/CI; Cutover Pending)**:
  - **Objects**: `Batch` (`gtinHash`, `lotHash`, `expiry`, `declaredCount`, `Open`/`Closed`, `recalled`, and counters `registeredCount = activeCount + soldCount + quarantinedCount`), `Unit` (1-slot packed `UnitData`: `batchId`, `ownerIdx`, `boxId`, `UnitStatus`), `Box` (CSPRNG 128-bit `boxId` mapped to GS1 SSCC-18, `owner`, `intendedReceiver`, `BoxStatus`, `memberCount`, `receiveNonce`, reserved `parentBoxId`), and existing parties/roles (`DEFAULT_ADMIN_ROLE` Safe with 3-day `AccessControlDefaultAdminRules` delay, `MANUFACTURER_ROLE`, `HANDLER_ROLE`, `DISPENSER_ROLE`, `QA_ROLE`).
  - **Effective Owner Rule**: While `u.boxId != 0`, `effectiveOwner(unitHash)` resolves to `_boxes[u.boxId].owner`. `receiveBox` updates one storage slot (`box.owner = receiver`), moving custody of all boxed units at **$O(1)$ constant gas** (`99,737` gas for 10 units vs `99,737` gas for 100 units, `0.0000%` difference). Detaching a unit (`removeUnits`, `sellUnit`, `quarantine`, or `receiveBox` exception) copies `box.owner` (or pre-receipt sender on exception) into `u.ownerIdx` and clears `u.boxId = 0`.
  - **Unit & Box State Machines**: Units transition `None -> Active` (`registerUnits`, chunks $\le 100$), `Active -> Sold` (terminal `sellUnit`), and `Active <-> Quarantined` (`quarantine` / `releaseQuarantine` by `QA_ROLE`). Boxes transition `None -> Open` (`createBox`), `Open -> Open` (`addUnits`), `Open -> Sealed` (`sealBox`), `Sealed | Received -> Shipped` (`shipBox`), `Shipped -> preShipStatus` (`cancelShipment`), `Shipped -> Received | Closed` (`receiveBox` with EIP-712 `ReceiveBox` receiver signature), `Received -> Received | Closed` (`removeUnits` / `sellUnit` / `quarantine`), and automatically `-> Closed` when `memberCount` reaches `0`.
  - **Receiving Modes**: `VERIFIED` (default; scans every unit and quarantines missing units as exceptions), `SAMPLED` (random subset for allow-listed partners; escalates on mismatch), and `ACCEPT_ALL` (single-write trust for allow-listed partners via `v3_partner_receive_policies`).
  - **v3 Invariants (1–9)**: (1) Exclusive box membership & `memberCount` conservation; (2) `Sold` terminality (`u.boxId == 0`); (3) Effective-owner authorization; (4) $O(1)$ atomic custody transfer; (5) `Shipped` freeze; (6) Per-batch unit conservation `registeredCount = activeCount + soldCount + quarantinedCount <= declaredCount`; (7) Recall freeze until `QA_ROLE` proposes and Safe confirms `clearRecall` after 1-day delay; (8) Single-use EIP-712 `ReceiveBox` receipt bound to `intendedReceiver`, `receiveNonce`, and `deadline`; (9) Closed transition algebra.
  - **v3 Screens & APIs**: New operator and public routes (`/pack`, `/ship`, `/receive`, `/box/[boxId]`, and `/api/v3/**` covering batches, boxes, receive sessions, POS `verify`/`sell`/`sale-status`, QA actions, unit history, and operation status polling) backed by migration `database/migrations/004_pharmatree_v3_schema.sql` (`v3_batches`, `v3_boxes`, `v3_units`, `v3_box_members` with partial unique index `idx_v3_one_active_box_per_unit`, `v3_events`, `v3_receive_sessions`, `v3_operations`, `v3_pos_signers`, `v3_signer_audit_log`, `v3_partner_receive_policies`, `v3_indexed_blocks`). Loose tablets are out of scope (smallest coded pack is the unit; optional nullable off-chain `remaining_count` with zero child records).

### PharmaTree v3 Attack & Defence Summary (§3.6)

| Attack | Implemented Defence (v3) |
| :--- | :--- |
| **Photo of box QR** | Named `intendedReceiver` + EIP-712 `ReceiveBox` signature; single-use `receiveNonce`; public `/box/[boxId]` displays `Received` state and never leaks members. |
| **Photocopied unit QR on fake** | Tier 5 Crockford Base32 scratch seal, first-sale-wins (`Sold` terminal), and consumer warning when unit is already `Sold`. |
| **Swapped unit inside shipped box** | `VERIFIED` receive flags non-members (`NON_MEMBER_SWAPPED_UNIT`) and missing units (`ExceptionsReported` -> `Quarantined`); tamper tape on physical case. |
| **Manufacturer registers extra units** | Enforced `declaredCount` cap, `closeBatch`, `QA_ROLE`-only `reopenBatch`, and public on-chain batch counters. |
| **Selling a unit you do not own** | `effectiveOwner(unitHash) == _msgSender()` + `DISPENSER_ROLE` check reverts (`NotEffectiveOwner`). |
| **Double sale race** | Terminal `UnitStatus.Sold` on-chain, Postgres partial unique index `idx_v3_one_inflight_op_per_target`, `v3_operations` `FOR UPDATE` reservation, and `Idempotency-Key`. |
| **Replayed receipt signature** | Monotonic `receiveNonce`, `deadline` check, and `BoxStatus.Shipped` state check. |
| **Guessing box or unit IDs** | CSPRNG 128-bit `boxId` & $\ge 100$-bit Crockford unit serials; uniform `404` responses (`Cache-Control: no-store`). |
| **Recalled lot sold / shipped** | `BatchIsRecalled` checked on `addUnits`, `shipBox`, `receiveBox`, and `sellUnit` until `QA_ROLE` proposes and Safe confirms `clearRecall`. |
| **Wrong receiver named** | Sender invokes `cancelShipment` while `Shipped` to restore `preShipStatus` and re-ship. |
- **Vendor POS Scanner Terminal (`/pos`)**: High-throughput kiosk scanner for retail dispensaries. Features confirmed checkout (`Ctrl + Enter` / `Cmd + Enter`), intelligent payload-aware debouncing (1200ms identical scan debounce, 250ms optical bounce guard), collapsible tamper-seal inspection, dual camera/USB-wedge barcode listeners, atomic idempotency locking, gasless relayer execution, Web Audio feedback, child unit QR label emission for partial sales, and quarantine incident telemetry.
- **Role-Adaptive Verification Portal (`/verify`)**: 4-Stage visual supply chain journey stepper (`Genesis` -> `Handshakes` -> `POS` -> `Patient Verification`). Connected handlers can accept/reject shipments in 1 click; consumers receive clear guidance driven by physical scratch-off tamper seal verification, distinguishing legitimate prescription rescans from potential cloning.
- **GS1 Digital Link Compliance**: Formats and parses standard GS1 URIs (`/01/{GTIN}/10/{Lot}/21/{Serial}`), Modulo 10 Luhn check digits, ASCII `\x1d` element strings, and 2D GS1 DataMatrix barcodes.
- **Tamper-Evident Physical Seals (Tier 5)**: Combines public packaging QRs with concealed scratch-off Crockford Base32 HMAC secrets to prevent visual photo-cloning. Unguessable serial numbers are verified off-chain via `keccak256` hashes, returning uniform 404 responses to eliminate valid unit enumeration.

---

## 🏛️ System Architecture & Trust Boundaries

PharmaTree operates as a hybrid Web3/Web2 system, balancing decentralized non-repudiation with low-latency retail throughput:

```mermaid
flowchart TD
    subgraph Clients["Physical World & Endpoints"]
        Scanner["POS Scanner / Camera (60fps)"]
        Consumer["Consumer Browser / Smartphone"]
        Pharmacist["Hospital / Pharmacy Cashier"]
    end

    subgraph Edge["Vercel Edge & Cloud Infrastructure"]
        NextApp["Next.js 16 Web Application"]
        RateLimit["Rate Limiter (Upstash Redis / In-Memory Fallback)"]
        Relayer["Gasless Relayer Service (/api/pos/sell)"]
        IncidentLogger["Incident Telemetry (/api/pos/incident)"]
    end

    subgraph State["Durable Data Layer (Neon PostgreSQL)"]
        Tenants["tenants & tenant_daily_quotas"]
        UsedNonces["used_reset_nonces (Anti-Replay)"]
        Seals["seal_secrets (HMAC Verifiers)"]
        Incidents["pos_incidents (Forensic Logs)"]
        Sales["sales (one_inflight_sale_per_unit Index)"]
    end

    subgraph Blockchain["Ethereum Sepolia Consensus Layer"]
        Forwarder["PharmaTreeForwarder.sol (ERC-2771 / EIP-712)"]
        Contract["PharmaTree.sol"]
        RBAC["Roles: Admin, Manufacturer, Handler, Dispenser, QA"]
        Ledger["Unit Registry & Conservation (ΣQ)"]
    end

    Scanner & Pharmacist --> NextApp
    Consumer --> NextApp
    NextApp --> RateLimit
    NextApp --> Tenants & UsedNonces & Seals & Incidents
    NextApp --> Relayer
    Relayer -->|Sponsored execute| Forwarder
    Forwarder -->|Forward Request| Contract
    Contract --> RBAC & Ledger

    classDef trustBoundary fill:#f8fafc,stroke:#3b82f6,stroke-width:2px;
    class Blockchain,State,Edge,Clients trustBoundary;
```

### Trust Boundary Division:
- **Consensus Layer (Sepolia)**: Enforces immutable custody, serial authorization, and mass conservation. The hot relayer key holds **zero roles**; it can only execute forward requests signed by the legitimate unit owner.
- **Database Layer (Neon PostgreSQL)**: Manages rate quotas, used reset nonces, scratch-off HMAC verifiers behind server-side peppers, and atomic sales concurrency locks. Enforces PostgreSQL partial unique index `one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')` with lazy reconciliation on request, event-driven confirmation on `UnitSold` topic `0xb8da...d5c1`, relayer nonce progression invariant before freeing units, and POS client 409 exponential backoff retries.
- **Physical Boundary**: Protected via tamper-evident scratch seals. The digital ledger tracks custody transitions, while the physical seal proves packaging has not been unboxed or duplicated.

### Multi-Tenant Architecture & Production Isolation
- **Authentication**: Tenant endpoints enforce constant-time SHA-256 API key verification via `X-Tenant-Key` or `Authorization: Bearer <key>`.
- **Zero Bypass Capabilities**: The legacy `demo-public-sandbox` and `allowDemoFallback` paths have been completely purged from all production API routes. Missing tenant keys fail closed (HTTP 401 `MISSING_TENANT_KEY`). Sliding-window rate limiters (30 req/min per IP, 120 req/min per tenant) execute unconditionally with zero bypass headers or overrides.

---

## 📍 Live Deployment (Ethereum Sepolia)

| Parameter | Value |
| :--- | :--- |
| **Network** | Ethereum Sepolia Testnet |
| **Chain ID** | `11155111` |
| **PharmaTree v3 Contract (active, Unit-and-Box)** | [`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`](https://sepolia.etherscan.io/address/0xbdD3260cA27e36A53B418B64a63F9DECE753bC92#code) (Verified) |
| **PharmaTree Contract (v2 Hardened, legacy)** | [`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`](https://sepolia.etherscan.io/address/0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc#code) (Verified) |
| **PharmaTree Admin (Safe 2-of-3)** | [`0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`](https://sepolia.etherscan.io/address/0x0804201DF0d4Be73C24bf2dc1BADed2E14973811) ([Safe App Portal](https://app.safe.global/home?safe=sep:0x0804201DF0d4Be73C24bf2dc1BADed2E14973811)) |
| **PharmaTree Contract (v1 Deprecated)** | [`0xa51Fe74519fFdd2f167e74780Be7AAD155eEF345`](https://sepolia.etherscan.io/address/0xa51Fe74519fFdd2f167e74780Be7AAD155eEF345#code) |
| **ERC-2771 Forwarder** | [`0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c`](https://sepolia.etherscan.io/address/0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c#code) (Verified) |
| **Hot Relayer (0 Roles)** | [`0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`](https://sepolia.etherscan.io/address/0x335684Cfb813f673fed3f2bb87BF2778D4E96A72) |
| **Deployment Block** | `12042702` |
| **Solidity Compiler** | Pragma `^0.8.24` (Cancun EVM, `viaIR: true`) |
| **Preview Protection** | Enforced (Vercel Authentication active across preview deployments) |

### Pre-Configured Test Wallets

| Role | Address | Description |
| :--- | :--- | :--- |
| **Admin & Manufacturer** | `0x65371f0ddFa0AD6e7655243cD2A2567328EA1537` | Deploys contracts, creates batches, administers roles (`DEFAULT_ADMIN_ROLE` + `MANUFACTURER_ROLE`) |
| **Pharmacy / Dispenser** | `0xe88a5608B536BCc9d557823234BacA9a00F2540B` | Authorized dispensary endpoint (`HANDLER_ROLE` + `DISPENSER_ROLE`, zero Admin/QA) |
| **Dedicated QA Auditor** | `0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70` | Independent quality auditor (`QA_ROLE`, zero Handler/Dispenser/Admin) |
| **Hot Relayer (Gasless)** | `0x335684Cfb813f673fed3f2bb87BF2778D4E96A72` | ERC-2771 meta-transaction relayer (holds zero protocol roles) |

*Note on Safe 2-of-3 Multisig: All three signers (`0x65371f0ddFa0AD6e7655243cD2A2567328EA1537`, `0xe88a5608B536BCc9d557823234BacA9a00F2540B`, `0x1589df48e9F04926E260Bf813c42dFb4a71893A3`) are developer-operated Sepolia testnet prototype accounts for on-chain 2-of-3 multisig verification. In mainnet production, signers will be migrated to independent organizational hardware wallets via Safe `swapOwner`.*

### 🔗 Live 1-Click Verification Links

> **Note on Verification URLs**: Genesis units #1–#14 support legacy bare-hash resolution (`?id=&serial=`), whereas newly minted units (#15+) encode canonical GS1 Digital Link URLs (`/01/{gtin}/10/{lot}/21/{serial}`) enforcing cryptographic PT1 domain separation.

| Scenario | Unit & Drug | Live Direct Test URL | Expected 5-Tier Evaluation Verdict |
| :--- | :--- | :--- | :--- |
| **Active Authentic Unit** | Unit #1 (Paracetamol 500mg) | [Verify Unit #1](https://pharmatree.vercel.app/verify?id=1&serial=CD360DWJZHAXPCNRDVF7) | **100% Verified** (Authentic, in-stock, active custody) |
| **Anti-Replay / Double-Spend** | Unit #2 (Amoxicillin 250mg) | [Verify Unit #2](https://pharmatree.vercel.app/verify?id=2&serial=SGGJ9W55VG8HTN8N0NMM) | **Tier 2 Replay Detected** (Already dispensed to patient) |
| **Pharmacy In-Stock Inventory** | Unit #8 (Ibuprofen 400mg) | [Verify Unit #8](https://pharmatree.vercel.app/verify?id=8&serial=B8N2XJDCMN47KM60M55A) | **100% Verified** (Authentic, active dispensary custody; triggers Tier 3 Diversion if scanned at unauthorized vendor POS) |
| **Quarantined Shipment** | Unit #10 (Doxycycline 100mg) | [Verify Unit #10](https://pharmatree.vercel.app/verify?id=10&serial=3VWXZ4BDNP3VKYDMZV6P) | **Tier 4 Quarantine / Rejected** (Temperature excursion; rejected in transit) |
| **Vendor POS Terminal** | Retail Checkout Kiosk | [Open POS Terminal](https://pharmatree.vercel.app/pos) | **Zero-Gas Meta-Tx Dispensing** (Production hardened; requires authenticated tenant credentials via X-Tenant-Key) |

### 🩺 Production Telemetry, External Monitoring & Build Optimization

The production application provides real-time telemetry, automated external uptime probes, and build filtering across all tiers:
- **Readiness Gate (`/api/ready`)**: Aggregates 5 core subsystems (`rpc`, `database`, `redis`, `relayer`, `env`) using a `10,000 ms` probe deadline (above `db.ts`'s `8,000 ms` `connectionTimeoutMillis`), lightweight read-only DB checks (`SELECT 1;`, `schema_migrations`, `seal_secrets` — `initDbSchema()` DDL decoupled from the readiness hot path), `pool.on("error", ...)` idle listener in `db.ts`, and 10s in-memory caching for positive `200 ready` responses (`503 not_ready` responses are never cached and return `Cache-Control: no-store`). Unauthenticated requests receive clean boolean JSON `{ ready, status, commitSha }` with zero diagnostic leakage; deep diagnostics (`checks`, `pendingMigrations`, `missingEnv`, `details`) are strictly gated behind `READY_TOKEN` (or `Authorization: Bearer <token>`).
- **External Uptime Monitoring (`scripts/monitor-uptime.py`, `.github/workflows/uptime-monitor.yml`, & `scripts/monitor-worker.mjs`)**: `.github/workflows/uptime-monitor.yml` runs on a `*/5 * * * *` cron schedule (though GitHub Actions cron experienced a 98.8% drop rate over 6 days, 21 runs vs. ~1,728 expected). `scripts/monitor-worker.mjs` (`11/11` `node --test` cases passing) and `wrangler.toml` (`crons = ["*/5 * * * *"]`) are committed in-repo and pending operator deployment to Cloudflare Workers with `STATE` KV, `ALERT_WEBHOOK`, and `HEARTBEAT_URL`; GitHub cron remains at `*/5 * * * *` until Cloudflare deployment is verified live. Dual probes cover:
  1. *Probe 1*: `GET /api/ready` asserting HTTP 200 and `"ready": true`, with an automatic 1-retry 5-second backoff to absorb transient Neon serverless cold starts.
  2. *Probe 2*: `POST /api/pos/sell` with empty body `{}` asserting HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`), instantly alerting on HTTP 503 (`SPONSORED_SALES_DISABLED` / `RATE_LIMIT_SERVICE_UNAVAILABLE`) or HTTP 500.
- **Vercel Cloud Deployment Pipeline**: Operates using native zero-config Next.js framework detection. Build filtering can optionally be configured via the Vercel Project Settings Dashboard (Git -> Ignored Build Step) rather than in-repo configuration, using the reference script `scripts/vercel-ignore.sh` to test application paths (`frontend/`, `database/`, `package.json`, `package-lock.json`).
- **Network Probe**: Ethereum Sepolia RPC connection status and round-trip latency (`66ms`, block #`12123952`).
- **Contract Probe**: PharmaTree v2 contract operational status and registered unit count (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`, 14 registered units).
- **Relayer Probe**: Gasless meta-transaction relayer balance and solvency check (`0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`, 0.1000 ETH solvent).
- **Seal Store Probe (`sealStore`)**: Active database reachability ping (`SELECT 1 FROM seal_secrets LIMIT 1;`) confirming Neon PostgreSQL connectivity and composite-key schema integrity (`reachable`, 222ms baseline latency).
- **Security Hardening**: Content Security Policy (`enforced`), Upstash sliding-window rate limiting (`active`), input sanitization (`enforced`), and cryptographic anti-replay defense (`active`).
- **Database Migrations Verified**: Idempotent TypeScript runner `database/migrate.ts` verified against live Neon database in `evidence/neon-units-schema.txt` (migrations 001, 002, 003 applied; `serial` column safely dropped; zero data loss across 14 units).

---

## 🛡️ 5-Tier Anti-Counterfeiting Engine

| Tier | Verification Check | Threat Addressed | Action on Failure |
| :--- | :--- | :--- | :--- |
| **Tier 1** | **Registry Genesis & Serial Hash** | Forged barcodes, sequential ID guessing, cloned QRs | **UNIT_NOT_FOUND**: Uniform 404 response preventing ID enumeration |
| **Tier 2** | **Anti-Replay** | Double-dispensing, photocopied carton stickers | **ALREADY_SOLD_REPLAY**: Reverts on-chain, flags duplicate packaging |
| **Tier 3** | **Custody Audit** | Stolen or diverted stock bypassing transfer handshakes | **CUSTODY_MISMATCH**: Flags non-owned inventory (incoming pending shipments display as in-transit) |
| **Tier 4** | **Transit Integrity, Expiry & Recalls** | Contaminated transit, expired medicine, or recalled batches | **REJECTED_TRANSIT / EXPIRED / RECALLED**: Blocks dispensing; requires QA audit clearance |
| **Tier 5** | **Physical Scratch Seal** | Visual photocopies of authentic boxes | **BROKEN / FORGED SEAL**: Requires 12-char Crockford Base32 HMAC |

---

## 🚀 Quick Start

### Prerequisites
- **Node.js**: `>= 20.9.0 (LTS)` (Required by Next.js 16)
- **MetaMask**: Configured for Ethereum Sepolia testnet

### 1. Installation

```bash
# Install backend dependencies
cd backend && npm install && cd ..

# Install frontend dependencies
cd frontend && npm install && cd ..
```

### 2. Configure Environment Variables

Copy example configs to active environment files:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env.local
```

Ensure the following variables are configured:
- `NEXT_PUBLIC_PHARMA_TREE_CONTRACT`: Deployed contract address.
- `NEXT_PUBLIC_TRUSTED_FORWARDER`: ERC-2771 meta-transaction forwarder.
- `NEXT_PUBLIC_RPC_URL` / `SEPOLIA_RPC_URL`: Sepolia RPC provider endpoint.
- `NEXT_PUBLIC_CHAIN_ID`: `11155111` for Ethereum Sepolia.
- `NEXT_PUBLIC_DEPLOYMENT_BLOCK`: Block number of initial contract deployment.
- `RELAYER_PRIVATE_KEY`: Private key for the unprivileged hot relayer (0 contract roles).
- `DATABASE_URL`: Connection string for Neon PostgreSQL (`neondb?sslmode=require`).
- `SEAL_PEPPER`: Secret cryptographic pepper for Tier 5 HMAC verifiers.
- `TRUSTED_PROXY`: Reverse proxy trust mode (`vercel` for Vercel edge, `cloudflare`, or `disabled`).
- `UPSTASH_REDIS_REST_URL` / `KV_REST_API_URL`: (Required in Production) Distributed sliding-window rate limiting endpoint URL (either Upstash direct or Vercel KV).
- `UPSTASH_REDIS_REST_TOKEN` / `KV_REST_API_TOKEN`: (Required in Production) Upstash / Vercel KV REST API token.
- `KV_REST_API_READ_ONLY_TOKEN`, `KV_URL`, `REDIS_URL`: Additional Vercel KV variables automatically injected when provisioning KV via the Vercel Dashboard.
- `CONTRACT_VERSION`: Server routing mode (`v2` default pre-cutover; set to `v3` at cutover for zero-migration rollback).
- `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`: Deployed `PharmaTreeV3` contract address (enforced in production when `CONTRACT_VERSION=v3`).
- `SIGNER_ENCRYPTION_KEY`: 32-byte AES-256-GCM key encrypting managed POS signers in `v3_pos_signers` (never in plain `.env` private keys; enforced in production when `CONTRACT_VERSION=v3`).
- `V3_DEPLOYMENT_BLOCK`: Deployment block number for `v3` indexer sync and reorg recovery.

### 3. Run Development Server

```bash
npm run dev
```

- Main Dashboard: [http://localhost:3000](http://localhost:3000)
- Vendor POS Terminal: [http://localhost:3000/pos](http://localhost:3000/pos)
- Consumer Verification: [http://localhost:3000/verify](http://localhost:3000/verify)
- Health Telemetry: [http://localhost:3000/api/health](http://localhost:3000/api/health)

---

## 🧪 Testing & Validation (Core Fast Suite & Nightly Sepolia Oracle)

The monorepo maintains comprehensive automated test coverage with a clean decoupling between the fast standard PR CI suite and the exhaustive nightly Sepolia oracle:

- **Decoupled Consumer Verification & Honest Headline (`unitNotFoundFix.test.ts`, `verify/page.tsx`, `tierEvaluator.ts`)**: Decoupled on-chain unit inspection from packaging serial requirements (`packagingSerialVerified: false`); when packaging serial is unverified, the UI renders the honest verdict `"Provenance Shown — Packaging Not Verified"` with a neutral/warning badge (`variant: "warning"`, `icon: AlertTriangle`), strictly preventing false green "Verified Authentic" or "Genuine" verdicts from displaying; includes boundary tests pinning that legacy unit #14 accepts bare-hash lookup while modern unit #15 strictly rejects bare-hash lookup and requires domain separation.
- **Bounded Bare Keccak256 Serial Hash Fallback (`LEGACY_BARE_HASH_MAX_UNIT_ID = 14`)**: Constrains legacy bare UTF-8 hash fallback matching on `unitBySerialHash` strictly to units where $\text{unitId} \le 14$. Modern units ($\text{unitId} > 14$) strictly require PT1 domain-separated hashes (`keccak256(abi.encode("PT1", gtin, lot, serial))`).
- **PT1 Domain-Separated Minting Alignment (`useWalletActions.ts`)**: When manufacturers create medicine units via `createMedicine`, the serialHash registered on-chain is computed via `computeSerialHash(gtin, lot, autoSerial)`, ensuring cryptographic consistency with physical barcodes and the verification engine.
- **Removal of Timing Sleep in Verify Route**: Replaced the artificial 250ms sleep in `/api/pos/verify` with fast sanitized 404 responses backed by sliding-window rate limiters (120 req/min).
- **Tenant Demo Sandbox Purge (`tenantAuth.ts`)**: The legacy `demo-public-sandbox` and `allowDemoFallback` bypass options have been completely purged; unauthenticated requests fail closed with HTTP 401 `MISSING_TENANT_KEY`, and test suites execute against explicit registered test fixtures (`test-tenant-standard`).
- **Zero Data Leakage & Universal Error Sanitization (`errorSanitizer.ts`)**: Universal error sanitization utility `sanitizeErrorMessage` redacting RPC URLs, Postgres DB URIs, private keys, and local file paths across all API endpoints (`verify`, `scan`, `sell`, `units`, `seal/reset`), with clean constant fallbacks in production; masked plaintext serials in `GET /api/units`.
- **Nightly Sepolia Oracle & Adversarial CI (`.github/workflows/oracle-nightly.yml`)**: Automated nightly workflow (cron `'0 2 * * *'`) running the 63-test adversarial Sepolia oracle suite (`npm run test:oracle`) and the 195-assertion live on-chain empirical verifier (`scripts/challenger2-sepolia-oracle.ts`), keeping standard PR CI fast (~1.5s).
- **Consumer Degraded Mode & PostgreSQL Integration (`consumerDegradedVerification.test.ts`)**: Decoupled consumer tier verification verifying that under 100% database outage `/api/pos/verify` returns `authentic: true, dispensable: true, sealStoreDegraded: true`, correctly mapping to warning status "On-Chain Verified (Tier 5 Store Offline)" rather than claiming 100% genuine; verifies unprovisioned legacy units return `tamperSealStatus: "not_provisioned"` without triggering siren alarms; and validates composite primary key `(chain_id, contract_address, unit_id)` upsert and multi-contract isolation.
- **Decoupled Verification & Standardized Error Catalog (`failClosed.test.ts`, `errorCatalog.test.ts`, `env.test.ts`)**: Decoupled on-chain verification (Tiers 1-4) from database availability in `/api/pos/verify`; DB outages or missing seal rows flag `sealStoreDegraded: true` and return HTTP 200 with `authentic: true, dispensable: true` for active Sepolia stock, eliminating 503 verification failures; unified `errorCatalog.ts` with standardized error codes, HTTP statuses, and client remediation; multi-contract composite primary key `(chain_id, contract_address, unit_id)` on `seal_secrets`; on-chain manufacturer authentication and serialHash validation in `issue-seal`.
- **Server-Side Seal Issuance Pipeline & Tamper Durability (`sealIssuancePipeline.test.ts`)**: Server-side `POST /api/units/issue-seal` endpoint generating 12-character Crockford Base32 secrets via CSPRNG (`crypto.randomBytes`), computing domain-separated HMAC v2 verifiers, and atomically persisting into PostgreSQL `seal_secrets`; idempotent conflict handling (`WHERE seal_secrets.state <> 'active'`) preventing silent overwrites of printed labels; write-once / print-once security (POST returns secret once; GET blocked with 405 Method Not Allowed); client cache demotion ensuring newly minted units immediately have backing database rows; and `/api/health` seal store reachability ping and round-trip latency instrumentation.
- **Multi-Tenant Authentication & Production Hardening (`tenantAuth.test.ts`, `rateLimit.test.ts`)**: Fail-closed tenant authentication enforcing strict API key validation across all environments with demo sandboxes completely purged; fail-closed startup warnings when Upstash credentials are missing in production; and strict `getAppEnv() === "production"` gating (via unified `env.ts`).
- **In-Transit & Quarantine Handling at POS Scanner (`posStatusGating.test.ts`)**: Status gating for in-transit (`status == 1`) and rejected (`status == 3`) units at POS scanner; dual audience support (`audience: "pos"` locks dispensing while `audience: "consumer"` renders clear custody notice); anti-probing defense in `/api/pos/sell` with uniform 404 for wrong serials and 403 for unauthorized callers before disclosing unit status; non-retryable HTTP 400 error codes (`IN_TRANSIT_PENDING_ACCEPTANCE`, `REJECTED_QUARANTINE`); frees unit-scoped index via `recordSaleFailed`; zero quota burn on client validation rejections.
- **Transfer Status Semantics & Dark Alert Contrast (`statusBadgeAndAlert.test.ts`)**: Role-adaptive status badge state machine ("Awaiting Transfer Acceptance" for pending receiver vs "Pending Transfer Acceptance" for sender), elimination of premature "Transferred" displays, dark-mode semantic warning tokens in `tokens.css`, non-glare container luminance ($L \le 0.15$), and WCAG 2.1 AA text contrast validation ($\ge 4.5:1$).
- **Smart Contract & Invariant Suite (Hardhat)**: Mass conservation ($\Sigma Q \le parentQty$), EIP-712 meta-transactions, ERC-2771 trusted forwarder isolation, custody transfer two-party handshakes, QA audit rejected state clearances, and GS1 Digital Link parsing.
- **Sales Concurrency & Event-Driven MINED (`salesConcurrency.test.ts`)**: PostgreSQL partial unique index `one_inflight_sale_per_unit`, 10-concurrent-request mutex, 90s lease lazy reconciliation, event-driven confirmation on `UnitSold` topic `0xb8da...d5c1`, relayer nonce advancement invariant before freeing units, and POS 409 exponential backoff retries.
- **POS Kiosk Confirmation & Scanner Protection (`posConfirmation.test.ts`)**: Hardware barcode scanner trailing Enter key suppression, pre-sale verification card (`data-testid="pos-presale-card"`), 400ms activation safety delay, and accessible 48px touch kiosk buttons.
- **Fail-Closed Security (`failClosed.test.ts`)**: Production database fail-closed 503 `STORE_UNAVAILABLE` enforcement on `/api/pos/sell`, `/api/pos/verify`, `/api/pos/seal/reset`.
- **Atomic Seal Guess Lockout (`sealSecurity.test.ts`)**: Atomic `INSERT ... ON CONFLICT DO UPDATE` UPSERT, tiered threshold lockout (3 fails: 30s, 4 fails: 2m, 5 fails: 24h), and non-existence oracle defense.
- **Quota Accounting (`quotaAccounting.test.ts`)**: Strict refund only on pre-broadcast RPC failure; gas-burned on-chain reverts retain quotas; static simulation reverts treated as client errors.
- **GS1 Digital Link & Incident Telemetry (`gs1Resolver.test.ts`, `incidentApi.test.ts`)**: GS1 resolver URI parsing, domain-separated serial hashing, unified 404 responses, authenticated incident reads, and GPS redaction.

- **v3 Unit-and-Box Contract, Fuzz, Coverage, Size & Mutation Proofs (`evidence/v3-contract-*.txt`)**:
  - **Bytecode Size (`evidence/v3-contract-size.txt`)**: `PharmaTreeV3` creation `19,341` bytes, runtime `17,477` bytes (`24,576` EIP-170 limit; `7,099` bytes headroom).
  - **Constant-Gas Custody & Gas Benchmarks (`evidence/v3-contract-gas.txt`)**: `registerUnits(100) = 2,375,255` gas (< 3M), `receiveBox(10) = 99,737` gas vs `receiveBox(100) = 99,737` gas (`0.0000%` difference, proving $O(1)$ custody transfer), `sellUnit = 49,237` gas (< 120k), 26 passing v3 unit + attack tests.
  - **Solidity Coverage (`evidence/v3-contract-coverage.txt`)**: `PharmaTreeV3.sol` `99.17%` statements, `91.32%` branches, `96.88%` functions, `99.7%` lines (overall contracts `98.51%` statements, `98.9%` lines; `120 passing` Hardhat tests).
  - **Differential Fuzzing (`evidence/v3-contract-fuzz.txt`)**: `20,000` sequences $\times$ `40` steps (`800,000` steps; `253,238` succeeded, `546,762` reverted, `976.67s`), 100% matching `PharmaTreeV3Model.ts` and holding Invariants 1–9 at every step.
  - **Mutation Proof (`evidence/v3-contract-mutation.txt`)**: `10/10` required contract mutations caught (`0` survived).
  - **Playwright E2E & Worker Suites (Accounted Separately)**: `40` Playwright E2E tests (`25` in `frontend/e2e/v3-browser-flows.spec.ts` + `15` in `frontend/e2e/tier1-web-verify-pos.spec.ts`) and `14` `scripts/monitor-worker.test.mjs` unit tests (`evidence/v3-security-negatives.txt`).

```bash
# Run all smart contract and invariant tests (120 Hardhat tests: 93 v2 + 27 v3)
npm test

# Run fast standard frontend test suite (820 tests across 47 test files: 524 behavioural Vitest tests + 283 markup checks; 797 passing + 10 skipped when no DB)
npm run test:frontend

# Run full monorepo PR deterministic test suite (927 tests: 120 Hardhat + 807 Vitest across 45 test files; 100% green in CI)
npm run test:all

# Run real local end-to-end integration test harnesses (v2 & v3: Live EVM + Live Next.js HTTP)
npm run test:integration
npm --prefix backend run test:integration:v3

# Run nightly Sepolia oracle suite on-demand (63 tests; 1,006 total automated tests)
npm run test:oracle --workspace=frontend

# Run live Sepolia empirical verifier (195 on-chain assertions)
cd backend && npx ts-node scripts/challenger2-sepolia-oracle.ts

# Run Gate 3 Playwright Chromium browser CLS, Axe & Lighthouse verification
npm run test:gate3

# Run linter and type-checking
npm run lint

# Run production Next.js 16.4.6 Turbopack build
npm run build
```

### 🎨 Gate 3 Real Browser CLS, Axe & Lighthouse Verification (`npm run test:gate3`)

The repository features an automated live Playwright Chromium (`159.0.8154.6`) verification runner (`scripts/verify-gate3-browser.mjs`) that boots the production Next.js server (`http://127.0.0.1:3000`), launches Playwright Chromium, and executes comprehensive UI and accessibility audits:
- **Real Cumulative Layout Shift (CLS)**: Measured via real `PerformanceObserver` across initial page load on all routes and during interactive POS inspection (observing skeleton-to-content layout transitions). Verified results:
  - Maximum Initial Load CLS: **0.000653** ($\le 0.10$ threshold, measured on `/verify`).
  - POS Inspection Non-Input CLS: **0.000083** ($\le 0.014$ threshold).
- **Axe Accessibility Audit**: Automated scan via `axe-core` across all audited routes (`/`, `/pos`, `/admin`, `/inventory`, `/verify`, and `/analytics` 404 handler). Verified: **0 critical and 0 serious Axe accessibility violations**.
- **Lighthouse CLI Audits**: Evaluates Core Web Vitals, Performance, Accessibility, Best Practices, and SEO. Verified: Accessibility scores between **95 and 100** across all valid routes.
- **Evidence Artifact**: Verbatim Playwright Chromium logs and metrics recorded in `evidence/e-gate3-metrics-2026-11-24.txt` and `evidence/gate3-report-2026-11-24b.json`.

### 🔒 CI Security Gates & Automated Triage Gatekeepers

- **Slither Static Analysis & AST Fingerprint Triage**: Analyzes Solidity smart contracts with Slither v0.11.6 across 102 vulnerability detectors. All 7 Medium findings are triaged using exact 64-character lowercase hex SHA-256 AST fingerprints in `backend/slither-triage.json` and validated by `scripts/check-slither-triage.py`. Any AST alteration or regression immediately fails CI.
- **Gitleaks CI Secret Scanning & Canary Positive Control**: Runs Gitleaks in CI with a dedicated canary test step in `.github/workflows/ci.yml` that plants synthetic credentials, asserts non-zero exit code as an active positive control, restores pristine git state, and performs a full-history scan across all 267+ commits with zero leaks detected.
- **Fail-Closed CI Aggregator Gate (`ci-gate`) & Branch Protection**: Status check aggregator job requiring all 7 upstream security and test jobs (`security-gitleaks`, `security-semgrep`, `security-slither`, `test-contracts`, `test-frontend`, `test-postgres`, `gate3`; `8` total CI jobs including `ci-gate`) to pass before permitting branch merge. Both remotes (`ayonm95/Pharma` and `ayonm95/pharmatree`) enforce strict branch protection on `main` with `enforce_admins: true` and required status check `"CI Security & Test Gate"`. Direct pushes to `main` are strictly blocked, requiring Pull Requests for all changes.
- **Plaintext Serial Elimination**: Zero unhashed cleartext packaging serials stored in the database schema (serial column removal managed via versioned migration `database/migrations/003_drop_serial_column_safe.sql` executed by `npm run db:migrate`; destructive runtime DDL eliminated from `initDbSchema()`); demo test fixtures relocated to `frontend/test/fixtures/demo-fixtures.json` outside the Next.js runtime bundle; and plaintext serials masked in `GET /api/units` (`[PROTECTED]`).
- **Server-Only Cutoff Hardening**: Dynamic legacy cutoff configuration (`legacyBareHashMaxUnitId: 14` in `backend/deployments/sepolia.json` and `frontend/src/lib/server/cutoffConfig.ts`) with hard runtime boot assertion `<= 14`, ensuring bare UTF-8 hash fallback is strictly prohibited for units > 14.

### Live Sepolia Verification Suites

1. **Exhaustive 10-Unit On-Chain & 5-Tier Verification Suite**:
   Validates on-chain ID, serial hash, packaging level, owner, status, quantity, and Tier 5 HMAC seal for units #1–#10:
   ```bash
   cd backend && npx hardhat run scripts/validate-all-units.ts --network sepolia
   ```

2. **E2E Sepolia Invariant Smoke Suite**:
   Validates 10 core system invariants (relayer isolation, EIP-712 forwarder signatures, anti-replay, and $\Sigma Q$ conservation):
   ```bash
   cd backend && npx hardhat run scripts/e2e-sepolia-validation.ts --network sepolia
   ```

---

## 📦 Deployment Scripts

To deploy fresh contracts on Sepolia:

```bash
cd backend && npx hardhat run scripts/deploy-and-sync-env.ts --network sepolia
```

To grant roles to an authorized handler:

```bash
cd backend && npx hardhat run scripts/grant-roles.ts --network sepolia
```

---

## 🚀 Production Deployment Order & Database Migrations

To safely promote changes to production without downtime or schema divergence, follow this strict deployment order:

### 1. Rehearse Migration on an Isolated Neon Branch
Before modifying production data, rehearse versioned migrations against an ephemeral Neon database branch:
```bash
# 1. Create a point-in-time branch of production Neon
neonctl branches create --name rehearse-migration-003

# 2. Run the migration runner against the branch connection string
DATABASE_URL="postgresql://user:password@ephemeral-branch.neon.tech/neondb?sslmode=require" npm run db:migrate

# 3. Verify schema state and baseline integrity
# Confirm schema_migrations contains 001_initial_schema.sql, 002_composite_key_seal_secrets.sql, 003_drop_serial_column_safe.sql
# Confirm \d units shows no 'serial' column and total row counts remain preserved
```

### 2. Deploy Application to Production Vercel
Deploy the verified Git commit (Application logic verified at ad5fd62 and upgraded to Next.js 16.4.6 at f73efc5) to Vercel production (Vercel is connected to and deploys the public `ayonm95/pharmatree` repository, maintained in identical tree-hash parity with `origin` `ayonm95/Pharma`):
```bash
git push origin main
# Wait for Vercel production build and deployment to complete
```

### 3. Run Live Production Smoke Verification
Probe the live production endpoints and confirm the deployed commit SHA:
```bash
./scripts/smoke-prod.sh https://pharmatree.vercel.app "$READY_TOKEN"
```
The script verifies:
1. `GET /api/health`: Returns HTTP 200 with zero unauthenticated diagnostic leakage.
2. `GET /api/ready`: Returns `ready: true`, matches header `X-Deployment-Sha`, exposes `commitSha` matching `EXPECTED_SHA`, and reports `pendingMigrations`.
3. `GET /api/units`: Returns unit list with packaging serials masked (`[PROTECTED]` or omitted).
4. `POST /api/pos/sell`: Fails closed with HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`) on unauthenticated requests. Upstash Redis rate limiting is active and operational in live production.
5. `POST /api/pos/verify`: Returns uniform HTTP 404 UNIT_NOT_FOUND on non-existent units.

### 4. Execute Migration 003 on Production Neon
Only after the production application deployment passes all 5 smoke checks, run migration 003 against production Neon using the host-confirmed runner:
```bash
DATABASE_URL="$PRODUCTION_DATABASE_URL" npm run db:migrate -- --confirm-host
```

### 5. Rollback Procedure
If any deployment check or post-deployment verification fails:
1. **Application Rollback**:
   ```bash
   vercel rollback
   ```
   Instantly restores previous production deployment.
2. **Database Rollback**:
   If database schema issues arise, restore the database using Neon Point-in-Time Restore (PITR) to the timestamp immediately preceding migration execution, or restore from a fresh branch snapshot created immediately prior to Step 4 (preventing catastrophic loss of sales, single-use reset nonces, and lockout counters processed during earlier steps).

---

## 🚀 Open Roadmap & Human-Gated v3 Cutover (`SPEC §8.2`)

1. **PharmaTree v3 Human-Gated Deployment & Cutover (`Pending Operator Execution`)**:
   - **Verified Local/CI**: Workstreams A–F implemented and verified locally/CI (`PharmaTreeV3.sol`, `004_pharmatree_v3_schema.sql`, `/api/v3/**`, `/pack`, `/ship`, `/receive`, `/box/[boxId]`, integration & security negative controls).
   - **Pending External / Human-Gated Steps**:
     1. Safe Signer 1 `swapOwner` on Gnosis Safe `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811` to replace prototype `.env` Signer 1 with a hardware/cold key.
     2. Sepolia deployment of `PharmaTreeV3` (`backend/scripts/deploy-v3.ts`) and Etherscan source verification are done (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`); fresh deploy (`0xbdD3…3bC92`, block 12309978) has roles granted and a passing live proof; the Safe is not used.
     3. DISPENSER_ROLE grant (tx `0x830ce30eccb8df1528a62b17ae8b9514a035fdf337d911c2a0912f4be27387af`) and live Sepolia proof (`backend/scripts/verify-v3-live.ts` -> `evidence/v3-sepolia-live-2026-12-10.txt`, all checks passed), both done 2026-12-10 by the owner in their Terminal; manifests (`deployments/sepolia.json`) already point at v3.
     4. Vercel `CONTRACT_VERSION=v3`, `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`, `V3_DEPLOYMENT_BLOCK`, `SIGNER_ENCRYPTION_KEY` cutover + Neon migration `004` (`--confirm-host`).
     5. Physical thermal label print & scanner test (`>= 99%` first-scan success).
   - *Invariant*: PharmaTree v3 (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`) is the active Sepolia address; v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) is legacy read-only. Deploy receipt recorded in `evidence/v3-sepolia-deploy-2026-12-10.txt`.

2. **Cloudflare Worker Uptime Probe Deployment**:
   - `scripts/monitor-worker.mjs` (`14/14` `node --test` cases passing, covering v2 and v3 probes) and `wrangler.toml` (`crons = ["*/5 * * * *"]`) are committed in-repo and pending operator Cloudflare KV/secret provisioning.

3. **Sepolia Safe 2-of-3 Multisig Admin Handover (v2 — Completed Live)**:
   - Deployed canonical Gnosis Safe v1.3.0 at [`0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`](https://sepolia.etherscan.io/address/0x0804201DF0d4Be73C24bf2dc1BADed2E14973811) holding `DEFAULT_ADMIN_ROLE` on v2.

---

## 📜 License & Intellectual Property

Copyright (c) 2026 Ayon Moitra. All Rights Reserved.

This software, its smart contracts, backend services, and documentation are proprietary and confidential. Unauthorized copying, modification, commercial redistribution, or operating competing hosted SaaS services is strictly prohibited. See [LICENSE](LICENSE) for full legal terms.
