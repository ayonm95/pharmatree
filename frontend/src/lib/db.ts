import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Pool } from "@neondatabase/serverless";
import sepoliaUnits from "../fixtures/sepolia-units.json";

export class DurableStoreUnavailable extends Error {
  readonly code = "STORE_UNAVAILABLE";
  constructor(message = "Durable backing store is unavailable. Operations are halted to prevent security state divergence.") {
    super(message);
    this.name = "DurableStoreUnavailable";
  }
}

// Try loading neon serverless driver if DATABASE_URL is set
export let neonPool: Pool | null = null;
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;

if (DATABASE_URL) {
  try {
    neonPool = new Pool({
      connectionString: DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 10000,
    });
  } catch (err) {
    console.warn("[Database] Neon driver initialization failed:", err);
    if (process.env.NODE_ENV === "production") {
      throw new DurableStoreUnavailable("Failed to initialize Neon connection pool in production.");
    }
  }
}

export function setMockNeonPool(mock: Pool | null): void {
  neonPool = mock;
}

export interface DbIncidentReport {
  incidentId: string;
  unitId: string;
  rawPayload: string;
  tierFailed: number;
  reason: string;
  message: string;
  vendorAddress?: string;
  terminalId?: string;
  coordinates?: { latitude: number; longitude: number };
  notes?: string;
  status: "QUARANTINED" | "RESOLVED" | "UNDER_REVIEW";
  timestamp: number;
  isoDate: string;
  tenantId?: string;
}

// In-memory cache structures to guarantee non-throwing zero-fail operation on read-only serverless runtimes
const inMemoryScans: Record<string, any> = {};
const inMemoryDailyScanDedup: Record<string, boolean> = {};
const inMemoryIncidents: DbIncidentReport[] = [];
const inMemoryUnits: Record<string, DbUnitRecord> = {};
const inMemoryUnitEvents: DbUnitEvent[] = [];
const inMemoryIndexerState: Record<string, any> = {};
const inMemorySeals: Record<string, DbSealRecord> = {};
const inMemorySales: Record<string, DbSaleRecord> = {};

/**
 * Reset in-memory incidents and clear disk cache (useful for testing & isolation)
 */
export function resetInMemoryIncidents(): void {
  inMemoryIncidents.length = 0;
  try {
    const dataDir = ensureDataDir();
    const filePath = path.join(dataDir, "incidents.json");
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Non-blocking in read-only / serverless environments
  }
}

// Pre-seed demo unit seals from static fixture for zero-fail serverless operation
try {
  if (Array.isArray(sepoliaUnits)) {
    const contract = (process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc").toLowerCase();
    const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
    for (const u of sepoliaUnits) {
      if (u && u.unitId && u.verifier) {
        const idStr = String(u.unitId);
        const record: DbSealRecord = {
          unitId: idStr,
          verifier: u.verifier,
          scheme: 1,
          state: "SEALED",
          failedAttempts: 0,
          contractAddress: contract,
          chainId,
          serialHash: u.serialHash,
        };
        inMemorySeals[idStr] = record;
        inMemorySeals[`${chainId}:${contract}:${idStr}`] = record;
      }
    }
  }
} catch {
  // Static fixture load fallback non-blocking
}

export interface DbSaleRecord {
  idempotencyKey: string;
  unitId: number;
  quantity: number;
  status: "PENDING" | "SUBMITTED" | "MINED" | "FAILED";
  chainId?: number;
  contractAddress?: string;
  tenantId?: string;
  payloadHash?: string;
  leaseExpiresAt?: number;
  relayerNonce?: number;
  txHash?: string;
  responsePayload?: any;
  errorMessage?: string;
  createdAt: number;
  updatedAt?: number;
}

/**
 * Determine a safe, writable directory.
 * On serverless platforms (Vercel, AWS Lambda, Netlify), process.cwd() is read-only.
 * /tmp is the only guaranteed writable directory in serverless containers.
 */
function getWritableDataDir(): string {
  if (
    process.env.VERCEL ||
    process.env.AWS_LAMBDA_FUNCTION_NAME ||
    process.cwd().startsWith("/var/task")
  ) {
    return path.join("/tmp", ".pharmatree-data");
  }
  return path.join(process.cwd(), ".data");
}

let cachedDataDir: string | null = null;

function ensureDataDir(): string {
  if (cachedDataDir) {
    try {
      if (!fs.existsSync(cachedDataDir)) {
        fs.mkdirSync(cachedDataDir, { recursive: true });
      }
      return cachedDataDir;
    } catch {
      // Re-detect below
    }
  }

  const primary = getWritableDataDir();
  try {
    if (!fs.existsSync(primary)) {
      fs.mkdirSync(primary, { recursive: true });
    }
    cachedDataDir = primary;
    return primary;
  } catch {
    // If primary failed (e.g. process.cwd() is read-only in production), fallback to /tmp
    try {
      const tmpDir = path.join("/tmp", ".pharmatree-data");
      if (!fs.existsSync(tmpDir)) {
        fs.mkdirSync(tmpDir, { recursive: true });
      }
      cachedDataDir = tmpDir;
      return tmpDir;
    } catch {
      cachedDataDir = primary;
      return primary;
    }
  }
}

function safeReadJson<T>(filename: string, fallback: T): T {
  try {
    const dir = ensureDataDir();
    const filePath = path.join(dir, filename);
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, "utf-8");
      return JSON.parse(raw);
    }
  } catch {
    // Non-fatal read error; return fallback
  }
  return fallback;
}

function safeWriteJson(filename: string, data: any): void {
  try {
    const dir = ensureDataDir();
    const filePath = path.join(dir, filename);
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), "utf-8");
  } catch (err) {
    // Non-fatal write failure (e.g. read-only filesystem); in-memory cache still holds state
    console.warn(`[Database] safeWriteJson notice for ${filename} (falling back to memory):`, err);
  }
}

export interface DbScanRecord {
  unitId: string;
  scanCount: number;
  firstScanTime: number; // Unix timestamp in seconds
  lastScanTime: number;
  isFirstScan: boolean;
}

export interface DbIncidentReport {
  incidentId: string;
  unitId: string;
  rawPayload: string;
  tierFailed: number;
  reason: string;
  message: string;
  vendorAddress?: string;
  terminalId?: string;
  coordinates?: { latitude: number; longitude: number };
  notes?: string;
  status: "QUARANTINED" | "RESOLVED" | "UNDER_REVIEW";
  timestamp: number;
  isoDate: string;
}

