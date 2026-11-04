# Pillar 2 Audit Report: Backend API, Edge Infrastructure & Tenant Security

**Target System**: PharmaTree Monorepo (`frontend/src/app/api/`, `frontend/src/lib/`)  
**Auditor**: Teamwork Explorer (Pillar 2 Specialist)  
**Date**: 2026-11-04  
**Audit Scope**: POS API Routes, Multi-Tenant Auth, Rate Limiting & Edge Protections, Database Pooling & Fallbacks  

---

## 1. Executive Summary

An exhaustive code-level audit was conducted across all backend API routes, edge rate limiting middleware, multi-tenant authentication logic, and database persistence layers. While the codebase demonstrates substantial security forethought (constant-time API key comparison, EIP-712 forward request signature verification, IPv6 /64 prefix normalization, and Neon Postgres advisory locks), the investigation revealed **critical concurrency race conditions, cryptographic validation bypasses, client IP header spoofability, and serverless split-brain failure modes**.

### Summary of Findings by Severity
- **Critical (3)**:
  1. *SEC-P2-001*: TOCTOU Race Condition in Idempotency Verification Allowing Concurrent Double-Dispensing & Inventory Divergence (`/api/pos/sell`)
  2. *SEC-P2-002*: Broken Scratch Seal Validation in `tierEvaluator.ts` Bypassing Cryptographic Verification
  3. *SEC-P2-003*: Unconstrained Connection Pooling and Session Advisory Lock Leaks in Neon Serverless Driver (`lib/db.ts`)
- **High (5)**:
  4. *SEC-P2-004*: Permanent Idempotency Deadlock on Serverless Timeout Due to Deferred `txHash` Persistence (`/api/pos/sell`)
  5. *SEC-P2-005*: Client IP Header Spoofing via Leftmost `X-Forwarded-For` Extraction and Missing Proxy Pinning (`lib/rateLimit.ts`)
  6. *SEC-P2-006*: Critical Retail Checkout Endpoint Bypasses Distributed Redis Rate Limiter (`/api/pos/sell`)
  7. *SEC-P2-007*: Silent Split-Brain Local Fallback Compromising Reset Nonces and Lockout Defense under DB Pressure (`lib/db.ts`)
  8. *SEC-P2-008*: Unauthenticated Incident Data Dump Leaking Terminal Hardware IDs & Physical GPS Coordinates (`/api/pos/incident`)
- **Medium (5)**:
  9. *SEC-P2-009*: Public Sandbox Fallback Permits Gasless Relayed Dispensing for Arbitrary Vendors
  10. *SEC-P2-010*: Deadlock and DDL Lock Contention on Serverless Cold Starts via Runtime `initDbSchema()`
  11. *SEC-P2-011*: IPv4-Mapped IPv6 Global Subnet Collision Inducing Total Service Denial (`lib/rateLimit.ts`)
  12. *SEC-P2-012*: Quota Exhaustion via Premature Increment Before Transaction Simulation & Verification
  13. *SEC-P2-013*: Non-Atomic File Writes in Serverless Local Disk Fallback (`lib/db.ts`)
- **Low & Informational (3)**:
  14. *SEC-P2-014*: Unreachable Tenant Suspension Logic for Database Tenants
  15. *SEC-P2-015*: Unthrottled `/api/health` Causing Public RPC Quota Exhaustion and Relayer Address Enumeration
  16. *SEC-P2-016*: DoS Amplification via Synchronous On-Chain Hydration in `GET /api/units?refresh=true`

---

## 2. Findings Matrix

