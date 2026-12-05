import { expect, test } from "@playwright/test";
import crypto from "node:crypto";
import { spawn, ChildProcess } from "node:child_process";
import http, { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { ethers } from "ethers";
import {
  createMockRpcServer,
  createTempDir,
  removeTempDir,
  DEFAULT_PHARMACY_ADDRESS,
} from "./helpers/httpServerHelper";
import {
  E2E_READY_TOKEN,
  E2E_TENANT_KEY,
  UNIT_ACTIVE_ATORVASTATIN,
  UNIT_ACTIVE_PARACETAMOL,
  UNIT_SOLD_AMOXICILLIN,
} from "./helpers/browserFixtures";

const frontendDir = path.resolve(__dirname, "..");

function sha256Hex(val: string): string {
  return crypto.createHash("sha256").update(val).digest("hex");
}

function buildTenantsConfig(): string {
  return JSON.stringify([
    {
      id: "e2e-tenant-primary",
      name: "E2E Pharmacy Primary",
      apiKeyHash: sha256Hex(E2E_TENANT_KEY),
      tier: "enterprise",
      dailyQuota: 1000,
      allowedVendors: ["*"],
      status: "active",
    },
    {
      id: "e2e-tenant-restricted",
      name: "E2E Restricted Pharmacy",
      apiKeyHash: sha256Hex("e2e-test-tenant-key-restricted"),
      tier: "sandbox",
      dailyQuota: 10,
      allowedVendors: [DEFAULT_PHARMACY_ADDRESS.toLowerCase()],
      status: "active",
    },
  ]);
}

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate free port"));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function createMockUpstashServer() {
  const requests: Array<{ url: string; body: unknown }> = [];
  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const raw = Buffer.concat(chunks).toString("utf8");
    let parsed: any = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch {
      parsed = null;
    }
    requests.push({ url: req.url || "/", body: parsed });

    const handleCmd = (cmd: any) => {
      const op = String(cmd?.[0] || "").toLowerCase();
      if (op === "ping") return { result: "PONG" };
      if (op === "evalsha" || op === "eval") return { result: [29, 30] };
      if (op === "incr") return { result: 1 };
      return { result: 1 };
    };

    const reply =
      Array.isArray(parsed) && Array.isArray(parsed[0])
        ? parsed.map(handleCmd)
        : handleCmd(parsed);

    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply));
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind mock Upstash server"));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startIsolatedNextServer(envOverrides: Record<string, string>) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = createTempDir("pharmatree-e2e-api-t1-");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DATABASE_URL: "",
    POSTGRES_URL: "",
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
    KV_REST_API_URL: "",
    KV_REST_API_TOKEN: "",
    RELAYER_PRIVATE_KEY: "",
    VERCEL_ENV: "",
    APP_ENV: "",
    NEXT_PUBLIC_APP_ENV: "",
    READY_TOKEN: E2E_READY_TOKEN,
    PHARMA_TENANTS_CONFIG: buildTenantsConfig(),
    DATA_DIR: dataDir,
    RPC_STALL_TIMEOUT_MS: "500",
    ...envOverrides,
  };

  const child: ChildProcess = spawn(
    "npx",
    ["next", "start", "-p", String(port), "-H", "127.0.0.1"],
    {
      cwd: frontendDir,
      env,
      stdio: "pipe",
    }
  );

  let stderrBuf = "";
  child.stderr?.on("data", (chunk) => {
    stderrBuf += chunk.toString();
  });

  const deadline = Date.now() + 45_000;
  let healthy = false;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Isolated next start exited early (${child.exitCode}): ${stderrBuf}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.status === 200 || res.status === 503) {
        healthy = true;
        break;
      }
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 250));
  }

  if (!healthy) {
    child.kill("SIGKILL");
    removeTempDir(dataDir);
    throw new Error(`Timed out waiting for isolated next start on ${baseUrl}: ${stderrBuf}`);
  }

  return {
    baseUrl,
    stop: async () => {
      if (child.exitCode === null) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            try {
              child.kill("SIGKILL");
            } catch {}
            resolve();
          }, 3000);
          child.once("exit", () => {
            clearTimeout(timer);
            resolve();
          });
          try {
            child.kill("SIGTERM");
          } catch {
            clearTimeout(timer);
            resolve();
          }
        });
      }
      removeTempDir(dataDir);
    },
  };
}

