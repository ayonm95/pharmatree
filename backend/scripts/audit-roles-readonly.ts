import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import * as dotenv from "dotenv";

dotenv.config();

// ============================================================================
// Gate 0.3 Read-Only Role & Privilege Audit Script
// Zero-Signer Security Invariant: Zero private keys, zero transaction sending.
// ============================================================================

interface RoleCheckResult {
  roleName: string;
  roleHash: string;
  hasRole: boolean;
}

interface AccountAudit {
  label: string;
  address: string;
  roles: Record<string, boolean>;
  totalRolesHeld: number;
}

interface EnvVarInventory {
  fileName: string;
  variableCount: number;
  keys: string[];
}

interface AuditEvidence {
  timestamp: string;
  network: string;
  chainId: number;
  blockNumber: number;
  contracts: {
    pharmaTree: string;
    safeMultisig: string;
  };
  rpcEndpointUsed: string;
  zeroSignerEnforced: boolean;
  onChainState: {
    admin: string;
    pendingAdmin: string;
    unitCounter: string;
    safeThreshold: number;
    safeOwnersCount: number;
    safeOwners: string[];
    safeNonce: string;
  };
  accountRoleAudits: AccountAudit[];
  assertions: {
    id: string;
    description: string;
    passed: boolean;
    expected: string;
    actual: string;
  }[];
  allAssertionsPassed: boolean;
  environmentInventory: {
    filesScanned: string[];
    inventories: EnvVarInventory[];
    criticalKeysSummary: {
      key: string;
      definedInVercelEnv: boolean;
      definedInBackendEnv: boolean;
    }[];
    redactionAttestation: string;
  };
}

// Target Contract & Account Definitions
const PHARMA_TREE_CONTRACT = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
const SAFE_MULTISIG_ADDRESS = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";

const AUDIT_ACCOUNTS: { label: string; address: string }[] = [
  { label: "Gnosis Safe 2-of-3 Multisig", address: "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811" },
  { label: "Deployer / Manufacturer EOA", address: "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537" },
  { label: "Relayer EOA (Gasless Forwarder)", address: "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72" },
  { label: "Pharmacy / Dispensary", address: "0xe88a5608B536BCc9d557823234BacA9a00F2540B" },
  { label: "QA Auditor", address: "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70" },
  { label: "Operations Lead / Distributor", address: "0x1589df48e9F04926E260Bf813c42dFb4a71893A3" },
];

const ROLES: { name: string; hash: string }[] = [
  {
    name: "DEFAULT_ADMIN_ROLE",
    hash: ethers.ZeroHash,
  },
  {
    name: "MANUFACTURER_ROLE",
    hash: ethers.keccak256(ethers.toUtf8Bytes("MANUFACTURER_ROLE")),
  },
  {
    name: "HANDLER_ROLE",
    hash: ethers.keccak256(ethers.toUtf8Bytes("HANDLER_ROLE")),
  },
  {
    name: "DISPENSER_ROLE",
    hash: ethers.keccak256(ethers.toUtf8Bytes("DISPENSER_ROLE")),
  },
  {
    name: "QA_ROLE",
    hash: ethers.keccak256(ethers.toUtf8Bytes("QA_ROLE")),
  },
];

const EXPECTED_SAFE_OWNERS = [
  ethers.getAddress("0x65371f0ddFa0AD6e7655243cD2A2567328EA1537"),
  ethers.getAddress("0xe88a5608B536BCc9d557823234BacA9a00F2540B"),
  ethers.getAddress("0x1589df48e9F04926E260Bf813c42dFb4a71893A3"),
];

const PHARMA_TREE_READONLY_ABI = [
  "function admin() external view returns (address)",
  "function pendingAdmin() external view returns (address)",
  "function unitCounter() external view returns (uint256)",
  "function hasRole(bytes32 role, address account) external view returns (bool)",
  "function getRoleAdmin(bytes32 role) external view returns (bytes32)",
];

const SAFE_READONLY_ABI = [
  "function getOwners() external view returns (address[])",
  "function getThreshold() external view returns (uint256)",
  "function nonce() external view returns (uint256)",
  "function isOwner(address owner) external view returns (bool)",
];

