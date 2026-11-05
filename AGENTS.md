# Agent Guidelines — PharmaTree Monorepo

## Package Manager
Use **npm**: `npm install`, `npm run dev`, `npm test`, `npm run test:frontend`, `npm run build`

## File-Scoped & Verification Commands
| Task | Scope | Command |
|------|-------|---------|
| Smart Contract Tests | Single File | `cd backend && npx hardhat test test/PharmaTree.test.ts` |
| Frontend Unit Tests | Single File | `cd frontend && npx vitest run test/tierEvaluator.test.ts` |
| Full Test Suite | Monorepo | `npm run test:all` (291 tests passing: 93 Hardhat, 198 Vitest) |
| Linter | Frontend | `npm run lint --workspace=frontend` |
| Turbopack Build | Frontend | `npm run build --workspace=frontend` |
| Codebase Memory | Graph | MCP `codebase-memory-mcp` (`index_repository`, `detect_changes`) |
| Persistent Memory | State | MCP `claude-mem` (`save_memory`, `work_state_write`) |

## Operational Protocols
- **Progress Tracker & Docs**: Always update `PROGRESS_TRACKER.md` with completed work, commit hashes, and upcoming tasks after each phase and before pushing to git.
- **Git Push Verification**: If tests pass and features are confirmed, update `README.md`, `PROJECT_DOCUMENTATION.md`, and push to both `origin main` and `public-repo main`.
- **Zero Secrets**: Never stage `.env`, private keys, or credentials.
- **Invariant Conservation**: Strictly conserve $\Sigma Q \le parentQty$ and ensure all 5-tier checks pass before claiming task completion.

## Commit Attribution
AI commits MUST include:
```
Co-Authored-By: Antigravity <antigravity@google.deepmind>
```
