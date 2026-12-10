import crypto from "crypto";
import { ethers } from "ethers";
import { Pool as PgPool } from "pg";
import {
  withV3Transaction,
  requireV3Pool,
  normalizeAddress,
  normalizeUnitHash,
  normalizeBoxId,
} from "../../frontend/src/lib/v3/db";
import {
  rebuildV3ProjectionsFromEventsInTx,
  restoreV3OffchainMetadataInTx,
  snapshotV3OffchainMetadataInTx,
  syncV3ChainEvents,
  wipeV3ProjectionsInTx,
} from "../../frontend/src/lib/v3/indexer";
import type { AnyPgPool } from "../../frontend/src/lib/db";

export const V3_READ_ABI = [
  "function batchCounter() view returns (uint32)",
  "function effectiveOwner(bytes32 unitHash) view returns (address)",
  "function unitInfo(bytes32 unitHash) view returns (uint32 batchId, address owner, uint128 boxId, uint8 status, bool batchRecalled, uint48 expiry)",
  "function boxInfo(uint128 boxId) view returns (address owner, address intendedReceiver, uint32 batchId, uint32 memberCount, uint8 status, uint8 preShipStatus, uint64 receiveNonce, uint128 parentBoxId)",
  "function batchInfo(uint32 batchId) view returns (bytes32 gtinHash, bytes32 lotHash, address manufacturer, uint48 expiry, uint8 status, bool recalled, uint32 declaredCount, uint32 registeredCount, uint32 activeCount, uint32 soldCount, uint32 quarantinedCount, bool recallClearPending, uint48 recallClearAfter)",
] as const;

export interface CanonicalBatchState {
  batchId: number;
  gtinHash: string;
  lotHash: string;
  manufacturer: string;
  expiry: number;
  status: string;
  recalled: boolean;
  declaredCount: number;
  registeredCount: number;
  activeCount: number;
  soldCount: number;
  quarantinedCount: number;
  recallClearPending: boolean;
  recallClearAfter: number;
}

export interface CanonicalBoxState {
  boxId: string;
  parentBoxId: string;
  batchId: number;
  ownerAddress: string;
  intendedReceiver: string | null;
  status: string;
  preShipStatus: string | null;
  memberCount: number;
  receiveNonce: number;
}

export interface CanonicalUnitState {
  unitHash: string;
  batchId: number;
  status: string;
  effectiveOwner: string;
  boxId: string | null;
}

export interface V3ProjectionSnapshot {
  batches: CanonicalBatchState[];
  boxes: CanonicalBoxState[];
  units: CanonicalUnitState[];
}

export interface V3RebuildResult {
  ok: boolean;
  replayedEvents: number;
  dbChecksum: string;
  chainChecksum?: string;
  counts: {
    batches: number;
    boxes: number;
    units: number;
  };
  mismatches: Array<{
    entity: "batch" | "box" | "unit" | "checksum" | "batchCounter";
    id: string;
    field: string;
    dbValue: unknown;
    chainValue: unknown;
  }>;
}

function batchStatusCodeToStr(code: number): "OPEN" | "CLOSED" {
  return Number(code) === 1 ? "CLOSED" : "OPEN";
}

function boxStatusCodeToStr(code: number): "NONE" | "OPEN" | "SEALED" | "SHIPPED" | "RECEIVED" | "CLOSED" {
  switch (Number(code)) {
    case 1:
      return "OPEN";
    case 2:
      return "SEALED";
    case 3:
      return "SHIPPED";
    case 4:
      return "RECEIVED";
    case 5:
      return "CLOSED";
    default:
      return "NONE";
  }
}

function unitStatusCodeToStr(code: number): "NONE" | "ACTIVE" | "SOLD" | "QUARANTINED" {
  switch (Number(code)) {
    case 1:
      return "ACTIVE";
    case 2:
      return "SOLD";
    case 3:
      return "QUARANTINED";
    default:
      return "NONE";
  }
}