// Initialize tables if connected to PostgreSQL
let schemaInitialized = false;
export async function initDbSchema(): Promise<void> {
  if (!neonPool || schemaInitialized) return;
  try {
    await neonPool.query(`
      CREATE TABLE IF NOT EXISTS scans (
        unit_id VARCHAR(64) PRIMARY KEY,
        scan_count INTEGER NOT NULL DEFAULT 1,
        first_scanned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        last_scanned_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        source VARCHAR(64) DEFAULT 'web',
        ip_hash VARCHAR(64)
      );

      CREATE TABLE IF NOT EXISTS incidents (
        incident_id VARCHAR(64) PRIMARY KEY,
        unit_id VARCHAR(64) NOT NULL,
        raw_payload TEXT,
        tier_failed INTEGER NOT NULL,
        reason VARCHAR(64) NOT NULL,
        message TEXT,
        vendor_address VARCHAR(42),
        terminal_id VARCHAR(64),
        latitude NUMERIC(9,6),
        longitude NUMERIC(9,6),
        notes TEXT,
        status VARCHAR(32) DEFAULT 'QUARANTINED',
        created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
        tenant_id VARCHAR(64) DEFAULT 'tenant-demo'
      );

      ALTER TABLE incidents ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(64) DEFAULT 'tenant-demo';
      CREATE INDEX IF NOT EXISTS idx_incidents_tenant_created ON incidents (tenant_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS seal_secrets (
        chain_id BIGINT NOT NULL DEFAULT 11155111,
        contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
        unit_id VARCHAR(64) NOT NULL,
        serial_hash VARCHAR(66) DEFAULT '',
        verifier VARCHAR(128) NOT NULL,
        scheme INTEGER NOT NULL DEFAULT 1,
        state VARCHAR(32) DEFAULT 'SEALED',
        failed_attempts INTEGER DEFAULT 0,
        locked_until TIMESTAMP WITH TIME ZONE,
        consumed_at TIMESTAMP WITH TIME ZONE,
        PRIMARY KEY (chain_id, contract_address, unit_id)
      );

      ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS chain_id BIGINT NOT NULL DEFAULT 11155111;
      ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc';
      ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS serial_hash VARCHAR(66) DEFAULT '';

      UPDATE seal_secrets SET chain_id = 11155111 WHERE chain_id IS NULL;
      UPDATE seal_secrets SET contract_address = '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc' WHERE contract_address IS NULL OR contract_address = '';

      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1
          FROM information_schema.table_constraints tc
          JOIN information_schema.key_column_usage kcu
            ON tc.constraint_name = kcu.constraint_name
            AND tc.table_schema = kcu.table_schema
          WHERE tc.table_name = 'seal_secrets'
            AND tc.constraint_type = 'PRIMARY KEY'
          GROUP BY tc.constraint_name
          HAVING count(*) = 1 AND max(kcu.column_name) = 'unit_id'
        ) THEN
          ALTER TABLE seal_secrets DROP CONSTRAINT IF EXISTS seal_secrets_pkey;
          ALTER TABLE seal_secrets ALTER COLUMN chain_id SET NOT NULL;
          ALTER TABLE seal_secrets ALTER COLUMN contract_address SET NOT NULL;
          ALTER TABLE seal_secrets ALTER COLUMN unit_id SET NOT NULL;
          ALTER TABLE seal_secrets ADD CONSTRAINT seal_secrets_pkey PRIMARY KEY (chain_id, contract_address, unit_id);
        END IF;
      END $$;

      CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_unit ON seal_secrets (chain_id, contract_address, unit_id);
      CREATE INDEX IF NOT EXISTS idx_seals_chain_contract_serial ON seal_secrets (chain_id, contract_address, serial_hash);

      CREATE TABLE IF NOT EXISTS units (
        unit_id VARCHAR(64) PRIMARY KEY,
        contract_address VARCHAR(42) DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345',
        parent_id VARCHAR(64),
        root_id VARCHAR(64),
        level INTEGER,
        manufacturer VARCHAR(42),
        current_owner VARCHAR(42),
        pending_receiver VARCHAR(42),
        status INTEGER,
        quantity NUMERIC,
        metadata TEXT,
        gtin VARCHAR(14),
        lot VARCHAR(32),
        serial VARCHAR(32),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS unit_events (
        id SERIAL PRIMARY KEY,
        unit_id VARCHAR(64) NOT NULL,
        contract_address VARCHAR(42) DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345',
        event_name VARCHAR(64) NOT NULL,
        from_address VARCHAR(42),
        to_address VARCHAR(42),
        block_number BIGINT NOT NULL,
        tx_hash VARCHAR(66) NOT NULL,
        timestamp TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS indexer_state (
        key VARCHAR(128) PRIMARY KEY,
        value VARCHAR(256) NOT NULL,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS client_seal_locks (
        lock_key VARCHAR(128) PRIMARY KEY,
        failed_attempts INTEGER NOT NULL DEFAULT 1,
        locked_until TIMESTAMP WITH TIME ZONE,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS seal_attempts (
        chain_id BIGINT NOT NULL,
        contract_address VARCHAR(42) NOT NULL,
        unit_id VARCHAR(64) NOT NULL,
        client_hash VARCHAR(64) NOT NULL,
        failed INTEGER NOT NULL DEFAULT 1,
        locked_until TIMESTAMP WITH TIME ZONE,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (chain_id, contract_address, unit_id, client_hash)
      );
      CREATE INDEX IF NOT EXISTS idx_seal_attempts_lookup ON seal_attempts (chain_id, contract_address, unit_id, client_hash);

      CREATE TABLE IF NOT EXISTS vendor_daily_quotas (
        quota_key VARCHAR(128) PRIMARY KEY,
        vendor_address VARCHAR(42) NOT NULL,
        tx_count INTEGER NOT NULL DEFAULT 1,
        day_date DATE NOT NULL DEFAULT CURRENT_DATE,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS tenant_daily_quotas (
        quota_key VARCHAR(128) PRIMARY KEY,
        tenant_id VARCHAR(64) NOT NULL,
        tx_count INTEGER NOT NULL DEFAULT 1,
        day_date DATE NOT NULL DEFAULT CURRENT_DATE,
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS tenants (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        api_key_hash VARCHAR(64) NOT NULL,
        tier VARCHAR(32) NOT NULL DEFAULT 'starter',
        daily_quota INTEGER NOT NULL DEFAULT 100,
        allowed_vendors TEXT[] DEFAULT ARRAY['*']::TEXT[],
        status VARCHAR(32) NOT NULL DEFAULT 'active',
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS used_reset_nonces (
        chain_id BIGINT NOT NULL DEFAULT 11155111,
        contract_address VARCHAR(42) NOT NULL DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345',
        nonce VARCHAR(128) NOT NULL,
        unit_id VARCHAR(64) NOT NULL,
        consumed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        PRIMARY KEY (chain_id, contract_address, nonce)
      );

      CREATE TABLE IF NOT EXISTS scan_logs (
        unit_id VARCHAR(64) NOT NULL,
        ip_hash VARCHAR(64) NOT NULL,
        scan_date DATE DEFAULT CURRENT_DATE,
        PRIMARY KEY (unit_id, ip_hash, scan_date)
      );

      CREATE TABLE IF NOT EXISTS sales (
        id BIGSERIAL PRIMARY KEY,
        idempotency_key VARCHAR(128) UNIQUE NOT NULL,
        unit_id VARCHAR(64) NOT NULL,
        quantity INTEGER NOT NULL DEFAULT 1,
        tx_hash VARCHAR(128),
        status VARCHAR(32) NOT NULL,
        chain_id BIGINT NOT NULL DEFAULT 11155111,
        contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc',
        tenant_id VARCHAR(64) NOT NULL DEFAULT 'default',
        payload_hash VARCHAR(64) NOT NULL DEFAULT '',
        lease_expires_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW() + INTERVAL '90 seconds',
        relayer_nonce BIGINT,
        response_payload JSONB,
        error_message TEXT,
        created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
        updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
      );

      -- Ensure sales columns and concurrency indexes exist on existing deployments
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS chain_id BIGINT NOT NULL DEFAULT 11155111;
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) NOT NULL DEFAULT '0x3f8e34b3d371253b47704bf1e1938a8dc01007cc';
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS tenant_id VARCHAR(64) NOT NULL DEFAULT 'default';
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS payload_hash VARCHAR(64) NOT NULL DEFAULT '';
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW() + INTERVAL '90 seconds';
      ALTER TABLE sales ADD COLUMN IF NOT EXISTS relayer_nonce BIGINT;

      CREATE UNIQUE INDEX IF NOT EXISTS one_inflight_sale_per_unit 
      ON sales (chain_id, contract_address, unit_id) 
      WHERE status IN ('PENDING', 'SUBMITTED');

      -- Ensure multi-contract scoping columns exist on existing deployments
      ALTER TABLE units ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345';
      ALTER TABLE unit_events ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345';
      ALTER TABLE seal_secrets ADD COLUMN IF NOT EXISTS contract_address VARCHAR(42) DEFAULT '0xa51fe74519ffdd2f167e74780be7aad155eef345';
    `);
    schemaInitialized = true;
  } catch (err) {
    console.error("[Database] Schema initialization failed:", err);
  }
}

/**
 * Hash client IP with an HMAC server secret to protect user privacy
 */
export function hashClientIp(ip: string): string {
  const secret = process.env.CLIENT_IP_SECRET || process.env.SEAL_PEPPER || "pharmatree-client-salt-v1";
  return crypto.createHmac("sha256", secret).update(ip).digest("hex").slice(0, 32);
}

/**
 * Record a scan atomically using Postgres UPSERT or fallback to local disk/memory.
 * Deduplicates scans per (unit, ipHash, day) so repeat page loads or crawler hits do not inflate scan count.
 */
export async function recordScanAtomic(
  unitId: string,
  ip = "127.0.0.1",
  source = "scanner"
): Promise<DbScanRecord> {
  const ipHash = hashClientIp(ip);
  const nowSec = Math.floor(Date.now() / 1000);
  const dayKey = `${unitId}:${ipHash}:${new Date().toISOString().slice(0, 10)}`;

  if (neonPool) {
    await initDbSchema();
    try {
      // 1. Deduplicate per (unit, ip_hash, day)
      const logRes = await neonPool.query(
        `INSERT INTO scan_logs (unit_id, ip_hash, scan_date)
         VALUES ($1, $2, CURRENT_DATE)
         ON CONFLICT (unit_id, ip_hash, scan_date) DO NOTHING
         RETURNING scan_date;`,
        [unitId, ipHash]
      );
      const isNewDailyScan = logRes.rows.length > 0;

      // 2. Increment count only if this is a newly recorded (unit, ip, day)
      const incExpr = isNewDailyScan ? "scans.scan_count + 1" : "scans.scan_count";
      const result = await neonPool.query(
        `INSERT INTO scans (unit_id, scan_count, first_scanned_at, last_scanned_at, source, ip_hash)
         VALUES ($1, 1, NOW(), NOW(), $2, $3)
         ON CONFLICT (unit_id) DO UPDATE SET
           scan_count = ${incExpr},
           last_scanned_at = NOW(),
           ip_hash = $3
         RETURNING scan_count,
                   EXTRACT(EPOCH FROM first_scanned_at)::BIGINT AS first_scan,
                   EXTRACT(EPOCH FROM last_scanned_at)::BIGINT AS last_scan;`,
        [unitId, source, ipHash]
      );
      const row = result.rows[0];
      const count = Number(row.scan_count);
      return {
        unitId,
        scanCount: count,
        firstScanTime: Number(row.first_scan),
        lastScanTime: Number(row.last_scan),
        isFirstScan: count === 1 && isNewDailyScan,
      };
    } catch (err) {
      console.warn("[Database] Postgres query failed, falling back to local file/memory:", err);
    }
  }

  // Local fallback mode (guaranteed non-throwing)
  const isNewDailyScan = !inMemoryDailyScanDedup[dayKey];
  inMemoryDailyScanDedup[dayKey] = true;

  const diskScans = safeReadJson<Record<string, any>>("scans.json", {});
  const existing = inMemoryScans[unitId] || diskScans[unitId];

  let record: any;
  if (existing) {
    const increment = isNewDailyScan ? 1 : 0;
    record = {
      scanCount: existing.scanCount + increment,
      firstScanTime: existing.firstScanTime,
      lastScanTime: nowSec,
      source,
      ipHash,
    };
  } else {
    record = {
      scanCount: 1,
      firstScanTime: nowSec,
      lastScanTime: nowSec,
      source,
      ipHash,
    };
  }

  inMemoryScans[unitId] = record;
  diskScans[unitId] = record;
  safeWriteJson("scans.json", diskScans);

  return {
    unitId,
    scanCount: record.scanCount,
    firstScanTime: record.firstScanTime,
    lastScanTime: record.lastScanTime,
    isFirstScan: record.scanCount === 1,
  };
}

/**
 * Retrieve scan count record for a unit
 */
export async function getScanRecord(unitId: string): Promise<DbScanRecord> {
  if (neonPool) {
    await initDbSchema();
    try {
      const result = await neonPool.query(
        `SELECT scan_count,
                EXTRACT(EPOCH FROM first_scanned_at)::BIGINT AS first_scan,
                EXTRACT(EPOCH FROM last_scanned_at)::BIGINT AS last_scan
         FROM scans WHERE unit_id = $1`,
        [unitId]
      );
      if (result.rows.length > 0) {
        const row = result.rows[0];
        return {
          unitId,
          scanCount: Number(row.scan_count),
          firstScanTime: Number(row.first_scan),
          lastScanTime: Number(row.last_scan),
          isFirstScan: false,
        };
      }
      return {
        unitId,
        scanCount: 0,
        firstScanTime: 0,
        lastScanTime: 0,
        isFirstScan: true,
      };
    } catch (err) {
      console.warn("[Database] Postgres query failed, falling back to local storage:", err);
    }
  }

  // Fallback (guaranteed non-throwing)
  if (inMemoryScans[unitId]) {
    return {
      unitId,
      scanCount: inMemoryScans[unitId].scanCount,
      firstScanTime: inMemoryScans[unitId].firstScanTime,
      lastScanTime: inMemoryScans[unitId].lastScanTime,
      isFirstScan: false,
    };
  }

  const diskScans = safeReadJson<Record<string, any>>("scans.json", {});
  const existing = diskScans[unitId];
  if (existing) {
    inMemoryScans[unitId] = existing;
    return {
      unitId,
      scanCount: existing.scanCount,
      firstScanTime: existing.firstScanTime,
      lastScanTime: existing.lastScanTime,
      isFirstScan: false,
    };
  }

  return {
    unitId,
    scanCount: 0,
    firstScanTime: 0,
    lastScanTime: 0,
    isFirstScan: true,
  };
}

/**
 * Save an incident report permanently in Postgres or local disk/memory
 */