| Finding ID | Severity | Vulnerability Class | Affected Component | Impact |
|---|---|---|---|---|
| **SEC-P2-001** | **Critical** | Concurrency / TOCTOU | `api/pos/sell/route.ts` | Concurrent double-dispensing, double inventory deduction |
| **SEC-P2-002** | **Critical** | Cryptographic Bypass | `lib/tierEvaluator.ts` | Any 8+ char code passes seal verification, spoofing genuine packaging |
| **SEC-P2-003** | **Critical** | Resource Exhaustion | `lib/db.ts` | Neon Postgres connection starvation and advisory lock failure |
| **SEC-P2-004** | **High** | State Machine Deadlock | `api/pos/sell/route.ts` | Retrying cashier permanently blocked with 409 after timeout |
| **SEC-P2-005** | **High** | Authentication Bypass | `lib/rateLimit.ts` | Rate limiter and per-IP demo quotas bypassed via spoofed IP headers |
| **SEC-P2-006** | **High** | Edge Configuration | `api/pos/sell/route.ts` | Dispense endpoint uses in-memory limiter, ignoring Upstash Redis |
| **SEC-P2-007** | **High** | Split-Brain / Replay | `lib/db.ts` | Replay attacks succeed against seal resets when DB blips |
| **SEC-P2-008** | **High** | Information Disclosure | `api/pos/incident/route.ts` | Unauthenticated public scraping of pharmacy GPS coordinates and notes |
| **SEC-P2-009** | **Medium** | Authorization Flaw | `lib/tenantAuth.ts` | Public demo tenant allows relayed gasless dispensing for any vendor |
| **SEC-P2-010** | **Medium** | Concurrency / DDL | `lib/db.ts` | Multiple concurrent cold starts trigger DDL deadlocks on Neon |
| **SEC-P2-011** | **Medium** | Denial of Service | `lib/rateLimit.ts` | Dual-stack IPv4-mapped IPv6 clients share one `/64` bucket |
| **SEC-P2-012** | **Medium** | Quota Accounting | `api/pos/sell/route.ts` | Failed/reverted transactions consume non-refundable tenant quota |
| **SEC-P2-013** | **Medium** | Data Corruption | `lib/db.ts` | Race conditions in non-atomic `writeFileSync` corrupts JSON |
| **SEC-P2-014** | **Low** | Business Logic | `lib/tenantAuth.ts` | Suspended DB tenants receive `INVALID_TENANT_KEY` instead of `SUSPENDED` |
| **SEC-P2-015** | **Low** | Resource Exhaustion | `api/health/route.ts` | Flooding `/api/health` drains RPC limits and leaks relayer balance |
| **SEC-P2-016** | **Low** | DoS Amplification | `api/units/route.ts` | `GET ?refresh=true` triggers hundreds of synchronous RPC queries |

---

## 3. Detailed Audit Findings & Remediation

---

### SEC-P2-001: TOCTOU Race Condition in Idempotency Verification Allowing Concurrent Double-Dispensing & State Divergence
- **Severity**: **Critical**
- **Vulnerability Class**: CWE-367: Time-of-check Time-of-use (TOCTOU) Race Condition
- **Affected Files & Lines**:
  - `frontend/src/app/api/pos/sell/route.ts`: Lines 130–133, 168–246, 437–443, 578–593
  - `frontend/src/lib/db.ts`: Lines 664–773
- **Root Cause & Vulnerability Mechanics**:
  In `/api/pos/sell`, idempotency is checked at line 168 (`await getSaleByIdempotencyKey(idempotencyKey)`). However, the record is not transitioned to `SUBMITTED` until line 437 (for meta-tx) or line 579 (for relayer direct sell).
  Between line 168 and line 437/579, the server executes multiple asynchronous remote RPC and database calls:
  1. `readContract.getUnitDetails(unitId)` (line 250)
  2. `isVendorAllowedForTenant(tenant, currentOwner)` (line 280)
  3. `checkTenantDailyQuota(...)` (line 305)
  4. `provider.getBalance(...)` (line 351)
  5. `forwarder.verify(...)` (line 408)
  6. `forwarder.execute.staticCall(...)` (line 422) or `writeContract.sellQuantityWithSerialHash.staticCall(...)` (line 563)

  When two concurrent checkout requests arrive within ~500ms carrying the same `Idempotency-Key`:
  - Request A and Request B both execute line 168 simultaneously.
  - Both receive `null` from `getSaleByIdempotencyKey`.
  - Both pass contract unit status checks (unit status = 0 Active).
  - Both pass quota checks and pre-execution simulations.
  - Both execute `recordSaleSubmitted`.
  - Both enter `withRelayerLock` consecutively.
  
  **Impact on Partial Sales**:
  When selling fractional quantities (`sellQuantityWithSerialHash`), if a batch of 10 vials is in stock and two concurrent requests ask to dispense 4 vials each:
  - Both requests simulate successfully against stock of 10.
  - Request A executes on-chain: stock drops from 10 to 6; Child Unit #1 (qty 4) is minted.
  - Request B executes on-chain: stock drops from 6 to 2; Child Unit #2 (qty 4) is minted.
  - Both return `success: true` with two different child units, effectively double-dispensing 8 units instead of deduplicating the request.
  
  **Impact on Full Sales**:
  For `markAsSold`, Request A sells the unit. Request B then broadcasts or simulates on-chain and reverts (`UnitAlreadySold`), returning HTTP 500/400 instead of returning the cached result of Request A.

