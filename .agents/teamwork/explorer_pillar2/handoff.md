# Handoff Report: Pillar 2 (Backend API, Edge & Infrastructure Review)

**Agent**: Explorer Pillar 2 (Backend API, Edge Infrastructure & Tenant Security Explorer)  
**Date**: 2026-11-04  
**Target Folder**: `/Users/ayon/Downloads/all projects/pharma-monorepo/.agents/teamwork/explorer_pillar2/`  

---

## 1. Observation

Direct code observations from reading the relevant source files and executing verification commands:

1. **Idempotency Timing Gap in POS Sell Route**:
   - In `frontend/src/app/api/pos/sell/route.ts`:
     - Line 168: `const existing = await getSaleByIdempotencyKey(idempotencyKey);`
     - Lines 250–435: Substantial async RPC calls occur (`getUnitDetails`, `isVendorAllowedForTenant`, `checkTenantDailyQuota`, `getBalance`, `forwarder.verify`, `staticCall` simulation).
     - Lines 437 & 579: `await recordSaleSubmitted(idempotencyKey, unitId, dispenseQty);` is only called immediately before on-chain execution.
     - Line 131: `const idempotencyKey = rawIdempotencyKey ? ... : null;` (header is optional).

2. **Tamper Seal Verification Bypass**:
   - In `frontend/src/lib/tierEvaluator.ts`:
     - Lines 311–313:
       ```ts
       } else if (cleanSecret === "pass" || cleanSecret.length >= 8) {
         tamperSealStatus = "verified";
       } else {
       ```
     - Line 328:
       ```ts
       tier5_tamperValid: tamperSealStatus === "verified" || tamperSealStatus === "consumed",
       ```
   - In `frontend/src/app/api/pos/verify/route.ts`:
     - Lines 203–212: `verifyUnitSeal()` correctly evaluates HMAC and returns `valid: false`.
     - Line 219: `evaluateTiers()` is called with `scratchSecret` and `sealRecord` (which is in state `"SEALED"`), but `sealResult` is not passed.
     - Result: `evalResult.authentic` evaluates to `true` and `tiers.tier5_tamperValid` evaluates to `true` for any string of length $\ge 8$.

3. **Neon Database Connection Pool and Advisory Lock**:
   - In `frontend/src/lib/db.ts`:
     - Line 13: `neonPool = new Pool({ connectionString: DATABASE_URL });` (no `max`, `idleTimeoutMillis`, or timeouts).
     - Lines 1158–1179:
       ```ts
       await client.query("SET lock_timeout = '15000'; SET statement_timeout = '30000';");
       await client.query("SELECT pg_advisory_lock($1);", [RELAYER_ADVISORY_LOCK_ID]);
       ...
       } catch (err) {
         console.warn("[RelayerLock] Advisory lock failed, falling back to in-process mutex:", err);
         if (client) { try { client.release(); } catch {} }
       }
       return inProcessRelayerQueue(action);
       ```
     - Lines 171–174: `initDbSchema()` contains 17 DDL queries and is called in 24 query functions on cold starts.
     - Lines 1641–1650: `consumeResetNonceDb` catches errors and falls back to `inMemoryUsedResetNonces.has(memoryKey)`.

4. **IP Extraction and Leftmost Splitting**:
   - In `frontend/src/lib/rateLimit.ts`:
     - Lines 92–99:
       ```ts
       rawIp =
         req.headers.get("x-vercel-forwarded-for") ||
         req.headers.get("x-real-ip") ||
         req.headers.get("cf-connecting-ip") ||
         req.headers.get("x-forwarded-for");
       const selected = rawIp ? rawIp.split(",")[0].trim() : "127.0.0.1";
       ```
     - Lines 48–70: `normalizeIp` maps `::ffff:x.x.x.x` to `0000:0000:0000:0000::/64`.
     - Line 84 in `frontend/src/app/api/pos/sell/route.ts`: Calls `checkRateLimit(req)` (in-memory only), bypassing `checkRateLimitAsync()`.

5. **Public Incident Data Exposure**:
   - In `frontend/src/app/api/pos/incident/route.ts`:
     - Lines 36–62: `GET` endpoint has no authentication check, querying and returning all columns from `incidents` table (including `vendor_address`, `terminal_id`, `latitude`, `longitude`, `raw_payload`, `notes`).

6. **Test Execution**:
   - Command: `npm --prefix frontend test`
   - Output: `6 passed (6), 67 passed (67), Duration 300ms`
   - Command: `npm test`
   - Output: `89 passing (986ms)`

---

## 2. Logic Chain

1. **Concurrency Race Condition (SEC-P2-001)**:
   - *From Observation 1*: `getSaleByIdempotencyKey` executes before contract reads, simulations, and wallet balance queries, while `recordSaleSubmitted` executes after.
   - *Reasoning*: Any two requests with the same idempotency key arriving within that latency window will both find no record in the database.
   - *Inference*: Both requests proceed past the idempotency guard and execute on-chain in sequence. For partial sales, this decrements inventory twice and creates two distinct child tokens, violating idempotency and causing double-dispensing.

