import fs from "fs";
import path from "path";
import dns from "dns";
import { Pool as PgPool } from "pg";
import { Pool as NeonPool, neonConfig } from "@neondatabase/serverless";
import ws from "ws";

// Configure WebSocket for Neon in Node environments
neonConfig.webSocketConstructor = ws;

// Ensure DNS fallback to public resolvers (8.8.8.8, 1.1.1.1) when local system resolver fails
const originalLookup = dns.lookup;
const fallbackResolver = new dns.Resolver();
fallbackResolver.setServers(["8.8.8.8", "1.1.1.1"]);

(dns.lookup as any) = function (hostname: string, options: any, callback: any) {
  if (typeof options === "function") {
    callback = options;
    options = {};
  }
  originalLookup(hostname, options, (err, address, family) => {
    if (!err) return callback(null, address, family);
    fallbackResolver.resolve4(hostname, (resErr, addresses) => {
      if (resErr || !addresses || addresses.length === 0) return callback(err);
      if (options && options.all) {
        return callback(null, addresses.map((a) => ({ address: a, family: 4 })));
      }
      return callback(null, addresses[0], 4);
    });
  });
};

// Automatically load local environment variables if available
const envFiles = [".env", "vercel.env", "frontend/.env.local", "frontend/.env.vercel", "backend/.env"];
for (const envFile of envFiles) {
  const fullPath = path.resolve(process.cwd(), envFile);
  if (fs.existsSync(fullPath) && typeof process.loadEnvFile === "function") {
    try {
      process.loadEnvFile(fullPath);
    } catch {
      // ignore parse errors on fallback env files
    }
  }
}

export interface MigrationOptions {
  connectionString?: string;
  migrationsDir?: string;
  pool?: any;
  confirmHost?: boolean;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export function extractHostFromConnectionString(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^\[|\]$/g, "");
  } catch {
    const match = url.match(/@([^:/]+)/);
    return match ? match[1].replace(/^\[|\]$/g, "") : "unknown-host";
  }
}

export function isLocalDatabaseHost(host: string): boolean {
  const h = host.toLowerCase().trim().replace(/^\[|\]$/g, "");
  const LOCAL_HOSTS = new Set([
    "localhost",
    "127.0.0.1",
    "::1",
    "0.0.0.0",
    "postgres",
    "test-postgres",
  ]);
  if (LOCAL_HOSTS.has(h)) return true;
  if (h.endsWith(".local") || h.endsWith(".internal")) return true;
  return false;
}

export function getDatabasePool(connectionString: string): PgPool | NeonPool {
  if (connectionString.includes("neon.tech")) {
    return new NeonPool({ connectionString });
  }
  const isSsl = connectionString.includes("sslmode=require") || connectionString.includes("ssl=true");
  return new PgPool({
    connectionString,
    ssl: isSsl ? { rejectUnauthorized: false } : undefined,
  });
}

export async function runMigrations(options: MigrationOptions = {}): Promise<MigrationResult> {
  const connectionString = options.connectionString || process.env.DATABASE_URL;
  if (!options.pool && !connectionString) {
    throw new Error("[db:migrate] DATABASE_URL environment variable is required.");
  }

  const targetHost = connectionString
    ? extractHostFromConnectionString(connectionString)
    : "in-memory-pool";
  const isLocal = isLocalDatabaseHost(targetHost);

  console.log(`[MIGRATE] Target database host: ${targetHost}`);

  const hasConfirmFlag = Boolean(
    options.confirmHost ||
    process.argv.includes("--confirm-host") ||
    process.env.CONFIRM_MIGRATE_HOST === "true"
  );

  if (!isLocal && !hasConfirmFlag && connectionString) {
    const errMessage =
      `[db:migrate] Refusing to run migrations on non-local database host '${targetHost}'. ` +
      `Pass '--confirm-host' flag to proceed.`;
    console.error(errMessage);
    throw new Error(errMessage);
  }

  const migrationsDir = options.migrationsDir || path.resolve(__dirname, "migrations");
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`[db:migrate] Migrations directory not found at: ${migrationsDir}`);
  }

  const createdInternally = !options.pool;
  const pool = options.pool || getDatabasePool(connectionString!);
  const client = await pool.connect();

  const result: MigrationResult = {
    applied: [],
    skipped: [],
  };

  try {
    // 1. Ensure schema_migrations table exists
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id SERIAL PRIMARY KEY,
        name VARCHAR(255) UNIQUE NOT NULL,
        applied_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );
    `);

    // 2. Query already applied migrations
    const res = await client.query("SELECT name FROM schema_migrations;");
    const rows = (res.rows || []) as Array<{ name: string }>;
    const appliedSet = new Set(rows.map((r) => r.name));

    // 3. Read and sort migration files alphanumerically
    const files = fs
      .readdirSync(migrationsDir)
      .filter((f) => f.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

    console.log(`[db:migrate] Found ${files.length} migration file(s) in ${migrationsDir}`);

    // 4. Apply pending migrations sequentially in transactions
    for (const file of files) {
      if (appliedSet.has(file)) {
        console.log(`[db:migrate] - ${file}: already applied (skipped)`);
        result.skipped.push(file);
        continue;
      }

      console.log(`[db:migrate] -> Applying migration: ${file}...`);
      const filePath = path.join(migrationsDir, file);
      const sql = fs.readFileSync(filePath, "utf-8");

      try {
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        console.log(`[db:migrate] [OK] Successfully applied: ${file}`);
        result.applied.push(file);
      } catch (err) {
        await client.query("ROLLBACK");
        console.error(`[db:migrate] [FAIL] Migration ${file} failed:`, err);
        throw err;
      }
    }

    console.log(
      `[db:migrate] Finished. Applied: ${result.applied.length}, Skipped: ${result.skipped.length}`
    );
    return result;
  } finally {
    if (client.release) {
      client.release();
    }
    if (createdInternally && pool.end) {
      await pool.end();
    }
  }
}

// CLI entry point
if (require.main === module || (process.argv[1] && process.argv[1].endsWith("migrate.ts"))) {
  const confirmHost = process.argv.includes("--confirm-host");
  runMigrations({ confirmHost })
    .then((res) => {
      console.log(`[db:migrate] Complete. Total migrations tracked: ${res.applied.length + res.skipped.length}`);
      process.exit(0);
    })
    .catch((err) => {
      console.error("[db:migrate] Migration process failed:", err.message || err);
      process.exit(1);
    });
}
