import { test, expect, type Page } from "@playwright/test";
import crypto from "node:crypto";
import fs from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ethers } from "ethers";
import {
  E2E_TENANT_KEY,
  E2E_READY_TOKEN,
  E2E_UNITS,
  TEST_ACCOUNTS,
  UNIT_ACTIVE_ATORVASTATIN,
  UNIT_ACTIVE_IBUPROFEN,
  UNIT_ACTIVE_PARACETAMOL,
  UNIT_PENDING_INSULIN,
  UNIT_RECALLED_IBUPROFEN,
  buildPosVerifyResponse,
  injectKnownSerials,
  injectTenantKey,
  installMockRpcRoutes,
  installMockWallet,
  stubIssueSeal,
  stubPosIncident,
  stubPosSell,
  stubPosVerify,
  stubScan,
} from "./helpers/browserFixtures";
import {
  DEFAULT_CONTRACT_ADDRESS,
  DEFAULT_PHARMACY_ADDRESS,
  createMockMonitorTargetServer,
  createMockRpcServer,
  createMockRpcState,
  createTempDir,
  removeTempDir,
  type MockUnitRecord,
  type MutableMockRpcState,
} from "./helpers/httpServerHelper";

const repoRoot = path.resolve(__dirname, "../..");
const frontendDir = path.resolve(__dirname, "..");
const monitorWorkerPath = path.join(repoRoot, "scripts", "monitor-worker.mjs");
const checkDocCountsPath = path.join(repoRoot, "scripts", "check-doc-counts.mjs");
const auditTestsPath = path.join(repoRoot, "scripts", "audit-tests.mjs");
const verifyGate3Path = path.join(repoRoot, "scripts", "verify-gate3-browser.mjs");

const PHARMA_WRITE_IFACE = new ethers.Interface([
  "function createRootUnit(uint8 _level, string _metadata, uint256 _quantity, bytes32 _serialHash, uint256 _expiry)",
  "function addManufacturer(address _account)",
  "function addHandler(address _account)",
  "function initiateTransfer(uint256 _unitId, address _to)",
  "function initiatePartialTransfer(uint256 _unitId, address _to, uint256 _quantity)",
  "function initiatePartialTransferWithSerialHash(uint256 _unitId, address _to, uint256 _quantity, bytes32 _childSerialHash)",
  "function acceptTransfer(uint256 _unitId)",
  "function rejectTransfer(uint256 _unitId)",
  "function clearRejected(uint256 _unitId, bytes32 _evidenceHash)",
  "function reclaimRejectedUnit(uint256 _unitId)",
  "function markAsSold(uint256 _unitId)",
  "function sellQuantityWithSerialHash(uint256 _unitId, uint256 _quantity, bytes32 _childSerialHash)",
]);

const TOPIC_UNIT_CREATED = ethers.id("UnitCreated(uint256,uint256,uint8,address)");
const TOPIC_TRANSFER_INITIATED = ethers.id("TransferInitiated(uint256,address,address)");
const TOPIC_TRANSFER_COMPLETED = ethers.id("TransferCompleted(uint256,address,address)");
const TOPIC_TRANSFER_REJECTED = ethers.id("TransferRejected(uint256,address,address)");
const TOPIC_UNIT_SOLD = ethers.id("UnitSold(uint256,address)");

function attachErrorCollector(page: Page, opts: { ignoreHttpStatuses?: number[] } = {}) {
  const pageErrors: string[] = [];
  const consoleErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      const text = msg.text();
      if (opts.ignoreHttpStatuses?.some((status) => text.includes(`status of ${status}`))) {
        return;
      }
      consoleErrors.push(text);
    }
  });
  return {
    assertZeroErrors() {
      expect(pageErrors, `Unexpected pageerror(s): ${pageErrors.join("; ")}`).toEqual([]);
      expect(consoleErrors, `Unexpected console.error(s): ${consoleErrors.join("; ")}`).toEqual([]);
    },
  };
}

function pushMockLog(
  state: MutableMockRpcState,
  txHash: string,
  topics: string[],
  data = "0x"
) {
  state.logs.push({
    address: DEFAULT_CONTRACT_ADDRESS,
    topics,
    data,
    blockNumber: state.blockNumberHex,
    transactionHash: txHash,
    transactionIndex: "0x0",
    blockHash: `0x${"1".repeat(64)}`,
    logIndex: `0x${state.logs.length.toString(16)}`,
    removed: false,
  });
}