export async function saveIncidentReport(report: DbIncidentReport): Promise<void> {
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO incidents (
           incident_id, unit_id, raw_payload, tier_failed, reason, message,
           vendor_address, terminal_id, latitude, longitude, notes, status, created_at, tenant_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TO_TIMESTAMP($13), $14)
         ON CONFLICT (incident_id) DO NOTHING;`,
        [
          report.incidentId,
          report.unitId,
          report.rawPayload,
          report.tierFailed,
          report.reason,
          report.message,
          report.vendorAddress || null,
          report.terminalId || null,
          report.coordinates?.latitude || null,
          report.coordinates?.longitude || null,
          report.notes || null,
          report.status,
          report.timestamp,
          report.tenantId || "tenant-demo",
        ]
      );
      return;
    } catch (err) {
      console.warn("[Database] Postgres incident save failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  inMemoryIncidents.unshift(report);
  const diskList = safeReadJson<DbIncidentReport[]>("incidents.json", []);
  diskList.unshift(report);
  safeWriteJson("incidents.json", diskList);
}

/**
 * Retrieve recent incidents, optionally filtered by tenantId
 */
export async function getIncidentsList(limit = 50, tenantId?: string): Promise<DbIncidentReport[]> {
  if (neonPool) {
    await initDbSchema();
    try {
      let query = `
        SELECT incident_id, unit_id, raw_payload, tier_failed, reason, message,
               vendor_address, terminal_id, latitude, longitude, notes, status,
               EXTRACT(EPOCH FROM created_at)::BIGINT AS timestamp,
               created_at::TEXT AS iso_date,
               tenant_id
        FROM incidents
      `;
      const params: any[] = [];
      if (tenantId) {
        query += ` WHERE tenant_id = $1`;
        params.push(tenantId);
        query += ` ORDER BY created_at DESC LIMIT $2;`;
        params.push(limit);
      } else {
        query += ` ORDER BY created_at DESC LIMIT $1;`;
        params.push(limit);
      }
      const res = await neonPool.query(query, params);
      return res.rows.map((row: any) => ({
        incidentId: row.incident_id,
        unitId: row.unit_id,
        rawPayload: row.raw_payload,
        tierFailed: Number(row.tier_failed),
        reason: row.reason,
        message: row.message,
        vendorAddress: row.vendor_address,
        terminalId: row.terminal_id,
        coordinates: row.latitude ? { latitude: Number(row.latitude), longitude: Number(row.longitude) } : undefined,
        notes: row.notes,
        status: row.status,
        timestamp: Number(row.timestamp),
        isoDate: row.iso_date,
        tenantId: row.tenant_id,
      }));
    } catch (err) {
      console.warn("[Database] Postgres incident retrieval failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  const diskList = safeReadJson<DbIncidentReport[]>("incidents.json", []);
  const combined = [...inMemoryIncidents, ...diskList];
  const seen = new Set<string>();
  const deduped: DbIncidentReport[] = [];
  for (const item of combined) {
    if (!seen.has(item.incidentId)) {
      seen.add(item.incidentId);
      if (!tenantId || item.tenantId === tenantId) {
        deduped.push(item);
      }
    }
  }
  deduped.sort((a, b) => b.timestamp - a.timestamp);
  return deduped.slice(0, limit);
}

/**
 * Check if a duplicate incident exists within the given time window (default 1 hour)
 * for the same (unitId, vendorAddress, tierFailed) tuple to prevent duplicate logging.
 */
export async function findRecentIncident(
  unitId: string,
  vendorAddress?: string,
  tierFailed?: number,
  withinSeconds = 3600,
  tenantId?: string
): Promise<DbIncidentReport | null> {
  const now = Math.floor(Date.now() / 1000);
  const cutoff = now - withinSeconds;

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT incident_id, unit_id, raw_payload, tier_failed, reason, message,
                vendor_address, terminal_id, latitude, longitude, notes, status,
                EXTRACT(EPOCH FROM created_at)::BIGINT AS timestamp,
                created_at::TEXT AS iso_date,
                tenant_id
         FROM incidents
         WHERE unit_id = $1
           AND ($2::text IS NULL OR LOWER(vendor_address) = LOWER($2))
           AND ($3::integer IS NULL OR tier_failed = $3)
           AND created_at >= TO_TIMESTAMP($4)
           AND ($5::text IS NULL OR tenant_id = $5)
         ORDER BY created_at DESC
         LIMIT 1;`,
        [unitId, vendorAddress || null, tierFailed ?? null, cutoff, tenantId || null]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          incidentId: row.incident_id,
          unitId: row.unit_id,
          rawPayload: row.raw_payload,
          tierFailed: Number(row.tier_failed),
          reason: row.reason,
          message: row.message,
          vendorAddress: row.vendor_address || undefined,
          terminalId: row.terminal_id || undefined,
          coordinates:
            row.latitude && row.longitude
              ? { latitude: Number(row.latitude), longitude: Number(row.longitude) }
              : undefined,
          notes: row.notes || undefined,
          status: row.status,
          timestamp: Number(row.timestamp),
          isoDate: row.iso_date,
          tenantId: row.tenant_id,
        };
      }
      return null;
    } catch (err) {
      console.warn("[Database] Postgres findRecentIncident failed, falling back:", err);
    }
  }

  // In-memory fallback
  const list = await getIncidentsList(50, tenantId);
  const match = list.find((inc) => {
    if (inc.unitId !== unitId) return false;
    if (tierFailed !== undefined && inc.tierFailed !== tierFailed) return false;
    if (vendorAddress && inc.vendorAddress?.toLowerCase() !== vendorAddress.toLowerCase()) return false;
    return now - inc.timestamp <= withinSeconds;
  });
  return match || null;
}

/**
 * Idempotency & Sales Tracking
 */
