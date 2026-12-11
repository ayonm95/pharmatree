# PharmaTree v3: v2-style operations, wallet only (implementation plan, 2026-12-11)

Companion to [V3_OPERATIONS_AUDIT_2026-12-11.md](V3_OPERATIONS_AUDIT_2026-12-11.md). This is a plan. No application code has been changed.

## 1. Goal

| Requirement | Result in this plan |
|---|---|
| Create, transfer, accept, reject, sell and role grants work as they did in v2 | Same screens and actions, built on v3 functions |
| Start fresh on the v3 contract | No v2 data, no migration, no v2 fallback |
| No tenant key | Removed, with every API that needs it |
| No sandbox mode | Removed, with the v2/v3 toggle and prefilled demo addresses |
| No operation that needs an extra key | The connected MetaMask wallet is the only key |
| GS1 identifiers not required | No GTIN, SSCC, GS1 links or GS1 barcodes |
| Real showcase on a testnet | Every action is a real Sepolia transaction visible on Etherscan |

"Extra keys" is read as both secret keys (tenant, relayer, signer vault, seal pepper, scratch PIN) and GS1 identification keys (GTIN, SSCC).

## 2. Target design

```
Browser + MetaMask  ──transactions──>  PharmaTreeV3 (Sepolia)
Browser             <──events/views──  public RPC
```

No server API, database, Redis, relayer or secret. Contract `0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`, deployment block `12309978` (both already in `deployments/sepolia.json`). Each actor pays gas from their own Sepolia ETH.

> **Done 2026-12-11**: deployed as `0x6827E72fa500b682e5954535269F2b85E3A3196F` (block 12313934). The older address above is superseded. Walkthrough results: `evidence/v3-showcase-2026-12-11.md`.

### Decided: one wallet confirmation per action (redeploy)

Owner decision, 2026-12-11. `PharmaTreeV3` is changed and redeployed:

1. Inherit OpenZeppelin `Multicall`, so several steps go in one transaction.
2. Add `createBatchWithUnits`, so create is one call with no batch-id guessing.
3. Add `confirmReceipt(boxId, expectedNonce, exceptions, reason)`: the receiver accepts or rejects in their own transaction, no signature. The nonce stops a changed shipment being accepted by mistake. `receiveBox` (signed) stays.
4. `removeUnits` also works on the owner's sealed box, so a cancelled send can be split or sold.

| Action | Confirmations |
|---|---|
| Create (up to 100 packs), send, accept, reject, cancel, sell, release, grant | 1 |

The sections below were written for the old contract. Where they differ: pack IDs are random (labels reprint from the `UnitsRegistered` event), there are no half-finished boxes, and a cancelled box can be split.

## 3. Operation mapping

A v2 "unit with quantity N" becomes a v3 batch of N packs. A v2 transfer becomes a v3 box.

| v2 action | v3 calls | Who |
|---|---|---|
| Create medicine (name, quantity) | `createBatch` → `registerUnits` (100 per call) | Manufacturer |
| Transfer N | `createBox` → `addUnits` → `sealBox` → `shipBox` | Holder (manufacturer or handler) |
| Transfer N out of a received box | `removeUnits`, then the four above | Holder |
| Transfer a whole received box | `shipBox` | Holder |
| Cancel transfer | `cancelShipment` | Sender |
| Accept | sign `ReceiveBox`, then `receiveBox(boxId, [], "", …)` | Receiver |
| Reject | same, with every pack in `exceptionUnits` and a reason | Receiver |
| Clear a rejected unit | `releaseQuarantine` | QA |
| Sell | `sellUnit(unitHash)` | Dispenser who holds the pack |
| Grant / revoke role | `grantRole` / `revokeRole` | Admin (`0x6537…1537`) |
| Recall | `recallBatch` | QA, admin or the batch's manufacturer |
| Verify | `unitInfo` + `batchInfo` | Anyone, no wallet |

A temporary local Hardhat test ran create, partial send, accept, onward send, sell, double-sell refusal, reject, QA release, cancel, role revoke and unauthorised grant against the unchanged `PharmaTreeV3.sol`. All passed. The test was removed afterwards; phase 1 adds it back permanently.

