import fs from "node:fs";
import path from "node:path";
import { ethers } from "ethers";

const DEFAULT_SEPOLIA_FORWARDER = "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";
const DEFAULT_SEPOLIA_SAFE_ADMIN = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
const MIN_ADMIN_DELAY_SECONDS = 3n * 24n * 60n * 60n;

export interface RoleGrantCalldata {
  roleName: string;
  roleHash: string;
  account: string;
  to: string;
  value: "0";
  data: string;
  executedTxHash?: string;
}

export interface DeployV3Receipt {
  network: string;
  chainId: number;
  deployedAt: string;
  contracts: {
    PharmaTreeV3: {
      address: string;
      deploymentBlock: number;
      deploymentTx: string;
    };
    PharmaTreeForwarder: {
      address: string;
      deployedByScript: boolean;
    };
  };
  deployer: string;
  safeAdmin: string;
  defaultAdminOnChain: string;
  defaultAdminDelaySeconds: number;
  trustedForwarderVerified: boolean;
  actors: {
    manufacturer: string[];
    handler: string[];
    dispenser: string[];
    qa: string[];
  };
  roleGrantCalldata: RoleGrantCalldata[];
}

function getArgValue(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function parseAddressList(raw: string | undefined, label: string): string[] {
  if (!raw || !raw.trim()) return [];
  const items = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (!ethers.isAddress(item) || item.toLowerCase() === ethers.ZeroAddress) {
      throw new Error(`Invalid non-zero address for ${label}: ${item}`);
    }
    const checksum = ethers.getAddress(item);
    if (!seen.has(checksum.toLowerCase())) {
      seen.add(checksum.toLowerCase());
      out.push(checksum);
    }
  }
  return out;
}

function requireValidAddress(raw: string | undefined, label: string): string {
  const val = (raw || "").trim();
  if (!val || !ethers.isAddress(val) || val.toLowerCase() === ethers.ZeroAddress) {
    throw new Error(`Missing or invalid non-zero address for ${label}`);
  }
  return ethers.getAddress(val);
}

