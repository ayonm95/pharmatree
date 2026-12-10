import crypto from "crypto";
import {
  neonPool,
  DurableStoreUnavailable,
  type AnyPgPool,
} from "../db";

export { DurableStoreUnavailable };

const RELAYER_ADVISORY_LOCK_ID = 73319042;
let mockV3Pool: AnyPgPool | null | undefined = undefined;

export function setMockV3Pool(pool: AnyPgPool | null | undefined): void {
  mockV3Pool = pool;
}

export function getV3Pool(): AnyPgPool | null {
  if (mockV3Pool !== undefined) {
    return mockV3Pool;
  }
  return neonPool;
}

export function requireV3Pool(customPool?: AnyPgPool | null): AnyPgPool {
  const pool = customPool !== undefined ? customPool : getV3Pool();
  if (!pool) {
    throw new DurableStoreUnavailable(
      "Durable PostgreSQL backing store is unavailable for v3 operations."
    );
  }
  return pool;
}

function isConnectionOrStoreError(err: unknown): boolean {
  if (err instanceof DurableStoreUnavailable) return true;
  const e = err as { code?: string; message?: string };
  const code = String(e?.code || "");
  const msg = String(e?.message || "").toLowerCase();
  if (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "ETIMEDOUT" ||
    code === "ECONNRESET" ||
    code === "EHOSTUNREACH" ||
    code === "57P01" ||
    code === "57P02" ||
    code === "57P03" ||
    code === "08000" ||
    code === "08001" ||
    code === "08003" ||
    code === "08006"
  ) {
    return true;
  }
  return (
    msg.includes("econnrefused") ||
    msg.includes("connection terminated") ||
    msg.includes("timeout expired") ||
    msg.includes("connect etimedout") ||
    msg.includes("database is unavailable")
  );
}

export function normalizeAddress(addr: string): string {
  return String(addr || "").trim().toLowerCase();
}

export function normalizeUnitHash(unitHash: string): string {
  return String(unitHash || "").trim().toLowerCase();
}

export function normalizeBoxId(boxId: string | bigint | number): string {
  return String(boxId).trim();
}

