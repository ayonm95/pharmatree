import child_process from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";
import { Pool as PgPool } from "pg";
import { runMigrations } from "../../database/migrate";
import { syncV3ChainEvents } from "../../frontend/src/lib/v3/indexer";
import { rebuildV3Database } from "./rebuild-v3-db";
import { reconcileV3DbVsChain } from "./reconcile-v3-db-chain";

// Configuration
const HARDHAT_PORT = 8545;
const NEXT_PORT = 3001;
const HARDHAT_HOST = "127.0.0.1";
const HARDHAT_RPC_URL = `http://${HARDHAT_HOST}:${HARDHAT_PORT}`;
const NEXT_BASE_URL = `http://127.0.0.1:${NEXT_PORT}`;
const CHAIN_ID = 31337;

// Standard Hardhat deterministic test accounts (local ephemeral EVM only)
const SAFE_ADMIN_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const MANUFACTURER_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const HANDLER_DISPENSER_PK =
  "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a";
const QA_PK =
  "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6";
const RELAYER_PK =
  "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a";

const backendDir = path.resolve(__dirname, "..");
const frontendDir = path.resolve(__dirname, "../../frontend");

const FORWARD_REQUEST_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

const RECEIVE_BOX_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

let hardhatProcess: child_process.ChildProcess | null = null;
let nextProcess: child_process.ChildProcess | null = null;
let mockUpstashServer: { url: string; close: () => Promise<void> } | null = null;
let hardhatStderrBuffer = "";
let nextStderrBuffer = "";
let testDataDir: string | null = null;
let teardownPromise: Promise<void> | null = null;
let isCleaningUp = false;

function log(msg: string) {
  const ts = new Date().toISOString().substring(11, 19);
  console.log(`[${ts}] ${msg}`);
}

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertSafeIntegrationDatabase(dbUrl: string | undefined): string {
  if (!dbUrl || !dbUrl.trim()) {
    throw new Error(
      "DATABASE_URL (or POSTGRES_URL) is required to run run-v3-integration-test.ts against real Postgres."
    );
  }
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const cloudKeywords = [
    "neon.tech",
    "aws",
    "rds",
    "supabase",
    "elephantsql",
    "render.com",
    "fly.dev",
  ];
  if (cloudKeywords.some((kw) => host.includes(kw))) {
    throw new Error(`Refusing to run v3 integration test against cloud host: ${host}`);
  }
  const allowedHosts = new Set(["localhost", "127.0.0.1", "::1", "postgres", "0.0.0.0"]);
  if (!allowedHosts.has(host)) {
    throw new Error(`Refusing non-local integration database host: ${host}`);
  }
  return dbUrl.trim();
}