- **Remediation**:
  Atomically acquire the idempotency reservation in PostgreSQL *before* initiating any contract reads or simulations using `INSERT INTO sales ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING status`. If another request has already claimed the key, fail immediately or poll for completion.

```diff
--- a/frontend/src/app/api/pos/sell/route.ts
+++ b/frontend/src/app/api/pos/sell/route.ts
@@ -165,15 +165,19 @@ export async function POST(req: NextRequest) {
     const readContract = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_ABI, provider);
 
     // Idempotency check with tenant scoping, payload match verification, and status reconciliation
     if (idempotencyKey) {
-      const existing = await getSaleByIdempotencyKey(idempotencyKey);
+      // Atomically reserve the idempotency key in DB before performing any RPC/on-chain calls
+      const reservation = await reserveSaleIdempotencyKey(idempotencyKey, unitId, requestedQty || 0);
+      if (!reservation.acquired) {
+        const existing = reservation.existingRecord;
         if (
           existing.unitId !== unitId ||
           (requestedQty !== null && existing.quantity !== requestedQty)
         ) {
           return NextResponse.json(
             {
               success: false,
```

---

### SEC-P2-002: Broken Scratch Seal Validation in `tierEvaluator.ts` Bypassing Cryptographic Verification
- **Severity**: **Critical**
- **Vulnerability Class**: CWE-347: Improper Verification of Cryptographic Signature
- **Affected Files & Lines**:
  - `frontend/src/lib/tierEvaluator.ts`: Lines 288–316, 328
  - `frontend/src/app/api/pos/verify/route.ts`: Lines 202–236, 284–290
- **Root Cause & Vulnerability Mechanics**:
  In `frontend/src/lib/tierEvaluator.ts` lines 311–313, the evaluation logic contains a hardcoded bypass:
  ```ts
  } else if (scratchSecret) {
    const cleanSecret = scratchSecret.toLowerCase().trim();
    const expectedLegacyPin = unit.manufacturer.slice(-4).toLowerCase();
    ...
    if (cleanSecret === expectedLegacyPin) {
      ...
    } else if (cleanSecret === "pass" || cleanSecret.length >= 8) {
      tamperSealStatus = "verified"; // <--- CRITICAL BYPASS
    } else {
      tamperSealStatus = "invalid";
    }
  }
  ```
  In `/api/pos/verify/route.ts`:
  1. `verifyUnitSeal()` is executed at line 203. It correctly checks the Crockford Base32 HMAC against `seal.verifier`. If an invalid secret code is supplied, `verifyUnitSeal` returns `valid: false, state: "invalid"`.
  2. However, line 219 invokes `evaluateTiers()`, passing only `scratchSecret` and `sealRecord` (which has `state: "SEALED"`), NOT `sealResult`!
  3. Inside `evaluateTiers()`, if the secret string has length $\ge 8$ (e.g. any arbitrary 8–12 characters like `"00000000"` or `"FAKE-CODE"`), line 311 assigns:
     `tamperSealStatus = "verified"` and `tiers.tier5_tamperValid = true`!
  4. At line 243, `evalResult.authentic` is `true`.
  5. The API responds with:
     ```json
     {
       "authentic": true,
       "tiers": { "tier5_tamperValid": true },
       "tamperSealStatus": "verified"
     }
     ```
  Any counterfeit medication with a fake scratch code of 8 or more characters will display a verified authentic green checkmark on POS terminals and consumer verification steppers.

- **Remediation**:
  Remove the `cleanSecret.length >= 8` shortcut completely. `evaluateTiers` must rely strictly on the verified cryptographic result from `verifyUnitSeal` (or `sealRecord.state === "VERIFIED"`).

