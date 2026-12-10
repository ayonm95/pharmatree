<!-- test-counts: total=1006 pr=943 vitest=820 hardhat=123 oracle=63 markup=283 -->
# Progress

## Now
- Branch `main` at `1a7b0a8` (= `pharmatree/main`). Production `https://pharmatree.vercel.app` serves it; `/api/ready` returns 200, `ready: true`.
- Active v3 (Sepolia): `0xbdD3260cA27e36A53B418B64a63F9DECE753bC92`, deploy block 12309978. Default admin `0x65371f…` (manufacturer key). Roles: MANUFACTURER `0x65371f…`; HANDLER and DISPENSER `0xe88a56…`; QA `0x1589df…`.
- Live proof passes on the active v3 (batch, units, seal, ship, EIP-712 receive, exception, sale, conservation).
- Superseded: v3 `0xD656ac2d…5e9B` (kept as `PharmaTreeV3Previous`). Legacy v2: `0x3f8E34B3…07Cc`.
- Migration 004 is applied on production Neon (readiness: applied 001–004, pending none).
- Open: `READY_TOKEN` and `SIGNER_ENCRYPTION_KEY` were pasted into chat; rotate both (see Next).
- Not ours, left untracked: `evidence/branch-protection-before-pr31-2026-12-10.json`.

## Next
- [ ] Rotate `READY_TOKEN` and `SIGNER_ENCRYPTION_KEY` (both pasted in chat); update Vercel and redeploy.
- [ ] Physical thermal label print and scanner test (≥99% first-scan success on unit DataMatrix/QR and box SSCC-18/QR).
- [ ] Deploy the Cloudflare Worker uptime probe (`scripts/monitor-worker.mjs`, `wrangler.toml`); set `STATE`, `ALERT_WEBHOOK`, `HEARTBEAT_URL` in the Cloudflare dashboard.
- [ ] Authenticated live Sepolia sale on production with `POS_TENANT_KEY` (verify → sell → verify, plus 409 replay).

## Decisions
- 2026-12-10 · claude · Fresh v3 deploy with the manufacturer key as default admin, instead of a Safe admin transfer — user says Safe `0x0804…3811` is not theirs; handoff's deployer `0x1589df…` has no key in the local env.
- 2026-12-10 · claude · QA_ROLE granted to `0x1589df…` (user-named QA address) and manifest `qaAuditor` set to match — `/api/ready` requires QA_ROLE for the manifest `qaAuditor`.
- 2026-12-10 · claude · `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT` added to Vercel production and preview — `checks.env` fails without it.
- 2026-12-10 · claude · `pharmatree` is the project remote (PRs #31–#34). `origin` (`ayonm95/Pharma`) is an older repo without v3 — do not sync `main` to it.

## Gotchas
- `/api/ready` public body is `{ready, status, commitSha}` only. Per-check detail needs header `x-ready-token` = `READY_TOKEN`; without that Vercel variable the detail is unreachable.
- `NEXT_PUBLIC_*` values are build-time: after changing them in Vercel, redeploy (`create_deployment` with `deploymentId` and `withLatestCommit`).
- `gh pr merge --auto` is not allowed on `ayonm95/pharmatree`: wait for checks, then merge manually.
- GitHub GraphQL `gh pr create` can return a server error. Retry, or open `…/pull/new/<branch>`.
- One live-proof run failed on a forwarder signature (suspected stale nonce read); re-run passed. Root cause not confirmed.
- `vercel.env` (gitignored) still holds the old v2 and v3 addresses.

## Log
### Recent
- 2026-12-10 23:30 · claude · main · 1a7b0a8
  What: fresh PharmaTreeV3 `0xbdD3…3bC92` on Sepolia; roles granted; Etherscan verified; live proof passed. Vercel env updated (contract, deploy block, `NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT`). PR #33 (8508db9) and PR #34 (1a7b0a8) merged. Prod redeployed; `/api/ready` 200. | Files: `deployments/sepolia.json` (+ backend/frontend copies), `backend/scripts/sepolia-grant-dispenser.js`, README, PROJECT_DOCUMENTATION, PROGRESS_TRACKER, PROGRESS, `evidence/v3-fresh-deploy-*` | Verified: Hardhat 123 passing; doc counts OK; live proof passed; readiness 200.
- 2026-12-10 · claude · main · 56453db
  What: PR #32 merged (docs: final v3 status). | Verified: CI green on PR #32.
- 2026-12-10 · claude · main · 49af8b8
  What: PR #31 squash-merged, "PharmaTree v3 unit-and-box redesign". Local main reset to `pharmatree/main`. | Verified: CI 8/8 pass; Hardhat 123 passing.
- 2026-11-28 · claude · main · b13adb37
  What: post-deploy live proof and Gate 3 refresh (smoke 5/5, bundle scan clean, Playwright 21/21). | Verified: `evidence/smoke-2026-11-24b.txt`.

### Earlier
- 2026-11 · earlier agents: v2 hardening; gated `/api/ready`; Next.js 16.4.6 upgrade; branch protection; uptime monitor; Blocks A–F (audit, state machine, Gate 3 CLS/Axe); v3 contract and Sepolia proof work begun.
- 2026-12 · earlier agents: POS `PT1` serial propagation and recipient book (Dec 5); pending-transfer status and role flicker fix (Dec 9); v3 unit-and-box redesign Workstreams A–G verified local/CI (Dec 9–10).