function loadArtifact(contractName: string): { abi: any[]; bytecode: string } {
  const artifactPath = path.resolve(
    backendDir,
    `artifacts/contracts/${contractName}.sol/${contractName}.json`
  );
  if (!fs.existsSync(artifactPath)) {
    throw new Error(
      `Artifact missing at ${artifactPath}. Run 'npm --prefix backend run compile' first.`
    );
  }
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

async function cleanPorts(): Promise<void> {
  const myPid = process.pid;
  const parentPid = process.ppid;

  for (const port of [HARDHAT_PORT, NEXT_PORT]) {
    try {
      const getListeningPids = (): number[] => {
        try {
          const out = child_process.execFileSync(
            "lsof",
            [`-tiTCP:${port}`, "-sTCP:LISTEN"],
            { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
          );
          return out
            .trim()
            .split(/\s+/)
            .filter(Boolean)
            .map(Number)
            .filter(
              (pid) =>
                Number.isInteger(pid) &&
                pid > 1 &&
                pid !== myPid &&
                pid !== parentPid
            );
        } catch {
          return [];
        }
      };

      const initialPids = Array.from(new Set(getListeningPids()));
      if (initialPids.length > 0) {
        for (const pid of initialPids) {
          log(`[cleanPorts] Releasing port ${port} from PID ${pid} via SIGTERM...`);
          try {
            process.kill(pid, "SIGTERM");
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 200));
        for (const pid of initialPids) {
          try {
            process.kill(pid, 0);
            process.kill(pid, "SIGKILL");
          } catch {}
        }
      }

      const pollStart = Date.now();
      while (Date.now() - pollStart < 3000) {
        if (getListeningPids().length === 0) break;
        for (const pid of getListeningPids()) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    } catch {}
  }
}

function cleanTestData(): void {
  if (testDataDir && fs.existsSync(testDataDir)) {
    try {
      fs.rmSync(testDataDir, { recursive: true, force: true });
    } catch {}
    testDataDir = null;
  }
}

async function killProcesses(): Promise<void> {
  if (teardownPromise) return teardownPromise;

  teardownPromise = (async () => {
    // Surface the Next.js server's captured stderr (last 4 KB) before teardown discards it.
    if (nextStderrBuffer.trim()) {
      log(`Next.js stderr (tail):\n${nextStderrBuffer.trim().slice(-4096)}`);
    }
    const targets: Array<{ name: string; proc: child_process.ChildProcess | null }> = [
      { name: "Next.js production server", proc: nextProcess },
      { name: "Hardhat local node", proc: hardhatProcess },
    ];

    for (const { name, proc } of targets) {
      if (proc && typeof proc.pid === "number" && proc.pid > 1) {
        log(`Terminating ${name} (PID ${proc.pid})...`);
        try {
          proc.stdout?.destroy();
          proc.stderr?.destroy();
        } catch {}
        try {
          process.kill(-proc.pid, "SIGTERM");
        } catch {
          try {
            process.kill(proc.pid, "SIGTERM");
          } catch {}
        }
      }
    }

    await new Promise((r) => setTimeout(r, 500));

    for (const { proc } of targets) {
      if (proc && typeof proc.pid === "number" && proc.pid > 1) {
        try {
          process.kill(-proc.pid, 0);
          process.kill(-proc.pid, "SIGKILL");
        } catch {
          try {
            process.kill(proc.pid, 0);
            process.kill(proc.pid, "SIGKILL");
          } catch {}
        }
      }
    }

    nextProcess = null;
    hardhatProcess = null;

    if (mockUpstashServer) {
      await mockUpstashServer.close().catch(() => {});
      mockUpstashServer = null;
    }

    await cleanPorts();
    cleanTestData();
  })();

  return teardownPromise;
}

async function emergencyCleanup() {
  if (isCleaningUp) return;
  isCleaningUp = true;
  await killProcesses();
}

process.on("SIGINT", async () => {
  await emergencyCleanup();
  process.exit(130);
});
process.on("SIGTERM", async () => {
  await emergencyCleanup();
  process.exit(143);
});
process.on("uncaughtException", async (err) => {
  console.error("Uncaught exception during v3 integration test:", err);
  await emergencyCleanup();
  process.exit(1);
});
process.on("unhandledRejection", async (reason) => {
  console.error("Unhandled rejection during v3 integration test:", reason);
  await emergencyCleanup();
  process.exit(1);
});

async function startMockUpstashServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(async (req, res) => {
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
      if (op === "evalsha" || op === "eval") return { result: [100, 60] };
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

async function waitForHardhatNode(timeoutMs = 20_000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (hardhatProcess && hardhatProcess.exitCode !== null) {
      throw new Error(
        `Hardhat node exited prematurely (${hardhatProcess.exitCode}): ${hardhatStderrBuffer.trim()}`
      );
    }
    try {
      const res = await fetch(HARDHAT_RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", method: "eth_blockNumber", params: [], id: 1 }),
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const json = (await res.json()) as any;
        if (json?.result !== undefined) {
          log(`Hardhat node ready at block ${json.result}`);
          return;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Hardhat node failed to respond within ${timeoutMs}ms`);
}

async function waitForNextServer(timeoutMs = 45_000): Promise<void> {
  const start = Date.now();
  const healthUrl = `${NEXT_BASE_URL}/api/health`;
  while (Date.now() - start < timeoutMs) {
    if (nextProcess && nextProcess.exitCode !== null) {
      throw new Error(
        `Next.js server exited prematurely (${nextProcess.exitCode}): ${nextStderrBuffer.trim()}`
      );
    }
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200) {
        const data = (await res.json()) as any;
        if (data.status === "healthy" || data.status === "degraded") {
          log(`Next.js server ready: HTTP 200 (${data.status})`);
          return;
        }
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Next.js server failed to respond within ${timeoutMs}ms`);
}

function computePt1Hash(gtin: string, lot: string, rawSerial: string): string {
  const normSerial = rawSerial.toUpperCase().trim().replace(/[\s-]+/g, "");
  return ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["string", "string", "string", "string"],
      ["PT1", gtin.trim(), lot.trim(), normSerial]
    )
  ).toLowerCase();
}

function computeExceptionUnitsHash(exceptionUnits: string[]): string {
  if (exceptionUnits.length === 0) return ethers.keccak256("0x");
  return ethers.solidityPackedKeccak256(
    exceptionUnits.map(() => "bytes32"),
    exceptionUnits
  );
}

async function signForwardRequest(opts: {
  signer: ethers.Wallet;
  forwarder: ethers.Contract;
  forwarderAddress: string;
  v3Address: string;
  data: string;
  gas: bigint;
}) {
  const from = await opts.signer.getAddress();
  const nonce = BigInt(await opts.forwarder.nonces(from));
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const signature = await opts.signer.signTypedData(
    {
      name: "PharmaTreeForwarder",
      version: "1",
      chainId: CHAIN_ID,
      verifyingContract: opts.forwarderAddress,
    },
    FORWARD_REQUEST_TYPES,
    {
      from,
      to: opts.v3Address,
      value: 0n,
      gas: opts.gas,
      nonce,
      deadline,
      data: opts.data,
    }
  );
  return {
    from,
    to: opts.v3Address,
    value: "0",
    gas: opts.gas.toString(),
    nonce: nonce.toString(),
    deadline,
    data: opts.data,
    signature,
  };
}

async function signReceiveBox(opts: {
  signer: ethers.Wallet;
  v3Address: string;
  boxId: string;
  exceptionUnits: string[];
  reason: string;
  nonce: bigint;
  deadline: number;
}): Promise<string> {
  return opts.signer.signTypedData(
    {
      name: "PharmaTreeV3",
      version: "3",
      chainId: CHAIN_ID,
      verifyingContract: opts.v3Address,
    },
    RECEIVE_BOX_TYPES,
    {
      boxId: BigInt(opts.boxId),
      exceptionUnitsHash: computeExceptionUnitsHash(opts.exceptionUnits),
      reasonHash: ethers.keccak256(ethers.toUtf8Bytes(opts.reason)),
      nonce: opts.nonce,
      deadline: BigInt(opts.deadline),
    }
  );
}

async function apiJson(
  urlPath: string,
  opts: {
    method?: string;
    tenantKey?: string;
    idempotencyKey?: string;
    body?: unknown;
  } = {}
): Promise<{ status: number; headers: Headers; data: any }> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (opts.tenantKey) {
    headers["X-Tenant-Key"] = opts.tenantKey;
  }
  if (opts.idempotencyKey) {
    headers["Idempotency-Key"] = opts.idempotencyKey;
  }
  const res = await fetch(`${NEXT_BASE_URL}${urlPath}`, {
    method: opts.method || (opts.body !== undefined ? "POST" : "GET"),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = { rawText: text };
  }
  return { status: res.status, headers: res.headers, data };
}

async function deployLocalV3(provider: ethers.JsonRpcProvider) {
  const safeAdmin = new ethers.Wallet(SAFE_ADMIN_PK, provider);
  const manufacturer = new ethers.Wallet(MANUFACTURER_PK, provider);
  const handler = new ethers.Wallet(HANDLER_DISPENSER_PK, provider);
  const qa = new ethers.Wallet(QA_PK, provider);
  const relayer = new ethers.Wallet(RELAYER_PK, provider);

  const fwdArtifact = loadArtifact("PharmaTreeForwarder");
  const v3Artifact = loadArtifact("PharmaTreeV3");

  let nonce = await provider.getTransactionCount(safeAdmin.address, "latest");

  const fwdFactory = new ethers.ContractFactory(
    fwdArtifact.abi,
    fwdArtifact.bytecode,
    safeAdmin
  );
  const fwd = await fwdFactory.deploy("PharmaTreeForwarder", { nonce: nonce++ });
  await fwd.waitForDeployment();
  const forwarderAddress = ethers.getAddress(await fwd.getAddress());

  const v3Factory = new ethers.ContractFactory(
    v3Artifact.abi,
    v3Artifact.bytecode,
    safeAdmin
  );
  const v3Deploy = await v3Factory.deploy(forwarderAddress, safeAdmin.address, {
    nonce: nonce++,
  });
  const deployTx = v3Deploy.deploymentTransaction();
  await v3Deploy.waitForDeployment();
  const deployRec = deployTx ? await deployTx.wait() : null;
  const v3Address = ethers.getAddress(await v3Deploy.getAddress());
  const deploymentBlock = deployRec?.blockNumber ?? 0;

  const v3Admin = new ethers.Contract(v3Address, v3Artifact.abi, safeAdmin);
  await (
    await v3Admin.grantRole(ethers.id("MANUFACTURER_ROLE"), manufacturer.address, {
      nonce: nonce++,
    })
  ).wait();
  await (
    await v3Admin.grantRole(ethers.id("HANDLER_ROLE"), handler.address, {
      nonce: nonce++,
    })
  ).wait();
  await (
    await v3Admin.grantRole(ethers.id("DISPENSER_ROLE"), handler.address, {
      nonce: nonce++,
    })
  ).wait();
  await (
    await v3Admin.grantRole(ethers.id("QA_ROLE"), qa.address, {
      nonce: nonce++,
    })
  ).wait();

  return {
    forwarderAddress,
    v3Address,
    deploymentBlock,
    v3Abi: v3Artifact.abi,
    fwdAbi: fwdArtifact.abi,
    safeAdmin,
    manufacturer,
    handler,
    qa,
    relayer,
  };
}

async function cleanV3IntegrationDbState(
  pool: PgPool,
  chainId: number,
  contractAddress: string
) {
  const norm = contractAddress.toLowerCase();
  await pool.query(
    `DELETE FROM v3_operations WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_receive_sessions WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_box_members WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_units WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_boxes WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_batches WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_events WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM v3_indexed_blocks WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
  await pool.query(
    `DELETE FROM seal_secrets WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, norm]
  );
}

export async function runV3IntegrationTest() {
  process.env.NO_PROXY = process.env.NO_PROXY || "127.0.0.1,localhost";
  process.env.no_proxy = process.env.no_proxy || "127.0.0.1,localhost";

  log("================================================================================");
  log("        PHARMATREE v3 FULL-STACK INTEGRATION TEST (EVM + POSTGRES + NEXT)       ");
  log("================================================================================");

  const databaseUrl = assertSafeIntegrationDatabase(
    process.env.DATABASE_URL || process.env.POSTGRES_URL
  );

  await cleanPorts();
  cleanTestData();

  const pool = new PgPool({ connectionString: databaseUrl });

  try {
    // Phase 1: Start Hardhat node
    log(`[Phase 1/6] Starting Hardhat node on ${HARDHAT_HOST}:${HARDHAT_PORT}...`);
    hardhatProcess = child_process.spawn(
      "npx",
      ["hardhat", "node", "--hostname", HARDHAT_HOST, "--port", String(HARDHAT_PORT)],
      {
        cwd: backendDir,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );
    hardhatStderrBuffer = "";
    hardhatProcess.stderr?.on("data", (chunk) => {
      hardhatStderrBuffer += chunk.toString();
    });
    hardhatProcess.stdout?.resume();
    await waitForHardhatNode();

    const provider = new ethers.JsonRpcProvider(HARDHAT_RPC_URL);

    // Phase 2: Deploy PharmaTreeForwarder + PharmaTreeV3
    log("[Phase 2/6] Deploying PharmaTreeForwarder & PharmaTreeV3...");
    const dep = await deployLocalV3(provider);
    log(`  Forwarder    : ${dep.forwarderAddress}`);
    log(`  PharmaTreeV3 : ${dep.v3Address} (block ${dep.deploymentBlock})`);
    log(`  Safe Admin   : ${dep.safeAdmin.address}`);
    log(`  Manufacturer : ${dep.manufacturer.address}`);
    log(`  Handler/POS  : ${dep.handler.address}`);
    log(`  QA Auditor   : ${dep.qa.address}`);
    log(`  Relayer (0r) : ${dep.relayer.address}`);

    // Phase 3: Run Postgres migrations 001..004 & clean local test projections
    log("[Phase 3/6] Running DB migrations (001..004) against Postgres...");
    const migRes = await runMigrations({ connectionString: databaseUrl });
    log(`  Migrations applied=${migRes.applied.length}, skipped=${migRes.skipped.length}`);
    await cleanV3IntegrationDbState(pool, CHAIN_ID, dep.v3Address);

    // Phase 4: Build & start Next.js production server with mock Upstash
    log("[Phase 4/6] Building & starting Next.js production server...");
    mockUpstashServer = await startMockUpstashServer();
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pharmatree-v3-e2e-data-"));

    const tenantKey = "v3-e2e-integration-tenant-key";
    const tenantKeyHash = crypto.createHash("sha256").update(tenantKey).digest("hex");
    const tenantsConfig = JSON.stringify([
      {
        id: "v3-e2e-tenant",
        name: "PharmaTree v3 E2E Tenant",
        apiKeyHash: tenantKeyHash,
        tier: "enterprise",
        dailyQuota: 1000,
        allowedVendors: ["*"],
        status: "active",
      },
    ]);

    const signerEncKey = crypto.randomBytes(32).toString("hex");
    const readyToken = "v3-e2e-ready-token";

    const nextEnv: NodeJS.ProcessEnv = {
      ...process.env,
      PORT: String(NEXT_PORT),
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      DATA_DIR: testDataDir,
      CONTRACT_VERSION: "v3",
      NEXT_PUBLIC_CONTRACT_VERSION: "v3",
      DATABASE_URL: databaseUrl,
      POSTGRES_URL: databaseUrl,
      UPSTASH_REDIS_REST_URL: mockUpstashServer.url,
      UPSTASH_REDIS_REST_TOKEN: "mock-upstash-token",
      KV_REST_API_URL: "",
      KV_REST_API_TOKEN: "",
      NEXT_PUBLIC_CHAIN_ID: String(CHAIN_ID),
      SEPOLIA_CHAIN_ID: String(CHAIN_ID),
      NEXT_PUBLIC_RPC_URL: HARDHAT_RPC_URL,
      SEPOLIA_RPC_URL: HARDHAT_RPC_URL,
      RPC_URL: HARDHAT_RPC_URL,
      NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT: dep.v3Address,
      PHARMA_TREE_V3_CONTRACT: dep.v3Address,
      SEPOLIA_V3_CONTRACT_ADDRESS: dep.v3Address,
      NEXT_PUBLIC_TRUSTED_FORWARDER: dep.forwarderAddress,
      TRUSTED_FORWARDER: dep.forwarderAddress,
      V3_DEPLOYMENT_BLOCK: String(dep.deploymentBlock),
      V3_INDEXER_CONFIRMATIONS: "0",
      SAFE_ADMIN_ADDRESS: dep.safeAdmin.address,
      MANUFACTURER_ADDRESS: dep.manufacturer.address,
      HANDLER_ADDRESS: dep.handler.address,
      DISPENSER_ADDRESS: dep.handler.address,
      QA_ADDRESS: dep.qa.address,
      RELAYER_PRIVATE_KEY: RELAYER_PK,
      SEAL_HMAC_MASTER_KEY: "v3-integration-test-master-hmac-key-32b",
      SEAL_PEPPER: "pharmatree-v3-integration-pepper",
      SIGNER_ENCRYPTION_KEY: signerEncKey,
      PHARMA_TENANTS_CONFIG: tenantsConfig,
      READY_TOKEN: readyToken,
      VERCEL_ENV: "preview",
      APP_ENV: "test",
      NEXT_PUBLIC_APP_ENV: "test",
    };

    if (process.env.SKIP_NEXT_BUILD !== "true") {
      log("  Running production `next build` bound to Hardhat v3 deployment...");
      try {
        child_process.execFileSync("npx", ["next", "build"], {
          cwd: frontendDir,
          env: nextEnv,
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch (buildErr: any) {
        const stderr = buildErr?.stderr ? String(buildErr.stderr) : "";
        throw new Error(`next build failed: ${buildErr?.message || buildErr}\n${stderr}`);
      }
    }

    nextProcess = child_process.spawn(
      "npx",
      ["next", "start", "-p", String(NEXT_PORT), "-H", "127.0.0.1"],
      {
        cwd: frontendDir,
        env: nextEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );
    nextStderrBuffer = "";
    nextProcess.stderr?.on("data", (chunk) => {
      nextStderrBuffer += chunk.toString();
    });
    nextProcess.stdout?.resume();

    await waitForNextServer();

    // Check /api/ready in v3 mode
    const readyRes = await fetch(`${NEXT_BASE_URL}/api/ready`, {
      headers: { "x-ready-token": readyToken },
      signal: AbortSignal.timeout(10_000),
    });
    const readyData = (await readyRes.json()) as any;
    assert(
      readyRes.status === 200 && readyData.ready === true,
      `/api/ready failed in v3 mode: ${readyRes.status} ${JSON.stringify(readyData)}`
    );
    log("✓ /api/ready verified v3 contract bytecode, Safe admin, roles, and schema 004");

    // Phase 5: Execute full v3 Unit-and-Box HTTP + on-chain lifecycle
    log("[Phase 5/6] Executing 100-unit / 10-box / VERIFIED receive / sell / history flow...");
    const v3Contract = new ethers.Contract(dep.v3Address, dep.v3Abi, provider);
    const v3Iface = new ethers.Interface(dep.v3Abi);
    const fwdContract = new ethers.Contract(dep.forwarderAddress, dep.fwdAbi, provider);

    const gtin = "00300123456785";
    const lot = `V3-E2E-${Date.now()}`;
    const gtinHash = ethers.keccak256(ethers.toUtf8Bytes(gtin)).toLowerCase();
    const lotHash = ethers.keccak256(ethers.toUtf8Bytes(lot)).toLowerCase();
    const expiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;

    // 5.1 Create Batch (declaredCount = 100)
    const createBatchReq = await signForwardRequest({
      signer: dep.manufacturer,
      forwarder: fwdContract,
      forwarderAddress: dep.forwarderAddress,
      v3Address: dep.v3Address,
      data: v3Iface.encodeFunctionData("createBatch", [gtinHash, lotHash, expiry, 100]),
      gas: 500_000n,
    });
    const batchRes = await apiJson("/api/v3/manufacturer/batches", {
      tenantKey,
      idempotencyKey: `e2e-create-batch-${Date.now()}`,
      body: {
        actorAddress: dep.manufacturer.address,
        gtin,
        lot,
        expiry,
        declaredCount: 100,
        forwardRequest: createBatchReq,
      },
    });
    assert(
      batchRes.status === 200 && batchRes.data?.success && batchRes.data?.batchId === 1,
      `createBatch failed: ${batchRes.status} ${JSON.stringify(batchRes.data)}`
    );
    const batchId = Number(batchRes.data.batchId);
    log(`✓ Batch #${batchId} created via POST /api/v3/manufacturer/batches (tx=${batchRes.data.txHash})`);

    // 5.2 Register 100 units in 1 chunk with issueSeals=true
    const serials = Array.from(
      { length: 100 },
      (_, i) => `V3E2E${String(i + 1).padStart(4, "0")}XK9M`
    );
    const unitHashes = serials.map((s) => computePt1Hash(gtin, lot, s));
    const regReq = await signForwardRequest({
      signer: dep.manufacturer,
      forwarder: fwdContract,
      forwarderAddress: dep.forwarderAddress,
      v3Address: dep.v3Address,
      data: v3Iface.encodeFunctionData("registerUnits", [batchId, unitHashes]),
      gas: 4_000_000n,
    });
    const regRes = await apiJson(`/api/v3/manufacturer/batches/${batchId}/register-units`, {
      tenantKey,
      idempotencyKey: `e2e-reg-units-${Date.now()}`,
      body: {
        actorAddress: dep.manufacturer.address,
        unitHashes,
        issueSeals: true,
        forwardRequest: regReq,
      },
    });
    assert(
      regRes.status === 200 &&
        regRes.data?.success &&
        regRes.data?.registeredCount === 100 &&
        Array.isArray(regRes.data?.seals) &&
        regRes.data.seals.length === 100,
      `registerUnits(100) failed: ${regRes.status} ${JSON.stringify(regRes.data)}`
    );
    const seals: Array<{ unitHash: string; secret: string }> = regRes.data.seals;
    log(`✓ Registered 100 PT1 units & issued 100 scratch seals (tx=${regRes.data.txHash})`);

    // 5.3 Pack 10 boxes of 10 units each (createBox + addUnits + sealBox)
    const boxIds: string[] = [];
    for (let b = 0; b < 10; b++) {
      const rand = BigInt("0x" + crypto.randomBytes(16).toString("hex"));
      const boxId = (rand === 0n ? 1n : rand).toString();
      boxIds.push(boxId);

      const createBoxReq = await signForwardRequest({
        signer: dep.manufacturer,
        forwarder: fwdContract,
        forwarderAddress: dep.forwarderAddress,
        v3Address: dep.v3Address,
        data: v3Iface.encodeFunctionData("createBox", [BigInt(boxId)]),
        gas: 350_000n,
      });
      const cBoxRes = await apiJson("/api/v3/boxes", {
        tenantKey,
        idempotencyKey: `e2e-create-box-${b}-${Date.now()}`,
        body: {
          actorAddress: dep.manufacturer.address,
          boxId,
          forwardRequest: createBoxReq,
        },
      });
      assert(
        cBoxRes.status === 200 && cBoxRes.data?.success,
        `createBox[${b}] failed: ${cBoxRes.status} ${JSON.stringify(cBoxRes.data)}`
      );

      const slice = unitHashes.slice(b * 10, (b + 1) * 10);
      const addReq = await signForwardRequest({
        signer: dep.manufacturer,
        forwarder: fwdContract,
        forwarderAddress: dep.forwarderAddress,
        v3Address: dep.v3Address,
        data: v3Iface.encodeFunctionData("addUnits", [BigInt(boxId), slice]),
        gas: 1_500_000n,
      });
      const addRes = await apiJson(`/api/v3/boxes/${boxId}/add-units`, {
        tenantKey,
        idempotencyKey: `e2e-add-box-${b}-${Date.now()}`,
        body: {
          actorAddress: dep.manufacturer.address,
          unitHashes: slice,
          forwardRequest: addReq,
        },
      });
      assert(
        addRes.status === 200 && addRes.data?.addedCount === 10,
        `addUnits[${b}] failed: ${addRes.status} ${JSON.stringify(addRes.data)}`
      );

      const sealReq = await signForwardRequest({
        signer: dep.manufacturer,
        forwarder: fwdContract,
        forwarderAddress: dep.forwarderAddress,
        v3Address: dep.v3Address,
        data: v3Iface.encodeFunctionData("sealBox", [BigInt(boxId)]),
        gas: 300_000n,
      });
      const sealRes = await apiJson(`/api/v3/boxes/${boxId}/seal`, {
        tenantKey,
        idempotencyKey: `e2e-seal-box-${b}-${Date.now()}`,
        body: {
          actorAddress: dep.manufacturer.address,
          forwardRequest: sealReq,
        },
      });
      assert(
        sealRes.status === 200 && sealRes.data?.status === "SEALED",
        `sealBox[${b}] failed: ${sealRes.status} ${JSON.stringify(sealRes.data)}`
      );
    }
    log("✓ Packed and sealed 10 boxes of 10 units each (100 units total)");

    // 5.4 Ship Box 1 to handler/dispenser
    const box1Id = boxIds[0];
    const box1Units = unitHashes.slice(0, 10);
    const shipReq = await signForwardRequest({
      signer: dep.manufacturer,
      forwarder: fwdContract,
      forwarderAddress: dep.forwarderAddress,
      v3Address: dep.v3Address,
      data: v3Iface.encodeFunctionData("shipBox", [BigInt(box1Id), dep.handler.address]),
      gas: 350_000n,
    });
    const shipRes = await apiJson(`/api/v3/boxes/${box1Id}/ship`, {
      tenantKey,
      idempotencyKey: `e2e-ship-box1-${Date.now()}`,
      body: {
        actorAddress: dep.manufacturer.address,
        receiverAddress: dep.handler.address,
        forwardRequest: shipReq,
      },
    });
    assert(
      shipRes.status === 200 && shipRes.data?.status === "SHIPPED",
      `shipBox(Box 1) failed: ${shipRes.status} ${JSON.stringify(shipRes.data)}`
    );
    log(`✓ Shipped Box 1 (${box1Id}) to handler ${dep.handler.address}`);

    // 5.5 Sync indexer so receive session sees active box members
    const syncPreRx = await syncV3ChainEvents({
      provider,
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      deploymentBlock: dep.deploymentBlock,
      confirmations: 0,
      pool,
    });
    assert(syncPreRx.success, `Indexer pre-receive sync failed: ${syncPreRx.error}`);
    log(`✓ Indexer synced ${syncPreRx.processedEvents} event(s) up to block ${syncPreRx.toBlock}`);

    // 5.6 Receive Box 1 in VERIFIED mode
    const openSessionRes = await apiJson("/api/v3/receive/sessions", {
      tenantKey,
      body: {
        boxId: box1Id,
        receiverAddress: dep.handler.address,
        mode: "VERIFIED",
      },
    });
    assert(
      openSessionRes.status === 201 &&
        openSessionRes.data?.session?.sessionId &&
        openSessionRes.data?.session?.expectedCount === 10,
      `open receive session failed: ${openSessionRes.status} ${JSON.stringify(openSessionRes.data)}`
    );
    const sessionId: string = openSessionRes.data.session.sessionId;

    for (let i = 0; i < box1Units.length; i++) {
      const scanRes = await apiJson(`/api/v3/receive/sessions/${sessionId}/scan`, {
        tenantKey,
        body: { unitHash: box1Units[i] },
      });
      assert(
        scanRes.status === 200 && scanRes.data?.matched === true,
        `receive scan[${i}] failed: ${scanRes.status} ${JSON.stringify(scanRes.data)}`
      );
    }

    const box1PreInfo = await v3Contract.boxInfo(BigInt(box1Id));
    const rxDeadline = Math.floor(Date.now() / 1000) + 600;
    const rxSignature = await signReceiveBox({
      signer: dep.handler,
      v3Address: dep.v3Address,
      boxId: box1Id,
      exceptionUnits: [],
      reason: "",
      nonce: BigInt(box1PreInfo.receiveNonce),
      deadline: rxDeadline,
    });

    const finishRes = await apiJson(`/api/v3/receive/sessions/${sessionId}/finish`, {
      tenantKey,
      idempotencyKey: `e2e-receive-box1-${Date.now()}`,
      body: {
        signature: rxSignature,
        deadline: rxDeadline,
        reason: "",
      },
    });
    assert(
      finishRes.status === 200 &&
        finishRes.data?.success &&
        finishRes.data?.acceptedCount === 10 &&
        Array.isArray(finishRes.data?.exceptionUnits) &&
        finishRes.data.exceptionUnits.length === 0,
      `receive finish failed: ${finishRes.status} ${JSON.stringify(finishRes.data)}`
    );
    log(`✓ Received Box 1 in VERIFIED mode (10/10 scanned, 0 exceptions, tx=${finishRes.data.txHash})`);

    // 5.7 Sync indexer & verify Postgres v3 tables after BoxReceived
    const syncPostRx = await syncV3ChainEvents({
      provider,
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      deploymentBlock: dep.deploymentBlock,
      confirmations: 0,
      pool,
    });
    assert(syncPostRx.success, `Indexer post-receive sync failed: ${syncPostRx.error}`);

    const dbBox1Res = await pool.query(
      `SELECT * FROM v3_boxes WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
      [CHAIN_ID, dep.v3Address.toLowerCase(), box1Id]
    );
    assert(dbBox1Res.rows.length === 1, "Box 1 missing in v3_boxes");
    assert(dbBox1Res.rows[0].status === "RECEIVED", `Expected RECEIVED, got ${dbBox1Res.rows[0].status}`);
    assert(
      dbBox1Res.rows[0].owner_address.toLowerCase() === dep.handler.address.toLowerCase(),
      "v3_boxes owner_address mismatch after BoxReceived"
    );

    const dbUnitsBox1Res = await pool.query(
      `SELECT unit_hash, owner_address, status FROM v3_units WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
      [CHAIN_ID, dep.v3Address.toLowerCase(), box1Id]
    );
    assert(dbUnitsBox1Res.rows.length === 10, `Expected 10 v3_units in Box 1, got ${dbUnitsBox1Res.rows.length}`);
    for (const row of dbUnitsBox1Res.rows) {
      assert(
        row.owner_address.toLowerCase() === dep.handler.address.toLowerCase(),
        `v3_units.owner_address not bulk-updated for ${row.unit_hash}`
      );
    }

    const dbMembersRes = await pool.query(
      `SELECT COUNT(*)::INTEGER AS cnt FROM v3_box_members WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND active = TRUE;`,
      [CHAIN_ID, dep.v3Address.toLowerCase()]
    );
    assert(dbMembersRes.rows[0].cnt === 100, `Expected 100 active v3_box_members, got ${dbMembersRes.rows[0].cnt}`);
    log("✓ Verified v3_boxes, v3_units, v3_box_members, and v3_events in Postgres after BoxReceived");

    // 5.8 POS Verify (5-tier + scratch seal) & Sell 1 unit via POST /api/v3/pos/sell
    const soldUnitHash = box1Units[0];
    const soldSerial = serials[0];
    const soldSeal = seals.find((s) => s.unitHash.toLowerCase() === soldUnitHash);
    assert(soldSeal, "Missing seal secret for unit[0]");

    const verifyRes = await apiJson("/api/v3/pos/verify", {
      tenantKey,
      body: {
        gtin,
        lot,
        serial: soldSerial,
        scratchSecret: soldSeal.secret,
        vendorAddress: dep.handler.address,
      },
    });
    assert(
      verifyRes.status === 200 &&
        verifyRes.data?.authentic === true &&
        verifyRes.data?.tiers?.tier5_tamperValid === true,
      `POST /api/v3/pos/verify failed: ${verifyRes.status} ${JSON.stringify(verifyRes.data)}`
    );
    log("✓ POST /api/v3/pos/verify passed all 5 tiers including Tier 5 scratch seal");

    const sellIdemKey = `e2e-sell-unit0-${Date.now()}`;
    const sellReq = await signForwardRequest({
      signer: dep.handler,
      forwarder: fwdContract,
      forwarderAddress: dep.forwarderAddress,
      v3Address: dep.v3Address,
      data: v3Iface.encodeFunctionData("sellUnit", [soldUnitHash]),
      gas: 350_000n,
    });
    const sellRes = await apiJson("/api/v3/pos/sell", {
      tenantKey,
      idempotencyKey: sellIdemKey,
      body: {
        unitHash: soldUnitHash,
        vendorAddress: dep.handler.address,
        forwardRequest: sellReq,
      },
    });
    assert(
      sellRes.status === 200 &&
        sellRes.data?.success === true &&
        sellRes.data?.fromBoxId === box1Id,
      `POST /api/v3/pos/sell failed: ${sellRes.status} ${JSON.stringify(sellRes.data)}`
    );
    log(`✓ Sold unit[0] (${soldUnitHash}) via POST /api/v3/pos/sell (tx=${sellRes.data.txHash})`);

    // Assert idempotent replay returns same payload with X-Idempotency-Replay: true
    const sellReplayRes = await apiJson("/api/v3/pos/sell", {
      tenantKey,
      idempotencyKey: sellIdemKey,
      body: {
        unitHash: soldUnitHash,
        vendorAddress: dep.handler.address,
        forwardRequest: sellReq,
      },
    });
    assert(
      sellReplayRes.status === 200 &&
        sellReplayRes.headers.get("x-idempotency-replay") === "true" &&
        sellReplayRes.data?.txHash === sellRes.data.txHash,
      `Idempotent sell replay failed: ${sellReplayRes.status}`
    );
    log("✓ Verified idempotent replay on POST /api/v3/pos/sell");

    // 5.9 Sync final UnitSold event & verify custody history (Postgres + Chain) + public box resolver
    const syncPostSell = await syncV3ChainEvents({
      provider,
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      deploymentBlock: dep.deploymentBlock,
      confirmations: 0,
      pool,
    });
    assert(syncPostSell.success, `Indexer post-sell sync failed: ${syncPostSell.error}`);

    const historyRes = await apiJson(`/api/v3/units/${soldUnitHash}/history`);
    assert(
      historyRes.status === 200 && historyRes.data?.success,
      `GET /api/v3/units/${soldUnitHash}/history failed: ${historyRes.status} ${JSON.stringify(historyRes.data)}`
    );
    assert(
      historyRes.data.unit?.status === "SOLD" &&
        historyRes.data.unit?.boxId === null &&
        historyRes.data.unit?.effectiveOwner === dep.handler.address.toLowerCase(),
      `Unexpected unit summary in history endpoint: ${JSON.stringify(historyRes.data.unit)}`
    );
    const eventNames = (historyRes.data.history as Array<{ eventName: string }>).map(
      (e) => e.eventName
    );
    assert(
      eventNames.includes("UnitsRegistered") &&
        eventNames.includes("UnitsAdded") &&
        eventNames.includes("UnitSold"),
      `Expected UnitsRegistered, UnitsAdded, UnitSold in unit history, got: ${JSON.stringify(eventNames)}`
    );

    const boxEventsRes = await pool.query(
      `SELECT event_name FROM v3_events WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3 ORDER BY block_number ASC, log_index ASC;`,
      [CHAIN_ID, dep.v3Address.toLowerCase(), box1Id]
    );
    const boxEventNames = boxEventsRes.rows.map((r: any) => r.event_name);
    assert(
      boxEventNames.includes("BoxCreated") &&
        boxEventNames.includes("UnitsAdded") &&
        boxEventNames.includes("BoxSealed") &&
        boxEventNames.includes("BoxShipped") &&
        boxEventNames.includes("BoxReceived") &&
        boxEventNames.includes("UnitSold"),
      `Expected full box event trail in v3_events, got: ${JSON.stringify(boxEventNames)}`
    );

    const pubBoxRes = await apiJson(`/api/v3/boxes/${box1Id}`);
    assert(
      pubBoxRes.status === 200 &&
        pubBoxRes.data?.status === "RECEIVED" &&
        pubBoxRes.data?.memberCount === 9 &&
        !("box_members" in pubBoxRes.data) &&
        !("unitHashes" in pubBoxRes.data),
      `Public box resolver check failed: ${pubBoxRes.status} ${JSON.stringify(pubBoxRes.data)}`
    );
    const pubBox404 = await apiJson("/api/v3/boxes/0xdeadbeef");
    assert(
      pubBox404.status === 404 && pubBox404.data?.error === "BOX_NOT_FOUND",
      `Expected uniform 404 BOX_NOT_FOUND, got ${pubBox404.status}`
    );

    // Verify on-chain PharmaTreeV3 views
    assert(
      (await v3Contract.effectiveOwner(soldUnitHash)).toLowerCase() ===
        dep.handler.address.toLowerCase(),
      "On-chain effectiveOwner(soldUnit) mismatch"
    );
    const chainSoldInfo = await v3Contract.unitInfo(soldUnitHash);
    assert(
      Number(chainSoldInfo.batchId) === 1 &&
        Number(chainSoldInfo.status) === 2 &&
        BigInt(chainSoldInfo.boxId) === 0n,
      "On-chain unitInfo(soldUnit) mismatch"
    );
    const chainBox1 = await v3Contract.boxInfo(BigInt(box1Id));
    assert(
      chainBox1.owner.toLowerCase() === dep.handler.address.toLowerCase() &&
        Number(chainBox1.memberCount) === 9 &&
        Number(chainBox1.status) === 4 &&
        BigInt(chainBox1.receiveNonce) === 1n,
      "On-chain boxInfo(box1Id) mismatch"
    );
    const chainBatch1 = await v3Contract.batchInfo(1);
    assert(
      Number(chainBatch1.declaredCount) === 100 &&
        Number(chainBatch1.registeredCount) === 100 &&
        Number(chainBatch1.activeCount) === 99 &&
        Number(chainBatch1.soldCount) === 1 &&
        Number(chainBatch1.quarantinedCount) === 0,
      "On-chain batchInfo(1) conservation mismatch"
    );
    log("✓ Verified full custody history across Postgres + on-chain PharmaTreeV3 views");

    // Phase 6: Verify reconcile-v3-db-chain.ts & rebuild-v3-db.ts parity
    log("[Phase 6/6] Verifying reconcile-v3-db-chain.ts & rebuild-v3-db.ts parity...");
    const reconcileRes = await reconcileV3DbVsChain({
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      pool,
      provider,
      sampleSize: 100,
    });
    assert(
      reconcileRes.ok &&
        reconcileRes.mismatches.length === 0 &&
        reconcileRes.checked.batches === 1 &&
        reconcileRes.checked.boxes === 10 &&
        reconcileRes.checked.units === 100,
      `reconcileV3DbVsChain failed: ${JSON.stringify(reconcileRes)}`
    );
    log("✓ reconcile-v3-db-chain parity passed (1 batch, 10 boxes, 100 units, 0 mismatches)");

    const rebuildEventsRes = await rebuildV3Database({
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      pool,
      provider,
      fromChain: false,
      verifyChain: true,
    });
    assert(
      rebuildEventsRes.ok &&
        rebuildEventsRes.mismatches.length === 0 &&
        rebuildEventsRes.dbChecksum === rebuildEventsRes.chainChecksum,
      `rebuildV3Database(fromChain=false) failed: ${JSON.stringify(rebuildEventsRes)}`
    );
    log(`✓ rebuild-v3-db (from v3_events) parity passed (sha256=${rebuildEventsRes.dbChecksum})`);

    const rebuildChainRes = await rebuildV3Database({
      chainId: CHAIN_ID,
      contractAddress: dep.v3Address,
      pool,
      provider,
      fromChain: true,
      deploymentBlock: dep.deploymentBlock,
      verifyChain: true,
    });
    assert(
      rebuildChainRes.ok &&
        rebuildChainRes.mismatches.length === 0 &&
        rebuildChainRes.dbChecksum === rebuildChainRes.chainChecksum,
      `rebuildV3Database(fromChain=true) failed: ${JSON.stringify(rebuildChainRes)}`
    );
    log(`✓ rebuild-v3-db (from live chain logs) parity passed (sha256=${rebuildChainRes.dbChecksum})`);

    log("================================================================================");
    log("              ALL PHARMATREE v3 INTEGRATION TESTS PASSED (100%)                 ");
    log("================================================================================");
  } finally {
    log("Tearing down Hardhat, Next.js, mock Upstash, and Postgres pool...");
    await pool.end().catch(() => {});
    await killProcesses();
    cleanTestData();
    log("✓ Cleanup complete.");
  }
}

if (
  require.main === module ||
  (process.argv[1] && process.argv[1].endsWith("run-v3-integration-test.ts"))
) {
  runV3IntegrationTest()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("v3 integration runner failed:", err);
      process.exit(1);
    });
}