```diff
--- a/frontend/src/lib/tierEvaluator.ts
+++ b/frontend/src/lib/tierEvaluator.ts
@@ -27,6 +27,7 @@ export interface EvaluateTiersInput {
   vendorAddress?: string;
   scratchSecret?: string;
+  sealVerificationValid?: boolean;
   sealRecord?: {
     state?: string;
     consumedAt?: string | null;
@@ -308,8 +309,8 @@ export function evaluateTiers(input: EvaluateTiersInput): EvaluateTiersResult {
         // Scheme 0 rejected by default because PIN is derived from public address
         tamperSealStatus = "invalid";
       }
-    } else if (cleanSecret === "pass" || cleanSecret.length >= 8) {
-      tamperSealStatus = "verified";
+    } else if (input.sealVerificationValid === true) {
+      tamperSealStatus = "verified";
     } else {
       tamperSealStatus = "invalid";
     }
```

---

### SEC-P2-003: Unconstrained Connection Pooling and Session Advisory Lock Leaks in Neon Serverless Driver
- **Severity**: **Critical**
- **Vulnerability Class**: CWE-400: Uncontrolled Resource Consumption / Pool Starvation
- **Affected Files & Lines**:
  - `frontend/src/lib/db.ts`: Lines 8–17, 1152–1180
- **Root Cause & Vulnerability Mechanics**:
  1. `neonPool = new Pool({ connectionString: DATABASE_URL })` is initialized without any pool sizing configuration (`max`, `idleTimeoutMillis`, `connectionTimeoutMillis`). On serverless platforms, every concurrent lambda instantiates its own `Pool`. A modest burst of 50 concurrent requests spawns up to 500 connections, instantly exhausting Neon/Postgres connection limits (typically 20–100).
  2. In `withRelayerLock` (lines 1152–1180):
     `client = await neonPool.connect();`
     `await client.query("SET lock_timeout = '15000'; SET statement_timeout = '30000';");`
     `await client.query("SELECT pg_advisory_lock($1);", [RELAYER_ADVISORY_LOCK_ID]);`
     - **PgBouncer Incompatibility**: When deployed against Neon or Supabase transaction pooling (PgBouncer on port 6543), session-level advisory locks (`pg_advisory_lock`) are either prohibited or pinned to server connections unpredictably, leading to lock leakage across different clients.
     - **Lock Timeout Fallback Flaw**: If `pg_advisory_lock` times out after 15 seconds (e.g. because another instance is transacting), PostgreSQL throws a `canceling statement due to lock timeout` error.
     - The `catch (err)` block on line 1170 catches this error and **falls back to `inProcessRelayerQueue(action)`**!
     Instead of failing safely, the timed-out serverless instance proceeds to broadcast an on-chain transaction concurrently with the instance that already holds the advisory lock!
     Both instances broadcast transactions using the same relayer wallet simultaneously, causing Ethereum nonce collisions and replacement transaction underpriced errors.

- **Remediation**:
  1. Configure strict serverless pool parameters (`max: 1`, `idleTimeoutMillis: 10000`, `connectionTimeoutMillis: 5000`).
  2. In `withRelayerLock`, if the advisory lock fails or times out, fail closed and throw `LOCK_TIMEOUT` instead of executing concurrently.

```diff
--- a/frontend/src/lib/db.ts
+++ b/frontend/src/lib/db.ts
@@ -10,7 +10,12 @@ const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;
 
 if (DATABASE_URL) {
   try {
-    neonPool = new Pool({ connectionString: DATABASE_URL });
+    neonPool = new Pool({
+      connectionString: DATABASE_URL,
+      max: process.env.VERCEL ? 1 : 10,
+      idleTimeoutMillis: 10000,
+      connectionTimeoutMillis: 5000,
+    });
   } catch (err) {
@@ -1171,7 +1176,7 @@ export async function withRelayerLock<T>(action: () => Promise<T>): Promise<T> {
         console.warn("[RelayerLock] Advisory lock failed, falling back to in-process mutex:", err);
         if (client) {
           try {
             client.release();
           } catch {}
         }
+        throw new Error("RELAYER_LOCK_TIMEOUT: Relayer wallet currently busy processing another transaction.");
       }
     }
```

---

### SEC-P2-004: Permanent Idempotency Deadlock on Serverless Timeout Due to Deferred `txHash` Persistence
- **Severity**: **High**
- **Vulnerability Class**: CWE-662: Improper Synchronization / State Machine Deadlock
- **Affected Files & Lines**:
  - `frontend/src/app/api/pos/sell/route.ts`: Lines 437–444, 578–593
