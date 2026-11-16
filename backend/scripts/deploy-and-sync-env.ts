import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ethers } from "hardhat";
import { resetDatabase } from "./reset-db";

const SEAL_PEPPER = process.env.SEAL_PEPPER || "pharmatree-tamper-seal-pepper-sepolia-v1";
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function generateCrockford(length = 12): string {
  const bytes = crypto.randomBytes(length);
  let res = "";
  for (let i = 0; i < length; i++) {
    res += CROCKFORD_ALPHABET[bytes[i] % 32];
  }
  return res;
}

function normalizeSerial(serial: string): string {
  return serial.toUpperCase().trim().replace(/[\s-]+/g, "");
}

function computeSealVerifier(
  unitId: number | string,
  secret: string,
  version = "v2",
  options?: { chainId?: number | string; contractAddress?: string; serialHash?: string }
): string {
  const normalized = secret
    .toUpperCase()
    .trim()
    .replace(/[\s-]+/g, "")
    .replace(/[IL]/g, "1")
    .replace(/O/g, "0");
  if (version === "v2") {
    const chainId = options?.chainId || "11155111";
    const contract = (options?.contractAddress || "").toLowerCase();
    const serialHash = (options?.serialHash || "").toLowerCase();
    const payload = `${chainId}:${contract}:${unitId}:${serialHash}:${normalized}`;
    const hmac = crypto.createHmac("sha256", SEAL_PEPPER).update(payload).digest("hex");
    return `v2:${hmac}`;
  }
  const hmac = crypto
    .createHmac("sha256", SEAL_PEPPER)
    .update(`${unitId}:${normalized}`)
    .digest("hex");
  return `${version}:${hmac}`;
}

async function replaceEnvValue(filePath: string, key: string, value: string) {
  let content = "";
  try {
    content = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, "m");
  content = pattern.test(content)
    ? content.replace(pattern, line)
    : `${content.trimEnd()}\n${line}\n`;
  await fs.writeFile(filePath, content, "utf8");
  console.log(`Updated ${key} in ${filePath}`);
}

