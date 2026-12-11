# Agent Guidelines — PharmaTree Monorepo

## Package Manager
Use **npm**: `npm install`, `npm run dev`, `npm test`, `npm run test:frontend`, `npm run build`

## File-Scoped & Verification Commands
| Task | Scope | Command |
|------|-------|---------|
| Smart Contract Tests | Single File | `cd backend && npx hardhat test test/PharmaTree.test.ts` |
| Frontend Unit Tests | Single File | `cd frontend && npx vitest run test/chainUnit.test.ts` |
| Full Test Suite | Monorepo | `npm run test:all` |
| App chain flows | Local node | `cd backend && npx hardhat node`, then `cd frontend && CHAIN_INT=1 npx vitest run` |
| App chain flows | Local node | `cd backend && npx hardhat node`, then `cd frontend && CHAIN_INT=1 npx vitest run` |
| Linter | Frontend | `npm run lint --workspace=frontend` |
| Turbopack Build | Frontend | `npm run build --workspace=frontend` |
| Codebase Memory | Graph | MCP `codebase-memory-mcp` (`index_repository`, `detect_changes`) |
| Persistent Memory | State | MCP `claude-mem` (`save_memory`, `work_state_write`) |

## Operational Protocols
- **Progress Tracker & Docs**: Always update `PROGRESS_TRACKER.md` with completed work, commit hashes, and upcoming tasks after each phase and before pushing to git.
- **Git Push Verification**: If tests pass and features are confirmed, update `README.md`, `PROJECT_DOCUMENTATION.md`, and push to both `origin main` and `public-repo main`.
- **Zero Secrets**: Never stage `.env`, private keys, or credentials.
- **Zero AI Co-Authorship Invariant**: Antigravity, Copilot, or any AI assistant must NEVER be added as an author, co-author, contributor, or git trailer in any commit message (e.g. no `Co-Authored-By: ...`), commit header, PR description, or documentation. All commits pushed to GitHub or remote repositories must exclusively be authored and committed by the user (`ayonm95`).
- **Invariant Conservation**: registered packs never exceed a batch's declared count and a pack sells once; both are enforced by the contract and its tests.
- **Wallet-only design**: no server, database, API keys or server signer. Every action is one wallet transaction; state is read from contract events (`frontend/src/lib/chain`).
- **Contract address**: the app reads it from `frontend/src/deployments/sepolia.json`. After changing the contract, redeploy, update the manifests and regenerate `frontend/src/lib/chain/abi.json`.
- **Post-Push Memory Synchronization**: Immediately following git push to both remotes, run `index_repository` on `codebase-memory-mcp` and save task milestones in `claude-mem` (`save_memory`, `work_state_write`).