### Identifiers without GS1, database or secrets

```ts
// Product name and lot are readable on chain (31 bytes maximum each).
const gtinHash = ethers.encodeBytes32String(productName); // field name is historical
const lotHash  = ethers.encodeBytes32String(lotCode);     // e.g. "LOT-20261211-7K2Q"

// Pack IDs can be re-derived on any device, so labels can always be reprinted.
const unitHash = ethers.solidityPackedKeccak256(
  ["uint256", "address", "uint32", "uint32"],
  [11155111n, contractAddress, batchId, packNumber]      // packNumber = 1..N
);

const boxId = BigInt(ethers.hexlify(ethers.randomBytes(16)));
// QR on a pack: <site>/verify?unitHash=0x…
```

Read `batchId` from the `BatchCreated` event of the first transaction.

### Accept and reject

```ts
const info = await contract.boxInfo(boxId);
const deadline = Math.floor(Date.now() / 1000) + 600;
const signature = await signer.signTypedData(
  { name: "PharmaTreeV3", version: "3", chainId: 11155111, verifyingContract: contractAddress },
  { ReceiveBox: [
    { name: "boxId", type: "uint128" }, { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" }, { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" } ] },
  { boxId, exceptionUnitsHash: exceptions.length
      ? ethers.solidityPackedKeccak256(exceptions.map(() => "bytes32"), exceptions)
      : ethers.keccak256("0x"),
    reasonHash: ethers.id(reason), nonce: info.receiveNonce, deadline });
await (await contract.receiveBox(boxId, exceptions, reason, deadline, signature)).wait();
```

## 4. Behaviour that differs from v2

Show these in the UI so they do not look like bugs.

1. **A half-finished send locks its packs.** If the user cancels after `addUnits`, packs sit in an open box and cannot be removed. List "Unfinished boxes" with a **Continue** button.
2. **A cancelled box that was never received stays sealed.** It can only be re-sent whole.
3. **Packs in an open, sealed or shipped box cannot be sold.**
4. **A box holds one batch and, in this app, at most 100 packs**, so a full rejection fits one call. Split larger sends.
5. **Rejected packs go back to the sender as quarantined** until QA releases them, as in v2.
6. **A recalled batch cannot be shipped, received or sold.** The sender can cancel a shipment in flight. Clearing a recall takes QA's proposal, a 1-day wait, then the admin.
7. **Expiry is mandatory.** Default two years, as v2 did.
8. **No parent/child unit tree, no partial-quantity IDs, no "high-risk" flag.**
9. **No scratch PIN.** A copied label looks genuine until that pack is sold; after that every copy shows "Already sold". Say this plainly in a demo.
10. **Pack IDs are predictable.** Only a wallet with the manufacturer role could register one early. Acceptable on testnet, not for production.

## 5. Implementation

One branch and pull request per phase. Tests first in each.

### Phase 1: chain layer (no visible change)

New folder `frontend/src/lib/chain/`:

| File | Contents |
|---|---|
| `contract.ts` | Address, deployment block, full ABI exported from the compiled artifact (including custom errors) |
| `ids.ts` | `deriveUnitHash`, name/lot encoding, `newBoxId` |
| `state.ts` | Read events from the deployment block in 40,000-block chunks, order by block and log index, reduce to batches, packs, boxes |
| `plan.ts` | Pure function: (state, holder, batch, quantity) → list of contract calls |
| `actions.ts` | Run the list: check chain 11155111, `staticCall`, send, wait, report "step 2 of 4"; resume from chain state |
| `errors.ts` | Turn custom errors and wallet rejections into plain sentences |

Add `backend/test/v2StyleFlows.test.ts` covering section 3.

State rules: a boxed pack's owner is the box owner; `ExceptionsReported` makes packs quarantined, loose and owned by the sender; `UnitQuarantined` from a box leaves them with the box owner.

Let MetaMask estimate gas. Do not set limits (this removes audit item B5).

### Phase 2: screens

