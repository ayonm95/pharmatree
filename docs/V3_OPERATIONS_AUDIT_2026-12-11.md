# PharmaTree v3 operations audit (2026-12-11)

> **Owner decision, same day:** start fresh on v3, keep v2-style actions, and remove tenant keys, sandbox mode, GS1 identifiers and every other extra key. The fixes and order below are replaced by [V3_SIMPLIFICATION_PLAN.md](V3_SIMPLIFICATION_PLAN.md). The findings stand.

Scope: every create, transfer, receive, sale, seal, role and verify path, checked against the live deployment (`39db6aa`, https://pharmatree.vercel.app) and PharmaTreeV3 `0xbdD3260cA27e36A53B418B64a63F9DECE753bC92` on Sepolia. No application code was changed.

## Summary

The v3 cutover switched the contract address and the new box screens (`/pack`, `/ship`, `/receive`, `/qa`), but the original dashboard (`/create`, `/transfers`, `/inventory`, `/admin`) still speaks the v2 ABI. In production it sends v2 calls to the v3 contract, where those functions do not exist. Separately, v3 has no screen for creating batches or units, so the box screens have nothing to work on unless units are registered by API or script.

**Correction to the first diagnosis.** The first reading said Create Unit calls the legacy v2 contract. That came from the local `.env.local` / `.env.vercel` files, which are stale. Production's `NEXT_PUBLIC_PHARMA_TREE_CONTRACT` is the **v3** address (seen in the live page and bundle). The failure is a v2 call sent to v3.

**Gas and network are not the cause.** Manufacturer holds 0.90 ETH, relayer 0.10 ETH, RPC healthy. An `estimateGas` of `createRootUnit` against v3 reverts with no data.

## How it was checked

| Check | Method |
|---|---|
| Missing functions | Function selectors searched in the deployed v3 bytecode |
| Roles, signing domains, forwarder trust, balances | Read-only Sepolia calls |
| Live behaviour | Unauthenticated GET/POST probes and the live pages |
| Production settings | Vercel environment variable list (no values decrypted) |
| Gas per bulk operation | Temporary local Hardhat estimate, removed afterwards |
| Everything else | Code reading |

**Not verified:** no wallet-signed transaction was sent, so v3 box flows were not exercised end to end. The production database was not read (permission denied), so the presence of tenant and signer rows is unknown.

## What works on chain

- v3 roles: manufacturer `0x6537…1537` has `MANUFACTURER_ROLE`; pharmacy `0xe88a…540B` has `HANDLER_ROLE` and `DISPENSER_ROLE`; QA `0x1589…93A3` has `QA_ROLE`.
- v3 trusts the forwarder `0x2d24…6c8c`; EIP-712 domains match the client (`PharmaTreeV3`/`3`, `PharmaTreeForwarder`/`1`).
- `createBox`, `registerUnits`, `createBatch`, `sellUnit` exist on v3 with the signatures the v3 API uses.
- Server and browser both read `CONTRACT_VERSION=v3`.

## Operation by operation

| Operation | Screen | State in production |
|---|---|---|
| Create unit | `/create` | **Broken** (A1) |
| Transfer, partial transfer | `/transfers`, `/inventory` | **Broken** (A1) |
| Accept / reject transfer | `/transfers`, `/verify` | **Broken** (A1) |
| Mark sold from dashboard | `/inventory` | **Broken** (A1) |
| Clear rejected unit | `/inventory` | **Broken** (A1) |
| Grant manufacturer / handler | `/admin` | **Broken** (A1) |
| Dashboard inventory and history | `/`, `/inventory` | **Empty** (A2) |
| Verify a v2 unit or old QR | `/verify`, `/01/…` | **Broken** (A3) |
| Create batch, register units, issue seal, close batch | none | **No screen** (B1) |
| Recall, clear recall, reopen batch, remove units | none | **No screen** (B1) |
| Create box, add units, seal, ship, cancel | `/pack`, `/ship` | Needs tenant key and matching wallet (B2, B4) |
| Receive box | `/receive` | Default signing mode has no setup path (B3) |
| Sell unit | `/pos` | Default signing mode has no setup path (B3) |
| Quarantine / release | `/qa` | Needs tenant key; large lists run out of gas (B5) |

## A. Broken now

### A1. The v2 dashboard calls v2 functions on the v3 contract (critical)

**Where:** `frontend/src/hooks/useWalletActions.ts`, `frontend/src/app/verify/page.tsx:364,403`, `frontend/src/app/pos/page.tsx:1847`, ABI in `frontend/src/lib/pharmaTree.ts`.

Absent from v3 bytecode: `createRootUnit`, `initiateTransfer`, `initiatePartialTransferWithSerialHash`, `acceptTransfer`, `rejectTransfer`, `clearRejected`, `markAsSold`, `sellQuantityWithSerialHash`, `addManufacturer`, `addHandler`, `isManufacturer`, `isHandler`, `admin`, `unitCounter`, `getUnitDetails`.

What the user sees:

| Action | Message | Why it misleads |
|---|---|---|
| Create | "Verify network connection and gas" | Neither is the problem |
| Transfer | "missing revert data…" (cut to 120 characters) | No hint of the cause |
| Accept | generic accept failure | Pre-check `getUnitDetails` fails |
| Sell, reject | generic failure | Same |
| Grant role | "Could not grant the … role" | `isManufacturer` fails |
| Clear rejected | "require QA role authorization" | Wrong: the function does not exist |

The "Create Unit" link still appears because the role check reads v3 `hasRole`, which succeeds.

**Fix:** v2 and v3 use different models (quantity units against one hash per unit, per-unit transfer against box custody), so renaming calls will not work.
1. In v3 mode, replace the v2 write actions. Remove or redirect `/create`, `/transfers`, and the dashboard's transfer, sell and reclaim buttons to `/pack`, `/ship`, `/receive`, `/pos`, `/qa`.
2. Build the missing manufacturer screen (B1) and point "Create Unit" at it.
3. Rebuild `/admin` on `grantRole` / `revokeRole`, or hide it in v3 mode.
4. Add a test that fails if any screen enabled in v3 mode imports `PHARMA_TREE_ABI`.

### A2. Dashboard data is silently empty (high)

`useChainData` and `lib/indexer.ts` read v2 events and `getUnitDetails` from the configured address. `GET /api/units` returns 200 with `units: []`.

**Fix:** in v3 mode, feed the dashboard from `/api/v3/batches` and `/api/v3/boxes`.

### A3. Every v2 unit stopped verifying (critical, consumer facing)

The v2 contract holds units (`unitCounter` = 18), but production's v2 address variable now holds the v3 address. Live results: `/verify?unitId=1` shows "Unit Record Not Found"; `POST /api/pos/verify {"unitId":1}` returns 502 `RPC_FAILOVER_BUSY`. A genuine pack with a v2 label looks unknown.

**Fix:**
1. Make `NEXT_PUBLIC_PHARMA_TREE_CONTRACT` and `NEXT_PUBLIC_DEPLOYMENT_BLOCK` v2 again (`0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc`, `12042702`). v3 code already reads its own `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`.
2. **Do A1 step 1 first or in the same release.** Otherwise the old buttons start writing to the legacy contract again; "read-only" is an app rule, not enforced on chain.
3. Check `/api/ready` and `envReadiness.ts` accept the two addresses, then redeploy (public variables are fixed at build time).

## B. v3 gaps

### B1. No screen for manufacturer or recall operations (critical)

The APIs exist (`/api/v3/manufacturer/batches`, `register-units`, `close`, `/api/v3/units/issue-seal`, `/api/v3/qa/recall-batch`, `propose-clear-recall`, `cancel-clear-recall`, `reopen-batch`, `boxes/[boxId]/remove-units`), but no page calls them. `V3_CONTRACT_ABI_MIN` in `v3Client.ts` also lacks `createBatch`, `registerUnits`, `closeBatch`, `recallBatch`, so the browser cannot sign them.

**Fix:** a "Create batch" screen (GTIN, lot, expiry, count → create batch → register units with `issueSeals` → print labels), with seals saved or printed before leaving the page because the secrets are returned once. Add recall and reopen to `/qa`, and add the four functions to the client ABI.

### B2. Tenant keys have no setup path (high, unverified)

Every v3 write needs `X-Tenant-Key`. Production has no `PHARMA_TENANTS_CONFIG`, so a key must exist as a row in the `tenants` table. No script or route creates one.

**Fix:** confirm whether a row exists; add a small admin script that creates a tenant, stores the SHA-256 of the key and sets `allowed_vendors`.

### B3. Managed signer is the default but cannot be set up from the repo (high)

`/pos` and `/receive` start with the managed signer on. `registerPosSigner` has no caller outside its own module, so unless rows were inserted by hand, sale and receipt fail with `SIGNER_NOT_FOUND`.

**Fix:** add a registration script (or admin route), or default both toggles to wallet signing until one exists. Workaround today: untick "managed signer" and connect the wallet that owns the unit (sale) or is the intended receiver (receipt).

### B4. Wallet problems are hidden on pack, ship and QA (medium)

`signForwardRequestWithBrowserWallet(...).catch(() => undefined)` swallows a rejected signature or wrong account; the server then answers `CUSTODY_MISMATCH_REQUIRES_SIGNATURE`. The actor fields start filled with demo addresses, and the signing helpers do not switch or check the wallet network.

**Fix:** show the signing error and stop; use the connected account as the actor; check chain 11155111 before signing.

### B5. Fixed gas limits are below what bulk calls need (high)

Relayed calls get 500,000 gas from the browser and 450,000 from the managed signer. The API accepts up to 100 units per call. Measured locally:

| Units | `registerUnits` | `addUnits` | `quarantine` |
|---|---|---|---|
| 10 | 272k | 105k | 126k |
| 18 | 458k | 158k | 203k |
| 25 | 620k | 205k | 270k |
| 50 | 1.20M | 372k | 510k |
| 100 | 2.36M | 706k | 990k |

Managed `registerUnits` fails from about 18 units; wallet-signed `quarantine` from about 50.

**Fix:** compute gas from the unit count with headroom (for example `100k + 25k × n` for `registerUnits`, `80k + 12k × n` for the others), in both `apiGuard.ts` (`signerGas`) and `v3Client.ts`. Add a 100-unit relayed test.

### B6. Signed calldata is only partly checked (medium, security)

`executeReservedV3Tx` compares only the function selector of `forwardRequest.data`. The box, receiver or unit list inside can differ from the request body that was reserved and recorded, leaving database state describing a different action.

**Fix:** require `fwd.data` to equal `v3Interface.encodeFunctionData(method, args)` and add a negative test.

## C. Governance and configuration

- **v3 admin is a single key.** `defaultAdmin()` is `0x6537…1537`, the same account as the manufacturer. The Safe `0x0804…3811` holds no v3 role. That one key can grant any role and execute recall clearance. Fix: `beginDefaultAdminTransfer` to the Safe, accept after the 3-day delay, and correct any document saying v3 is Safe-administered.
- **Local env files are stale.** `frontend/.env.local` and `.env.vercel` still describe v2, so local runs do not reproduce production. Fix: add the v3 variables to the local file and the example files.

## Suggested order

1. A1 step 1: hide the v2 write actions in v3 mode and show real error text.
2. A3: restore the v2 address so old labels verify again (same release as 1).
3. B1 batch screen, plus B5 gas limits.
4. B2 and B3: tenant and signer setup.
5. B4, B6, A2, then governance.

Steps 2 and the admin transfer change production settings or on-chain state and need the owner's approval.
