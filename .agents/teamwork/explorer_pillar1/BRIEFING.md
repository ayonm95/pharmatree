# BRIEFING — 2026-11-04T07:18:00Z

## Mission
Conduct an exhaustive smart contract and cryptographic security audit (Pillar 1) covering PharmaTree.sol, PharmaTreeForwarder.sol, interfaces, tests, and off-chain seal verification (sealVerifier.ts, db.ts).

## 🔒 My Identity
- Archetype: explorer
- Roles: Smart Contract & Cryptographic Security Explorer
- Working directory: /Users/ayon/Downloads/all projects/pharma-monorepo/.agents/teamwork/explorer_pillar1
- Original parent: 3b1492f8-9721-4dc8-89bc-af7190cc205c
- Milestone: Pillar 1 Smart Contract & Cryptography Audit

## 🔒 Key Constraints
- Read-only investigation — do NOT implement
- Exhaustive code-level audit with line numbers and root causes
- Concrete remediation diffs / code snippets for all findings
- 5-component handoff report in handoff.md
- Comprehensive report in report.md

## Current Parent
- Conversation ID: 3b1492f8-9721-4dc8-89bc-af7190cc205c
- Updated: 2026-11-04T07:18:00Z

## Investigation State
- **Explored paths**:
  - `backend/contracts/PharmaTree.sol`
  - `backend/contracts/PharmaTreeForwarder.sol`
  - `backend/test/` (PharmaTree.test.ts, Eip712Forwarder.test.ts, AtomicSellRace.test.ts, PosInvariants.test.ts, Gs1AndSeals.test.ts)
  - `frontend/src/lib/sealVerifier.ts`
  - `frontend/src/lib/db.ts`
  - `frontend/src/lib/serial.ts`
  - `frontend/src/lib/gs1.ts`
  - `frontend/src/app/api/pos/verify/route.ts`
  - `frontend/src/app/api/pos/seal/reset/route.ts`
- **Key findings**:
  1. Critical: Revoked current owner can permanently block / grief administrative custody reassignment by calling `cancelTransfer` during reassignment handshake.
  2. High: Missing role check in `createChildUnitsBatch` enables revoked entities to fragment parent units into 25 child units and evade custody reassignment.
  3. High: Missing check for recall and expiry in `createChildUnitsBatch` allows packing new children from recalled or expired parent inventory.
  4. High: Unrestricted OZ `grantRole` enables bypass of 2-step admin transfer and allows assigning physical custody to accounts holding `DEFAULT_ADMIN_ROLE`.
  5. High: If QA or Admin holds `MANUFACTURER_ROLE`, they are blocked from recalling batches created by other manufacturers due to if-else logic order.
  6. High: Race condition in client-scoped exponential backoff (`client_seal_locks`) permits parallel brute-force guessing without lockout.
  7. Medium: Database `seal_secrets` uses single `unit_id` primary key, causing multi-deployment / multi-contract seal overwrites.
  8. Medium: Fallback administrative reset signature challenge lacks chain ID and contract address, allowing cross-chain signature replay.
  9. Medium: `normalizeSerial` does not normalize Crockford homoglyphs (`I, L -> 1`, `O -> 0`) and `generateClientSerial` has insecure `Math.random()` fallback.
  10. Medium: Legacy `initiatePartialTransfer` uses `abi.encodePacked` with `block.timestamp`, breaking GS1 domain-separated verification.
  11. Low/Info: Unbounded `children` array and non-paginated `getChildren` leads to EVM gas exhaustion and RPC timeouts.
  12. Low/Info: `Unit` struct layout uses 9 storage slots; reordering and packing can save 2 slots (~44k gas per unit, >1.1M gas per batch).
  13. Low/Info: Absence of `Pausable` / emergency circuit breaker in `PharmaTree.sol`.
  14. Low/Info: Fallback hardcoded `SEAL_PEPPER` in `sealVerifier.ts`.
- **Unexplored areas**: None for Pillar 1. Investigation complete.

## Key Decisions Made
- Fully documented all 14 findings with exact root cause analysis, PoC workflows, and actionable remediation diffs.
- Ready to produce `report.md` and `handoff.md`.

## Artifact Index
- DISPATCH.md — record of initial dispatch message
- BRIEFING.md — persistent working memory
- progress.md — liveness heartbeat
- report.md — comprehensive Pillar 1 audit report
- handoff.md — 5-component self-contained handoff report
