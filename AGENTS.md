# PharmaTree: project rules

Wallet-only medicine tracking on Sepolia. `backend/` is the Hardhat contract, `frontend/` the Next.js app. The shared global rules (tracker, git, code index) apply; this file adds only what is specific to this project.

## Commands (npm)
| Task | Command |
|------|---------|
| Contract tests, one file | `cd backend && npx hardhat test test/PharmaTreeV3.test.ts` |
| Frontend tests, one file | `cd frontend && npx vitest run test/chainUnit.test.ts` |
| App flows on a local chain | `cd backend && npx hardhat node`, then `cd frontend && CHAIN_INT=1 npx vitest run` |
| Lint | `npm run lint` |
| Build | `npm run build` |
| Everything | `npm run test:all` |

## Finding code
- Search the code index first (`codebase-memory-mcp`, project `Users-ayon-Downloads-all-projects-pharma-monorepo`), then open only the lines you need. It updates itself.
- If its tools are not connected: `codebase-memory-mcp cli search_graph --project <project> --name-pattern <name>`.
- Use plain search for exact text, CSS and config.

## Tracker and git
- `PROGRESS.md` is the only tracker. `PROGRESS_TRACKER.md` is an old archive: do not read or update it.
- Production deploys from `main` of remote `pharmatree` (ayonm95/pharmatree). Work on a branch and merge through a PR, only when the owner says so.
- Do not use `git push origin`: that remote also pushes to the older ayonm95/Pharma repo.
- The owner (`ayonm95`) is the only author. No AI co-author, trailer or attribution anywhere.
- Never stage `.env`, private keys or credentials.

## Invariants
- **Wallet-only**: no server, database, API keys or server signer. Every action is one wallet transaction; state is read from contract events (`frontend/src/lib/chain`).
- **Conservation**: registered packs never exceed a batch's declared count and a pack sells once; the contract and its tests enforce both.
- **Contract address**: read from `frontend/src/deployments/sepolia.json`. After changing the contract, redeploy, update the manifests and regenerate `frontend/src/lib/chain/abi.json`.
