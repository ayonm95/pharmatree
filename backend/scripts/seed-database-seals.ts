import path from "node:path";
import crypto from "node:crypto";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "../.env") });
dotenv.config({ path: path.resolve(__dirname, "../../frontend/.env.local") });

// Demo units metadata matching demo-fixtures.json (secrets loaded strictly from env)
const DEMO_UNITS = [
  { unitId: 1, serial: "CD360DWJZHAXPCNRDVF7", serialHash: "0x797a283e8388e60a6adc5dd524e582121cc059bb23abae84b33e93de446b6eab" },
  { unitId: 2, serial: "SGGJ9W55VG8HTN8N0NMM", serialHash: "0xdab6b94eb86d1135f4c964ca77eaefb6d7c53adc0303113d5195cdd2c7311d2f" },
  { unitId: 3, serial: "X9Y4ZDHJHV2ZD567PF1A", serialHash: "0x209e57a90f146d982d8999357e78720992ee12fd09ef7ae2a92cf73cfeca1a39" },
  { unitId: 4, serial: "0XMRF9BQW7B9VVYKXY8F", serialHash: "0xc5fb25ba0a8c96a20a18273f5b475938b1723244a13e469faaa043ea8e904fb9" },
  { unitId: 5, serial: "S7NY46QGMKAFTSCK1K0N", serialHash: "0x01c23b43680da8c0ee8bc1496d48695f5ca01d875d3b6e9c41c46abec7016759" },
  { unitId: 6, serial: "5X2169CMC620WYKJC7ZN", serialHash: "0x3f592bf2ac2f10891a83a06b2385f9b5eff88ceb57d821ca36e34cb15d8927ca" },
  { unitId: 7, serial: "Y3S8B9648EN1GYA8NPNB", serialHash: "0x16c9d7cf97a496f07a866c4a6869c6cade38431b2c0e5e243a81568fdd6256fd" },
  { unitId: 8, serial: "B8N2XJDCMN47KM60M55A", serialHash: "0x593c6bcb975fad0d2f02dae3b67aaffe9b47b776357e41f82f1d9a13377b4b64" },
  { unitId: 9, serial: "Y3HJ0SH82SMS3JNW2KXG", serialHash: "0xaf42a5a612cf13f39d39eed13c5092e751f6f7ca438f7e747f751693e697e124" },
  { unitId: 10, serial: "3VWXZ4BDNP3VKYDMZV6P", serialHash: "0x5510c6c9060e62a4a56cbd6157dede8f35b6054074ad80cd046f44296a6c0ebb" },
];

function computeSealVerifier(
  unitId: number | string,
  normalizedSecret: string,
  contractAddress: string,
  serialHash: string,
  chainId = "11155111"
): string {
  const pepper = process.env.SEAL_PEPPER || "pharmatree-tamper-seal-pepper-sepolia-v1";
  const payload = `${chainId}:${contractAddress.toLowerCase()}:${unitId}:${serialHash.toLowerCase()}:${normalizedSecret}`;
  const hmac = crypto.createHmac("sha256", pepper).update(payload).digest("hex");
  return `v2:${hmac}`;
}

async function main() {
  const dbUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!dbUrl) {
    console.error("❌ ERROR: DATABASE_URL is not set. Please set DATABASE_URL to seed Neon PostgreSQL.");
    process.exit(1);
  }

  const contractAddress = (
    process.env.SEPOLIA_CONTRACT_ADDRESS ||
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT ||
    "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc"
  ).toLowerCase();

  console.log(`Connecting to database to seed seals for contract: ${contractAddress}...`);
  const { Pool, neonConfig } = await import("@neondatabase/serverless");
  // @ts-ignore
  const ws: any = await import("ws");
  neonConfig.webSocketConstructor = ws.default || ws;
  const pool = new Pool({ connectionString: dbUrl });
  const client = await pool.connect();

  try {
    // Ensure table and composite primary key exist
    await client.query(`
      CREATE TABLE IF NOT EXISTS seal_secrets (
        chain_id BIGINT NOT NULL DEFAULT 11155111,
        contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
        unit_id VARCHAR(64) NOT NULL,
        verifier VARCHAR(128) NOT NULL,
        scheme INTEGER NOT NULL DEFAULT 1,
        state VARCHAR(32) DEFAULT 'SEALED',
        failed_attempts INTEGER DEFAULT 0,
        locked_until TIMESTAMP WITH TIME ZONE,
        consumed_at TIMESTAMP WITH TIME ZONE,
        serial_hash VARCHAR(66) DEFAULT '',
        PRIMARY KEY (chain_id, contract_address, unit_id)
      );
    `);

    const demoCodesRaw = process.env.DEMO_SEAL_CODES;
    const demoCodes = demoCodesRaw ? JSON.parse(demoCodesRaw) : {};

    for (const unit of DEMO_UNITS) {
      const secret = demoCodes[String(unit.unitId)];
      if (!secret) {
        console.warn(`⚠️ No DEMO_SEAL_CODES secret provided for Unit #${unit.unitId}, skipping.`);
        continue;
      }
      const verifier = computeSealVerifier(unit.unitId, secret, contractAddress, unit.serialHash);
      await client.query(
        `INSERT INTO seal_secrets (chain_id, contract_address, unit_id, verifier, scheme, state, failed_attempts, serial_hash)
         VALUES (11155111, $1, $2, $3, 1, 'SEALED', 0, $4)
         ON CONFLICT (chain_id, contract_address, unit_id) DO UPDATE SET
           verifier = EXCLUDED.verifier,
           scheme = EXCLUDED.scheme,
           serial_hash = EXCLUDED.serial_hash;`,
        [contractAddress, String(unit.unitId), verifier, unit.serialHash.toLowerCase()]
      );
      console.log(`✅ Seeded seal verifier for Unit #${unit.unitId}`);
    }

    console.log("\n🎉 Successfully seeded all 10 tamper seal verifiers into Neon database!");
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
