# Progress

## Now
- Production (pharmatree.vercel.app) runs `pharmatree/main` `407bc32` (redesign, PR #44), wallet-only v3, contract `0x6827E72fa500b682e5954535269F2b85E3A3196F` (block 12313934). Local `main` matches it.
- PR #45 (Quality page explains what a recalled batch waits for, plus tracker notes) goes to production when merged.
- On chain, batch 1 (DEMO-1) is still recalled; clearing was proposed and the 24 h wait ended 2026-12-25, so only the admin wallet's Confirm clear is left.
- Old local branch `chore/post-merge-notes` is contained in it.
- Left untracked on purpose: `.claude/launch.json` (local dev servers) and `evidence/branch-protection-before-pr31-2026-12-10.json` (live settings still match it).
- `report/`, remote `origin` (ayonm95/Pharma, older diverged repo) and Vercel env vars are left as they are (owner, 2026-12-11).

## Next
- [ ] Optional: refresh the ledger snapshot between deploys; the background read grows by about 7,200 blocks a day.
- [ ] Owner, with the admin wallet (`0x6537…1537`): Quality > batch 1 > Confirm clear.
- [ ] Owner checks the Vercel deployment with MetaMask.
- [ ] After merge: remove unused Vercel env vars, disconnect Neon and Upstash (needs owner approval); this also ends the Neon branch limit for good.
- [ ] Owner: export the IEEE paper's PDF from Google Docs once more; the first export was checked and its layout flaws are fixed in the Word file.
- [ ] Later: update `report/` (paper, slides) for the wallet-only design.

## Decisions
- 2026-12-11 · owner · wallet-only v3 with v2-style actions; no tenant keys, sandbox, GS1 or server keys — simpler to test and showcase.
- 2026-12-11 · owner · one wallet confirmation per action — contract changed, new address, no v2 data carried over.
- 2026-12-11 · claude · app reads the address only from `frontend/src/deployments/sepolia.json` — stale env vars cannot redirect it.
- 2026-12-24 · owner · no pushes until the owner says so; design choices are up to the agent.
- 2026-12-24 · claude · each batch is drawn as a sheet with one cell per real pack; shape as well as colour shows state; recalled or expired packs are never green — the ledger itself is the visual identity.
- 2026-12-24 · claude · plain CSS in `frontend/src/styles`, one typeface (Archivo) — no new dependency.
- 2026-12-24 · owner · Roles is shown to the admin wallet only, for now. Interface only: roles are public on chain and the contract enforces them.
- 2026-12-24 · claude · pages draw saved records first, then refresh; `/verify` and Sell wait for the live read — a pack verdict must never come from old data.
- 2026-12-24 · owner · `AGENTS.md` (`CLAUDE.md` links to it) holds project rules only; `PROGRESS.md` is the only tracker, `PROGRESS_TRACKER.md` is an archive.
- 2026-12-26 · owner · `ayonm95/pharmatree` is public on purpose — never commit anything that should stay private.
- 2026-12-26 · owner · the IEEE paper stays on commit `39db6aa` and only notes that the live portal runs a later version — its results were measured on that commit.

## Gotchas
- Helpers used by loading skeletons must not be exported from a `"use client"` file: the page then returns 500 on direct load, while in-app navigation and `tsc` look fine.
- After resetting a local chain, clear `pharmatree:ledger*` in localStorage or the app shows "Could not read the blockchain".
- `deploy-v3.ts --update-manifests` overwrites the active v3 entry; record the old address as `PharmaTreeV3Previous` by hand.
- `backend/scripts/run-v3-mutation-proof.ts` matches exact source text; run it after contract edits (not in CI).
- Regenerate `frontend/src/lib/chain/abi.json` from the Hardhat artifact after any contract change.
- `deploy-v3.ts` defaults the admin to the old Safe on Sepolia; set `SAFE_ADMIN_ADDRESS` to the deployer to grant roles directly.
- Keep the CI job name "CI Security & Test Gate": branch protection requires it.
- Local browser testing needs `NEXT_PUBLIC_CHAIN_ID=31337` (the CSP allows the local node only then).
- `frontend/package-lock.json` needs `--legacy-peer-deps` to regenerate on its own.
- Production deploys from `ayonm95/pharmatree` main (remotes `pharmatree`/`public-repo`; **public**). `git push origin` also pushes there.
- That repo does not allow auto-merge; merge after "CI Security & Test Gate" passes.
- Vercel check stuck on "deploying" while the build is READY: Neon adds a database branch per preview git branch and the free plan stops at 10. Delete old `preview/*` Neon branches, then push again.
- Releasing held packs does not lift a batch recall: QA proposes clearing, 24 h pass, then the admin confirms.

## Log
### Recent
- 2026-12-26 22:25 · claude · docs/progress-after-pr44 · "fix(quality): say what a recalled batch is waiting for"
  What: owner saw batch 1 still red after releasing its packs; the chain does say recalled, so the page now explains the remaining step; deleted 9 leftover Neon preview branches (owner approved) that blocked the Vercel check | Files: BatchHead, QaTab, test/recallNote | Verified: batchInfo(1) on Sepolia, lint, tsc, 37 Vitest (6 local-chain tests skipped), build. Not verified: Confirm clear with the admin wallet.
- 2026-12-26 20:35 · claude · docs/progress-after-pr44 · "docs(progress): log IEEE paper check"
  What: checked the IEEE paper draft (kept outside the repo) against commit `39db6aa`, its tests, Sepolia and the cited sources; saved a corrected copy and a tracked-changes copy beside it; at the owner's request added one sentence (Section V-C) saying the live portal runs a later version, then wrote the abstract and conclusion from the paper's own text | Files: PROGRESS.md | Verified: 123 Hardhat and 814/824 Vitest re-run at `39db6aa`, gas table, on-chain sizes and roles, DOIs; both files pass DOCX validation. Owner confirmed it fits the 7-page limit; the first Google Docs PDF has 6 pages and its text matches the Word file. Not verified: gazette text of G.S.R. 554(E).
- 2026-12-26 19:50 · claude · docs/progress-after-pr44 · "docs(progress): correct repo visibility"
  What: reviewed the leftover untracked files, corrected the repo visibility note (owner confirmed public) | Files: PROGRESS.md | Verified: remote `main` is 407bc32, no open PRs, live home page 200, branch protection identical to the snapshot.
- 2026-12-24 19:45 · claude · main · 407bc32
  What: merged PR #44 (redesign, faster loading, admin-only Roles, agent rules) and deployed | Files: PROGRESS.md | Verified: 8/8 PR checks; 8 live pages 200; live `/admin` closed to visitors. Owner reports having checked everything before the merge.
- 2026-12-24 · claude · feat/ui-redesign · "docs(agents): remove outdated and conflicting rules"
  What: dropped the duplicate command, the push-to-main rule, the second tracker and the unused claude-mem steps | Files: AGENTS.md, PROGRESS.md | Verified: CLAUDE.md link intact, index command run.
- 2026-12-24 19:15 · claude · feat/ui-redesign · "perf(app): show saved records first; roles for admin only"
  What: ledger kept between pages, drawn from cache or snapshot at once, newest 9,000 blocks read in one call; modals, Sell and Quality load on demand; Roles hidden and closed to non-admins | Files: useChainData, chain/load, nav, PharmaWalletView, AdminTab, OverviewTab, test/navAndSavedLedger | Verified: 39 Vitest incl. 6 on a local chain, lint, tsc, build; first-visit data 8.5-10.7 s (live site) to 0.1-2.2 s (local production build); Roles checked as visitor, admin and other wallet with a stand-in. Not verified: real MetaMask.
- 2026-12-24 16:55 · claude · feat/ui-redesign · "feat(ui): redesign around the pack sheet"
  What: matched local `main` to GitHub; redesigned every page, dialog, icon, phone navigation and dark mode; chain code and contract unchanged | Files: frontend/src, frontend/public, frontend/test | Verified: lint, build, 35 Vitest incl. 6 on a local chain; browser run of create/send/accept/reject/cancel/sell/hold/release/recall/grant with a stand-in wallet; contrast and phone overflow; Sepolia read. Not verified: real MetaMask, printed labels, other browsers.
- 2026-12-11 · claude · main · 27367bd
  What: merged PR #37 and deployed to production; retargeted mutation proof (local) | Files: PROGRESS.md, backend/scripts | Verified: 8/8 PR checks, live pages 200, /pack redirects, new address in live bundle, 10/10 mutations. Not verified: MetaMask actions on the live site, QA on Sepolia.

### Earlier
- 2026-12 · claude: v3 unit-and-box contract merged (PR #31) and deployed to Sepolia; roles read from v3 and QA view (PR #36); audit of failing operations and simplification plan (docs/); wallet-only rewrite with one-transaction contract, server, DB, keys and GS1 removed (PR #37); v3 redeployed to Sepolia with roles granted.
- 2026-11 · antigravity: v2 hardening, live sales path, monitoring, evidence packs (details in PROGRESS_TRACKER.md).
