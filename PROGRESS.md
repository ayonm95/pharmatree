# Progress

## Now
- Wallet-only v3 app is live: PR #37 merged as `27367bd`, production deployment ready at pharmatree.vercel.app.
- Local branch `chore/post-merge-notes` (mutation-script fix, this note) is not pushed.
- New contract on Sepolia `0x6827E72fa500b682e5954535269F2b85E3A3196F` (block 12313934), verified, roles granted, live walkthrough passed.
- `report/`, remote `origin` (ayonm95/Pharma) and Vercel env vars are left as they are (owner, 2026-12-11).

## Next
- [ ] Owner, in the preview with the QA wallet: release the 2 held demo packs and try a recall.
- [ ] Owner checks the Vercel deployment with MetaMask.
- [ ] After merge: remove unused Vercel env vars, disconnect Neon and Upstash (needs owner approval).
- [ ] Later: update `report/` (paper, slides) for the wallet-only design.

## Decisions
- 2026-12-11 · owner · wallet-only v3 with v2-style actions; no tenant keys, sandbox, GS1 or server keys — simpler to test and showcase.
- 2026-12-11 · owner · one wallet confirmation per action — contract changed, new address, no v2 data carried over.
- 2026-12-11 · claude · app reads the address only from `frontend/src/deployments/sepolia.json` — stale env vars cannot redirect it.

## Gotchas
- `deploy-v3.ts --update-manifests` overwrites the active v3 entry; record the old address as `PharmaTreeV3Previous` by hand.
- `backend/scripts/run-v3-mutation-proof.ts` matches exact source text; run it after contract edits (not in CI).
- Regenerate `frontend/src/lib/chain/abi.json` from the Hardhat artifact after any contract change.
- `deploy-v3.ts` defaults the admin to the old Safe on Sepolia; set `SAFE_ADMIN_ADDRESS` to the deployer to grant roles directly.
- Keep the CI job name "CI Security & Test Gate": branch protection requires it.
- Local browser testing needs `NEXT_PUBLIC_CHAIN_ID=31337` (the CSP allows the local node only then).
- `frontend/package-lock.json` needs `--legacy-peer-deps` to regenerate on its own.
- Production deploys from `ayonm95/pharmatree` main (remotes `pharmatree`/`public-repo`, private). `git push origin` also pushes there.
- That repo does not allow auto-merge; merge after "CI Security & Test Gate" passes.

## Log
### Recent
- 2026-12-11 · claude · main · 27367bd
  What: merged PR #37 and deployed to production; retargeted mutation proof (local) | Files: PROGRESS.md, backend/scripts | Verified: 8/8 PR checks, live pages 200, /pack redirects, new address in live bundle, 10/10 mutations. Not verified: MetaMask actions on the live site, QA on Sepolia.
- 2026-12-11 · claude · feat/v3-wallet-only · deploy commit
  What: redeployed v3 to Sepolia, granted roles, updated manifests (owner approved) | Files: deployments, evidence | Verified: Etherscan source; live create/send/accept/sell/reject/cancel receipts. Not run live: QA release, recall.
- 2026-12-11 · claude · feat/v3-wallet-only · a62e1a7 and later
  What: one-transaction contract changes; chain layer; screens; removed server, DB, keys, GS1, sandbox; slimmer CI; docs | Files: backend/contracts, frontend/src, .github, docs | Verified: 110 Hardhat, 30 Vitest, lint, build, Slither triage, bundle scan, browser click-through on local chain. Not verified: Sepolia, CI run on GitHub, Semgrep.
- 2026-12-11 · claude · docs/v3-operations-audit · d018445
  What: audit of failing operations and simplification plan | Files: docs/ | Verified: read-only Sepolia and production probes.

### Earlier
- 2026-12 · claude: v3 unit-and-box contract merged (PR #31) and deployed to Sepolia; roles read from v3 and QA view (PR #36).
- 2026-11 · antigravity: v2 hardening, live sales path, monitoring, evidence packs (details in PROGRESS_TRACKER.md).