export function computePayloadHash(payload: unknown): string {
  const canonical = stableStringify(payload);
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return String(value);
  if (typeof value === "bigint") return value.toString();
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(",")}}`;
}

export type V3BatchStatus = "OPEN" | "CLOSED";
export type V3BoxStatus = "OPEN" | "SEALED" | "SHIPPED" | "RECEIVED" | "CLOSED";
export type V3UnitStatus = "ACTIVE" | "SOLD" | "QUARANTINED";
export type V3OperationStatus = "PENDING" | "SUBMITTED" | "MINED" | "FAILED";
export type V3ReceiveMode = "VERIFIED" | "SAMPLED" | "ACCEPT_ALL";
export type V3ReceiveSessionStatus = "OPEN" | "SUBMITTING" | "COMPLETED" | "CANCELLED";

export type V3OperationType =
  | "CREATE_BATCH"
  | "REGISTER_UNITS"
  | "CLOSE_BATCH"
  | "REOPEN_BATCH"
  | "CREATE_BOX"
  | "ADD_UNITS"
  | "REMOVE_UNITS"
  | "SEAL"
  | "SHIP"
  | "CANCEL_SHIPMENT"
  | "RECEIVE"
  | "SELL"
  | "QUARANTINE"
  | "RELEASE_QUARANTINE"
  | "RECALL_BATCH"
  | "PROPOSE_CLEAR_RECALL"
  | "CLEAR_RECALL"
  | "CANCEL_CLEAR_RECALL";

export interface V3BatchRecord {
  chainId: number;
  contractAddress: string;
  batchId: number;
  gtinHash: string;
  lotHash: string;
  gtin: string | null;
  lot: string | null;
  expiry: number;
  declaredCount: number;
  manufacturer: string;
  status: V3BatchStatus;
  recalled: boolean;
  registeredCount: number;
  activeCount: number;
  soldCount: number;
  quarantinedCount: number;
  recallClearPending: boolean;
  recallClearAfter: number;
  createdBlock: number;
  updatedAt: string;
}

export interface V3BoxRecord {
  chainId: number;
  contractAddress: string;
  boxId: string;
  parentBoxId: string;
  sscc: string | null;
  batchId: number;
  ownerAddress: string;
  intendedReceiver: string | null;
  status: V3BoxStatus;
  preShipStatus: string | null;
  memberCount: number;
  receiveNonce: number;
  updatedBlock: number;
  updatedAt: string;
}

export interface V3UnitRecord {
  chainId: number;
  contractAddress: string;
  unitHash: string;
  batchId: number;
  status: V3UnitStatus;
  ownerAddress: string;
  effectiveOwner: string;
  boxId: string | null;
  boxStatus?: V3BoxStatus | null;
  batchRecalled?: boolean;
  batchExpiry?: number;
  remainingCount: number | null;
  updatedBlock: number;
  updatedAt: string;
}

export interface V3BoxMemberRecord {
  id: number;
  chainId: number;
  contractAddress: string;
  boxId: string;
  unitHash: string;
  active: boolean;
  addedBlock: number;
  addedTxHash: string;
  removedBlock: number | null;
  removedTxHash: string | null;
  removedReason: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface V3EventRecord {
  id: number;
  chainId: number;
  contractAddress: string;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  blockHash: string;
  eventName: string;
  batchId: number | null;
  boxId: string | null;
  unitHash: string | null;
  actorAddress: string | null;
  targetAddress: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface V3ReceiveSessionRecord {
  sessionId: string;
  chainId: number;
  contractAddress: string;
  tenantId: string;
  boxId: string;
  receiverAddress: string;
  mode: V3ReceiveMode;
  sampledTargets: string[];
  scannedUnits: string[];
  expectedCount: number;
  status: V3ReceiveSessionStatus;
  txHash: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface V3OperationRecord {
  id: number;
  idempotencyKey: string;
  chainId: number;
  contractAddress: string;
  tenantId: string;
  opType: V3OperationType;
  targetId: string;
  payloadHash: string;
  status: V3OperationStatus;
  txHash: string | null;
  relayerNonce: number | null;
  leaseExpiresAt: string;
  responsePayload: Record<string, unknown> | null;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface V3PartnerReceivePolicyRecord {
  tenantId: string;
  partnerAddress: string;
  allowedModes: V3ReceiveMode[];
  updatedAt: string;
}

export type V3ReservationOutcome =
  | {
      outcome: "ACQUIRED";
      operation: V3OperationRecord;
      claimedMembers?: string[];
    }
  | {
      outcome: "REPLAY";
      existingRecord: V3OperationRecord;
    }
  | {
      outcome: "IDEMPOTENCY_MISMATCH";
      message: string;
    }
  | {
      outcome: "IN_FLIGHT_CONFLICT";
      message: string;
      reason?: string;
      leaseExpiresAt?: Date;
      isSameKey?: boolean;
    };

export interface V3BaseReservationOptions {
  idempotencyKey: string;
  chainId: number;
  contractAddress: string;
  tenantId: string;
  payloadHash: string;
  leaseDurationSeconds?: number;
}

function mapOperationRow(r: any): V3OperationRecord {
  return {
    id: Number(r.id),
    idempotencyKey: r.idempotency_key,
    chainId: Number(r.chain_id),
    contractAddress: normalizeAddress(r.contract_address),
    tenantId: r.tenant_id,
    opType: r.op_type as V3OperationType,
    targetId: r.target_id,
    payloadHash: r.payload_hash,
    status: r.status as V3OperationStatus,
    txHash: r.tx_hash || null,
    relayerNonce: r.relayer_nonce !== null && r.relayer_nonce !== undefined ? Number(r.relayer_nonce) : null,
    leaseExpiresAt: r.lease_expires_at ? new Date(r.lease_expires_at).toISOString() : new Date().toISOString(),
    responsePayload: r.response_payload || null,
    errorMessage: r.error_message || null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapReceiveSessionRow(r: any): V3ReceiveSessionRecord {
  return {
    sessionId: r.session_id,
    chainId: Number(r.chain_id),
    contractAddress: normalizeAddress(r.contract_address),
    tenantId: r.tenant_id,
    boxId: r.box_id,
    receiverAddress: normalizeAddress(r.receiver_address),
    mode: r.mode as V3ReceiveMode,
    sampledTargets: Array.isArray(r.sampled_targets) ? r.sampled_targets : [],
    scannedUnits: Array.isArray(r.scanned_units) ? r.scanned_units : [],
    expectedCount: Number(r.expected_count),
    status: r.status as V3ReceiveSessionStatus,
    txHash: r.tx_hash || null,
    createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

export async function withV3Transaction<T>(
  fn: (client: any) => Promise<T>,
  customPool?: AnyPgPool | null
): Promise<T> {
  const pool = requireV3Pool(customPool);
  let client: any = null;
  try {
    client = await pool.connect();
  } catch (err) {
    throw new DurableStoreUnavailable(
      `Failed to connect to PostgreSQL store: ${(err as Error)?.message || err}`
    );
  }

  let begun = false;
  try {
    await client.query("SET lock_timeout = '15000'; SET statement_timeout = '30000';");
    await client.query("BEGIN");
    begun = true;
    const result = await fn(client);
    await client.query("COMMIT");
    begun = false;
    return result;
  } catch (err) {
    if (begun) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback error
      }
    }
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Durable PostgreSQL store error: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  } finally {
    if (client && typeof client.release === "function") {
      client.release();
    }
  }
}

export async function withRelayerLock<T>(
  action: () => Promise<T>,
  customPool?: AnyPgPool | null
): Promise<T> {
  const pool = requireV3Pool(customPool);
  let client: any = null;
  try {
    client = await pool.connect();
  } catch (err) {
    throw new DurableStoreUnavailable(
      `Durable database relayer lock connection failed: ${(err as Error)?.message || err}`
    );
  }

  try {
    await client.query("SET lock_timeout = '15000'; SET statement_timeout = '30000';");
    await client.query("SELECT pg_advisory_lock($1);", [RELAYER_ADVISORY_LOCK_ID]);
    try {
      return await action();
    } finally {
      try {
        await client.query("SELECT pg_advisory_unlock($1);", [RELAYER_ADVISORY_LOCK_ID]);
      } catch (unlockErr) {
        console.warn("[v3/db] Error releasing relayer advisory lock:", unlockErr);
      }
    }
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Durable database relayer lock unavailable: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  } finally {
    if (client && typeof client.release === "function") {
      client.release();
    }
  }
}

async function expireStaleUnbroadcastOperationsInTx(
  client: any,
  chainId: number,
  contractAddress: string
): Promise<void> {
  const expiredRes = await client.query(
    `UPDATE v3_operations
     SET status = 'FAILED',
         error_message = 'LEASE_EXPIRED_PRE_BROADCAST',
         updated_at = NOW()
     WHERE chain_id = $1
       AND LOWER(contract_address) = $2
       AND status = 'PENDING'
       AND lease_expires_at < NOW()
       AND tx_hash IS NULL
     RETURNING idempotency_key, op_type;`,
    [chainId, contractAddress]
  );

  for (const row of expiredRes.rows || []) {
    if (row.op_type === "ADD_UNITS") {
      await client.query(
        `DELETE FROM v3_box_members
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND added_block = 0
           AND added_tx_hash = $3;`,
        [chainId, contractAddress, `pending:${row.idempotency_key}`]
      );
    }
  }
}

async function checkExistingIdempotencyInTx(
  client: any,
  cleanKey: string,
  payloadHash: string
): Promise<
  | { action: "PROCEED"; retryExisting: boolean }
  | { action: "RETURN"; result: V3ReservationOutcome }
> {
  const existingRes = await client.query(
    `SELECT * FROM v3_operations WHERE idempotency_key = $1 FOR UPDATE;`,
    [cleanKey]
  );

  if (existingRes.rows.length === 0) {
    return { action: "PROCEED", retryExisting: false };
  }

  const row = existingRes.rows[0];
  const existing = mapOperationRow(row);

  if (payloadHash && existing.payloadHash && existing.payloadHash !== payloadHash) {
    return {
      action: "RETURN",
      result: {
        outcome: "IDEMPOTENCY_MISMATCH",
        message: "Idempotency key was previously submitted with a different payload.",
      },
    };
  }

  if (existing.status === "MINED") {
    return {
      action: "RETURN",
      result: {
        outcome: "REPLAY",
        existingRecord: existing,
      },
    };
  }

  if (existing.status === "PENDING" || existing.status === "SUBMITTED") {
    return {
      action: "RETURN",
      result: {
        outcome: "IN_FLIGHT_CONFLICT",
        message: "An operation with this Idempotency-Key is currently in progress.",
        leaseExpiresAt: new Date(existing.leaseExpiresAt),
        isSameKey: true,
      },
    };
  }

  return { action: "PROCEED", retryExisting: true };
}

async function insertOrRetryOperationInTx(
  client: any,
  params: {
    cleanKey: string;
    chainId: number;
    contractAddress: string;
    tenantId: string;
    opType: V3OperationType;
    targetId: string;
    payloadHash: string;
    leaseSeconds: number;
    retryExisting: boolean;
  }
): Promise<V3OperationRecord> {
  if (params.retryExisting) {
    const res = await client.query(
      `UPDATE v3_operations
       SET chain_id = $2,
           contract_address = $3,
           tenant_id = $4,
           op_type = $5,
           target_id = $6,
           payload_hash = $7,
           status = 'PENDING',
           tx_hash = NULL,
           relayer_nonce = NULL,
           error_message = NULL,
           response_payload = NULL,
           lease_expires_at = NOW() + ($8 || ' seconds')::INTERVAL,
           updated_at = NOW()
       WHERE idempotency_key = $1
       RETURNING *;`,
      [
        params.cleanKey,
        params.chainId,
        params.contractAddress,
        params.tenantId,
        params.opType,
        params.targetId,
        params.payloadHash,
        String(params.leaseSeconds),
      ]
    );
    return mapOperationRow(res.rows[0]);
  }

  const res = await client.query(
    `INSERT INTO v3_operations (
       idempotency_key, chain_id, contract_address, tenant_id, op_type,
       target_id, payload_hash, status, lease_expires_at, created_at, updated_at
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'PENDING', NOW() + ($8 || ' seconds')::INTERVAL, NOW(), NOW())
     RETURNING *;`,
    [
      params.cleanKey,
      params.chainId,
      params.contractAddress,
      params.tenantId,
      params.opType,
      params.targetId,
      params.payloadHash,
      String(params.leaseSeconds),
    ]
  );
  return mapOperationRow(res.rows[0]);
}

async function lockCanonicalEntitiesInTx(
  client: any,
  opts: {
    chainId: number;
    contractAddress: string;
    batchIds?: number[];
    boxIds?: string[];
    unitHashes?: string[];
  }
): Promise<{
  batches: any[];
  boxes: any[];
  units: any[];
}> {
  const uniqueBatches = Array.from(
    new Set((opts.batchIds || []).filter((id) => Number.isFinite(id) && id > 0))
  ).sort((a, b) => a - b);

  const uniqueBoxes = Array.from(
    new Set((opts.boxIds || []).map(normalizeBoxId).filter((b) => b && b !== "0"))
  ).sort();

  const uniqueUnits = Array.from(
    new Set((opts.unitHashes || []).map(normalizeUnitHash).filter(Boolean))
  ).sort();

  let batches: any[] = [];
  if (uniqueBatches.length > 0) {
    const res = await client.query(
      `SELECT * FROM v3_batches
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = ANY($3::BIGINT[])
       ORDER BY batch_id ASC
       FOR UPDATE;`,
      [opts.chainId, opts.contractAddress, uniqueBatches]
    );
    batches = res.rows;
  }

  let boxes: any[] = [];
  if (uniqueBoxes.length > 0) {
    const res = await client.query(
      `SELECT * FROM v3_boxes
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = ANY($3::TEXT[])
       ORDER BY box_id ASC
       FOR UPDATE;`,
      [opts.chainId, opts.contractAddress, uniqueBoxes]
    );
    boxes = res.rows;
  }

  let units: any[] = [];
  if (uniqueUnits.length > 0) {
    const res = await client.query(
      `SELECT * FROM v3_units
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = ANY($3::TEXT[])
       ORDER BY unit_hash ASC
       FOR UPDATE;`,
      [opts.chainId, opts.contractAddress, uniqueUnits]
    );
    units = res.rows;
  }

  return { batches, boxes, units };
}

export async function createOperationOrReplay(
  opts: V3BaseReservationOptions & {
    opType: V3OperationType;
    targetId: string;
  },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  const cleanKey = opts.idempotencyKey.trim();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const tenantId = opts.tenantId.trim();
  const targetId = opts.targetId.trim();
  const leaseSeconds = opts.leaseDurationSeconds || 90;

  try {
    return await withV3Transaction(async (client) => {
      await expireStaleUnbroadcastOperationsInTx(client, chainId, contractAddress);

      const idemCheck = await checkExistingIdempotencyInTx(client, cleanKey, opts.payloadHash);
      if (idemCheck.action === "RETURN") {
        return idemCheck.result;
      }

      const conflictRes = await client.query(
        `SELECT idempotency_key, op_type, lease_expires_at
         FROM v3_operations
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND op_type = $3
           AND target_id = $4
           AND status IN ('PENDING', 'SUBMITTED')
           AND idempotency_key <> $5
         ORDER BY id DESC
         LIMIT 1;`,
        [chainId, contractAddress, opts.opType, targetId, cleanKey]
      );

      if (conflictRes.rows.length > 0) {
        const c = conflictRes.rows[0];
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Operation ${opts.opType} is already in flight for target ${targetId}.`,
          leaseExpiresAt: c.lease_expires_at ? new Date(c.lease_expires_at) : undefined,
          isSameKey: false,
        };
      }

      const op = await insertOrRetryOperationInTx(client, {
        cleanKey,
        chainId,
        contractAddress,
        tenantId,
        opType: opts.opType,
        targetId,
        payloadHash: opts.payloadHash,
        leaseSeconds,
        retryExisting: idemCheck.retryExisting,
      });

      return { outcome: "ACQUIRED", operation: op };
    }, customPool);
  } catch (err: any) {
    if (err?.code === "23505") {
      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: `Concurrent ${opts.opType} lock active for target ${targetId}.`,
        isSameKey: false,
      };
    }
    throw err;
  }
}

