# Security Policy — PharmaTree

## 1. Overview & Trust Assumptions

PharmaTree is an enterprise-grade pharmaceutical supply-chain tracking and anti-counterfeiting platform deployed on the **Ethereum Sepolia testnet**. The architecture implements a hybrid trust model:

```
[ Decentralized Trust Layer: Ethereum Sepolia ]
   ├── PharmaTree.sol (v2 Live Read-Only at 0x3f8E...07Cc): Legacy unit registry & ΣQ conservation
   ├── PharmaTreeV3.sol (v3 Unit-and-Box, Verified Local/CI; Pending Cutover):
   │     1-slot unit records, O(1) box custody transfer, per-batch count conservation,
   │     AccessControlDefaultAdminRules (3-day Safe timelock), QA_ROLE quarantine/recall
   └── PharmaTreeForwarder.sol: ERC-2771 trusted forwarder for EIP-712 meta-transactions

[ High-Performance Edge Layer: Vercel & Neon PostgreSQL ]
   ├── Relayer Service: Gasless transaction sponsorship with zero smart contract roles
   ├── Neon Database: Tenant API key hashes, seal verifiers (v2 HMAC), v3 projections,
   │                  v3_box_members partial unique index, v3_operations locks, and AES-256-GCM
   │                  encrypted v3_pos_signers (never plain .env private keys)
   ├── Upstash Redis: Distributed sliding-window rate limiting (fail-closed in production)
   └── 5-Tier Verification Engine: Pure evaluation of on-chain state (v2 + v3 effectiveOwner)
```

### Trust Boundary Division:
1. **Ethereum Consensus Layer (SSOT)**:
   - Enforces role-based access control (Admin, Certified Manufacturer, Handler/Pharmacy).
   - Guarantees strict non-repudiation and mass quantity conservation across splits and retail sales.
   - Decoupled hot relayer (`0x335684Cfb813f673fed3f2bb87BF2778D4E96A72`) holds **zero smart contract roles**. A complete compromise of the relayer key cannot forge units, mint tokens, change roles, or sell third-party inventory.
2. **Database & Edge Layer**:
   - Stores durable tenant daily quotas (`tenant_daily_quotas`) to protect the relayer from gas-exhaustion denial of service.
   - Records single-use cryptographic reset nonces (`used_reset_nonces`) to prevent replay attacks during seal lockout clearance.
   - Stores HMAC-SHA256 verifiers for scratch-off physical tamper seals (Tier 5), widened cleanly to `VARCHAR(128)` in migration `004_pharmatree_v3_schema.sql` for 66-char `0x` `unitHash` keys.
   - Enforces Invariant 1 in Postgres via partial unique index `idx_v3_one_active_box_per_unit` on `v3_box_members` and serializes conflicting operations in `v3_operations` (`idx_v3_one_inflight_op_per_target`).
   - Managed POS receiver/dispenser keys (`v3_pos_signers`) are stored encrypted with AES-256-GCM (`SIGNER_ENCRYPTION_KEY`)—never in plain `.env` files—with daily transaction caps and append-only `v3_signer_audit_log`.
3. **Physical & Client Boundary**:
   - The platform uses dual-layer packaging authentication: an external GS1 DataMatrix / QR code (plus GS1 SSCC-18 on v3 boxes mapped to random 128-bit `boxId`) for supply-chain custody tracking, combined with a physical, scratch-off Crockford Base32 tamper-evident seal (Tier 5) to protect against visual QR photo-cloning.
   - Public box resolvers (`/api/v3/boxes/[boxId]`, `/box/[boxId]`) expose only box state and member count—never the member unit list—and return uniform `404` responses on unknown IDs.

---

## 2. Threat Model Matrix & Defense Architecture

