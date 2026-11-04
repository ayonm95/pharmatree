# Handoff Report: Pillar 1 Smart Contract & Cryptographic Security Audit

**Explorer**: Smart Contract & Cryptographic Security Explorer  
**Task ID / Pillar**: Pillar 1  
**Working Directory**: `/Users/ayon/Downloads/all projects/pharma-monorepo/.agents/teamwork/explorer_pillar1/`  
**Handoff Type**: Hard (Task Complete)  

---

## 1. Observation

Direct observations and evidence from code inspection and test execution:

1. **`backend/contracts/PharmaTree.sol:440-447`**:
   ```solidity
   function cancelTransfer(uint256 _id) external onlyCurrentOwner(_id) {
       require(units[_id].status == Status.PendingTransfer, "No transfer pending");

       units[_id].pendingReceiver = address(0);
       units[_id].status = Status.Active;

       emit TransferCancelled(_id, _msgSender());
   }
   ```
   `cancelTransfer` is guarded only by `onlyCurrentOwner(_id)`. It contains no check for `hasRole(MANUFACTURER_ROLE, _msgSender())` or `hasRole(HANDLER_ROLE, _msgSender())`, nor any check on whether `units[_id]` is undergoing administrative reassignment.

2. **`backend/contracts/PharmaTree.sol:525-527`**:
   ```solidity
   delete reassignmentProposals[_unitId];

   units[_unitId].pendingReceiver = proposal.newCustodian;
   units[_unitId].status = Status.PendingTransfer;
   ```
   In `executeReassignment`, `units[_unitId].currentOwner` remains unchanged (the revoked entity) while `status` is set to `PendingTransfer`.

3. **`backend/contracts/PharmaTree.sol:271-286`**:
   ```solidity
   function createChildUnitsBatch(
       uint256 _parentId,
       UnitLevel _childLevel,
       string calldata _metadata,
       bytes32[] calldata _serialHashes,
       uint256[] calldata _quantities
   ) external {
       uint256 count = _serialHashes.length;
       require(count > 0 && count <= MAX_CHILD_BATCH, "Batch count must be between 1 and 25");
       require(_quantities.length == count, "Quantities length mismatch");
       require(_parentId > 0 && _parentId <= unitCounter, "Parent unit does not exist");
       require(units[_parentId].currentOwner == _msgSender(), "Must own the parent to pack children");
       require(units[_parentId].status == Status.Active, "Parent unit cannot be in transit or sold");
       require(uint8(_childLevel) > uint8(units[_parentId].level), "Child level must be strictly lower in hierarchy");
       require(bytes(_metadata).length <= 128, "Metadata exceeds max length");
   ```
   No role checks exist. A revoked handler or manufacturer whose roles were removed still owns active parent units and can pack up to 25 child units. Furthermore, neither `!recalledRoots[rootId]` nor `units[_parentId].expiry > block.timestamp` are checked.

4. **`backend/contracts/PharmaTree.sol:198-205`**:
   ```solidity
   if (hasRole(MANUFACTURER_ROLE, _msgSender())) {
       require(_msgSender() == units[_rootId].manufacturer, "Manufacturer can only recall own batches");
   } else {
       require(
           hasRole(QA_ROLE, _msgSender()) || hasRole(DEFAULT_ADMIN_ROLE, _msgSender()),
           "Not authorized to recall this batch"
       );
   }
   ```
   In `constructor` lines 111-112:
   ```solidity
   _grantRole(DEFAULT_ADMIN_ROLE, deployer);
   _grantRole(MANUFACTURER_ROLE, deployer);
   ```
   Deployer admin has both `DEFAULT_ADMIN_ROLE` and `MANUFACTURER_ROLE`. Because `if (hasRole(MANUFACTURER_ROLE))` triggers first, `deployer == units[_rootId].manufacturer` is evaluated; the admin cannot recall batches created by any other manufacturer.

5. **`backend/contracts/PharmaTree.sol:477, 519`**:
   `proposeReassignment` checks `_newCustodian != admin`. `executeReassignment` checks `proposal.newCustodian != admin`. Neither checks `!hasRole(DEFAULT_ADMIN_ROLE, newCustodian)`. Furthermore, `grantRole(DEFAULT_ADMIN_ROLE, ...)` is not overridden.

6. **`frontend/src/lib/db.ts:1384-1405`**:
   `recordFailedSealAttempt` executes a non-atomic `SELECT` followed by `INSERT ... ON CONFLICT DO UPDATE`. Under concurrent execution from a single IP, multiple requests read `failed_attempts = 0`, bypassing `calculateSealBackoffMs(newAttempts)`.

7. **`frontend/src/lib/db.ts:200-211`**:
   `seal_secrets` table definition sets `unit_id VARCHAR(64) PRIMARY KEY`, without including `chain_id` or `contract_address`.

8. **`frontend/src/lib/serial.ts:15-18, 47-53`**:
   `normalizeSerial` does not replace Crockford homoglyphs (`I, L -> 1; O -> 0`). `generateClientSerial` falls back to `Math.random() * 256` if `crypto.getRandomValues` is absent.

9. **`backend/contracts/PharmaTree.sol:354`**:
   `keccak256(abi.encodePacked(units[_id].serialHash, children[_id].length + 1, block.timestamp))` uses `encodePacked` and `block.timestamp`, diverging from the `"PT1"` domain specification.

10. **Test Suite Verification**:
    - Backend: `npm test` runs Hardhat test suite -> 89 passing tests (943ms).
    - Frontend: `npm test` runs Vitest suite -> 67 passing tests (328ms).