export async function markOperationSubmitted(
  idempotencyKey: string,
  txHash: string,
  relayerNonce?: number | null,
  customPool?: AnyPgPool | null
): Promise<V3OperationRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `UPDATE v3_operations
       SET status = 'SUBMITTED',
           tx_hash = $2,
           relayer_nonce = COALESCE($3, relayer_nonce),
           updated_at = NOW()
       WHERE idempotency_key = $1
       RETURNING *;`,
      [idempotencyKey.trim(), txHash.toLowerCase(), relayerNonce ?? null]
    );
    return res.rows.length > 0 ? mapOperationRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to mark v3 operation submitted: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function markOperationMined(
  idempotencyKey: string,
  txHash: string,
  responsePayload: Record<string, unknown>,
  customPool?: AnyPgPool | null
): Promise<V3OperationRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `UPDATE v3_operations
       SET status = 'MINED',
           tx_hash = $2,
           response_payload = $3::jsonb,
           error_message = NULL,
           updated_at = NOW()
       WHERE idempotency_key = $1
       RETURNING *;`,
      [idempotencyKey.trim(), txHash.toLowerCase(), JSON.stringify(responsePayload || {})]
    );
    return res.rows.length > 0 ? mapOperationRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to mark v3 operation mined: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function markOperationFailed(
  idempotencyKey: string,
  errorMessage: string,
  customPool?: AnyPgPool | null
): Promise<V3OperationRecord | null> {
  const cleanKey = idempotencyKey.trim();
  return withV3Transaction(async (client) => {
    const res = await client.query(
      `UPDATE v3_operations
       SET status = 'FAILED',
           error_message = $2,
           updated_at = NOW()
       WHERE idempotency_key = $1
       RETURNING *;`,
      [cleanKey, errorMessage]
    );
    if (res.rows.length === 0) return null;
    const op = mapOperationRow(res.rows[0]);
    if (op.opType === "ADD_UNITS") {
      await client.query(
        `DELETE FROM v3_box_members
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND added_block = 0
           AND added_tx_hash = $3;`,
        [op.chainId, op.contractAddress, `pending:${cleanKey}`]
      );
    }
    return op;
  }, customPool);
}

export async function releasePendingOperation(
  idempotencyKey: string,
  customPool?: AnyPgPool | null
): Promise<void> {
  const cleanKey = idempotencyKey.trim();
  await withV3Transaction(async (client) => {
    const res = await client.query(
      `DELETE FROM v3_operations
       WHERE idempotency_key = $1 AND status = 'PENDING'
       RETURNING chain_id, contract_address, op_type;`,
      [cleanKey]
    );
    if (res.rows.length > 0 && res.rows[0].op_type === "ADD_UNITS") {
      await client.query(
        `DELETE FROM v3_box_members
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND added_block = 0
           AND added_tx_hash = $3;`,
        [
          Number(res.rows[0].chain_id),
          normalizeAddress(res.rows[0].contract_address),
          `pending:${cleanKey}`,
        ]
      );
    }
  }, customPool);
}