async function attachStatefulTxBridge(page: Page, state: MutableMockRpcState) {
  let txCounter = 0;
  await page.exposeFunction("__e2eApplyTx", (dataHex: string, fromAddr: string) => {
    txCounter += 1;
    const txHash = `0x${txCounter.toString(16).padStart(64, "0")}`;
    const parsed = PHARMA_WRITE_IFACE.parseTransaction({ data: dataHex });
    if (!parsed) return;

    const sender = ethers.getAddress(fromAddr || state.admin);
    const abiCoder = ethers.AbiCoder.defaultAbiCoder();

    switch (parsed.name) {
      case "createRootUnit": {
        const level = Number(parsed.args[0]);
        const metadata = String(parsed.args[1]);
        const quantity = Number(parsed.args[2]);
        const serialHash = String(parsed.args[3]);
        const expiry = Number(parsed.args[4]);
        const newId = state.unitCounter + 1;
        state.unitCounter = newId;
        state.units.set(newId, {
          unitId: newId,
          parentId: 0,
          rootId: newId,
          level,
          manufacturer: sender,
          currentOwner: sender,
          pendingReceiver: ethers.ZeroAddress,
          status: 0,
          quantity,
          metadata,
          serialHash,
          expiry,
        });
        state.serialHashToUnitId.set(serialHash.toLowerCase(), newId);
        pushMockLog(
          state,
          txHash,
          [
            TOPIC_UNIT_CREATED,
            ethers.zeroPadValue(ethers.toBeHex(newId), 32),
            ethers.ZeroHash,
            ethers.zeroPadValue(sender, 32),
          ],
          abiCoder.encode(["uint8"], [level])
        );
        break;
      }
      case "addManufacturer": {
        const target = String(parsed.args[0]).toLowerCase();
        state.manufacturers.add(target);
        break;
      }
      case "addHandler": {
        const target = String(parsed.args[0]).toLowerCase();
        state.handlers.add(target);
        break;
      }
      case "initiateTransfer": {
        const unitId = Number(parsed.args[0]);
        const to = ethers.getAddress(String(parsed.args[1]));
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.status = 1;
        unit.pendingReceiver = to;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_INITIATED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
          ethers.zeroPadValue(to, 32),
        ]);
        break;
      }
      case "initiatePartialTransfer":
      case "initiatePartialTransferWithSerialHash": {
        const unitId = Number(parsed.args[0]);
        const to = ethers.getAddress(String(parsed.args[1]));
        const qty = Number(parsed.args[2]);
        const providedSerialHash = parsed.args.length > 3 ? String(parsed.args[3]) : ethers.ZeroHash;
        const unit = state.units.get(unitId);
        if (!unit) break;

        if (qty >= unit.quantity) {
          unit.status = 1;
          unit.pendingReceiver = to;
          pushMockLog(state, txHash, [
            TOPIC_TRANSFER_INITIATED,
            ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
            ethers.zeroPadValue(unit.currentOwner, 32),
            ethers.zeroPadValue(to, 32),
          ]);
        } else {
          unit.quantity -= qty;
          const childId = state.unitCounter + 1;
          state.unitCounter = childId;
          state.units.set(childId, {
            unitId: childId,
            parentId: unit.unitId,
            rootId: unit.rootId || unit.unitId,
            level: unit.level,
            manufacturer: unit.manufacturer,
            currentOwner: unit.currentOwner,
            pendingReceiver: to,
            status: 1,
            quantity: qty,
            metadata: unit.metadata,
            serialHash: providedSerialHash,
            expiry: unit.expiry,
          });
          pushMockLog(
            state,
            txHash,
            [
              TOPIC_UNIT_CREATED,
              ethers.zeroPadValue(ethers.toBeHex(childId), 32),
              ethers.zeroPadValue(ethers.toBeHex(unit.unitId), 32),
              ethers.zeroPadValue(unit.currentOwner, 32),
            ],
            abiCoder.encode(["uint8"], [unit.level])
          );
          pushMockLog(state, txHash, [
            TOPIC_TRANSFER_INITIATED,
            ethers.zeroPadValue(ethers.toBeHex(childId), 32),
            ethers.zeroPadValue(unit.currentOwner, 32),
            ethers.zeroPadValue(to, 32),
          ]);
        }
        break;
      }
      case "acceptTransfer": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        const prevOwner = unit.currentOwner;
        unit.currentOwner = unit.pendingReceiver !== ethers.ZeroAddress ? unit.pendingReceiver : sender;
        unit.pendingReceiver = ethers.ZeroAddress;
        unit.status = 0;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_COMPLETED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(prevOwner, 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
        ]);
        break;
      }
      case "rejectTransfer": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.pendingReceiver = ethers.ZeroAddress;
        unit.status = 3;
        pushMockLog(state, txHash, [
          TOPIC_TRANSFER_REJECTED,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(unit.currentOwner, 32),
          ethers.zeroPadValue(sender, 32),
        ]);
        break;
      }
      case "clearRejected":
      case "reclaimRejectedUnit": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.status = 0;
        unit.pendingReceiver = ethers.ZeroAddress;
        break;
      }
      case "markAsSold": {
        const unitId = Number(parsed.args[0]);
        const unit = state.units.get(unitId);
        if (!unit) break;
        unit.status = 2;
        unit.quantity = 0;
        pushMockLog(state, txHash, [
          TOPIC_UNIT_SOLD,
          ethers.zeroPadValue(ethers.toBeHex(unitId), 32),
          ethers.zeroPadValue(sender, 32),
        ]);
        break;
      }
      default:
        break;
    }
  });

  await page.addInitScript(() => {
    const win = window as any;
    const origEth = win.ethereum;
    if (!origEth) return;
    const origReq = origEth.request.bind(origEth);
    origEth.request = async (args: { method: string; params?: any[] }) => {
      if (args.method === "eth_sendTransaction" && args.params?.[0]?.data) {
        const tx = args.params[0];
        await win.__e2eApplyTx(tx.data, tx.from || origEth.selectedAddress || "");
      }
      return origReq(args);
    };
  });
}

function runNodeCli(
  scriptPath: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv } = {}
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: opts.cwd ?? repoRoot,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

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
        reject(new Error("Failed to allocate free port"));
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