export async function getSaleByIdempotencyKey(key: string): Promise<DbSaleRecord | null> {
  const cleanKey = key.trim();
  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT idempotency_key, unit_id, quantity, tx_hash, status, response_payload, error_message,
                EXTRACT(EPOCH FROM created_at)::BIGINT AS created_at
         FROM sales WHERE idempotency_key = $1;`,
        [cleanKey]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          idempotencyKey: r.idempotency_key,
          unitId: Number(r.unit_id),
          quantity: Number(r.quantity),
          status: r.status,
          txHash: r.tx_hash || undefined,
          responsePayload: r.response_payload || undefined,
          errorMessage: r.error_message || undefined,
          createdAt: Number(r.created_at),
        };
      }
      return null;
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for idempotency lookup in production.");
      }
      console.warn("[Database] Postgres getSaleByIdempotencyKey failed, falling back:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for idempotency lookup in production.");
  }
  return inMemorySales[cleanKey] || null;
}

export interface ReserveSaleConcurrencyOptions {
  key: string;
  unitId: number;
  quantity: number;
  chainId?: number;
  contractAddress?: string;
  tenantId?: string;
  payloadHash?: string;
  leaseDurationSeconds?: number;
}

export type ReserveSaleConcurrencyOutcome =
  | { outcome: "ACQUIRED" }
  | { outcome: "REPLAY"; existingRecord: DbSaleRecord }
  | { outcome: "IDEMPOTENCY_MISMATCH"; message: string }
  | { outcome: "IN_FLIGHT_CONFLICT"; message: string; leaseExpiresAt?: Date; isSameKey?: boolean };

/**
 * Step 1.4: Sales Concurrency Safety (SEC-P2-001 Redone).
 * Enforces partial unique index one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id)
 * WHERE status IN ('PENDING', 'SUBMITTED') in PostgreSQL and in-memory fallback.
 */
export async function reserveSaleConcurrencySafe(
  opts: ReserveSaleConcurrencyOptions
): Promise<ReserveSaleConcurrencyOutcome> {
  const cleanKey = opts.key.trim();
  const chainId = opts.chainId || Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const contractAddress = (opts.contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase();
  const tenantId = (opts.tenantId || "default").toLowerCase();
  const payloadHash = opts.payloadHash || "";
  const leaseSeconds = opts.leaseDurationSeconds || 90;

  if (neonPool) {
    await initDbSchema();
    try {
      // 1. Lazy reconciliation for expired rows on this contract/unit before acquiring lease
      await neonPool.query(
        `UPDATE sales
         SET status = 'FAILED',
             error_message = 'LEASE_EXPIRED_PRE_BROADCAST',
             updated_at = NOW()
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND unit_id = $3
           AND status = 'PENDING'
           AND lease_expires_at < NOW()
           AND tx_hash IS NULL;`,
        [chainId, contractAddress, String(opts.unitId)]
      );

      // 2. Insert with ON CONFLICT DO NOTHING (enforced by partial unique index and idempotency unique constraint)
      const res = await neonPool.query(
        `INSERT INTO sales (
           idempotency_key, unit_id, quantity, status, chain_id, contract_address, tenant_id, payload_hash, lease_expires_at, created_at, updated_at
         )
         VALUES ($1, $2, $3, 'PENDING', $4, $5, $6, $7, NOW() + ($8 || ' seconds')::INTERVAL, NOW(), NOW())
         ON CONFLICT DO NOTHING
         RETURNING id, idempotency_key, unit_id, quantity, status;`,
        [cleanKey, String(opts.unitId), opts.quantity, chainId, contractAddress, tenantId, payloadHash, String(leaseSeconds)]
      );

      if (res.rows.length > 0) {
        return { outcome: "ACQUIRED" };
      }

      // 3. Conflict occurred: inspect why
      // Case A: Is the same idempotency key already present in sales?
      const keyRow = await neonPool.query(
        `SELECT idempotency_key, unit_id, quantity, tx_hash, status, response_payload, error_message, payload_hash, lease_expires_at, EXTRACT(EPOCH FROM created_at) as created_at
         FROM sales
         WHERE idempotency_key = $1;`,
        [cleanKey]
      );

      if (keyRow.rows.length > 0) {
        const r = keyRow.rows[0];
        const existing: DbSaleRecord = {
          idempotencyKey: r.idempotency_key,
          unitId: Number(r.unit_id),
          quantity: Number(r.quantity),
          status: r.status,
          txHash: r.tx_hash || undefined,
          responsePayload: r.response_payload || undefined,
          errorMessage: r.error_message || undefined,
          payloadHash: r.payload_hash || undefined,
          leaseExpiresAt: r.lease_expires_at ? new Date(r.lease_expires_at).getTime() : undefined,
          createdAt: Number(r.created_at),
        };

        // Check payload mismatch
        if (
          (payloadHash && r.payload_hash && r.payload_hash !== payloadHash) ||
          existing.unitId !== opts.unitId ||
          existing.quantity !== opts.quantity
        ) {
          return {
            outcome: "IDEMPOTENCY_MISMATCH",
            message: "Idempotency key was previously submitted with a different payload.",
          };
        }

        // If completed, return replay
        if (existing.status === "MINED") {
          return { outcome: "REPLAY", existingRecord: existing };
        }

        if (existing.status === "FAILED") {
          // Allow retry on failed sale: reset status to PENDING with fresh lease
          await neonPool.query(
            `UPDATE sales
             SET unit_id = $2, quantity = $3, status = 'PENDING', payload_hash = $4,
                 error_message = NULL, lease_expires_at = NOW() + ($5 || ' seconds')::INTERVAL, updated_at = NOW()
             WHERE idempotency_key = $1;`,
            [cleanKey, String(opts.unitId), opts.quantity, payloadHash, String(leaseSeconds)]
          );
          return { outcome: "ACQUIRED" };
        }

        // Status is PENDING or SUBMITTED
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: "A dispensing transaction with this Idempotency-Key is currently in progress.",
          leaseExpiresAt: r.lease_expires_at ? new Date(r.lease_expires_at) : undefined,
          isSameKey: true,
        };
      }

      // Case B: Same idempotency key was NOT found: conflict triggered by partial unique index:
      // one_inflight_sale_per_unit ON sales (chain_id, contract_address, unit_id) WHERE status IN ('PENDING', 'SUBMITTED')
      const inflightRow = await neonPool.query(
        `SELECT idempotency_key, status, lease_expires_at
         FROM sales
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_id = $3 AND status IN ('PENDING', 'SUBMITTED')
         ORDER BY id DESC LIMIT 1;`,
        [chainId, contractAddress, String(opts.unitId)]
      );

      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: "Unit sale already in progress by another cashier or terminal. Concurrency lock active.",
        leaseExpiresAt: inflightRow.rows[0]?.lease_expires_at ? new Date(inflightRow.rows[0].lease_expires_at) : undefined,
        isSameKey: false,
      };
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for sales concurrency reservation in production.");
      }
      console.warn("[Database] Postgres reserveSaleConcurrencySafe failed, falling back to memory:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for sales concurrency reservation in production.");
  }

  // In-Memory Fallback
  const nowMs = Date.now();
  // 1. In-memory lazy expiration of unbroadcast stale leases
  for (const s of Object.values(inMemorySales)) {
    if ((s.status === "PENDING" || s.status === "SUBMITTED") && s.leaseExpiresAt && s.leaseExpiresAt < nowMs) {
      if (!s.txHash) {
        s.status = "FAILED";
        s.errorMessage = "LEASE_EXPIRED_PRE_BROADCAST";
      }
    }
  }

  // 2. Check if cleanKey exists
  const existingMem = inMemorySales[cleanKey];
  if (existingMem) {
    if (
      (payloadHash && existingMem.payloadHash && existingMem.payloadHash !== payloadHash) ||
      existingMem.unitId !== opts.unitId ||
      existingMem.quantity !== opts.quantity
    ) {
      return {
        outcome: "IDEMPOTENCY_MISMATCH",
        message: "Idempotency key was previously submitted with a different payload.",
      };
    }

    if (existingMem.status === "MINED") {
      return { outcome: "REPLAY", existingRecord: existingMem };
    }

    if (existingMem.status === "FAILED") {
      existingMem.unitId = opts.unitId;
      existingMem.quantity = opts.quantity;
      existingMem.status = "PENDING";
      existingMem.payloadHash = payloadHash;
      existingMem.errorMessage = undefined;
      existingMem.leaseExpiresAt = nowMs + leaseSeconds * 1000;
      return { outcome: "ACQUIRED" };
    }

    return {
      outcome: "IN_FLIGHT_CONFLICT",
      message: "A dispensing transaction with this Idempotency-Key is currently in progress.",
      leaseExpiresAt: existingMem.leaseExpiresAt ? new Date(existingMem.leaseExpiresAt) : undefined,
      isSameKey: true,
    };
  }

  // 3. In-memory unique index check: one_inflight_sale_per_unit
  for (const s of Object.values(inMemorySales)) {
    const sChain = s.chainId || chainId;
    const sContract = (s.contractAddress || contractAddress).toLowerCase();
    if (
      sChain === chainId &&
      sContract === contractAddress &&
      s.unitId === opts.unitId &&
      (s.status === "PENDING" || s.status === "SUBMITTED")
    ) {
      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: "Unit sale already in progress by another cashier or terminal. Concurrency lock active.",
        leaseExpiresAt: s.leaseExpiresAt ? new Date(s.leaseExpiresAt) : undefined,
        isSameKey: false,
      };
    }
  }

  // 4. No conflict: acquire lease
  inMemorySales[cleanKey] = {
    idempotencyKey: cleanKey,
    unitId: opts.unitId,
    quantity: opts.quantity,
    status: "PENDING",
    chainId,
    contractAddress,
    tenantId,
    payloadHash,
    leaseExpiresAt: nowMs + leaseSeconds * 1000,
    createdAt: Math.floor(nowMs / 1000),
  };
  return { outcome: "ACQUIRED" };
}

/**
 * SEC-P2-001: Atomically reserve an idempotency key prior to simulation/submission.
 * Backwards-compatible wrapper delegating to reserveSaleConcurrencySafe.
 */
export async function reserveSaleIdempotencyKey(
  key: string,
  unitId: number,
  quantity: number
): Promise<{ acquired: boolean; existingRecord?: DbSaleRecord }> {
  const result = await reserveSaleConcurrencySafe({
    key,
    unitId,
    quantity,
    chainId: Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
    contractAddress: (process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase(),
    tenantId: "default",
    payloadHash: "",
  });

  if (result.outcome === "ACQUIRED") {
    return { acquired: true };
  }
  if (result.outcome === "REPLAY") {
    return { acquired: false, existingRecord: result.existingRecord };
  }
  return {
    acquired: false,
    existingRecord: (result as any).existingRecord || {
      idempotencyKey: key,
      unitId,
      quantity,
      status: "PENDING",
      createdAt: Math.floor(Date.now() / 1000),
    },
  };
}

export const UNIT_SOLD_TOPIC = "0xb8daedd8d8dd0484ed87158d972b26f7c77587ae180a436fd120692cf409d5c1";

/**
 * Lazy reconciliation reconciler running on the next request.
 * User Condition 4: Confirms MINED from expected event, and frees a unit only after
 * the relayer nonce has advanced with no receipt.
 */
export async function reconcileExpiredSalesDb(
  chainId: number,
  contractAddress: string,
  relayerAddress?: string,
  provider?: any
): Promise<{ reconciledCount: number; freedCount: number }> {
  let reconciledCount = 0;
  let freedCount = 0;

  if (neonPool) {
    await initDbSchema();
    try {
      const expiredRows = await neonPool.query(
        `SELECT id, idempotency_key, tx_hash, unit_id, relayer_nonce, status, lease_expires_at
         FROM sales
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND status IN ('PENDING', 'SUBMITTED') AND lease_expires_at < NOW();`,
        [chainId, contractAddress.toLowerCase()]
      );

      for (const row of expiredRows.rows) {
        reconciledCount++;
        // Pre-broadcast failure (no txHash) -> free immediately
        if (!row.tx_hash) {
          await neonPool.query(
            `UPDATE sales SET status = 'FAILED', error_message = 'LEASE_EXPIRED_PRE_BROADCAST', updated_at = NOW() WHERE id = $1;`,
            [row.id]
          );
          freedCount++;
          continue;
        }

        // Broadcasted with txHash: check receipt or advanced nonce
        if (provider) {
          try {
            const receipt = await provider.getTransactionReceipt(row.tx_hash);
            if (receipt) {
              // Confirm MINED from receipt status AND UnitSold event
              const eventFound = receipt.logs && receipt.logs.some((l: any) => {
                return l.topics && l.topics[0] && l.topics[0].toLowerCase() === UNIT_SOLD_TOPIC.toLowerCase();
              });

              if (receipt.status === 1 && eventFound) {
                await neonPool.query(
                  `UPDATE sales SET status = 'MINED', updated_at = NOW() WHERE id = $1;`,
                  [row.id]
                );
              } else {
                await neonPool.query(
                  `UPDATE sales SET status = 'FAILED', error_message = 'REVERTED_OR_MISSING_EVENT', updated_at = NOW() WHERE id = $1;`,
                  [row.id]
                );
                freedCount++;
              }
              continue;
            }

            // No receipt yet: free unit ONLY if relayer nonce has advanced past this tx's nonce
            if (relayerAddress && row.relayer_nonce !== null) {
              const currentNonce = await provider.getTransactionCount(relayerAddress, "latest");
              if (currentNonce > Number(row.relayer_nonce)) {
                await neonPool.query(
                  `UPDATE sales SET status = 'FAILED', error_message = 'NONCE_ADVANCED_NO_RECEIPT', updated_at = NOW() WHERE id = $1;`,
                  [row.id]
                );
                freedCount++;
                continue;
              }
            }

            // Relayer nonce has NOT advanced: transaction may still be in mempool; extend lease by 30s
            await neonPool.query(
              `UPDATE sales SET lease_expires_at = NOW() + INTERVAL '30 seconds', updated_at = NOW() WHERE id = $1;`,
              [row.id]
            );
          } catch (pErr) {
            console.warn("[Database] Reconciliation provider query failed:", pErr);
          }
        }
      }
    } catch (err) {
      console.warn("[Database] Postgres reconcileExpiredSalesDb failed:", err);
    }
  }

  // In-memory reconciliation
  const now = Date.now();
  for (const s of Object.values(inMemorySales)) {
    if ((s.status === "PENDING" || s.status === "SUBMITTED") && s.leaseExpiresAt && s.leaseExpiresAt < now) {
      reconciledCount++;
      if (!s.txHash) {
        s.status = "FAILED";
        s.errorMessage = "LEASE_EXPIRED_PRE_BROADCAST";
        freedCount++;
      } else if (provider) {
        try {
          const receipt = await provider.getTransactionReceipt(s.txHash);
          if (receipt) {
            const eventFound = receipt.logs && receipt.logs.some((l: any) => {
              return l.topics && l.topics[0] && l.topics[0].toLowerCase() === UNIT_SOLD_TOPIC.toLowerCase();
            });
            if (receipt.status === 1 && eventFound) {
              s.status = "MINED";
            } else {
              s.status = "FAILED";
              s.errorMessage = "REVERTED_OR_MISSING_EVENT";
              freedCount++;
            }
            continue;
          }

          if (relayerAddress && s.relayerNonce !== undefined) {
            const currentNonce = await provider.getTransactionCount(relayerAddress, "latest");
            if (currentNonce > s.relayerNonce) {
              s.status = "FAILED";
              s.errorMessage = "NONCE_ADVANCED_NO_RECEIPT";
              freedCount++;
              continue;
            }
          }

          s.leaseExpiresAt = now + 30000;
        } catch {}
      }
    }
  }

  return { reconciledCount, freedCount };
}

/**
 * Release a PENDING sale reservation when pre-flight validation or staticCall simulation fails.
 */
export async function releaseSaleReservation(key: string): Promise<void> {
  const cleanKey = key.trim();
  if (inMemorySales[cleanKey] && inMemorySales[cleanKey].status === "PENDING") {
    delete inMemorySales[cleanKey];
  }
  if (neonPool) {
    try {
      await neonPool.query(
        `DELETE FROM sales WHERE idempotency_key = $1 AND status = 'PENDING';`,
        [cleanKey]
      );
    } catch (err) {
      console.warn("[Database] Postgres releaseSaleReservation failed:", err);
    }
  }
}

export async function recordSaleSubmitted(
  key: string,
  unitId: number,
  quantity: number,
  txHash?: string,
  relayerNonce?: number
): Promise<void> {
  const cleanKey = key.trim();
  const record: DbSaleRecord = {
    idempotencyKey: cleanKey,
    unitId,
    quantity,
    status: "SUBMITTED",
    txHash,
    relayerNonce,
    createdAt: Math.floor(Date.now() / 1000),
  };
  if (inMemorySales[cleanKey]) {
    inMemorySales[cleanKey].status = "SUBMITTED";
    inMemorySales[cleanKey].txHash = txHash;
    inMemorySales[cleanKey].relayerNonce = relayerNonce;
    inMemorySales[cleanKey].updatedAt = Math.floor(Date.now() / 1000);
  } else {
    inMemorySales[cleanKey] = record;
  }

  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO sales (idempotency_key, unit_id, quantity, tx_hash, relayer_nonce, status, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'SUBMITTED', NOW(), NOW())
         ON CONFLICT (idempotency_key) DO UPDATE SET
           status = 'SUBMITTED',
           tx_hash = EXCLUDED.tx_hash,
           relayer_nonce = EXCLUDED.relayer_nonce,
           updated_at = NOW();`,
        [cleanKey, String(unitId), quantity, txHash || null, relayerNonce !== undefined ? relayerNonce : null]
      );
    } catch (err) {
      console.warn("[Database] Postgres recordSaleSubmitted failed:", err);
    }
  }
}