export async function getOperationByIdempotencyKey(
  idempotencyKey: string,
  customPool?: AnyPgPool | null
): Promise<V3OperationRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_operations WHERE idempotency_key = $1 LIMIT 1;`,
      [idempotencyKey.trim()]
    );
    return res.rows.length > 0 ? mapOperationRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to fetch v3 operation: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function reconcileExpiredOperations(
  chainId: number,
  contractAddress: string,
  relayerAddress?: string,
  provider?: any,
  customPool?: AnyPgPool | null
): Promise<{ reconciledCount: number; freedCount: number }> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  let reconciledCount = 0;
  let freedCount = 0;

  try {
    const expiredRes = await pool.query(
      `SELECT * FROM v3_operations
       WHERE chain_id = $1
         AND LOWER(contract_address) = $2
         AND status IN ('PENDING', 'SUBMITTED')
         AND lease_expires_at < NOW();`,
      [chainId, normContract]
    );

    for (const row of expiredRes.rows || []) {
      reconciledCount++;
      if (!row.tx_hash) {
        await markOperationFailed(row.idempotency_key, "LEASE_EXPIRED_PRE_BROADCAST", pool);
        freedCount++;
        continue;
      }

      if (provider) {
        try {
          const receipt = await provider.getTransactionReceipt(row.tx_hash);
          if (receipt) {
            if (Number(receipt.status) === 1) {
              await markOperationMined(
                row.idempotency_key,
                row.tx_hash,
                { reconciled: true, blockNumber: receipt.blockNumber },
                pool
              );
              if (row.op_type === "RECEIVE") {
                await updateSubmittingReceiveSessionByBox(
                  {
                    chainId: Number(row.chain_id),
                    contractAddress: row.contract_address,
                    tenantId: row.tenant_id,
                    boxId: row.target_id,
                    status: "COMPLETED",
                    txHash: row.tx_hash,
                  },
                  pool
                );
              }
            } else {
              await markOperationFailed(row.idempotency_key, "TX_REVERTED", pool);
              if (row.op_type === "RECEIVE") {
                await updateSubmittingReceiveSessionByBox(
                  {
                    chainId: Number(row.chain_id),
                    contractAddress: row.contract_address,
                    tenantId: row.tenant_id,
                    boxId: row.target_id,
                    status: "OPEN",
                  },
                  pool
                );
              }
              freedCount++;
            }
            continue;
          }

          if (relayerAddress && row.relayer_nonce !== null && row.relayer_nonce !== undefined) {
            const currentNonce = await provider.getTransactionCount(relayerAddress, "latest");
            if (Number(currentNonce) > Number(row.relayer_nonce)) {
              await markOperationFailed(row.idempotency_key, "NONCE_ADVANCED_NO_RECEIPT", pool);
              if (row.op_type === "RECEIVE") {
                await updateSubmittingReceiveSessionByBox(
                  {
                    chainId: Number(row.chain_id),
                    contractAddress: row.contract_address,
                    tenantId: row.tenant_id,
                    boxId: row.target_id,
                    status: "OPEN",
                  },
                  pool
                );
              }
              freedCount++;
              continue;
            }
          }

          await pool.query(
            `UPDATE v3_operations
             SET lease_expires_at = NOW() + INTERVAL '30 seconds', updated_at = NOW()
             WHERE id = $1;`,
            [row.id]
          );
        } catch (err) {
          console.warn("[v3/db] reconcileExpiredOperations provider lookup failed:", err);
        }
      }
    }
    return { reconciledCount, freedCount };
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to reconcile expired v3 operations: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export interface ReserveBoxAddUnitsOptions extends V3BaseReservationOptions {
  boxId: string;
  unitHashes: string[];
}

export async function reserveBoxAddUnits(
  opts: ReserveBoxAddUnitsOptions,
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  const cleanKey = opts.idempotencyKey.trim();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const tenantId = opts.tenantId.trim();
  const boxId = normalizeBoxId(opts.boxId);
  const rawUnits = opts.unitHashes.map(normalizeUnitHash);
  const uniqueUnits = Array.from(new Set(rawUnits)).sort();
  const leaseSeconds = opts.leaseDurationSeconds || 90;

  if (rawUnits.length === 0) {
    return {
      outcome: "IN_FLIGHT_CONFLICT",
      message: "At least one unit hash is required to reserve ADD_UNITS.",
      reason: "EMPTY_UNITS",
    };
  }
  if (uniqueUnits.length !== rawUnits.length) {
    return {
      outcome: "IN_FLIGHT_CONFLICT",
      message: "Duplicate unit hashes in a single ADD_UNITS request.",
      reason: "DUPLICATE_UNIT_IN_REQUEST",
    };
  }

  try {
    return await withV3Transaction(async (client) => {
      await expireStaleUnbroadcastOperationsInTx(client, chainId, contractAddress);

      const idemCheck = await checkExistingIdempotencyInTx(client, cleanKey, opts.payloadHash);
      if (idemCheck.action === "RETURN") {
        return idemCheck.result;
      }

      // Discover batch IDs without locks first so canonical lock order is strictly preserved
      const boxMeta = await client.query(
        `SELECT batch_id FROM v3_boxes
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, contractAddress, boxId]
      );
      const unitMeta = await client.query(
        `SELECT DISTINCT batch_id FROM v3_units
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = ANY($3::TEXT[]);`,
        [chainId, contractAddress, uniqueUnits]
      );
      const batchIds: number[] = [];
      for (const r of boxMeta.rows || []) {
        if (Number(r.batch_id) > 0) batchIds.push(Number(r.batch_id));
      }
      for (const r of unitMeta.rows || []) {
        if (Number(r.batch_id) > 0) batchIds.push(Number(r.batch_id));
      }

      // Canonical FOR UPDATE locking order: v3_batches -> v3_boxes -> v3_units
      const { boxes, units } = await lockCanonicalEntitiesInTx(client, {
        chainId,
        contractAddress,
        batchIds,
        boxIds: [boxId],
        unitHashes: uniqueUnits,
      });

      if (boxes.length > 0 && boxes[0].status !== "OPEN") {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Box ${boxId} is in status ${boxes[0].status} and cannot accept units.`,
          reason: "BOX_NOT_OPEN",
        };
      }

      for (const u of units) {
        if (u.status !== "ACTIVE" || (u.box_id && u.box_id !== "0")) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: `Unit ${u.unit_hash} is not eligible for box packing (status=${u.status}, boxId=${u.box_id || "none"}).`,
            reason: "UNIT_NOT_ELIGIBLE",
          };
        }
      }

      // Check conflicting in-flight operations on boxId or any target unitHash
      const boxConflicts = await client.query(
        `SELECT op_type, lease_expires_at FROM v3_operations
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND target_id = $3
           AND op_type IN ('ADD_UNITS', 'REMOVE_UNITS', 'SEAL', 'SHIP', 'RECEIVE', 'CANCEL_SHIPMENT')
           AND status IN ('PENDING', 'SUBMITTED')
           AND idempotency_key <> $4
         LIMIT 1;`,
        [chainId, contractAddress, boxId, cleanKey]
      );
      if (boxConflicts.rows.length > 0) {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Box ${boxId} has an active in-flight ${boxConflicts.rows[0].op_type} operation.`,
          reason: "BOX_OP_IN_FLIGHT",
          leaseExpiresAt: new Date(boxConflicts.rows[0].lease_expires_at),
          isSameKey: false,
        };
      }

      const unitConflicts = await client.query(
        `SELECT op_type, target_id, lease_expires_at FROM v3_operations
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND target_id = ANY($3::TEXT[])
           AND op_type IN ('SELL', 'QUARANTINE', 'RELEASE_QUARANTINE')
           AND status IN ('PENDING', 'SUBMITTED')
           AND idempotency_key <> $4
         LIMIT 1;`,
        [chainId, contractAddress, uniqueUnits, cleanKey]
      );
      if (unitConflicts.rows.length > 0) {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Unit ${unitConflicts.rows[0].target_id} has an active in-flight ${unitConflicts.rows[0].op_type} operation.`,
          reason: "UNIT_OP_IN_FLIGHT",
          leaseExpiresAt: new Date(unitConflicts.rows[0].lease_expires_at),
          isSameKey: false,
        };
      }

      // Check existing active v3_box_members rows
      const existingMembers = await client.query(
        `SELECT box_id, unit_hash FROM v3_box_members
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND unit_hash = ANY($3::TEXT[])
           AND active = TRUE
         LIMIT 1;`,
        [chainId, contractAddress, uniqueUnits]
      );
      if (existingMembers.rows.length > 0) {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Unit ${existingMembers.rows[0].unit_hash} already has an active box membership in box ${existingMembers.rows[0].box_id}.`,
          reason: "UNIT_ALREADY_IN_BOX",
          isSameKey: false,
        };
      }

      const op = await insertOrRetryOperationInTx(client, {
        cleanKey,
        chainId,
        contractAddress,
        tenantId,
        opType: "ADD_UNITS",
        targetId: boxId,
        payloadHash: opts.payloadHash,
        leaseSeconds,
        retryExisting: idemCheck.retryExisting,
      });

      const pendingTxTag = `pending:${cleanKey}`;
      for (const unitHash of uniqueUnits) {
        await client.query(
          `INSERT INTO v3_box_members (
             chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, TRUE, 0, $5, NOW(), NOW());`,
          [chainId, contractAddress, boxId, unitHash, pendingTxTag]
        );
      }

      return {
        outcome: "ACQUIRED",
        operation: op,
        claimedMembers: uniqueUnits,
      };
    }, customPool);
  } catch (err: any) {
    if (err?.code === "23505") {
      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: "Unit already claimed by a concurrent box add operation.",
        reason: "UNIQUE_ACTIVE_MEMBERSHIP_CONFLICT",
        isSameKey: false,
      };
    }
    throw err;
  }
}

