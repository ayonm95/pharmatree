import { expect, test } from "@playwright/test";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawn, ChildProcess } from "node:child_process";
import http, { IncomingMessage, ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { ethers } from "ethers";
import {
  createMockRpcServer,
  createTempDir,
  removeTempDir,
  DEFAULT_MANUFACTURER_ADDRESS,
  DEFAULT_PHARMACY_ADDRESS,
} from "./helpers/httpServerHelper";
import {
  E2E_READY_TOKEN,
  E2E_RESTRICTED_TENANT_KEY,
  E2E_SUSPENDED_TENANT_KEY,
  E2E_TENANT_KEY,
  UNIT_ACTIVE_PARACETAMOL,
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
      apiKeyHash: sha256Hex(E2E_RESTRICTED_TENANT_KEY),
      tier: "sandbox",
      dailyQuota: 10,
      allowedVendors: [DEFAULT_PHARMACY_ADDRESS.toLowerCase()],
      status: "active",
    },
    {
      id: "e2e-tenant-suspended",
      name: "E2E Suspended Tenant",
      apiKeyHash: sha256Hex(E2E_SUSPENDED_TENANT_KEY),
      tier: "starter",
      dailyQuota: 100,
      allowedVendors: ["*"],
      status: "suspended",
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
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function pgMsg(type: string, payload: Buffer): Buffer {
  const buf = Buffer.alloc(1 + 4 + payload.length);
  buf[0] = type.charCodeAt(0);
  buf.writeInt32BE(4 + payload.length, 1);
  payload.copy(buf, 5);
  return buf;
}

function pgStr(s: string): Buffer {
  return Buffer.from(`${s}\0`, "utf8");
}

function pgRowDesc(cols: string[]): Buffer {
  const count = Buffer.alloc(2);
  count.writeInt16BE(cols.length, 0);
  const parts: Buffer[] = [count];
  for (const name of cols) {
    const meta = Buffer.alloc(18);
    meta.writeInt32BE(0, 0);
    meta.writeInt16BE(0, 4);
    meta.writeInt32BE(25, 6);
    meta.writeInt16BE(-1, 10);
    meta.writeInt32BE(-1, 12);
    meta.writeInt16BE(0, 16);
    parts.push(pgStr(name), meta);
  }
  return pgMsg("T", Buffer.concat(parts));
}

function pgDataRow(vals: Array<string | number | null>): Buffer {
  const count = Buffer.alloc(2);
  count.writeInt16BE(vals.length, 0);
  const parts: Buffer[] = [count];
  for (const v of vals) {
    if (v === null) {
      const b = Buffer.alloc(4);
      b.writeInt32BE(-1, 0);
      parts.push(b);
    } else {
      const s = Buffer.from(String(v), "utf8");
      const b = Buffer.alloc(4);
      b.writeInt32BE(s.length, 0);
      parts.push(b, s);
    }
  }
  return pgMsg("D", Buffer.concat(parts));
}

async function createMockPgServer() {
  const ready = pgMsg("Z", Buffer.from("I"));
  const authOk = pgMsg("R", Buffer.from([0, 0, 0, 0]));
  const cmdOk = (tag = "SELECT 1") => pgMsg("C", pgStr(tag));

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let startupDone = false;
    let lastQuery = "";

    sock.on("data", (chunk) => {
      const piece = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      buf = Buffer.concat([buf, piece]);
      if (!startupDone) {
        if (buf.length < 8) return;
        const len = buf.readInt32BE(0);
        if (buf.length < len) return;
        const proto = buf.readInt32BE(4);
        buf = buf.subarray(len);
        if (proto === 80877103) {
          sock.write("N");
          return;
        }
        startupDone = true;
        sock.write(
          Buffer.concat([
            authOk,
            pgMsg("S", Buffer.concat([pgStr("server_version"), pgStr("16.0")])),
            ready,
          ])
        );
      }

      while (buf.length >= 5) {
        const type = String.fromCharCode(buf[0]);
        const len = buf.readInt32BE(1);
        if (buf.length < 1 + len) break;
        const body = buf.subarray(5, 1 + len);
        buf = buf.subarray(1 + len);

        if (type === "X") {
          sock.end();
          return;
        }
        if (type === "Q") {
          const sql = body.toString("utf8").replace(/\0$/, "");
          if (/SELECT\s+1/i.test(sql)) {
            sock.write(
              Buffer.concat([pgRowDesc(["?column?"]), pgDataRow(["1"]), cmdOk("SELECT 1"), ready])
            );
          } else {
            sock.write(Buffer.concat([cmdOk("OK"), ready]));
          }
        } else if (type === "P") {
          const idx1 = body.indexOf(0);
          const idx2 = body.indexOf(0, idx1 + 1);
          lastQuery = body.subarray(idx1 + 1, idx2).toString("utf8");
          sock.write(pgMsg("1", Buffer.alloc(0)));
        } else if (type === "B") {
          sock.write(pgMsg("2", Buffer.alloc(0)));
        } else if (type === "D") {
          if (/INSERT INTO sales/i.test(lastQuery)) {
            sock.write(
              Buffer.concat([
                pgMsg("t", Buffer.from([0, 0])),
                pgRowDesc(["id", "idempotency_key", "unit_id", "quantity", "status"]),
              ])
            );
          } else {
            sock.write(pgMsg("n", Buffer.alloc(0)));
          }
        } else if (type === "E") {
          if (/INSERT INTO sales/i.test(lastQuery)) {
            sock.write(
              Buffer.concat([
                pgDataRow(["1", "e2e-mock-sale", "1", "1", "PENDING"]),
                cmdOk("INSERT 0 1"),
              ])
            );
          } else {
            sock.write(cmdOk("OK"));
          }
        } else if (type === "S") {
          sock.write(ready);
        }
      }
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind mock Postgres server"));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    connectionString: `postgres://e2e:e2e@127.0.0.1:${port}/pharmatree`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function startIsolatedNextServer(envOverrides: Record<string, string>) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = createTempDir("pharmatree-e2e-api-t2-");

  // Prevent compiled build-time NEXT_PUBLIC_RPC_URL fallback from reaching live Sepolia HTTPS
  // during deterministic local mock-RPC fault-injection tests.
  const preloadPath = path.join(dataDir, "block-external-https.cjs");
  fs.writeFileSync(
    preloadPath,
    `const https = require("node:https");
const { EventEmitter } = require("node:events");
https.request = function () {
  const req = new EventEmitter();
  req.write = () => {};
  req.destroy = () => {};
  req.setTimeout = () => {};
  req.end = () => {
    process.nextTick(() => req.emit("error", new Error("External HTTPS blocked in offline E2E server")));
  };
  return req;
};
`,
    "utf8"
  );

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
    NODE_OPTIONS: [process.env.NODE_OPTIONS || "", `--require ${preloadPath}`].filter(Boolean).join(" "),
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
      // retry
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
// E2E-F8 Boundaries: /api/ready & /api/health
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F8 Boundaries: Readiness & Liveness Probes", () => {
  test("GET /api/ready 503 returns Cache-Control: no-store and cached=false across consecutive probes", async ({
    request,
  }) => {
    const res1 = await request.get("/api/ready");
    expect(res1.status()).toBe(503);
    expect(res1.headers()["cache-control"]).toBe("no-store");
    const body1 = await res1.json();
    expect(body1.ready).toBe(false);
    expect(body1.cached).toBe(false);

    const res2 = await request.get("/api/ready");
    expect(res2.status()).toBe(503);
    expect(res2.headers()["cache-control"]).toBe("no-store");
    const body2 = await res2.json();
    expect(body2.ready).toBe(false);
    expect(body2.cached).toBe(false);
  });

  test("Wrong x-ready-token hides checks/details on /api/ready and diagnostics on /api/health", async ({
    request,
  }) => {
    const readyRes = await request.get("/api/ready", {
      headers: { "x-ready-token": "wrong-token-value" },
    });
    expect(readyRes.status()).toBe(503);
    const readyBody = await readyRes.json();
    expect(readyBody.checks).toBeUndefined();
    expect(readyBody.details).toBeUndefined();
    expect(readyBody.missingEnv).toBeUndefined();

    const healthRes = await request.get("/api/health", {
      headers: { Authorization: "Bearer wrong-token-value" },
    });
    expect(healthRes.status()).toBe(200);
    const healthBody = await healthRes.json();
    expect(healthBody.diagnostics).toBeUndefined();
  });

  test("GET /api/health returns 503 degraded when mock RPC is unreachable/errors", async () => {
    const mockRpc = await createMockRpcServer();
    mockRpc.setFaultMode({ httpStatus: 500 });
    const srv = await startIsolatedNextServer({
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
    });

    try {
      const res = await fetch(`${srv.baseUrl}/api/health`);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("degraded");
      expect(body.checks.rpc).toBe("unreachable");
      expect(body.checks.contract).toBe("unresponsive");
    } finally {
      await srv.stop();
      await mockRpc.close();
    }
  });

  test("GET /api/ready transitions cleanly 503 -> 200 on consecutive probes when RPC recovers", async () => {
    const testWallet = ethers.Wallet.createRandom();
    const mockRpc = await createMockRpcServer({
      balances: { [testWallet.address]: "0x0de0b6b3a7640000" },
    });

    const srv = await startIsolatedNextServer({
      APP_ENV: "test",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      RELAYER_PRIVATE_KEY: testWallet.privateKey,
    });

    try {
      // Fault RPC after server/provider initialization so FallbackProvider has active runners
      mockRpc.setFaultMode({ httpStatus: 500 });
      await new Promise((r) => setTimeout(r, 350));

      const probe1 = await fetch(`${srv.baseUrl}/api/ready`, {
        headers: { "x-ready-token": E2E_READY_TOKEN },
      });
      expect(probe1.status).toBe(503);
      expect(probe1.headers.get("cache-control")).toBe("no-store");
      const body1 = await probe1.json();
      expect(body1.ready).toBe(false);
      expect(body1.cached).toBe(false);
      expect(body1.checks.rpc).toBe("fail");

      // Recover RPC: next probe must NOT be served stale 503
      mockRpc.resetFaultMode();
      await new Promise((r) => setTimeout(r, 350));

      const probe2 = await fetch(`${srv.baseUrl}/api/ready`, {
        headers: { "x-ready-token": E2E_READY_TOKEN },
      });
      expect(probe2.status).toBe(200);
      expect(probe2.headers.get("cache-control")).toBe("private, max-age=10");
      const body2 = await probe2.json();
      expect(body2.ready).toBe(true);
      expect(body2.status).toBe("ready");
      expect(body2.cached).toBe(false);
      expect(body2.checks.rpc).toBe("ok");
    } finally {
      await srv.stop();
      await mockRpc.close();
    }
  });

  test("GET /api/ready in production rejects placeholder RELAYER_PRIVATE_KEY via placeholderEnv", async () => {
    const mockRpc = await createMockRpcServer();
    const srv = await startIsolatedNextServer({
      APP_ENV: "production",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      RELAYER_PRIVATE_KEY: "your-relayer-private-key",
    });

    try {
      const res = await fetch(`${srv.baseUrl}/api/ready`, {
        headers: { "x-ready-token": E2E_READY_TOKEN },
      });
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.ready).toBe(false);
      expect(body.checks.env).toBe("fail");
      expect(body.placeholderEnv).toContain("RELAYER_PRIVATE_KEY");
    } finally {
      await srv.stop();
      await mockRpc.close();
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F9 Boundaries: POST /api/pos/verify
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F9 Boundaries: POST /api/pos/verify", () => {
  test("Missing both unitId and serial returns 404 UNIT_NOT_FOUND with Cache-Control: no-store", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: { audience: "pos" },
    });
    expect(res.status()).toBe(404);
    expect(res.headers()["cache-control"]).toContain("no-store");

    const body = await res.json();
    expect(body.authentic).toBe(false);
    expect(body.tierFailed).toBe(1);
    expect(body.reason).toBe("UNIT_NOT_FOUND");
  });

  test("Non-existent unitId > unitCounter returns uniform 404 UNIT_NOT_FOUND", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: { unitId: 999999, serial: "ANY-SERIAL-999", audience: "pos" },
    });
    expect(res.status()).toBe(404);
    expect(res.headers()["cache-control"]).toContain("no-store");

    const body = await res.json();
    expect(body.authentic).toBe(false);
    expect(body.tierFailed).toBe(1);
    expect(body.reason).toBe("UNIT_NOT_FOUND");
  });

  test("Wrong serial on audience: pos returns uniform 404 UNIT_NOT_FOUND identical to missing unit", async ({
    request,
  }) => {
    const missingRes = await request.post("/api/pos/verify", {
      data: { unitId: 999999, serial: "BADSERIAL", audience: "pos" },
    });
    const wrongSerialRes = await request.post("/api/pos/verify", {
      data: {
        unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
        serial: "WRONG-SERIAL-XYZ",
        audience: "pos",
      },
    });

    expect(wrongSerialRes.status()).toBe(404);
    expect(wrongSerialRes.headers()["cache-control"]).toContain("no-store");

    const missingBody = await missingRes.json();
    const wrongSerialBody = await wrongSerialRes.json();
    expect(wrongSerialBody).toEqual(missingBody);
  });

  test("Omitted serial on audience: consumer returns 200 with packagingSerialVerified=false and canDispense=false", async ({
    request,
  }) => {
    const res = await request.post("/api/pos/verify", {
      data: {
        unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
        audience: "consumer",
      },
    });
    expect(res.status()).toBe(200);

    const body = await res.json();
    expect(body.authentic).toBe(true);
    expect(body.packagingSerialVerified).toBe(false);
    expect(body.canDispense).toBe(false);
    expect(body.dispensable).toBe(false);
    expect(body.blockReason).toBe("UNVERIFIED_SERIAL");
  });

  test("Upstream RPC failure returns 502 RPC_FAILOVER_BUSY", async () => {
    const mockRpc = await createMockRpcServer();
    mockRpc.setFaultMode({ httpStatus: 502 });
    const srv = await startIsolatedNextServer({
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
    });

    try {
      const res = await fetch(`${srv.baseUrl}/api/pos/verify`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
          serial: UNIT_ACTIVE_PARACETAMOL.serial,
          audience: "pos",
        }),
      });
      expect(res.status).toBe(502);
      const body = await res.json();
      expect(body.authentic).toBe(false);
      expect(body.error).toBe("RPC_FAILOVER_BUSY");
    } finally {
      await srv.stop();
      await mockRpc.close();
    }
  });
});

