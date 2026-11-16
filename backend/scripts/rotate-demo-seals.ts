import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const DEFAULT_PEPPER = "pharmatree-tamper-seal-pepper-sepolia-v1";
const DEFAULT_CHAIN_ID = "11155111";
const DEFAULT_CONTRACT = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";

function generateCrockford(length = 12): string {
  const bytes = crypto.randomBytes(length);
  let result = "";
  for (let i = 0; i < length; i++) {
    result += CROCKFORD_ALPHABET[bytes[i] % 32];
  }
  return result;
}

export function rotateDemoSeals() {
  const pepper = process.env.SEAL_PEPPER || DEFAULT_PEPPER;
  const chainId = process.env.NEXT_PUBLIC_CHAIN_ID || DEFAULT_CHAIN_ID;
  const contract = (
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT ||
    process.env.SEPOLIA_CONTRACT_ADDRESS ||
    DEFAULT_CONTRACT
  ).toLowerCase();

  const fixturePath = path.resolve(__dirname, "../../frontend/test/fixtures/demo-fixtures.json");
  const sepoliaUnitsPath = path.resolve(__dirname, "../../frontend/test/fixtures/sepolia-units.json");

  const demoFixtures = JSON.parse(fs.readFileSync(fixturePath, "utf-8"));

  const newCodes: Record<string, string> = {};
  const updatedVerifiers: any[] = [];

  for (const item of demoFixtures) {
    const unitId = Number(item.unitId);
    const secret = generateCrockford(12);
    newCodes[String(unitId)] = secret;

    const rawSerial = item.serial.trim().toUpperCase().replace(/[\s-]/g, "");
    const serialHash = ethersKeccak256Utf8(rawSerial);

    const payload = `${chainId}:${contract}:${unitId}:${serialHash.toLowerCase()}:${secret}`;
    const hmac = crypto.createHmac("sha256", pepper).update(payload).digest("hex");
    const verifier = `v2:${hmac}`;

    updatedVerifiers.push({
      unitId,
      verifier,
      scheme: 1,
      state: "SEALED",
      failedAttempts: 0,
      serial: item.serial,
      serialHash,
    });
  }

  return { newCodes, updatedVerifiers };
}

function ethersKeccak256Utf8(text: string): string {
  // Pure JS keccak256 hash
  const { ethers } = require("ethers");
  return ethers.keccak256(ethers.toUtf8Bytes(text));
}

async function main() {
  const { newCodes, updatedVerifiers } = rotateDemoSeals();

  console.log("=================================================");
  console.log("ROTATED DEMO SEAL SECRETS (CSPRNG Unbiased):");
  console.log("=================================================");
  console.log(JSON.stringify(newCodes, null, 2));

  console.log("\n=================================================");
  console.log("ENV VAR FOR VERCEL / .env.local:");
  console.log("=================================================");
  console.log(`DEMO_SEAL_CODES='${JSON.stringify(newCodes)}'`);

  // Write updated verifiers to frontend/test/fixtures/sepolia-units.json
  const sepoliaUnitsPath = path.resolve(__dirname, "../../frontend/test/fixtures/sepolia-units.json");
  fs.writeFileSync(sepoliaUnitsPath, JSON.stringify(updatedVerifiers, null, 2) + "\n", "utf-8");
  console.log(`\n✅ Updated ${sepoliaUnitsPath} with new rotated verifiers (zero secrets).`);

  // If DATABASE_URL is set, seed into Neon PostgreSQL
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (dbUrl) {
    console.log("\nSeeding rotated verifiers to Neon PostgreSQL...");
    const { Pool, neonConfig } = await import("@neondatabase/serverless");
    const ws: any = await import("ws");
    neonConfig.webSocketConstructor = ws.default || ws;
    const pool = new Pool({ connectionString: dbUrl });
    const client = await pool.connect();
    try {
      const contract = (
        process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT ||
        process.env.SEPOLIA_CONTRACT_ADDRESS ||
        DEFAULT_CONTRACT
      ).toLowerCase();
      for (const u of updatedVerifiers) {
        await client.query(
          `INSERT INTO seal_secrets (unit_id, contract_address, verifier, scheme, state, failed_attempts)
           VALUES ($1, $2, $3, 1, 'SEALED', 0)
           ON CONFLICT (unit_id) DO UPDATE SET
             contract_address = EXCLUDED.contract_address,
             verifier = EXCLUDED.verifier,
             scheme = EXCLUDED.scheme;`,
          [String(u.unitId), contract, u.verifier]
        );
      }
      console.log("✅ Seeded all rotated verifiers into Neon database.");
    } finally {
      client.release();
      await pool.end();
    }
  } else {
    console.log("\nℹ️ DATABASE_URL not set; skipping live DB upsert. Local and Vercel will rely on DEMO_SEAL_CODES env + fallback verifiers.");
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error("Rotation failed:", err);
    process.exit(1);
  });
}