async function main() {
  console.log("==================================================");
  console.log("🚀 Starting PharmaTree Hardened Sepolia Deployment");
  console.log("==================================================\n");

  // Step 1: Optional database reset (strictly guarded by --reset-db flag)
  if (process.argv.includes("--reset-db")) {
    console.log("Explicit --reset-db flag detected. Authorizing database reset...");
    await resetDatabase({ authorized: true });
  } else {
    console.log("Notice: --reset-db flag omitted; preserving existing database records (multi-contract scoping enabled).");
  }

  const [deployer] = await ethers.getSigners();
  if (!deployer) throw new Error("No deployer wallet configured for Sepolia.");

  const deployerAddress = deployer.address;
  console.log(`Deployer Address: ${deployerAddress}`);
  const balance = await ethers.provider.getBalance(deployerAddress);
  console.log(`Deployer Balance: ${ethers.formatEther(balance)} Sepolia ETH\n`);

  // Step 2: Deploy or bind PharmaTreeForwarder
  let forwarderAddress = process.env.TRUSTED_FORWARDER || process.env.NEXT_PUBLIC_TRUSTED_FORWARDER;
  if (!forwarderAddress || forwarderAddress === ethers.ZeroAddress) {
    console.log("Deploying new PharmaTreeForwarder...");
    const ForwarderFactory = await ethers.getContractFactory("PharmaTreeForwarder", deployer);
    const forwarder = await ForwarderFactory.deploy("PharmaTreeForwarder");
    await forwarder.waitForDeployment();
    forwarderAddress = await forwarder.getAddress();
    console.log(`✅ PharmaTreeForwarder deployed to: ${forwarderAddress}`);
  } else {
    console.log(`Using existing PharmaTreeForwarder: ${forwarderAddress}`);
  }

  // Step 3: Deploy fresh PharmaTree contract
  console.log("\nDeploying fresh PharmaTree smart contract with calldata hardening...");
  const Factory = await ethers.getContractFactory("PharmaTree", deployer);
  const contract = await Factory.deploy(forwarderAddress);
  await contract.waitForDeployment();
  const contractAddress = await contract.getAddress();
  const deploymentTx = contract.deploymentTransaction();
  const deploymentReceipt = await deploymentTx?.wait(1);

  console.log(`✅ PharmaTree deployed to: ${contractAddress}`);
  console.log(`   Block Number: ${deploymentReceipt?.blockNumber}`);
  console.log(`   Tx Hash: ${deploymentTx?.hash}\n`);

  // Step 4: Grant Roles on Sepolia (Strict Separation of Privileges)
  console.log("Configuring RBAC Roles on Sepolia (Strict Separation)...");

  // Dedicated QA Auditor Wallet (holds ONLY QA_ROLE)
  const qaAddress = process.env.SEPOLIA_QA_ADDRESS || "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70";
  const isQA = await contract.isQA(qaAddress);
  if (!isQA) {
    const tx = await contract.addQA(qaAddress);
    await tx.wait(1);
    console.log(`✅ Granted QA_ROLE to dedicated QA auditor: ${qaAddress}`);
  }

  // Pharmacy / Distributor Wallet (holds HANDLER_ROLE & DISPENSER_ROLE, zero QA/Admin)
  const pharmacyAddress = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
  const isPharmacyHandler = await contract.isHandler(pharmacyAddress);
  if (!isPharmacyHandler) {
    const tx = await contract.addHandler(pharmacyAddress);
    await tx.wait(1);
    console.log(`✅ Granted HANDLER_ROLE to pharmacy: ${pharmacyAddress}`);
  }

  const isPharmacyDispenser = await contract.isDispenser(pharmacyAddress);
  if (!isPharmacyDispenser) {
    const tx = await contract.addDispenser(pharmacyAddress);
    await tx.wait(1);
    console.log(`✅ Granted DISPENSER_ROLE to pharmacy: ${pharmacyAddress}`);
  }

  // Step 5: Seed Units #1 to #10 with Scheme 1 HMAC seals
  console.log("\nSeeding demo units #1 through #10 with Scheme 1 HMAC seals & 2-year expiries...");
  const defaultExpiry = Math.floor(Date.now() / 1000) + 730 * 86400; // 2 years future
  const seededUnits: any[] = [];
  const sealRecords: Record<string, any> = {};

  const demoCodesRaw = process.env.DEMO_SEAL_CODES;
  const demoCodes = demoCodesRaw ? JSON.parse(demoCodesRaw) : {};
  const DEMO_FIXTURE_SECRETS: Record<number, { serial: string; secret: string }> = {
    1: { serial: "CD360DWJZHAXPCNRDVF7", secret: demoCodes["1"] || generateCrockford(12) },
    2: { serial: "SGGJ9W55VG8HTN8N0NMM", secret: demoCodes["2"] || generateCrockford(12) },
    3: { serial: "X9Y4ZDHJHV2ZD567PF1A", secret: demoCodes["3"] || generateCrockford(12) },
    4: { serial: "0XMRF9BQW7B9VVYKXY8F", secret: demoCodes["4"] || generateCrockford(12) },
    5: { serial: "S7NY46QGMKAFTSCK1K0N", secret: demoCodes["5"] || generateCrockford(12) },
    6: { serial: "5X2169CMC620WYKJC7ZN", secret: demoCodes["6"] || generateCrockford(12) },
    7: { serial: "Y3S8B9648EN1GYA8NPNB", secret: demoCodes["7"] || generateCrockford(12) },
    8: { serial: "B8N2XJDCMN47KM60M55A", secret: demoCodes["8"] || generateCrockford(12) },
    9: { serial: "Y3HJ0SH82SMS3JNW2KXG", secret: demoCodes["9"] || generateCrockford(12) },
    10: { serial: "3VWXZ4BDNP3VKYDMZV6P", secret: demoCodes["10"] || generateCrockford(12) },
  };

  const distKey = process.env.SEPOLIA_PRIVATE_KEY_DISTRIBUTOR?.trim();
  let pharmacyWallet: any = null;
  if (distKey) {
    pharmacyWallet = new ethers.Wallet(distKey, ethers.provider);
    const pBal = await ethers.provider.getBalance(pharmacyAddress);
    if (pBal < ethers.parseEther("0.01")) {
      console.log(`Funding pharmacy wallet with 0.05 ETH for transactions...`);
      const fundTx = await deployer.sendTransaction({
        to: pharmacyAddress,
        value: ethers.parseEther("0.05"),
      });
      await fundTx.wait(1);
    }
  }

  // Helper to mint unit with off-chain hash and register seal
  async function seedUnit(
    unitId: number,
    level: number,
    metadata: string,
    quantity: number
  ) {
    const fixture = DEMO_FIXTURE_SECRETS[unitId];
    const serial = fixture ? fixture.serial : generateCrockford(20);
    const normalizedSerial = normalizeSerial(serial);
    const serialHash = ethers.keccak256(ethers.toUtf8Bytes(normalizedSerial));

    const sealSecret = fixture ? fixture.secret : generateCrockford(12);
    const verifier = computeSealVerifier(unitId, sealSecret, "v2", {
      chainId: 11155111,
      contractAddress,
      serialHash,
    });

    sealRecords[String(unitId)] = {
      unitId: String(unitId),
      verifier,
      scheme: 1,
      state: "SEALED",
      failedAttempts: 0,
      secretForTesting: sealSecret,
      serialForTesting: serial,
      serialHash,
    };

    console.log(`Minting Unit #${unitId}: ${metadata} (Qty: ${quantity})...`);
    const tx = await contract.createRootUnit(level, metadata, quantity, serialHash, defaultExpiry);
    await tx.wait(1);

    seededUnits.push({
      unitId,
      level,
      metadata,
      quantity,
      serial,
      sealSecret,
      verifier,
    });
    console.log(`  -> Minted Unit #${unitId} (Serial: ${serial})`);
  }

  // 1. Unit #1: Genesis item (Paracetamol 500mg, active in stock)
  await seedUnit(1, 4, "Paracetamol 500mg, 50 tablets", 50);

  // 2. Unit #2: Sold item (Amoxicillin 250mg, marked sold to demonstrate anti-replay)
  await seedUnit(2, 4, "Amoxicillin 250mg, 10 capsules", 10);
  const tx2Transfer = await contract.initiateTransfer(2, pharmacyAddress);
  await tx2Transfer.wait(1);
  if (pharmacyWallet) {
    const pharmacyContract = contract.connect(pharmacyWallet) as any;
    const tx2Accept = await pharmacyContract.acceptTransfer(2);
    await tx2Accept.wait(1);
    const tx2Sold = await pharmacyContract.markAsSold(2);
    await tx2Sold.wait(1);
    console.log("  -> Transferred, Accepted & Marked Unit #2 as SOLD by Pharmacy Dispenser (Anti-Replay / Double-Spend test)");
  }

  // 3-6. Units #3-#6: Pallet -> Case -> Box -> Pack
  await seedUnit(3, 0, "Demo Pallet Alpha", 1);
  await seedUnit(4, 1, "Demo Case 01", 1);
  await seedUnit(5, 2, "Demo Box 01", 1);
  await seedUnit(6, 3, "Demo Blister Pack 01", 1);

  // 7. Unit #7: Bulk item (Azithromycin 500mg, 100 units for fractional dispensing demo)
  await seedUnit(7, 4, "Azithromycin 500mg, 100 units", 100);

  // 8. Unit #8: Transferred to & accepted by dispensary wallet
  await seedUnit(8, 4, "Ibuprofen 400mg, 20 packs", 20);
  const tx8Transfer = await contract.initiateTransfer(8, pharmacyAddress);
  await tx8Transfer.wait(1);
  if (pharmacyWallet) {
    const pharmacyContract = contract.connect(pharmacyWallet) as any;
    const tx8Accept = await pharmacyContract.acceptTransfer(8);
    await tx8Accept.wait(1);
    console.log(`  -> Transferred & Accepted Unit #8 by Pharmacy: ${pharmacyAddress}`);
  }

  // 9. Unit #9: Cold-chain Insulin Glargine, in-transit pending delivery
  await seedUnit(9, 4, "Cold-Chain Insulin Glargine, 10 vials", 10);
  const tx9Transfer = await contract.initiateTransfer(9, pharmacyAddress);
  await tx9Transfer.wait(1);
  console.log(`  -> Initiated Transfer of Unit #9 to Pharmacy (Status: PendingTransfer)`);

  // 10. Unit #10: Contaminated / Rejected Shipment in Quarantine
  await seedUnit(10, 4, "Doxycycline 100mg, 30 capsules", 30);
  const tx10Transfer = await contract.initiateTransfer(10, pharmacyAddress);
  await tx10Transfer.wait(1);
  if (pharmacyWallet) {
    const pharmacyContract = contract.connect(pharmacyWallet) as any;
    const tx10Reject = await pharmacyContract.rejectTransfer(10);
    await tx10Reject.wait(1);
    console.log(`  -> Transfer of Unit #10 REJECTED by Pharmacy (Status: Rejected Quarantine)`);
  }

  // Step 6: Persist Tamper Seal Verifiers to local file storage & database
  const storagePaths = [
    path.resolve(__dirname, "../../frontend/.data/seals.json"),
    path.resolve(__dirname, "../../.data/seals.json"),
    "/tmp/.pharmatree-data/seals.json",
  ];

  for (const sPath of storagePaths) {
    try {
      await fs.mkdir(path.dirname(sPath), { recursive: true });
      await fs.writeFile(sPath, JSON.stringify(sealRecords, null, 2), "utf8");
      console.log(`✅ Saved seal records to: ${sPath}`);
    } catch (e: any) {
      console.warn(`Could not write seals to ${sPath}:`, e.message);
    }
  }

  // If Neon database is configured, insert seal records
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (dbUrl) {
    try {
      const { Pool } = await import("@neondatabase/serverless");
      const pool = new Pool({ connectionString: dbUrl });
      const client = await pool.connect();
      try {
        // Ensure columns exist
        await client.query(`
          CREATE TABLE IF NOT EXISTS seal_secrets (
            unit_id VARCHAR(64) PRIMARY KEY,
            contract_address VARCHAR(42) DEFAULT '',
            chain_id INTEGER DEFAULT 11155111,
            serial_hash VARCHAR(66) DEFAULT '',
            verifier VARCHAR(128) NOT NULL,
            scheme INTEGER NOT NULL DEFAULT 1,
            state VARCHAR(32) DEFAULT 'SEALED',
            failed_attempts INTEGER DEFAULT 0,
            locked_until TIMESTAMP WITH TIME ZONE,
            consumed_at TIMESTAMP WITH TIME ZONE
          );
          ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS chain_id INTEGER DEFAULT 11155111;
          ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) DEFAULT '';
          ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS serial_hash VARCHAR(66) DEFAULT '';
        `);

        for (const [uId, rec] of Object.entries(sealRecords)) {
          await client.query(
            `INSERT INTO seal_secrets (unit_id, contract_address, chain_id, serial_hash, verifier, scheme, state, failed_attempts)
             VALUES ($1, $2, 11155111, $3, $4, $5, $6, 0)
             ON CONFLICT (unit_id) DO UPDATE SET
               contract_address = EXCLUDED.contract_address,
               chain_id = EXCLUDED.chain_id,
               serial_hash = EXCLUDED.serial_hash,
               verifier = EXCLUDED.verifier,
               scheme = EXCLUDED.scheme;`,
            [uId, contractAddress.toLowerCase(), rec.serialHash || "", rec.verifier, rec.scheme, rec.state]
          );
        }
        console.log("✅ Seeded seal verifiers into Neon database.");
      } finally {
        client.release();
        await pool.end();
      }
    } catch (dbErr: any) {
      console.warn("Neon seal insert skipped:", dbErr.message);
    }
  }

  // Step 7: Update .env files
  console.log("\nUpdating configuration environment files...");
  const envPaths = [
    path.resolve(__dirname, "../.env"),
    path.resolve(__dirname, "../../frontend/.env.local"),
  ];

  for (const envPath of envPaths) {
    if (envPath.endsWith(".env.local")) {
      await replaceEnvValue(envPath, "NEXT_PUBLIC_PHARMA_TREE_CONTRACT", contractAddress);
      await replaceEnvValue(envPath, "NEXT_PUBLIC_TRUSTED_FORWARDER", forwarderAddress);
      if (deploymentReceipt?.blockNumber !== undefined) {
        await replaceEnvValue(
          envPath,
          "NEXT_PUBLIC_DEPLOYMENT_BLOCK",
          String(deploymentReceipt.blockNumber)
        );
      }
      await replaceEnvValue(envPath, "NEXT_PUBLIC_CHAIN_ID", "11155111");
    } else {
      await replaceEnvValue(envPath, "SEPOLIA_CONTRACT_ADDRESS", contractAddress);
      await replaceEnvValue(envPath, "TRUSTED_FORWARDER", forwarderAddress);
      await replaceEnvValue(envPath, "SEPOLIA_CHAIN_ID", "11155111");
      if (deploymentReceipt?.blockNumber !== undefined) {
        await replaceEnvValue(
          envPath,
          "SEPOLIA_DEPLOYMENT_BLOCK",
          String(deploymentReceipt.blockNumber)
        );
      }
      await replaceEnvValue(envPath, "SEPOLIA_QA_ADDRESS", qaAddress);
    }
  }

  // Step 8: Save deployment manifest
  const result = {
    network: "sepolia",
    chainId: 11155111,
    contracts: {
      PharmaTree: {
        address: contractAddress,
        deploymentBlock: deploymentReceipt?.blockNumber,
        deploymentTx: deploymentTx?.hash,
      },
      PharmaTreeForwarder: {
        address: forwarderAddress,
      },
    },
    deployer: deployerAddress,
    manufacturer: deployerAddress,
    pharmacy: pharmacyAddress,
    qaAuditor: qaAddress,
    relayer: "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72",
    seededUnitsCount: 10,
    legacyBareHashMaxUnitId: 14,
    deployedAt: new Date().toISOString(),
  };

  const deploymentJsonPaths = [
    path.resolve(__dirname, "../deployments/sepolia.json"),
    path.resolve(__dirname, "../../deployments/sepolia.json"),
    path.resolve(__dirname, "../../frontend/src/deployments/sepolia.json"),
  ];

  for (const p of deploymentJsonPaths) {
    try {
      await fs.mkdir(path.dirname(p), { recursive: true });
      await fs.writeFile(p, JSON.stringify(result, null, 2), "utf8");
      console.log(`✅ Saved deployment manifest to: ${p}`);
    } catch (dErr) {
      console.warn(`Could not save deployment manifest to ${p}:`, dErr);
    }
  }

  // Save seeded units verification secrets for automated tests
  const testSecretsPath = path.resolve(__dirname, "../deployments/sepolia-units.json");
  await fs.writeFile(testSecretsPath, JSON.stringify(seededUnits, null, 2), "utf8");
  console.log(`✅ Saved unit test secrets to: ${testSecretsPath}`);

  console.log("\n==================================================");
  console.log("🎉 SEPOLIA HARDENED DEPLOYMENT COMPLETE");
  console.log("==================================================");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error) => {
  console.error("Deployment failed:", error);
  process.exitCode = 1;
});