---

## 2. Logic Chain

1. **Reassignment Griefing (SEC-P1-01)**:
   - Observation 2 demonstrates that upon admin execution of a reassignment proposal, `units[_unitId].currentOwner` remains the revoked entity while status is set to `PendingTransfer`.
   - Observation 1 demonstrates that `cancelTransfer` requires only `units[_id].currentOwner == _msgSender()`, with no role verification or check for administrative reassignment flags.
   - Therefore, a revoked custodian can call `cancelTransfer` immediately after `executeReassignment`, cancelling the reassignment and retaining permanent custody of the unit.

2. **Fragmentation by Revoked Actors (SEC-P1-02) & Recall/Expiry Bypass (SEC-P1-03)**:
   - Observation 3 shows `createChildUnitsBatch` verifies only ownership and `Status.Active`.
   - When an actor's role is revoked, their parent inventory remains `Status.Active` until reassigned.
   - The revoked actor can invoke `createChildUnitsBatch` to spawn 25 child units, emptying the parent unit ($Q=0$). A subsequent QA proposal on the parent unit reassigns an empty shell, while the revoked actor retains the 25 newly created child units.
   - Furthermore, because recall and expiry are omitted from `createChildUnitsBatch`, expired or contaminated batches can be packed into new child units on-chain.

3. **Admin Recall Deadlock (SEC-P1-05)**:
   - Observation 4 shows that if the caller holds `MANUFACTURER_ROLE`, `recallRoot` strictly enforces that the caller must match `units[_rootId].manufacturer`, never reaching the QA/Admin branch.
   - Because the constructor grants `deployer` both `DEFAULT_ADMIN_ROLE` and `MANUFACTURER_ROLE`, the admin is treated as a manufacturer and is prohibited from recalling batches made by other manufacturers.

4. **Rate Limit Race Condition (SEC-P1-06)**:
   - Observation 6 shows a classic read-modify-write pattern across separate SQL statements without database locking or atomic upsert incrementing.
   - Concurrent HTTP requests arriving in the same execution cycle each read 0 failed attempts and overwrite the counter with 1, completely bypassing exponential backoff.

5. **Multi-Deployment Data Overwrite (SEC-P1-07)**:
   - Observation 7 shows `unit_id` as the sole primary key in `seal_secrets`.
   - Because sequential IDs restart from 1 for every deployment, deploying a second contract or operating testnet and mainnet concurrently will overwrite seal records on `ON CONFLICT (unit_id)`.

---

## 3. Caveats

- **Off-Chain Database Backend**: `frontend/src/lib/db.ts` supports both Neon PostgreSQL and a local JSON disk/memory fallback (`seals.json`). The race condition analysis assumes PostgreSQL is used in production. In purely memory/disk fallback mode, Node.js single-threaded event loop serializes synchronous execution, but asynchronous I/O (`await`) still introduces interleaved event loop turns.
- **Gas Limit Variability**: Gas estimations for `createChildUnitsBatch` (~3.8M–4.1M gas) are calculated based on EVM cold SSTORE rules on Ethereum L1 / Sepolia. On L2 rollups (e.g., Base, Arbitrum), calldata compression and L1 data publication costs alter the fee structure, but per-transaction gas caps and relayer allowance limits still apply.
- No other caveats.

---

## 4. Conclusion

The smart contracts in PharmaTree exhibit robust core mass conservation invariants ($\Sigma Q \le parentQty$), strict level ordering, and functional EIP-712 meta-transaction forwarding for basic operations. However, the governance, custody reassignment, and recall control mechanisms contain critical state machine flaws that allow revoked entities to block administrative inventory recovery and fragment assets. Off-chain, the client-scoped exponential backoff is vulnerable to concurrency race conditions, and seal database records risk cross-deployment collisions.

Addressing the 14 identified findings using the provided remediation patches will harden PharmaTree's on-chain and off-chain security to institutional pharmaceutical standards.

---

## 5. Verification Method

To independently verify the audit observations and test suites:

1. **Verify Backend Contract Tests**:
   ```bash
   cd "/Users/ayon/Downloads/all projects/pharma-monorepo/backend"
   npm test
   ```
   Expected: 89 passing tests across 5 test suites.

2. **Verify Frontend Cryptography Tests**:
   ```bash
   cd "/Users/ayon/Downloads/all projects/pharma-monorepo/frontend"
   npm test
   ```
   Expected: 67 passing tests across 6 test suites.

3. **Verify Vulnerability Mechanics in Code**:
   - Inspect `backend/contracts/PharmaTree.sol` lines 440–447 and lines 525–527 to confirm revoked owner cancellation privilege.
   - Inspect `backend/contracts/PharmaTree.sol` lines 198–205 to confirm `if (hasRole(MANUFACTURER_ROLE))` precedence over `DEFAULT_ADMIN_ROLE`.
   - Inspect `frontend/src/lib/db.ts` lines 1384–1405 to confirm read-modify-write race condition in `recordFailedSealAttempt`.
   - Inspect `frontend/src/lib/db.ts` line 201 to confirm single-column `PRIMARY KEY (unit_id)`.

4. **Invalidation Conditions**:
   The findings would be invalidated if:
   - `cancelTransfer` is modified to require an active role and check an administrative reassignment lock.
   - `recallRoot` is reordered to prioritize `QA_ROLE` and `DEFAULT_ADMIN_ROLE`.
   - PostgreSQL queries in `recordFailedSealAttempt` use atomic `client_seal_locks.failed_attempts + 1` in `ON CONFLICT DO UPDATE`.