export async function recordSaleCompleted(
  key: string,
  txHash: string,
  responsePayload: any
): Promise<void> {
  const cleanKey = key.trim();
  if (inMemorySales[cleanKey]) {
    inMemorySales[cleanKey].status = "MINED";
    inMemorySales[cleanKey].txHash = txHash;
    inMemorySales[cleanKey].responsePayload = responsePayload;
  }
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `UPDATE sales SET status = 'MINED', tx_hash = $2, response_payload = $3, updated_at = NOW()
         WHERE idempotency_key = $1;`,
        [cleanKey, txHash, JSON.stringify(responsePayload)]
      );
    } catch (err) {
      console.warn("[Database] Postgres recordSaleCompleted failed:", err);
    }
  }
}

export async function recordSaleFailed(key: string, errorMessage: string): Promise<void> {
  const cleanKey = key.trim();
  if (inMemorySales[cleanKey]) {
    inMemorySales[cleanKey].status = "FAILED";
    inMemorySales[cleanKey].errorMessage = errorMessage;
  }
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `UPDATE sales SET status = 'FAILED', error_message = $2, updated_at = NOW()
         WHERE idempotency_key = $1;`,
        [cleanKey, errorMessage]
      );
    } catch (err) {
      console.warn("[Database] Postgres recordSaleFailed failed:", err);
    }
  }
}

export function resetInMemorySales(): void {
  for (const k of Object.keys(inMemorySales)) {
    delete inMemorySales[k];
  }
}

export interface DbUnitRecord {
  unitId: string;
  parentId: string;
  rootId: string;
  level: number;
  manufacturer: string;
  currentOwner: string;
  pendingReceiver: string;
  status: number;
  quantity: string;
  metadata: string;
  gtin?: string;
  lot?: string;
  serial?: string;
  displayId?: string;
  updatedAt?: string;
}

export interface DbUnitEvent {
  id?: number;
  unitId: string;
  eventName: string;
  fromAddress?: string;
  toAddress?: string;
  blockNumber: number;
  txHash: string;
  timestamp: number;
}

/**
 * Upsert unit state in Postgres or local disk cache
 */
