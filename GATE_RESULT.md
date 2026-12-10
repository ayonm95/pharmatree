# Gate 1 Result: PharmaTree v3 (Unit-and-Box), branch `v3-unit-box`

Date: 2026-12-10. Database checks ran on OrbStack Docker with throwaway Postgres 16 containers.
Nothing was deployed, nothing touched Sepolia, and no `deployments/*.json` was changed.

## Commits on `v3-unit-box`

| Commit | Subject |
|---|---|
| dfa8c3b | feat(contract): add PharmaTreeV3 unit-and-box contract with tests |
| 2895b0b | feat(db): add migration 004 for V3 schema, indexer, and signer vault |
| 0103669 | feat(api): add /api/v3 routes and shared V3 libraries |
| 01d46b4 | feat(ui): add V3 pack, ship, receive, and box pages with e2e flows |
| 6bf44ac | ci: wire V3 tests and security negative checks into CI |
| 07d53bb | docs: record V3 unit-and-box progress and security notes |
| 002468a | fix(v3): health probes v3 contract and widen v3 target_id for batch create |
| 50da32b | evidence: record migration 004 rehearsal on throwaway Postgres |
| 29c2fd7 | docs: sync test-count markers to Vitest 820 and Hardhat 123 |

Commit messages carry no AI co-author or session trailers, because the project CLAUDE.md forbids them.

## Failures found and fixed

1. **Health route probed the v2 contract in v3 mode.** `/api/health` called `unitCounter()` on the Sepolia v2 address, so the v3 harness got 503 and timed out. Fixed to probe `batchCounter()` on the v3 address when v3 is enabled. Regression test: `frontend/test/healthRouteV3.test.ts` (4 tests; the 3 v3 cases failed before the fix).
2. **Batch creation overflowed `target_id`.** `targetId = actor:gtinHash:lotHash` is 176 characters and `v3_operations.target_id` was `VARCHAR(128)`, so every `createBatch` returned 500. Widened `target_id` to `VARCHAR(256)` in migration 004, which is not yet deployed. Regression test: `frontend/test/v3TargetIdWidth.test.ts`.
3. **Doc-count drift.** `check-doc-counts.mjs` reported DRIFT: PROGRESS.md marker differed from README and the Vitest total was 820, not 807. Synced the markers and the enforced headlines from tool output: Vitest 820 (47 files), Hardhat 123, oracle 63, markup 283.
4. **Harness diagnostics.** The v3 harness discarded Next.js stderr at teardown, which hid cause 2. It now prints the captured stderr tail on teardown.

## Gate 1 commands

| # | Command (working dir) | Exit | Result |
|---|---|---|---|
| 1 | `npm test` (backend; `hardhat test`) | 0 | 123 passing, 0 failing |
| 2 | `npx ts-node scripts/run-v3-mutation-proof.ts` (backend) | 0 | 10/10 mutations caught, 0 survived. The script restores `PharmaTreeV3.sol`; the tree was clean afterwards. |
| 3 | `uvx --from slither-analyzer slither . --compile-force-framework hardhat --filter-paths node_modules --json <report>` (backend) | 255 | Findings reported (79 detectors: 0 Critical, 0 High, 7 Medium, 19 Low, 53 Informational). CI masks this exit with `\|\| true`. |
| 3b | `python3 scripts/check-slither-triage.py <report> backend/slither-triage.json` | 0 | PASS: all 7 Medium+ findings triaged |
| 4 | `npm run lint --workspace=frontend` | 0 | clean |
| 5 | `npx tsc --noEmit` (frontend) | 0 | 0 errors |
| 6 | `npm run build --workspace=frontend` | 0 | compiled; `next/font` needed no network |
| 7 | `npx vitest run` (frontend, DATABASE_URL unset, as in CI) | 0 | 47 files; 820 tests: **810 passed, 0 failed, 10 skipped** (the DB-gated ones) |
| 8 | `node scripts/audit-tests.mjs --report <json> --max-markup-share 0.39` | 0 | pass |
| 9 | `node scripts/check-doc-counts.mjs --vitest-json <json> README.md PROJECT_DOCUMENTATION.md PROGRESS_TRACKER.md PROGRESS.md` | 0 | OK (4 files). Before the fix it was exit 1 (DRIFT). |
| 10 | `bash scripts/check-security-negatives.sh` | 0 | all security negative controls passed |
| 11 | `npx playwright test e2e/v3-browser-flows.spec.ts --trace off` (frontend) | 0 | **27 passed**, 0 failed. No `vibrate` errors in the output. `audio-alerts.ts` already gates `navigator.vibrate` on user activation. |

Skipped counts: with DATABASE_URL unset, the full Vitest run skips 10 tests, all DB-gated (`postgresConcurrency.test.ts` and the live-DB block of `v3PostgresConcurrency.test.ts`).

## Postgres and integration checks (task 2 and 3)

- **CI Postgres set** (`npm run db:migrate`, then `postgresConcurrency`, `v3PostgresConcurrency`, `v3IndexerRebuild`, `schemaInitIdempotency`), DATABASE_URL on `pt_test` (postgres:16-alpine, localhost:55432): **44 passed, 0 failed, 0 skipped**, exit 0.
- **Full Vitest with DATABASE_URL set:** 10 failed, 804 passed. These are non-DB tests that assume the variable is unset (for example `driverSelection`, `posSellOutcomeHint`, `quotaAccounting`, `sealVerifier`). CI does not set DATABASE_URL for the main Vitest step, so this is a test-environment interaction, not a regression. The DB-gated tests are run in their own CI job.
- **Negative control (SQL level):** with `idx_v3_one_active_box_per_unit` dropped, two active `v3_box_members` rows for one unit were accepted. With the index restored, the duplicate was rejected with `23505`. The suite's `beforeAll` re-runs migrations and recreates the index, so an external drop can't be exercised through the suite alone. The in-file mutation test covers that path and passed.
- **v3 integration harness** (`npm run test:integration:v3`, Hardhat node, `next build`, Postgres): exit 0. Batch → 100 units registered → 10 boxes packed and sealed → ship → receive VERIFIED → POS verify 5 tiers → sell → idempotent replay → custody history.
  - **Phase 6:** `reconcile-v3-db-chain.ts` parity passed (1 batch, 10 boxes, 100 units, 0 mismatches). `rebuild-v3-db.ts` parity passed from `v3_events` and from live chain logs, both with sha256 `45751b36…4ff1b`.
- **Migration 004 rehearsal:** see `evidence/v3-migration-rehearsal-2026-12-10.txt`. v2 rows survived with an identical checksum; 44/44 DB tests pass on the migrated database.

## Not run

- `npm run test:integration` (the v2 real-integration harness, CI step) was not run in this pass.
- The Neon-branch migration rehearsal is a user step.
- Nothing was pushed, and no PR was opened.

## Remaining for the user

- Safe signer swap
- Deploy through the Safe
- Role grants
- Source verification
- Live proof
- Neon-branch rehearsal of migration 004
- Push and PR (not done here, as requested)