export async function rollbackBoxAddUnits(
  opts: {
    idempotencyKey: string;
    chainId: number;
    contractAddress: string;
    boxId?: string;
    unitHashes?: string[];
    errorMessage?: string;
  },
  customPool?: AnyPgPool | null
): Promise<void> {
  const cleanKey = opts.idempotencyKey.trim();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const pendingTxTag = `pending:${cleanKey}`;

  await withV3Transaction(async (client) => {
    await client.query(
      `DELETE FROM v3_box_members
       WHERE chain_id = $1
         AND LOWER(contract_address) = $2
         AND added_block = 0
         AND added_tx_hash = $3;`,
      [chainId, contractAddress, pendingTxTag]
    );

    if (opts.errorMessage) {
      await client.query(
        `UPDATE v3_operations
         SET status = 'FAILED', error_message = $2, updated_at = NOW()
         WHERE idempotency_key = $1;`,
        [cleanKey, opts.errorMessage]
      );
    } else {
      await client.query(
        `DELETE FROM v3_operations
         WHERE idempotency_key = $1 AND status = 'PENDING';`,
        [cleanKey]
      );
    }
  }, customPool);
}

async function reserveBoxScopedOperation(
  opts: V3BaseReservationOptions & {
    opType: "SEAL" | "SHIP" | "CANCEL_SHIPMENT" | "RECEIVE" | "REMOVE_UNITS";
    boxId: string;
    targetUnitHashes?: string[];
  },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  const cleanKey = opts.idempotencyKey.trim();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const tenantId = opts.tenantId.trim();
  const boxId = normalizeBoxId(opts.boxId);
  const leaseSeconds = opts.leaseDurationSeconds || 90;

  try {
    return await withV3Transaction(async (client) => {
      await expireStaleUnbroadcastOperationsInTx(client, chainId, contractAddress);

      const idemCheck = await checkExistingIdempotencyInTx(client, cleanKey, opts.payloadHash);
      if (idemCheck.action === "RETURN") {
        return idemCheck.result;
      }

      // Discover batchId and active member unit hashes for canonical locking
      const boxMeta = await client.query(
        `SELECT batch_id FROM v3_boxes
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, contractAddress, boxId]
      );
      const memberRes = await client.query(
        `SELECT unit_hash FROM v3_box_members
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3 AND active = TRUE
         ORDER BY unit_hash ASC;`,
        [chainId, contractAddress, boxId]
      );
      const unitRes = await client.query(
        `SELECT unit_hash, batch_id FROM v3_units
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3
         ORDER BY unit_hash ASC;`,
        [chainId, contractAddress, boxId]
      );

      const batchIds: number[] = [];
      for (const r of boxMeta.rows || []) {
        if (Number(r.batch_id) > 0) batchIds.push(Number(r.batch_id));
      }
      for (const r of unitRes.rows || []) {
        if (Number(r.batch_id) > 0) batchIds.push(Number(r.batch_id));
      }

      const memberUnitHashes = Array.from(
        new Set([
          ...(memberRes.rows || []).map((r: any) => normalizeUnitHash(r.unit_hash)),
          ...(unitRes.rows || []).map((r: any) => normalizeUnitHash(r.unit_hash)),
          ...(opts.targetUnitHashes || []).map(normalizeUnitHash),
        ])
      ).sort();

      // Canonical FOR UPDATE locking order: v3_batches -> v3_boxes -> v3_units
      await lockCanonicalEntitiesInTx(client, {
        chainId,
        contractAddress,
        batchIds,
        boxIds: [boxId],
        unitHashes: memberUnitHashes,
      });

      // Check box-scoped cross-operation conflicts
      const boxConflicts = await client.query(
        `SELECT op_type, lease_expires_at FROM v3_operations
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND target_id = $3
           AND op_type IN ('ADD_UNITS', 'REMOVE_UNITS', 'SEAL', 'SHIP', 'RECEIVE', 'CANCEL_SHIPMENT')
           AND status IN ('PENDING', 'SUBMITTED')
           AND idempotency_key <> $4
         LIMIT 1;`,
        [chainId, contractAddress, boxId, cleanKey]
      );
      if (boxConflicts.rows.length > 0) {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Box ${boxId} already has an active ${boxConflicts.rows[0].op_type} operation in flight.`,
          reason: "BOX_OP_IN_FLIGHT",
          leaseExpiresAt: new Date(boxConflicts.rows[0].lease_expires_at),
          isSameKey: false,
        };
      }

      // Check any in-flight SELL/QUARANTINE on member units of this box
      if (memberUnitHashes.length > 0) {
        const unitConflicts = await client.query(
          `SELECT op_type, target_id, lease_expires_at FROM v3_operations
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND target_id = ANY($3::TEXT[])
             AND op_type IN ('SELL', 'QUARANTINE', 'RELEASE_QUARANTINE')
             AND status IN ('PENDING', 'SUBMITTED')
             AND idempotency_key <> $4
           LIMIT 1;`,
          [chainId, contractAddress, memberUnitHashes, cleanKey]
        );
        if (unitConflicts.rows.length > 0) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: `Member unit ${unitConflicts.rows[0].target_id} has an active ${unitConflicts.rows[0].op_type} operation in flight.`,
            reason: "MEMBER_UNIT_OP_IN_FLIGHT",
            leaseExpiresAt: new Date(unitConflicts.rows[0].lease_expires_at),
            isSameKey: false,
          };
        }
      }

      const op = await insertOrRetryOperationInTx(client, {
        cleanKey,
        chainId,
        contractAddress,
        tenantId,
        opType: opts.opType,
        targetId: boxId,
        payloadHash: opts.payloadHash,
        leaseSeconds,
        retryExisting: idemCheck.retryExisting,
      });

      return { outcome: "ACQUIRED", operation: op };
    }, customPool);
  } catch (err: any) {
    if (err?.code === "23505") {
      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: `Concurrent ${opts.opType} lock active for box ${boxId}.`,
        isSameKey: false,
      };
    }
    throw err;
  }
}

export async function reserveSealBox(
  opts: V3BaseReservationOptions & { boxId: string },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  return reserveBoxScopedOperation({ ...opts, opType: "SEAL" }, customPool);
}

export async function reserveShipBox(
  opts: V3BaseReservationOptions & { boxId: string },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  return reserveBoxScopedOperation({ ...opts, opType: "SHIP" }, customPool);
}

export async function reserveCancelShipment(
  opts: V3BaseReservationOptions & { boxId: string },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  return reserveBoxScopedOperation({ ...opts, opType: "CANCEL_SHIPMENT" }, customPool);
}

export async function reserveReceiveBox(
  opts: V3BaseReservationOptions & { boxId: string },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  return reserveBoxScopedOperation({ ...opts, opType: "RECEIVE" }, customPool);
}

export async function reserveRemoveUnits(
  opts: V3BaseReservationOptions & { boxId: string; unitHashes: string[] },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  return reserveBoxScopedOperation(
    { ...opts, opType: "REMOVE_UNITS", targetUnitHashes: opts.unitHashes },
    customPool
  );
}