export async function upsertUnitRecord(unit: DbUnitRecord): Promise<void> {
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO units (
           unit_id, parent_id, root_id, level, manufacturer, current_owner,
           pending_receiver, status, quantity, metadata, gtin, lot, serial, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NOW())
         ON CONFLICT (unit_id) DO UPDATE SET
           parent_id = $2,
           root_id = $3,
           level = $4,
           manufacturer = $5,
           current_owner = $6,
           pending_receiver = $7,
           status = $8,
           quantity = $9,
           metadata = $10,
           gtin = COALESCE($11, units.gtin),
           lot = COALESCE($12, units.lot),
           serial = COALESCE($13, units.serial),
           updated_at = NOW();`,
        [
          unit.unitId,
          unit.parentId,
          unit.rootId,
          unit.level,
          unit.manufacturer,
          unit.currentOwner,
          unit.pendingReceiver,
          unit.status,
          unit.quantity,
          unit.metadata,
          unit.gtin || null,
          unit.lot || null,
          unit.serial || null,
        ]
      );
      return;
    } catch (err) {
      console.warn("[Database] Postgres upsertUnitRecord failed, falling back to disk/memory:", err);
    }
  }

  // Local fallback
  inMemoryUnits[unit.unitId] = {
    ...unit,
    updatedAt: new Date().toISOString(),
  };
  const diskUnits = safeReadJson<Record<string, DbUnitRecord>>("units.json", {});
  diskUnits[unit.unitId] = inMemoryUnits[unit.unitId];
  safeWriteJson("units.json", diskUnits);
}

/**
 * Fetch a unit by its on-chain ID
 */
export async function getUnitById(unitId: string): Promise<DbUnitRecord | null> {
  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT unit_id, parent_id, root_id, level, manufacturer, current_owner,
                pending_receiver, status, quantity::TEXT, metadata, gtin, lot, serial,
                updated_at::TEXT
         FROM units WHERE unit_id = $1`,
        [unitId]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        return {
          unitId: row.unit_id,
          parentId: row.parent_id,
          rootId: row.root_id,
          level: Number(row.level),
          manufacturer: row.manufacturer,
          currentOwner: row.current_owner,
          pendingReceiver: row.pending_receiver,
          status: Number(row.status),
          quantity: row.quantity,
          metadata: row.metadata,
          gtin: row.gtin || undefined,
          lot: row.lot || undefined,
          serial: row.serial || undefined,
          updatedAt: row.updated_at,
        };
      }
      return null;
    } catch (err) {
      console.warn("[Database] Postgres getUnitById failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  if (inMemoryUnits[unitId]) return inMemoryUnits[unitId];
  const diskUnits = safeReadJson<Record<string, DbUnitRecord>>("units.json", {});
  if (diskUnits[unitId]) {
    inMemoryUnits[unitId] = diskUnits[unitId];
    return diskUnits[unitId];
  }
  return null;
}

/**
 * Paginated units retrieval with optional owner or status filters
 */
export async function getUnitsPaginated(filter: {
  limit?: number;
  cursor?: number;
  owner?: string;
  status?: number;
}): Promise<{ units: DbUnitRecord[]; nextCursor: number | null; total: number }> {
  const limit = Math.min(Math.max(filter.limit || 25, 1), 100);
  const cursor = filter.cursor || 0;

  if (neonPool) {
    await initDbSchema();
    try {
      const conditions: string[] = [];
      const params: any[] = [];
      let paramIdx = 1;

      if (cursor > 0) {
        conditions.push(`unit_id::BIGINT > $${paramIdx++}`);
        params.push(cursor);
      }
      if (filter.owner) {
        conditions.push(`LOWER(current_owner) = LOWER($${paramIdx++})`);
        params.push(filter.owner);
      }
      if (filter.status !== undefined) {
        conditions.push(`status = $${paramIdx++}`);
        params.push(filter.status);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
      const totalRes = await neonPool.query(`SELECT COUNT(*) AS count FROM units ${whereClause}`, params);
      const total = Number(totalRes.rows[0].count);

      params.push(limit);
      const query = `
        SELECT unit_id, parent_id, root_id, level, manufacturer, current_owner,
               pending_receiver, status, quantity::TEXT, metadata, gtin, lot, serial,
               updated_at::TEXT
        FROM units
        ${whereClause}
        ORDER BY unit_id::BIGINT ASC
        LIMIT $${paramIdx};
      `;

      const res = await neonPool.query(query, params);
      const units: DbUnitRecord[] = res.rows.map((row: any) => ({
        unitId: row.unit_id,
        parentId: row.parent_id,
        rootId: row.root_id,
        level: Number(row.level),
        manufacturer: row.manufacturer,
        currentOwner: row.current_owner,
        pendingReceiver: row.pending_receiver,
        status: Number(row.status),
        quantity: row.quantity,
        metadata: row.metadata,
        gtin: row.gtin || undefined,
        lot: row.lot || undefined,
        serial: row.serial || undefined,
        updatedAt: row.updated_at,
      }));

      const lastUnit = units[units.length - 1];
      const nextCursor = units.length === limit && lastUnit ? Number(lastUnit.unitId) : null;

      return { units, nextCursor, total };
    } catch (err) {
      console.warn("[Database] Postgres getUnitsPaginated failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  const diskUnits = safeReadJson<Record<string, DbUnitRecord>>("units.json", {});
  const mergedUnits = { ...diskUnits, ...inMemoryUnits };
  let allUnits = Object.values(mergedUnits).sort(
    (a, b) => Number(a.unitId) - Number(b.unitId)
  );

  if (cursor > 0) {
    allUnits = allUnits.filter((u) => Number(u.unitId) > cursor);
  }
  if (filter.owner) {
    const ownerLower = filter.owner.toLowerCase();
    allUnits = allUnits.filter((u) => u.currentOwner.toLowerCase() === ownerLower);
  }
  if (filter.status !== undefined) {
    allUnits = allUnits.filter((u) => u.status === filter.status);
  }

  const total = allUnits.length;
  const sliced = allUnits.slice(0, limit);
  const last = sliced[sliced.length - 1];
  const nextCursor = sliced.length === limit && last ? Number(last.unitId) : null;

  return { units: sliced, nextCursor, total };
}

/**
 * Save a unit event
 */
export async function saveUnitEvent(event: DbUnitEvent): Promise<void> {
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO unit_events (unit_id, event_name, from_address, to_address, block_number, tx_hash, timestamp)
         VALUES ($1, $2, $3, $4, $5, $6, TO_TIMESTAMP($7));`,
        [
          event.unitId,
          event.eventName,
          event.fromAddress || null,
          event.toAddress || null,
          event.blockNumber,
          event.txHash,
          event.timestamp,
        ]
      );
      return;
    } catch (err) {
      console.warn("[Database] Postgres saveUnitEvent failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  inMemoryUnitEvents.push(event);
  const diskEvents = safeReadJson<DbUnitEvent[]>("unit_events.json", []);
  diskEvents.push(event);
  safeWriteJson("unit_events.json", diskEvents);
}

/**
 * Retrieve events for a unit
 */
export async function getUnitEvents(unitId: string): Promise<DbUnitEvent[]> {
  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT id, unit_id, event_name, from_address, to_address, block_number, tx_hash,
                EXTRACT(EPOCH FROM timestamp)::BIGINT AS timestamp
         FROM unit_events
         WHERE unit_id = $1
         ORDER BY block_number ASC, id ASC;`,
        [unitId]
      );
      return res.rows.map((r: any) => ({
        id: r.id,
        unitId: r.unit_id,
        eventName: r.event_name,
        fromAddress: r.from_address || undefined,
        toAddress: r.to_address || undefined,
        blockNumber: Number(r.block_number),
        txHash: r.tx_hash,
        timestamp: Number(r.timestamp),
      }));
    } catch (err) {
      console.warn("[Database] Postgres getUnitEvents failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  const diskEvents = safeReadJson<DbUnitEvent[]>("unit_events.json", []);
  const combined = [...inMemoryUnitEvents, ...diskEvents];
  return combined.filter((e) => e.unitId === unitId);
}

/**
 * Track last indexed block, optionally scoped by contract address
 */
export async function getLastIndexedBlock(defaultBlock = 12042702, contractAddress?: string): Promise<number> {
  const indexerKey = contractAddress ? `last_indexed_block:${contractAddress.toLowerCase()}` : "last_indexed_block";
  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT value FROM indexer_state WHERE key = $1 OR key = 'last_indexed_block' ORDER BY updated_at DESC LIMIT 1;`,
        [indexerKey]
      );
      if (res.rows.length > 0) {
        return Number(res.rows[0].value);
      }
      return defaultBlock;
    } catch (err) {
      console.warn("[Database] Postgres getLastIndexedBlock failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  if (inMemoryIndexerState[indexerKey] || inMemoryIndexerState.last_indexed_block) {
    return Number(inMemoryIndexerState[indexerKey] || inMemoryIndexerState.last_indexed_block);
  }
  const diskState = safeReadJson<Record<string, any>>("indexer_state.json", {});
  if (diskState[indexerKey] || diskState.last_indexed_block) {
    const val = diskState[indexerKey] || diskState.last_indexed_block;
    inMemoryIndexerState[indexerKey] = val;
    return Number(val);
  }
  return defaultBlock;
}

export async function setLastIndexedBlock(blockNumber: number, contractAddress?: string): Promise<void> {
  const indexerKey = contractAddress ? `last_indexed_block:${contractAddress.toLowerCase()}` : "last_indexed_block";
  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO indexer_state (key, value, updated_at)
         VALUES ($1, $2, NOW())
         ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW();`,
        [indexerKey, String(blockNumber)]
      );
      return;
    } catch (err) {
      console.warn("[Database] Postgres setLastIndexedBlock failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  inMemoryIndexerState[indexerKey] = blockNumber;
  const diskState = safeReadJson<Record<string, any>>("indexer_state.json", {});
  diskState[indexerKey] = blockNumber;
  safeWriteJson("indexer_state.json", diskState);
}

// Relayer distributed concurrency lock across serverless instances
const RELAYER_ADVISORY_LOCK_ID = 73319042;
let inProcessRelayerQueuePromise = Promise.resolve<any>(undefined);

function inProcessRelayerQueue<T>(action: () => Promise<T>): Promise<T> {
  const result = inProcessRelayerQueuePromise.then(action, action);
  inProcessRelayerQueuePromise = result.catch(() => {});
  return result;
}

/**
 * PostgreSQL distributed advisory lock to serialize relayer transactions across serverless instances.
 * Falls back to an in-process promise queue if PostgreSQL is not connected.
 */
export async function withRelayerLock<T>(action: () => Promise<T>): Promise<T> {
  if (neonPool) {
    let client: any = null;
    try {
      client = await neonPool.connect();
      // Enforce 15-second lock timeout and 30-second statement timeout to prevent indefinite serverless lock hanging
      await client.query("SET lock_timeout = '15000'; SET statement_timeout = '30000';");
      await client.query("SELECT pg_advisory_lock($1);", [RELAYER_ADVISORY_LOCK_ID]);
      try {
        return await action();
      } finally {
        try {
          await client.query("SELECT pg_advisory_unlock($1);", [RELAYER_ADVISORY_LOCK_ID]);
        } catch (unlockErr) {
          console.warn("[RelayerLock] Error releasing advisory unlock:", unlockErr);
        }
        client.release();
      }
    } catch (err) {
      if (client) {
        try {
          client.release();
        } catch {}
      }
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database relayer concurrency lock unavailable in production.");
      }
      console.warn("[RelayerLock] Advisory lock failed, falling back to in-process mutex:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for relayer concurrency locks in production.");
  }
  return inProcessRelayerQueue(action);
}

export interface DbSealRecord {
  unitId: string;
  verifier: string;
  scheme: number; // 0 = legacy 4-digit PIN, 1 = Crockford Base32 12-char HMAC, 2 = v2 domain-separated HMAC
  state: "SEALED" | "VERIFIED" | "LOCKED_REVIEW" | "active";
  failedAttempts: number;
  lockedUntil?: string | null;
  consumedAt?: string | null;
  chainId?: number;
  contractAddress?: string;
  serialHash?: string;
}

export const DEMO_ALLOWLIST_IDS = new Set(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"]);

export function isDemoSandboxUnit(
  unitId: string | number,
  contractAddress?: string,
  chainId?: number
): boolean {
  // Demo sandbox units are NEVER allowed in production deployment
  if (process.env.VERCEL_ENV === "production") return false;

  const isSandbox = process.env.DEMO_SANDBOX_ENABLED === "true";
  if (!isSandbox) return false;

  const idStr = String(unitId);
  if (!DEMO_ALLOWLIST_IDS.has(idStr)) return false;

  const expectedChain = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const effectiveChain = chainId !== undefined ? Number(chainId) : expectedChain;
  if (effectiveChain !== expectedChain) return false;

  const expectedContract = (process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase();
  const effectiveContract = (contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase().trim();
  if (effectiveContract !== expectedContract) return false;

  return true;
}

/**
 * Get scratch seal record scoped by chain and contract
 */
export async function getSealRecord(
  unitId: string,
  contractAddress?: string,
  chainId?: number
): Promise<DbSealRecord | null> {
  const normContract = (contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase().trim();
  const effectiveChainId = chainId || Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const isProdEnvironment =
    process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview");

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT unit_id, verifier, scheme, state, failed_attempts,
                locked_until::TEXT, consumed_at::TEXT, chain_id, contract_address, serial_hash
         FROM seal_secrets
         WHERE unit_id = $1
           AND (LOWER(contract_address) = $2 OR contract_address = '' OR contract_address IS NULL)
           AND (chain_id = $3 OR chain_id IS NULL)
         ORDER BY (LOWER(contract_address) = $2) DESC
         LIMIT 1;`,
        [unitId, normContract, effectiveChainId]
      );
      if (res.rows.length > 0) {
        const r = res.rows[0];
        return {
          unitId: r.unit_id,
          verifier: r.verifier,
          scheme: Number(r.scheme),
          state: r.state,
          failedAttempts: Number(r.failed_attempts),
          lockedUntil: r.locked_until,
          consumedAt: r.consumed_at,
          chainId: r.chain_id ? Number(r.chain_id) : effectiveChainId,
          contractAddress: r.contract_address || normContract,
          serialHash: r.serial_hash || undefined,
        };
      }
      // Query succeeded with 0 rows:
      // Missing seal row is normal (e.g. pre-issuance, or product without scratch seal).
      // Return null directly; NEVER throw DurableStoreUnavailable on missing seal rows!
      return null;
    } catch (err) {
      if (isProdEnvironment && !isDemoSandboxUnit(unitId, normContract, effectiveChainId)) {
        throw new DurableStoreUnavailable(`Durable database unavailable to retrieve seal for unit #${unitId}.`);
      }
      console.warn("[Database] Postgres getSealRecord failed, falling back to disk/memory:", err);
    }
  } else if (isProdEnvironment && !isDemoSandboxUnit(unitId, normContract, effectiveChainId)) {
    throw new DurableStoreUnavailable(`Durable database required for unit #${unitId} seal in production.`);
  }

  // Disallow memory and disk fallbacks in production for non-demo units
  if (isProdEnvironment && !isDemoSandboxUnit(unitId, normContract, effectiveChainId)) {
    throw new DurableStoreUnavailable(`Durable database required for non-demo unit #${unitId} seal in production.`);
  }

  // Fallback to in-memory / fixture / disk cache
  const scopedKey = `${effectiveChainId}:${normContract}:${unitId}`;
  let fallback = inMemorySeals[scopedKey] || inMemorySeals[unitId];
  if (!fallback) {
    const diskSeals = safeReadJson<Record<string, DbSealRecord>>("seals.json", {});
    fallback = diskSeals[scopedKey] || diskSeals[unitId] || null;
  }

  if (fallback && neonPool) {
    // Opportunistically persist fallback fixture into DB
    upsertSealRecord(fallback).catch(() => {});
  }

  return fallback || null;
}

/**
 * Upsert or register a scratch seal record scoped by chain and contract
 */
export async function upsertSealRecord(record: DbSealRecord): Promise<void> {
  const normContract = (record.contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase().trim();
  const effectiveChainId = record.chainId || Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const serialHash = record.serialHash || "";

  if (neonPool) {
    await initDbSchema();
    try {
      await neonPool.query(
        `INSERT INTO seal_secrets (
           unit_id, chain_id, contract_address, serial_hash, verifier,
           scheme, state, failed_attempts, locked_until, consumed_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::TIMESTAMP WITH TIME ZONE, $10::TIMESTAMP WITH TIME ZONE)
         ON CONFLICT (chain_id, contract_address, unit_id) DO UPDATE SET
           serial_hash      = EXCLUDED.serial_hash,
           verifier         = EXCLUDED.verifier,
           scheme           = EXCLUDED.scheme,
           state            = EXCLUDED.state,
           failed_attempts  = EXCLUDED.failed_attempts,
           locked_until     = EXCLUDED.locked_until,
           consumed_at      = EXCLUDED.consumed_at
         WHERE seal_secrets.state <> 'active' OR EXCLUDED.state = 'VERIFIED';`,
        [
          record.unitId,
          effectiveChainId,
          normContract,
          serialHash,
          record.verifier,
          record.scheme,
          record.state,
          record.failedAttempts,
          record.lockedUntil || null,
          record.consumedAt || null,
        ]
      );
      return;
    } catch (err) {
      console.warn("[Database] Postgres upsertSealRecord failed, falling back to disk/memory:", err);
    }
  }

  // Fallback
  const scopedKey = `${effectiveChainId}:${normContract}:${record.unitId}`;
  const existing = inMemorySeals[scopedKey] || inMemorySeals[record.unitId];
  if (existing && existing.state === "active" && record.state === "active") {
    // Idempotent no-op: do not overwrite active seal in fallback cache
    return;
  }
  inMemorySeals[scopedKey] = record;
  inMemorySeals[record.unitId] = record;
  const diskSeals = safeReadJson<Record<string, DbSealRecord>>("seals.json", {});
  diskSeals[scopedKey] = record;
  diskSeals[record.unitId] = record;
  safeWriteJson("seals.json", diskSeals);
}

const inMemoryClientLocks: Record<string, { failedAttempts: number; lockedUntil?: string | null }> = {};
const inMemoryVendorDailyQuotas: Record<string, number> = {};
const inMemoryTenantDailyQuotas: Record<string, number> = {};

export function calculateSealBackoffMs(attempts: number): number {
  if (attempts < 3) return 0;
  if (attempts === 3) return 30 * 1000; // 30 sec backoff
  if (attempts === 4) return 2 * 60 * 1000; // 2 min backoff
  return 24 * 60 * 60 * 1000; // 24 hour backoff for >=5
}

export interface SealAttemptLockResult {
  failed: number;
  lockedUntil: string | null;
  locked: boolean;
}

interface InMemorySealAttempt {
  failed: number;
  lockedUntil: string | null;
  updatedAt: number;
}
const inMemorySealAttempts = new Map<string, InMemorySealAttempt>();

export function resetInMemorySealAttempts(): void {
  inMemorySealAttempts.clear();
}

/**
 * Atomically records a failed seal attempt scoped by chain_id, contract_address, unit_id, and client_hash (SEC-P1-06)
 * Single-statement atomic UPSERT with CASE-based tier locks.
 */
export async function recordFailedSealAttemptAtomic(
  chainId: number,
  contractAddress: string,
  unitId: string | number,
  clientHash: string
): Promise<SealAttemptLockResult> {
  const cleanContract = contractAddress.toLowerCase().trim();
  const unitIdStr = String(unitId);
  const cleanHash = clientHash.toLowerCase().trim();

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `INSERT INTO seal_attempts (chain_id, contract_address, unit_id, client_hash, failed, locked_until)
         VALUES ($1, $2, $3, $4, 1, NULL)
         ON CONFLICT (chain_id, contract_address, unit_id, client_hash) DO UPDATE
         SET failed = seal_attempts.failed + 1,
             locked_until = CASE
               WHEN seal_attempts.failed + 1 >= 5 THEN now() + interval '24 hours'
               WHEN seal_attempts.failed + 1 = 4 THEN now() + interval '2 minutes'
               WHEN seal_attempts.failed + 1 = 3 THEN now() + interval '30 seconds'
               ELSE seal_attempts.locked_until END,
             updated_at = NOW()
         RETURNING failed, locked_until::TEXT;`,
        [chainId, cleanContract, unitIdStr, cleanHash]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        const failed = Number(row.failed);
        const lockedUntil = row.locked_until || null;
        const locked = lockedUntil !== null && Date.now() < new Date(lockedUntil).getTime();
        return { failed, lockedUntil, locked };
      }
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for seal attempt lockout recording in production.");
      }
      console.warn("[Database] Postgres recordFailedSealAttemptAtomic failed:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for seal attempt lockout recording in production.");
  }

  // Atomic in-memory fallback
  const key = `${chainId}:${cleanContract}:${unitIdStr}:${cleanHash}`;
  const now = Date.now();
  const existing = inMemorySealAttempts.get(key);
  const nextFailed = (existing ? existing.failed : 0) + 1;
  let lockedUntil: string | null = null;
  if (nextFailed >= 5) {
    lockedUntil = new Date(now + 24 * 60 * 60 * 1000).toISOString();
  } else if (nextFailed === 4) {
    lockedUntil = new Date(now + 2 * 60 * 1000).toISOString();
  } else if (nextFailed === 3) {
    lockedUntil = new Date(now + 30 * 1000).toISOString();
  } else {
    lockedUntil = existing?.lockedUntil || null;
  }

  inMemorySealAttempts.set(key, {
    failed: nextFailed,
    lockedUntil,
    updatedAt: now,
  });

  const locked = lockedUntil !== null && now < new Date(lockedUntil).getTime();
  return { failed: nextFailed, lockedUntil, locked };
}

/**
 * Checks lockout state before verifying a seal secret (SEC-P1-06)
 */
export async function getSealAttemptLock(
  chainId: number,
  contractAddress: string,
  unitId: string | number,
  clientHash: string
): Promise<SealAttemptLockResult> {
  const cleanContract = contractAddress.toLowerCase().trim();
  const unitIdStr = String(unitId);
  const cleanHash = clientHash.toLowerCase().trim();

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `SELECT failed, locked_until::TEXT FROM seal_attempts
         WHERE chain_id = $1 AND contract_address = $2 AND unit_id = $3 AND client_hash = $4;`,
        [chainId, cleanContract, unitIdStr, cleanHash]
      );
      if (res.rows.length > 0) {
        const row = res.rows[0];
        const failed = Number(row.failed);
        const lockedUntil = row.locked_until || null;
        const locked = lockedUntil !== null && Date.now() < new Date(lockedUntil).getTime();
        return { failed, lockedUntil, locked };
      }
      return { failed: 0, lockedUntil: null, locked: false };
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for seal lockout check in production.");
      }
      console.warn("[Database] Postgres getSealAttemptLock failed:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for seal lockout check in production.");
  }

  const key = `${chainId}:${cleanContract}:${unitIdStr}:${cleanHash}`;
  const existing = inMemorySealAttempts.get(key);
  if (!existing) {
    return { failed: 0, lockedUntil: null, locked: false };
  }
  const locked = existing.lockedUntil !== null && Date.now() < new Date(existing.lockedUntil).getTime();
  return { failed: existing.failed, lockedUntil: existing.lockedUntil, locked };
}

/**
 * Resets lockout row on verification success or authorized reset (SEC-P1-06)
 */
export async function resetSealAttemptLock(
  chainId: number,
  contractAddress: string,
  unitId: string | number,
  clientHash?: string
): Promise<void> {
  const cleanContract = contractAddress.toLowerCase().trim();
  const unitIdStr = String(unitId);

  if (neonPool) {
    await initDbSchema();
    try {
      if (clientHash) {
        const cleanHash = clientHash.toLowerCase().trim();
        await neonPool.query(
          `DELETE FROM seal_attempts
           WHERE chain_id = $1 AND contract_address = $2 AND unit_id = $3 AND client_hash = $4;`,
          [chainId, cleanContract, unitIdStr, cleanHash]
        );
      } else {
        await neonPool.query(
          `DELETE FROM seal_attempts
           WHERE chain_id = $1 AND contract_address = $2 AND unit_id = $3;`,
          [chainId, cleanContract, unitIdStr]
        );
      }
      return;
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for seal lockout reset in production.");
      }
      console.warn("[Database] Postgres resetSealAttemptLock failed:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for seal lockout reset in production.");
  }

  if (clientHash) {
    const cleanHash = clientHash.toLowerCase().trim();
    const key = `${chainId}:${cleanContract}:${unitIdStr}:${cleanHash}`;
    inMemorySealAttempts.delete(key);
  } else {
    const prefix = `${chainId}:${cleanContract}:${unitIdStr}:`;
    for (const key of inMemorySealAttempts.keys()) {
      if (key.startsWith(prefix)) {
        inMemorySealAttempts.delete(key);
      }
    }
  }
}

/**
 * Check if a client or unit is currently locked out (Scoped & backward-compatible)
 */
export async function getClientSealLock(
  unitId: string,
  clientIdentifier?: string,
  chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
  contractAddress = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc"
): Promise<{ locked: boolean; failedAttempts: number; lockedUntil?: string }> {
  const clientHash = clientIdentifier ? hashClientIp(clientIdentifier) : "global";
  const res = await getSealAttemptLock(chainId, contractAddress, unitId, clientHash);
  return {
    locked: res.locked,
    failedAttempts: res.failed,
    lockedUntil: res.lockedUntil || undefined,
  };
}

/**
 * Record a failed seal attempt; partitioned on (chain, contract, unitId, clientHash) (SEC-P1-06)
 */
export async function recordFailedSealAttempt(
  unitId: string,
  clientIdentifier?: string,
  chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
  contractAddress = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc"
): Promise<{ locked: boolean; failedAttempts: number; lockedUntil?: string }> {
  const clientHash = clientIdentifier ? hashClientIp(clientIdentifier) : "global";
  const res = await recordFailedSealAttemptAtomic(chainId, contractAddress, unitId, clientHash);
  return {
    locked: res.locked,
    failedAttempts: res.failed,
    lockedUntil: res.lockedUntil || undefined,
  };
}

/**
 * Mark a seal as successfully verified / consumed
 */
export async function markSealVerified(
  unitId: string,
  contractAddress?: string,
  chainId?: number
): Promise<void> {
  const normContract = (contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase().trim();
  const effectiveChainId = chainId || Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  let existing = await getSealRecord(unitId, normContract, effectiveChainId);
  const now = new Date().toISOString();
  if (!existing) {
    existing = {
      unitId,
      verifier: "",
      scheme: 1,
      state: "VERIFIED",
      failedAttempts: 0,
      consumedAt: now,
      contractAddress: normContract,
      chainId: effectiveChainId,
    };
  } else {
    existing = {
      ...existing,
      state: "VERIFIED",
      consumedAt: existing.consumedAt || now,
      contractAddress: existing.contractAddress || normContract,
      chainId: existing.chainId || effectiveChainId,
    };
  }

  await upsertSealRecord(existing);
}

/**
 * Reset seal lockout (authorized manufacturer or admin action)
 */
export async function resetSealLockDb(
  unitId: string,
  clientIdentifier?: string,
  chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111"),
  contractAddress = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc"
): Promise<void> {
  const clientHash = clientIdentifier ? hashClientIp(clientIdentifier) : undefined;
  await resetSealAttemptLock(chainId, contractAddress, unitId, clientHash);

  if (neonPool) {
    await initDbSchema();
    try {
      if (clientIdentifier) {
        await neonPool.query(`DELETE FROM client_seal_locks WHERE lock_key = $1;`, [`${unitId}:${clientIdentifier}`]);
      } else {
        await neonPool.query(`DELETE FROM client_seal_locks WHERE lock_key LIKE $1;`, [`${unitId}:%`]);
      }
    } catch (err) {
      console.warn("[Database] Postgres resetSealLockDb legacy clean failed:", err);
    }
  }

  if (clientIdentifier) {
    delete inMemoryClientLocks[`${unitId}:${clientIdentifier}`];
  } else {
    for (const k of Object.keys(inMemoryClientLocks)) {
      if (k.startsWith(`${unitId}:`)) delete inMemoryClientLocks[k];
    }
  }

  const existing = await getSealRecord(unitId, contractAddress, chainId);
  if (existing) {
    await upsertSealRecord({
      ...existing,
      state: existing.consumedAt ? "VERIFIED" : "SEALED",
      failedAttempts: 0,
      lockedUntil: null,
    });
  }
}

/**
 * Checks and increments the daily transaction/gas quota for an authenticated vendor wallet
 * Supported by Neon PostgreSQL table `vendor_daily_quotas` with atomic ON CONFLICT DO UPDATE
 */
export async function checkAndIncrementVendorQuotaDb(
  vendorAddress: string,
  limit = 50
): Promise<{ allowed: boolean; count: number; remaining: number }> {
  const cleanVendor = vendorAddress.toLowerCase();
  const dayKey = `vendor-daily:${cleanVendor}:${new Date().toISOString().slice(0, 10)}`;

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `INSERT INTO vendor_daily_quotas (quota_key, vendor_address, tx_count, day_date, updated_at)
         VALUES ($1, $2, 1, CURRENT_DATE, NOW())
         ON CONFLICT (quota_key) DO UPDATE SET
           tx_count = vendor_daily_quotas.tx_count + 1,
           updated_at = NOW()
         RETURNING tx_count;`,
        [dayKey, cleanVendor]
      );
      const count = Number(res.rows[0].tx_count);
      return {
        allowed: count <= limit,
        count,
        remaining: Math.max(0, limit - count),
      };
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for vendor quota tracking in production.");
      }
      console.warn("[Database] Postgres checkAndIncrementVendorQuotaDb failed, falling back:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for vendor quota tracking in production.");
  }

  const count = (inMemoryVendorDailyQuotas[dayKey] || 0) + 1;
  inMemoryVendorDailyQuotas[dayKey] = count;
  return {
    allowed: count <= limit,
    count,
    remaining: Math.max(0, limit - count),
  };
}