const CRITICAL_ENV_KEYS = [
  "NEXT_PUBLIC_PHARMA_TREE_CONTRACT",
  "NEXT_PUBLIC_TRUSTED_FORWARDER",
  "NEXT_PUBLIC_DEPLOYMENT_BLOCK",
  "NEXT_PUBLIC_RPC_URL",
  "NEXT_PUBLIC_CHAIN_ID",
  "NEXT_PUBLIC_RELAYER_ADDRESS",
  "RELAYER_PRIVATE_KEY",
  "SEAL_PEPPER",
  "DATABASE_URL",
  "TRUSTED_PROXY",
  "READY_TOKEN",
  "APP_ENV",
  "CLIENT_IP_SECRET",
  "RELAYER_MIN_ETH",
];

// Fallback RPC endpoints for Sepolia
const CANDIDATE_RPCS = [
  process.env.NEXT_PUBLIC_RPC_URL,
  process.env.SEPOLIA_RPC_URL,
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://rpc2.sepolia.org",
  "https://sepolia.drpc.org",
  "https://rpc.sepolia.org",
].filter((url): url is string => Boolean(url && url.trim().length > 0));

/**
 * Safely extracts environment variable names (keys only) from a given file.
 * Zero values are read, logged, or serialized.
 */
function extractEnvVarKeysSafely(filePath: string): string[] {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  const content = fs.readFileSync(filePath, "utf-8");
  const lines = content.split("\n");
  const keys: string[] = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // Match standard key pattern before '='
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
    if (match && match[1]) {
      keys.push(match[1]);
    }
  }

  return Array.from(new Set(keys)).sort();
}

/**
 * Connect to an operational Sepolia JSON-RPC provider with fallbacks.
 */
async function getOperationalProvider(): Promise<{ provider: ethers.JsonRpcProvider; endpoint: string }> {
  for (const rpcUrl of CANDIDATE_RPCS) {
    try {
      const provider = new ethers.JsonRpcProvider(rpcUrl, 11155111);
      const network = await Promise.race([
        provider.getNetwork(),
        new Promise((_, reject) => setTimeout(() => reject(new Error("Timeout")), 5000)),
      ]);
      if (network && (network as ethers.Network).chainId === 11155111n) {
        // Redact any query param API keys from logged endpoint
        const parsed = new URL(rpcUrl);
        const displayEndpoint = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
        return { provider, endpoint: displayEndpoint };
      }
    } catch {
      // Continue to next fallback
    }
  }
  throw new Error("Unable to establish connection to any Sepolia RPC endpoint.");
}

