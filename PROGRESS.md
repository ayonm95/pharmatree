# Progress

## Now
- Branch `feat/v3-wallet-only` (not pushed): wallet-only v3 app, built and verified on a local chain.
- Sepolia still runs the old v3 contract; this app needs the new one (redeploy pending).
- Production (pharmatree.vercel.app, `39db6aa`) is unchanged and its dashboard actions still fail.

## Next
- [ ] Redeploy PharmaTreeV3 to Sepolia, grant roles, verify on Etherscan, run the live walkthrough.
- [ ] Owner checks the localhost preview; push and PR only when told.
- [ ] After merge: remove unused Vercel env vars, disconnect Neon and Upstash (needs owner approval).
- [ ] Update `report/` (paper, slides) for the wallet-only design.

## Decisions
- 2026-12-11 · owner · wallet-only v3 with v2-style actions; no tenant keys, sandbox, GS1 or server keys — simpler to test and showcase.
- 2026-12-11 · owner · one wallet confirmation per action — contract changed, new address, no v2 data carried over.
- 2026-12-11 · claude · app reads the address only from `frontend/src/deployments/sepolia.json` — stale env vars cannot redirect it.

## Gotchas
- Regenerate `frontend/src/lib/chain/abi.json` from the Hardhat artifact after any contract change.
- `deploy-v3.ts` defaults the admin to the old Safe on Sepolia; set `SAFE_ADMIN_ADDRESS` to the deployer to grant roles directly.
- Keep the CI job name "CI Security & Test Gate": branch protection requires it.
- Local browser testing needs `NEXT_PUBLIC_CHAIN_ID=31337` (the CSP allows the local node only then).
- `frontend/package-lock.json` needs `--legacy-peer-deps` to regenerate on its own.
- Remote `public-repo` is public; the 2026-12-11 audit doc describes weaknesses of the current production site.

## Log
### Recent
- 2026-12-11 · claude · feat/v3-wallet-only · a62e1a7 and later
  What: one-transaction contract changes; chain layer; screens; removed server, DB, keys, GS1, sandbox; slimmer CI; docs | Files: backend/contracts, frontend/src, .github, docs | Verified: 110 Hardhat, 30 Vitest, lint, build, Slither triage, bundle scan, browser click-through on local chain. Not verified: Sepolia, CI run on GitHub, Semgrep.
- 2026-12-11 · claude · docs/v3-operations-audit · d018445
  What: audit of failing operations and simplification plan | Files: docs/ | Verified: read-only Sepolia and production probes.

### Earlier
- 2026-12 · claude: v3 unit-and-box contract merged (PR #31) and deployed to Sepolia; roles read from v3 and QA view (PR #36).
- 2026-11 · antigravity: v2 hardening, live sales path, monitoring, evidence packs (details in PROGRESS_TRACKER.md).
