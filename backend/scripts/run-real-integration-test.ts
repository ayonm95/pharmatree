import child_process from "node:child_process";
import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import { ethers } from "ethers";
import { deployLocal, LocalDeploymentResult } from "./deploy-local";

// Configuration
const HARDHAT_PORT = 8545;
const NEXT_PORT = 3001;
const HARDHAT_HOST = "127.0.0.1";
const HARDHAT_RPC_URL = `http://${HARDHAT_HOST}:${HARDHAT_PORT}`;
const NEXT_BASE_URL = `http://127.0.0.1:${NEXT_PORT}`;
const CHAIN_ID = 31337;

// Hardhat standard test accounts
const HARDHAT_ACCOUNT_0_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const HARDHAT_ACCOUNT_1_PK =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";
const HARDHAT_ACCOUNT_1_ADDR =
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

const backendDir = path.resolve(__dirname, "..");
const frontendDir = path.resolve(__dirname, "../../frontend");

// Process handles
let hardhatProcess: child_process.ChildProcess | null = null;
let nextProcess: child_process.ChildProcess | null = null;
let hardhatStderrBuffer = "";
let nextStderrBuffer = "";

// Ephemeral test directory handle
let testDataDir: string | null = null;

function log(msg: string) {
  const ts = new Date().toISOString().substring(11, 19);
  console.log(`[${ts}] ${msg}`);
}

/**
 * Clean lingering processes listening on integration test ports.
 *
 * Flaw 1 Hardening & Port Teardown Polling:
 * 1. Uses `-tiTCP:${port} -sTCP:LISTEN` to ensure ONLY processes in TCP LISTEN state are selected.
 *    Client sockets (such as the runner's own connections to Hardhat or Next.js) are strictly ignored.
 * 2. Parses stdout in Node.js instead of piping to `xargs kill -9`.
 * 3. Explicitly filters out `process.pid` (self), `process.ppid` (parent runner), and any invalid/system PIDs (<= 1).
 * 4. Graceful teardown: sends SIGTERM first, waits up to 200ms, and escalates to SIGKILL only if still alive.
 * 5. Polling wait loop: verifies that `lsof -tiTCP:${port} -sTCP:LISTEN` returns empty before resolving
 *    (checks every 100ms for up to 3000ms), guaranteeing the OS kernel has released the listening socket.
 */
