import fs from "fs";
import path from "path";
import dotenv from "dotenv";
import { Pool } from "@neondatabase/serverless";

dotenv.config({ path: path.resolve(__dirname, "../../frontend/.env.local") });
dotenv.config({ path: path.resolve(__dirname, "../../.env") });
dotenv.config();

const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;

async function main() {
  const args = process.argv.slice(2);
  const isConfirm = args.includes("--confirm");
  const forceRealData = args.includes("--force-real-data");

  console.log("============================================================");
  console.log("  PharmaTree Incident Forensic Data Purge Utility (Step 1.1)");
  console.log("============================================================");
  console.log(`Mode: ${isConfirm ? "🔴 LIVE EXECUTION (--confirm)" : "🟡 DRY RUN (simulation)"}`);

  if (!DATABASE_URL) {
    console.log("ℹ️  No DATABASE_URL or POSTGRES_URL found in environment.");
    console.log("   Local file/in-memory storage used in this environment; skipping database purge.");
    return;
  }

  const pool = new Pool({ connectionString: DATABASE_URL });

  try {
    // 1. Check if incidents table exists
    const tableCheck = await pool.query(`
      SELECT EXISTS (
        SELECT FROM information_schema.tables 
        WHERE table_schema = 'public' AND table_name = 'incidents'
      );
    `);

    if (!tableCheck.rows[0].exists) {
      console.log("ℹ️  Table 'incidents' does not exist in target database. Nothing to purge.");
      return;
    }

    // 2. Count total rows
    const totalRes = await pool.query(`SELECT count(*)::int AS total FROM incidents;`);
    const totalCount = totalRes.rows[0]?.total || 0;
    console.log(`📊 Total incidents recorded: ${totalCount}`);

    if (totalCount === 0) {
      console.log("✅ Zero incidents found. Database is completely clean.");
      return;
    }

    // 3. Check for real tenant data (guardrail against unintentional deletion of production tenant data)
    const tenantCheck = await pool.query(`
      SELECT count(*)::int AS count 
      FROM incidents 
      WHERE tenant_id IS NOT NULL 
        AND tenant_id NOT IN ('tenant-demo', 'test-tenant', 'tenant-hospital-alpha', 'tenant-clinic-beta');
    `);
    const realTenantCount = tenantCheck.rows[0]?.count || 0;

    if (realTenantCount > 0 && !forceRealData) {
      console.error(
        `🚨 ABORT: Found ${realTenantCount} incidents belonging to production tenants. ` +
        `Pass --force-real-data if you explicitly intend to purge real production records.`
      );
      process.exit(1);
    }

    // 4. Count rows with sensitive fields (latitude, longitude, notes)
    const sensitiveRes = await pool.query(`
      SELECT count(*)::int AS count 
      FROM incidents 
      WHERE latitude IS NOT NULL OR longitude IS NOT NULL OR notes IS NOT NULL;
    `);
    const sensitiveCount = sensitiveRes.rows[0]?.count || 0;
    console.log(`🔒 Incidents containing non-null latitude, longitude, or notes: ${sensitiveCount}`);

    // 5. Always export existing incidents outside the repo before any purge
    const timestamp = Date.now();
    const backupDir = path.join("/tmp", "pharmatree-incident-backups");
    if (!fs.existsSync(backupDir)) {
      fs.mkdirSync(backupDir, { recursive: true });
    }
    const backupPath = path.join(backupDir, `incidents-backup-${timestamp}.json`);

    const fullExport = await pool.query(`SELECT * FROM incidents ORDER BY created_at DESC;`);
    fs.writeFileSync(backupPath, JSON.stringify(fullExport.rows, null, 2), "utf8");
    console.log(`💾 Secure forensic backup written outside repository: ${backupPath}`);

    if (!isConfirm) {
      console.log("\n🟡 Dry-run complete. No rows modified.");
      console.log("   To execute the atomic purge, run with '--confirm'.");
      return;
    }

    // 6. Execute atomic purge inside a single transaction
    console.log("\n⚡ Executing atomic purge within transaction...");
    const client = await pool.connect();
    try {
      await client.query("BEGIN;");
      const updateRes = await client.query(`
        UPDATE incidents 
        SET latitude = NULL, 
            longitude = NULL, 
            notes = NULL
        WHERE latitude IS NOT NULL OR longitude IS NOT NULL OR notes IS NOT NULL;
      `);
      await client.query("COMMIT;");
      console.log(`✅ ATOMIC PURGE SUCCESSFUL: Sanitized ${updateRes.rowCount} rows.`);
    } catch (txErr) {
      await client.query("ROLLBACK;");
      throw txErr;
    } finally {
      client.release();
    }

    // 7. Verify post-condition
    const verifyRes = await pool.query(`
      SELECT count(*)::int AS count 
      FROM incidents 
      WHERE latitude IS NOT NULL OR longitude IS NOT NULL OR notes IS NOT NULL;
    `);
    const remainingSensitive = verifyRes.rows[0]?.count || 0;
    console.log(`🔍 Verification count (remaining sensitive rows): ${remainingSensitive}`);
    if (remainingSensitive === 0) {
      console.log("🛡️ VERIFIED: Zero forensic coordinates or notes remain in the database.");
    } else {
      console.error(`❌ VERIFICATION FAILED: ${remainingSensitive} rows still contain sensitive data.`);
      process.exit(1);
    }
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Purge script failed:", err);
  process.exit(1);
});