async function startIsolatedNextServer(envOverrides: Record<string, string>) {
  const port = await getFreePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const dataDir = createTempDir("pharmatree-e2e-t3-");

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

type MonitorWorkerModule = {
  runMonitor: (
    env: Record<string, unknown>,
    deps?: {
      fetch?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
      now?: () => number;
    }
  ) => Promise<{ ok: boolean; failures: Array<{ probe: string; reason: string }> }>;
};

async function loadMonitorWorker(): Promise<MonitorWorkerModule> {
  return (await import(pathToFileURL(monitorWorkerPath).href)) as MonitorWorkerModule;
}

function createMemoryKv() {
  const store = new Map<string, string>();
  return {
    store,
    async get(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    async put(key: string, val: string) {
      store.set(key, String(val));
    },
  };
}

test.describe("Tier 3 — Cross-Feature Pairwise Combinations (P1..P14)", () => {
  test("P1: GS1 Link (/01/gtin/10/lot/21/serial) enforces Referrer-Policy/Cache-Control, preserves params on /verify, fires /api/scan, and verifies Tier 5 scratch seal", async ({
    page,
    request,
  }) => {
    const errs = attachErrorCollector(page);
    const gs1Path = `/01/${UNIT_ACTIVE_ATORVASTATIN.gtin}/10/${UNIT_ACTIVE_ATORVASTATIN.lot}/21/${UNIT_ACTIVE_ATORVASTATIN.serial}`;

    // Verify GS1 Digital Link HTTP security headers before redirect
    const gs1Res = await request.get(gs1Path, { maxRedirects: 0 });
    expect(gs1Res.status()).toBe(307);
    expect(gs1Res.headers()["referrer-policy"]).toBe("no-referrer");
    expect(gs1Res.headers()["cache-control"]).toContain("no-store");
    expect(gs1Res.headers()["location"]).toContain(
      `/verify?unitId=14&serial=${UNIT_ACTIVE_ATORVASTATIN.serial}&gtin=${UNIT_ACTIVE_ATORVASTATIN.gtin}&lot=${UNIT_ACTIVE_ATORVASTATIN.lot}`
    );

    // Override Unit #14 in browser mock RPC as dispensed (status: 2) so Tier 5 scratch seal renders after redirect
    const customUnits = E2E_UNITS.map((u) =>
      u.unitId === 14 ? { ...u, status: 2, quantity: 0 } : u
    );
    await installMockRpcRoutes(page, { units: customUnits });
    const scanStub = await stubScan(page);
    const verifyStub = await stubPosVerify(page, (ctx) => {
      const unit14Sold = customUnits.find((u) => u.unitId === 14)!;
      if (ctx.body?.scratchSecret === "SEALGS1PT14") {
        return {
          status: 200,
          body: buildPosVerifyResponse(unit14Sold, {
            sealProvisioned: true,
            tamperSealStatus: "verified",
            tiers: { tier2_unsold: true, tier5_tamperValid: true },
          }),
        };
      }
      return {
        status: 200,
        body: buildPosVerifyResponse(unit14Sold, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
          tiers: { tier2_unsold: true, tier5_tamperValid: false },
        }),
      };
    });

    await page.goto(`${gs1Path}#secret=sealgs1pt14`);
    await expect(page).toHaveURL(
      new RegExp(
        `/verify\\?unitId=14&serial=${UNIT_ACTIVE_ATORVASTATIN.serial}&gtin=${UNIT_ACTIVE_ATORVASTATIN.gtin}&lot=${UNIT_ACTIVE_ATORVASTATIN.lot}`
      )
    );
    await expect(page.getByText("Atorvastatin 20mg")).toBeVisible();

    const scanCalls = scanStub.getCalls();
    expect(scanCalls.some((c) => c.method === "POST" && String(c.body?.unitId) === "14")).toBe(true);

    const scratchInput = page.getByPlaceholder("Enter 12-char scratch seal code");
    await expect(scratchInput).toBeVisible();
    if ((await scratchInput.inputValue()) !== "SEALGS1PT14") {
      await scratchInput.fill("SEALGS1PT14");
    }
    await page.getByRole("button", { name: "Verify Seal Code" }).click();

    await expect(
      page.getByRole("heading", { name: /Seal Verified Genuine: Single-Use Dispensed Unit/i })
    ).toBeVisible();
    expect(verifyStub.getCalls().some((c) => c.body?.scratchSecret === "SEALGS1PT14")).toBe(true);

    errs.assertZeroErrors();
  });

  test("P2: In-transit unit blocked on /pos, accepted by handler on /verify, then verified dispensable on /pos", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
    await attachStatefulTxBridge(page, rpcState);
    await injectKnownSerials(page, [UNIT_PENDING_INSULIN]);
    await injectTenantKey(page);

    await stubScan(page);
    await stubPosVerify(page, () => {
      const liveUnit9 = rpcState.units.get(9)!;
      return { status: 200, body: buildPosVerifyResponse(liveUnit9) };
    });

    // 1. In-transit unit #9 is locked on /pos
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("9");
    await page.getByRole("button", { name: "Inspect" }).click();

    await expect(page.getByText("IN TRANSIT: DISPENSING LOCKED")).toBeVisible();
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

    // 2. Handler accepts incoming shipment on /verify
    await page.goto(`/verify?unitId=9&serial=${UNIT_PENDING_INSULIN.serial}`);
    await expect(page.getByText("Inbound Shipment Assigned to Your Wallet")).toBeVisible();
    await page.getByRole("button", { name: "Accept Shipment into Custody" }).click();
    await expect(page.getByText("Inbound Shipment Assigned to Your Wallet")).toHaveCount(0);
    await expect(page.getByText("Active / In Stock")).toBeVisible();
    expect(rpcState.units.get(9)!.status).toBe(0);

    // 3. Unit #9 is now Active in pharmacy custody and dispensable on /pos
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("9");
    await page.getByRole("button", { name: "Inspect" }).click();

    await expect(page.getByTestId("pos-presale-card")).toBeVisible();
    await expect(page.getByText("✓ Authorized Dispensary Stock")).toBeVisible();
    await expect(page.getByText("✓ Verified Transit Handshake")).toBeVisible();
    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();

    errs.assertZeroErrors();
  });

  test("P3: POS scan + sessionStorage.pharma_tenant_key flows X-Tenant-Key into /api/pos/verify & /api/pos/sell and updates quota badge", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    await installMockRpcRoutes(page);
    await injectTenantKey(page, E2E_TENANT_KEY);
    await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);

    const verifyStub = await stubPosVerify(page, () => ({
      status: 200,
      headers: {
        "x-tenant-id": "e2e-tenant-primary",
        "x-tenant-tier": "enterprise",
        "x-tenant-quota-remaining": "999",
      },
      body: buildPosVerifyResponse(UNIT_ACTIVE_IBUPROFEN),
    }));

    const sellStub = await stubPosSell(page, () => ({
      status: 200,
      headers: {
        "x-tenant-id": "e2e-tenant-primary",
        "x-tenant-tier": "enterprise",
        "x-tenant-quota-remaining": "998",
      },
      body: {
        success: true,
        txHash: `0x${"3".repeat(64)}`,
        dispensedQuantity: 20,
        remainingQuantity: 0,
        soldUnitId: 8,
        isFractional: false,
      },
    }));

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
    await page.getByRole("button", { name: "Inspect" }).click();

    await expect(page.getByText("Tenant: e2e-tenant-primary (999 tx left)")).toBeVisible();

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();

    await expect(page.getByText("Tenant: e2e-tenant-primary (998 tx left)")).toBeVisible();
    await expect(page.getByTestId("pos-dispense-receipt")).toBeVisible();

    expect(verifyStub.getCalls()[0].headers["x-tenant-key"]).toBe(E2E_TENANT_KEY);
    expect(sellStub.getCalls()[0].headers["x-tenant-key"]).toBe(E2E_TENANT_KEY);

    errs.assertZeroErrors();
  });

  test("P4: /api/pos/sell outcome=not_executed unlocks retry in dispenseMachine vs bare 503 locking into Transaction Status Unknown", async ({
    page,
  }) => {
    await installMockRpcRoutes(page);
    await injectTenantKey(page);
    await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
    await stubPosVerify(page, { status: 200, body: buildPosVerifyResponse(UNIT_ACTIVE_IBUPROFEN) });

    await stubPosSell(page, [
      {
        status: 503,
        body: {
          success: false,
          error: "STORE_UNAVAILABLE",
          outcome: "not_executed",
          message: "Durable store unavailable pre-broadcast",
        },
      },
      {
        status: 503,
        body: {
          success: false,
          error: "RELAYER_TIMEOUT",
          message: "Post-broadcast status unknown",
        },
      },
    ]);

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
    await page.getByRole("button", { name: "Inspect" }).click();

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();

    // 1. Pre-broadcast 503 w/ outcome: "not_executed" -> Transaction Failed + Dismiss unlocks retry
    await confirmBtn.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Failed" })).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Dismiss" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(confirmBtn).toBeEnabled();

    // 2. Bare 503 without outcome -> locked Transaction Status Unknown (no Dismiss, Escape blocked)
    await confirmBtn.click();
    await expect(dialog.getByRole("heading", { name: "Transaction Status Unknown" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Dismiss" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(confirmBtn).toBeDisabled();
    await expect(confirmBtn).toContainText("Dispensing Blocked: Status Unknown");
  });

  test("P5: POS 409 contention retries converge on 200 confirmed receipt with invariant Idempotency-Key", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page, { ignoreHttpStatuses: [409] });
    await installMockRpcRoutes(page);
    await injectTenantKey(page);
    await injectKnownSerials(page, [UNIT_ACTIVE_IBUPROFEN]);
    await stubPosVerify(page, { status: 200, body: buildPosVerifyResponse(UNIT_ACTIVE_IBUPROFEN) });

    const sellStub = await stubPosSell(page, [
      {
        status: 409,
        headers: { "Retry-After": "0.05" },
        body: { error: "CONCURRENT_LOCK", message: "Contention 1" },
      },
      {
        status: 409,
        headers: { "Retry-After": "0.05" },
        body: { error: "CONCURRENT_LOCK", message: "Contention 2" },
      },
      {
        status: 200,
        body: {
          success: true,
          txHash: `0x${"4".repeat(64)}`,
          dispensedQuantity: 20,
          remainingQuantity: 0,
          soldUnitId: 8,
          isFractional: false,
        },
      },
    ]);

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("8");
    await page.getByRole("button", { name: "Inspect" }).click();

    const confirmBtn = page.getByTestId("pos-confirm-button");
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Transaction Confirmed" })).toBeVisible();
    await dialog.getByRole("button", { name: "Done" }).click();

    await expect(page.getByTestId("pos-dispense-receipt")).toHaveCount(1);
    const calls = sellStub.getCalls();
    expect(calls).toHaveLength(3);
    const key0 = calls[0].headers["idempotency-key"];
    expect(key0).toBeTruthy();
    expect(calls[1].headers["idempotency-key"]).toBe(key0);
    expect(calls[2].headers["idempotency-key"]).toBe(key0);

    errs.assertZeroErrors();
  });

  test("P6: POS counterfeit detection triggers POST /api/pos/incident Quarantine UI and /api/pos/incident API round-trip", async ({
    page,
    request,
  }) => {
    const errs = attachErrorCollector(page);
    await installMockRpcRoutes(page);
    await injectKnownSerials(page, [UNIT_RECALLED_IBUPROFEN]);
    await stubPosVerify(page, { status: 200, body: buildPosVerifyResponse(UNIT_RECALLED_IBUPROFEN) });
    const incidentStub = await stubPosIncident(page);

    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("11");
    await page.getByRole("button", { name: "Inspect" }).click();

    await expect(page.getByText("CRITICAL: DO NOT DISPENSE")).toBeVisible();
    await page.getByRole("button", { name: "Lock & Quarantine Stock" }).click();
    await expect(page.getByRole("button", { name: "Quarantine Logged (INC-E2E-001)" })).toBeVisible();
    await expect(page.getByText("Quarantined (INC-E2E-001)")).toBeVisible();

    const intercepted = incidentStub.getCalls();
    expect(intercepted).toHaveLength(1);
    expect(String(intercepted[0].body?.unitId)).toBe("11");
    expect(intercepted[0].body?.reason).toBe("BATCH_RECALLED");

    // Verify genuine /api/pos/incident POST -> GET persistence round-trip against running Next.js server
    const uniqueUnitId = `e2e-p6-${Date.now()}`;
    const postRes = await request.post("/api/pos/incident", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
      data: {
        unitId: uniqueUnitId,
        tierFailed: 4,
        reason: "BATCH_RECALLED",
        message: "Recalled unit quarantined in P6",
        vendorAddress: DEFAULT_PHARMACY_ADDRESS,
      },
    });
    expect(postRes.status()).toBe(200);
    const postBody = await postRes.json();
    expect(postBody.success).toBe(true);
    expect(postBody.incident.unitId).toBe(uniqueUnitId);

    const getRes = await request.get("/api/pos/incident?limit=25", {
      headers: { "x-tenant-key": E2E_TENANT_KEY },
    });
    expect(getRes.status()).toBe(200);
    expect(getRes.headers()["cache-control"]).toBe("no-store");
    const getBody = await getRes.json();
    const found = getBody.incidents.find((inc: any) => inc.unitId === uniqueUnitId);
    expect(found).toBeDefined();
    expect(found.tier).toBe(4);

    errs.assertZeroErrors();
  });

  test("P7: Manufacturer /create + POST /api/units/issue-seal surfaces Public QR in /inventory and resolves on /verify", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.manufacturer, createdUnitId: 15 });
    await attachStatefulTxBridge(page, rpcState);
    const issueSealStub = await stubIssueSeal(page);
    await stubScan(page);
    await stubPosVerify(page, (ctx) => {
      const unit15 = rpcState.units.get(15)!;
      return {
        status: 200,
        body: buildPosVerifyResponse(unit15, {
          sealProvisioned: true,
          tamperSealStatus: "unverified",
        }),
      };
    });

    await page.goto("/create");
    await page.locator("#med-name").fill("Cefixime 400mg");
    await page.locator("#med-quantity").fill("45");
    await page.getByRole("button", { name: "Register Medicine Unit" }).click();

    await expect(page.getByText(/Medicine batch registered: Cefixime 400mg \(Unit #15\)/i)).toBeVisible();
    expect(issueSealStub.getCalls()).toHaveLength(1);
    expect(issueSealStub.getCalls()[0].body.unitId).toBe("15");

    // Appears in /inventory with Public QR modal
    await page.goto("/inventory");
    const unit15Btn = page.getByRole("button", { name: /UNIT #15.*Cefixime 400mg/i });
    await expect(unit15Btn).toBeVisible();
    await unit15Btn.click();
    await page.getByRole("button", { name: "Public QR Code" }).click();

    const qrDialog = page.getByRole("dialog", { name: "Public Verification QR" });
    await expect(qrDialog).toBeVisible();
    await expect(qrDialog.getByText("Cefixime 400mg")).toBeVisible();
    await qrDialog.getByRole("button", { name: "Close dialog" }).click();

    // Extract saved serial + gtin + lot from localStorage and resolve on /verify
    const saved = await page.evaluate(() => {
      const raw = window.localStorage.getItem("pharmatree_known_serials");
      return raw ? JSON.parse(raw)["15"] : null;
    });
    expect(saved?.serial).toBeTruthy();

    await page.goto(
      `/verify?unitId=15&serial=${encodeURIComponent(saved.serial)}&gtin=${encodeURIComponent(saved.gtin)}&lot=${encodeURIComponent(saved.lot)}`
    );
    await expect(page.getByRole("heading", { name: "Verified Authentic Pharmaceutical - In Stock" })).toBeVisible();
    await expect(page.getByText("Cefixime 400mg")).toBeVisible();

    errs.assertZeroErrors();
  });

  test("P8: Admin role grant on /admin unlocks Sidebar Create Unit link and /create minting form for newly authorized wallet", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const targetWallet = "0x2222222222222222222222222222222222222222";
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: targetWallet });
    await attachStatefulTxBridge(page, rpcState);

    // 1. Unprivileged wallet lacks Create Unit in sidebar & sees Access Restricted on /create
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/create");
    const aside = page.locator('aside[aria-label="Main Navigation"]');
    await expect(aside.getByRole("link", { name: "Create Unit" })).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Access Restricted" })).toBeVisible();

    // 2. Navigate to /admin, wait for wallet listener mount, switch to Admin wallet, and grant Manufacturer role
    await page.goto("/admin");
    await expect(page.getByRole("heading", { name: "Administrator Privileges Required" })).toBeVisible();
    await page.evaluate((adminAddr) => {
      (window as any).__e2eMockWallet.setAccount(adminAddr);
    }, TEST_ACCOUNTS.admin);
    await expect(page.getByRole("heading", { name: "Access & Role Management" })).toBeVisible();
    await page.locator("#target-address").fill(targetWallet);
    await page.locator("#role-select").selectOption("manufacturer");
    await page.getByRole("button", { name: "Grant Manufacturer Role" }).click();
    await expect(page.getByText(`Manufacturer role granted to ${targetWallet}.`)).toBeVisible();

    // 3. Switch back to targetWallet via accountsChanged -> Sidebar Create Unit unlocks -> click to /create
    await page.evaluate((addr) => {
      (window as any).__e2eMockWallet.setAccount(addr);
    }, targetWallet);
    const createLink = aside.getByRole("link", { name: "Create Unit" });
    await expect(createLink).toBeVisible();
    await createLink.click();
    await expect(page).toHaveURL(/\/create$/);
    await expect(page.getByRole("heading", { name: "Create Medicine Batch" })).toBeVisible();

    errs.assertZeroErrors();
  });

  test("P9: Partial custody transfer on /transfers + recipient Accept updates /inventory partitions and /transfers audit trail", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const rpcState = createMockRpcState();
    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
    await attachStatefulTxBridge(page, rpcState);

    // 1. Pharmacy initiates partial transfer of 5 units from Unit #8 (qty 20) to Manufacturer
    await page.goto("/transfers");
    await page.locator("#unit-select").selectOption("8");
    await page.locator("#transfer-receiver").fill(TEST_ACCOUNTS.manufacturer);
    await page.locator("#transfer-quantity").fill("5");
    await page.getByRole("button", { name: "Initiate Transfer" }).click();
    await expect(page.getByText("Custody transfer initiated. Awaiting receiver approval.")).toBeVisible();

    // 2. Manufacturer accepts incoming Unit #15 on /transfers (switch wallet in-place via accountsChanged)
    await page.evaluate((mfrAddr) => {
      (window as any).__e2eMockWallet.setAccount(mfrAddr);
    }, TEST_ACCOUNTS.manufacturer);
    const acceptButtons = page.getByRole("button", { name: "Accept", exact: true });
    await expect(acceptButtons.first()).toBeVisible();
    await acceptButtons.first().click();
    await expect(page.getByText("Custody transfer accepted. Medicine added to inventory.")).toBeVisible();

    // Audit trail reflects completed transfer after reload
    await page.reload();
    await expect(page.getByRole("heading", { name: "Custody Audit Trail & Activity" })).toBeVisible();
    await expect(page.getByText(/Transfer (Accepted|Delivered)/).first()).toBeVisible();

    // 3. /inventory (as Manufacturer) reflects parent Unit #8 + Sub-Unit Partition #8.1 (Qty 5)
    await page.goto("/inventory");
    await expect(page.getByRole("heading", { name: /Medicine Inventory/i })).toBeVisible();
    await page.evaluate((mfrAddr) => {
      (window as any).__e2eMockWallet.setAccount(mfrAddr);
    }, TEST_ACCOUNTS.manufacturer);
    const unit8Btn = page.getByRole("button", { name: /^UNIT #8\s*·\s*Ibuprofen 400mg/i });
    await expect(unit8Btn).toBeVisible();
    await unit8Btn.click();
    await expect(page.getByText("Sub-Unit Partitions (1)")).toBeVisible();
    await expect(page.getByText("Qty 5").first()).toBeVisible();

    errs.assertZeroErrors();
  });

  test("P10: Rejected transfer on /transfers quarantines unit on /pos and enables QA Reclaim in /inventory", async ({
    page,
  }) => {
    const errs = attachErrorCollector(page);
    const futureExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
    const partition15: MockUnitRecord = {
      unitId: 15,
      parentId: 3,
      rootId: 3,
      level: 1,
      manufacturer: TEST_ACCOUNTS.manufacturer,
      currentOwner: TEST_ACCOUNTS.manufacturer,
      pendingReceiver: TEST_ACCOUNTS.pharmacy,
      status: 1,
      quantity: 5,
      metadata: "Pallet Alpha Partition 15",
      serialHash: ethers.ZeroHash,
      expiry: futureExpiry,
    };
    const rpcState = createMockRpcState({
      units: [...E2E_UNITS, partition15],
      qas: [TEST_ACCOUNTS.qa, TEST_ACCOUNTS.manufacturer],
    });

    await installMockRpcRoutes(page, rpcState);
    await installMockWallet(page, { address: TEST_ACCOUNTS.pharmacy });
    await attachStatefulTxBridge(page, rpcState);
    await stubPosVerify(page, () => {
      const liveUnit15 = rpcState.units.get(15)!;
      return { status: 200, body: buildPosVerifyResponse(liveUnit15) };
    });

    // 1. Pharmacy rejects incoming Unit #15 on /transfers
    await page.goto("/transfers");
    await expect(page.getByText("Pallet Alpha Partition 15").first()).toBeVisible();
    const card = page
      .locator("div")
      .filter({ hasText: "Pallet Alpha Partition 15" })
      .filter({ has: page.getByRole("button", { name: "Reject", exact: true }) })
      .last();
    await card.getByRole("button", { name: "Reject", exact: true }).click();
    await expect(page.getByText("Custody transfer rejected.")).toBeVisible();

    // 2. Unit #15 is quarantined on /pos
    await page.goto("/pos");
    await page.getByPlaceholder("Enter numerical unit ID (e.g. 1, 2, 8)").fill("15");
    await page.getByRole("button", { name: "Inspect" }).click();
    await expect(page.getByText("QUARANTINE ISOLATION")).toBeVisible();
    await expect(page.getByTestId("pos-confirm-button")).toHaveCount(0);

    // 3. Manufacturer/QA reclaims rejected partition in /inventory -> restored to Active
    await page.goto("/inventory");
    await expect(page.getByRole("heading", { name: /Medicine Inventory/i })).toBeVisible();
    await page.evaluate((mfrAddr) => {
      (window as any).__e2eMockWallet.setAccount(mfrAddr);
    }, TEST_ACCOUNTS.manufacturer);
    await page.getByRole("button", { name: /^UNIT #3\s*·\s*Demo Pallet Alpha/i }).click();
    const reclaimBtn = page.getByRole("button", { name: "Reclaim", exact: true });
    await expect(reclaimBtn).toBeVisible();
    await reclaimBtn.click();
    await expect(
      page.getByText("Quarantined unit cleared by QA audit and restored to Active stock.")
    ).toBeVisible();
    expect(rpcState.units.get(15)!.status).toBe(0);

    errs.assertZeroErrors();
  });

  test("P11: /api/ready cold-start 503->200 recovery absorbed by monitor-worker vs sustained 503->200 emitting 1 DOWN + 1 RECOVERED", async () => {
    const testWallet = ethers.Wallet.createRandom();
    const mockRpc = await createMockRpcServer({
      balances: { [testWallet.address]: "0x0de0b6b3a7640000" },
    });
    const mockUpstash = await createMockUpstashServer();
    const alertSink = await createMockMonitorTargetServer();
    const srvEnv = {
      APP_ENV: "test",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      UPSTASH_REDIS_REST_URL: mockUpstash.url,
      UPSTASH_REDIS_REST_TOKEN: "e2e-mock-upstash-token",
      RELAYER_PRIVATE_KEY: testWallet.privateKey,
    };
    const srvBlip = await startIsolatedNextServer(srvEnv);
    const srvOutage = await startIsolatedNextServer(srvEnv);

    try {
      const worker = await loadMonitorWorker();
      const kv = createMemoryKv();

      // 1. Cold-start transient blip on srvBlip: probe 1 sees 503, sleep recovers RPC, probe 2 sees 200 -> 0 alerts
      mockRpc.setFaultMode({ httpStatus: 500 });
      await new Promise((r) => setTimeout(r, 350));
      const sleepMs: number[] = [];
      const blipRes = await worker.runMonitor(
        {
          TARGET: srvBlip.baseUrl,
          ALERT_WEBHOOK: `${alertSink.url}/webhook`,
          HEARTBEAT_URL: `${alertSink.url}/heartbeat`,
          STATE: kv,
        },
        {
          sleep: async (ms) => {
            sleepMs.push(ms);
            mockRpc.resetFaultMode();
            await new Promise((r) => setTimeout(r, 350));
          },
        }
      );
      expect(blipRes).toEqual({ ok: true, failures: [] });
      expect(sleepMs).toEqual([5000]);
      expect(alertSink.requests.webhook).toHaveLength(0);
      expect(alertSink.requests.heartbeat).toHaveLength(1);

      // 2. Sustained outage on srvOutage (fresh cache) -> 1 DOWN alert, no heartbeat; recovery -> 1 RECOVERED alert + heartbeat
      const outageEnv = {
        TARGET: srvOutage.baseUrl,
        ALERT_WEBHOOK: `${alertSink.url}/webhook`,
        HEARTBEAT_URL: `${alertSink.url}/heartbeat`,
        STATE: kv,
      };
      mockRpc.setFaultMode({ httpStatus: 500 });
      await new Promise((r) => setTimeout(r, 200));
      const downRes = await worker.runMonitor(outageEnv, { sleep: async () => {} });
      expect(downRes.ok).toBe(false);
      expect(downRes.failures.some((f) => f.probe === "ready")).toBe(true);
      expect(alertSink.requests.webhook).toHaveLength(1);
      expect(alertSink.requests.webhook[0].rawBody).toMatch(/^DOWN:/);
      expect(alertSink.requests.heartbeat).toHaveLength(1);

      mockRpc.resetFaultMode();
      await new Promise((r) => setTimeout(r, 200));
      const recRes = await worker.runMonitor(outageEnv, { sleep: async () => {} });
      expect(recRes).toEqual({ ok: true, failures: [] });
      expect(alertSink.requests.webhook).toHaveLength(2);
      expect(alertSink.requests.webhook[1].rawBody).toBe(
        `RECOVERED: ${srvOutage.baseUrl} is healthy again`
      );
      expect(alertSink.requests.heartbeat).toHaveLength(2);
    } finally {
      await srvOutage.stop();
      await srvBlip.stop();
      await alertSink.close();
      await mockUpstash.close();
      await mockRpc.close();
    }
  });

  test("P12: monitor-worker /api/pos/sell probe passes on 401 MISSING_TENANT_KEY and dedupes 503 DOWN alerts in KV without heartbeat", async () => {
    const testWallet = ethers.Wallet.createRandom();
    const mockRpc = await createMockRpcServer({
      balances: { [testWallet.address]: "0x0de0b6b3a7640000" },
    });
    const mockUpstash = await createMockUpstashServer();
    const alertSink = await createMockMonitorTargetServer();

    const healthySrv = await startIsolatedNextServer({
      APP_ENV: "test",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      UPSTASH_REDIS_REST_URL: mockUpstash.url,
      UPSTASH_REDIS_REST_TOKEN: "e2e-mock-upstash-token",
      RELAYER_PRIVATE_KEY: testWallet.privateKey,
    });
    // Without UPSTASH_REDIS_REST_URL, POST /api/pos/sell {} returns 503 SPONSORED_SALES_DISABLED
    const sellDownSrv = await startIsolatedNextServer({
      APP_ENV: "test",
      SEPOLIA_RPC_URL: mockRpc.url,
      RPC_URL: mockRpc.url,
      RELAYER_PRIVATE_KEY: testWallet.privateKey,
    });

    try {
      const worker = await loadMonitorWorker();
      const kv = createMemoryKv();
      let nowMs = 1_700_000_000_000;

      // 1. Healthy server: /api/ready 200 & POST /api/pos/sell {} 401 MISSING_TENANT_KEY
      const okRes = await worker.runMonitor(
        {
          TARGET: healthySrv.baseUrl,
          ALERT_WEBHOOK: `${alertSink.url}/webhook`,
          HEARTBEAT_URL: `${alertSink.url}/heartbeat`,
          STATE: kv,
        },
        { sleep: async () => {}, now: () => nowMs }
      );
      expect(okRes).toEqual({ ok: true, failures: [] });
      expect(alertSink.requests.heartbeat).toHaveLength(1);
      expect(alertSink.requests.webhook).toHaveLength(0);

      // 2. Degraded /api/pos/sell (503) -> 1 DOWN alert, heartbeat suppressed, repeated probe within 1h deduped
      const downEnv = {
        TARGET: sellDownSrv.baseUrl,
        ALERT_WEBHOOK: `${alertSink.url}/webhook`,
        HEARTBEAT_URL: `${alertSink.url}/heartbeat`,
        STATE: kv,
      };
      const d1 = await worker.runMonitor(downEnv, { sleep: async () => {}, now: () => nowMs });
      expect(d1.ok).toBe(false);
      expect(d1.failures.some((f) => f.probe === "sell-auth" && f.reason.includes("503"))).toBe(true);
      expect(alertSink.requests.webhook).toHaveLength(1);
      expect(alertSink.requests.webhook[0].rawBody).toContain("sell-auth: HTTP 503");
      expect(alertSink.requests.heartbeat).toHaveLength(1);

      nowMs += 15 * 60 * 1000;
      const d2 = await worker.runMonitor(downEnv, { sleep: async () => {}, now: () => nowMs });
      expect(d2.ok).toBe(false);
      expect(alertSink.requests.webhook).toHaveLength(1);
      expect(alertSink.requests.heartbeat).toHaveLength(1);
    } finally {
      await sellDownSrv.stop();
      await healthySrv.stop();
      await alertSink.close();
      await mockUpstash.close();
      await mockRpc.close();
    }
  });

  test("P13: Playwright E2E suite leaves Vitest (40 files, 757 tests, 283 markup) and check-doc-counts v3 strictly isolated", async () => {
    test.setTimeout(120_000);
    const tmpDir = createTempDir("pharmatree-p13-vitest-");
    const reportPath = path.join(tmpDir, "vitest-report.json");
    const vitestBin = path.join(repoRoot, "node_modules", ".bin", "vitest");

    try {
      const vitestRes = await runNodeCli(
        vitestBin,
        ["run", "--reporter=json", "--outputFile", reportPath],
        { cwd: frontendDir }
      );
      expect(vitestRes.code, `${vitestRes.stdout}\n${vitestRes.stderr}`).toBe(0);
      expect(fs.existsSync(reportPath)).toBe(true);

      const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
      expect(report.numTotalTests).toBe(757);
      expect(report.testResults).toHaveLength(40);
      expect(report.testResults.some((tr: any) => String(tr.name).includes("/e2e/"))).toBe(false);

      const auditRes = await runNodeCli(auditTestsPath, [
        "--report",
        reportPath,
        "--max-markup-share",
        "0.39",
      ]);
      expect(auditRes.code, auditRes.stderr).toBe(0);
      expect(auditRes.stdout).toContain("Total tests:          757");
      expect(auditRes.stdout).toContain("Loop-generated markup: 283");

      const docRes = await runNodeCli(checkDocCountsPath, [
        "--vitest-json",
        reportPath,
        "README.md",
        "PROJECT_DOCUMENTATION.md",
        "PROGRESS_TRACKER.md",
        "PROGRESS.md",
      ]);
      expect(docRes.code, docRes.stderr).toBe(0);
      expect(docRes.stdout).toContain("doc counts: OK (4 files)");
    } finally {
      removeTempDir(tmpDir);
    }
  });

  test("P14: Navigation Shell routes pass verify-gate3-browser.mjs (Axe 0 crit/ser, LH a11y >= 0.90, CLS <= 0.1, POS CLS <= 0.014)", async ({}, testInfo) => {
    test.setTimeout(120_000);
    const baseUrl =
      testInfo.project.use.baseURL ||
      process.env.E2E_BASE_URL ||
      `http://127.0.0.1:${process.env.E2E_PORT || "3100"}`;

    const tmpDir = createTempDir("pharmatree-p14-gate3-");
    const outPath = path.join(tmpDir, "gate3.json");

    try {
      const res = await runNodeCli(
        verifyGate3Path,
        ["--base-url", baseUrl, "--no-server", "--out", outPath],
        {
          cwd: tmpDir,
          env: {
            ...process.env,
            PATH: `${path.join(repoRoot, "node_modules", ".bin")}:${process.env.PATH || ""}`,
          },
        }
      );
      expect(res.code, `Gate 3 failed:\n${res.stdout}\n${res.stderr}`).toBe(0);
      expect(res.stdout).toContain("GATE 3 VERDICT: PASS");
      expect(fs.existsSync(outPath)).toBe(true);

      const report = JSON.parse(fs.readFileSync(outPath, "utf8"));
      expect(report.allPass).toBe(true);
      expect(report.posInteractionCls).toBeLessThanOrEqual(0.014);
      expect(report.routes).toHaveLength(6);

      for (const row of report.routes) {
        expect(row.criticalCount).toBe(0);
        expect(row.seriousCount).toBe(0);
        expect(row.cls).toBeLessThanOrEqual(0.1);
        if (row.status !== 404) {
          expect(row.lhA11y).toBeGreaterThanOrEqual(0.9);
        }
      }
    } finally {
      removeTempDir(tmpDir);
    }
  });
});
