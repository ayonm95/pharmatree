# PharmaTree contract

The Solidity contract behind PharmaTree, with its tests and deployment scripts. Solidity 0.8.24 (Cancun, optimizer 200 runs, `viaIR`), Hardhat 2, ethers 6, OpenZeppelin 5.

## Live on Sepolia

| Contract | Address |
|---|---|
| `PharmaTreeV3` | [`0x6827E72fa500b682e5954535269F2b85E3A3196F`](https://sepolia.etherscan.io/address/0x6827E72fa500b682e5954535269F2b85E3A3196F#code) (block 12313934, source verified) |
| `PharmaTreeForwarder` | [`0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c`](https://sepolia.etherscan.io/address/0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c#code) |

The contract trusts the forwarder, so another wallet could pay the gas for a signed request (ERC-2771). The app does not use this.

## Layout

| Path | Contents |
|---|---|
| `contracts/PharmaTreeV3.sol` | Batches, packs, boxes, roles, holds and recalls |
| `contracts/PharmaTreeForwarder.sol` | The ERC-2771 forwarder that the contract's constructor needs |
| `test/` | Behaviour, attacks, regressions, one-transaction flows, and a fuzz test against a reference model |
| `scripts/deploy-v3.ts` | Deploys, grants roles when the admin is the deployer, updates the address files |
| `scripts/check-v3-size.ts` | Fails if the bytecode passes the 24,576-byte limit |
| `scripts/run-v3-mutation-proof.ts` | Breaks ten rules one at a time and checks that the tests notice |

## Commands

```bash
npx hardhat compile
```

```bash
npx hardhat test
```

```bash
npx ts-node scripts/check-v3-size.ts
```

How the contract works: [PROJECT_DOCUMENTATION.md](../PROJECT_DOCUMENTATION.md). How to deploy it: [README.md](../README.md#deploy-the-contract).
