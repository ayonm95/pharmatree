<!-- test-counts: total=1006 pr=943 vitest=820 hardhat=123 oracle=63 markup=283 -->
# PharmaTree Project Documentation

> **PharmaTree v3 final status (2026-12-10)**
> - Merged to `ayonm95/pharmatree` `main` as squash commit `49af8b8` (PR #31, "PharmaTree v3 unit-and-box redesign").
> - Vercel production deploy for `49af8b8` is live (`success`): https://pharmatree-mcdy4m1if-ayonm95.vercel.app
> - Sepolia Safe role grants done: MANUFACTURER_ROLE and HANDLER_ROLE (earlier), DISPENSER_ROLE (tx `0x830ce30e…87af`, status 1).
> - Live Sepolia proof passed: transcript at `evidence/v3-sepolia-live-2026-12-10.txt`.
> - Local `main` synced to `pharmatree/main` (`49af8b8`); previous local `main` saved as `backup/main-before-pharmatree-sync`.
> - CI on `49af8b8`: all 8 GitHub check runs `success`, including Smart Contract & Invariant Tests (checked 2026-12-10).
> - Doc gates: `check-doc-counts.mjs` OK (4 files); `audit-tests.mjs` OK (820 Vitest, 283 markup, 537 behavioural).
> - Open follow-up: rotate `SIGNER_ENCRYPTION_KEY` (the key passed through chat during setup).
### Enterprise Technical Specification, Threat Model, Invariant Theorems & API Reference

> [!NOTE]
> **Testnet Prototype & Research Specification (Ethereum Sepolia)**  
> PharmaTree is an end-to-end pharmaceutical provenance platform demonstrating hybrid on-chain custody tracking, EIP-712 gasless meta-transactions, GS1 packaging standards, and tamper-evident physical seal verification.
>
> **v3 Active on Sepolia**: PharmaTree v3 (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`) is deployed and Etherscan-verified (2026-12-10). Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) is **legacy read-only**. **PharmaTree v3 (`PharmaTreeV3.sol`)** implements the Unit-and-Box redesign across Workstreams A–F and is **Verified Local/CI** (`evidence/v3-contract-*.txt`, `evidence/v3-security-negatives.txt`); Safe role grants, Safe Signer 1 `swapOwner`, the live Sepolia proof, Vercel `CONTRACT_VERSION=v3` cutover, and physical label print testing remain **Pending Human-Gated Cutover** (`SPEC §8.2`).
> **v3 Gate 1 status (2026-12-10, branch `v3-unit-box`, not pushed)**: Hardhat 123 passing; v3 mutation proof 10/10 caught; Slither triage pass (7 Medium, all triaged); lint, `tsc`, and build pass; Vitest 820 tests with 810 passed, 0 failed, and 10 DB-gated skips; Playwright v3 27/27; CI Postgres set 44/44 with 0 skipped; v3 integration harness passes, including reconcile and rebuild parity; migration 004 rehearsal keeps v2 rows intact. Fixes this gate: `/api/health` probes the v3 contract in v3 mode, and `v3_operations.target_id` widened to 256 so batch creation no longer overflows. Details: `GATE_RESULT.md`.
>
> **Remaining for the owner:** Safe signer swap, deploy through the Safe, role grants, source verification, live proof, Neon-branch rehearsal of migration 004, then push and PR.

---

## Table of Contents
1. [System Purpose & Domain Model](#1-system-purpose--domain-model)
2. [Repository & Monorepo Workspace Structure](#2-repository--monorepo-workspace-structure)
3. [System Architecture & Hybrid Trust Boundaries](#3-system-architecture--hybrid-trust-boundaries)
4. [Smart Contract State Machine & Mass Conservation](#4-smart-contract-state-machine--mass-conservation)
5. [Application Workflows & Custody Handshakes](#5-application-workflows--custody-handshakes)
6. [POS Dispensing Lifecycle, Signing & Reconciliation](#6-pos-dispensing-lifecycle-signing--reconciliation)
7. [5-Tier Anti-Counterfeiting Engine](#7-5-tier-anti-counterfeiting-engine)
8. [Dual-Scheme Tamper Seals (Physical 2FA)](#8-dual-scheme-tamper-seals-physical-2fa)
9. [GS1 Digital Link & Barcode Standardization](#9-gs1-digital-link--barcode-standardization)
10. [Multi-Tenant POS Authentication & Gas Throttling](#10-multi-tenant-pos-authentication--gas-throttling)
11. [Smart Contract Function & Event Reference](#11-smart-contract-function--event-reference)
12. [API Endpoint & Status Code Reference](#12-api-endpoint--status-code-reference)
13. [Environment Configuration & Secrets Management](#13-environment-configuration--secrets-management)
14. [Local Development & Deployment Workflows](#14-local-development--deployment-workflows)
15. [Automated Testing & Invariant Validation](#15-automated-testing--invariant-validation)
16. [Comprehensive Threat Model Matrix](#16-comprehensive-threat-model-matrix)
17. [Physical Reality Gap & Known Limitations](#17-physical-reality-gap--known-limitations)
18. [Author & License Notice](#18-author--license-notice)

---

## 1. System Purpose & Domain Model

PharmaTree is a hybrid blockchain-and-edge platform designed to track pharmaceutical provenance from genesis manufacturing through multi-tier distribution to final retail pharmacy dispensing.

The platform models the standard pharmaceutical packaging hierarchy:
$$\text{Container (Level 0)} \longrightarrow \text{Shipment (Level 1)} \longrightarrow \text{Batch (Level 2)} \longrightarrow \text{Box (Level 3)} \longrightarrow \text{Individual Item (Level 4)}$$

Every unit registered on-chain contains:
- `id`: Monotonically increasing sequential integer identifier ($1 \le \text{id} \le 2^{256}-1$).
- `parentId` / `rootId`: Lineage pointers tracking ancestor container or manufacturing batch.
- `level`: Package tier (`Container`, `Shipment`, `Batch`, `Box`, `IndividualItem`).
- `manufacturer`: Ethereum address of the certified genesis manufacturer.
- `currentOwner`: Ethereum address of the entity currently holding verifiable custody.
- `pendingReceiver`: Ethereum address of the designated recipient during an in-transit transfer.
- `status`: Lifecycle state (`Active = 0`, `PendingTransfer = 1`, `Sold = 2`, `Rejected = 3`).
- `quantity`: Exact discrete unit count (tablets, vials, or blister counts).
- `metadata`: Standardized description string with dynamic quantity synchronization.

---

## 2. Repository & Monorepo Workspace Structure

The repository is organized as a clean enterprise monorepo:

| Path | Responsibility |
| :--- | :--- |
| `backend/contracts/PharmaTree.sol` | Legacy v2 contract (live read-only on Sepolia at `0x3f8E...07Cc`): RBAC, hierarchy, ownership, two-party transfers, fractional sales |
| `backend/contracts/PharmaTreeV3.sol` | v3 Unit-and-Box contract (`17,477` B runtime): 1-slot unit records, $O(1)$ box custody transfer, batch count conservation, 3-day `AccessControlDefaultAdminRules` Safe governance, `QA_ROLE` quarantine/recall, EIP-712 `ReceiveBox`, ERC-2771 context |
| `backend/contracts/PharmaTreeForwarder.sol` | OpenZeppelin ERC2771Forwarder enabling gasless EIP-712 meta-transactions |
| `backend/scripts/` | Sepolia and local Hardhat deployment (`deploy-v3.ts`, `verify-v3-live.ts`), DB rebuild/reconciliation (`rebuild-v3-db.ts`, `reconcile-v3-db-chain.ts`), role checks, size/mutation proofs, and v2+v3 integration runners |
| `backend/test/PharmaTreeV3*.test.ts` | v3 unit, revert, gas, attack (`PharmaTreeV3Attacks.test.ts`), and 20,000-sequence $\times$ 40-step differential fuzz (`PharmaTreeV3Fuzz.test.ts` vs `PharmaTreeV3Model.ts`) suites (27 tests) |
| `backend/test/PharmaTree.test.ts` | Chai/Mocha smart contract v2 unit test suite (48 tests) |
| `backend/test/PosInvariants.test.ts` | Operational supply chain invariants, randomized property tests for $\Sigma Q$ conservation, and 5-tier evaluator (15 tests) |
| `backend/test/Gs1AndSeals.test.ts` | GS1 Digital Link standard, GTIN-14 Luhn Mod 10, DataMatrix, and dual-scheme cryptographic seal tests (17 tests) |
| `backend/test/Eip712Forwarder.test.ts` | EIP-712 typed meta-transactions, ERC-2771 forwarder verification, and relayer role decoupling (7 tests) |
| `backend/test/AtomicSellRace.test.ts` | Concurrent checkout race conditions and atomic state reversion (2 tests) |
| `database/migrations/004_pharmatree_v3_schema.sql` | Non-destructive v2 `unit_id` widening (`VARCHAR(128)`) + v3 tables (`v3_batches`, `v3_boxes`, `v3_units`, `v3_box_members`, `v3_events`, `v3_receive_sessions`, `v3_operations`, `v3_pos_signers`, `v3_signer_audit_log`, `v3_partner_receive_policies`, `v3_indexed_blocks`) |
| `frontend/src/app/` | Next.js 16 App Router pages (`/`, `/create`, `/admin`, `/transfers`, `/inventory`, `/verify`, `/pos`, plus v3 `/pack`, `/ship`, `/receive`, `/box/[boxId]`) |
| `frontend/src/app/api/v3/` | v3 REST endpoints: `/manufacturer/batches/**`, `/batches/**`, `/boxes/**`, `/receive/sessions/**`, `/pos/verify`, `/pos/sell`, `/pos/sale-status`, `/qa/**`, `/units/issue-seal`, `/units/[unitHash]/history`, `/operations/[idempotencyKey]` |
| `frontend/src/lib/v3/` | v3 DB layer (`db.ts`), reorg-tolerant indexer (`indexer.ts`), AES-256-GCM POS signer vault (`signerVault.ts`), 5-tier evaluator (`tierEvaluatorV3.ts`), generalized operation state machine (`operationMachine.ts`), contract config & ABI |
| `frontend/src/app/01/[gtin]/10/[lot]/21/[serial]/` | Standard GS1 Digital Link healthcare resolver route |
| `frontend/src/app/pos/` | High-throughput Vendor POS QR Scanner Terminal with dual camera/HID wedge listeners |
| `frontend/src/app/api/pos/` | POS backend endpoints: `/verify` (5-tier audit), `/sell` (gasless relayer), `/incident` (quarantine telemetry), `/seal/reset` |
| `frontend/src/app/api/units/` | Indexed cursor-paginated projection endpoint with automated on-chain backfill |
| `frontend/src/app/api/health/` | Production diagnostic health check endpoint (RPC latency, block height, contract status, relayer solvency) |
| `frontend/src/app/verify/page.tsx` | Role-adaptive medicine provenance verification, 4-stage visual journey stepper & nuanced scan telemetry |
| `frontend/src/app/error.tsx` | Route-level React 19 error boundary with diagnostics modal and retry action |
| `frontend/src/app/global-error.tsx` | Root layout catastrophic error boundary with standalone recovery HTML |
| `frontend/src/lib/db.ts` | Serverless Postgres (Neon) client managing `tenants`, `tenant_daily_quotas`, `used_reset_nonces`, and `seal_secrets` |
| `frontend/src/lib/rateLimit.ts` | Hybrid rate limiting: Upstash Redis sliding window (when configured) with local in-memory fallback |
| `frontend/src/lib/tenantAuth.ts` | Constant-time SHA-256 API key verification, vendor whitelisting, and per-IP sandbox partitioning |
| `frontend/src/lib/gs1.ts` | GS1 Digital Link builder/parser, GTIN-14 Luhn check digit, and 2D DataMatrix generator |
| `frontend/src/lib/sealVerifier.ts` | Dual-scheme tamper seal engine with client-scoped exponential backoff and versioned HMAC verifiers |
| `frontend/src/lib/indexer.ts` | Event indexer starting from contract deployment block `12042702` |
| `frontend/src/lib/tierEvaluator.ts` | Pure 5-Tier Anti-Counterfeiting evaluation engine decoupled from RPC and database |
| `frontend/src/lib/rpc.ts` | Resilient multi-endpoint FallbackProvider with exponential backoff & rate-limit recovery |
| `frontend/src/lib/pharmaTree.ts` | Frontend ABI, contract addresses, levels, and status mappings |

---

## 3. System Architecture & Hybrid Trust Boundaries

PharmaTree operates as a hybrid Web3/Web2 system:

```mermaid
flowchart TD
    subgraph Clients["Physical Endpoints"]
        Scanner["POS Scanner / Camera Gun"]
        Consumer["Consumer Smartphone"]
        Cashier["Dispensary Cashier Terminal"]
    end

    subgraph Edge["Vercel Edge & Cloud Services"]
        NextApp["Next.js 16 Web Application"]
        RateLimit["Rate Limiter (Upstash Redis / In-Memory Fallback)"]
        Relayer["Sponsored Relayer Service (/api/pos/sell)"]
        IncidentLogger["Incident Telemetry (/api/pos/incident)"]
    end

    subgraph State["Durable Data Layer (Neon PostgreSQL)"]
        Tenants["tenants & tenant_daily_quotas"]
        UsedNonces["used_reset_nonces (Anti-Replay)"]
        Seals["seal_secrets (HMAC Verifiers)"]
        Incidents["pos_incidents (Forensic Logs)"]
    end

    subgraph Blockchain["Ethereum Sepolia Consensus Layer"]
        Forwarder["PharmaTreeForwarder.sol (ERC-2771 / EIP-712)"]
        Contract["PharmaTree.sol (0x3f8E...7Cc)"]
        RBAC["Access Control Matrix"]
        Ledger["Unit Registry & Conservation (ΣQ)"]
    end

    Scanner & Cashier --> NextApp
    Consumer --> NextApp
    NextApp --> RateLimit
    NextApp --> Tenants & UsedNonces & Seals & Incidents
    NextApp --> Relayer
    Relayer -->|execute(fwdRequest)| Forwarder
    Forwarder -->|Forward Call| Contract
    Contract --> RBAC & Ledger
```

### Trust Boundary Specification:
1. **Consensus Layer (Decentralized SSOT)**:
   - Enforces Role-Based Access Control (`DEFAULT_ADMIN_ROLE`, `MANUFACTURER_ROLE`, `HANDLER_ROLE`, `DISPENSER_ROLE`, `QA_ROLE`).
   - Guarantees strict non-repudiation and mass quantity conservation across splits and retail sales.
   - Decoupled hot relayer (`0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`) holds **zero smart contract roles**. A complete compromise of the relayer key cannot forge units, mint tokens, change roles, or sell third-party inventory.
2. **Database & Edge Layer**:
   - Manages durable daily transaction quotas (`tenant_daily_quotas`) to protect the relayer from gas exhaustion.
   - Stores single-use reset nonces (`used_reset_nonces`) to eliminate signature replay during lockout clearance.
   - Stores HMAC-SHA256 verifiers for scratch-off physical tamper seals (Tier 5).
3. **Physical Packaging Layer**:
   - Uses dual-layer packaging authentication: an external GS1 DataMatrix / QR code for supply-chain custody tracking, combined with a physical, scratch-off Crockford Base32 tamper-evident seal (Tier 5) to protect against visual QR photo-cloning.

---

## 4. Smart Contract State Machine & Mass Conservation

### 4.1 On-Chain Status Enum & State Transitions

The smart contract defines four discrete states in `PharmaTree.sol`:
```solidity
enum Status { Active, PendingTransfer, Sold, Rejected }
```

```mermaid
stateDiagram-v2
    [*] --> Active: createRootUnit / createChildUnits
    Active --> PendingTransfer: initiateTransfer / initiatePartialTransfer
    PendingTransfer --> Active: acceptTransfer (Receiver takes custody)
    PendingTransfer --> Rejected: rejectTransfer (Receiver flags damage/breach)
    PendingTransfer --> Active: cancelTransfer (Sender cancels prior to acceptance)
    Rejected --> Active: clearRejected (QA clears quarantine with evidenceHash)
    Active --> Sold: markAsSold / sellQuantityWithSerialHash (Terminal Dispensing)
    Sold --> [*]
```

### Transition Invariants:
1. **`initiateTransfer`**: Only callable by `currentOwner`. Requires unit to be in `Status.Active` and receiver to hold an authorized role. Unit transitions to `Status.PendingTransfer`.
2. **`acceptTransfer`**: Only callable by designated `pendingReceiver`. Sets `currentOwner = _msgSender()`, clears `pendingReceiver = address(0)`, and returns unit to `Status.Active`.
3. **`rejectTransfer`**: Only callable by designated `pendingReceiver`. Sets `status = Status.Rejected` and clears `pendingReceiver = address(0)`. Ownership remains with the sender.
4. **`cancelTransfer`**: Only callable by `currentOwner` while unit is `Status.PendingTransfer`. Clears `pendingReceiver` and returns unit to `Status.Active`.
5. **`clearRejected`**: Only callable by an authorized QA auditor holding `QA_ROLE`. Verifies quarantine inspection on a `Status.Rejected` unit and requires a non-zero `bytes32 _evidenceHash` before returning the unit from `Rejected` back to `Active`, emitting `RejectedCleared`. Unprivileged senders cannot unilaterally reclaim rejected units.
6. **`markAsSold` / `sellQuantityWithSerialHash`**: Only callable by `currentOwner` holding `DISPENSER_ROLE` on an `Active` unit. Governed by the `dispensable` modifier, which strictly blocks dispensing if the batch root has been recalled (`recalledRoots[rootId]`) or if the unit is expired (`expiry > 0 && block.timestamp > expiry`). Sets `Status.Sold`. Terminal state: sold units cannot be transferred or sold again. If any handler or dispenser has their role revoked, all subsequent transfer and sale attempts revert, freezing inventory immediately on-chain.

### 4.2 Exact Mathematical Mass Conservation Theorem

Across all split operations, transfers, and retail sales, total pharmaceutical volume is strictly conserved:

$$\sum Q_{\text{initial}} = \sum Q_{\text{active}} + \sum Q_{\text{pending}} + \sum Q_{\text{rejected}} + \sum Q_{\text{sold}}$$

When a unit of quantity $Q$ is partially transferred ($q < Q$) or partially sold ($q < Q$):
1. Parent unit quantity becomes $Q' = Q - q$.
2. Newly minted child unit quantity becomes $q$.
3. Total quantity is invariant: $Q' + q = (Q - q) + q = Q$.

This theorem is verified on-chain and tested via randomized property tests running 35 parallel operations in `backend/test/PosInvariants.test.ts`.

### 4.3 PharmaTree v3 Unit-and-Box Architecture (`PharmaTreeV3.sol`)

PharmaTree v3 replaces quantity splitting and child unit forking with a clean-start **Unit-and-Box** architecture:

1. **Core Objects**:
   - **Batch (`BatchData`)**: `gtinHash`, `lotHash`, `manufacturer`, `expiry`, `declaredCount`, `BatchStatus` (`Open`, `Closed`), `recalled`, recall-clear timelock (`recallClearPending`, `recallClearAfter`, `recallClearEvidenceHash`), and unit counters (`registeredCount`, `activeCount`, `soldCount`, `quarantinedCount`).
   - **Unit (`UnitData`, 1 EVM slot = 256 bits)**: Keyed by `unitHash = keccak256(abi.encode("PT1", gtin, lot, normalizedSerial))`. Packs `uint32 batchId`, `uint32 ownerIdx` (used only when loose, `boxId == 0`), `uint128 boxId` (`0` = loose), `UnitStatus` (`None`, `Active`, `Sold`, `Quarantined`), and `uint56 reserved`. Loose tablets are out of scope (smallest coded pack is the unit; optional nullable off-chain `remaining_count` with zero child records).
   - **Box (`BoxData`)**: Keyed by CSPRNG 128-bit `boxId` (mapped off-chain to GS1 SSCC-18). Tracks `owner`, `batchId`, `memberCount`, `BoxStatus` (`None`, `Open`, `Sealed`, `Shipped`, `Received`, `Closed`), `preShipStatus`, `intendedReceiver`, `receiveNonce`, and reserved `uint128 parentBoxId` (`0` in v3).
   - **Parties & Governance**: Reuses existing actor addresses (`MANUFACTURER_ROLE`, `HANDLER_ROLE`, `DISPENSER_ROLE`, `QA_ROLE`) and Gnosis Safe (`DEFAULT_ADMIN_ROLE`) with `AccessControlDefaultAdminRules(3 days, safeAdmin)` and an overridden `changeDefaultAdminDelay` enforcing `newDelay >= 3 days`.

2. **Effective Owner Rule**:
   ```solidity
   function effectiveOwner(bytes32 unitHash) public view returns (address) {
       UnitData memory u = _units[unitHash];
       if (u.batchId == 0) return address(0);
       if (u.boxId != 0) return _boxes[u.boxId].owner;
       return _owners[u.ownerIdx];
   }
   ```
   Receiving a box (`receiveBox`) writes only `_boxes[boxId].owner = receiver` (one `SSTORE`), moving custody of every remaining unit inside in **$O(1)$ constant gas** (`99,737` gas for 10 units vs `99,737` gas for 100 units, `0.0000%` difference). When a unit leaves a box (`removeUnits`, `sellUnit`, `quarantine`, or `receiveBox` exception), `u.ownerIdx` is updated to `_boxes[boxId].owner` (or pre-receipt sender on exception) and `u.boxId` is cleared to `0`.

3. **Unit & Box State Machines**:
   - **Unit**: `(none) -> Active` (`registerUnits`, chunks $\le 100$, `MANUFACTURER_ROLE`), `Active -> Sold` (terminal `sellUnit`, `DISPENSER_ROLE` + `effectiveOwner`), `Active -> Quarantined` (`quarantine`, `QA_ROLE`, disallowed inside `Shipped` boxes), `Quarantined -> Active` (`releaseQuarantine`, `QA_ROLE`).
   - **Box**: `(none) -> Open` (`createBox`), `Open -> Open` (`addUnits`), `Open -> Sealed` (`sealBox`), `Sealed | Received -> Shipped` (`shipBox`), `Shipped -> preShipStatus` (`cancelShipment`), `Shipped -> Received | Closed` (`receiveBox` with named receiver EIP-712 `ReceiveBox` signature), `Received -> Received | Closed` (`removeUnits` / `sellUnit` / `quarantine`), automatically transitioning to `Closed` when `memberCount == 0`.

4. **Receiving Modes**:
   - `VERIFIED` (default): Receiver scans every unit via `/api/v3/receive/sessions/[sessionId]/scan`; unscanned active members are passed as `exceptionUnits` to `receiveBox` (detaching them to pre-receipt sender as `Quarantined` and emitting `ExceptionsReported`); foreign/swapped scans are flagged (`NON_MEMBER_SWAPPED_UNIT`) without injecting invalid hashes into on-chain `exceptionUnits`.
   - `SAMPLED` & `ACCEPT_ALL`: Permitted only via explicit per-partner allow-list (`v3_partner_receive_policies`). `SAMPLED` verifies a random subset and escalates to `VERIFIED` on mismatch; `ACCEPT_ALL` performs a single-write receipt.

5. **Formal v3 Invariants (1–9)**:
   1. **Exclusive Box Membership & Count Conservation**: A unit is in at most one box (`u.boxId`), and `box.memberCount == |{ u : u.boxId == boxId }|` (mirrored in Postgres by partial unique index `idx_v3_one_active_box_per_unit`).
   2. **Sold Terminality**: `UnitStatus.Sold` has no outgoing transitions and always has `u.boxId == 0`.
   3. **Effective Owner Authorization**: Only `effectiveOwner(u) == _msgSender()` with active role can `addUnits`, `removeUnits`, `shipBox`, or `sellUnit`.
   4. **Custody Follows Box ($O(1)$)**: Immediately after `receiveBox`, every remaining member unit has `effectiveOwner(u) == receiver` with zero per-unit writes.
   5. **Shipped Freeze**: While `box.status == Shipped`, no `addUnits`, `removeUnits`, `sellUnit`, or `quarantine` can mutate members.
   6. **Per-Batch Unit Conservation**: `registeredCount == activeCount + soldCount + quarantinedCount <= declaredCount`; `Closed` batches reject new units unless reopened by `QA_ROLE`.
   7. **Recall Freeze**: Recalled batches block `addUnits`, `shipBox`, `receiveBox`, and `sellUnit` until `QA_ROLE` calls `proposeClearRecall` (1-day delay) and Safe confirms `clearRecall`.
   8. **Single-Use Receipt & Anti-Replay**: `receiveBox` executes at most once per shipment, strictly for `box.intendedReceiver`, bound by EIP-712 `ReceiveBox(boxId, exceptionUnitsHash, reasonHash, nonce, deadline)`.
   9. **Closed Transition Algebra**: Every non-table state transition or unauthorized role reverts via custom errors.

---

## 5. Application Workflows & Custody Handshakes

### 5.1 Mutual Acceptance Handshake Protocol
To eliminate unilateral stock dumping or false delivery claims:
1. Sender initiates transfer on-chain via `initiatePartialTransfer(unitId, receiver, quantity)`.
2. The unit enters `Status.PendingTransfer` with `pendingReceiver` recorded.
3. Ownership does not transfer until the receiver calls `acceptTransfer(unitId)`.
4. If damaged in transit, receiver calls `rejectTransfer(unitId)`, recording an immutable audit event (`TransferRejected`).

### 5.2 Quarantined Stock Recovery & Auditor Independence
Quarantined or rejected stock can only be restored to active status through `clearRejected(unitId, evidenceHash)`. To enforce auditor independence, the contract prohibits any auditor from clearing self-owned inventory (`require(units[_id].currentOwner != _msgSender(), "Auditor cannot clear self-owned inventory")`).

### 5.3 Administrative Custody Recovery & Timelock Protection (SEC-P1-01)
When an authorized custodian is revoked due to breach, abandonment, or regulatory seizure, orphaned inventory is recovered via a hardened two-step administrative workflow:
1. An authorized **QA Auditor** proposes reassignment (`proposeReassignment(unitId, newCustodian, reasonHash)`).
2. After the mandatory 24-hour timelock (`REASSIGNMENT_TIMELOCK = 1 days`), the **Admin** executes the recovery (`executeReassignment(unitId)`). This marks `isAdministrativeReassignment[unitId] = true` and transitions the unit to `PendingTransfer`.
3. To prevent administrative recovery sabotage, `cancelTransfer` requires `!isAdministrativeReassignment[unitId]`, strictly barring the revoked custodian from resetting the pending receiver.
4. When the honest target custodian calls `acceptTransfer(unitId)`, the administrative flag is cleared and clean custody is established.

---

## 6. POS Dispensing Lifecycle, Signing & Reconciliation

### 6.1 Transaction Signing Modes
State-changing dispense operations (`markAsSold` / `sellQuantityWithSerialHash`) require cryptographic authorization from the current unit owner:

1. **Gasless Sponsored Mode (EIP-712 Meta-Transactions)**:
   - The cashier's terminal generates an EIP-712 typed data message:
     ```json
     {
       "types": {
         "ForwardRequest": [
           { "name": "from", "type": "address" },
           { "name": "to", "type": "address" },
           { "name": "value", "type": "uint256" },
           { "name": "gas", "type": "uint256" },
           { "name": "nonce", "type": "uint256" },
           { "name": "deadline", "type": "uint48" },
           { "name": "data", "type": "bytes" }
         ]
       }
     }
     ```
   - Signed by the dispensary wallet.
   - Submitted to `/api/pos/sell`.
   - The unprivileged hot relayer verifies the signature against `PharmaTreeForwarder` and submits `forwarder.execute(fwdRequest)`, sponsoring the gas fee.
2. **Direct Browser Wallet Fallback**:
   - If the relayer is offline or depleted (< 0.001 ETH), `/api/pos/sell` returns `requiresClientSigning: true`.
   - The terminal prompts the connected browser wallet (MetaMask) to broadcast the transaction directly.

### 6.2 Mining Latency & Counter Reconciliation
- **Verification Latency**: < 100 ms via parallel multi-endpoint RPC reads.
- **Dispense Broadcast**: Submitted immediately upon cashier confirmation (`Ctrl + Enter` / `Cmd + Enter`).
- **Mining Window**: Ethereum Sepolia blocks mine in ~12 seconds.
- **Optimistic UI with Reconciliation**:
  1. The terminal optimistically detaches inventory locally, rendering a temporary pending receipt.
  2. If the on-chain transaction succeeds, the receipt updates with the confirmed block number and transaction hash.
  3. If the transaction reverts (e.g., gas spike, race condition), the terminal triggers an auditory warning chime, rolls back the local stock state to `Active`, and presents a one-click retry prompt.

### 6.3 Concurrency Control & Idempotency Locking
To eliminate Time-of-Check to Time-of-Use (TOCTOU) race conditions in multi-terminal dispensaries, `/api/pos/sell` enforces atomic preliminary reservation via `reserveSaleIdempotencyKey`. The system writes a record with status `PENDING` into PostgreSQL prior to invoking `staticCall` RPC simulation. If a concurrent checkout attempt arrives with the same `Idempotency-Key`, it is immediately returned `HTTP 409 Conflict: TRANSACTION_IN_PROGRESS`, guaranteeing that dual terminals cannot simulate against identical stock and double-dispense items.

Furthermore, a PostgreSQL partial unique index `one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')` prevents concurrent checkouts on the same physical unit across disparate terminals. If a client-side status gating failure occurs (e.g. attempting to dispense in-transit or quarantined units), the endpoint invokes `recordSaleFailed(effectiveIdempotencyKey, blockReason, { ... })` to immediately transition the row to `FAILED`. This releases the partial unique index lock without consuming the vendor's daily quota, allowing legitimate subsequent operations while returning a non-retryable `HTTP 400 Bad Request`.

---

## 7. 5-Tier Anti-Counterfeiting Engine

Every scanned unit is audited across five sequential verification tiers (`frontend/src/lib/tierEvaluator.ts`):

| Tier | Name | Evaluation Rule | Normal State | Failure State |
| :---: | :--- | :--- | :--- | :--- |
| **1** | **Genesis Registry** | $1 \le \text{unitId} \le \text{unitCounter}$ and $\text{manufacturer} \ne 0\text{x}0$ | Genuine genesis record | `UNIT_NOT_FOUND`: Unregistered ID or mismatched packaging serial (zero-knowledge anti-enumeration) |
| **2** | **Anti-Replay** | $\text{status} \ne \text{Status.Sold}$ | Active unsold inventory | `ALREADY_SOLD_REPLAY`: Photocopied packaging QR |
| **3** | **Custody Audit** | $\text{currentOwner} == \text{vendorAddress}$ or ($\text{status} == \text{Pending} \land \text{pendingReceiver} == \text{vendorAddress}$) | Authorized dispensary custody | `CUSTODY_MISMATCH`: Diverted or stolen inventory |
| **4** | **Transit Integrity** | $\text{status} \ne \text{Status.Rejected}$ | Unbroken transit custody | `REJECTED_TRANSIT`: Compromised or damaged delivery |
| **5** | **Tamper Seal** | Verifies 12-char Crockford Base32 secret against server HMAC verifier | Unopened intact packaging | `INVALID_SECRET` / `LOCKED_REVIEW`: Tampered packaging |

### Dual-Audience Verification & Dispensability Decoupling
To prevent false alarms, the verification engine supports an explicit `audience` parameter (`'pos' | 'consumer'`):
- **Dispensability vs. Authenticity Decoupling**: A genuine pharmaceutical unit in transit (`status == 1`) has not been accepted into pharmacy inventory yet. Setting `authentic: false` would incorrectly trigger counterfeit sirens, incident reports, and replay alarms. The engine retains `authentic: true` and sets `dispensable: false` alongside `blockReason: "IN_TRANSIT_PENDING_ACCEPTANCE"`.
- **Audience Mapping**:
  - `audience: 'pos'`: In-transit stock returns `dispensable: false`. The POS UI renders a calm amber custody status notice, disables the "Confirm & Dispense" button and hotkeys, and offers direct transfer acceptance links for authorized recipients.
  - `audience: 'consumer'`: Scanned units in transit inform patients that the package is in transit between authorized supply chain custody points, preserving provenance clarity without cashier-specific warnings.

### Decoupled Consumer Inspection Architecture & Bounded Bare Hash Fallback
- **Decoupled Unit Inspection & Honest Headline (`verify/page.tsx`, `tierEvaluator.ts`)**: When patients or auditors inspect a unit without possessing the physical packaging serial (or when querying by unit ID alone), the engine decouples unit inspection from serial requirements (`packagingSerialVerified: false`). Rather than wiping unit details or throwing false `UNIT_NOT_FOUND` errors, the UI renders the full on-chain provenance (Genesis manufacturer, custodian, status, batch details, expiry, quantity) alongside an honest headline: `"Provenance Shown — Packaging Not Verified"` with a neutral/warning badge (`variant: "warning"`, `icon: AlertTriangle`), strictly preventing false green "Verified Authentic" or "Genuine" verdicts from displaying when physical packaging serial verification has not been completed.
- **Bounded Bare Keccak256 Serial Hash Fallback (`LEGACY_BARE_HASH_MAX_UNIT_ID = 14`)**: For scanned GS1 barcodes (`/01/{gtin}/10/{lot}/21/{serial}`), the verification engine first checks the domain-separated hash `keccak256(abi.encode("PT1", gtin, lot, serial))`. If no unit matches, legacy bare UTF-8 hash fallback `keccak256(toUtf8Bytes(serial))` on `unitBySerialHash` is strictly bounded to units where $\text{unitId} \le 14$. For modern units ($\text{unitId} > 14$), domain separation is mandatory and bare-hash fallback lookups are rejected. This guarantees backward-compatibility with legacy units minted under bare serial hashes on Sepolia without weakening cryptographic validation or allowing bare-hash spoofing on newly minted units.
- **Zero-Leakage Error Sanitization (`errorSanitizer.ts`)**: Universal error sanitizer redacts internal RPC provider URLs, PostgreSQL connection strings, private keys, and host filesystem paths across all 500 error catch blocks (`/api/pos/verify`, `/api/scan`, `/api/pos/sell`, `/api/units`, `/api/pos/seal/reset`). In production (`getAppEnv() === "production"`), a standardized non-disclosing message is returned. Plaintext serials in `GET /api/units` are masked (`[PROTECTED]`).
- **Timing & Anti-Probing Defense**: Artificial 250ms sleep delays (`equalizeTiming`) have been eliminated in favor of production sliding-window rate limiters (30 req/min per IP, 120 req/min per tenant) and uniform 404 response payloads, preventing timing side-channels and probe attacks without introducing unnecessary latency or serverless cost.

---

## 8. Dual-Scheme Tamper Seals (Physical 2FA)

To defend against exterior packaging photocopies, PharmaTree binds the digital blockchain record to physical tear-tape scratch seals:

### 8.1 Scheme 1: Production 12-Character Crockford Base32 HMAC
- **Alphabet**: `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (32 characters, excluding ambiguous glyphs `I, L, O, U`).
- **Entropy**: $32^{12} \approx 1.15 \times 10^{18}$ possibilities.
- **Verifier Generation (v2 Scheme)**:
  $$\text{Verifier} = \text{"v2:"} \parallel \text{HMAC-SHA256}(\text{SEAL\_PEPPER}, \text{"v2:"} \parallel \text{unitId} \parallel ":" \parallel \text{normalize}(\text{secret}))$$
  *(Legacy `"v1:"` verifiers are strictly rejected in production and staging; system enforces domain-separated `"v2:"` seal verifiers)*.
- **Verification**: Evaluated in constant time using `crypto.timingSafeEqual`.
- **Client-Scoped Exponential Backoff**: Failed guesses are tracked per `(unitId, clientIpHash)`:
  - 1-2 failures: immediate retry.
  - 3 failures: 30-second backoff.
  - 4 failures: 2-minute backoff.
  - 5 failures: 24-hour lockout (`LOCKED_REVIEW`).
- **Manufacturer Unlock Challenge**: Unlock signatures require binding `(unitId, RESET_SEAL, nonce, timestamp)`. Nonces are atomically tracked and consumed in Neon table `used_reset_nonces`.

### 8.2 Scheme 0: Legacy Testnet Shorthand (Permanently Deprecated & Purged)
- Scheme 0 4-digit PINs (derived from manufacturer address) are permanently deprecated and purged.
- In production, legacy PIN fallbacks are completely disallowed and rejected.
- All production units are strictly provisioned with Scheme 1 high-entropy Crockford Base32 HMAC verifiers.

### 8.3 Database Migration 002 & Multi-Contract Composite Key Architecture
- **Script**: `database/migrations/002_composite_key_seal_secrets.sql`
- **Schema Upgrade**: Upgraded primary key on `seal_secrets` from `(unit_id)` to composite `(chain_id, contract_address, unit_id)`.
- **Columns & Indexes**:
  - `chain_id BIGINT NOT NULL DEFAULT 11155111` (Sepolia testnet).
  - `contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc'`.
  - `serial_hash VARCHAR(66) DEFAULT ''`.
  - Secondary indexes: `idx_seals_chain_contract_unit` and `idx_seals_chain_contract_serial`.
- **Dual Execution Architecture**:
  1. **Standalone SQL**: Direct execution script for `psql` or Neon Console database migrations.
  2. **Runtime Bootstrap Runner**: Mirrored in `frontend/src/lib/db.ts:initDbSchema()`, executing the DDL idempotently on write/maintenance paths; `/api/ready` readiness probes intentionally bypass `initDbSchema()` DDL on the hot path and execute lightweight read-only checks (`SELECT 1;`, `SELECT name FROM schema_migrations;`, `SELECT 1 FROM seal_secrets LIMIT 1;`) within a `10,000 ms` probe budget (above `db.ts`'s `8,000 ms` `connectionTimeoutMillis`, with `pool.on("error", ...)` idle disconnect handling).
- **Live Production Verification**: Verified operational on production Neon PostgreSQL via live health check probe `SELECT 1 FROM seal_secrets LIMIT 1;` (`sealStore: reachable`, 222ms baseline latency on `https://pharmatree.vercel.app/api/health`).
- **Conflict Handling**: Enforced in `upsertSealRecord()` via `ON CONFLICT (chain_id, contract_address, unit_id) DO UPDATE SET ... WHERE seal_secrets.state <> 'active' OR EXCLUDED.state = 'VERIFIED'`.

---

## 9. GS1 Digital Link & Barcode Standardization

Packaging barcodes conform to GS1 Digital Link URI standards:
$$\text{https://pharmatree.io/01/}\{GTIN\}/10/\{Lot\}/21/\{Serial\}?17=\{YYMMDD\}$$

- **Application Identifiers**:
  - `(01)`: GTIN-14 Global Trade Item Number with Modulo 10 Luhn check digit.
  - `(10)`: Batch / Lot identifier.
  - `(21)`: Serial number (20-character Crockford Base32 token, 100 bits entropy, conforming to GS1 AI 21 variable length).
  - `(17)`: Expiration date in `YYMMDD` format.
- **Optical 2D DataMatrix**: Built-in SVG synthesis using `bwip-js` conforming to GS1 healthcare marking regulations.

### 9.1 PT1 Domain-Separated Minting Alignment
When units are registered via `useWalletActions.ts` (`createMedicine`), the on-chain serial hash is computed via `computeSerialHash(effectiveGtin, effectiveLot, autoSerial)` which implements `keccak256(abi.encode("PT1", gtin, lot, serial))` (re-exported as `computeDomainSeparatedUnitHash`). This aligns contract genesis directly with the GS1 Digital Link standard, guaranteeing that all newly minted units strictly verify under domain separation without relying on legacy bare-hash fallbacks.

---

## 10. Multi-Tenant POS Authentication & Gas Throttling

To operate securely as a multi-tenant SaaS while protecting the relayer from gas exhaustion:

### 10.1 Authentication & Tier Quotas
- Dispensaries supply an `X-Tenant-Key` or `Authorization: Bearer <key>` HTTP header.
- The raw key is hashed using SHA-256 and matched against authorized records in Neon table `tenants` or `PHARMA_TENANTS_CONFIG` using constant-time comparison.
- **Tier Quota Matrix**:
  - `starter` / `standard`: 100 tx/day.
  - `enterprise`: 1,000 tx/day.
- **Complete Purge of Demo Sandbox & Auto-Fallback**:
  - The legacy `demo-public-sandbox` tenant and `allowDemoFallback` parameters have been completely purged from `frontend/src/lib/tenantAuth.ts` and all API routes (`/api/pos/sell`, `/api/pos/incident`, `/api/units/issue-seal`, `/api/pos/verify`).
  - When a tenant key is missing or invalid, the authentication layer immediately fails closed, returning HTTP 401 `MISSING_TENANT_KEY` or `UNAUTHORIZED_TENANT`.
  - Test suites employ explicit authenticated fixtures (`test-tenant-standard`).
- **Zero Bypass Capabilities**: Neither `tenantAuth.ts` nor `rateLimit.ts` contains bypass headers or override parameters. Rate limiting (30 IP / 120 tenant req/min) and daily quotas apply unconditionally to all callers.
- **Fail-Closed Quota Enforcement**: Unrecognized or missing tier configurations map strictly to `null`, causing the authentication layer to fail closed (`allowed: false`) with HTTP 403.
- **Reverse Proxy IP Trust & IPv6 Subnet Bucketing**:
  - Evaluated via `TRUSTED_PROXY` (`vercel`, `cloudflare`, or `disabled`).
  - When behind verified proxies, the true client IP is extracted from proxy headers (`x-vercel-forwarded-for` or `cf-connecting-ip`).
  - Direct unverified `x-forwarded-for` header spoofing is rejected.
  - IPv6 client addresses are normalized to their canonical `/64` routing prefix, neutralizing IPv6 rotation attacks against rate limiters.
- **Sales Concurrency Lock & Partial Unique Index (SEC-P2-001 Redone)**:
  - Backed by PostgreSQL partial unique index `one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')`.
  - Atomic insertion with `ON CONFLICT DO NOTHING RETURNING id` guarantees that when concurrent POS checkout terminals attempt to dispense the same unit, exactly one transaction acquires the lease, while competing terminals receive HTTP 409 `UNIT_SALE_IN_PROGRESS` with `Retry-After: 2`.
  - Re-submitting the exact same idempotency key with matching payload returns HTTP 200 with `X-Idempotency-Replay: true` and the mined response payload. Modifying payload parameters with the same key returns HTTP 422 `IDEMPOTENCY_KEY_PAYLOAD_MISMATCH`.
  - **Event-Driven MINED Confirmation**: Transactions are confirmed as `MINED` solely upon cryptographic emission of the `UnitSold(uint256 indexed id, address indexed soldBy)` event topic (`0xb8daedd8d8dd0484ed87158d972b26f7c77587ae180a436fd120692cf409d5c1`). Receipts with `status === 1` lacking this event are marked `FAILED`.
  - **Relayer Nonce Progression Invariant**: Unbroadcast `PENDING` leases with expired 90s TTL are freed immediately. Broadcast `SUBMITTED` transactions without receipts are freed only if the on-chain relayer nonce (`getTransactionCount('latest')`) has advanced strictly past the transaction's nonce; otherwise, the lease is safely extended by 30 seconds to prevent premature double-dispensing while the transaction resides in the mempool.
  - **Lazy Reconciliation & POS Client 409 Retry**: Reconciliation executes lazily on the subsequent POS request. POS kiosks implement an automated retry loop with exponential backoff (1s, 2s, 4s) upon receiving HTTP 409, automatically resolving the finalized transaction state without cashier interruption.
- **Tenant-Scoped Idempotency & Partial Sales**:
  - POS dispensing requests scope idempotency keys per tenant: `${tenant.id}:${idempotencyKey}`.
  - Transaction receipts are parsed on partial sales to extract `soldUnitId` of newly detached child units, returning it to POS for patient QR label generation.
- **Production Authentication & Quota Gating**:
  - All dispensing (`/api/pos/sell`) and incident telemetry (`/api/pos/incident`) requests strictly require tenant authentication via `X-Tenant-Key` or `Authorization: Bearer <key>`.
  - Unauthenticated requests in production and staging are rejected with HTTP 401 `UNAUTHORIZED_TENANT`.
- **Rate Headers**:
  - `X-Tenant-ID`: Identifies active tenant context.
  - `X-Tenant-Tier`: Returns tenant tier.
  - `X-Tenant-Quota-Remaining`: Returns daily transactions remaining.

---

## 11. Smart Contract Function & Event Reference

### 11.1 Core Functions (`PharmaTree.sol`)

| Function | Visibility | Access / Modifiers | Description |
| :--- | :--- | :--- | :--- |
| `admin()` | `external view` | None | Returns contract administrator address |
| `unitCounter()` | `external view` | None | Returns total number of registered units |
| `addManufacturer(address _mfr)` | `external` | `onlyAdmin` | Grants `MANUFACTURER_ROLE` |
| `addHandler(address _handler)` | `external` | `onlyAdmin` | Grants `HANDLER_ROLE` |
| `addDispenser(address _dispenser)` | `external` | `onlyAdmin` | Grants `DISPENSER_ROLE` to hospital/pharmacy dispensaries |
| `addQA(address _qa)` | `external` | `onlyAdmin` | Grants `QA_ROLE` for quarantine clearance |
| `removeManufacturer(address _mfr)` | `external` | `onlyAdmin` | Revokes `MANUFACTURER_ROLE` immediately |
| `removeHandler(address _handler)` | `external` | `onlyAdmin` | Revokes `HANDLER_ROLE` immediately |
| `removeDispenser(address _dispenser)` | `external` | `onlyAdmin` | Revokes `DISPENSER_ROLE` immediately |
| `removeQA(address _qa)` | `external` | `onlyAdmin` | Revokes `QA_ROLE` immediately |
| `createRootUnit(UnitLevel _level, string calldata _metadata, uint256 _quantity, bytes32 _serialHash, uint256 _expiry)` | `external` | `onlyManufacturer` | Mints new root unit with domain-separated Keccak-256 serial hash and strictly future expiry |
| `createChildUnitsBatch(uint256 _parentId, UnitLevel _childLevel, string calldata _metadata, bytes32[] calldata _serialHashes, uint256[] calldata _quantities)` | `external` | `onlyCurrentOwner` | Mints packed child units (calibrated batch cap $\le 25$ to fit block gas limits) under active parent with domain-separated serial hashes and conserved mass ($\Sigma Q \le parentQty$) |
| `initiateTransfer(uint256 _id, address _receiver)` | `external` | `onlyCurrentOwner` | Transfers unit to authorized handler |
| `initiatePartialTransfer(uint256 _id, address _receiver, uint256 _quantity)` | `external` | `onlyCurrentOwner` | Splits quantity into a new child unit and initiates transfer |
| `acceptTransfer(uint256 _id)` | `external` | `pendingReceiver` | Accepts incoming transfer into active custody |
| `rejectTransfer(uint256 _id)` | `external` | `pendingReceiver` | Rejects incoming shipment; sets `Status.Rejected` |
| `cancelTransfer(uint256 _id)` | `external` | `onlyCurrentOwner` | Cancels pending transfer prior to receiver action |
| `clearRejected(uint256 _id, bytes32 _evidenceHash)` | `external` | `onlyQA` | Verifiable QA audit clearance restoring unit to active status (independent auditor check: owner $\ne$ auditor) |
| `proposeReassignment(uint256 _unitId, address _newCustodian, bytes32 _reasonHash)` | `external` | `onlyQA` | Step 1 of custody recovery for orphaned unit with revoked custodian; initiates 1-hour timelock |
| `executeReassignment(uint256 _unitId)` | `external` | `onlyAdmin` | Step 2 of custody recovery after 1-hour timelock; transitions unit to `PendingTransfer` |
| `proposeNewAdmin(address _newAdmin)` | `external` | `onlyAdmin` | Step 1 of two-step admin transfer |
| `acceptAdmin()` | `external` | `pendingAdmin` | Step 2 of two-step admin transfer completing handover |
| `recallRoot(uint256 _rootId, bytes32 _reasonHash)` | `external` | `Manufacturer / QA` | Freezes entire batch/root hierarchy from retail sale with verifiable audit reason hash |
| `unrecallRoot(uint256 _rootId, bytes32 _reasonHash)` | `external` | `onlyQA / onlyAdmin` | Lifts batch recall freeze with reason hash (Manufacturer cannot override QA audit) |
| `markAsSold(uint256 _id)` | `external` | `onlyOwner onlyDispenser dispensable` | Marks active unit as sold (blocks expired/recalled units) |
| `sellQuantityWithSerialHash(uint256 _id, uint256 _qty, bytes32 _childSerialHash)` | `external` | `onlyOwner onlyDispenser dispensable` | Splits stock and marks child unit as sold with unique serial hash |
| `unitBySerialHash(bytes32 _serialHash)` | `external view` | None | Direct mapping lookup returning unit ID from domain-separated serial hash (prevents RPC plaintext leaks) |
| `getUnitDetails(uint256 _id)` | `external view` | None | Returns full unit tuple (parent, root, owner, status, quantity, serialHash, expiry) |

### 11.2 Emitted Events

| Event | Indexed Parameters | Payload |
| :--- | :--- | :--- |
| `UnitCreated` | `uint256 indexed id`, `uint256 indexed parentId`, `address indexed owner` | `uint8 level` |
| `TransferInitiated` | `uint256 indexed id`, `address indexed from`, `address indexed to` | None |
| `TransferCompleted` | `uint256 indexed id`, `address indexed from`, `address indexed to` | None |
| `TransferRejected` | `uint256 indexed id`, `address indexed from`, `address indexed rejectedBy` | None |
| `TransferCancelled` | `uint256 indexed id`, `address indexed cancelledBy` | None |
| `RejectedCleared` | `uint256 indexed id`, `address indexed clearedBy` | `bytes32 evidenceHash` |
| `UnitSold` | `uint256 indexed id`, `address indexed soldBy` | None |
| `RootRecalled` | `uint256 indexed rootId`, `address indexed recalledBy`, `bytes32 indexed reasonHash` | None |
| `RootUnrecalled` | `uint256 indexed rootId`, `address indexed unrecalledBy`, `bytes32 indexed reasonHash` | None |
| `ReassignmentProposed` | `uint256 indexed unitId`, `address indexed previousOwner`, `address indexed newCustodian` | `bytes32 reasonHash`, `uint256 timelockExpiry` |
| `AdminTransferProposed` | `address indexed currentAdmin`, `address indexed pendingAdmin` | None |
| `AdminTransferCompleted` | `address indexed previousAdmin`, `address indexed newAdmin` | None |

### 11.3 Gnosis Safe 2-of-3 Multisig Governance (Step 1.8)

To eliminate single-point-of-failure risks associated with a single deployer EOA, administrative governance is decoupled into a canonical Gnosis Safe v1.3.0 2-of-3 multisig:
- **Sepolia Safe Address**: `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811`
- **Safe Web App Portal**: [app.safe.global/home?safe=sep:0x0804201DF0d4Be73C24bf2dc1BADed2E14973811](https://app.safe.global/home?safe=sep:0x0804201DF0d4Be73C24bf2dc1BADed2E14973811)
- **Quorum Threshold**: 2 of 3 authorized signers
- **Configured Signer EOAs** (Sepolia testnet prototype keys operated by developer representing simulated participant roles):
  1. `0x65371f0ddFa0AD6e7655243cD2A2567328EA1537` (Deployer / Manufacturer)
  2. `0xe88a5608B536BCc9d557823234BacA9a00F2540B` (Simulated Pharmacy / Dispensary)
  3. `0x1589df48e9F04926E260Bf813c42dFb4a71893A3` (Simulated Distributor / Handler)
  *Note: All three signers are testnet prototype accounts operated by the developer for on-chain 2-of-3 multisig verification. In mainnet production, signers will be migrated to independent organizational hardware wallets via Safe `swapOwner`.*
- **Two-Step On-Chain Handover (Completed & Verified)**:
  1. Deployer EOA called `PharmaTree.proposeNewAdmin(0x0804201DF0d4Be73C24bf2dc1BADed2E14973811)` (`tx: 0x13a3febbe3789688d38e7fbd4aff9e78277111f41000c8dd8c65701fe6b5d1e8`, mined in block 12124349).
  2. Safe Rehearsal executed on Sepolia: 2-of-3 multisig transaction (`tx: 0x710b71e9bb910cf6227fdd1777c900751a80a635025d9f871c334a802873d026`, block 12124615) verifying multisig authorization.
  3. Safe executed `PharmaTree.acceptAdmin()` via `safe.execTransaction` signed by Signers 1 and 2 (`tx: 0x62c35f7eba508a34062079f6c5dd9fbff701e5b7d93174215ef507d40cf9c6cc`, mined in block 12124617).
  4. Confirmed on-chain: `PharmaTree.admin()` is `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811` and `hasRole(DEFAULT_ADMIN_ROLE, Safe)` is `true`.
- **Security Notice on Signer Keys**: Current Signer 1 (`0x6537...1537`) corresponds to the testnet deployer key in `backend/.env`. Prior to Contract v3 deployment and production mainnet cutover, this hot signer will be replaced with a dedicated cold/hardware signer via Safe's native `swapOwner` function.
- **Automated Scripts**: `backend/scripts/deploy-safe-and-propose-admin.ts` and `backend/scripts/execute-safe-accept-admin.ts`.
- **Infrastructure Security**: Preview Deployment Protection (Step 1.17) is active via Vercel Authentication across all PR preview builds, preventing public exposure and gas exhaustion of the sponsored relayer.

---

## 12. API Endpoint & Status Code Reference

| Endpoint | Method | Purpose | Authentication | Standard Status Codes |
| :--- | :---: | :--- | :--- | :--- |
| `/api/health` | `GET` | Infrastructure, relayer solvency & sealStore reachability telemetry (Sepolia RPC latency, block height, contract v2 status & 14 units, relayer 0.1000 ETH solvency, sealStore reachable 222ms baseline verifying migration 002 composite key schema, and security hardening enforcement) | Public | `200 OK`, `503 Service Unavailable` |
| `/api/pos/verify` | `POST` | 5-Tier anti-counterfeit audit (direct serial-only resolution via `contract.unitBySerialHash` with bounded legacy bare-hash fallback for $\text{unitId} \le 14$ and mandatory domain separation for $\text{unitId} > 14$, or `(id, serial)` consistency check, and HMAC v2 domain separation; resilient architecture decouples Tiers 1-4 from DB, returning 200 with `sealStoreDegraded: true` on DB blips; artificial timing sleep removed in favor of sliding-window rate limit) | Optional `X-Tenant-Key` (Strict auth if provided) | `200 OK`, `400 Bad Request`, `401 Unauthorized`, `429 Rate Limited`, `502 RPC Failover` |
| `/api/pos/sell` | `POST` | Gasless relayer dispensing execution | Required `X-Tenant-Key` or Tenant Auth | `200 OK`, `400 Invalid Sig`, `403 Custody Mismatch`, `429 Quota Exceeded`, `503 Relayer Depleted` |
| `/api/pos/incident` | `POST` | Forensic telemetry logging | Required `X-Tenant-Key` | `200 OK`, `401 Unauthorized`, `429 Rate Limited` |
| `/api/pos/seal/reset`| `POST`| Administrative seal lockout reset | Manufacturer EIP-712 Signature | `200 OK`, `400 Invalid Nonce`, `403 Unauthorized`, `409 Replayed Signature` |
| `/api/units/issue-seal` | `POST` | CSPRNG Crockford Base32 physical seal issuance with strict EIP-712 manufacturer signature verification, single-use nonce replay defense, and composite `(chain_id, contract_address, unit_id)` storage | Genesis Manufacturer Only (EIP-712 `IssueSeal`) | `201 Created`, `400 Bad Request`, `403 Forbidden`, `404 Not Found`, `409 Conflict` |
| `/api/scan` | `POST` | Consumer verification telemetry | Rate-Limited Public | `200 OK`, `400 Bad Request`, `429 Rate Limited` |
| `/api/units` | `GET` | Cursor-paginated indexed unit projections | Public | `200 OK`, `500 Server Error` |

### 12.1 PharmaTree v3 Endpoints (`/api/v3/**` & Screens)

- **UI Routes**: `/pack` (continuous scanner packing, duplicate/wrong-lot/already-boxed alarms, SSCC-18 + QR box label print), `/ship` (authorized receiver selection + `shipBox`), `/receive` (`VERIFIED`/`SAMPLED`/`ACCEPT_ALL` receive session + EIP-712 `ReceiveBox`), `/box/[boxId]` (public box state resolver without member list), and `/pos` (`?v3=1` or `CONTRACT_VERSION=v3` per-unit dispensing).
- **Manufacturer & Shared Box APIs**: `POST/GET /api/v3/manufacturer/batches`, `GET /api/v3/batches`, `GET /api/v3/batches/[batchId]`, `POST /api/v3/manufacturer/batches/[batchId]/register-units` (chunks $\le 100$ + optional CSPRNG seal issuance), `POST /api/v3/manufacturer/batches/[batchId]/close`, `POST/GET /api/v3/boxes`, `POST /api/v3/boxes/[boxId]/add-units`, `POST /api/v3/boxes/[boxId]/remove-units`, `POST /api/v3/boxes/[boxId]/seal`, `POST /api/v3/boxes/[boxId]/ship`, `POST /api/v3/boxes/[boxId]/cancel-shipment`, `GET /api/v3/boxes/[boxId]` (uniform `404`, no member list).
- **Receiver, POS, QA & Units APIs**: `POST /api/v3/receive/sessions`, `POST /api/v3/receive/sessions/[sessionId]/scan`, `POST /api/v3/receive/sessions/[sessionId]/escalate`, `POST /api/v3/receive/sessions/[sessionId]/finish`, `POST /api/v3/pos/verify`, `POST /api/v3/pos/sell`, `GET /api/v3/pos/sale-status`, `GET /api/v3/operations/[idempotencyKey]`, `POST /api/v3/qa/{quarantine,release-quarantine,recall-batch,propose-clear-recall,cancel-clear-recall,reopen-batch}`, `POST /api/v3/units/issue-seal`, `GET /api/v3/units/[unitHash]/history`.
- **Dual-Version Routing & Rollback**: `CONTRACT_VERSION` defaults to `"v2"` pre-cutover; when `"v3"`, v2 mutating routes (`POST /api/pos/sell`, `POST /api/units/issue-seal`) enforce Upstash + rate-limit + tenant auth (`401`) before returning `410 V2_READ_ONLY`, while `/verify` and `/01/...` retain read-only v2 resolution. Reverting `CONTRACT_VERSION=v2` provides instant zero-migration rollback.

### Standard API Error Codes:
- `RATE_LIMITED`: Sliding-window query threshold exceeded.
- `UNAUTHORIZED_TENANT`: Invalid or absent `X-Tenant-Key`.
- `UNAUTHORIZED_TENANT_VENDOR`: Scanned vendor address does not belong to authorized tenant whitelist.
- `VENDOR_DAILY_QUOTA_EXCEEDED`: Daily gasless transaction allowance exhausted for specific vendor (governed by tenant tier quota: Starter/Standard 100 tx/day, Enterprise 1000 tx/day).
- `TENANT_QUOTA_EXCEEDED`: Tenant daily transaction allowance exhausted.
- `RELAYER_INSUFFICIENT_GAS`: Relayer balance dropped below circuit-breaker safety threshold (< 0.001 ETH).
- `REPLAYED_SIGNATURE`: Cryptographic challenge nonce already consumed in database.
- `LOCKED_REVIEW`: Tamper seal locked after 5 consecutive failed verification attempts.
- `IN_TRANSIT_PENDING_ACCEPTANCE`: Scanned unit has an initiated transfer awaiting recipient acceptance; dispensing is strictly blocked until custody transfer is accepted.
- `REJECTED_QUARANTINE`: Scanned unit is quarantined/rejected; dispensing is blocked until cleared by an authorized QA auditor.
- `ALREADY_SOLD`: Scanned unit is already marked Sold on-chain (terminal state).

---

## 13. Environment Configuration & Secrets Management

Committed example templates:
- Root / Backend: `.env.example`
- Frontend: `frontend/.env.example`

### Core Environment Variables:
```env
# Consensus & Smart Contracts (Sepolia)
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
NEXT_PUBLIC_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
SEPOLIA_CHAIN_ID=11155111
SEPOLIA_CONTRACT_ADDRESS=0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc
NEXT_PUBLIC_PHARMA_TREE_CONTRACT=0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc
TRUSTED_FORWARDER=0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c
NEXT_PUBLIC_DEPLOYMENT_BLOCK=12042702

# Gasless Relayer Hot Key (Unprivileged: 0 roles on PharmaTree)
RELAYER_PRIVATE_KEY=your_unprivileged_relayer_private_key
RELAYER_MIN_ETH=0.01

# Neon PostgreSQL Database & Fallback
# DATABASE_URL is primary for migrations and runtime; POSTGRES_URL serves as runtime fallback
DATABASE_URL=postgresql://user:password@endpoint.neon.tech/neondb?sslmode=require
POSTGRES_URL=postgresql://user:password@endpoint.neon.tech/neondb?sslmode=require
DATA_DIR=/tmp/pharmatree-data

# Cryptographic Pepper for Tamper Seal HMAC
SEAL_PEPPER=your-high-entropy-server-seal-pepper-secret

# Deployment & Environment Resolution
VERCEL_ENV=production              # production | preview | development
APP_ENV=production                 # production | staging | development | test
NEXT_PUBLIC_APP_ENV=production     # client-visible environment sync

### Platform-Injected Environment Variables (Provided automatically by Vercel; do not configure manually)
# VERCEL_GIT_COMMIT_SHA is injected by Vercel at build/runtime; exposed via /api/ready JSON and X-Deployment-Sha header
# NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA provides client-side fallback commit SHA

# Diagnostic Telemetry & Readiness Gate
READY_TOKEN=your-random-high-entropy-ready-token

# Security Policies, Anonymization & Operational Toggles
TRUSTED_PROXY=vercel               # vercel | cloudflare | disabled
CLIENT_IP_SECRET=your-random-ip-anonymization-salt
ALLOW_LEGACY_SEALS=false           # strict false in production; blocks legacy 4-digit PINs
RPC_STALL_TIMEOUT_MS=2000          # stall threshold before flagging degraded RPC

# Multi-Tenant POS Configuration (JSON dictionary of tenant profiles)
PHARMA_TENANTS_CONFIG='[{"id":"tenant-alpha","key":"secret_key_1","name":"Alpha Dispensary","tier":"standard","quotaPerMinute":60,"active":true}]'

# Distributed Rate Limiting (Upstash Redis / Vercel KV - Required in Production for fail-closed POS rate limiting)
# Either standard Upstash Redis or Vercel KV (provisioned via Vercel Dashboard / Marketplace) is supported:
UPSTASH_REDIS_REST_URL=https://your-upstash-redis-endpoint.upstash.io
UPSTASH_REDIS_REST_TOKEN=your_upstash_rest_token

# Vercel KV Auto-Provisioned Variables (Exact names from Vercel Project Environment Variables):
KV_REST_API_URL=https://your-upstash-redis-endpoint.upstash.io
KV_REST_API_TOKEN=your_upstash_rest_token
KV_REST_API_READ_ONLY_TOKEN=your_upstash_read_only_token
KV_URL=redis://default:token@endpoint.upstash.io:6379
REDIS_URL=redis://default:token@endpoint.upstash.io:6379

# PharmaTree v3 Routing & Encrypted POS Signer Vault (v2 default pre-cutover)
CONTRACT_VERSION=v2                # v2 (default, read-only cutover safe) | v3 (enforces v3 keys below)
NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT=0xbdD3260cA27e36A53B418B64a63F9DECE753bC92
SIGNER_ENCRYPTION_KEY=your-64-hex-char-aes-256-gcm-key-for-v3-pos-signers
V3_DEPLOYMENT_BLOCK=0              # Sepolia block number once PharmaTreeV3 is deployed
```

---

## 14. Local Development & Deployment Workflows

### Prerequisites
- **Node.js**: `>= 20.9.0 (LTS)` (Required by Next.js 16)
- **MetaMask**: Configured for Sepolia testnet

```bash
# Install all dependencies
cd backend && npm install && cd ../frontend && npm install && cd ..

# Compile smart contracts
npm run compile

# Run local Hardhat node
cd backend && npx hardhat node

# Deploy locally
cd backend && npx hardhat run scripts/deploy.ts --network localhost

# Start frontend dev server
npm run dev
```

### 14.3 Production Deployment Order & Zero-Downtime Rollback

To prevent data corruption, schema mismatches, and deployment outages, follow this five-stage deployment order:

```
[Stage 1: Neon Rehearsal] ──> [Stage 2: Vercel Deploy] ──> [Stage 3: Smoke Probe] ──> [Stage 4: Neon Migration 003]
         │                              │                           │
         └── (fails: abort)             └── (fails: rollback)       └── (fails: vercel rollback)
```

1. **Stage 1: Rehearse Migration on Isolated Neon Branch**:
   - Create ephemeral branch from production: `neonctl branches create --name rehearse-migration-003`
   - Run migrations against branch: `DATABASE_URL="$BRANCH_URL" npm run db:migrate`
   - Assert `schema_migrations` records 001, 002, 003.
   - Assert `\d units` confirms absence of `serial` column and unit row count is preserved.
2. **Stage 2: Deploy Application Commit to Production**:
   - Push verified commit to remote repository (`origin` `ayonm95/Pharma` and `public-repo` `ayonm95/pharmatree`). Vercel is connected to and deploys the public `ayonm95/pharmatree` repository.
   - Vercel builds Next.js application and deploys to production edge network.
3. **Stage 3: Automated Live Smoke Verification**:
   - Run `./scripts/smoke-prod.sh https://pharmatree.vercel.app "$READY_TOKEN" "<LIVE_SHA>"` (Last live verification: 2026-11-28 at `b13adb37`, see `evidence/smoke-2026-11-24b.txt`)
   - Assert `X-Deployment-Sha` and `commitSha` match `EXPECTED_SHA`, and report `pendingMigrations`.
   - Assert all 5 endpoint security checks return `PASS`. Upstash Redis rate limiting is active and operational in live production.
4. **Stage 4: Apply Migration 003 to Production Neon**:
   - Execute: `DATABASE_URL="$PROD_DATABASE_URL" npm run db:migrate -- --confirm-host`
   - Target host is logged (`[MIGRATE] Target database host: <host>`); safety guard enforces `--confirm-host` for non-local targets.
   - Idempotent runner executes `003_drop_serial_column_safe.sql` in an atomic transaction.
5. **Stage 5: Rollback Playbook**:
   - If smoke test fails: `vercel rollback` to immediately revert edge routing to previous deployment.
   - If database issue arises: Restore database using Neon Point-in-Time Restore (PITR) to timestamp immediately prior to migration execution, or restore from a fresh branch snapshot created immediately prior to Stage 4 (preventing catastrophic data loss of sales, single-use reset nonces, and lockout counters processed during earlier stages).

---

## 15. Automated Testing & Invariant Validation

The monorepo features **1,006 total automated tests** = **707 behavioural tests** (524 Vitest + 120 Hardhat + 63 Sepolia Oracle) + **283 markup checks** in `frontend/test/markup/`, augmented by real local v2/v3 integration harnesses, 40 Playwright E2E tests (`25` in `frontend/e2e/v3-browser-flows.spec.ts` + `15` in `frontend/e2e/tier1-web-verify-pos.spec.ts`), 14 Cloudflare monitor worker tests (`scripts/monitor-worker.test.mjs`), and automated security negative controls:
- **PR Deterministic Suite**: **927 tests** (120 Hardhat smart contract & invariant tests [93 v2 + 27 v3] + 807 Vitest [524 behavioural tests + 283 markup checks] across 45 test files; 797 passing + 10 skipped without local DB, 807 in CI with `postgres:16`).
- **Nightly Sepolia Oracle Suite**: **63 tests** (Vitest live Sepolia oracle suite + 195 empirical assertions via `challenger2-sepolia-oracle.ts` + `reconcile-v3-db-chain.ts`).
- **PharmaTree v3 Verification Artifacts (`evidence/v3-*.txt`)**:
  - Bytecode size (`evidence/v3-contract-size.txt`): `PharmaTreeV3` creation `19,341` bytes, runtime `17,477` bytes (`24,576` EIP-170 limit; `7,099` bytes headroom).
  - Gas (`evidence/v3-contract-gas.txt`): `registerUnits(100) = 2,375,255` gas (< 3M), `receiveBox(10) = 99,737` vs `receiveBox(100) = 99,737` (`0.0000%` difference), `sellUnit = 49,237` gas (< 120k); 26 unit + attack tests passing.
  - Coverage (`evidence/v3-contract-coverage.txt`): `PharmaTreeV3.sol` `99.17%` Stmts, `91.32%` Branch, `96.88%` Funcs, `99.7%` Lines; overall contracts `98.51%` Stmts, `98.9%` Lines (`120 passing` Hardhat tests).
  - Differential fuzzing (`evidence/v3-contract-fuzz.txt`): `20,000` sequences $\times$ `40` steps (`800,000` steps; `253,238` succeeded, `546,762` reverted, `976.67s`) matching `PharmaTreeV3Model.ts` and Invariants 1–9.
  - Mutation proof (`evidence/v3-contract-mutation.txt`): `10/10` required contract mutations caught (`0` survived).
  - Security negative controls (`evidence/v3-security-negatives.txt`): `scripts/check-security-negatives.sh` passes Slither, Gitleaks canary, Semgrep, and `scan-client-bundle.sh` (`SEAL_PEPPER`, `SIGNER_ENCRYPTION_KEY`) negative controls; `14/14` `monitor-worker.test.mjs` tests pass.
- **Real Local Integration Harnesses**: Automated end-to-end runners (`npm run test:integration` for v2; `npm --prefix backend run test:integration:v3` for v3) orchestrating local Hardhat node + Postgres + Next.js server.
- **External Uptime Monitoring**: Standalone dual-probe monitoring script (`scripts/monitor-uptime.py`) and scheduled GitHub Action (`.github/workflows/uptime-monitor.yml`, cron `*/5 * * * *`) probing `/api/ready` (with 5s cold-start retry) and `POST /api/pos/sell` with body `{}` asserting HTTP 401 UNAUTHORIZED (`MISSING_TENANT_KEY`). Because GitHub Actions cron experienced a 98.8% drop rate over 6 days (21 observed runs vs. ~1,728 expected), `scripts/monitor-worker.mjs` (`14/14` `node --test` cases passing across v2 & v3 probes) and root `wrangler.toml` (`crons = ["*/5 * * * *"]`) are committed in-repo and pending operator deployment to Cloudflare Workers (`uptime-monitor.yml` remains at `*/5 * * * *` until Cloudflare deployment is verified live).
- **Vercel Cloud Deployment Configuration**: Vercel operates using native zero-config Next.js framework detection (proven green in `801ae8d`). Vercel is connected to and deploys the public `ayonm95/pharmatree` repository. Build filtering can be optionally configured directly via the Vercel Project Settings Dashboard (Git -> Ignored Build Step) rather than in-repo config. An optional reference script is provided in `scripts/vercel-ignore.sh`.
- **Full Automated Suite**: **990 tests** = 707 behavioural tests + 283 markup checks (100% green in CI).

```bash
# Run all smart contract, invariant, and GS1 tests (120 Hardhat tests: 93 v2 + 27 v3)
npm test

# Run frontend deterministic PR test suite (820 tests across 47 test files; 524 behavioural + 283 markup checks in frontend/test/markup/)
npm run test:frontend

# Run full PR deterministic test suite across both packages (927 tests = 120 Hardhat + 807 Vitest; 100% green in CI)
npm run test:all

# Run real local end-to-end integration test harnesses (v2 & v3: Live EVM + Live Next.js HTTP)
npm run test:integration
npm --prefix backend run test:integration:v3

# Run nightly Sepolia oracle suite (63 tests; 1,006 total automated tests = 707 behavioural + 283 markup)
cd frontend && RUN_ORACLE_TESTS=true npx vitest run test/adversarialSepoliaOracleChallenger2.test.ts

# Run external uptime monitor probe against live production
python3 scripts/monitor-uptime.py https://pharmatree.vercel.app

# Run Gate 3 real headless Chrome browser CLS, Axe & Lighthouse verification
npm run test:gate3

# Run linter and type-checking
npm run lint

# Run production Next.js 16.4.6 Turbopack build (16/16 static pages, 20 routes)
npm run build
```

### 15.1 Test Suite Inventory & Mocking Audit (Mocked vs. Live EVM)

| File / Test Suite | Framework | Contract Interaction | Server / Network Context | Database Store | Mocking Level |
|---|---|---|---|---|---|
| `backend/test/PharmaTree.test.ts` | Mocha / Hardhat | **LIVE EVM** (in-process Hardhat) | In-process contract calls | N/A | **Live EVM** |
| `backend/test/PosInvariants.test.ts` | Mocha / Hardhat | **LIVE EVM** (in-process Hardhat) | In-process contract calls | N/A | **Live EVM** |
| `backend/test/AtomicSellRace.test.ts` | Mocha / Hardhat | **LIVE EVM** (mempool control) | In-process contract calls | N/A | **Live EVM** |
| `backend/test/Eip712Forwarder.test.ts` | Mocha / Hardhat | **LIVE EVM** (in-process Hardhat) | In-process contract calls | N/A | **Live EVM** |
| `backend/test/Gs1AndSeals.test.ts` | Mocha / Hardhat | Pure crypto / ethers | In-process logic calls | In-memory | **Pure Unit** |
| `frontend/test/newUnitGs1Flow.test.ts` | Vitest | **MOCKED** (`vi.mock` PharmaTree) | In-process handler invocation | Mocked / in-memory | **Mocked Contract Integration** |
| `frontend/test/tierEvaluator.test.ts` | Vitest | None (plain objects) | In-process pure function | None | **Pure Unit** |
| `frontend/test/adversarialRemediationVerification.test.ts` | Vitest | **MOCKED** (`vi.mock`) | In-process handler invocation | In-memory fallback | **Mocked Contract + Route Handler** |
| `frontend/test/sealIssuancePipeline.test.ts` | Vitest | **MOCKED** (`vi.mock`) | In-process handler invocation | In-memory fallback | **Mocked Contract + Route Handler** |
| `frontend/test/cutoffHardening.test.ts` | Vitest | None | In-process config asserts | None | **Pure Unit** |
| `frontend/test/adversarialSepoliaOracleChallenger2.test.ts` | Vitest | **MOCKED** (PR) / Live Sepolia (Nightly) | In-process handler invocation | In-memory fallback | **Mocked Contract / Nightly Live** |
| **`backend/scripts/run-real-integration-test.ts`** | **Automated Harness** | **LIVE EVM** (`127.0.0.1:8545`) | **REAL HTTP SERVER** (`127.0.0.1:3001`) | PostgreSQL (CI service container postgres:16; local Docker / Postgres when DATABASE_URL configured; ephemeral disk fallback only if unconfigured) | **100% UNMOCKED LIVE INTEGRATION** |

### 15.2 Real End-to-End Integration Test Harness (`npm run test:integration`)

To bridge the gap between in-process contract unit tests and mocked API route tests, the repository includes an automated, self-contained live integration test runner:
```bash
npm run test:integration
```

**Lifecycle & Verification Steps**:
1. **Hardhat Node Daemon**: Spawns an isolated local EVM node at `http://127.0.0.1:8545` (Chain ID 31337) with automining.
2. **Contract Deployment (`deploy-local.ts`)**: Deploys `PharmaTreeForwarder` and `PharmaTree` onto the live local chain; grants `MANUFACTURER_ROLE` to Hardhat Account #1 (`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`).
3. **Next.js Server Daemon**: Boots Next.js on dedicated port 3001 (`http://127.0.0.1:3001`) with live RPC bound to `127.0.0.1:8545`, dynamic local chain ID `31337`, and authenticated tenant context.
4. **Health Readiness Polling**: Polls `/api/health` until HTTP 200, verifying that Next.js has established active JSON-RPC connectivity and queried `unitCounter()` from the live smart contract.
5. **Live Verification Flow**:
   - **On-Chain Unit Creation**: Mints root unit via manufacturer wallet (`createRootUnit`) with PT1 domain-separated `serialHash`; asserts on-chain `unitBySerialHash === 1`.
   - **EIP-712 Seal Issuance**: Signs EIP-712 typed data `IssueSeal` with manufacturer private key; dispatches HTTP `POST /api/units/issue-seal`; asserts HTTP 201/200, valid 12-char Crockford secret, server-side HMAC verifier, and 409 Conflict rejection upon signature replay.
   - **Canonical GS1 Digital Link**: Queries `GET /01/{gtin}/10/{lot}/21/{serial}` with `redirect: "manual"`; asserts HTTP 307 redirect to `/verify?unitId=1...`; asserts HTTP 404 on tampered serial.
   - **5-Tier POS Verification**: Queries `POST /api/pos/verify` pre-scratch (`tamperSealStatus: "unverified"`, Tier 1 authentic); queries with `scratchSecret` (`tamperSealStatus: "verified"`, Tier 5 authentic); queries second time and asserts `tamperSealStatus: "consumed"`.
   - **Consumer UI Verification**: Queries `GET /verify?unitId=1...`; asserts HTTP 200 and SSR page markup.
6. **Graceful Teardown**: Intercepts `finally` block and signals (`SIGTERM`, `SIGINT`, `uncaughtException`), terminating child process groups and verifying network ports 8545 and 3001 are immediately released with zero orphans.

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

### Statement Coverage (`evidence/v3-contract-coverage.txt`):
```text
--------------------------|----------|----------|----------|----------|----------------|
File                      |  % Stmts | % Branch |  % Funcs |  % Lines |Uncovered Lines |
--------------------------|----------|----------|----------|----------|----------------|
 contracts/               |    98.51 |    85.14 |    93.33 |     98.9 |                |
  PharmaTree.sol          |    97.55 |     79.3 |    90.48 |    97.67 |... 601,617,637 |
  PharmaTreeForwarder.sol |      100 |      100 |      100 |      100 |                |
  PharmaTreeV3.sol        |    99.17 |    91.32 |    96.88 |     99.7 |            224 |
--------------------------|----------|----------|----------|----------|----------------|
```

### 15.3 Gate 3 Real Browser CLS, Axe & Lighthouse Verification Runner (`npm run test:gate3`)

To guarantee genuine production-grade UI performance and zero-drift accessibility compliance, the repository includes an automated live Playwright Chromium (`159.0.8154.6`) verification runner (`scripts/verify-gate3-browser.mjs`):
1. **Production Server Lifecycle**: Automatically boots the local Next.js production build (`http://127.0.0.1:3000`) and polls health readiness before initiating audits.
2. **Playwright Chromium Automation**: Launches Playwright Chromium (`159.0.8154.6`) and navigates across all core routes:
   - Dashboard Overview (`/`)
   - Point of Sale Kiosk (`/pos`)
   - Admin Roles & Permissions (`/admin`)
   - Inventory Management (`/inventory`)
   - Consumer Unit Verification (`/verify`)
   - Negative Control Route (`/analytics` 404 handler)
3. **Real Cumulative Layout Shift (CLS)**: Evaluates layout stability via real in-page `PerformanceObserver`:
   - Initial Load CLS: Monitored on page load across all routes. Maximum recorded load CLS is **0.000653** (measured on `/verify`), well below the strict **0.10** threshold.
   - Interactive POS Inspection CLS: Simulates pharmacist workflow by clicking the "Inspect" button on Unit #1, observing skeleton-to-content layout transitions. Verified post-interaction non-input CLS is **0.000083**, well within the strict **0.014** threshold.
4. **Axe-Core Accessibility Audit**: Injects and evaluates `axe-core` across every route. Verified: **0 critical and 0 serious Axe accessibility violations** across the entire application.
5. **Lighthouse CLI Audits**: Executes Lighthouse CLI capturing Core Web Vitals, Performance, Accessibility, Best Practices, and SEO. Verified: Accessibility scores between **95 and 100** across all valid routes.
6. **Verbatim Evidence Output**: Full test run transcripts, shift detail arrays, violation breakdowns, and Lighthouse metrics are emitted to `evidence/e-gate3-metrics-2026-11-24.txt` and `evidence/gate3-report-2026-11-24b.json`.

### 15.4 Automated CI Security Scanners & Triage Gatekeepers

To ensure rigorous defense-in-depth and prevent silent security regressions, the CI pipeline enforces automated security scanners and gatekeepers before code can merge:

1. **Slither Static Analysis & AST Fingerprint Triage**:
   - Analyzes all Solidity smart contracts across 102 vulnerability detectors.
   - All 7 Medium findings are triaged using exact 64-character lowercase hex SHA-256 AST fingerprints in `backend/slither-triage.json` and enforced by `scripts/check-slither-triage.py`.
   - Each entry contains technical state-machine justifications explaining why the finding is acceptable (e.g. constant string hashes, internal library helpers). Any modification to the AST invalidates the fingerprint and fails CI.

2. **Gitleaks CI Secret Scanning & Canary Positive Control**:
   - Executes Gitleaks secret detection across all commits in git history.
   - Includes an active canary test step in `.github/workflows/ci.yml`: plants synthetic canary credentials dynamically (`AKIAIOSFODNN7EXAMPLE`, `7K9M2P4V6X8Y`), asserts non-zero exit code as a positive control confirming detection capability, restores pristine repository state, and then runs clean full-history scan.

3. **Semgrep SAST Scanning**:
   - Scans JavaScript/TypeScript codebases with security rule sets for Next.js and Node.js.
   - Custom triage policies in `scripts/check-semgrep-triage.py` ensure 0 untriaged findings.

4. **Fail-Closed CI Aggregator Gate (`ci-gate`)**:
   - Status check aggregator job running `if: always()` in GitHub Actions.
   - Explicitly checks results of all 7 upstream jobs (`security-gitleaks`, `security-semgrep`, `security-slither`, `test-contracts`, `test-frontend`, `test-postgres`, `gate3`; `8` total CI jobs including `ci-gate`).
   - Fails closed if any job failed or was skipped/cancelled, guaranteeing no code reaches `main` without 100% green security verification.

5. **Plaintext Serial Elimination & Cutoff Hardening**:
   - Enforces database schema without unhashed packaging serials (serial column dropped via versioned migration `database/migrations/003_drop_serial_column_safe.sql` executed on production Neon DB with zero data loss across 14 units).
   - Test fixtures isolated in `frontend/test/fixtures/` outside production build bundle.
   - Server-only cutoff configuration (`frontend/src/lib/server/cutoffConfig.ts` & `backend/deployments/sepolia.json`) with runtime boot assertion `cutoff <= 14`.

---

## 16. Comprehensive Threat Model Matrix

| Threat Vector | Severity | Attack Scenario | Implemented Defense Mechanism |
| :--- | :---: | :--- | :--- |
| **Hot Relayer Compromise** | Critical | Attacker extracts `RELAYER_PRIVATE_KEY` | **Zero Roles**: Relayer holds 0 contract roles. Cannot mint, alter roles, or sell third-party stock without signed EIP-712 forward requests. |
| **Double-Dispensing Replay** | High | Photocopied QR sticker on counterfeit carton | **On-Chain Lifecycle & Tier 5**: Status locks to `Status.Sold`. Subsequent dispense attempts revert. Scratched tamper seal exposes reuse. |
| **Custody Diversion & Theft** | High | Diverted inventory sold outside authorized channel | **Mutual Handshake & Dispenser RBAC**: POS validates `unit.currentOwner == vendorAddress` and requires `DISPENSER_ROLE`. Unprivileged handlers cannot dispense. |
| **Sequential ID Scanning & Cloning** | High | Attacker guesses unsold IDs (1..N) to print fake stickers | **Unguessable Serials (`serialHash`)**: New mints require non-zero serial. Tested via off-chain `keccak256`. Missing/wrong serial returns uniform 404. |
| **Compromised Insider Privileges** | High | Rogue distributor or pharmacy actor sells stolen/counterfeit stock | **Administrative Revocation**: Admins can immediately revoke `HANDLER_ROLE` or `DISPENSER_ROLE`, freezing all on-chain operations on the target's inventory. |
| **Plaintext Serial Exposure (`THREAT-SERIAL-LEAK`)** | High | Cleartext serial numbers exposed via DB dumps, client bundles, or unauthenticated API endpoints, allowing counterfeiters to forge physical packaging barcodes | **Zero Cleartext Serials**: Dropped `serial` column in Neon DB schema; relocated `demo-fixtures.json` to `test/fixtures/`; masked `/api/units` with `[PROTECTED]`; enforced domain-separated `keccak256(abi.encode("PT1", gtin, lot, serial))` on-chain. |
| **Build-Time Cutoff Tampering (`THREAT-CUTOFF-TAMPER`)** | High | Attacker overrides client-side build variables to bypass PT1 domain separation and mint units under bare-hash legacy scheme | **Server-Only Cutoff Hardening**: Dynamic legacy cutoff sourced strictly from `backend/deployments/sepolia.json` (`legacyBareHashMaxUnitId: 14`) via `cutoffConfig.ts` with hard boot assertion `cutoff <= 14`. Re-reads `unitCounter()` dynamically. |
| **Contaminated Stock Reclamation** | Medium | Sender un-rejects recalled or rejected shipment | **QA Quarantine Gate**: Sender cannot self-reclaim. Only authorized `QA_ROLE` can call `clearRejected(id, evidenceHash)` with immutable event trail. |
| **Phishing / Lookalike Domains**| Medium | Counterfeiter prints QR pointing to fake verify domain | **Direct POS App Ingestion & DNSSEC**: POS scanners bypass QR hostnames to query pre-configured APIs. Web portal secured via DNSSEC and TLS. |
| **Gasless Relayer DoS** | Medium | Malicious client exhausts relayer native gas | **Tiered Daily Quotas**: Strict per-tenant and per-IP sub-limits, Upstash sliding-window rate limit, IPv6 /64 bucketing, and 0.001 ETH balance circuit breaker. |
| **Silent Scanner Green Bypass (`THREAT-SCANNER-BYPASS`)** | Medium | CI security scanners misconfigured or silently exit 0 when rules are disabled or path-filtered, hiding active secrets or vulnerabilities | **Canary Positive Control & AST Hash Triage**: Gitleaks canary test plants synthetic secrets and verifies non-zero exit before scanning; Slither enforces exact 64-char hex SHA-256 AST fingerprints; fail-closed `ci-gate` aggregator enforces all 7 upstream jobs succeed. |
| **Lockout Reset Signature Replay** | Low | Replay of manufacturer unlock signature in 10m window | **Atomic Single-Use Nonces**: Challenges bind `(unitId, RESET_SEAL, nonce, timestamp)`. Nonces consumed in `used_reset_nonces`. |
| **Physical Pill Substitution** | Inherent | Counterfeiter opens authentic box, swaps pills, reseals | **Scratch-Off Tamper Seals**: Concealed 12-char Crockford secret destroyed upon initial unboxing; cannot be reconstructed once scratched. |
| **v3 Photo of Box QR** | High | Adversary photographs outer box QR to claim delivery or spoof receipt | **Named Receiver + EIP-712 `ReceiveBox`**: Single-use `receiveNonce`, `deadline`, `intendedReceiver` ECDSA check; `/box/[boxId]` displays `Received` and never leaks members. |
| **v3 Swapped Unit in Shipped Box** | High | Adversary swaps unit inside shipped carton in transit | **Verified Receive + Exceptions**: Scans every unit against `v3_box_members`; rejects foreign scans (`NON_MEMBER_SWAPPED_UNIT`) and quarantines missing units (`ExceptionsReported`). |
| **v3 Extra Units Beyond Declared Batch** | High | Rogue manufacturer mints extra unmanifested units | **Batch Conservation Cap**: `declaredCount` cap, `closeBatch`, `QA_ROLE`-only `reopenBatch`, and on-chain counters `registeredCount = activeCount + soldCount + quarantinedCount`. |
| **v3 Replayed Receipt Signature** | Medium | Replay of prior `ReceiveBox` EIP-712 signature after re-ship | **Monotonic `receiveNonce` + State Check**: `receiveNonce` increments on every receipt, paired with `deadline` and `BoxStatus.Shipped` guard. |

---

## 17. Physical Reality Gap & Known Limitations

1. **"Garbage In, Garbage Out"**: The blockchain ledger guarantees that once data is recorded, it cannot be altered. It cannot independently perform chemical spectrometry on physical pills; initial data fidelity relies on certified manufacturer credentials and Good Manufacturing Practice (GMP) compliance audits.
2. **Loose Tablets / Fractional Dispensing Scope (v3)**: In PharmaTree v3, the smallest coded pack that can be printed and scratch-sealed is the tracked `Unit` (bottle, strip, or carton). Loose individual tablets are out of scope (optional nullable off-chain `remaining_count` on an opened pack, with zero child records).
3. **Testnet Finality & Cutover Status**: PharmaTreeV3 (`0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`) is the active Sepolia contract (deployed and verified 2026-12-10); v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) is legacy read-only. The Sepolia DISPENSER_ROLE grant and live proof are done (transcript `evidence/v3-sepolia-live-2026-12-10.txt`). Cutover is still pending Safe Signer 1 `swapOwner` and physical label scan verification (`SPEC §8.2`). Transaction confirmations require ~12 seconds.
4. **Public Ledger Data Exposure**: On-chain transfer events are publicly inspectable on Sepolia. Use pseudonymous addresses with zero prices or patient PII on-chain; enterprise deployments may layer zero-knowledge proofs (e.g. zk-SNARKs) to conceal commercial volumes.

---

## 18. Author & License Notice

Copyright (c) 2026 Ayon Moitra. All Rights Reserved.

This software, its smart contracts, backend services, and documentation are proprietary commercial property. See [LICENSE](LICENSE) for full licensing terms.