function loadArtifact(contractName: string): { abi: any[]; bytecode: string } {
  const artifactPath = path.resolve(
    __dirname,
    `../artifacts/contracts/${contractName}.sol/${contractName}.json`
  );
  if (!fs.existsSync(artifactPath)) {
    throw new Error(
      `Compiled artifact not found at ${artifactPath}. Run 'npm --prefix backend run compile' first.`
    );
  }
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

function resolveDeployerKey(): string | null {
  const candidates = [
    process.env.DEPLOYER_PRIVATE_KEY,
    process.env.SEPOLIA_PRIVATE_KEY_DEPLOYER,
    process.env.SEPOLIA_PRIVATE_KEY_MANUFACTURER,
    process.env.PRIVATE_KEY,
  ];
  for (const raw of candidates) {
    const val = (raw || "").trim();
    if (!val) continue;
    const prefixed = val.startsWith("0x") ? val : `0x${val}`;
    if (/^0x[0-9a-fA-F]{64}$/.test(prefixed)) {
      return prefixed;
    }
    throw new Error("Configured deployer private key has invalid format (expected 32-byte hex).");
  }
  return null;
}

function buildRoleGrantPlan(
  v3Interface: ethers.Interface,
  v3Address: string,
  actors: {
    manufacturer: string[];
    handler: string[];
    dispenser: string[];
    qa: string[];
  }
): RoleGrantCalldata[] {
  const roleDefs: Array<{ roleName: string; roleHash: string; accounts: string[] }> = [
    { roleName: "MANUFACTURER_ROLE", roleHash: ethers.id("MANUFACTURER_ROLE"), accounts: actors.manufacturer },
    { roleName: "HANDLER_ROLE", roleHash: ethers.id("HANDLER_ROLE"), accounts: actors.handler },
    { roleName: "DISPENSER_ROLE", roleHash: ethers.id("DISPENSER_ROLE"), accounts: actors.dispenser },
    { roleName: "QA_ROLE", roleHash: ethers.id("QA_ROLE"), accounts: actors.qa },
  ];

  const plan: RoleGrantCalldata[] = [];
  for (const def of roleDefs) {
    for (const account of def.accounts) {
      plan.push({
        roleName: def.roleName,
        roleHash: def.roleHash,
        account,
        to: v3Address,
        value: "0",
        data: v3Interface.encodeFunctionData("grantRole", [def.roleHash, account]),
      });
    }
  }
  return plan;
}

export async function runDeployV3() {
  const dryRun = process.argv.includes("--dry-run");
  const updateManifests = process.argv.includes("--update-manifests");
  const receiptOutArg = getArgValue("--receipt-out") || process.env.RECEIPT_OUT;

  const v3Artifact = loadArtifact("PharmaTreeV3");
  const v3Interface = new ethers.Interface(v3Artifact.abi);

  const rawForwarder = (
    process.env.TRUSTED_FORWARDER ||
    process.env.NEXT_PUBLIC_TRUSTED_FORWARDER ||
    ""
  ).trim();
  const rawSafeAdmin = (
    process.env.SAFE_ADMIN_ADDRESS ||
    process.env.V3_ADMIN_ADDRESS ||
    ""
  ).trim();

  const actors = {
    manufacturer: parseAddressList(process.env.MANUFACTURER_ADDRESS, "MANUFACTURER_ADDRESS"),
    handler: parseAddressList(process.env.HANDLER_ADDRESS, "HANDLER_ADDRESS"),
    dispenser: parseAddressList(process.env.DISPENSER_ADDRESS, "DISPENSER_ADDRESS"),
    qa: parseAddressList(process.env.QA_ADDRESS, "QA_ADDRESS"),
  };

  if (dryRun) {
    const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || process.env.SEPOLIA_CHAIN_ID || "11155111");
    const forwarder = rawForwarder
      ? requireValidAddress(rawForwarder, "TRUSTED_FORWARDER")
      : DEFAULT_SEPOLIA_FORWARDER;
    const safeAdmin = rawSafeAdmin
      ? requireValidAddress(rawSafeAdmin, "SAFE_ADMIN_ADDRESS")
      : DEFAULT_SEPOLIA_SAFE_ADMIN;
    const previewTarget = "<DEPLOYED_PHARMATREE_V3_ADDRESS>";
    const samplePlan = buildRoleGrantPlan(v3Interface, ethers.ZeroAddress, actors).map((item) => ({
      ...item,
      to: previewTarget,
    }));

    console.log("=== PharmaTreeV3 Deployment Dry Run ===");
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          chainId,
          trustedForwarder: forwarder,
          safeAdmin,
          expectedMinAdminDelaySeconds: Number(MIN_ADMIN_DELAY_SECONDS),
          actors,
          roleGrantCalldataPreview: samplePlan,
        },
        null,
        2
      )
    );
    return;
  }

  // Resolve provider & deployer signer (Hardhat runtime OR explicit RPC + key)
  let provider: ethers.Provider;
  let deployer: ethers.Signer;
  let networkName = "unknown";
  let chainId = 0;

  if (process.env.HARDHAT_NETWORK) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const hre = require("hardhat");
    provider = hre.ethers.provider;
    networkName = hre.network.name;
    const net = await provider.getNetwork();
    chainId = Number(net.chainId);
    const key = resolveDeployerKey();
    if (key) {
      deployer = new hre.ethers.Wallet(key, provider);
    } else {
      const signers = await hre.ethers.getSigners();
      if (!signers.length) {
        throw new Error("No Hardhat signers available and no deployer private key configured.");
      }
      deployer = signers[0];
    }
  } else {
    const rpcUrl = (
      process.env.SEPOLIA_RPC_URL ||
      process.env.RPC_URL ||
      process.env.NEXT_PUBLIC_RPC_URL ||
      ""
    ).trim();
    if (!rpcUrl) {
      throw new Error("SEPOLIA_RPC_URL or RPC_URL is required when running outside Hardhat runtime.");
    }
    const key = resolveDeployerKey();
    if (!key) {
      throw new Error(
        "Deployer private key required (DEPLOYER_PRIVATE_KEY, SEPOLIA_PRIVATE_KEY_DEPLOYER, SEPOLIA_PRIVATE_KEY_MANUFACTURER, or PRIVATE_KEY)."
      );
    }
    provider = new ethers.JsonRpcProvider(rpcUrl);
    deployer = new ethers.Wallet(key, provider);
    const net = await provider.getNetwork();
    chainId = Number(net.chainId);
    networkName = chainId === 11155111 ? "sepolia" : chainId === 31337 ? "hardhat" : `chain-${chainId}`;
  }

  const deployerAddress = ethers.getAddress(await deployer.getAddress());

  let forwarderAddress = rawForwarder ? requireValidAddress(rawForwarder, "TRUSTED_FORWARDER") : "";
  let deployedForwarderByScript = false;

  if (!forwarderAddress) {
    if (chainId === 11155111) {
      forwarderAddress = DEFAULT_SEPOLIA_FORWARDER;
    } else {
      const fwdArtifact = loadArtifact("PharmaTreeForwarder");
      const fwdFactory = new ethers.ContractFactory(fwdArtifact.abi, fwdArtifact.bytecode, deployer);
      const fwd = await fwdFactory.deploy("PharmaTreeForwarder");
      await fwd.waitForDeployment();
      forwarderAddress = ethers.getAddress(await fwd.getAddress());
      deployedForwarderByScript = true;
    }
  }

  const fwdCode = await provider.getCode(forwarderAddress);
  if (!fwdCode || fwdCode === "0x" || fwdCode.length <= 2) {
    throw new Error(`Trusted forwarder ${forwarderAddress} has no deployed bytecode on chainId ${chainId}.`);
  }

  const safeAdmin = rawSafeAdmin
    ? requireValidAddress(rawSafeAdmin, "SAFE_ADMIN_ADDRESS")
    : chainId === 11155111
    ? DEFAULT_SEPOLIA_SAFE_ADMIN
    : deployerAddress;

  const v3Factory = new ethers.ContractFactory(v3Artifact.abi, v3Artifact.bytecode, deployer);
  const deployTxReq = await v3Factory.deploy(forwarderAddress, safeAdmin);
  const deployTx = deployTxReq.deploymentTransaction();
  await deployTxReq.waitForDeployment();
  const deployReceipt = deployTx ? await deployTx.wait() : null;

  const v3Address = ethers.getAddress(await deployTxReq.getAddress());
  const v3Contract = new ethers.Contract(v3Address, v3Artifact.abi, deployer);

  const onChainAdmin = ethers.getAddress(String(await v3Contract.defaultAdmin()));
  if (onChainAdmin.toLowerCase() !== safeAdmin.toLowerCase()) {
    throw new Error(`Post-deploy check failed: defaultAdmin()=${onChainAdmin} !== safeAdmin=${safeAdmin}`);
  }

  const adminDelay = BigInt(await v3Contract.defaultAdminDelay());
  if (adminDelay < MIN_ADMIN_DELAY_SECONDS) {
    throw new Error(
      `Post-deploy check failed: defaultAdminDelay()=${adminDelay} < ${MIN_ADMIN_DELAY_SECONDS}`
    );
  }

  const forwarderTrusted = Boolean(await v3Contract.isTrustedForwarder(forwarderAddress));
  if (!forwarderTrusted) {
    throw new Error(`Post-deploy check failed: isTrustedForwarder(${forwarderAddress}) returned false`);
  }

  const rolePlan = buildRoleGrantPlan(v3Interface, v3Address, actors);

  if (safeAdmin.toLowerCase() === deployerAddress.toLowerCase() && rolePlan.length > 0) {
    console.log(
      `[deploy-v3] initialAdmin (${safeAdmin}) matches deployer; executing ${rolePlan.length} role grant(s) directly...`
    );
    for (const item of rolePlan) {
      const alreadyHas = Boolean(await v3Contract.hasRole(item.roleHash, item.account));
      if (!alreadyHas) {
        const tx = await v3Contract.grantRole(item.roleHash, item.account);
        const rec = await tx.wait();
        item.executedTxHash = rec?.hash || tx.hash;
      }
    }
  } else if (rolePlan.length > 0) {
    console.log(
      `[deploy-v3] Safe admin (${safeAdmin}) differs from deployer (${deployerAddress}). Execute the following calldata via Gnosis Safe:`
    );
  }

  const receiptObj: DeployV3Receipt = {
    network: networkName,
    chainId,
    deployedAt: new Date().toISOString(),
    contracts: {
      PharmaTreeV3: {
        address: v3Address,
        deploymentBlock: deployReceipt?.blockNumber ?? 0,
        deploymentTx: deployReceipt?.hash ?? deployTx?.hash ?? "",
      },
      PharmaTreeForwarder: {
        address: forwarderAddress,
        deployedByScript: deployedForwarderByScript,
      },
    },
    deployer: deployerAddress,
    safeAdmin,
    defaultAdminOnChain: onChainAdmin,
    defaultAdminDelaySeconds: Number(adminDelay),
    trustedForwarderVerified: forwarderTrusted,
    actors,
    roleGrantCalldata: rolePlan,
  };

  const outPath = receiptOutArg
    ? path.resolve(receiptOutArg)
    : path.resolve(__dirname, `../deployments/v3-${networkName}-receipt.json`);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(receiptObj, null, 2) + "\n", "utf8");

  if (updateManifests && chainId === 11155111) {
    const manifestPaths = [
      path.resolve(__dirname, "../../deployments/sepolia.json"),
      path.resolve(__dirname, "../../frontend/src/deployments/sepolia.json"),
      path.resolve(__dirname, "../deployments/sepolia.json"),
    ];
    for (const mp of manifestPaths) {
      if (!fs.existsSync(mp)) continue;
      const m = JSON.parse(fs.readFileSync(mp, "utf8"));
      m.contracts = m.contracts || {};
      m.contracts.PharmaTreeV3 = {
        address: v3Address,
        deploymentBlock: receiptObj.contracts.PharmaTreeV3.deploymentBlock,
        deploymentTx: receiptObj.contracts.PharmaTreeV3.deploymentTx,
      };
      m.safeAdmin = safeAdmin;
      delete m.legacyBareHashMaxUnitId;
      fs.writeFileSync(mp, JSON.stringify(m, null, 2) + "\n", "utf8");
    }
  }

  console.log(JSON.stringify(receiptObj, null, 2));
  console.log(`[deploy-v3] Receipt saved to ${outPath}`);
}

if (require.main === module || (process.argv[1] && process.argv[1].endsWith("deploy-v3.ts"))) {
  runDeployV3()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[deploy-v3] Error:", err?.message || err);
      process.exit(1);
    });
}