| Threat Vector | Severity | Attack Mechanism | Implemented Defense Mechanism |
| :--- | :---: | :--- | :--- |
| **Hot Relayer Compromise** | Critical | Attacker extracts server `RELAYER_PRIVATE_KEY`. | **Role Decoupling**: Relayer address holds 0 contract roles. Can only submit EIP-712 meta-transactions bearing valid cryptographic signatures from authorized unit owners. |
| **Double-Dispensing / Replay** | High | Counterfeiter photocopies a legitimate packaging QR. | **On-Chain Lifecycle & Tier 5 Seal**: Once sold, unit enters terminal `Status.Sold`. Attempting to dispense again triggers on-chain transaction revert. Repeat consumer scans prompt tamper-seal verification. |
| **Custody Diversion / Theft** | High | Stolen or competitor inventory scanned at checkout. | **Handshake Verification (Tier 3)**: POS scanner validates `unit.currentOwner == vendorAddress`. Incoming shipments (`Status.PendingTransfer`) are recognized only when `unit.pendingReceiver == vendorAddress`. |
| **Sequential ID Scanning** | Medium | Attacker scans monotonic `unitId` (1..N) to find unsold units. | **GS1 Unguessable Serials & Tier 5**: Packaging incorporates GS1 Digital Link standard with 128-bit unguessable serials AI(21) and physical scratch-off HMAC secrets. |
| **Phishing / Lookalike Domains** | Medium | Counterfeiter prints QR pointing to fake verification domain. | **Direct POS App Ingestion & DNSSEC**: Production POS terminals query pre-configured API endpoints directly, ignoring QR hostnames. Public portal protected by TLS, DNSSEC, and domain pinning. |
| **Relayer Gas Starvation (DoS)** | Medium | Malicious visitor spams state-changing dispense API. | **Multi-Tenant Daily Quotas & Rate Limits**: Tiered quotas (Demo: 10 tx/day partitioned per-IP; Enterprise: 1,000 tx/day), Upstash sliding-window rate limit, and 0.001 ETH balance circuit-breaker. |
| **Seal Lockout Replay** | Low | Replay of manufacturer unlock signature within expiry window. | **Atomic Nonce Invalidation**: Unlock challenge binds `(unitId, RESET_SEAL, nonce, timestamp)` and records single-use nonces in Neon table `used_reset_nonces`. |
| **Physical Pill Substitution** | Inherent | Malicious actor opens genuine box, substitutes chalk, reseals. | **Scratch-Off Tamper Seals**: High-entropy 12-char Crockford Base32 secret destroyed on unboxing; cannot be recovered once scratched. |

---

## 2.1 PharmaTree v3 Attack & Defence Matrix (§3.6 & §5E)

