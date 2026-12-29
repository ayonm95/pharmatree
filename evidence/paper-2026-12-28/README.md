# Measurements behind the IEEE paper (28 December 2026)

Version measured: the live one, `pharmatree/main` `fc782a5`, contract `0x6827E72fa500b682e5954535269F2b85E3A3196F`. The deployed bytecode equals the compiled source except for the constructor values (193 bytes).

## Tests and scans

| Check | Result | Command |
|---|---|---|
| Contract tests | 40 of 40 | `cd backend && npx hardhat test test/PharmaTreeV3*.test.ts` |
| Fuzz test (one of the 40) | 20,000 x 40 = 800,000 steps, 253,346 accepted, 546,654 refused, no difference from the model | included above |
| App tests | 43 of 43, none skipped | `cd backend && npx hardhat node`, then `cd frontend && CHAIN_INT=1 npx vitest run` |
| Mutation proof | 10 of 10 caught | `cd backend && npx ts-node scripts/run-v3-mutation-proof.ts` |
| Coverage, PharmaTreeV3.sol | 99.18% statements, 91.13% branches, 97.22% functions, 99.71% lines | `cd backend && npx hardhat coverage --testfiles "test/PharmaTreeV3*.test.ts"` |
| Runtime bytecode | 19,781 of 24,576 bytes (80.5%) | `cd backend && npx ts-node scripts/check-v3-size.ts` |
| Slither, PharmaTreeV3.sol | 0 high, 0 medium, 6 low (block time), 2 informational | CI run 51979046623 |
| Semgrep | 234 rules, 110 files, 0 findings | CI run 51979046623 |

Mutation proof and coverage were compiled with solc 0.8.36, because 0.8.24 could not be downloaded that day. Both depend on the source, not on the compiler version. All gas figures use the 0.8.24 build.

On that day the repo also held the retired contract and its 70 tests. They are not in the paper and were removed on 29 December 2026, so `npx hardhat test` now runs only the 40 tests above.

## Gas

`node evidence/paper-2026-12-28/measure-gas.mjs` (see its header). Local is Hardhat 2.29.1. Sepolia is `eth_simulateV1` at block 12429305; nothing is sent. Four runs differed by at most 0.041%.

Checked against real transactions: sale 64,917 (`0x6978c5a9…`), first delivery 286,592 (`0x74ae39c2…`) and sending two packs 301,310 (`0x9b650134…`) are identical in the simulation.

Sepolia is higher than local because the Glamsterdam upgrade (6 October 2026) raised the price of new storage (EIP-8037).

## Live use up to 28 December 2026

21 transactions: deployment, 4 role grants and 16 actions. 2 batches (106 packs), 4 boxes sent (2 accepted, 1 rejected, 1 cancelled), 2 packs sold, 1 recall that was proposed for clearing on 24 December and cleared on 27 December. Counters: 106 registered, 104 active, 2 sold, 0 on hold.