// ---------------------------------------------------------------------------
// E2E-F10 Boundaries: POST /api/pos/sell
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F10 Boundaries: POST /api/pos/sell", () => {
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

  test("Unrecognized X-Tenant-Key returns 401 INVALID_TENANT_KEY with outcome=not_executed", async () => {
    const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": "non-existent-tenant-key",
      },
      body: JSON.stringify({ unitId: 1, quantity: 1 }),
    });
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("INVALID_TENANT_KEY");
    expect(body.outcome).toBe("not_executed");
  });

  test("Suspended tenant returns 401 TENANT_SUSPENDED with outcome=not_executed", async () => {
    const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": E2E_SUSPENDED_TENANT_KEY,
      },
      body: JSON.stringify({ unitId: 1, quantity: 1 }),
    });
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error).toBe("TENANT_SUSPENDED");
    expect(body.outcome).toBe("not_executed");
  });

  test("Restricted tenant with non-pharmacy vendorAddress returns 403 UNAUTHORIZED_TENANT_VENDOR with outcome=not_executed", async () => {
    const mockPg = await createMockPgServer();
    const pgSrv = await startIsolatedNextServer({
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      UPSTASH_REDIS_REST_URL: mockUpstash.url,
      UPSTASH_REDIS_REST_TOKEN: "e2e-mock-upstash-token",
      DATABASE_URL: mockPg.connectionString,
      POSTGRES_URL: mockPg.connectionString,
    });

    try {
      const res = await fetch(`${pgSrv.baseUrl}/api/pos/sell`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tenant-key": E2E_RESTRICTED_TENANT_KEY,
        },
        body: JSON.stringify({
          unitId: UNIT_ACTIVE_PARACETAMOL.unitId,
          quantity: 1,
          serial: UNIT_ACTIVE_PARACETAMOL.serial,
          vendorAddress: DEFAULT_MANUFACTURER_ADDRESS,
        }),
      });
      expect(res.status).toBe(403);

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("UNAUTHORIZED_TENANT_VENDOR");
      expect(body.outcome).toBe("not_executed");
    } finally {
      await pgSrv.stop();
      await mockPg.close();
    }
  });

  test("Missing unitId and non-integer quantity return 400 with outcome=not_executed", async () => {
    const missingIdRes = await fetch(`${srv.baseUrl}/api/pos/sell`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": E2E_TENANT_KEY,
      },
      body: JSON.stringify({ quantity: 1 }),
    });
    expect(missingIdRes.status).toBe(400);
    const missingIdBody = await missingIdRes.json();
    expect(missingIdBody.error).toBe("INVALID_UNIT_ID");
    expect(missingIdBody.outcome).toBe("not_executed");

    const floatQtyRes = await fetch(`${srv.baseUrl}/api/pos/sell`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": E2E_TENANT_KEY,
      },
      body: JSON.stringify({ unitId: 1, quantity: 2.75 }),
    });
    expect(floatQtyRes.status).toBe(400);
    const floatQtyBody = await floatQtyRes.json();
    expect(floatQtyBody.error).toBe("INVALID_QUANTITY");
    expect(floatQtyBody.outcome).toBe("not_executed");
  });

  test("Tenant-authenticated responses include X-RateLimit-* and X-Tenant-* headers", async () => {
    const res = await fetch(`${srv.baseUrl}/api/pos/sell`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Authorization: `Bearer ${E2E_TENANT_KEY}`,
      },
      body: JSON.stringify({ unitId: 1, quantity: 1 }),
    });
    expect(res.status).toBe(503);
    expect(res.headers.get("x-ratelimit-limit")).toBe("30");
    expect(Number(res.headers.get("x-ratelimit-remaining"))).toBeGreaterThanOrEqual(0);
    expect(Number(res.headers.get("x-ratelimit-reset"))).toBeGreaterThan(0);
    expect(res.headers.get("x-tenant-id")).toBe("e2e-tenant-primary");
    expect(res.headers.get("x-tenant-tier")).toBe("enterprise");
  });
});