| Route | Change |
|---|---|
| `/` | Counts and history from `state.ts` |
| `/create` | Name, quantity, expiry; then printable QR sheet |
| `/inventory` | Holdings by batch and box; Send and Sell buttons |
| `/transfers` | Outgoing (cancel), incoming (accept, reject), unfinished (continue) |
| `/pos` | Replace the page: scan or paste, show verdict, Sell |
| `/verify` | `unitInfo` + `batchInfo` + events; no wallet needed |
| `/admin` | Grant and revoke all four roles; visible to the admin only |
| `/qa` | Quarantine, release, recall, reopen, propose and cancel clear-recall; admin confirms clear |
| `/pack`, `/ship`, `/receive`, `/box/…`, `/01/…` | Delete; redirect the first three to `/transfers` |

`useWalletActions.ts` keeps its function names and calls `actions.ts`, so the wallet tabs change little. Never show a generic message when the error is known.

### Phase 3: removal

Delete only after phase 2 works on Sepolia.

- **Routes:** all of `frontend/src/app/api/`.
- **Libraries:** `tenantAuth`, `rateLimit`, `db`, `indexer`, `sealVerifier`, `tierEvaluator`, `gs1`, `serial`, `clientUnits`, `pharmaTree` (v2 ABI), `lib/server/`, `lib/pos/`, `lib/v3/` (after moving anything reused into `lib/chain/`).
- **Components:** `components/v3/` workspaces and GS1 label components; replace DataMatrix/SSCC labels with plain QR (`lib/qr.ts` already does this).
- **Packages:** `@neondatabase/serverless`, `pg`, `@upstash/ratelimit`, `@upstash/redis`, `bwip-js`.
- **Repo:** `database/`, database, seal and v2 scripts in `backend/scripts/` and `scripts/`, `wrangler.toml`, `.github/workflows/uptime-monitor.yml`, `oracle-nightly.yml`.
- **Keep:** both `.sol` contracts with their Hardhat tests, Gitleaks, Semgrep, Slither.

Check every deletion with `npx tsc --noEmit` and a build.

### CI changes (do not skip)

In `.github/workflows/ci.yml`:

1. Remove jobs `test-postgres` and `gate3`.
2. In `test-frontend`, remove the monitor-worker test, the `dispenseMachine` check, `audit-tests.mjs` and `check-doc-counts.mjs`.
3. Update `ci-gate`'s `needs` and result checks. **Keep the job name "CI Security & Test Gate"**: branch protection requires it, and renaming it blocks every merge.
4. Adjust triage files and `check-security-negatives.sh` if they point at deleted paths.

### Documents to change

- `CLAUDE.md`: the rules on `seal_secrets` durability, rate-limit gating on `VERCEL_ENV`, "5-tier checks" and the test counts no longer apply. The quantity rule becomes "registered packs ≤ declared count", enforced by the contract.
- `README.md`, `PROJECT_DOCUMENTATION.md`, `SECURITY.md`: describe the wallet-only design. Remove claims about POS tenants, gasless sales, seals, GS1 and the test total.
- `report/` (paper, slides, diagrams): they describe the removed parts. Update before the showcase.

### Environment variables

Vercel needs none of them if the manifest values are used. Optional: `NEXT_PUBLIC_RPC_URL` (it ships to the browser, so never put a private provider key in it).

After the release is verified, remove: `DATABASE_URL*`, `KV_*`, `REDIS_URL`, `RELAYER_PRIVATE_KEY`, `NEXT_PUBLIC_RELAYER_ADDRESS`, `SIGNER_ENCRYPTION_KEY`, `SEAL_PEPPER`, `READY_TOKEN`, `TRUSTED_PROXY`, `DEMO_SANDBOX_ENABLED`, `ALLOW_LEGACY_SEALS`, `CONTRACT_VERSION`, `NEXT_PUBLIC_CONTRACT_VERSION`, `NEXT_PUBLIC_TRUSTED_FORWARDER`, `NEXT_PUBLIC_PHARMA_TREE_CONTRACT`; then disconnect Neon and Upstash. Removing `SIGNER_ENCRYPTION_KEY` also closes the open "rotate the key" follow-up once no preview or old deployment still uses it.