async function runAudit(): Promise<boolean> {
  console.log("================================================================================");
  console.log("  PHARMATREE GATE 0.3 READ-ONLY ROLE & PRIVILEGE AUDIT");
  console.log("  Strict Zero-Signer Invariant | Full Sepolia On-Chain Verification");
  console.log("================================================================================");

  const { provider, endpoint } = await getOperationalProvider();
  console.log(`Connected RPC Endpoint : ${endpoint}`);

  const blockNumber = await provider.getBlockNumber();
  console.log(`Current Sepolia Block  : ${blockNumber}`);
  console.log(`PharmaTree Contract    : ${PHARMA_TREE_CONTRACT}`);
  console.log(`Gnosis Safe Multisig   : ${SAFE_MULTISIG_ADDRESS}\n`);

  // Zero-signer validation: Contracts are bound ONLY to a read-only Provider
  const pharmaTree = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_READONLY_ABI, provider);
  const safe = new ethers.Contract(SAFE_MULTISIG_ADDRESS, SAFE_READONLY_ABI, provider);

  // 1. Fetch High-Level Contract State
  const [adminAddress, pendingAdminAddress, unitCounter] = await Promise.all([
    pharmaTree.admin(),
    pharmaTree.pendingAdmin(),
    pharmaTree.unitCounter(),
  ]);

  const [safeOwnersRaw, safeThreshold, safeNonce] = await Promise.all([
    safe.getOwners(),
    safe.getThreshold(),
    safe.nonce(),
  ]);

  const safeOwners = (safeOwnersRaw as string[]).map((a) => ethers.getAddress(a));

  console.log("--------------------------------------------------------------------------------");
  console.log("  1. Core Protocol State");
  console.log("--------------------------------------------------------------------------------");
  console.log(`PharmaTree admin()        : ${adminAddress}`);
  console.log(`PharmaTree pendingAdmin() : ${pendingAdminAddress}`);
  console.log(`PharmaTree unitCounter()  : ${unitCounter.toString()}`);
  console.log(`Safe getThreshold()       : ${safeThreshold.toString()}`);
  console.log(`Safe getOwners() count    : ${safeOwners.length}`);
  console.log(`Safe owners               : ${safeOwners.join(", ")}`);
  console.log(`Safe nonce()              : ${safeNonce.toString()}\n`);

  // 2. Audit Roles for all Accounts
  console.log("--------------------------------------------------------------------------------");
  console.log("  2. AccessControl Role Matrix");
  console.log("--------------------------------------------------------------------------------");

  const accountRoleAudits: AccountAudit[] = [];

  for (const acct of AUDIT_ACCOUNTS) {
    const rolesMap: Record<string, boolean> = {};
    let rolesHeld = 0;

    for (const role of ROLES) {
      const has = await pharmaTree.hasRole(role.hash, acct.address);
      rolesMap[role.name] = has;
      if (has) rolesHeld++;
    }

    accountRoleAudits.push({
      label: acct.label,
      address: acct.address,
      roles: rolesMap,
      totalRolesHeld: rolesHeld,
    });

    console.log(`Account: ${acct.label} (${acct.address})`);
    for (const role of ROLES) {
      const statusStr = rolesMap[role.name] ? "[x] GRANTED" : "[ ] REVOKED";
      console.log(`   ${role.name.padEnd(22)} : ${statusStr}`);
    }
    console.log(`   Total Roles Held       : ${rolesHeld}\n`);
  }

  // 3. Evaluate Assertions
  console.log("--------------------------------------------------------------------------------");
  console.log("  3. Gate 0.3 Security Assertions Evaluation");
  console.log("--------------------------------------------------------------------------------");

  const assertions: AuditEvidence["assertions"] = [];

  function addAssertion(id: string, description: string, passed: boolean, expected: string, actual: string) {
    assertions.push({ id, description, passed, expected, actual });
    const mark = passed ? "✓ PASS" : "✗ FAIL";
    console.log(`${mark} [${id}] ${description}`);
    if (!passed) {
      console.log(`    Expected: ${expected}`);
      console.log(`    Actual  : ${actual}`);
    }
  }

  // Assertion 1: Contract admin() is the Gnosis Safe
  const adminMatchesSafe = ethers.getAddress(adminAddress) === ethers.getAddress(SAFE_MULTISIG_ADDRESS);
  addAssertion(
    "SEC-01",
    "PharmaTree admin() strictly matches 2-of-3 Gnosis Safe multisig address",
    adminMatchesSafe,
    SAFE_MULTISIG_ADDRESS,
    adminAddress
  );

  // Assertion 2: pendingAdmin() is ZeroAddress
  const pendingAdminIsZero = ethers.getAddress(pendingAdminAddress) === ethers.ZeroAddress;
  addAssertion(
    "SEC-02",
    "PharmaTree pendingAdmin() is zero address (no active/unsettled handover)",
    pendingAdminIsZero,
    ethers.ZeroAddress,
    pendingAdminAddress
  );

  // Assertion 3: Gnosis Safe holds DEFAULT_ADMIN_ROLE
  const safeAudit = accountRoleAudits.find((a) => a.address.toLowerCase() === SAFE_MULTISIG_ADDRESS.toLowerCase());
  const safeHasAdminRole = Boolean(safeAudit?.roles["DEFAULT_ADMIN_ROLE"]);
  addAssertion(
    "SEC-03",
    "Gnosis Safe multisig holds DEFAULT_ADMIN_ROLE",
    safeHasAdminRole,
    "DEFAULT_ADMIN_ROLE: true",
    `DEFAULT_ADMIN_ROLE: ${safeHasAdminRole}`
  );

  // Assertion 4: Deployer EOA does NOT hold DEFAULT_ADMIN_ROLE
  const deployerAudit = accountRoleAudits.find(
    (a) => a.address.toLowerCase() === "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537".toLowerCase()
  );
  const deployerLacksAdmin = deployerAudit?.roles["DEFAULT_ADMIN_ROLE"] === false;
  addAssertion(
    "SEC-04",
    "Deployer EOA does NOT hold DEFAULT_ADMIN_ROLE (admin privileges revoked)",
    deployerLacksAdmin,
    "DEFAULT_ADMIN_ROLE: false",
    `DEFAULT_ADMIN_ROLE: ${deployerAudit?.roles["DEFAULT_ADMIN_ROLE"]}`
  );

  // Assertion 5: Relayer holds ZERO roles across all 5 roles
  const relayerAudit = accountRoleAudits.find(
    (a) => a.address.toLowerCase() === "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72".toLowerCase()
  );
  const relayerZeroRoles = (relayerAudit?.totalRolesHeld ?? -1) === 0;
  addAssertion(
    "SEC-05",
    "Gasless Meta-Tx Relayer holds ZERO smart contract roles (unprivileged forwarder invariant)",
    relayerZeroRoles,
    "Total roles held: 0",
    `Total roles held: ${relayerAudit?.totalRolesHeld}`
  );

  // Assertion 6: Safe threshold is exactly 2
  const thresholdIsTwo = Number(safeThreshold) === 2;
  addAssertion(
    "SEC-06",
    "Gnosis Safe threshold is configured to 2 (2-of-3 quorum required)",
    thresholdIsTwo,
    "threshold: 2",
    `threshold: ${safeThreshold.toString()}`
  );

  // Assertion 7: Safe owners count is exactly 3
  const ownersCountIsThree = safeOwners.length === 3;
  addAssertion(
    "SEC-07",
    "Gnosis Safe has exactly 3 configured signers",
    ownersCountIsThree,
    "owners count: 3",
    `owners count: ${safeOwners.length}`
  );

  // Assertion 8: Safe owners match documented 3 addresses
  const normalizedSafeOwners = new Set(safeOwners.map((o) => o.toLowerCase()));
  const ownersMatchExpected =
    EXPECTED_SAFE_OWNERS.length === 3 &&
    EXPECTED_SAFE_OWNERS.every((o) => normalizedSafeOwners.has(o.toLowerCase()));
  addAssertion(
    "SEC-08",
    "Gnosis Safe owners match expected 3 signer addresses (deployer, pharmacy, distributor)",
    ownersMatchExpected,
    EXPECTED_SAFE_OWNERS.join(", "),
    safeOwners.join(", ")
  );

  // Assertion 9: Deployer retains MANUFACTURER_ROLE
  const deployerHasManufacturer = deployerAudit?.roles["MANUFACTURER_ROLE"] === true;
  addAssertion(
    "SEC-09",
    "Deployer EOA retains MANUFACTURER_ROLE to mint genuine batches",
    deployerHasManufacturer,
    "MANUFACTURER_ROLE: true",
    `MANUFACTURER_ROLE: ${deployerAudit?.roles["MANUFACTURER_ROLE"]}`
  );

  // Assertion 10: Pharmacy has HANDLER_ROLE and DISPENSER_ROLE
  const pharmacyAudit = accountRoleAudits.find(
    (a) => a.address.toLowerCase() === "0xe88a5608B536BCc9d557823234BacA9a00F2540B".toLowerCase()
  );
  const pharmacyRolesCorrect =
    pharmacyAudit?.roles["HANDLER_ROLE"] === true && pharmacyAudit?.roles["DISPENSER_ROLE"] === true;
  addAssertion(
    "SEC-10",
    "Pharmacy holds HANDLER_ROLE and DISPENSER_ROLE",
    pharmacyRolesCorrect,
    "HANDLER_ROLE: true, DISPENSER_ROLE: true",
    `HANDLER: ${pharmacyAudit?.roles["HANDLER_ROLE"]}, DISPENSER: ${pharmacyAudit?.roles["DISPENSER_ROLE"]}`
  );

  // Assertion 11: QA Auditor holds QA_ROLE
  const qaAudit = accountRoleAudits.find(
    (a) => a.address.toLowerCase() === "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70".toLowerCase()
  );
  const qaRoleCorrect = qaAudit?.roles["QA_ROLE"] === true;
  addAssertion(
    "SEC-11",
    "QA Auditor holds QA_ROLE",
    qaRoleCorrect,
    "QA_ROLE: true",
    `QA_ROLE: ${qaAudit?.roles["QA_ROLE"]}`
  );

  const allAssertionsPassed = assertions.every((a) => a.passed);
  console.log(`\nAll Security Assertions Result: ${allAssertionsPassed ? "ALL 11 PASSED" : "FAILED"}\n`);

  // 4. Safe Environment Parsing (Zero Value Disclosure)
  console.log("--------------------------------------------------------------------------------");
  console.log("  4. Safe Environment Variable Inspection (Redaction Verified)");
  console.log("--------------------------------------------------------------------------------");

  const repoRoot = path.resolve(__dirname, "../..");
  const envCandidates = [
    { name: "vercel.env", path: path.join(repoRoot, "vercel.env") },
    { name: "backend/.env", path: path.join(repoRoot, "backend/.env") },
    { name: "frontend/.env.local", path: path.join(repoRoot, "frontend/.env.local") },
    { name: "frontend/.env.vercel", path: path.join(repoRoot, "frontend/.env.vercel") },
  ];

  const inventories: EnvVarInventory[] = [];
  const filesScanned: string[] = [];

  for (const cand of envCandidates) {
    if (fs.existsSync(cand.path)) {
      filesScanned.push(cand.name);
      const keys = extractEnvVarKeysSafely(cand.path);
      inventories.push({
        fileName: cand.name,
        variableCount: keys.length,
        keys,
      });
      console.log(`File: ${cand.name} (${keys.length} variables detected)`);
      console.log(`   Keys: [${keys.join(", ")}]`);
    }
  }

  const vercelKeys = new Set(inventories.find((i) => i.fileName === "vercel.env")?.keys || []);
  const backendKeys = new Set(inventories.find((i) => i.fileName === "backend/.env")?.keys || []);

  const criticalKeysSummary = CRITICAL_ENV_KEYS.map((key) => ({
    key,
    definedInVercelEnv: vercelKeys.has(key),
    definedInBackendEnv: backendKeys.has(key),
  }));

  console.log("\nCritical Variables Inventory Check (Names Only):");
  for (const item of criticalKeysSummary) {
    const vStatus = item.definedInVercelEnv ? "VERCEL: ✓" : "VERCEL: -";
    const bStatus = item.definedInBackendEnv ? "BACKEND: ✓" : "BACKEND: -";
    console.log(`   ${item.key.padEnd(34)} | ${vStatus} | ${bStatus}`);
  }

  // 5. Structure & Save Evidence Artifact
  const evidence: AuditEvidence = {
    timestamp: new Date().toISOString(),
    network: "sepolia",
    chainId: 11155111,
    blockNumber,
    contracts: {
      pharmaTree: PHARMA_TREE_CONTRACT,
      safeMultisig: SAFE_MULTISIG_ADDRESS,
    },
    rpcEndpointUsed: endpoint,
    zeroSignerEnforced: true,
    onChainState: {
      admin: adminAddress,
      pendingAdmin: pendingAdminAddress,
      unitCounter: unitCounter.toString(),
      safeThreshold: Number(safeThreshold),
      safeOwnersCount: safeOwners.length,
      safeOwners,
      safeNonce: safeNonce.toString(),
    },
    accountRoleAudits,
    assertions,
    allAssertionsPassed,
    environmentInventory: {
      filesScanned,
      inventories,
      criticalKeysSummary,
      redactionAttestation:
        "100% of variable values were redacted; only variable names/keys were inspected and serialized.",
    },
  };

  const evidencePath = path.resolve(__dirname, "../audit-roles-evidence.json");
  fs.writeFileSync(evidencePath, JSON.stringify(evidence, null, 2), "utf-8");
  console.log(`\nStructured evidence successfully written to: ${evidencePath}`);

  return allAssertionsPassed;
}

runAudit()
  .then((passed) => {
    if (passed) {
      console.log("\n>>> Gate 0.3 Role Audit SUCCESS: All invariants satisfied. Exiting 0.");
      process.exit(0);
    } else {
      console.error("\n>>> Gate 0.3 Role Audit FAILURE: Security assertions failed. Exiting 1.");
      process.exit(1);
    }
  })
  .catch((err) => {
    console.error("\n>>> Gate 0.3 Role Audit UNCAUGHT ERROR:", err);
    process.exit(1);
  });