// ---------------------------------------------------------------------------
// E2E-F11 Boundaries: Supporting Ledger & Seal APIs
// ---------------------------------------------------------------------------
test.describe("Tier 2 — E2E-F11 Boundaries: Supporting Ledger & Seal APIs", () => {
  test("GET /api/units clamps limit and supports cursor and status=2 filtering without serial exposure", async ({
    request,
  }) => {
    const page1Res = await request.get("/api/units?limit=3&cursor=0");
    expect(page1Res.status()).toBe(200);
    const page1 = await page1Res.json();
    expect(page1.units).toHaveLength(3);
    expect(page1.nextCursor).toBe(3);

    const page2Res = await request.get(`/api/units?limit=3&cursor=${page1.nextCursor}`);
    expect(page2Res.status()).toBe(200);
    const page2 = await page2Res.json();
    expect(page2.units).toHaveLength(3);
    expect(Number(page2.units[0].unitId)).toBeGreaterThan(3);

    const soldRes = await request.get("/api/units?status=2&limit=50");
    expect(soldRes.status()).toBe(200);
    const soldBody = await soldRes.json();
    expect(soldBody.units.length).toBeGreaterThanOrEqual(1);
    for (const u of soldBody.units) {
      expect(u.status).toBe(2);
      expect(u.serial === undefined || u.serial === "[PROTECTED]").toBe(true);
    }
  });

  test("POST /api/scan rejects invalid unitId with 400 and GET /api/scan?id=1 returns 200 under VERCEL_ENV=preview", async ({
    request,
  }) => {
    for (const badId of [0, -2, "not-a-number"]) {
      const badRes = await request.post("/api/scan", { data: { unitId: badId } });
      expect(badRes.status()).toBe(400);
    }

    const mockRpc = await createMockRpcServer();
    const previewSrv = await startIsolatedNextServer({
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      VERCEL_ENV: "preview",
    });

    try {
      const postRes = await fetch(`${previewSrv.baseUrl}/api/scan`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ unitId: 1, source: "e2e-preview" }),
      });
      expect(postRes.status).toBe(200);

      const getRes = await fetch(`${previewSrv.baseUrl}/api/scan?id=1`);
      expect(getRes.status).toBe(200);
      const body = await getRes.json();
      expect(body.unitId).toBe("1");
      expect(body.scanCount).toBeGreaterThanOrEqual(1);
      expect(body.seal).toBeNull();
    } finally {
      await previewSrv.stop();
      await mockRpc.close();
    }
  });

  test("POST /api/pos/incident enforces tenant auth, Zod validation, 2-decimal GPS rounding, and 1h deduplication", async ({
    request,
  }) => {
    const unauthRes = await request.post("/api/pos/incident", {
      data: { unitId: "1", tierFailed: 2 },
    });
    expect(unauthRes.status()).toBe(401);
    const unauthBody = await unauthRes.json();
    expect(unauthBody.error).toBe("UNAUTHORIZED_TENANT");

    const invalidZodRes = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: { unitId: "1", tierFailed: 99 },
    });
    expect(invalidZodRes.status()).toBe(400);
    const invalidZodBody = await invalidZodRes.json();
    expect(invalidZodBody.error).toBe("INVALID_INCIDENT_PAYLOAD");

    const uniqueUnit = `e2e-t2-dedup-${Date.now()}`;
    const firstRes = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: uniqueUnit,
        tierFailed: 4,
        vendorAddress: DEFAULT_PHARMACY_ADDRESS,
        coordinates: { latitude: 37.774929, longitude: -122.419416 },
      },
    });
    expect(firstRes.status()).toBe(200);
    const firstBody = await firstRes.json();
    expect(firstBody.success).toBe(true);
    expect(firstBody.deduped).toBeUndefined();
    expect(firstBody.incident.coordinates).toEqual({
      latitude: 37.77,
      longitude: -122.42,
    });

    const dupRes = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: uniqueUnit,
        tierFailed: 4,
        vendorAddress: DEFAULT_PHARMACY_ADDRESS,
      },
    });
    expect(dupRes.status()).toBe(200);
    const dupBody = await dupRes.json();
    expect(dupBody.success).toBe(true);
    expect(dupBody.deduped).toBe(true);
    expect(dupBody.incident.incidentId).toBe(firstBody.incident.incidentId);
  });

  test("POST /api/pos/seal/reset returns 400 INVALID_PARAMETERS and 401 EXPIRED_SIGNATURE", async ({
    request,
  }) => {
    const missingRes = await request.post("/api/pos/seal/reset", {
      data: {},
    });
    expect(missingRes.status()).toBe(400);
    const missingBody = await missingRes.json();
    expect(missingBody.error).toBe("INVALID_PARAMETERS");

    const expiredRes = await request.post("/api/pos/seal/reset", {
      data: {
        unitId: 1,
        callerAddress: DEFAULT_MANUFACTURER_ADDRESS,
        signature: `0x${"11".repeat(64)}1b`,
        nonce: `0x${"22".repeat(32)}`,
        deadline: Math.floor(Date.now() / 1000) - 60,
      },
    });
    expect(expiredRes.status()).toBe(401);
    const expiredBody = await expiredRes.json();
    expect(expiredBody.error).toBe("EXPIRED_SIGNATURE");
  });

  test("POST /api/units/issue-seal rejects missing tenant key (401) and invalid unitId/serialHash (400)", async ({
    request,
  }) => {
    const unauthRes = await request.post("/api/units/issue-seal", {
      data: { unitId: 1 },
    });
    expect(unauthRes.status()).toBe(401);
    const unauthBody = await unauthRes.json();
    expect(unauthBody.success).toBe(false);
    expect(unauthBody.error).toBe("MISSING_TENANT_KEY");

    const badUnitRes = await request.post("/api/units/issue-seal", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: { unitId: 0 },
    });
    expect(badUnitRes.status()).toBe(400);
    const badUnitBody = await badUnitRes.json();
    expect(badUnitBody.error).toBe("INVALID_UNIT_ID");

    const badHashRes = await request.post("/api/units/issue-seal", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: { unitId: 1, serialHash: "not-hex" },
    });
    expect(badHashRes.status()).toBe(400);
    const badHashBody = await badHashRes.json();
    expect(badHashBody.error).toBe("INVALID_SERIAL_HASH");
  });
});
