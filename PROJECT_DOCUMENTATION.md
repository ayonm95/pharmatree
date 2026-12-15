# PharmaTree — technical notes

## Objects (PharmaTreeV3)

- **Batch**: medicine name and lot (stored as `bytes32`, up to 31 characters each), expiry, declared pack count, counters, recall flag.
- **Pack** (`unit`): a random 32-byte code, registered once. Status: active, sold or on hold.
- **Box**: the packs in one shipment. States: open, sealed, shipped, received, closed. While a pack is boxed, the box owner owns it, so receiving costs the same for 1 or 100 packs.

## Rules the contract enforces

1. Registered packs never exceed the batch's declared count.
2. A pack is sold at most once, only by the wallet that holds it, with the dispenser role.
3. Ownership changes only when the named receiver confirms. A cancelled shipment cannot be confirmed with the old nonce.
4. A recalled or expired batch cannot be shipped or sold. Ending a recall takes a QA proposal, 24 hours, then the admin.
5. Only role holders can create, receive, sell, hold or grant. The admin transfer has a 3-day delay.

## One transaction per action

| Action | Calls |
|---|---|
| Create | `createBatchWithUnits` |
| Send | `multicall`: (`removeUnits`) · `createBox` · `addUnits` · `sealBox` · `shipBox`, or just `shipBox` when sending a whole box |
| Accept / reject | `confirmReceipt(boxId, nonce, exceptions, reason)` |
| Cancel | `cancelShipment` |
| Sell | `sellUnit`, or `multicall` of several |
| Release hold | `releaseQuarantine` |
| Roles | `grantRole` / `revokeRole` |

`receiveBox` (receipt signed with EIP-712, submitted by anyone) and ERC-2771 meta-transactions remain in the contract; the app does not use them.

## App data flow

`lib/chain/load.ts` reads all contract events from the deployment block (1,000 blocks per request so free public RPCs accept it, 8 requests in parallel, starting at the last endpoint that answered; settled events are cached in `localStorage`, so later loads read only new blocks; each Vercel build also ships `public/ledger-snapshot.json` from `scripts/build-ledger-snapshot.mjs`, so a first visit reads only blocks after the deploy). `ledger.ts` replays them into batches, packs, boxes, roles and history. `rows.ts` groups packs into the quantity rows the screens show: batch `3`, shipment `3-T1`, holder stock `3-H1a2b`, sold `3-S1a2b`, on hold `3-Q1a2b`. `plan.ts` turns a row and a quantity into calls. Before opening the wallet, `useWalletActions` simulates the call so a refusal is shown in plain words.

## Limits

- At most 100 packs per batch, shipment or sale transaction.
- One batch per shipment.
- The whole event history is read in the browser: fine for a showcase, too slow for large volumes (that would need an indexer).
- No GS1 barcodes and no scratch-off seal. A copied QR looks genuine until that pack is sold.

## Tests

- `backend/test/`: contract behaviour, attacks, differential fuzzing, one-transaction flows, legacy v2.
- `frontend/test/chainUnit.test.ts`: codes, ledger, plans, verdicts, error messages.
- `frontend/test/chainFlows.int.test.ts` (`CHAIN_INT=1`): the app's chain layer against a deployed contract on a local node.