| Attack Vector | Implemented Defence Mechanism (`PharmaTreeV3` + API + DB) |
| :--- | :--- |
| **Photo of the box QR** | Named `intendedReceiver` + EIP-712 `ReceiveBox` signature (`ECDSA.recover`); single-use `receiveNonce`; public `/box/[boxId]` displays `Received` state and never leaks box members. |
| **Photocopied unit QR on a fake** | Concealed Tier 5 Crockford Base32 scratch seal, first-sale-wins (`UnitStatus.Sold` terminal state), and explicit consumer warning if unit is already `Sold`. |
| **Swapped unit inside a shipped box** | `VERIFIED` receive mode (default) scans every unit, rejects foreign units (`NON_MEMBER_SWAPPED_UNIT` incident), quarantines missing members via `ExceptionsReported`, paired with physical case tamper tape. |
| **Manufacturer registers extra units** | Enforced `declaredCount` ceiling, `closeBatch`, `QA_ROLE`-only `reopenBatch`, and public on-chain batch counters (`registeredCount = activeCount + soldCount + quarantinedCount`). |
| **Selling a unit you do not own** | `effectiveOwner(unitHash) == _msgSender()` and `DISPENSER_ROLE` check on `sellUnit` reverts with `NotEffectiveOwner` / `UnauthorizedCaller`. |
| **Double sale race** | Terminal `UnitStatus.Sold` on-chain, Postgres partial unique index `idx_v3_one_inflight_op_per_target`, `v3_operations` `FOR UPDATE` locking, and mandatory `Idempotency-Key`. |
| **Replayed receipt signature** | Monotonically incremented `box.receiveNonce`, `block.timestamp <= deadline` check, and `BoxStatus.Shipped` state check. |
| **Guessing box or unit IDs** | CSPRNG 128-bit `boxId` and $\ge 100$-bit Crockford Base32 unit serials (`PT1` hashed); uniform `404` (`Cache-Control: no-store`) across `/api/v3/boxes/[boxId]` and `/api/v3/pos/verify`. |
| **Recalled lot sold or shipped** | `BatchIsRecalled` checked on `addUnits`, `shipBox`, `receiveBox`, and `sellUnit` until `QA_ROLE` calls `proposeClearRecall` (1-day delay) and Safe (`DEFAULT_ADMIN_ROLE`) confirms `clearRecall`. |
| **Wrong receiver named** | Sender executes `cancelShipment` while `BoxStatus.Shipped` to restore `preShipStatus` (`Sealed` or `Received`) before receipt. |
| **Selling from non-received box or quarantined unit** | `sellUnit` rejects units inside `Open`, `Sealed`, or `Shipped` boxes (`InvalidBoxState`), rejects `Quarantined` units (`UnitNotActive`), and `addUnits` rejects non-`Open` boxes (`Shipped` freeze). |
| **Admin key compromise / timelock bypass** | `AccessControlDefaultAdminRules(3 days, safeAdmin)` enforces 2-step 3-day transfer and `changeDefaultAdminDelay` override enforces `newDelay >= 3 days`. |

---

## 3. Known Limitations & Prototype Scope

1. **Testnet Deployment**: Contract v2 (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`) is deployed on Ethereum Sepolia testnet; `PharmaTreeV3` is verified locally and in CI (`evidence/v3-contract-*.txt`) with live Sepolia deployment pending human-gated Safe Signer 1 `swapOwner` and cutover (`SPEC §8.2`). Transaction finality depends on testnet block times (~12 seconds).
2. **Loose Tablets / Fractional Dispensing**: In v3, the smallest coded pack that can be printed and scratch-sealed is the tracked `Unit`. Loose individual tablets cannot be tracked via child records (optional nullable `remaining_count` off-chain only).
3. **Accept-All Receive & Managed POS Signers**: `ACCEPT_ALL` receiving trusts the physical box seal and requires explicit per-partner allow-listing (`v3_partner_receive_policies`); `VERIFIED` mode remains the default. Managed POS signers (`v3_pos_signers`) are strictly an optional trust boundary for POS environments where individual pharmacist wallets are impractical, mitigated via AES-256-GCM encryption (`SIGNER_ENCRYPTION_KEY`), daily transaction caps, and `v3_signer_audit_log`.
4. **Garbage In, Garbage Out**: The blockchain immutably records what certified manufacturers submit. It cannot physically or chemically verify tablet composition; initial data fidelity relies on certified enterprise identity and regulatory GMP oversight.
5. **Relayer Private Key Storage**: In the current testnet environment, the unprivileged relayer key (`0` contract roles) is loaded from environment variables (`RELAYER_PRIVATE_KEY`). For production mainnet deployment, this should migrate to a Hardware Security Module (HSM) or cloud KMS (e.g., AWS KMS, HashiCorp Vault) with hardware enclave signing.

---

## 4. Reporting a Vulnerability

If you discover a security vulnerability or design gap in PharmaTree:

1. **Do Not File a Public GitHub Issue**.
2. **Email the Security Contact**: Send details, proof-of-concept steps, and affected contract or route references to:
   - Email: **ayonmoitra57@gmail.com** (or contact repository maintainers privately via GitHub Security Advisories).
3. **Response Timeline**:
   - Initial acknowledgement: within 24 hours.
   - Assessment and mitigation plan: within 72 hours.
   - Fix deployment: dependent on severity (critical issues within 24 hours).