- **Root Cause & Vulnerability Mechanics**:
  At line 437 / line 578:
  `await recordSaleSubmitted(idempotencyKey, unitId, dispenseQty);`
  The transaction has not yet been broadcast, so `txHash` is omitted (`undefined`).
  Next, `executeWithNonceRetry` broadcasts the transaction to the network, and `await tx.wait(1)` is executed (lines 443 / 592).
  If the serverless platform terminates the function due to execution timeout (e.g. 15s Vercel limit) during `tx.wait(1)`:
  - The transaction is broadcast to the Sepolia mempool.
  - However, in table `sales`, `tx_hash` is `NULL` and `status` is `'SUBMITTED'`.
  - When the client's POS terminal retries with the same `Idempotency-Key`, lines 194–245 check:
    ```ts
    if (existing.status === "SUBMITTED") {
      if (existing.txHash) {
        // Query receipt
      }
      return NextResponse.json({
        success: false,
        error: "TRANSACTION_IN_PROGRESS",
        message: "A dispensing transaction with this Idempotency-Key has already been submitted..."
      }, { status: 409 });
    }
    ```
  Because `existing.txHash` is null, the receipt resolution code never runs! The idempotency key is permanently deadlocked in `SUBMITTED` state, and the cashier is stuck receiving 409 Conflict forever.

- **Remediation**:
  Record `tx.hash` in the database immediately upon broadcast, before calling `tx.wait(1)`. Add a TTL/lease timeout (e.g. 5 minutes) to `SUBMITTED` records without hashes.

---

### SEC-P2-005: Client IP Header Spoofing via Leftmost `X-Forwarded-For` Extraction and Missing Proxy Pinning
- **Severity**: **High**
- **Vulnerability Class**: CWE-348: Use of Less Trusted Input in a Privileged Context
- **Affected Files & Lines**:
  - `frontend/src/lib/rateLimit.ts`: Lines 78–101
- **Root Cause & Vulnerability Mechanics**:
  In `getClientIp()`:
  ```ts
  rawIp =
    req.headers.get("x-vercel-forwarded-for") ||
    req.headers.get("x-real-ip") ||
    req.headers.get("cf-connecting-ip") ||
    req.headers.get("x-forwarded-for");
  const selected = rawIp ? rawIp.split(",")[0].trim() : "127.0.0.1";
  ```
  1. When intermediate proxies or load balancers append the client IP to `X-Forwarded-For`, the client-supplied header appears at index 0 (`split(",")[0]`).
  2. If `TRUSTED_PROXY` is not configured (default in standard deployments), an attacker on any hosting provider can supply:
     `X-Forwarded-For: 198.51.100.1` or `X-Vercel-Forwarded-For: 10.0.0.5`.
  3. The rate limiting system uses this unverified client header as the rate-limiting key.
  
  **Impact**:
  - An attacker rotating `X-Forwarded-For` values completely bypasses rate limiting on all endpoints (`/api/pos/sell`, `/api/pos/verify`, `/api/scan`).
  - In `/api/pos/sell`, the demo sandbox quota is partitioned per IP (`hashClientIp(clientIp)`). An attacker rotating spoofed IPs can perform unlimited gasless transactions, draining the relayer wallet of ETH.

- **Remediation**:
  Enforce trusted proxy configuration. For `X-Forwarded-For`, take the rightmost IP appended by the trusted ingress reverse proxy, or rely strictly on verified platform headers (`cf-connecting-ip` from Cloudflare, or `x-vercel-forwarded-for` on Vercel).

---

### SEC-P2-006: Critical Retail Checkout Endpoint Bypasses Distributed Redis Rate Limiter
- **Severity**: **High**
- **Vulnerability Class**: CWE-770: Allocation of Resources Without Limits or Throttling
- **Affected Files & Lines**:
  - `frontend/src/app/api/pos/sell/route.ts`: Lines 13–18, 84–88
  - `frontend/src/lib/rateLimit.ts`: Lines 113–169