async function cleanPorts(): Promise<void> {
  const myPid = process.pid;
  const parentPid = process.ppid;

  for (const port of [HARDHAT_PORT, NEXT_PORT]) {
    try {
      const getListeningPids = (): number[] => {
        try {
          const out = child_process.execSync(
            `lsof -tiTCP:${port} -sTCP:LISTEN 2>/dev/null || true`,
            { encoding: "utf8" }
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
          log(`[cleanPorts] Releasing port ${port} from listening PID ${pid} via SIGTERM...`);
          try {
            process.kill(pid, "SIGTERM");
          } catch {}
        }

        // Allow 200ms grace period for graceful port release
        await new Promise((resolve) => setTimeout(resolve, 200));

        for (const pid of initialPids) {
          let isAlive = false;
          try {
            process.kill(pid, 0);
            isAlive = true;
          } catch {
            isAlive = false;
          }

          if (isAlive) {
            log(`[cleanPorts] PID ${pid} listening on port ${port} did not exit on SIGTERM; escalating to SIGKILL...`);
            try {
              process.kill(pid, "SIGKILL");
            } catch {}
          }
        }
      }

      // Polling wait loop: verify lsof -tiTCP:${port} -sTCP:LISTEN returns empty
      // Check every 100ms for up to 3000ms to guarantee kernel socket release
      const pollStart = Date.now();
      const maxWaitMs = 3000;
      while (Date.now() - pollStart < maxWaitMs) {
        const remainingPids = Array.from(new Set(getListeningPids()));
        if (remainingPids.length === 0) {
          break;
        }

        // Re-escalate to SIGKILL if processes linger
        for (const pid of remainingPids) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {}
        }

        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    } catch {
      // Ignore cleanup errors
    }
  }
}

/**
 * Clean ephemeral test data and residual local test state.
 *
 * Flaw 2 Hardening:
 * 1. Removes ephemeral test directory allocated for Next.js fallback storage.
 * 2. Defense-in-depth: removes any residual local integration test seals (chain 31337 / unit 1)
 *    from frontend/.data/seals.json and /tmp/.pharmatree-data/seals.json.
 */
function cleanTestData(): void {
  // 1. Remove ephemeral test data directory if allocated
  if (testDataDir && fs.existsSync(testDataDir)) {
    try {
      fs.rmSync(testDataDir, { recursive: true, force: true });
    } catch {
      // Ignore directory removal errors
    }
    testDataDir = null;
  }

  // 2. Defense-in-depth: Remove any residual local integration test seals from frontend/.data/seals.json
  // and /tmp/.pharmatree-data/seals.json
  const candidatePaths = [
    path.resolve(frontendDir, ".data/seals.json"),
    path.resolve("/tmp/.pharmatree-data/seals.json"),
  ];

  for (const sealsPath of candidatePaths) {
    if (fs.existsSync(sealsPath)) {
      try {
        const raw = fs.readFileSync(sealsPath, "utf8");
        const data = JSON.parse(raw);
        let modified = false;

        for (const key of Object.keys(data)) {
          const record = data[key];
          const isChain31337 = record?.chainId === CHAIN_ID || key.startsWith(`${CHAIN_ID}:`);
          const isUnit1 = key === "1" || record?.unitId === "1";
          if (isChain31337 || isUnit1) {
            delete data[key];
            modified = true;
          }
        }

        if (Object.keys(data).length === 0) {
          fs.unlinkSync(sealsPath);
        } else if (modified) {
          fs.writeFileSync(sealsPath, JSON.stringify(data, null, 2), "utf8");
        }
      } catch {
        try {
          fs.unlinkSync(sealsPath);
        } catch {}
      }
    }
  }
}

let teardownPromise: Promise<void> | null = null;

/**
 * Gracefully terminates spawned child process groups (Hardhat local node & Next.js server).
 *
 * Process Group Semantics on macOS:
 * Because child processes are spawned with `detached: true`, `setsid()` creates a new process
 * group where `proc.pid` is the Process Group Leader (PGID === proc.pid).
 * Calling `process.kill(-proc.pid, signal)` sends the signal to the entire process group
 * (including npx, node, and any spawned compiler/worker sub-processes).
 */
async function killProcesses(): Promise<void> {
  if (teardownPromise) {
    return teardownPromise;
  }

  teardownPromise = (async () => {
    const targets: { name: string; proc: child_process.ChildProcess | null }[] = [
      { name: "Next.js server", proc: nextProcess },
      { name: "Hardhat local node", proc: hardhatProcess },
    ];

    // Phase 1: Graceful SIGTERM to process groups
    for (const { name, proc } of targets) {
      if (proc && typeof proc.pid === "number" && proc.pid > 1) {
        log(`Terminating ${name} (PID ${proc.pid}, PGID ${proc.pid}) via SIGTERM...`);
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

    // Phase 2: Wait 500ms for graceful process exit
    await new Promise((resolve) => setTimeout(resolve, 500));

    // Phase 3: Forceful SIGKILL to process groups if still alive
    for (const { name, proc } of targets) {
      if (proc && typeof proc.pid === "number" && proc.pid > 1) {
        let isAlive = false;
        try {
          process.kill(-proc.pid, 0);
          isAlive = true;
        } catch {
          try {
            process.kill(proc.pid, 0);
            isAlive = true;
          } catch {
            isAlive = false;
          }
        }

        if (isAlive) {
          log(`${name} (PID ${proc.pid}) did not exit gracefully on SIGTERM; escalating to SIGKILL...`);
          try {
            process.kill(-proc.pid, "SIGKILL");
          } catch {
            try {
              process.kill(proc.pid, "SIGKILL");
            } catch {}
          }
        }
      }
    }

    nextProcess = null;
    hardhatProcess = null;

    // Phase 4: Final port sweep using hardened cleanPorts
    await cleanPorts();

    // Phase 5: Clean test data
    cleanTestData();
  })();

  return teardownPromise;
}

let isCleaningUp = false;
async function emergencyCleanup() {
  if (isCleaningUp) return;
  isCleaningUp = true;
  await killProcesses();
}

process.on("SIGINT", async () => {
  log("Received SIGINT — initiating cleanup...");
  await emergencyCleanup();
  process.exit(130);
});

process.on("SIGTERM", async () => {
  log("Received SIGTERM — initiating cleanup...");
  await emergencyCleanup();
  process.exit(143);
});

process.on("uncaughtException", async (err) => {
  console.error("Uncaught exception encountered during integration test:", err);
  await emergencyCleanup();
  process.exit(1);
});

process.on("unhandledRejection", async (reason) => {
  console.error("Unhandled promise rejection encountered during integration test:", reason);
  await emergencyCleanup();
  process.exit(1);
});

async function waitForHardhatNode(timeoutMs = 20000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (hardhatProcess && hardhatProcess.exitCode !== null) {
      const errDetails = hardhatStderrBuffer ? `: ${hardhatStderrBuffer.trim()}` : "";
      throw new Error(`Hardhat node crashed prematurely with exit code ${hardhatProcess.exitCode}${errDetails}`);
    }
    try {
      const res = await fetch(HARDHAT_RPC_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          method: "eth_blockNumber",
          params: [],
          id: 1,
        }),
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) {
        const json = (await res.json()) as any;
        if (json && json.result !== undefined) {
          log(`Hardhat node ready at block ${json.result}`);
          return;
        }
      }
    } catch {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Hardhat node at ${HARDHAT_RPC_URL} failed to respond within ${timeoutMs}ms`);
}

async function waitForNextServer(timeoutMs = 30000): Promise<void> {
  const start = Date.now();
  const healthUrl = `${NEXT_BASE_URL}/api/health`;
  while (Date.now() - start < timeoutMs) {
    if (nextProcess && nextProcess.exitCode !== null) {
      const errDetails = nextStderrBuffer ? `: ${nextStderrBuffer.trim()}` : "";
      throw new Error(`Next.js server crashed prematurely with exit code ${nextProcess.exitCode}${errDetails}`);
    }
    try {
      const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
      if (res.status === 200) {
        const data = (await res.json()) as any;
        if (data.status === "healthy" || data.status === "degraded") {
          log(`Next.js health check passed: HTTP 200 (${data.status})`);
          return;
        }
      }
    } catch {
      // Retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Next.js server at ${healthUrl} failed to respond with HTTP 200 within ${timeoutMs}ms`);
}

function computeSerialHash(gtin: string, lot: string, rawSerial: string): string {
  const normGtin = (gtin || "").trim();
  const normLot = (lot || "").trim();
  const normSerial = rawSerial.toUpperCase().trim().replace(/[\s-]+/g, "");
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const encoded = coder.encode(
    ["string", "string", "string", "string"],
    ["PT1", normGtin, normLot, normSerial]
  );
  return ethers.keccak256(encoded);
}

function computeSealVerifier(
  unitId: number | string,
  secret: string,
  options: { chainId: number | string; contractAddress: string; serialHash: string }
): string {
  const normalized = secret
    .toUpperCase()
    .trim()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  const chainId = String(options.chainId);
  const contract = options.contractAddress.toLowerCase();
  const serialHash = options.serialHash.toLowerCase();
  const payload = `${chainId}:${contract}:${unitId}:${serialHash}:${normalized}`;
  const hmac = crypto
    .createHmac("sha256", "pharmatree-tamper-seal-pepper-sepolia-v1")
    .update(payload)
    .digest("hex");
  return `v2:${hmac}`;
}

async function runTestFlow(deployment: LocalDeploymentResult) {
  log("Step 1: Minting root unit on-chain via manufacturer wallet...");

  const provider = new ethers.JsonRpcProvider(HARDHAT_RPC_URL);
  const manufacturerWallet = new ethers.Wallet(HARDHAT_ACCOUNT_1_PK, provider);

  const artifactPath = path.resolve(backendDir, "artifacts/contracts/PharmaTree.sol/PharmaTree.json");
  const pharmaTreeArtifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const contract = new ethers.Contract(deployment.pharmaTreeAddress, pharmaTreeArtifact.abi, manufacturerWallet);

  const gtin = "00300123456785"; // Valid GTIN-14 (check digit 5)
  const lot = "E2E-LOT-2026";
  const serial = "E2ESN9988776655A";
  const serialHash = computeSerialHash(gtin, lot, serial);
  const expiry = Math.floor(Date.now() / 1000) + 365 * 24 * 3600; // 1 year expiry
  const metadata = JSON.stringify({ name: "E2E Amoxicillin 500mg", gtin, lot });

  // createRootUnit(level=4 (IndividualItem), metadata, quantity=1, serialHash, expiry)
  const mintNonce = await provider.getTransactionCount(manufacturerWallet.address, "pending");
  const tx = await contract.createRootUnit(4, metadata, 1, serialHash, expiry, { nonce: mintNonce });
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error("On-chain createRootUnit transaction failed!");
  }

  const unitIdOnChain = await contract.unitBySerialHash(serialHash);
  if (BigInt(unitIdOnChain) !== 1n) {
    throw new Error(`Expected unitBySerialHash to equal 1, received ${unitIdOnChain}`);
  }
  log(`✓ Root unit minted successfully on-chain with unitId = ${unitIdOnChain} (serialHash: ${serialHash})`);

  log("Step 2: Issuing EIP-712 tamper seal via POST /api/units/issue-seal...");
  const nonce = ethers.hexlify(ethers.randomBytes(32));
  const deadline = Math.floor(Date.now() / 1000) + 300; // 5 min deadline

  const domain = {
    name: "PharmaTree",
    version: "2",
    chainId: CHAIN_ID,
    verifyingContract: deployment.pharmaTreeAddress,
  };
  const types = {
    IssueSeal: [
      { name: "unitId", type: "uint256" },
      { name: "serialHash", type: "bytes32" },
      { name: "nonce", type: "bytes32" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const message = {
    unitId: 1,
    serialHash,
    nonce,
    deadline,
  };

  const signature = await manufacturerWallet.signTypedData(domain, types, message);

  const issueSealUrl = `${NEXT_BASE_URL}/api/units/issue-seal`;
  const issueRes = await fetch(issueSealUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Key": "e2e-tenant-integration-key",
    },
    body: JSON.stringify({
      unitId: 1,
      serialHash,
      gtin,
      lot,
      serial,
      signature,
      nonce,
      deadline,
      contractAddress: deployment.pharmaTreeAddress,
      chainId: CHAIN_ID,
    }),
    signal: AbortSignal.timeout(10000),
  });

  if (issueRes.status !== 200 && issueRes.status !== 201) {
    const errText = await issueRes.text();
    throw new Error(`issue-seal failed with status ${issueRes.status}: ${errText}`);
  }

  const issueData = (await issueRes.json()) as any;
  if (!issueData.success || !issueData.secret) {
    throw new Error(`issue-seal did not return success and secret: ${JSON.stringify(issueData)}`);
  }
  const secret: string = issueData.secret;
  if (!/^[0-9A-HJKMNP-TV-Z]{12}$/i.test(secret)) {
    throw new Error(`Returned secret is not a valid 12-char Crockford Base32 string: ${secret}`);
  }
  const verifierString = computeSealVerifier(1, secret, {
    chainId: CHAIN_ID,
    contractAddress: deployment.pharmaTreeAddress,
    serialHash,
  });
  log(`✓ EIP-712 seal issued successfully (Secret: ${secret}, Verifier: ${verifierString})`);

  // Assert 409 Conflict on signature replay
  log("Step 2b: Asserting 409 Conflict on replayed EIP-712 seal issuance...");
  const replayRes = await fetch(issueSealUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Key": "e2e-tenant-integration-key",
    },
    body: JSON.stringify({
      unitId: 1,
      serialHash,
      gtin,
      lot,
      serial,
      signature,
      nonce,
      deadline,
      contractAddress: deployment.pharmaTreeAddress,
      chainId: CHAIN_ID,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (replayRes.status !== 409) {
    throw new Error(`Expected replayed seal issuance to return 409 Conflict, got ${replayRes.status}`);
  }
  const replayData = (await replayRes.json()) as any;
  log(`✓ Signature replay rejected with 409 Conflict (${replayData.error}: ${replayData.message})`);

  log("Step 3: Resolving Canonical GS1 Digital Link URL...");
  const gs1Url = `${NEXT_BASE_URL}/01/${gtin}/10/${lot}/21/${serial}`;
  let gs1Res = await fetch(gs1Url, {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (gs1Res.status !== 307) {
    // Retry once in case Next.js dev server JIT compilation was finalizing
    await new Promise((r) => setTimeout(r, 500));
    gs1Res = await fetch(gs1Url, {
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
  }
  if (gs1Res.status !== 307) {
    throw new Error(`Expected GS1 Digital Link URL to return HTTP 307, got ${gs1Res.status}`);
  }
  const location = gs1Res.headers.get("location");
  if (!location || !location.includes("/verify?unitId=1")) {
    throw new Error(`Expected redirect location to contain '/verify?unitId=1', got: ${location}`);
  }
  if (!location.includes(`serial=${encodeURIComponent(serial)}`)) {
    throw new Error(`Expected redirect location to contain serial parameter, got: ${location}`);
  }
  log(`✓ GS1 Digital Link HTTP 307 Temporary Redirect verified -> ${location}`);

  // Tampered serial negative test
  const tamperedGs1Url = `${NEXT_BASE_URL}/01/${gtin}/10/${lot}/21/TAMPEREDSERIAL999`;
  const tamperedRes = await fetch(tamperedGs1Url, {
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
  });
  if (tamperedRes.status !== 404) {
    throw new Error(`Expected tampered serial to return HTTP 404, got ${tamperedRes.status}`);
  }
  log(`✓ Tampered serial correctly rejected with HTTP 404 Not Found`);

  log("Step 4: Querying POS verify endpoint (Pre-scratch check)...");
  const posVerifyUrl = `${NEXT_BASE_URL}/api/pos/verify`;
  const preScratchRes = await fetch(posVerifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Key": "e2e-tenant-integration-key",
    },
    body: JSON.stringify({
      unitId: 1,
      gtin,
      lot,
      serial,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (preScratchRes.status !== 200) {
    const errText = await preScratchRes.text();
    throw new Error(`Pre-scratch POS verify failed with status ${preScratchRes.status}: ${errText}`);
  }
  const preScratchData = (await preScratchRes.json()) as any;
  if (!preScratchData.authentic || preScratchData.tamperSealStatus !== "unverified") {
    throw new Error(`Pre-scratch verify mismatch: ${JSON.stringify(preScratchData)}`);
  }
  if (!preScratchData.tiers?.tier1_registered) {
    throw new Error("Tier 1 registered expected to be true");
  }
  log(`✓ Pre-scratch POS verification passed: authentic=true, tamperSealStatus='unverified'`);

  log("Step 5: Querying POS verify endpoint (Post-scratch validation with secret)...");
  const postScratchRes = await fetch(posVerifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Key": "e2e-tenant-integration-key",
    },
    body: JSON.stringify({
      unitId: 1,
      gtin,
      lot,
      serial,
      scratchSecret: secret,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (postScratchRes.status !== 200) {
    const errText = await postScratchRes.text();
    throw new Error(`Post-scratch POS verify failed with status ${postScratchRes.status}: ${errText}`);
  }
  const postScratchData = (await postScratchRes.json()) as any;
  if (!postScratchData.authentic) {
    throw new Error(`Post-scratch verify expected authentic=true, got: ${JSON.stringify(postScratchData)}`);
  }
  if (!postScratchData.tiers?.tier5_tamperValid) {
    throw new Error(`Post-scratch verify expected tier5_tamperValid=true, got: ${JSON.stringify(postScratchData.tiers)}`);
  }
  const sealVerified =
    postScratchData.tamperSealStatus === "verified" ||
    postScratchData.sealResult?.state === "verified" ||
    postScratchData.tamperSealStatus === "consumed";
  if (!sealVerified) {
    throw new Error(`Post-scratch tamper seal not verified: ${JSON.stringify(postScratchData)}`);
  }
  log(`✓ Post-scratch POS verification passed: authentic=true, Tier 5 valid, seal state=${postScratchData.sealResult?.state || postScratchData.tamperSealStatus}`);

  log("Step 6: Asserting second verification returns tamperSealStatus 'consumed'...");
  const secondVerifyRes = await fetch(posVerifyUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Tenant-Key": "e2e-tenant-integration-key",
    },
    body: JSON.stringify({
      unitId: 1,
      gtin,
      lot,
      serial,
      scratchSecret: secret,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (secondVerifyRes.status !== 200) {
    const errText = await secondVerifyRes.text();
    throw new Error(`Second POS verify failed with status ${secondVerifyRes.status}: ${errText}`);
  }
  const secondVerifyData = (await secondVerifyRes.json()) as any;
  const isConsumed =
    secondVerifyData.tamperSealStatus === "consumed" ||
    secondVerifyData.sealResult?.state === "consumed";
  if (!isConsumed) {
    throw new Error(`Second verification expected tamperSealStatus 'consumed', got: ${JSON.stringify(secondVerifyData)}`);
  }
  log(`✓ Second scratch-seal attempt rejected as consumed (${secondVerifyData.tamperSealStatus || secondVerifyData.sealResult?.state})`);

  log("Step 7: Querying consumer UI verification page...");
  const verifyPageUrl = `${NEXT_BASE_URL}/verify?unitId=1&serial=${encodeURIComponent(serial)}&gtin=${encodeURIComponent(gtin)}&lot=${encodeURIComponent(lot)}`;
  const pageRes = await fetch(verifyPageUrl, {
    signal: AbortSignal.timeout(10000),
  });
  if (pageRes.status !== 200) {
    throw new Error(`Consumer verification page returned HTTP ${pageRes.status}`);
  }
  const pageHtml = await pageRes.text();
  if (!pageHtml.includes("PharmaTree") && !pageHtml.includes("<!DOCTYPE html>")) {
    throw new Error("Consumer verification page did not return valid HTML markup");
  }
  log(`✓ Consumer UI verification page returned HTTP 200 OK with valid SSR markup`);
}

export async function runIntegrationTest() {
  log("================================================================================");
  log("           PHARMATREE REAL INTEGRATION TEST HARNESS (LIVE EVM + LIVE NEXT)      ");
  log("================================================================================");

  await cleanPorts();
  cleanTestData();

  try {
    // 1. Spawn local Hardhat node
    log(`[Phase 1/4] Spawning Hardhat local node on ${HARDHAT_HOST}:${HARDHAT_PORT}...`);
    hardhatProcess = child_process.spawn(
      "npx",
      ["hardhat", "node", "--hostname", HARDHAT_HOST, "--port", String(HARDHAT_PORT)],
      {
        cwd: backendDir,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );

    hardhatProcess.on("error", (err) => {
      console.error("Hardhat node process error:", err);
    });

    hardhatStderrBuffer = "";
    hardhatProcess.stderr?.on("data", (chunk) => {
      hardhatStderrBuffer += chunk.toString();
    });
    hardhatProcess.stdout?.resume();

    await waitForHardhatNode();
    log(`✓ Hardhat node running on PID ${hardhatProcess.pid}`);

    // 2. Deploy contracts to local node
    log(`[Phase 2/4] Deploying PharmaTree & Forwarder contracts to local node...`);
    const deployment = await deployLocal(HARDHAT_RPC_URL, HARDHAT_ACCOUNT_0_PK, HARDHAT_ACCOUNT_1_ADDR);
    log(`✓ PharmaTreeForwarder deployed at: ${deployment.forwarderAddress}`);
    log(`✓ PharmaTree deployed at:          ${deployment.pharmaTreeAddress}`);
    log(`✓ Account #1 granted MANUFACTURER: ${deployment.manufacturerAddress}`);

    // 3. Spawn Next.js server on port 3001
    log(`[Phase 3/4] Spawning Next.js application on port ${NEXT_PORT}...`);

    // Allocate isolated ephemeral data directory for Next.js fallback storage
    testDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "pharmatree-e2e-data-"));
    log(`✓ Ephemeral test data directory initialized at: ${testDataDir}`);

    const tenantApiKey = "e2e-tenant-integration-key";
    const tenantApiKeyHash = crypto.createHash("sha256").update(tenantApiKey).digest("hex");
    const tenantsConfig = JSON.stringify([
      {
        id: "e2e-tenant",
        name: "E2E Test Tenant",
        apiKeyHash: tenantApiKeyHash,
        tier: "enterprise",
        dailyQuota: 1000,
        allowedVendors: ["*"],
        status: "active",
      },
    ]);

    const nextEnv = {
      ...process.env,
      PORT: String(NEXT_PORT),
      NODE_ENV: "test",
      DATA_DIR: testDataDir,
      DATABASE_URL: process.env.DATABASE_URL || "",
      POSTGRES_URL: process.env.POSTGRES_URL || process.env.DATABASE_URL || "",
      NEXT_PUBLIC_CHAIN_ID: String(CHAIN_ID),
      NEXT_PUBLIC_RPC_URL: HARDHAT_RPC_URL,
      SEPOLIA_RPC_URL: HARDHAT_RPC_URL,
      RPC_URL: HARDHAT_RPC_URL,
      NEXT_PUBLIC_PHARMA_TREE_CONTRACT: deployment.pharmaTreeAddress,
      TRUSTED_FORWARDER: deployment.forwarderAddress,
      NEXT_PUBLIC_TRUSTED_FORWARDER: deployment.forwarderAddress,
      SEAL_HMAC_MASTER_KEY: "integration-test-master-hmac-key-32bytes",
      SEAL_PEPPER: "pharmatree-tamper-seal-pepper-sepolia-v1",
      PHARMA_TENANTS_CONFIG: tenantsConfig,
    };

    nextProcess = child_process.spawn(
      "npx",
      ["next", "dev", "-p", String(NEXT_PORT), "--hostname", "127.0.0.1"],
      {
        cwd: frontendDir,
        env: nextEnv,
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
      }
    );

    nextProcess.on("error", (err) => {
      console.error("Next.js process error:", err);
    });

    nextStderrBuffer = "";
    nextProcess.stderr?.on("data", (chunk) => {
      nextStderrBuffer += chunk.toString();
    });
    nextProcess.stdout?.resume();

    log(`Waiting for Next.js readiness check on ${NEXT_BASE_URL}/api/health...`);
    await waitForNextServer();
    log(`✓ Next.js server running on PID ${nextProcess.pid}`);

    // GS1 Route Warm-Up: Pre-request GS1 dynamic route to trigger Next.js JIT compilation
    // and allow the single-threaded Node event loop to settle before executing the test flow.
    log("Warming up GS1 dynamic route on Next.js dev server...");
    try {
      await fetch(`${NEXT_BASE_URL}/01/00000000000000/10/WARMUP/21/WARMUP`, {
        redirect: "manual",
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      // Warm-up request error is non-fatal; simply ensures route compilation is triggered
    }
    await new Promise((r) => setTimeout(r, 1000));
    log("✓ GS1 route warmed up and dev server settled.");

    // 4. Run test flow
    log(`[Phase 4/4] Executing end-to-end integration test flow...`);
    await runTestFlow(deployment);

    log("================================================================================");
    log("                     ALL INTEGRATION TESTS PASSED (100%)                       ");
    log("================================================================================");
  } catch (err: any) {
    console.error("\n❌ INTEGRATION TEST FAILED:", err);
    throw err;
  } finally {
    log("Tearing down child processes and cleaning network ports...");
    await killProcesses();
    cleanTestData();
    log("✓ Teardown complete. Ports and test data cleaned.");
  }
}

if (require.main === module) {
  runIntegrationTest()
    .then(() => {
      process.exit(0);
    })
    .catch((err) => {
      console.error("Test runner failed:", err);
      process.exit(1);
    });
}