// ---------------------------------------------------------------------------
// E2E-F8: Readiness & Liveness HTTP Probes (GET /api/ready, GET /api/health)
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F8: Readiness & Liveness Probes", () => {
  test("GET /api/ready Stage A (no token) returns public schema and X-Deployment-Sha while hiding diagnostics", async ({
    request,
  }) => {
    const res = await request.get("/api/ready");
    expect(res.status()).toBe(503);

    const headers = res.headers();
    expect(headers["x-deployment-sha"]).toBeTruthy();

    const body = await res.json();
    expect(typeof body.ready).toBe("boolean");
    expect(body.ready).toBe(false);
    expect(body.status).toBe("not_ready");
    expect(typeof body.commitSha).toBe("string");
    expect(typeof body.cached).toBe("boolean");

    expect(body.checks).toBeUndefined();
    expect(body.details).toBeUndefined();
    expect(body.missingEnv).toBeUndefined();
    expect(body.placeholderEnv).toBeUndefined();
    expect(body.pendingMigrations).toBeUndefined();
  });

  test("GET /api/ready Stage B (x-ready-token) exposes checks, details, missingEnv, and pendingMigrations with rpc ok", async ({
    request,
  }) => {
    const res = await request.get("/api/ready", {
      headers: { "x-ready-token": E2E_READY_TOKEN },
    });
    expect(res.status()).toBe(503);

    const body = await res.json();
    expect(body.ready).toBe(false);
    expect(body.checks).toBeDefined();
    expect(body.checks.rpc).toBe("ok");
    expect(["ok", "fail"]).toContain(body.checks.database);
    expect(["ok", "fail"]).toContain(body.checks.redis);
    expect(["ok", "warn", "fail"]).toContain(body.checks.relayer);
    expect(["ok", "fail"]).toContain(body.checks.env);
    expect(body.details).toBeDefined();
    expect(body.details.rpc.chainId).toBe(11155111);
    expect(body.details.rpc.totalUnits).toBeGreaterThanOrEqual(14);
    expect(Array.isArray(body.missingEnv)).toBe(true);
    expect(Array.isArray(body.pendingMigrations)).toBe(true);
  });

  test("GET /api/ready with APP_ENV=test, mock RPC, and test RELAYER_PRIVATE_KEY returns 200 ready and caches positive result", async () => {
    const testWallet = ethers.Wallet.createRandom();
    const mockRpc = await createMockRpcServer({
      balances: { [testWallet.address]: "0x0de0b6b3a7640000" }, // 1 ETH
    });
    const srv = await startIsolatedNextServer({
      APP_ENV: "test",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      RELAYER_PRIVATE_KEY: testWallet.privateKey,
    });

    try {
      const first = await fetch(`${srv.baseUrl}/api/ready`, {
        headers: { Authorization: `Bearer ${E2E_READY_TOKEN}` },
      });
      expect(first.status).toBe(200);
      expect(first.headers.get("cache-control")).toBe("private, max-age=10");
      expect(first.headers.get("x-deployment-sha")).toBeTruthy();

      const body1 = await first.json();
      expect(body1.ready).toBe(true);
      expect(body1.status).toBe("ready");
      expect(body1.cached).toBe(false);
      expect(body1.checks.rpc).toBe("ok");
      expect(body1.checks.database).toBe("ok");
      expect(body1.checks.redis).toBe("ok");
      expect(body1.checks.relayer).toBe("ok");
      expect(body1.checks.env).toBe("ok");

      const second = await fetch(`${srv.baseUrl}/api/ready`);
      expect(second.status).toBe(200);
      const body2 = await second.json();
      expect(body2.ready).toBe(true);
      expect(body2.cached).toBe(true);
      expect(body2.checks).toBeUndefined();
    } finally {
      await srv.stop();
      await mockRpc.close();
    }
  });

  test("GET /api/health returns 200 healthy public schema without diagnostics", async ({
    request,
  }) => {
    const res = await request.get("/api/health");
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("healthy");
    expect(typeof body.timestamp).toBe("string");
    expect(body.checks).toMatchObject({
      rpc: "connected",
      contract: "operational",
    });
    expect(body.sealStore).toBeDefined();
    expect(body.securityHardening).toMatchObject({
      contentSecurityPolicy: "enforced",
      rateLimiting: "active",
      inputSanitization: "enforced",
      antiReplayDefense: "active",
    });
    expect(body.diagnostics).toBeUndefined();
  });

  test("GET /api/health Stage B (x-ready-token) includes full diagnostics payload", async ({
    request,
  }) => {
    const res = await request.get("/api/health", {
      headers: { "x-ready-token": E2E_READY_TOKEN },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.status).toBe("healthy");
    expect(body.diagnostics).toBeDefined();
    expect(typeof body.diagnostics.latencyMs).toBe("number");
    expect(body.diagnostics.network).toMatchObject({
      chain: "ethereum-sepolia",
    });
    expect(typeof body.diagnostics.network.latestBlockNumber).toBe("number");
    expect(body.diagnostics.contract.totalUnitsRegistered).toBeGreaterThanOrEqual(14);
    expect(body.diagnostics.relayer).toBeDefined();
    expect(typeof body.diagnostics.system.uptimeSeconds).toBe("number");
    expect(typeof body.diagnostics.system.memoryRssMb).toBe("number");
  });
});