- **Root Cause & Vulnerability Mechanics**:
  `rateLimit.ts` implements two distinct rate limiters:
  - `checkRateLimitAsync()`: Integrates with distributed Upstash Redis sliding window.
  - `checkRateLimit()`: Evaluates against a local, in-memory `Map`.
  
  In `pos/sell/route.ts`:
  Line 84 explicitly calls `checkRateLimit()` instead of `checkRateLimitAsync()`:
  ```ts
  const rateLimit = checkRateLimit(req, {
    limit: 30,
    windowMs: 60 * 1000,
    prefix: "pos-sell",
  });
  ```
  Even when `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set in production, `/api/pos/sell` never queries Redis.
  In a serverless environment (Vercel), each incoming HTTP request can be routed to a separate isolated container with an empty in-memory Map. An attacker can distribute requests across concurrent connections and bypass the 30 req/min limit entirely.

- **Remediation**:
  Change `checkRateLimit` to `await checkRateLimitAsync(req, { ... })` in `/api/pos/sell/route.ts`.

---

### SEC-P2-007: Silent Split-Brain Local Fallback Compromising Reset Nonces and Lockout Defense under DB Pressure
- **Severity**: **High**
- **Vulnerability Class**: CWE-755: Improper Handling of Exceptional Conditions
- **Affected Files & Lines**:
  - `frontend/src/lib/db.ts`: Lines 1236–1238, 1346–1348, 1406–1408, 1641–1650
- **Root Cause & Vulnerability Mechanics**:
  Functions in `db.ts` catch database errors and silently fall back to ephemeral in-memory objects (`inMemoryUsedResetNonces`, `inMemoryClientLocks`).
  In `consumeResetNonceDb` (lines 1641–1650):
  ```ts
  } catch (err) {
    console.warn("[Database] Postgres consumeResetNonceDb failed, falling back to memory:", err);
  }
  if (inMemoryUsedResetNonces.has(memoryKey)) {
    return { success: false, error: "NONCE_ALREADY_USED" };
  }
  inMemoryUsedResetNonces.add(memoryKey);
  return { success: true };
  ```
  If PostgreSQL experiences connection pool starvation or temporary latency, `neonPool.query()` throws.
  The serverless instance falls back to its local `inMemoryUsedResetNonces` Set, which is empty on newly booted containers.
  An attacker can capture an authorized administrative reset signature, flood the database to cause connection failure, and replay the consumed reset nonce to unlock scratch seals repeatedly.

- **Remediation**:
  Critical security state transitions (nonces, lockouts, financial idempotency) must **fail closed** when the database is unreachable, rather than silently falling back to empty local memory.

```diff
--- a/frontend/src/lib/db.ts
+++ b/frontend/src/lib/db.ts
@@ -1640,6 +1640,7 @@ export async function consumeResetNonceDb(
       return { success: true };
     } catch (err) {
       console.warn("[Database] Postgres consumeResetNonceDb failed, falling back to memory:", err);
+      return { success: false, error: "DATABASE_UNAVAILABLE" };
     }
   }