## 6. Testing

| Level | What to cover | Command |
|---|---|---|
| Contract | Section 3 flows and the refusals below | `cd backend && npx hardhat test` |
| Pure logic | `ids`, `state` (recorded events), `plan` (loose, received box, whole box, over 100, sealed, not enough stock) | `cd frontend && npx vitest run` |
| Actions | Fake signer: step order, user rejects step 3, resume, wrong network | same |
| Static | Types and lint | `npm run lint --workspace=frontend` |
| Build | Production build | `npm run build --workspace=frontend` |
| Browser | Mock wallet: create → send → accept → sell | Playwright |

Refusals that must have tests: sell twice; sell without the dispenser role; sell a pack held by someone else; send to an address with no role; accept with another wallet; act on a recalled batch; grant a role from a non-admin.

## 7. Verification on Sepolia

Wallets (roles confirmed on chain today):

| Wallet | Role |
|---|---|
| `0x65371f0ddFa0AD6e7655243cD2A2567328EA1537` | Admin and manufacturer |
| `0xe88a5608B536BCc9d557823234BacA9a00F2540B` | Handler and dispenser (pharmacy) |
| `0x1589df48e9F04926E260Bf813c42dFb4a71893A3` | QA |
| a new account (optional) | Distributor: grant handler in step 1 and fund with Sepolia ETH |

| # | Wallet | Do | Expect |
|---|---|---|---|
| 1 | Admin | Grant handler to the distributor | Role shows after the transaction |
| 2 | Manufacturer | Create "Paracetamol 500mg", 10 | 10 packs, QR sheet |
| 3 | Anyone | Scan a pack | Genuine, held by manufacturer |
| 4 | Manufacturer | Send 6 to distributor | Pending outgoing |
| 5 | Distributor | Accept | 6 in inventory |
| 6 | Distributor | Send 4 to pharmacy | 2 remain |
| 7 | Pharmacy | Accept, sell 1 | Pack shows Sold |
| 8 | Pharmacy | Sell the same pack | Refused, "already sold" |
| 9 | Manufacturer | Send 2 to pharmacy | Pending |
| 10 | Pharmacy | Reject "damaged" | 2 quarantined, back with manufacturer |
| 11 | QA | Release them | Active again |
| 12 | Manufacturer | Send 2, then cancel | Sealed box, re-send only |
| 13 | QA | Recall the batch | Verify shows Recalled; sale refused |

Record each transaction hash in `evidence/v3-showcase-<date>.md`. A step counts as verified only with a receipt of status 1, or for refusals, the shown error.

## 8. Rollout and rollback

1. Phases 1 and 2 on a preview deployment; run section 7 there.
2. Merge, then repeat section 7 on production.
3. Phase 3 as a separate pull request.
4. Remove environment variables and integrations last. Until then, rollback is promoting the previous Vercel deployment.

Needs your explicit approval when reached: push and merge, any redeploy or role grant, deleting environment variables, disconnecting or deleting the database.

## 9. What happens to the audit findings

| Audit item | In this plan |
|---|---|
| A1 v2 calls on v3 | Fixed in phase 2 |
| A2 empty dashboard | Fixed by `state.ts` |
| A3 old v2 labels fail | **Not fixed on purpose**: fresh start. Discard old labels |
| B1 no creation or recall screen | `/create` and `/qa` |
| B2 tenant keys, B3 managed signer | Removed |
| B4 hidden wallet errors | `errors.ts`, connected account is the actor |
| B5 gas limits, B6 calldata check | Gone with the relayer and APIs |
| C single admin key | Kept for the showcase. Move to a Safe before any real use |
| C stale env files | Replaced by the manifest values |

## 10. Choices made for you (change any)

1. Redeploy with one-confirmation functions.
2. Remove the server entirely rather than keep read-only APIs.
3. Keep v2's screen names; fold pack, ship and receive into Transfers.
4. One batch per box, 100 packs per box.
5. Delete the old code instead of leaving it behind a flag; git history keeps it.