// ---------------------------------------------------------------------------
// E2E-F9: POS Verification HTTP API (POST /api/pos/verify)
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F9: POST /api/pos/verify", () => {
  test("Active unit with valid serial (audience: pos) returns authentic and dispensable 200 payload", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: {
        unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
        serial: UNIT_ACTIVE_PARACETAMOL.serial,
        audience: "pos",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.authentic).toBe(true);
    expect(body.canDispense).toBe(true);
    expect(body.dispensable).toBe(true);
    expect(body.packagingSerialVerified).toBe(true);
    expect(body.tiers).toMatchObject({
      tier1_registered: true,
      tier2_unsold: true,
      tier3_custodyMatch: true,
      tier4_integrity: true,
    });
    expect(body.unit).toMatchObject({
      id: UNIT_ACTIVE_PARACETAMOL.unitId,
      metadata: UNIT_ACTIVE_PARACETAMOL.metadata,
      status: 0,
      quantity: String(UNIT_ACTIVE_PARACETAMOL.quantity),
    });
  });

  test("Valid X-Tenant-Key attaches X-Tenant-ID and X-Tenant-Tier response headers", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
        serial: UNIT_ACTIVE_PARACETAMOL.serial,
        audience: "pos",
      },
    });
    expect(res.status()).toBe(200);
    expect(res.headers()["x-tenant-id"]).toBe("e2e-tenant-primary");
    expect(res.headers()["x-tenant-tier"]).toBe("enterprise");
  });

  test("Active unit with valid gtin + lot + serial resolves via serialHash cleanly", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: {
        gtin: UNIT_ACTIVE_ATORVASTATIN.gtin,
        lot: UNIT_ACTIVE_ATORVASTATIN.lot,
        serial: UNIT_ACTIVE_ATORVASTATIN.serial,
        audience: "pos",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.authentic).toBe(true);
    expect(body.canDispense).toBe(true);
    expect(body.packagingSerialVerified).toBe(true);
    expect(body.unit.id).toBe(UNIT_ACTIVE_ATORVASTATIN.unitId);
    expect(body.unit.metadata).toBe(UNIT_ACTIVE_ATORVASTATIN.metadata);
  });

  test("Sold unit returns 200 with authentic=false, canDispense=false, tierFailed=2, and ALREADY_SOLD_REPLAY", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: {
        unitId: UNIT_SOLD_AMOXICILLIN.unitId,
        serial: UNIT_SOLD_AMOXICILLIN.serial,
        audience: "pos",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.authentic).toBe(false);
    expect(body.canDispense).toBe(false);
    expect(body.dispensable).toBe(false);
    expect(body.tierFailed).toBe(2);
    expect(body.blockReason).toBe("ALREADY_SOLD_REPLAY");
    expect(body.reason).toBe("ALREADY_SOLD_REPLAY");
    expect(body.tiers.tier2_unsold).toBe(false);
  });

  test("Consumer request on active unit updates scanRecord and degrades seal store gracefully without DB", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: {
        unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
        serial: UNIT_ACTIVE_PARACETAMOL.serial,
        audience: "consumer",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.authentic).toBe(true);
    expect(body.canDispense).toBe(true);
    expect(body.sealStoreDegraded).toBe(true);
    expect(body.tamperSealStatus).toBe("unavailable");
    expect(body.scanRecord).toBeDefined();
    expect(body.scanRecord.unitId).toBe(String(UNIT_ACTIVE_PARACETAMOL.unitId));
    expect(body.scanRecord.scanCount).toBeGreaterThanOrEqual(1);
  });
});