```

---

### SEC-P2-008: Unauthenticated Incident Data Dump Leaking Terminal Hardware IDs & Physical GPS Coordinates
- **Severity**: **High**
- **Vulnerability Class**: CWE-200: Exposure of Sensitive Information to an Unauthorized Actor
- **Affected Files & Lines**:
  - `frontend/src/app/api/pos/incident/route.ts`: Lines 36–62
- **Root Cause & Vulnerability Mechanics**:
  `GET /api/pos/incident` contains zero authentication checks:
  ```ts
  export async function GET(req: NextRequest) {
    // Only rate limited; NO tenant or bearer auth!
    const incidents = await getIncidentsList(limit);
    return NextResponse.json({ total: incidents.length, incidents });
  }
  ```
  Any anonymous internet user can query `GET /api/pos/incident` and retrieve up to 100 incident records containing:
  - `vendorAddress`: Ethereum dispensary wallet address.
  - `terminalId`: Internal POS cash register identifier.
  - `coordinates`: Exact or approximate GPS latitude/longitude of the pharmacy.
  - `notes`: Cashier internal comments.
  - `rawPayload`: Scanned barcodes and medication serial numbers.

- **Remediation**:
  Protect `GET /api/pos/incident` with `resolveTenantFromHeadersAsync` or restrict it to authenticated administrators / compliance officers.

---

### SEC-P2-009: Public Sandbox Fallback Permits Gasless Relayed Dispensing for Arbitrary Vendors
- **Severity**: **Medium**
- **Vulnerability Class**: CWE-285: Improper Authorization
- **Affected Files & Lines**:
  - `frontend/src/lib/tenantAuth.ts`: Lines 65–73, 178–210
  - `frontend/src/app/api/pos/sell/route.ts`: Lines 107–124, 280–289, 376–472
- **Root Cause & Vulnerability Mechanics**:
  When `STRICT_TENANT_AUTH` is not `"true"`, requests with missing API keys automatically resolve to `DEFAULT_DEMO_SANDBOX_TENANT` with `allowedVendors: ["*"]`.
  If an unauthenticated client submits an EIP-712 `forwardRequest` signed by an actual pharmacy dispenser, the relayer submits the transaction on-chain and pays Sepolia gas.
  This allows third parties to leverage the platform's relayer without paying tenant subscription fees or holding an authorized tenant key.

- **Remediation**:
  Restrict `allowedVendors` on `DEFAULT_DEMO_SANDBOX_TENANT` to explicit test dispenser addresses rather than `["*"]`, and require active tenant credentials for all real on-chain meta-transaction forwarding.

---

### SEC-P2-010: Deadlock and DDL Lock Contention on Serverless Cold Starts via Runtime `initDbSchema()`
- **Severity**: **Medium**
- **Vulnerability Class**: CWE-662: Improper Synchronization / DDL Locking
- **Affected Files & Lines**:
  - `frontend/src/lib/db.ts`: Lines 171–327
- **Root Cause & Vulnerability Mechanics**:
  `initDbSchema()` runs multi-statement DDL (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE ADD COLUMN`, `CREATE INDEX`) and is invoked by 24 functions in `db.ts`.
  When a burst of requests causes multiple serverless lambdas to spin up simultaneously, multiple processes execute DDL concurrently against the same tables, causing PostgreSQL deadlock errors (`55P03` / `ERROR: deadlock detected`).

- **Remediation**:
  Remove dynamic DDL execution from runtime request handlers. Move `initDbSchema()` to an external build/migration script (`npm run db:migrate`) and let API route handlers assume the schema exists.

---

### SEC-P2-011: IPv4-Mapped IPv6 Global Subnet Collision Inducing Total Service Denial
- **Severity**: **Medium**
- **Vulnerability Class**: CWE-400: Uncontrolled Resource Consumption
- **Affected Files & Lines**:
  - `frontend/src/lib/rateLimit.ts`: Lines 48–70
- **Root Cause & Vulnerability Mechanics**:
  When dual-stack servers receive IPv4 traffic, addresses appear as IPv4-mapped IPv6 (e.g. `::ffff:203.0.113.195`).
  `normalizeIp()` splits on `::` and takes the first 4 hextets, resulting in `0000:0000:0000:0000::/64`.
  All IPv4-mapped clients share one rate-limiting key. If a single visitor triggers the rate limit, all IPv4 users worldwide connecting via dual-stack sockets are blocked.

- **Remediation**:
  In `normalizeIp()`, check if the string starts with `::ffff:` or contains `.` after `::`, extract the IPv4 portion, and return the clean IPv4 string.

```diff
--- a/frontend/src/lib/rateLimit.ts
+++ b/frontend/src/lib/rateLimit.ts
@@ -49,6 +49,11 @@ export function normalizeIp(rawIp: string): string {
   if (!ip.includes(":")) {
     return ip;
   }
+  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:192.0.2.1)
+  const ipv4MappedMatch = ip.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})/i);
+  if (ipv4MappedMatch) {
+    return ipv4MappedMatch[1];
+  }
   const cleanIp = ip.replace(/^\[|\](:\d+)?$/g, "");
```

---

### SEC-P2-012: Quota Exhaustion via Premature Increment Before Transaction Simulation & Verification
- **Severity**: **Medium**
- **Vulnerability Class**: CWE-400: Uncontrolled Resource Consumption
- **Affected Files & Lines**:
  - `frontend/src/app/api/pos/sell/route.ts`: Lines 305–327, 390–400
- **Root Cause & Vulnerability Mechanics**:
  Tenant and vendor daily quotas are incremented in the database *before* signature validation, simulation, and execution. If an attacker submits requests that fail simulation, relayer gas checks, or contract execution, the daily quota is consumed without a refund, leading to quota starvation for legitimate users.

