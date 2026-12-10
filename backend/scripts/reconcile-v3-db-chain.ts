import { ethers } from "ethers";
import { Pool as PgPool } from "pg";
import {
  requireV3Pool,
  normalizeAddress,
  normalizeUnitHash,
  normalizeBoxId,
} from "../../frontend/src/lib/v3/db";
import { V3_READ_ABI } from "./rebuild-v3-db";
import type { AnyPgPool } from "../../frontend/src/lib/db";

export interface ReconcileMismatch {
  entity: "batch" | "box" | "unit" | "invariant";
  id: string;
  field: string;
  dbValue: unknown;
  chainValue: unknown;
}

export interface ReconcileResult {
  ok: boolean;
  alert?: "V3_DB_CHAIN_MISMATCH";
  chainId: number;
  contractAddress: string;
  checkedAt: string;
  checked: {
    batches: number;
    boxes: number;
    units: number;
  };
  mismatches: ReconcileMismatch[];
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

export async function reconcileV3DbVsChain(opts: {
  chainId: number;
  contractAddress: string;
  pool?: AnyPgPool | null;
  provider?: any;
  contract?: any;
  sampleSize?: number;
}): Promise<ReconcileResult> {
  const pool = requireV3Pool(opts.pool);
  const chainId = Number(opts.chainId);
  const contractAddress = normalizeAddress(opts.contractAddress);
  const sampleSize = Math.max(1, opts.sampleSize ?? 25);
  const contract =
    opts.contract ||
    (opts.provider
      ? new ethers.Contract(contractAddress, V3_READ_ABI, opts.provider)
      : null);

  if (!contract) {
    throw new Error("Either contract or provider is required for reconcileV3DbVsChain");
  }

  const mismatches: ReconcileMismatch[] = [];

  // 1. Sample Batches
  const batchesRes = await pool.query(
    `SELECT * FROM v3_batches
     WHERE chain_id = $1 AND LOWER(contract_address) = $2
     ORDER BY RANDOM()
     LIMIT $3;`,
    [chainId, contractAddress, sampleSize]
  );

  for (const r of batchesRes.rows || []) {
    const batchId = Number(r.batch_id);
    const registered = Number(r.registered_count);
    const active = Number(r.active_count);
    const sold = Number(r.sold_count);
    const quarantined = Number(r.quarantined_count);
    const declared = Number(r.declared_count);

    if (registered !== active + sold + quarantined || registered > declared) {
      mismatches.push({
        entity: "invariant",
        id: String(batchId),
        field: "batchUnitConservation",
        dbValue: { declared, registered, active, sold, quarantined },
        chainValue: "registered == active + sold + quarantined <= declared",
      });
    }

    const chainInfo = await contract.batchInfo(batchId);
    const comparisons: Array<[string, unknown, unknown]> = [
      ["gtinHash", normalizeUnitHash(r.gtin_hash), normalizeUnitHash(chainInfo[0])],
      ["lotHash", normalizeUnitHash(r.lot_hash), normalizeUnitHash(chainInfo[1])],
      ["manufacturer", normalizeAddress(r.manufacturer), normalizeAddress(chainInfo[2])],
      ["expiry", Number(r.expiry), Number(chainInfo[3])],
      ["status", r.status, batchStatusCodeToStr(Number(chainInfo[4]))],
      ["recalled", Boolean(r.recalled), Boolean(chainInfo[5])],
      ["declaredCount", declared, Number(chainInfo[6])],
      ["registeredCount", registered, Number(chainInfo[7])],
      ["activeCount", active, Number(chainInfo[8])],
      ["soldCount", sold, Number(chainInfo[9])],
      ["quarantinedCount", quarantined, Number(chainInfo[10])],
      ["recallClearPending", Boolean(r.recall_clear_pending), Boolean(chainInfo[11])],
      ["recallClearAfter", Number(r.recall_clear_after || 0), Number(chainInfo[12])],
    ];

    for (const [field, dbValue, chainValue] of comparisons) {
      if (dbValue !== chainValue) {
        mismatches.push({
          entity: "batch",
          id: String(batchId),
          field,
          dbValue,
          chainValue,
        });
      }
    }
  }

  // 2. Sample Boxes
  const boxesRes = await pool.query(
    `SELECT * FROM v3_boxes
     WHERE chain_id = $1 AND LOWER(contract_address) = $2
     ORDER BY RANDOM()
     LIMIT $3;`,
    [chainId, contractAddress, sampleSize]
  );

  for (const r of boxesRes.rows || []) {
    const boxId = normalizeBoxId(r.box_id);
    const dbMemberCount = Number(r.member_count);

    const activeMembersRes = await pool.query(
      `SELECT COUNT(*)::INTEGER AS cnt
       FROM v3_box_members
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3 AND active = TRUE;`,
      [chainId, contractAddress, boxId]
    );
    const activeMembersCount = Number(activeMembersRes.rows[0]?.cnt || 0);
    if (activeMembersCount !== dbMemberCount) {
      mismatches.push({
        entity: "invariant",
        id: boxId,
        field: "memberCountConservation",
        dbValue: { boxMemberCount: dbMemberCount, activeMembersCount },
        chainValue: "box.member_count == COUNT(active v3_box_members)",
      });
    }

    const chainInfo = await contract.boxInfo(BigInt(boxId));
    const chainIntended = normalizeAddress(chainInfo[1]);
    const chainPreShip = Number(chainInfo[5]);
    const comparisons: Array<[string, unknown, unknown]> = [
      ["ownerAddress", normalizeAddress(r.owner_address), normalizeAddress(chainInfo[0])],
      [
        "intendedReceiver",
        r.intended_receiver ? normalizeAddress(r.intended_receiver) : null,
        chainIntended === ethers.ZeroAddress ? null : chainIntended,
      ],
      ["batchId", Number(r.batch_id), Number(chainInfo[2])],
      ["memberCount", dbMemberCount, Number(chainInfo[3])],
      ["status", r.status, boxStatusCodeToStr(Number(chainInfo[4]))],
      [
        "preShipStatus",
        r.pre_ship_status || null,
        chainPreShip === 0 ? null : boxStatusCodeToStr(chainPreShip),
      ],
      ["receiveNonce", Number(r.receive_nonce), Number(chainInfo[6])],
      ["parentBoxId", normalizeBoxId(r.parent_box_id || "0"), normalizeBoxId(chainInfo[7])],
    ];

    for (const [field, dbValue, chainValue] of comparisons) {
      if (dbValue !== chainValue) {
        mismatches.push({
          entity: "box",
          id: boxId,
          field,
          dbValue,
          chainValue,
        });
      }
    }
  }

  // 3. Sample Units (resolving effective owner via COALESCE(b.owner_address, u.owner_address))
  const unitsRes = await pool.query(
    `SELECT u.unit_hash, u.batch_id, u.status, u.box_id,
            COALESCE(b.owner_address, u.owner_address) AS effective_owner
     FROM v3_units u
     LEFT JOIN v3_boxes b
       ON b.chain_id = u.chain_id
      AND LOWER(b.contract_address) = LOWER(u.contract_address)
      AND b.box_id = u.box_id
     WHERE u.chain_id = $1 AND LOWER(u.contract_address) = $2
     ORDER BY RANDOM()
     LIMIT $3;`,
    [chainId, contractAddress, sampleSize]
  );

  for (const r of unitsRes.rows || []) {
    const unitHash = normalizeUnitHash(r.unit_hash);
    const dbEffOwner = normalizeAddress(r.effective_owner);
    const dbBoxId = r.box_id && r.box_id !== "0" ? normalizeBoxId(r.box_id) : null;

    const unitInfo = await contract.unitInfo(unitHash);
    const chainEffOwner = normalizeAddress(await contract.effectiveOwner(unitHash));
    const chainBoxIdRaw = normalizeBoxId(unitInfo[2]);
    const chainBoxId = chainBoxIdRaw === "0" ? null : chainBoxIdRaw;

    const comparisons: Array<[string, unknown, unknown]> = [
      ["batchId", Number(r.batch_id), Number(unitInfo[0])],
      ["effectiveOwner", dbEffOwner, chainEffOwner],
      ["unitInfoOwner", dbEffOwner, normalizeAddress(unitInfo[1])],
      ["boxId", dbBoxId, chainBoxId],
      ["status", r.status, unitStatusCodeToStr(Number(unitInfo[3]))],
    ];

    for (const [field, dbValue, chainValue] of comparisons) {
      if (dbValue !== chainValue) {
        mismatches.push({
          entity: "unit",
          id: unitHash,
          field,
          dbValue,
          chainValue,
        });
      }
    }
  }

  const ok = mismatches.length === 0;
  return {
    ok,
    ...(ok ? {} : { alert: "V3_DB_CHAIN_MISMATCH" as const }),
    chainId,
    contractAddress,
    checkedAt: new Date().toISOString(),
    checked: {
      batches: (batchesRes.rows || []).length,
      boxes: (boxesRes.rows || []).length,
      units: (unitsRes.rows || []).length,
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

if (
  require.main === module ||
  (process.argv[1] && process.argv[1].endsWith("reconcile-v3-db-chain.ts"))
) {
  (async () => {
    const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
    if (!databaseUrl) {
      console.error(JSON.stringify({ ok: false, alert: "V3_RECONCILE_CONFIG_ERROR", error: "DATABASE_URL is required" }));
      process.exit(1);
    }

    const chainId = Number(getCliArg("--chain-id") || process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
    const contractAddress =
      getCliArg("--contract") ||
      process.env.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT ||
      "";
    if (!contractAddress) {
      console.error(JSON.stringify({ ok: false, alert: "V3_RECONCILE_CONFIG_ERROR", error: "Contract address is required" }));
      process.exit(1);
    }

    const sampleSize = Number(getCliArg("--sample-size") || "25");
    const rpcUrl = process.env.SEPOLIA_RPC_URL || process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL;
    if (!rpcUrl) {
      console.error(JSON.stringify({ ok: false, alert: "V3_RECONCILE_CONFIG_ERROR", error: "RPC URL is required" }));
      process.exit(1);
    }

    const pool = new PgPool({ connectionString: databaseUrl });
    const provider = new ethers.JsonRpcProvider(rpcUrl);

    try {
      const result = await reconcileV3DbVsChain({
        chainId,
        contractAddress,
        pool,
        provider,
        sampleSize,
      });

      if (result.ok) {
        console.log(JSON.stringify(result, null, 2));
        process.exit(0);
      } else {
        console.error(JSON.stringify(result, null, 2));
        process.exit(1);
      }
    } finally {
      await pool.end().catch(() => {});
    }
  })().catch((err) => {
    console.error(
      JSON.stringify({
        ok: false,
        alert: "V3_RECONCILE_ERROR",
        error: err?.message || String(err),
      })
    );
    process.exit(1);
  });
}
