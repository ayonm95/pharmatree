# PharmaTree ✚

Medicine pack tracking on Ethereum Sepolia. A manufacturer registers packs, they move between wallets with the receiver's confirmation, a pharmacy sells each pack once, and anyone can check a pack's code.

[![PharmaTree CI](https://github.com/ayonm95/pharmatree/actions/workflows/ci.yml/badge.svg)](https://github.com/ayonm95/pharmatree/actions/workflows/ci.yml)
[![License: Proprietary](https://img.shields.io/badge/License-Proprietary-red.svg)](LICENSE)

> Testnet showcase, not a production or regulated system.

Contract: [`0x6827E72fa500b682e5954535269F2b85E3A3196F`](https://sepolia.etherscan.io/address/0x6827E72fa500b682e5954535269F2b85E3A3196F#code) (Sepolia, source verified). Live walkthrough: [evidence/v3-showcase-2026-12-11.md](evidence/v3-showcase-2026-12-11.md).

## How it works

```
Browser + MetaMask ──transactions──> PharmaTreeV3 (Sepolia)
        └──────────reads events──────────┘
```

No server, database, API keys or server signer. The app reads the contract address from `frontend/src/deployments/sepolia.json`. Each wallet pays its own gas in Sepolia ETH.

## Roles and actions

Every action is **one wallet confirmation**.

| Role | Can do | Page |
|---|---|---|
| Admin | Grant and remove roles; confirm the end of a recall | `/admin`, `/qa` |
| Manufacturer | Create a batch of 1–100 packs, send, cancel, print QR labels | `/create`, `/transfers`, `/inventory` |
| Handler | Accept or reject a delivery, send on, cancel | `/transfers` |
| Pharmacy (with Handler) | Sell by quantity or by pack code | `/transfers`, `/pos` |
| Quality (QA) | Hold and release packs, recall batches | `/qa` |
| Anyone | Check a pack and see its journey | `/verify` |

Rejected packs go back to the sender on hold until QA releases them.

## Run it

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:3000, connect MetaMask on Sepolia, and have the admin wallet grant roles.

## Test it

```bash
cd backend && npm install && npx hardhat test
```

```bash
npm run test:frontend
```

The app's chain layer is also tested against a real local node:

```bash
cd backend && npx hardhat node
```

```bash
cd frontend && CHAIN_INT=1 npx vitest run
```

To click through the app on that local node, deploy the contract to it and start the app with `NEXT_PUBLIC_CHAIN_ID=31337`, `NEXT_PUBLIC_LOCAL_CONTRACT=<address>` and `NEXT_PUBLIC_RPC_URL=http://127.0.0.1:8545`.

## Deploy the contract

Set the values in `backend/.env.example`, then:

```bash
cd backend && npx hardhat compile && HARDHAT_NETWORK=sepolia npm run deploy:v3
```

`SAFE_ADMIN_ADDRESS` sets the admin (on Sepolia it defaults to the old Safe). `MANUFACTURER_ADDRESS`, `HANDLER_ADDRESS`, `DISPENSER_ADDRESS` and `QA_ADDRESS` grant roles when the admin is the deployer. After a contract change, copy the new ABI into `frontend/src/lib/chain/abi.json`.

## Layout

| Path | Contents |
|---|---|
| `backend/contracts/PharmaTreeV3.sol` | The contract in use |
| `backend/contracts/PharmaTree.sol` | Legacy v2 contract, kept with its tests; the app no longer uses it |
| `frontend/src/lib/chain/` | Event ledger, quantity rows, transaction building, error messages |
| `frontend/src/components/wallet/` | Screens |
| `deployments/` | Contract addresses |

More: [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md), [SECURITY.md](SECURITY.md), [docs/V3_SIMPLIFICATION_PLAN.md](docs/V3_SIMPLIFICATION_PLAN.md).