export async function reserveSellUnit(
  opts: V3BaseReservationOptions & { unitHash: string },
  customPool?: AnyPgPool | null
): Promise<V3ReservationOutcome> {
  const cleanKey = opts.idempotencyKey.trim();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const tenantId = opts.tenantId.trim();
  const unitHash = normalizeUnitHash(opts.unitHash);
  const leaseSeconds = opts.leaseDurationSeconds || 90;

  try {
    return await withV3Transaction(async (client) => {
      await expireStaleUnbroadcastOperationsInTx(client, chainId, contractAddress);

      const idemCheck = await checkExistingIdempotencyInTx(client, cleanKey, opts.payloadHash);
      if (idemCheck.action === "RETURN") {
        return idemCheck.result;
      }

      // Discover batchId and boxId (including active v3_box_members claim) before canonical locking
      const unitMeta = await client.query(
        `SELECT batch_id, box_id FROM v3_units
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
        [chainId, contractAddress, unitHash]
      );
      const memberMeta = await client.query(
        `SELECT box_id FROM v3_box_members
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3 AND active = TRUE
         LIMIT 1;`,
        [chainId, contractAddress, unitHash]
      );

      const batchIds: number[] = [];
      const boxIds: string[] = [];
      if (unitMeta.rows.length > 0) {
        if (Number(unitMeta.rows[0].batch_id) > 0) {
          batchIds.push(Number(unitMeta.rows[0].batch_id));
        }
        if (unitMeta.rows[0].box_id && unitMeta.rows[0].box_id !== "0") {
          boxIds.push(normalizeBoxId(unitMeta.rows[0].box_id));
        }
      }
      if (memberMeta.rows.length > 0 && memberMeta.rows[0].box_id && memberMeta.rows[0].box_id !== "0") {
        boxIds.push(normalizeBoxId(memberMeta.rows[0].box_id));
      }

      const uniqueBoxIds = Array.from(new Set(boxIds));

      // Canonical FOR UPDATE locking order: v3_batches -> v3_boxes -> v3_units
      await lockCanonicalEntitiesInTx(client, {
        chainId,
        contractAddress,
        batchIds,
        boxIds: uniqueBoxIds,
        unitHashes: [unitHash],
      });

      // Check direct unit-scoped conflicts
      const unitConflicts = await client.query(
        `SELECT op_type, lease_expires_at FROM v3_operations
         WHERE chain_id = $1
           AND LOWER(contract_address) = $2
           AND target_id = $3
           AND op_type IN ('SELL', 'QUARANTINE', 'RELEASE_QUARANTINE')
           AND status IN ('PENDING', 'SUBMITTED')
           AND idempotency_key <> $4
         LIMIT 1;`,
        [chainId, contractAddress, unitHash, cleanKey]
      );
      if (unitConflicts.rows.length > 0) {
        return {
          outcome: "IN_FLIGHT_CONFLICT",
          message: `Unit ${unitHash} already has an active ${unitConflicts.rows[0].op_type} operation in flight.`,
          reason: "UNIT_OP_IN_FLIGHT",
          leaseExpiresAt: new Date(unitConflicts.rows[0].lease_expires_at),
          isSameKey: false,
        };
      }

      // Check box-scoped conflicts if unit belongs to (or is claimed by) a box
      if (uniqueBoxIds.length > 0) {
        const boxConflicts = await client.query(
          `SELECT op_type, target_id, lease_expires_at FROM v3_operations
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND target_id = ANY($3::TEXT[])
             AND op_type IN ('ADD_UNITS', 'REMOVE_UNITS', 'SEAL', 'SHIP', 'RECEIVE', 'CANCEL_SHIPMENT')
             AND status IN ('PENDING', 'SUBMITTED')
             AND idempotency_key <> $4
           LIMIT 1;`,
          [chainId, contractAddress, uniqueBoxIds, cleanKey]
        );
        if (boxConflicts.rows.length > 0) {
          return {
            outcome: "IN_FLIGHT_CONFLICT",
            message: `Parent box ${boxConflicts.rows[0].target_id} has an active ${boxConflicts.rows[0].op_type} operation in flight.`,
            reason: "BOX_OP_IN_FLIGHT",
            leaseExpiresAt: new Date(boxConflicts.rows[0].lease_expires_at),
            isSameKey: false,
          };
        }
      }

      const op = await insertOrRetryOperationInTx(client, {
        cleanKey,
        chainId,
        contractAddress,
        tenantId,
        opType: "SELL",
        targetId: unitHash,
        payloadHash: opts.payloadHash,
        leaseSeconds,
        retryExisting: idemCheck.retryExisting,
      });

      return { outcome: "ACQUIRED", operation: op };
    }, customPool);
  } catch (err: any) {
    if (err?.code === "23505") {
      return {
        outcome: "IN_FLIGHT_CONFLICT",
        message: `Unit sale already in progress for ${unitHash}.`,
        isSameKey: false,
      };
    }
    throw err;
  }
}

// --- Receive Sessions CRUD ---

export async function createReceiveSession(
  opts: {
    sessionId?: string;
    chainId: number;
    contractAddress: string;
    tenantId: string;
    boxId: string;
    receiverAddress: string;
    mode: V3ReceiveMode;
    sampledTargets?: string[];
    expectedCount: number;
  },
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord> {
  const pool = requireV3Pool(customPool);
  const sessionId = opts.sessionId || crypto.randomUUID();
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const boxId = normalizeBoxId(opts.boxId);
  const receiverAddress = normalizeAddress(opts.receiverAddress);
  const sampledTargets = (opts.sampledTargets || []).map(normalizeUnitHash);

  try {
    const res = await pool.query(
      `INSERT INTO v3_receive_sessions (
         session_id, chain_id, contract_address, tenant_id, box_id, receiver_address,
         mode, sampled_targets, scanned_units, expected_count, status, created_at, updated_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, '[]'::jsonb, $9, 'OPEN', NOW(), NOW())
       RETURNING *;`,
      [
        sessionId,
        chainId,
        contractAddress,
        opts.tenantId.trim(),
        boxId,
        receiverAddress,
        opts.mode,
        JSON.stringify(sampledTargets),
        opts.expectedCount,
      ]
    );
    return mapReceiveSessionRow(res.rows[0]);
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to create receive session: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function getReceiveSession(
  sessionId: string,
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_receive_sessions WHERE session_id = $1 LIMIT 1;`,
      [sessionId]
    );
    return res.rows.length > 0 ? mapReceiveSessionRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to read receive session: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function addReceiveSessionScan(
  opts: {
    sessionId: string;
    tenantId: string;
    unitHash: string;
  },
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord | null> {
  const normUnit = normalizeUnitHash(opts.unitHash);
  return withV3Transaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM v3_receive_sessions
       WHERE session_id = $1 AND tenant_id = $2
       FOR UPDATE;`,
      [opts.sessionId, opts.tenantId.trim()]
    );
    if (res.rows.length === 0) return null;
    const session = mapReceiveSessionRow(res.rows[0]);
    if (session.status !== "OPEN") {
      return session;
    }
    const scannedSet = new Set(session.scannedUnits.map(normalizeUnitHash));
    scannedSet.add(normUnit);
    const updatedScanned = Array.from(scannedSet);

    const upd = await client.query(
      `UPDATE v3_receive_sessions
       SET scanned_units = $2::jsonb, updated_at = NOW()
       WHERE session_id = $1
       RETURNING *;`,
      [opts.sessionId, JSON.stringify(updatedScanned)]
    );
    return mapReceiveSessionRow(upd.rows[0]);
  }, customPool);
}

export async function escalateReceiveSession(
  sessionId: string,
  tenantId: string,
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `UPDATE v3_receive_sessions
       SET mode = 'VERIFIED', updated_at = NOW()
       WHERE session_id = $1 AND tenant_id = $2 AND status = 'OPEN'
       RETURNING *;`,
      [sessionId, tenantId.trim()]
    );
    return res.rows.length > 0 ? mapReceiveSessionRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to escalate receive session: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function updateReceiveSessionStatus(
  opts: {
    sessionId: string;
    tenantId: string;
    status: V3ReceiveSessionStatus;
    txHash?: string | null;
    expectedStatus?: V3ReceiveSessionStatus;
  },
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord | null> {
  const pool = requireV3Pool(customPool);
  try {
    const res = await pool.query(
      `UPDATE v3_receive_sessions
       SET status = $3,
           tx_hash = COALESCE($4, tx_hash),
           updated_at = NOW()
       WHERE session_id = $1
         AND tenant_id = $2
         AND ($5::varchar IS NULL OR status = $5)
       RETURNING *;`,
      [
        opts.sessionId,
        opts.tenantId.trim(),
        opts.status,
        opts.txHash ? opts.txHash.toLowerCase() : null,
        opts.expectedStatus ?? null,
      ]
    );
    return res.rows.length > 0 ? mapReceiveSessionRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to update receive session status: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function updateSubmittingReceiveSessionByBox(
  opts: {
    chainId: number;
    contractAddress: string;
    tenantId: string;
    boxId: string;
    status: "COMPLETED" | "OPEN";
    txHash?: string | null;
  },
  customPool?: AnyPgPool | null
): Promise<V3ReceiveSessionRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(opts.contractAddress);
  const normBoxId = normalizeBoxId(opts.boxId);
  try {
    const res = await pool.query(
      `UPDATE v3_receive_sessions
       SET status = $5,
           tx_hash = COALESCE($6, tx_hash),
           updated_at = NOW()
       WHERE chain_id = $1
         AND LOWER(contract_address) = $2
         AND tenant_id = $3
         AND box_id = $4
         AND status = 'SUBMITTING'
       RETURNING *;`,
      [
        opts.chainId,
        normContract,
        opts.tenantId.trim(),
        normBoxId,
        opts.status,
        opts.txHash ? opts.txHash.toLowerCase() : null,
      ]
    );
    return res.rows.length > 0 ? mapReceiveSessionRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to update submitting receive session: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

// --- Partner Receive Policy Lookup ---

export async function getPartnerReceivePolicy(
  tenantId: string,
  partnerAddress: string,
  customPool?: AnyPgPool | null
): Promise<V3PartnerReceivePolicyRecord> {
  const pool = requireV3Pool(customPool);
  const cleanTenant = tenantId.trim();
  const cleanPartner = normalizeAddress(partnerAddress);
  try {
    const res = await pool.query(
      `SELECT tenant_id, partner_address, allowed_modes, updated_at
       FROM v3_partner_receive_policies
       WHERE tenant_id = $1 AND LOWER(partner_address) = $2
       LIMIT 1;`,
      [cleanTenant, cleanPartner]
    );
    if (res.rows.length > 0) {
      const r = res.rows[0];
      return {
        tenantId: r.tenant_id,
        partnerAddress: normalizeAddress(r.partner_address),
        allowedModes: (r.allowed_modes || ["VERIFIED"]) as V3ReceiveMode[],
        updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
      };
    }
    return {
      tenantId: cleanTenant,
      partnerAddress: cleanPartner,
      allowedModes: ["VERIFIED"],
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to fetch partner receive policy: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

export async function upsertPartnerReceivePolicy(
  tenantId: string,
  partnerAddress: string,
  allowedModes: V3ReceiveMode[],
  customPool?: AnyPgPool | null
): Promise<V3PartnerReceivePolicyRecord> {
  const pool = requireV3Pool(customPool);
  const cleanTenant = tenantId.trim();
  const cleanPartner = normalizeAddress(partnerAddress);
  const modes = allowedModes.length > 0 ? allowedModes : (["VERIFIED"] as V3ReceiveMode[]);
  try {
    const res = await pool.query(
      `INSERT INTO v3_partner_receive_policies (tenant_id, partner_address, allowed_modes, updated_at)
       VALUES ($1, $2, $3::TEXT[], NOW())
       ON CONFLICT (tenant_id, partner_address) DO UPDATE SET
         allowed_modes = EXCLUDED.allowed_modes,
         updated_at = NOW()
       RETURNING *;`,
      [cleanTenant, cleanPartner, modes]
    );
    const r = res.rows[0];
    return {
      tenantId: r.tenant_id,
      partnerAddress: normalizeAddress(r.partner_address),
      allowedModes: r.allowed_modes as V3ReceiveMode[],
      updatedAt: new Date(r.updated_at).toISOString(),
    };
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to upsert partner receive policy: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}

// --- Projection Query Helpers ---

function mapBatchRow(r: any): V3BatchRecord {
  return {
    chainId: Number(r.chain_id),
    contractAddress: normalizeAddress(r.contract_address),
    batchId: Number(r.batch_id),
    gtinHash: normalizeUnitHash(r.gtin_hash),
    lotHash: normalizeUnitHash(r.lot_hash),
    gtin: r.gtin || null,
    lot: r.lot || null,
    expiry: Number(r.expiry),
    declaredCount: Number(r.declared_count),
    manufacturer: normalizeAddress(r.manufacturer),
    status: r.status as V3BatchStatus,
    recalled: Boolean(r.recalled),
    registeredCount: Number(r.registered_count),
    activeCount: Number(r.active_count),
    soldCount: Number(r.sold_count),
    quarantinedCount: Number(r.quarantined_count),
    recallClearPending: Boolean(r.recall_clear_pending),
    recallClearAfter: Number(r.recall_clear_after || 0),
    createdBlock: Number(r.created_block),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapBoxRow(r: any): V3BoxRecord {
  return {
    chainId: Number(r.chain_id),
    contractAddress: normalizeAddress(r.contract_address),
    boxId: normalizeBoxId(r.box_id),
    parentBoxId: normalizeBoxId(r.parent_box_id || "0"),
    sscc: r.sscc || null,
    batchId: Number(r.batch_id),
    ownerAddress: normalizeAddress(r.owner_address),
    intendedReceiver: r.intended_receiver ? normalizeAddress(r.intended_receiver) : null,
    status: r.status as V3BoxStatus,
    preShipStatus: r.pre_ship_status || null,
    memberCount: Number(r.member_count),
    receiveNonce: Number(r.receive_nonce),
    updatedBlock: Number(r.updated_block),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

function mapUnitRow(r: any): V3UnitRecord {
  return {
    chainId: Number(r.chain_id),
    contractAddress: normalizeAddress(r.contract_address),
    unitHash: normalizeUnitHash(r.unit_hash),
    batchId: Number(r.batch_id),
    status: r.status as V3UnitStatus,
    ownerAddress: normalizeAddress(r.owner_address),
    effectiveOwner: normalizeAddress(r.effective_owner || r.owner_address),
    boxId: r.box_id && r.box_id !== "0" ? normalizeBoxId(r.box_id) : null,
    boxStatus: r.box_status ? (r.box_status as V3BoxStatus) : null,
    batchRecalled: r.batch_recalled !== undefined ? Boolean(r.batch_recalled) : undefined,
    batchExpiry: r.batch_expiry !== undefined ? Number(r.batch_expiry) : undefined,
    remainingCount:
      r.remaining_count !== null && r.remaining_count !== undefined
        ? Number(r.remaining_count)
        : null,
    updatedBlock: Number(r.updated_block),
    updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
  };
}

export async function getV3Batch(
  chainId: number,
  contractAddress: string,
  batchId: number,
  customPool?: AnyPgPool | null
): Promise<V3BatchRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_batches
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3
       LIMIT 1;`,
      [chainId, normContract, batchId]
    );
    return res.rows.length > 0 ? mapBatchRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 batch: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function listV3Batches(
  chainId: number,
  contractAddress: string,
  filter?: { manufacturer?: string; limit?: number; offset?: number },
  customPool?: AnyPgPool | null
): Promise<V3BatchRecord[]> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const limit = Math.min(Math.max(filter?.limit || 50, 1), 200);
  const offset = Math.max(filter?.offset || 0, 0);

  try {
    const params: any[] = [chainId, normContract];
    let where = `WHERE chain_id = $1 AND LOWER(contract_address) = $2`;
    if (filter?.manufacturer) {
      params.push(normalizeAddress(filter.manufacturer));
      where += ` AND LOWER(manufacturer) = $${params.length}`;
    }
    params.push(limit, offset);
    const res = await pool.query(
      `SELECT * FROM v3_batches ${where}
       ORDER BY batch_id DESC
       LIMIT $${params.length - 1} OFFSET $${params.length};`,
      params
    );
    return (res.rows || []).map(mapBatchRow);
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to list v3 batches: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getV3Box(
  chainId: number,
  contractAddress: string,
  boxId: string,
  customPool?: AnyPgPool | null
): Promise<V3BoxRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const normBoxId = normalizeBoxId(boxId);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_boxes
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3
       LIMIT 1;`,
      [chainId, normContract, normBoxId]
    );
    return res.rows.length > 0 ? mapBoxRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 box: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getV3BoxBySscc(
  chainId: number,
  contractAddress: string,
  sscc: string,
  customPool?: AnyPgPool | null
): Promise<V3BoxRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_boxes
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND sscc = $3
       LIMIT 1;`,
      [chainId, normContract, sscc.trim()]
    );
    return res.rows.length > 0 ? mapBoxRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 box by SSCC: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function setV3BoxSscc(
  chainId: number,
  contractAddress: string,
  boxId: string,
  sscc: string,
  customPool?: AnyPgPool | null,
  opts?: { ownerAddress?: string; blockNumber?: number }
): Promise<V3BoxRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const normBoxId = normalizeBoxId(boxId);
  const ownerAddress = opts?.ownerAddress
    ? normalizeAddress(opts.ownerAddress)
    : "0x0000000000000000000000000000000000000000";
  const blockNumber = Number.isFinite(opts?.blockNumber) ? Number(opts?.blockNumber) : 0;
  try {
    const res = await pool.query(
      `INSERT INTO v3_boxes (
         chain_id, contract_address, box_id, parent_box_id, sscc, batch_id,
         owner_address, intended_receiver, status, pre_ship_status,
         member_count, receive_nonce, updated_block, updated_at
       ) VALUES ($1, $2, $3, '0', $4, 0, $5, NULL, 'OPEN', NULL, 0, 0, $6, NOW())
       ON CONFLICT (chain_id, contract_address, box_id) DO UPDATE SET
         sscc = EXCLUDED.sscc,
         updated_at = NOW()
       RETURNING *;`,
      [chainId, normContract, normBoxId, sscc.trim(), ownerAddress, blockNumber]
    );
    return res.rows.length > 0 ? mapBoxRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to set v3 box SSCC: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function listV3Boxes(
  chainId: number,
  contractAddress: string,
  filter?: { ownerAddress?: string; intendedReceiver?: string; status?: V3BoxStatus; limit?: number; offset?: number },
  customPool?: AnyPgPool | null
): Promise<V3BoxRecord[]> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const limit = Math.min(Math.max(filter?.limit || 50, 1), 200);
  const offset = Math.max(filter?.offset || 0, 0);

  try {
    const params: any[] = [chainId, normContract];
    let where = `WHERE chain_id = $1 AND LOWER(contract_address) = $2`;
    if (filter?.ownerAddress) {
      params.push(normalizeAddress(filter.ownerAddress));
      where += ` AND LOWER(owner_address) = $${params.length}`;
    }
    if (filter?.intendedReceiver) {
      params.push(normalizeAddress(filter.intendedReceiver));
      where += ` AND LOWER(intended_receiver) = $${params.length}`;
    }
    if (filter?.status) {
      params.push(filter.status);
      where += ` AND status = $${params.length}`;
    }
    params.push(limit, offset);
    const res = await pool.query(
      `SELECT * FROM v3_boxes ${where}
       ORDER BY updated_block DESC, box_id ASC
       LIMIT $${params.length - 1} OFFSET $${params.length};`,
      params
    );
    return (res.rows || []).map(mapBoxRow);
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to list v3 boxes: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getV3BoxActiveMembers(
  chainId: number,
  contractAddress: string,
  boxId: string,
  customPool?: AnyPgPool | null
): Promise<V3BoxMemberRecord[]> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_box_members
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3 AND active = TRUE
       ORDER BY unit_hash ASC;`,
      [chainId, normContract, normalizeBoxId(boxId)]
    );
    return (res.rows || []).map((r: any) => ({
      id: Number(r.id),
      chainId: Number(r.chain_id),
      contractAddress: normalizeAddress(r.contract_address),
      boxId: normalizeBoxId(r.box_id),
      unitHash: normalizeUnitHash(r.unit_hash),
      active: Boolean(r.active),
      addedBlock: Number(r.added_block),
      addedTxHash: normalizeUnitHash(r.added_tx_hash),
      removedBlock: r.removed_block !== null ? Number(r.removed_block) : null,
      removedTxHash: r.removed_tx_hash ? normalizeUnitHash(r.removed_tx_hash) : null,
      removedReason: r.removed_reason || null,
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
      updatedAt: r.updated_at ? new Date(r.updated_at).toISOString() : new Date().toISOString(),
    }));
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 box members: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getV3Unit(
  chainId: number,
  contractAddress: string,
  unitHash: string,
  customPool?: AnyPgPool | null
): Promise<V3UnitRecord | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const normHash = normalizeUnitHash(unitHash);
  try {
    const res = await pool.query(
      `SELECT u.*,
              COALESCE(b.owner_address, u.owner_address) AS effective_owner,
              b.status AS box_status,
              bt.recalled AS batch_recalled,
              bt.expiry AS batch_expiry
       FROM v3_units u
       LEFT JOIN v3_boxes b
         ON b.chain_id = u.chain_id
        AND LOWER(b.contract_address) = LOWER(u.contract_address)
        AND b.box_id = u.box_id
       LEFT JOIN v3_batches bt
         ON bt.chain_id = u.chain_id
        AND LOWER(bt.contract_address) = LOWER(u.contract_address)
        AND bt.batch_id = u.batch_id
       WHERE u.chain_id = $1 AND LOWER(u.contract_address) = $2 AND LOWER(u.unit_hash) = $3
       LIMIT 1;`,
      [chainId, normContract, normHash]
    );
    return res.rows.length > 0 ? mapUnitRow(res.rows[0]) : null;
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 unit: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getV3UnitHistory(
  chainId: number,
  contractAddress: string,
  unitHash: string,
  customPool?: AnyPgPool | null
): Promise<V3EventRecord[]> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  const normHash = normalizeUnitHash(unitHash);
  try {
    const res = await pool.query(
      `SELECT * FROM v3_events
       WHERE chain_id = $1
         AND LOWER(contract_address) = $2
         AND (
           LOWER(unit_hash) = $3
           OR (payload->'unitHashes') ? $3
           OR (payload->'exceptionUnits') ? $3
         )
       ORDER BY block_number ASC, log_index ASC;`,
      [chainId, normContract, normHash]
    );
    return (res.rows || []).map((r: any) => ({
      id: Number(r.id),
      chainId: Number(r.chain_id),
      contractAddress: normalizeAddress(r.contract_address),
      txHash: normalizeUnitHash(r.tx_hash),
      logIndex: Number(r.log_index),
      blockNumber: Number(r.block_number),
      blockHash: normalizeUnitHash(r.block_hash),
      eventName: r.event_name,
      batchId: r.batch_id !== null ? Number(r.batch_id) : null,
      boxId: r.box_id || null,
      unitHash: r.unit_hash ? normalizeUnitHash(r.unit_hash) : null,
      actorAddress: r.actor_address ? normalizeAddress(r.actor_address) : null,
      targetAddress: r.target_address ? normalizeAddress(r.target_address) : null,
      payload: r.payload || {},
      createdAt: r.created_at ? new Date(r.created_at).toISOString() : new Date().toISOString(),
    }));
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(`Failed to query v3 unit history: ${(err as Error)?.message || err}`);
    }
    throw err;
  }
}

export async function getLastV3IndexedBlock(
  chainId: number,
  contractAddress: string,
  customPool?: AnyPgPool | null
): Promise<{ blockNumber: number; blockHash: string; parentHash: string } | null> {
  const pool = requireV3Pool(customPool);
  const normContract = normalizeAddress(contractAddress);
  try {
    const res = await pool.query(
      `SELECT block_number, block_hash, parent_hash
       FROM v3_indexed_blocks
       WHERE chain_id = $1 AND LOWER(contract_address) = $2
       ORDER BY block_number DESC
       LIMIT 1;`,
      [chainId, normContract]
    );
    if (res.rows.length === 0) return null;
    return {
      blockNumber: Number(res.rows[0].block_number),
      blockHash: normalizeUnitHash(res.rows[0].block_hash),
      parentHash: normalizeUnitHash(res.rows[0].parent_hash),
    };
  } catch (err) {
    if (isConnectionOrStoreError(err)) {
      throw new DurableStoreUnavailable(
        `Failed to query last v3 indexed block: ${(err as Error)?.message || err}`
      );
    }
    throw err;
  }
}