/**
 * Refunds a single transaction quota for an authenticated vendor wallet.
 * Used on pre-broadcast infrastructure failure or staticCall simulation revert.
 */
export async function refundVendorQuotaDb(vendorAddress: string): Promise<void> {
  const cleanVendor = vendorAddress.toLowerCase();
  const dayKey = `vendor-daily:${cleanVendor}:${new Date().toISOString().slice(0, 10)}`;

  if (neonPool) {
    try {
      await neonPool.query(
        `UPDATE vendor_daily_quotas
         SET tx_count = GREATEST(0, tx_count - 1),
             updated_at = NOW()
         WHERE quota_key = $1;`,
        [dayKey]
      );
      return;
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for vendor quota refund in production.");
      }
      console.warn("[Database] Postgres refundVendorQuotaDb failed, falling back:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for vendor quota refund in production.");
  }

  if (inMemoryVendorDailyQuotas[dayKey] && inMemoryVendorDailyQuotas[dayKey] > 0) {
    inMemoryVendorDailyQuotas[dayKey]--;
  }
}

const inMemoryUsedResetNonces = new Set<string>();

/**
 * Checks and increments the daily transaction/gas quota for an authenticated SaaS tenant.
 * When clientIp is provided (such as for the demo sandbox), partitions quota per-IP so single users cannot DoS others.
 * Supported by Neon PostgreSQL table `tenant_daily_quotas` with atomic ON CONFLICT DO UPDATE
 */
