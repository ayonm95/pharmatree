# Sepolia DISPENSER_ROLE grant and v3 live proof: pending owner

Status: RUN by the owner in their Terminal on 2026-12-10. Transcript: evidence/v3-sepolia-live-2026-12-10.txt.
Contract: PharmaTreeV3 `0xD656ac2d6888fBa8e84b71cDecCE0c72264f5e9B` (Sepolia, chainId 11155111)
Safe: `0x0804201DF0d4Be73C24bf2dc1BADed2E14973811` (threshold 2 of 3)
Handler and dispenser wallet: `0xe88a5608B536BCc9d557823234BacA9a00F2540B`

Already done (see `evidence/v3-sepolia-grants-2026-12-10.txt`): MANUFACTURER_ROLE and HANDLER_ROLE granted through the Safe.
Still missing: DISPENSER_ROLE for the handler wallet. The live proof stops until it is granted.

## One command (paste into your own Terminal)

```bash
cd "/Users/ayon/Downloads/all projects/pharma-monorepo/backend" && set -a && . ./.env && set +a && export NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT=0xD656ac2d6888fBa8e84b71cDecCE0c72264f5e9B && node scripts/sepolia-grant-dispenser.js && npx ts-node scripts/verify-v3-live.ts --out "/Users/ayon/Downloads/all projects/pharma-monorepo/evidence/v3-sepolia-live-2026-12-10.txt"
```

What it does:
1. Signs a Safe transaction with the manufacturer/deployer key and the handler owner key, then submits it. It grants DISPENSER_ROLE to the handler on the v3 contract. It does nothing if the role is already granted.
2. Runs the v3 live proof and writes the transcript to `evidence/v3-sepolia-live-2026-12-10.txt`.

## What success looks like

- Step 1 prints one line: `DISPENSER_ROLE safe nonce <n> tx 0x<hash> status 1 hasRole true`
  (or `DISPENSER_ROLE already granted to handler; nothing to do`).
- Step 2 prints the on-chain proof transcript and exits with code 0.

## What failure looks like

- `ERR signing key is not a Safe owner`: the env file keys do not match the Safe owners. Stop; nothing was sent.
- `ERR ...` from step 1 with `status 0` or a revert: the Safe transaction failed. Copy the full line.
- `Missing on-chain roles (mfr=true, rxHandler=true, rxDispenser=false)` from step 2: step 1 did not grant the role. Re-check step 1's output first.
- `SEPOLIA_RPC_URL` or `Live Sepolia mode requires ...` errors: the env file is missing a value. Do not paste values anywhere.

Record the grant transaction hash from step 1 in `evidence/v3-sepolia-grants-2026-12-10.txt` after it runs.

## Not part of this command

- No Vercel environment change.
- No production Neon change.
- No PR #31 merge. It stays open until its Vercel check passes and the base branch policy allows the merge.