// ---------------------------------------------------------------------------
// E2E-F10: POS Sale HTTP API & not_executed Contract (POST /api/pos/sell)
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F10: POST /api/pos/sell", () => {
  test("Missing UPSTASH_REDIS_REST_URL under production next start returns 503 SPONSORED_SALES_DISABLED with outcome=not_executed", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/sell", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: { unitId: 1, quantity: 1 },
    });
    expect(res.status()).toBe(503);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("SPONSORED_SALES_DISABLED");
    expect(body.outcome).toBe("not_executed");
  });

  test.describe("With mock Upstash Redis REST server", () => {
    let mockRpc: Awaited<ReturnType<typeof createMockRpcServer>>;
    let mockUpstash: Awaited<ReturnType<typeof createMockUpstashServer>>;
    let srv: Awaited<ReturnType<typeof startIsolatedNextServer>>;

    test.beforeAll(async () => {
      mockRpc = await createMockRpcServer();
      mockUpstash = await createMockUpstashServer();
      srv = await startIsolatedNextServer({
        SEPOLIA_RPC_URL: mockRpc.url,
        RPC_URL: mockRpc.url,
        UPSTASH_REDIS_REST_URL: mockUpstash.url,
        UPSTASH_REDIS_REST_TOKEN: "e2e-mock-upstash-token",
      });
    });

    test.afterAll(async () => {
      await srv?.stop();
      await mockUpstash?.close();
      await mockRpc?.close();
    });

    test("Missing X-Tenant-Key returns 401 MISSING_TENANT_KEY with outcome=not_executed", async () => {
      const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unitId: 1, quantity: 1 }),
      });
      expect(res.status).toBe(401);

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("MISSING_TENANT_KEY");
      expect(body.outcome).toBe("not_executed");
    });

    test("Valid X-Tenant-Key with invalid unitId returns 400 INVALID_UNIT_ID with outcome=not_executed", async () => {
      for (const badId of [0, -1, "abc"]) {
        const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-key": E2E_TENANT_KEY,
          },
          body: JSON.stringify({ unitId: badId, quantity: 1 }),
        });
        expect(res.status).toBe(400);

        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toBe("INVALID_UNIT_ID");
        expect(body.outcome).toBe("not_executed");
      }
    });

    test("Valid X-Tenant-Key with invalid quantity returns 400 INVALID_QUANTITY with outcome=not_executed", async () => {
      for (const badQty of [0, -5, 1.5]) {
        const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-tenant-key": E2E_TENANT_KEY,
          },
          body: JSON.stringify({ unitId: 1, quantity: badQty }),
        });
        expect(res.status).toBe(400);

        const body = await res.json();
        expect(body.success).toBe(false);
        expect(body.error).toBe("INVALID_QUANTITY");
        expect(body.outcome).toBe("not_executed");
      }
    });

    test("Valid X-Tenant-Key without DATABASE_URL fails pre-broadcast with 503 STORE_UNAVAILABLE, outcome=not_executed, and rate-limit headers", async () => {
      const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": E2E_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
          quantity: 1,
          serial: UNIT_ACTIVE_PARACETAMOL.serial,
        }),
      });
      expect(res.status).toBe(503);

      expect(res.headers.get("x-ratelimit-limit")).toBeTruthy();
      expect(res.headers.get("x-ratelimit-remaining")).toBeTruthy();
      expect(res.headers.get("x-ratelimit-reset")).toBeTruthy();
      expect(res.headers.get("x-tenant-id")).toBe("e2e-tenant-primary");
      expect(res.headers.get("x-tenant-tier")).toBe("enterprise");

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("STORE_UNAVAILABLE");
      expect(body.outcome).toBe("not_executed");
    });
  });
});