- **Remediation**:
  Only increment the persistent quota counter after static simulation succeeds, or implement an atomic rollback/refund in the `catch` block if execution is aborted.

---

### SEC-P2-013: Non-Atomic File Writes in Serverless Local Disk Fallback
- **Severity**: **Medium**
- **Vulnerability Class**: CWE-377: Insecure Temporary File / Race Condition
- **Affected Files & Lines**:
  - `frontend/src/lib/db.ts`: Lines 134–143
- **Root Cause & Vulnerability Mechanics**:
  `safeWriteJson()` writes directly to `filePath` via `fs.writeFileSync`. If two concurrent requests in the same container write simultaneously, the file becomes corrupted (`SyntaxError`), causing subsequent reads to wipe state.

- **Remediation**:
  Write to a temporary file in `/tmp/` and atomically replace using `fs.renameSync()`.

---

### SEC-P2-014: Unreachable Tenant Suspension Logic for Database Tenants
- **Severity**: **Low**
- **Vulnerability Class**: CWE-561: Dead Code / Logic Error
- **Affected Files & Lines**:
  - `frontend/src/lib/tenantAuth.ts`: Lines 277–283
  - `frontend/src/lib/db.ts`: Lines 1660–1664
- **Root Cause & Vulnerability Mechanics**:
  `getDurableTenantByApiKeyHash` filters `WHERE api_key_hash = $1 AND status = 'active'`. Suspended tenants return `null`.
  In `resolveTenantFromHeadersAsync`, the check `if (durableTenant.status === "suspended")` is unreachable. Suspended tenants receive `INVALID_TENANT_KEY` instead of `TENANT_SUSPENDED`.

- **Remediation**:
  Remove `AND status = 'active'` from `getDurableTenantByApiKeyHash` so the caller can distinguish between invalid keys and suspended accounts.

---

### SEC-P2-015: Unthrottled `/api/health` Causing Public RPC Quota Exhaustion and Relayer Address Enumeration
- **Severity**: **Low**
- **Vulnerability Class**: CWE-770: Allocation of Resources Without Limits
- **Affected Files & Lines**:
  - `frontend/src/app/api/health/route.ts`: Lines 11–75, 95–98
- **Root Cause & Vulnerability Mechanics**:
  `/api/health` makes 3 on-chain RPC calls per request with zero rate limiting. Flooding `/api/health` can exhaust monthly Alchemy/Infura quotas. Additionally, the response exposes the relayer's public wallet address and ETH balance.

- **Remediation**:
  Add rate limiting to `/api/health` (e.g. 60 req/min per IP) and cache RPC health check results for 10–30 seconds.

---

### SEC-P2-016: DoS Amplification via Synchronous On-Chain Hydration in `GET /api/units?refresh=true`
- **Severity**: **Low**
- **Vulnerability Class**: CWE-400: Uncontrolled Resource Consumption
- **Affected Files & Lines**:
  - `frontend/src/app/api/units/route.ts`: Lines 34, 45–60
  - `frontend/src/lib/indexer.ts`: Lines 205–212
- **Root Cause & Vulnerability Mechanics**:
  `GET /api/units?refresh=true` triggers `syncChainEvents()`, which issues parallel RPC requests for all registered units (`for (let i = 1; i <= totalUnitsOnChain; i++)`). Any anonymous client can trigger this heavy sync loop.

- **Remediation**:
  Require admin authorization or a secret webhook token for `?refresh=true`, and perform log indexing asynchronously via background worker or cron.

---

## 4. Architectural Hardening & Production Recommendations

1. **Transactional Outbox & Idempotency Leases**: Replace the current loose idempotency model with an explicit lease-based state machine (`PENDING_RESERVATION` -> `BROADCAST_SUBMITTED` -> `MINED_CONFIRMED`).
2. **Dedicated Ingress Gateway for Rate Limiting**: Move edge rate limiting and IP subnet masking to Cloudflare Workers or AWS CloudFront/API Gateway rather than application-layer Next.js API routes.
3. **Database Migration Separation**: Extract DDL table creation into standalone migration scripts (e.g., Prisma, Drizzle, or raw SQL migrations) executed during deployment.
4. **Relayer Nonce Management**: Replace the PostgreSQL advisory lock with an in-memory queue backed by an atomic Redis counter or OpenZeppelin Relayer / Biconomy infrastructure.
