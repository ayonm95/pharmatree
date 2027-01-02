# Progress

## Now
- Production (pharmatree.vercel.app) runs `pharmatree/main` `0a58a19` (PR #46), wallet-only v3, contract `0x6827E72fa500b682e5954535269F2b85E3A3196F` (block 12313934).
- IEEE paper: Draft 6 (kept outside the repo, beside Drafts 4 and 5) is the owner's own text in the IEEE two-column layout, 6 pages, with a PDF. It describes only this version. Its numbers and how to repeat them: `evidence/paper-2026-12-28/`.
- The repo holds only the current version. Older builds are in git history and in 16 old branches on GitHub.
- On chain nothing is recalled or on hold: the recall of batch 1 was cleared on 2026-12-27. 106 packs registered, 104 active, 2 sold.
- Old local branches `chore/post-merge-notes` and `docs/progress-after-pr44` are contained in it.
- Left untracked on purpose: `.claude/launch.json` (local dev servers) and `evidence/branch-protection-before-pr31-2026-12-10.json` (live settings still match it).
- `report/`, remote `origin` (ayonm95/Pharma, older diverged repo) and Vercel env vars are left as they are (owner, 2026-12-11).

## Next
- [ ] Owner: revoke the RPC provider key used until October 2026 (it is in git history), then delete the old branches.
- [ ] Owner: push `fix/security-hardening` when ready; turn on Dependabot alerts; move the contract admin to its own wallet.
- [ ] Later: Hardhat toolbox 7 (Hardhat 3) clears the remaining low and moderate backend advisories.
- [ ] Optional: refresh the ledger snapshot between deploys; the background read grows by about 7,200 blocks a day.
- [ ] Owner checks the Vercel deployment with MetaMask.
- [ ] Optional, owner decides: remove the old server's Vercel env vars (of those set there the app reads only `NEXT_PUBLIC_RPC_URL` and `NEXT_PUBLIC_CHAIN_ID`); delete the leftover Neon branch `preview/docs/ieee-paper-current-version`; disconnect Upstash (created through Vercel, so check first whether uninstalling deletes its data).
- [ ] Owner: read IEEE Draft 6; after any edit, export the PDF from Word or Google Docs.
- [ ] Optional, owner decides: delete the 16 old branches on GitHub that still hold the old server code.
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
- 2026-12-24 · owner · `AGENTS.md` (`CLAUDE.md` links to it) holds project rules only; `PROGRESS.md` is the only tracker.
- 2026-12-26 · owner · `ayonm95/pharmatree` is public on purpose — never commit anything that should stay private.
- 2026-12-28 · owner · the IEEE paper describes only the current version: no commits, older versions or PostgreSQL — keeps it simple. The hidden scratch code and gas-free sales left the paper because this version does not have them.
- 2026-12-29 · owner · the repo holds only the current version: retired contract, its 70 tests, logs from before 2026-12-11, the operations audit, the old tracker and old addresses are gone — the paper links here. Git history keeps them.
- 2026-12-29 · owner · Neon disconnected from Vercel, the database itself stays in the Neon account — the app uses no database.

## Gotchas
- A new RPC host must be added to `frontend/src/lib/rpcEndpoints.ts` or set as `NEXT_PUBLIC_RPC_URL` at build time; the CSP blocks any other.
- CI needs Node 22: the Hardhat engine (`edr`) no longer supports 20.
- Helpers used by loading skeletons must not be exported from a `"use client"` file: the page then returns 500 on direct load, while in-app navigation and `tsc` look fine.
- After resetting a local chain, clear `pharmatree:ledger*` in localStorage or the app shows "Could not read the blockchain".
- `deploy-v3.ts --update-manifests` overwrites the active v3 entry; earlier addresses are only in git history (owner, 2026-12-29).
- `backend/scripts/run-v3-mutation-proof.ts` matches exact source text; run it after contract edits (not in CI).
- Regenerate `frontend/src/lib/chain/abi.json` from the Hardhat artifact after any contract change.
- `deploy-v3.ts` defaults the admin to the old Safe on Sepolia; set `SAFE_ADMIN_ADDRESS` to the deployer to grant roles directly.
- Keep the CI job name "CI Security & Test Gate": branch protection requires it.
- Local browser testing needs `NEXT_PUBLIC_CHAIN_ID=31337` (the CSP allows the local node only then).
- `frontend/package-lock.json` needs `--legacy-peer-deps` to regenerate on its own.
- Production deploys from `ayonm95/pharmatree` main (remotes `pharmatree`/`public-repo`; **public**). `git push origin` also pushes there.
- That repo does not allow auto-merge; merge after "CI Security & Test Gate" passes.
- Releasing held packs does not lift a batch recall: QA proposes clearing, 24 h pass, then the admin confirms.
- Sepolia gas is up to 5 times Hardhat's for actions that create records, since its October 2026 upgrade (EIP-8037). Use `evidence/paper-2026-12-28/measure-gas.mjs` for real figures.
- `backend/slither-triage.json` is empty on purpose: the CI check fails on entries that match no finding, and all 7 were in the retired contract.
- Until 2026-12-29 the Neon link restarted Vercel's first preview of a PR (the check shows "Canceled from the Vercel Dashboard") and blocked previews at 10 database branches. It is disconnected; if either still happens, look for another cause.
- Printing a Word preview to PDF can lose the paper's layout (the PDF of 2026-12-30: one column, Arial, 16 pages). Export from Word or Google Docs.

## Log
### Recent
- 2027-01-02 14:35 · claude · fix/security-hardening · "fix(security): update packages, tighten CSP and pin CI tools"
  What: owner approved the repo fixes from the security check, no push; npm updates plus overrides for `ws`, `lodash`, `tmp`, `serialize-javascript`; CSP allows only our own scripts and the RPC hosts; CI actions, uv, Semgrep, Slither and the Gitleaks checksum pinned, CI on Node 22; Gitleaks rule for RPC provider keys | Files: package files, ci.yml, .gitleaks.toml, .gitleaksignore, next.config.ts, rpcEndpoints.ts, check-security-negatives.sh | Verified: 40/40 contract tests incl. fuzz, 43/43 app tests, lint, tsc, build, security negatives, Slither and Semgrep gates, every page in a production build with no CSP error; npm audit 0 in root and frontend, no high or critical in backend. Not verified: the workflow on GitHub, a real wallet transaction.
- 2027-01-02 10:11 · claude · docs/progress-after-pr46 · "docs(progress): record IEEE Draft 6"
  What: owner wrote their own version of the paper and asked for the IEEE format, spelling only, and whatever it mentions but lacks; kept the wording, added the figures, tables, algorithm, references and missing sections from Draft 5, and corrected 9 facts that disagreed with the contract or the tables (for example 11.6, not 1.66, million gas for a batch of 100) | Files: PROGRESS.md (paper outside the repo) | Verified: word-by-word comparison with the owner's file, DOCX validation, every reference, figure and table cited, numbers against the tables, page layout with a renderer that breaks the Draft 4 file as Google Docs does. Not verified: opened in Word or Google Docs itself.
- 2027-01-02 10:15 · claude · docs/progress-after-pr46 · "docs(progress): record security check"
  What: owner asked for a check for leaked keys and commits by others; no code changed | Files: PROGRESS.md | Verified: every git object and PR ref searched for the local wallet keys (none found), gitleaks with default rules, live bundle 18 chunks clean, contract read, npm audit. Not verified: whether the old RPC key still works; no tests run.
- 2026-12-29 19:50 · claude · docs/progress-after-pr46 · "docs(progress): record Neon disconnected from Vercel"
  What: owner approved and signed in; removed the connection in the Neon Console (project settings, Vercel, Disconnect). It is Neon's connectable-account type, so this does not delete the database | Files: PROGRESS.md | Verified: Neon lists no Vercel connection, the production branch is no longer locked by Vercel and has the same size, 8 live pages 200. Not verified: that PR previews no longer restart (shows on the next PR).
- 2026-12-29 19:30 · claude · main · 0a58a19 (PR #46)
  What: at the owner's request removed `PharmaTree.sol` with its 4 test files and fixture, 46 logs and the operations audit of the server build, `PROGRESS_TRACKER.md` and the old addresses in the three `sepolia.json` files; moved the two forwarder checks only the old tests had (forged signature, faked sender) into the current ERC-2771 test; rewrote backend/README for the contract in use, trimmed the Vercel note; owner approved push, PR and merge | Files: backend, evidence, deployments, frontend/src/deployments, READMEs, AGENTS.md | Verified in a clean copy: `npx hardhat test` 40/40 incl. 800,000 fuzz steps, same coverage as in the paper, compiles without the old contract, 43/43 app tests, lint, tsc, build with a live ledger snapshot, size, security negatives. CI: all 8 checks pass, Slither 0 high or medium. After the merge: 8 live pages 200, one sold and one unsold pack looked up correctly, old addresses gone from the site's scripts.
- 2026-12-28 16:10 · claude · docs/ieee-paper-current-version · "docs(evidence): add measurements behind the IEEE paper"
  What: owner asked for a paper on the current version only and why 10 PostgreSQL tests showed as skipped (they belonged to the old server build, removed in PR #37); rewrote the paper as Draft 5, redrew its figures and re-measured everything on `fc782a5` | Files: evidence/paper-2026-12-28, PROGRESS.md | Verified: 40/40 contract tests incl. 800,000 fuzz steps, 43/43 app tests, 10/10 mutations, coverage, gas on Sepolia rules, on-chain history; file passes DOCX validation, 6 pages in a preview matched to the Draft 4 PDF. Not verified: layout in Word or Google Docs itself.
- 2026-12-26 22:25 · claude · docs/progress-after-pr44 · "fix(quality): say what a recalled batch is waiting for"
  What: owner saw batch 1 still red after releasing its packs; the chain does say recalled, so the page now explains the remaining step; deleted 9 leftover Neon preview branches (owner approved) that blocked the Vercel check | Files: BatchHead, QaTab, test/recallNote | Verified: batchInfo(1) on Sepolia, lint, tsc, 37 Vitest (6 local-chain tests skipped), build. Not verified: Confirm clear with the admin wallet.
- 2026-12-26 20:35 · claude · docs/progress-after-pr44 · "docs(progress): log IEEE paper check"
  What: checked the IEEE paper draft (kept outside the repo) against commit `39db6aa`, its tests, Sepolia and the cited sources; saved a corrected copy and a tracked-changes copy beside it; at the owner's request added one sentence (Section V-C) saying the live portal runs a later version, then wrote the abstract and conclusion from the paper's own text | Files: PROGRESS.md | Verified: 123 Hardhat and 814/824 Vitest re-run at `39db6aa`, gas table, on-chain sizes and roles, DOIs; both files pass DOCX validation. Owner confirmed it fits the 7-page limit; the first Google Docs PDF has 6 pages and its text matches the Word file. Not verified: gazette text of G.S.R. 554(E).

### Earlier
- 2026-12 · claude: v3 unit-and-box contract merged (PR #31) and deployed to Sepolia; roles read from v3 and QA view (PR #36); audit of failing operations and simplification plan; wallet-only rewrite with one-transaction contract, server, DB, keys and GS1 removed (PR #37); v3 redeployed to Sepolia with roles granted and released to production; every page redesigned around the pack sheet, saved records drawn first for speed, Roles for the admin only (PR #44); outdated agent rules removed.
- 2026-11 · antigravity: v2 hardening, live sales path, monitoring, evidence packs (details: `git show fc782a5:PROGRESS_TRACKER.md`).