// ---------------------------------------------------------------------------
// E2E-F11: Supporting Ledger & Seal APIs
// ---------------------------------------------------------------------------
test.describe("Tier 1 — E2E-F11: Supporting Ledger & Seal APIs", () => {
  test("GET /api/units?limit=5 returns 200 paginated units without cleartext serial leakage", async ({
    request,
  }) => {
    const res = await request.get("/api/units?limit=5");
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(Array.isArray(body.units)).toBe(true);
    expect(body.units.length).toBe(5);
    expect(body.total).toBeGreaterThanOrEqual(14);
    for (const u of body.units) {
      expect(u.serial === undefined || u.serial === "[PROTECTED]").toBe(true);
      expect(u.serial).not.toBe(UNIT_ACTIVE_PARACETAMOL.serial);
    }
  });

  test("POST /api/scan with valid unitId records scan and returns 200", async ({ request }) => {
    const res = await request.post("/api/scan", {
      data: { unitId: 1, source: "e2e-tier1" },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.unitId).toBe("1");
    expect(body.scanCount).toBeGreaterThanOrEqual(1);
    expect(typeof body.firstScanTime).toBe("number");
    expect(typeof body.lastScanTime).toBe("number");
    expect(typeof body.isFirstScan).toBe("boolean");
  });

  test("POST /api/pos/incident with X-Tenant-Key and valid Zod payload returns 200 incident", async ({
    request,
  }) => {
    const uniqueUnitId = `e2e-t1-${Date.now()}`;
    const res = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: uniqueUnitId,
        tierFailed: 2,
        reason: "ALREADY_SOLD_REPLAY",
        message: "Tier 1 E2E counterfeit quarantine report",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.success).toBe(true);
    expect(body.incident).toBeDefined();
    expect(body.incident.unitId).toBe(uniqueUnitId);
    expect(body.incident.tierFailed).toBe(2);
    expect(body.incident.status).toBe("QUARANTINED");
    expect(body.incident.incidentId).toMatch(/^INC-\d+-[A-F0-9]{8}$/);
  });

  test("GET /api/pos/incident with X-Tenant-Key returns whitelisted fields and Cache-Control: no-store", async ({
    request,
  }) => {
    const uniqueUnitId = `e2e-t1-list-${Date.now()}`;
    const postRes = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: uniqueUnitId,
        tierFailed: 3,
        reason: "CUSTODY_DIVERSION",
        notes: "sensitive internal note must be stripped",
        terminalId: "TERM-SECRET-99",
        coordinates: { latitude: 37.7749, longitude: -122.4194 },
      },
    });
    expect(postRes.status()).toBe(200);

    const getRes = await request.get("/api/pos/incident?limit=20", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
    });
    expect(getRes.status()).toBe(200);
    expect(getRes.headers()["cache-control"]).toBe("no-store");
    expect(getRes.headers()["x-tenant-id"]).toBe("e2e-tenant-primary");

    const body = await getRes.json();
    expect(typeof body.total).toBe("number");
    expect(Array.isArray(body.incidents)).toBe(true);
    const created = body.incidents.find((inc: any) => inc.unitId === uniqueUnitId);
    expect(created).toBeDefined();
    expect(Object.keys(created).sort()).toEqual(["createdAt", "id", "tier", "unitId"]);
    expect(created.notes).toBeUndefined();
    expect(created.coordinates).toBeUndefined();
    expect(created.terminalId).toBeUndefined();
    expect(created.rawPayload).toBeUndefined();
  });

  test("GET /api/units/issue-seal returns 405 METHOD_NOT_ALLOWED with Allow: POST", async ({
    request,
  }) => {
    const res = await request.get("/api/units/issue-seal");
    expect(res.status()).toBe(405);
    expect(res.headers()["allow"]).toBe("POST");

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("METHOD_NOT_ALLOWED");
  });
});