2. **Cryptographic Tamper Seal Bypass (SEC-P2-002)**:
   - *From Observation 2*: In `tierEvaluator.ts`, any string of length $\ge 8$ sets `tamperSealStatus = "verified"`, setting `tier5_tamperValid = true` and `evalResult.authentic = true`.
   - *Reasoning*: Although `verifyUnitSeal` detects an invalid secret, `/api/pos/verify` constructs the response using `evalResult.tiers` and `evalResult.authentic`.
   - *Inference*: Consumers and cashiers scanning packaging with an arbitrary 8-character string receive an authentic verification badge, defeating the tamper-evident scratch seal mechanism.

3. **Database Fallback and Lockout Security (SEC-P2-003, SEC-P2-007)**:
   - *From Observation 3*: `db.ts` uses default pool settings and falls back to local memory when PostgreSQL fails.
   - *Reasoning*: Serverless environments allocate isolated memory per container. If connection pooling exhausts connections, new containers start with empty in-memory sets.
   - *Inference*: When `consumeResetNonceDb` or `getClientSealLock` fall back to empty memory, single-use administrative reset signatures can be replayed, and brute-force lockouts are bypassed. Furthermore, falling back to `inProcessRelayerQueue` on advisory lock timeouts causes concurrent on-chain execution with identical relayer nonces.

4. **Edge Security and Rate Limiting (SEC-P2-004, SEC-P2-005, SEC-P2-006)**:
   - *From Observation 4*: `getClientIp` takes `split(",")[0]` without verifying proxies, `pos/sell` ignores Upstash Redis, and `::ffff:` addresses collide into a single `/64` prefix.
   - *Reasoning*: Attackers can inject arbitrary IP addresses into `X-Forwarded-For` to bypass rate limits and demo allowances. In serverless deployments, in-memory rate limiting in `pos/sell` does not coordinate across lambdas. Dual-stack IPv4-mapped connections suffer DoS due to global prefix collision.

---

## 3. Caveats

- **Load Testing**: Concurrency race conditions were verified through static code analysis and state machine tracing. Live load-testing under high concurrency on an actual Sepolia testnet node was not executed to prevent gas depletion.
- **Hosting Environment Assumptions**: Findings related to `X-Forwarded-For` and serverless memory isolation assume standard modern cloud deployment (Vercel, AWS Lambda, or reverse-proxied containers). If a hardened custom reverse proxy strips all incoming headers and runs a single sticky container, IP spoofing and memory isolation risks are reduced, but architectural risks remain.
- **Relayer Key Storage**: Analysis focused on how `RELAYER_PRIVATE_KEY` is utilized in API handlers; hardware security module (HSM) or KMS integrations were outside the current codebase scope.

---

## 4. Conclusion

The backend API and edge architecture have solid foundational primitives but suffer from four structural vulnerabilities that require remediation prior to production launch:
1. **Idempotency Reservation Must Be Atomic**: `/api/pos/sell` must reserve the idempotency key in PostgreSQL before executing RPC calls, and must immediately persist `tx.hash` upon broadcast to prevent 409 deadlocks.
2. **Cryptographic Validation Must Be Authoritative**: Remove the `length >= 8` shortcut in `tierEvaluator.ts` and ensure `/api/pos/verify` fails when `verifyUnitSeal` fails.
3. **Fail-Closed Database Semantics for Security Primitives**: Replay nonces, lockouts, and relayer locking must fail closed when PostgreSQL is unavailable, rather than falling back to unshared local memory.
4. **Edge Ingress Hardening**: Transition `/api/pos/sell` to `checkRateLimitAsync`, fix IPv4-mapped IPv6 extraction in `normalizeIp`, and enforce trusted reverse proxy configuration.

All detailed findings, line numbers, proof-of-concept mechanics, and concrete remediation diffs are documented in `/Users/ayon/Downloads/all projects/pharma-monorepo/.agents/teamwork/explorer_pillar2/report.md`.

---

## 5. Verification Method

To independently verify the observations and findings:

1. **Verify Seal Bypass**:
   Inspect `frontend/src/lib/tierEvaluator.ts` lines 311–313. Call `evaluateTiers({ ..., scratchSecret: "12345678" })` on an active unit and confirm `tier5_tamperValid: true` and `tamperSealStatus: "verified"` are returned regardless of the stored verifier.
2. **Verify Idempotency TOCTOU Window**:
   Inspect `frontend/src/app/api/pos/sell/route.ts` line 168 vs lines 437/579. Note that `recordSaleSubmitted` occurs after all remote network calls.
3. **Verify IP Normalization IPv4-Mapped IPv6 Bug**:
   In `frontend/src/lib/rateLimit.ts` line 48, execute `normalizeIp("::ffff:192.0.2.1")` and observe the output is `0000:0000:0000:0000::/64`.
4. **Run Project Test Suites**:
   - `npm --prefix frontend test` (validates all existing unit and integration tests).
   - `npm test` (runs Hardhat smart contract test suite).

**Invalidation Conditions**:
- If `reserveSaleIdempotencyKey` is introduced using `INSERT ... ON CONFLICT DO NOTHING RETURNING status` at the start of `/api/pos/sell`, Finding SEC-P2-001 is invalidated.
- If line 311 of `tierEvaluator.ts` is deleted and replaced with strict boolean checking of the verified HMAC result, Finding SEC-P2-002 is invalidated.