export function computeV3StateChecksum(snapshot: V3ProjectionSnapshot): string {
  const canonical = {
    batches: [...snapshot.batches].sort((a, b) => a.batchId - b.batchId),
    boxes: [...snapshot.boxes].sort((a, b) => a.boxId.localeCompare(b.boxId)),
    units: [...snapshot.units].sort((a, b) => a.unitHash.localeCompare(b.unitHash)),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export async function fetchV3DbProjectionSnapshot(
  pool: AnyPgPool,
  chainId: number,
  contractAddress: string
): Promise<V3ProjectionSnapshot> {
  const normContract = normalizeAddress(contractAddress);

  const batchesRes = await pool.query(
    `SELECT * FROM v3_batches
     WHERE chain_id = $1 AND LOWER(contract_address) = $2
     ORDER BY batch_id ASC;`,
    [chainId, normContract]
  );

  const boxesRes = await pool.query(
    `SELECT * FROM v3_boxes
     WHERE chain_id = $1 AND LOWER(contract_address) = $2
     ORDER BY box_id ASC;`,
    [chainId, normContract]
  );

  const unitsRes = await pool.query(
    `SELECT u.unit_hash, u.batch_id, u.status, u.box_id,
            COALESCE(b.owner_address, u.owner_address) AS effective_owner
     FROM v3_units u
     LEFT JOIN v3_boxes b
       ON b.chain_id = u.chain_id
      AND LOWER(b.contract_address) = LOWER(u.contract_address)
      AND b.box_id = u.box_id
     WHERE u.chain_id = $1 AND LOWER(u.contract_address) = $2
     ORDER BY u.unit_hash ASC;`,
    [chainId, normContract]
  );

  const batches: CanonicalBatchState[] = (batchesRes.rows || []).map((r: any) => ({
    batchId: Number(r.batch_id),
    gtinHash: normalizeUnitHash(r.gtin_hash),
    lotHash: normalizeUnitHash(r.lot_hash),
    manufacturer: normalizeAddress(r.manufacturer),
    expiry: Number(r.expiry),
    status: r.status,
    recalled: Boolean(r.recalled),
    declaredCount: Number(r.declared_count),
    registeredCount: Number(r.registered_count),
    activeCount: Number(r.active_count),
    soldCount: Number(r.sold_count),
    quarantinedCount: Number(r.quarantined_count),
    recallClearPending: Boolean(r.recall_clear_pending),
    recallClearAfter: Number(r.recall_clear_after || 0),
  }));

  const boxes: CanonicalBoxState[] = (boxesRes.rows || []).map((r: any) => ({
    boxId: normalizeBoxId(r.box_id),
    parentBoxId: normalizeBoxId(r.parent_box_id || "0"),
    batchId: Number(r.batch_id),
    ownerAddress: normalizeAddress(r.owner_address),
    intendedReceiver: r.intended_receiver ? normalizeAddress(r.intended_receiver) : null,
    status: r.status,
    preShipStatus: r.pre_ship_status || null,
    memberCount: Number(r.member_count),
    receiveNonce: Number(r.receive_nonce),
  }));

  const units: CanonicalUnitState[] = (unitsRes.rows || []).map((r: any) => ({
    unitHash: normalizeUnitHash(r.unit_hash),
    batchId: Number(r.batch_id),
    status: r.status,
    effectiveOwner: normalizeAddress(r.effective_owner),
    boxId: r.box_id && r.box_id !== "0" ? normalizeBoxId(r.box_id) : null,
  }));

  return { batches, boxes, units };
}

export async function rebuildV3Database(opts: {
  chainId: number;
  contractAddress: string;
  pool?: AnyPgPool | null;
  provider?: any;
  contract?: any;
  fromChain?: boolean;
  deploymentBlock?: number;
  verifyChain?: boolean;
}): Promise<V3RebuildResult> {
  const pool = requireV3Pool(opts.pool);
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);

  let replayedEvents = 0;

  if (opts.fromChain) {
    if (!opts.provider) {
      throw new Error("provider is required when fromChain=true");
    }
    const offchainSnapshot = await withV3Transaction(async (client) => {
      const snap = await snapshotV3OffchainMetadataInTx(client, chainId, contractAddress);
      await wipeV3ProjectionsInTx(client, chainId, contractAddress);
      await client.query(
        `DELETE FROM v3_events WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
        [chainId, contractAddress]
      );
      await client.query(
        `DELETE FROM v3_indexed_blocks WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
        [chainId, contractAddress]
      );
      return snap;
    }, pool);

    const syncRes = await syncV3ChainEvents({
      provider: opts.provider,
      chainId,
      contractAddress,
      deploymentBlock: opts.deploymentBlock ?? 0,
      forceFromBlock: opts.deploymentBlock ?? 0,
      pool,
    });
    if (!syncRes.success) {
      throw new Error(syncRes.error || "Chain log replay failed during rebuild");
    }
    await withV3Transaction(async (client) => {
      await restoreV3OffchainMetadataInTx(client, chainId, contractAddress, offchainSnapshot);
    }, pool);
    replayedEvents = syncRes.processedEvents;
  } else {
    replayedEvents = await withV3Transaction(
      (client) => rebuildV3ProjectionsFromEventsInTx(client, chainId, contractAddress),
      pool
    );
  }

  const dbSnapshot = await fetchV3DbProjectionSnapshot(pool, chainId, contractAddress);
  const dbChecksum = computeV3StateChecksum(dbSnapshot);

  const mismatches: V3RebuildResult["mismatches"] = [];
  let chainChecksum: string | undefined;

  if (opts.verifyChain && (opts.contract || opts.provider)) {
    const contract =
      opts.contract || new ethers.Contract(contractAddress, V3_READ_ABI, opts.provider);

    const chainBatchCounter = Number(await contract.batchCounter());
    if (chainBatchCounter !== dbSnapshot.batches.length) {
      mismatches.push({
        entity: "batchCounter",
        id: "0",
        field: "batchCounter",
        dbValue: dbSnapshot.batches.length,
        chainValue: chainBatchCounter,
      });
    }

    const chainBatches: CanonicalBatchState[] = [];
    for (const dbBatch of dbSnapshot.batches) {
      const info = await contract.batchInfo(dbBatch.batchId);
      const cb: CanonicalBatchState = {
        batchId: dbBatch.batchId,
        gtinHash: normalizeUnitHash(info[0]),
        lotHash: normalizeUnitHash(info[1]),
        manufacturer: normalizeAddress(info[2]),
        expiry: Number(info[3]),
        status: batchStatusCodeToStr(Number(info[4])),
        recalled: Boolean(info[5]),
        declaredCount: Number(info[6]),
        registeredCount: Number(info[7]),
        activeCount: Number(info[8]),
        soldCount: Number(info[9]),
        quarantinedCount: Number(info[10]),
        recallClearPending: Boolean(info[11]),
        recallClearAfter: Number(info[12]),
      };
      chainBatches.push(cb);
      for (const key of Object.keys(cb) as Array<keyof CanonicalBatchState>) {
        if (dbBatch[key] !== cb[key]) {
          mismatches.push({
            entity: "batch",
            id: String(dbBatch.batchId),
            field: key,
            dbValue: dbBatch[key],
            chainValue: cb[key],
          });
        }
      }
    }

    const chainBoxes: CanonicalBoxState[] = [];
    for (const dbBox of dbSnapshot.boxes) {
      const info = await contract.boxInfo(BigInt(dbBox.boxId));
      const intended = normalizeAddress(info[1]);
      const preShipCode = Number(info[5]);
      const cb: CanonicalBoxState = {
        boxId: dbBox.boxId,
        parentBoxId: normalizeBoxId(info[7]),
        batchId: Number(info[2]),
        ownerAddress: normalizeAddress(info[0]),
        intendedReceiver: intended === ethers.ZeroAddress ? null : intended,
        status: boxStatusCodeToStr(Number(info[4])),
        preShipStatus: preShipCode === 0 ? null : boxStatusCodeToStr(preShipCode),
        memberCount: Number(info[3]),
        receiveNonce: Number(info[6]),
      };
      chainBoxes.push(cb);
      for (const key of Object.keys(cb) as Array<keyof CanonicalBoxState>) {
        if (dbBox[key] !== cb[key]) {
          mismatches.push({
            entity: "box",
            id: dbBox.boxId,
            field: key,
            dbValue: dbBox[key],
            chainValue: cb[key],
          });
        }
      }
    }

    const chainUnits: CanonicalUnitState[] = [];
    for (const dbUnit of dbSnapshot.units) {
      const info = await contract.unitInfo(dbUnit.unitHash);
      const effOwner = normalizeAddress(await contract.effectiveOwner(dbUnit.unitHash));
      const boxIdStr = normalizeBoxId(info[2]);
      const cu: CanonicalUnitState = {
        unitHash: dbUnit.unitHash,
        batchId: Number(info[0]),
        status: unitStatusCodeToStr(Number(info[3])),
        effectiveOwner: effOwner,
        boxId: boxIdStr === "0" ? null : boxIdStr,
      };
      chainUnits.push(cu);
      for (const key of Object.keys(cu) as Array<keyof CanonicalUnitState>) {
        if (dbUnit[key] !== cu[key]) {
          mismatches.push({
            entity: "unit",
            id: dbUnit.unitHash,
            field: key,
            dbValue: dbUnit[key],
            chainValue: cu[key],
          });
        }
      }
    }

    chainChecksum = computeV3StateChecksum({
      batches: chainBatches,
      boxes: chainBoxes,
      units: chainUnits,
    });

    if (chainChecksum !== dbChecksum) {
      mismatches.push({
        entity: "checksum",
        id: "state",
        field: "sha256",
        dbValue: dbChecksum,
        chainValue: chainChecksum,
      });
    }
  }

  return {
    ok: mismatches.length === 0,
    replayedEvents,
    dbChecksum,
    chainChecksum,
    counts: {
      batches: dbSnapshot.batches.length,
      boxes: dbSnapshot.boxes.length,
      units: dbSnapshot.units.length,
    },
    mismatches,
  };
}

function getCliArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

if (require.main === module || (process.argv[1] && process.argv[1].endsWith("rebuild-v3-db.ts"))) {
  (async () => {
    const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!databaseUrl) {
      console.error(JSON.stringify({ ok: false, error: "DATABASE_URL is required" }));
      process.exit(1);
    }

    const chainId = Number(getCliArg("--chain-id") || process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
    const contractAddress =
      getCliArg("--contract") ||
      process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT ||
      "";
    if (!contractAddress) {
      console.error(JSON.stringify({ ok: false, error: "Contract address is required (--contract or NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT)" }));
      process.exit(1);
    }

    const fromChain = process.argv.includes("--from-chain");
    const verifyChain = process.argv.includes("--verify-chain") || fromChain;
    const deploymentBlock = Number(getCliArg("--deployment-block") || process.env.V3_DEPLOYMENT_BLOCK || "0");
    const rpcUrl = process.env.SEPOLIA_RPC_URL || process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;

    const pool = new PgPool({ connectionString: databaseUrl });
    const provider = rpcUrl ? new ethers.JsonRpcProvider(rpcUrl) : undefined;

    try {
      const result = await rebuildV3Database({
        chainId,
        contractAddress,
        pool,
        provider,
        fromChain,
        deploymentBlock,
        verifyChain,
      });
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.ok ? 0 : 1);
    } finally {
      await pool.end().catch(() => {});
    }
  })().catch((err) => {
    console.error(JSON.stringify({ ok: false, error: err?.message || String(err) }));
    process.exit(1);
  });
}