export async function checkAndIncrementTenantQuotaDb(
  tenantId: string,
  limit = 50,
  clientIp?: string
): Promise<{ allowed: boolean; count: number; remaining: number }> {
  const cleanTenant = tenantId.toLowerCase().trim();
  const ipSuffix = clientIp ? `:${hashClientIp(clientIp).slice(0, 16)}` : "";
  const dayKey = `tenant-daily:${cleanTenant}${ipSuffix}:${new Date().toISOString().slice(0, 10)}`;

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `INSERT INTO tenant_daily_quotas (quota_key, tenant_id, tx_count, day_date, updated_at)
         VALUES ($1, $2, 1, CURRENT_DATE, NOW())
         ON CONFLICT (quota_key) DO UPDATE SET
           tx_count = tenant_daily_quotas.tx_count + 1,
           updated_at = NOW()
         RETURNING tx_count;`,
        [dayKey, cleanTenant]
      );
      const count = Number(res.rows[0].tx_count);
      return {
        allowed: count <= limit,
        count,
        remaining: Math.max(0, limit - count),
      };
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for tenant quota tracking in production.");
      }
      console.warn("[Database] Postgres checkAndIncrementTenantQuotaDb failed, falling back:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for tenant quota tracking in production.");
  }

  const count = (inMemoryTenantDailyQuotas[dayKey] || 0) + 1;
  inMemoryTenantDailyQuotas[dayKey] = count;
  return {
    allowed: count <= limit,
    count,
    remaining: Math.max(0, limit - count),
  };
}

/**
 * Refunds a single transaction quota for an authenticated SaaS tenant.
 * Used on pre-broadcast infrastructure failure or staticCall simulation revert.
 */
export async function refundTenantQuotaDb(tenantId: string, clientIp?: string): Promise<void> {
  const cleanTenant = tenantId.toLowerCase().trim();
  const ipSuffix = clientIp ? `:${hashClientIp(clientIp).slice(0, 16)}` : "";
  const dayKey = `tenant-daily:${cleanTenant}${ipSuffix}:${new Date().toISOString().slice(0, 10)}`;

  if (neonPool) {
    try {
      await neonPool.query(
        `UPDATE tenant_daily_quotas
         SET tx_count = GREATEST(0, tx_count - 1),
             updated_at = NOW()
         WHERE quota_key = $1;`,
        [dayKey]
      );
      return;
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for tenant quota refund in production.");
      }
      console.warn("[Database] Postgres refundTenantQuotaDb failed, falling back:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for tenant quota refund in production.");
  }

  if (inMemoryTenantDailyQuotas[dayKey] && inMemoryTenantDailyQuotas[dayKey] > 0) {
    inMemoryTenantDailyQuotas[dayKey]--;
  }
}

/**
 * Atomically consumes a single-use administrative reset nonce to prevent signature replay attacks.
 * Scoped by (chainId, contractAddress, nonce).
 */
export async function consumeResetNonceDb(
  nonce: string,
  unitId: number,
  chainId: number = 11155111,
  contractAddress: string = "0xa51fe74519ffdd2f167e74780be7aad155eef345"
): Promise<{ success: boolean; error?: string }> {
  if (!nonce || typeof nonce !== "string" || nonce.trim().length === 0) {
    return { success: false, error: "MISSING_NONCE" };
  }
  const cleanNonce = nonce.trim();
  const cleanChain = Number(chainId) || 11155111;
  const cleanContract = (contractAddress || "0xa51fe74519ffdd2f167e74780be7aad155eef345").toLowerCase().trim();
  const memoryKey = `${cleanChain}:${cleanContract}:${cleanNonce}`;

  if (neonPool) {
    await initDbSchema();
    try {
      const res = await neonPool.query(
        `INSERT INTO used_reset_nonces (chain_id, contract_address, nonce, unit_id, consumed_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (chain_id, contract_address, nonce) DO NOTHING
         RETURNING nonce;`,
        [cleanChain, cleanContract, cleanNonce, String(unitId)]
      );
      if (res.rows.length === 0) {
        return { success: false, error: "NONCE_ALREADY_USED" };
      }
      inMemoryUsedResetNonces.add(memoryKey);
      return { success: true };
    } catch (err) {
      if (process.env.NODE_ENV === "production") {
        throw new DurableStoreUnavailable("Durable database unavailable for nonce consumption in production.");
      }
      console.warn("[Database] Postgres consumeResetNonceDb failed, falling back to memory:", err);
    }
  } else if (process.env.NODE_ENV === "production") {
    throw new DurableStoreUnavailable("Durable database required for nonce consumption in production.");
  }

  if (inMemoryUsedResetNonces.has(memoryKey)) {
    return { success: false, error: "NONCE_ALREADY_USED" };
  }
  inMemoryUsedResetNonces.add(memoryKey);
  return { success: true };
}

/**
 * Retrieve active tenant from Neon PostgreSQL by SHA-256 API key hash (persists across serverless cold starts)
 */
export async function getDurableTenantByApiKeyHash(apiKeyHash: string): Promise<any | null> {
  if (!neonPool || !apiKeyHash) return null;
  try {
    await initDbSchema();
    const res = await neonPool.query(
      `SELECT id, name, api_key_hash, tier, daily_quota, allowed_vendors, status
       FROM tenants
       WHERE api_key_hash = $1 AND status = 'active'
       LIMIT 1;`,
      [apiKeyHash]
    );
    if (res.rows.length > 0) {
      const r = res.rows[0];
      return {
        id: r.id,
        name: r.name,
        apiKeyHash: r.api_key_hash,
        tier: r.tier,
        dailyQuota: Number(r.daily_quota),
        allowedVendors: r.allowed_vendors || ["*"],
        status: r.status,
      };
    }
  } catch (err) {
    console.warn("[Database] Postgres getDurableTenantByApiKeyHash error:", err);
  }
  return null;
}

/**
 * Reset in-memory tenant quotas and reset nonces (used in tests)
 */
export function resetInMemoryTenantQuotas(): void {
  for (const k of Object.keys(inMemoryTenantDailyQuotas)) {
    delete inMemoryTenantDailyQuotas[k];
  }
}

export function resetInMemoryResetNonces(): void {
  inMemoryUsedResetNonces.clear();
}
