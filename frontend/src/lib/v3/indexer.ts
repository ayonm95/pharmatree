import { ethers } from "ethers";
import {
  withV3Transaction,
  requireV3Pool,
  normalizeAddress,
  normalizeUnitHash,
  normalizeBoxId,
  getLastV3IndexedBlock,
} from "./db";
import type { AnyPgPool } from "../db";

export const REORG_LOOKBACK = 20;

export const PHARMA_TREE_V3_EVENT_ABI = [
  "event BatchCreated(uint32 indexed batchId, address indexed manufacturer, bytes32 gtinHash, bytes32 lotHash, uint48 expiry, uint32 declaredCount)",
  "event UnitsRegistered(uint32 indexed batchId, address indexed manufacturer, bytes32[] unitHashes)",
  "event BatchClosed(uint32 indexed batchId, address indexed closedBy)",
  "event BatchReopened(uint32 indexed batchId, address indexed reopenedBy, bytes32 reasonHash)",
  "event BoxCreated(uint128 indexed boxId, address indexed owner, uint128 parentBoxId)",
  "event UnitsAdded(uint128 indexed boxId, address indexed actor, bytes32[] unitHashes)",
  "event UnitsRemoved(uint128 indexed boxId, address indexed actor, bytes32[] unitHashes)",
  "event BoxSealed(uint128 indexed boxId, address indexed actor)",
  "event BoxShipped(uint128 indexed boxId, address indexed from, address indexed receiver, uint8 preShipStatus)",
  "event ShipmentCancelled(uint128 indexed boxId, address indexed actor, uint8 restoredStatus)",
  "event BoxReceived(uint128 indexed boxId, address indexed from, address indexed receiver, uint32 acceptedCount, uint64 nonce)",
  "event ExceptionsReported(uint128 indexed boxId, address indexed sender, address indexed receiver, bytes32[] exceptionUnits, string reason)",
  "event BoxClosed(uint128 indexed boxId)",
  "event UnitSold(bytes32 indexed unitHash, uint32 indexed batchId, address indexed soldBy, uint128 fromBoxId)",
  "event UnitQuarantined(bytes32 indexed unitHash, uint32 indexed batchId, address indexed by, bytes32 reasonHash, uint128 fromBoxId)",
  "event UnitReleased(bytes32 indexed unitHash, uint32 indexed batchId, address indexed by, bytes32 evidenceHash)",
  "event BatchRecalled(uint32 indexed batchId, address indexed by, bytes32 reasonHash)",
  "event RecallClearProposed(uint32 indexed batchId, address indexed by, bytes32 evidenceHash, uint48 executeAfter)",
  "event BatchRecallCleared(uint32 indexed batchId, address indexed confirmedBy, bytes32 evidenceHash)",
  "event RecallClearCancelled(uint32 indexed batchId, address indexed by)",
] as const;

export const v3EventInterface = new ethers.Interface(PHARMA_TREE_V3_EVENT_ABI);

export function getV3Confirmations(chainId: number): number {
  const raw = process.env.V3_INDEXER_CONFIRMATIONS;
  if (raw !== undefined && raw.trim() !== "") {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return chainId === 31337 ? 0 : 2;
}

function boxStatusEnumToString(code: number): "OPEN" | "SEALED" | "SHIPPED" | "RECEIVED" | "CLOSED" {
  switch (code) {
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
      return "SEALED";
  }
}

export interface ParsedV3EventInput {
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
}

export function parseV3Log(
  log: {
    topics: ReadonlyArray<string>;
    data: string;
    transactionHash: string;
    index?: number;
    logIndex?: number;
    blockNumber: number;
    blockHash: string;
  },
  chainId: number,
  contractAddress: string
): ParsedV3EventInput | null {
  const parsed = v3EventInterface.parseLog({
    topics: [...log.topics],
    data: log.data,
  });
  if (!parsed) return null;

  const normContract = normalizeAddress(contractAddress);
  const txHash = normalizeUnitHash(log.transactionHash);
  const logIndex = Number(log.index ?? log.logIndex ?? 0);
  const blockNumber = Number(log.blockNumber);
  const blockHash = normalizeUnitHash(log.blockHash || ethers.ZeroHash);
  const a = parsed.args;

  let batchId: number | null = null;
  let boxId: string | null = null;
  let unitHash: string | null = null;
  let actorAddress: string | null = null;
  let targetAddress: string | null = null;
  let payload: Record<string, unknown> = {};

  switch (parsed.name) {
    case "BatchCreated":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.manufacturer);
      payload = {
        batchId,
        manufacturer: actorAddress,
        gtinHash: normalizeUnitHash(a.gtinHash),
        lotHash: normalizeUnitHash(a.lotHash),
        expiry: Number(a.expiry),
        declaredCount: Number(a.declaredCount),
      };
      break;
    case "UnitsRegistered":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.manufacturer);
      payload = {
        batchId,
        manufacturer: actorAddress,
        unitHashes: Array.from(a.unitHashes as string[]).map(normalizeUnitHash),
      };
      break;
    case "BatchClosed":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.closedBy);
      payload = { batchId, closedBy: actorAddress };
      break;
    case "BatchReopened":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.reopenedBy);
      payload = {
        batchId,
        reopenedBy: actorAddress,
        reasonHash: normalizeUnitHash(a.reasonHash),
      };
      break;
    case "BoxCreated":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.owner);
      payload = {
        boxId,
        owner: actorAddress,
        parentBoxId: normalizeBoxId(a.parentBoxId),
      };
      break;
    case "UnitsAdded":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.actor);
      payload = {
        boxId,
        actor: actorAddress,
        unitHashes: Array.from(a.unitHashes as string[]).map(normalizeUnitHash),
      };
      break;
    case "UnitsRemoved":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.actor);
      payload = {
        boxId,
        actor: actorAddress,
        unitHashes: Array.from(a.unitHashes as string[]).map(normalizeUnitHash),
      };
      break;
    case "BoxSealed":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.actor);
      payload = { boxId, actor: actorAddress };
      break;
    case "BoxShipped":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.from);
      targetAddress = normalizeAddress(a.receiver);
      payload = {
        boxId,
        from: actorAddress,
        receiver: targetAddress,
        preShipStatus: Number(a.preShipStatus),
      };
      break;
    case "ShipmentCancelled":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.actor);
      payload = {
        boxId,
        actor: actorAddress,
        restoredStatus: Number(a.restoredStatus),
      };
      break;
    case "ExceptionsReported":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.sender);
      targetAddress = normalizeAddress(a.receiver);
      payload = {
        boxId,
        sender: actorAddress,
        receiver: targetAddress,
        exceptionUnits: Array.from(a.exceptionUnits as string[]).map(normalizeUnitHash),
        reason: String(a.reason || ""),
      };
      break;
    case "BoxReceived":
      boxId = normalizeBoxId(a.boxId);
      actorAddress = normalizeAddress(a.from);
      targetAddress = normalizeAddress(a.receiver);
      payload = {
        boxId,
        from: actorAddress,
        receiver: targetAddress,
        acceptedCount: Number(a.acceptedCount),
        nonce: Number(a.nonce),
      };
      break;
    case "BoxClosed":
      boxId = normalizeBoxId(a.boxId);
      payload = { boxId };
      break;
    case "UnitSold":
      unitHash = normalizeUnitHash(a.unitHash);
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.soldBy);
      boxId = normalizeBoxId(a.fromBoxId);
      payload = {
        unitHash,
        batchId,
        soldBy: actorAddress,
        fromBoxId: boxId,
      };
      break;
    case "UnitQuarantined":
      unitHash = normalizeUnitHash(a.unitHash);
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.by);
      boxId = normalizeBoxId(a.fromBoxId);
      payload = {
        unitHash,
        batchId,
        by: actorAddress,
        reasonHash: normalizeUnitHash(a.reasonHash),
        fromBoxId: boxId,
      };
      break;
    case "UnitReleased":
      unitHash = normalizeUnitHash(a.unitHash);
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.by);
      payload = {
        unitHash,
        batchId,
        by: actorAddress,
        evidenceHash: normalizeUnitHash(a.evidenceHash),
      };
      break;
    case "BatchRecalled":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.by);
      payload = {
        batchId,
        by: actorAddress,
        reasonHash: normalizeUnitHash(a.reasonHash),
      };
      break;
    case "RecallClearProposed":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.by);
      payload = {
        batchId,
        by: actorAddress,
        evidenceHash: normalizeUnitHash(a.evidenceHash),
        executeAfter: Number(a.executeAfter),
      };
      break;
    case "BatchRecallCleared":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.confirmedBy);
      payload = {
        batchId,
        confirmedBy: actorAddress,
        evidenceHash: normalizeUnitHash(a.evidenceHash),
      };
      break;
    case "RecallClearCancelled":
      batchId = Number(a.batchId);
      actorAddress = normalizeAddress(a.by);
      payload = { batchId, by: actorAddress };
      break;
    default:
      return null;
  }

  return {
    chainId,
    contractAddress: normContract,
    txHash,
    logIndex,
    blockNumber,
    blockHash,
    eventName: parsed.name,
    batchId,
    boxId,
    unitHash,
    actorAddress,
    targetAddress,
    payload,
  };
}

export async function applyV3EventPayloadToProjectionsInTx(
  client: any,
  ev: ParsedV3EventInput
): Promise<void> {
  const { chainId, contractAddress, blockNumber, txHash, eventName, payload } = ev;
  const normContract = normalizeAddress(contractAddress);

  switch (eventName) {
    case "BatchCreated": {
      await client.query(
        `INSERT INTO v3_batches (
           chain_id, contract_address, batch_id, gtin_hash, lot_hash, expiry,
           declared_count, manufacturer, status, recalled, registered_count,
           active_count, sold_count, quarantined_count, recall_clear_pending,
           recall_clear_after, created_block, updated_at
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'OPEN', FALSE, 0, 0, 0, 0, FALSE, 0, $9, NOW())
         ON CONFLICT (chain_id, contract_address, batch_id) DO NOTHING;`,
        [
          chainId,
          normContract,
          Number(payload.batchId),
          normalizeUnitHash(String(payload.gtinHash)),
          normalizeUnitHash(String(payload.lotHash)),
          Number(payload.expiry),
          Number(payload.declaredCount),
          normalizeAddress(String(payload.manufacturer)),
          blockNumber,
        ]
      );
      break;
    }

    case "UnitsRegistered": {
      const batchId = Number(payload.batchId);
      const manufacturer = normalizeAddress(String(payload.manufacturer));
      const unitHashes = (payload.unitHashes as string[]).map(normalizeUnitHash);
      if (unitHashes.length === 0) break;

      for (const uh of unitHashes) {
        await client.query(
          `INSERT INTO v3_units (
             chain_id, contract_address, unit_hash, batch_id, status,
             owner_address, box_id, remaining_count, updated_block, updated_at
           ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, NULL, NULL, $6, NOW())
           ON CONFLICT (chain_id, contract_address, unit_hash) DO NOTHING;`,
          [chainId, normContract, uh, batchId, manufacturer, blockNumber]
        );
      }

      await client.query(
        `UPDATE v3_batches
         SET registered_count = registered_count + $4,
             active_count = active_count + $4,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, batchId, unitHashes.length]
      );
      break;
    }

    case "BatchClosed": {
      await client.query(
        `UPDATE v3_batches
         SET status = 'CLOSED', updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId)]
      );
      break;
    }

    case "BatchReopened": {
      await client.query(
        `UPDATE v3_batches
         SET status = 'OPEN', updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId)]
      );
      break;
    }

    case "BoxCreated": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const owner = normalizeAddress(String(payload.owner));
      const parentBoxId = normalizeBoxId(String(payload.parentBoxId || "0"));
      await client.query(
        `INSERT INTO v3_boxes (
           chain_id, contract_address, box_id, parent_box_id, batch_id,
           owner_address, intended_receiver, status, pre_ship_status,
           member_count, receive_nonce, updated_block, updated_at
         ) VALUES ($1, $2, $3, $4, 0, $5, NULL, 'OPEN', NULL, 0, 0, $6, NOW())
         ON CONFLICT (chain_id, contract_address, box_id) DO UPDATE SET
           owner_address = EXCLUDED.owner_address,
           updated_block = EXCLUDED.updated_block,
           updated_at = NOW();`,
        [chainId, normContract, boxId, parentBoxId, owner, blockNumber]
      );
      break;
    }

    case "UnitsAdded": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const unitHashes = (payload.unitHashes as string[]).map(normalizeUnitHash);
      if (unitHashes.length === 0) break;

      const firstUnitRes = await client.query(
        `SELECT batch_id FROM v3_units
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3
         LIMIT 1;`,
        [chainId, normContract, unitHashes[0]]
      );
      const resolvedBatchId = firstUnitRes.rows.length > 0 ? Number(firstUnitRes.rows[0].batch_id) : 0;

      for (const uh of unitHashes) {
        await client.query(
          `UPDATE v3_units
           SET box_id = $4, updated_block = $5, updated_at = NOW()
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
          [chainId, normContract, uh, boxId, blockNumber]
        );

        await client.query(
          `INSERT INTO v3_box_members (
             chain_id, contract_address, box_id, unit_hash, active,
             added_block, added_tx_hash, created_at, updated_at
           ) VALUES ($1, $2, $3, $4, TRUE, $5, $6, NOW(), NOW())
           ON CONFLICT (chain_id, contract_address, unit_hash) WHERE active = TRUE
           DO UPDATE SET
             box_id = EXCLUDED.box_id,
             added_block = EXCLUDED.added_block,
             added_tx_hash = EXCLUDED.added_tx_hash,
             updated_at = NOW();`,
          [chainId, normContract, boxId, uh, blockNumber, txHash]
        );
      }

      await client.query(
        `UPDATE v3_boxes
         SET batch_id = CASE WHEN batch_id = 0 THEN $4 ELSE batch_id END,
             member_count = member_count + $5,
             updated_block = $6,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, resolvedBatchId, unitHashes.length, blockNumber]
      );
      break;
    }

    case "UnitsRemoved": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const actor = normalizeAddress(String(payload.actor));
      const unitHashes = (payload.unitHashes as string[]).map(normalizeUnitHash);
      if (unitHashes.length === 0) break;

      for (const uh of unitHashes) {
        await client.query(
          `UPDATE v3_units
           SET box_id = NULL, owner_address = $4, updated_block = $5, updated_at = NOW()
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
          [chainId, normContract, uh, actor, blockNumber]
        );

        await client.query(
          `UPDATE v3_box_members
           SET active = FALSE,
               removed_block = $5,
               removed_tx_hash = $6,
               removed_reason = 'REMOVED',
               updated_at = NOW()
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND box_id = $3
             AND unit_hash = $4
             AND active = TRUE;`,
          [chainId, normContract, boxId, uh, blockNumber, txHash]
        );
      }

      await client.query(
        `UPDATE v3_boxes
         SET member_count = GREATEST(0, member_count - $4),
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, unitHashes.length, blockNumber]
      );
      break;
    }

    case "BoxSealed": {
      await client.query(
        `UPDATE v3_boxes
         SET status = 'SEALED', updated_block = $4, updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, normalizeBoxId(String(payload.boxId)), blockNumber]
      );
      break;
    }

    case "BoxShipped": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const receiver = normalizeAddress(String(payload.receiver));
      const preShipStatus = boxStatusEnumToString(Number(payload.preShipStatus));
      await client.query(
        `UPDATE v3_boxes
         SET status = 'SHIPPED',
             pre_ship_status = $4,
             intended_receiver = $5,
             updated_block = $6,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, preShipStatus, receiver, blockNumber]
      );
      break;
    }

    case "ShipmentCancelled": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const restoredStatus = boxStatusEnumToString(Number(payload.restoredStatus));
      await client.query(
        `UPDATE v3_boxes
         SET status = $4,
             intended_receiver = NULL,
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, restoredStatus, blockNumber]
      );
      break;
    }

    case "ExceptionsReported": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const sender = normalizeAddress(String(payload.sender));
      const exceptionUnits = (payload.exceptionUnits as string[]).map(normalizeUnitHash);
      if (exceptionUnits.length === 0) break;

      const batchCounts = new Map<number, number>();
      for (const ex of exceptionUnits) {
        const uRes = await client.query(
          `UPDATE v3_units
           SET box_id = NULL,
               owner_address = $4,
               status = 'QUARANTINED',
               updated_block = $5,
               updated_at = NOW()
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3
           RETURNING batch_id;`,
          [chainId, normContract, ex, sender, blockNumber]
        );
        if (uRes.rows.length > 0) {
          const bId = Number(uRes.rows[0].batch_id);
          batchCounts.set(bId, (batchCounts.get(bId) || 0) + 1);
        }

        await client.query(
          `UPDATE v3_box_members
           SET active = FALSE,
               removed_block = $5,
               removed_tx_hash = $6,
               removed_reason = 'RECEIPT_EXCEPTION',
               updated_at = NOW()
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND box_id = $3
             AND unit_hash = $4
             AND active = TRUE;`,
          [chainId, normContract, boxId, ex, blockNumber, txHash]
        );
      }

      for (const [bId, cnt] of batchCounts.entries()) {
        await client.query(
          `UPDATE v3_batches
           SET active_count = GREATEST(0, active_count - $4),
               quarantined_count = quarantined_count + $4,
               updated_at = NOW()
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
          [chainId, normContract, bId, cnt]
        );
      }

      await client.query(
        `UPDATE v3_boxes
         SET member_count = GREATEST(0, member_count - $4),
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, exceptionUnits.length, blockNumber]
      );
      break;
    }

    case "BoxReceived": {
      const boxId = normalizeBoxId(String(payload.boxId));
      const receiver = normalizeAddress(String(payload.receiver));
      const acceptedCount = Number(payload.acceptedCount);
      const nextNonce = Number(payload.nonce) + 1;
      const nextStatus = acceptedCount === 0 ? "CLOSED" : "RECEIVED";

      await client.query(
        `UPDATE v3_boxes
         SET owner_address = $4,
             intended_receiver = NULL,
             receive_nonce = $5,
             status = $6,
             updated_block = $7,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, receiver, nextNonce, nextStatus, blockNumber]
      );

      // Bulk-update v3_units.owner_address for all remaining active members of the box
      await client.query(
        `UPDATE v3_units
         SET owner_address = $4,
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, boxId, receiver, blockNumber]
      );
      break;
    }

    case "BoxClosed": {
      await client.query(
        `UPDATE v3_boxes
         SET status = 'CLOSED', updated_block = $4, updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, normContract, normalizeBoxId(String(payload.boxId)), blockNumber]
      );
      break;
    }

    case "UnitSold": {
      const unitHash = normalizeUnitHash(String(payload.unitHash));
      const batchId = Number(payload.batchId);
      const soldBy = normalizeAddress(String(payload.soldBy));
      const fromBoxId = normalizeBoxId(String(payload.fromBoxId || "0"));

      if (fromBoxId !== "0") {
        await client.query(
          `UPDATE v3_box_members
           SET active = FALSE,
               removed_block = $5,
               removed_tx_hash = $6,
               removed_reason = 'SOLD',
               updated_at = NOW()
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND box_id = $3
             AND unit_hash = $4
             AND active = TRUE;`,
          [chainId, normContract, fromBoxId, unitHash, blockNumber, txHash]
        );
        await client.query(
          `UPDATE v3_boxes
           SET member_count = GREATEST(0, member_count - 1),
               updated_block = $4,
               updated_at = NOW()
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
          [chainId, normContract, fromBoxId, blockNumber]
        );
      }

      await client.query(
        `UPDATE v3_units
         SET status = 'SOLD',
             box_id = NULL,
             owner_address = $4,
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
        [chainId, normContract, unitHash, soldBy, blockNumber]
      );

      await client.query(
        `UPDATE v3_batches
         SET active_count = GREATEST(0, active_count - 1),
             sold_count = sold_count + 1,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, batchId]
      );
      break;
    }

    case "UnitQuarantined": {
      const unitHash = normalizeUnitHash(String(payload.unitHash));
      const batchId = Number(payload.batchId);
      const fromBoxId = normalizeBoxId(String(payload.fromBoxId || "0"));

      let boxOwner: string | null = null;
      if (fromBoxId !== "0") {
        const boxRes = await client.query(
          `SELECT owner_address, status, member_count
           FROM v3_boxes
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3
           LIMIT 1;`,
          [chainId, normContract, fromBoxId]
        );
        if (boxRes.rows.length > 0) {
          boxOwner = normalizeAddress(boxRes.rows[0].owner_address);
          const nextCount = Math.max(0, Number(boxRes.rows[0].member_count) - 1);
          const resetBatch = nextCount === 0 && boxRes.rows[0].status === "OPEN";
          await client.query(
            `UPDATE v3_boxes
             SET member_count = $4,
                 batch_id = CASE WHEN $5 THEN 0 ELSE batch_id END,
                 updated_block = $6,
                 updated_at = NOW()
             WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
            [chainId, normContract, fromBoxId, nextCount, resetBatch, blockNumber]
          );
        }

        await client.query(
          `UPDATE v3_box_members
           SET active = FALSE,
               removed_block = $5,
               removed_tx_hash = $6,
               removed_reason = 'QUARANTINED',
               updated_at = NOW()
           WHERE chain_id = $1
             AND LOWER(contract_address) = $2
             AND box_id = $3
             AND unit_hash = $4
             AND active = TRUE;`,
          [chainId, normContract, fromBoxId, unitHash, blockNumber, txHash]
        );
      }

      await client.query(
        `UPDATE v3_units
         SET status = 'QUARANTINED',
             box_id = NULL,
             owner_address = COALESCE($4, owner_address),
             updated_block = $5,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
        [chainId, normContract, unitHash, boxOwner, blockNumber]
      );

      await client.query(
        `UPDATE v3_batches
         SET active_count = GREATEST(0, active_count - 1),
             quarantined_count = quarantined_count + 1,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, batchId]
      );
      break;
    }

    case "UnitReleased": {
      const unitHash = normalizeUnitHash(String(payload.unitHash));
      const batchId = Number(payload.batchId);
      await client.query(
        `UPDATE v3_units
         SET status = 'ACTIVE',
             updated_block = $4,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
        [chainId, normContract, unitHash, blockNumber]
      );
      await client.query(
        `UPDATE v3_batches
         SET quarantined_count = GREATEST(0, quarantined_count - 1),
             active_count = active_count + 1,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, batchId]
      );
      break;
    }

    case "BatchRecalled": {
      await client.query(
        `UPDATE v3_batches
         SET recalled = TRUE,
             recall_clear_pending = FALSE,
             recall_clear_after = 0,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId)]
      );
      break;
    }

    case "RecallClearProposed": {
      await client.query(
        `UPDATE v3_batches
         SET recall_clear_pending = TRUE,
             recall_clear_after = $4,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId), Number(payload.executeAfter)]
      );
      break;
    }

    case "BatchRecallCleared": {
      await client.query(
        `UPDATE v3_batches
         SET recalled = FALSE,
             recall_clear_pending = FALSE,
             recall_clear_after = 0,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId)]
      );
      break;
    }

    case "RecallClearCancelled": {
      await client.query(
        `UPDATE v3_batches
         SET recall_clear_pending = FALSE,
             recall_clear_after = 0,
             updated_at = NOW()
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
        [chainId, normContract, Number(payload.batchId)]
      );
      break;
    }

    default:
      break;
  }
}

export async function applyV3EventInTx(
  client: any,
  ev: ParsedV3EventInput
): Promise<boolean> {
  const normContract = normalizeAddress(ev.contractAddress);
  const insertRes = await client.query(
    `INSERT INTO v3_events (
       chain_id, contract_address, tx_hash, log_index, block_number, block_hash,
       event_name, batch_id, box_id, unit_hash, actor_address, target_address, payload, created_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, NOW())
     ON CONFLICT (chain_id, tx_hash, log_index) DO NOTHING
     RETURNING id;`,
    [
      ev.chainId,
      normContract,
      normalizeUnitHash(ev.txHash),
      ev.logIndex,
      ev.blockNumber,
      normalizeUnitHash(ev.blockHash),
      ev.eventName,
      ev.batchId,
      ev.boxId,
      ev.unitHash,
      ev.actorAddress,
      ev.targetAddress,
      JSON.stringify(ev.payload || {}),
    ]
  );

  if (!insertRes.rows || insertRes.rows.length === 0) {
    return false;
  }

  await applyV3EventPayloadToProjectionsInTx(client, ev);
  return true;
}

export async function wipeV3ProjectionsInTx(
  client: any,
  chainId: number,
  contractAddress: string
): Promise<void> {
  const normContract = normalizeAddress(contractAddress);
  await client.query(
    `DELETE FROM v3_box_members WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, normContract]
  );
  await client.query(
    `DELETE FROM v3_units WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, normContract]
  );
  await client.query(
    `DELETE FROM v3_boxes WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, normContract]
  );
  await client.query(
    `DELETE FROM v3_batches WHERE chain_id = $1 AND LOWER(contract_address) = $2;`,
    [chainId, normContract]
  );
}

export interface V3OffchainMetadataSnapshot {
  boxes: Array<{ boxId: string; sscc: string }>;
  batches: Array<{ batchId: number; gtin: string | null; lot: string | null }>;
  units: Array<{ unitHash: string; remainingCount: number }>;
}

export async function snapshotV3OffchainMetadataInTx(
  client: any,
  chainId: number,
  contractAddress: string
): Promise<V3OffchainMetadataSnapshot> {
  const normContract = normalizeAddress(contractAddress);
  const boxesRes = await client.query(
    `SELECT box_id, sscc FROM v3_boxes
     WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND sscc IS NOT NULL;`,
    [chainId, normContract]
  );
  const batchesRes = await client.query(
    `SELECT batch_id, gtin, lot FROM v3_batches
     WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND (gtin IS NOT NULL OR lot IS NOT NULL);`,
    [chainId, normContract]
  );
  const unitsRes = await client.query(
    `SELECT unit_hash, remaining_count FROM v3_units
     WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND remaining_count IS NOT NULL;`,
    [chainId, normContract]
  );

  return {
    boxes: (boxesRes.rows || [])
      .filter((r: any) => r.sscc !== null && r.sscc !== undefined)
      .map((r: any) => ({
        boxId: normalizeBoxId(r.box_id),
        sscc: String(r.sscc),
      })),
    batches: (batchesRes.rows || [])
      .filter((r: any) => r.gtin !== null || r.lot !== null)
      .map((r: any) => ({
        batchId: Number(r.batch_id),
        gtin: r.gtin ?? null,
        lot: r.lot ?? null,
      })),
    units: (unitsRes.rows || [])
      .filter((r: any) => r.remaining_count !== null && r.remaining_count !== undefined)
      .map((r: any) => ({
        unitHash: normalizeUnitHash(r.unit_hash),
        remainingCount: Number(r.remaining_count),
      })),
  };
}

export async function restoreV3OffchainMetadataInTx(
  client: any,
  chainId: number,
  contractAddress: string,
  snapshot: V3OffchainMetadataSnapshot
): Promise<void> {
  const normContract = normalizeAddress(contractAddress);

  for (const b of snapshot.boxes) {
    await client.query(
      `UPDATE v3_boxes
       SET sscc = COALESCE(sscc, $4),
           updated_at = NOW()
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
      [chainId, normContract, b.boxId, b.sscc]
    );
  }

  for (const bt of snapshot.batches) {
    await client.query(
      `UPDATE v3_batches
       SET gtin = COALESCE(gtin, $4),
           lot = COALESCE(lot, $5),
           updated_at = NOW()
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND batch_id = $3;`,
      [chainId, normContract, bt.batchId, bt.gtin, bt.lot]
    );
  }

  for (const u of snapshot.units) {
    await client.query(
      `UPDATE v3_units
       SET remaining_count = COALESCE(remaining_count, $4),
           updated_at = NOW()
       WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
      [chainId, normContract, u.unitHash, u.remainingCount]
    );
  }
}

export async function rebuildV3ProjectionsFromEventsInTx(
  client: any,
  chainId: number,
  contractAddress: string,
  upToBlock?: number
): Promise<number> {
  const normContract = normalizeAddress(contractAddress);
  const offchainSnapshot = await snapshotV3OffchainMetadataInTx(client, chainId, normContract);
  await wipeV3ProjectionsInTx(client, chainId, normContract);

  const params: any[] = [chainId, normContract];
  let blockFilter = "";
  if (upToBlock !== undefined) {
    params.push(upToBlock);
    blockFilter = `AND block_number <= $3`;
  }

  const eventsRes = await client.query(
    `SELECT * FROM v3_events
     WHERE chain_id = $1 AND LOWER(contract_address) = $2 ${blockFilter}
     ORDER BY block_number ASC, log_index ASC;`,
    params
  );

  let replayed = 0;
  for (const row of eventsRes.rows || []) {
    await applyV3EventPayloadToProjectionsInTx(client, {
      chainId: Number(row.chain_id),
      contractAddress: normalizeAddress(row.contract_address),
      txHash: normalizeUnitHash(row.tx_hash),
      logIndex: Number(row.log_index),
      blockNumber: Number(row.block_number),
      blockHash: normalizeUnitHash(row.block_hash),
      eventName: row.event_name,
      batchId: row.batch_id !== null ? Number(row.batch_id) : null,
      boxId: row.box_id || null,
      unitHash: row.unit_hash ? normalizeUnitHash(row.unit_hash) : null,
      actorAddress: row.actor_address ? normalizeAddress(row.actor_address) : null,
      targetAddress: row.target_address ? normalizeAddress(row.target_address) : null,
      payload: row.payload || {},
    });
    replayed++;
  }

  await restoreV3OffchainMetadataInTx(client, chainId, normContract, offchainSnapshot);
  return replayed;
}

export interface V3IndexerSyncOptions {
  provider: any;
  chainId: number;
  contractAddress: string;
  deploymentBlock?: number;
  confirmations?: number;
  forceFromBlock?: number;
  pool?: AnyPgPool | null;
}

export interface V3IndexerSyncResult {
  success: boolean;
  running?: boolean;
  reorgDetected: boolean;
  reorgAncestorBlock?: number;
  processedEvents: number;
  fromBlock: number;
  toBlock: number;
  safeHead: number;
  error?: string;
}

const activeV3Syncs = new Set<string>();

export async function syncV3ChainEvents(
  options: V3IndexerSyncOptions
): Promise<V3IndexerSyncResult> {
  const chainId = Number(options.chainId);
  const contractAddress = normalizeAddress(options.contractAddress);
  const syncKey = `${chainId}:${contractAddress}`;

  if (activeV3Syncs.has(syncKey)) {
    return {
      success: true,
      running: true,
      reorgDetected: false,
      processedEvents: 0,
      fromBlock: 0,
      toBlock: 0,
      safeHead: 0,
    };
  }

  activeV3Syncs.add(syncKey);
  try {
    const pool = requireV3Pool(options.pool);
    const provider = options.provider;
    const deploymentBlock = options.deploymentBlock ?? 0;
    const confirmations = options.confirmations ?? getV3Confirmations(chainId);

    const latestBlock = Number(await provider.getBlockNumber());
    const safeHead = Math.max(0, latestBlock - confirmations);

    let reorgDetected = false;
    let reorgAncestorBlock: number | undefined;

    const lastIndexed = await getLastV3IndexedBlock(chainId, contractAddress, pool);
    let fromBlock =
      options.forceFromBlock ??
      (lastIndexed ? lastIndexed.blockNumber + 1 : deploymentBlock);

    if (lastIndexed && lastIndexed.blockNumber >= deploymentBlock) {
      const tipBlock = await provider.getBlock(lastIndexed.blockNumber);
      const tipHash = tipBlock?.hash ? normalizeUnitHash(tipBlock.hash) : null;

      if (!tipHash || tipHash !== lastIndexed.blockHash) {
        reorgDetected = true;
        const storedRes = await pool.query(
          `SELECT block_number, block_hash
           FROM v3_indexed_blocks
           WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND block_number <= $3
           ORDER BY block_number DESC
           LIMIT $4;`,
          [chainId, contractAddress, lastIndexed.blockNumber, REORG_LOOKBACK + 1]
        );

        let ancestor = Math.max(
          deploymentBlock - 1,
          lastIndexed.blockNumber - REORG_LOOKBACK - 1
        );

        for (const row of storedRes.rows || []) {
          const blkNum = Number(row.block_number);
          const storedHash = normalizeUnitHash(row.block_hash);
          const chainBlk = await provider.getBlock(blkNum);
          if (chainBlk?.hash && normalizeUnitHash(chainBlk.hash) === storedHash) {
            ancestor = blkNum;
            break;
          }
        }

        reorgAncestorBlock = ancestor;

        await withV3Transaction(async (client) => {
          await client.query(
            `DELETE FROM v3_events
             WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND block_number > $3;`,
            [chainId, contractAddress, ancestor]
          );
          await client.query(
            `DELETE FROM v3_indexed_blocks
             WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND block_number > $3;`,
            [chainId, contractAddress, ancestor]
          );
          await rebuildV3ProjectionsFromEventsInTx(client, chainId, contractAddress, ancestor);
        }, pool);

        fromBlock = Math.max(deploymentBlock, ancestor + 1);
      }
    }

    if (safeHead < fromBlock) {
      return {
        success: true,
        reorgDetected,
        reorgAncestorBlock,
        processedEvents: 0,
        fromBlock,
        toBlock: safeHead,
        safeHead,
      };
    }

    const CHUNK_SIZE = 10_000;
    let processedEvents = 0;

    for (let start = fromBlock; start <= safeHead; start += CHUNK_SIZE) {
      const end = Math.min(start + CHUNK_SIZE - 1, safeHead);
      const logs = await provider.getLogs({
        address: contractAddress,
        fromBlock: start,
        toBlock: end,
      });

      const parsedEvents: ParsedV3EventInput[] = [];
      const blockNumbersToRecord = new Set<number>();

      for (const rawLog of logs) {
        const parsed = parseV3Log(rawLog, chainId, contractAddress);
        if (parsed) {
          parsedEvents.push(parsed);
          blockNumbersToRecord.add(parsed.blockNumber);
        }
      }

      parsedEvents.sort((a, b) =>
        a.blockNumber !== b.blockNumber
          ? a.blockNumber - b.blockNumber
          : a.logIndex - b.logIndex
      );

      // Ensure lookback window blocks near safeHead are recorded for reorg detection
      const windowStart = Math.max(start, end - REORG_LOOKBACK);
      for (let b = windowStart; b <= end; b++) {
        blockNumbersToRecord.add(b);
      }

      const blockHeaders = new Map<number, { hash: string; parentHash: string }>();
      for (const bNum of blockNumbersToRecord) {
        const blk = await provider.getBlock(bNum);
        if (blk && blk.hash) {
          blockHeaders.set(bNum, {
            hash: normalizeUnitHash(blk.hash),
            parentHash: normalizeUnitHash(blk.parentHash || ethers.ZeroHash),
          });
        }
      }

      await withV3Transaction(async (client) => {
        for (const ev of parsedEvents) {
          const hdr = blockHeaders.get(ev.blockNumber);
          const evWithHash =
            hdr && ev.blockHash === ethers.ZeroHash
              ? { ...ev, blockHash: hdr.hash }
              : ev;
          const applied = await applyV3EventInTx(client, evWithHash);
          if (applied) {
            processedEvents++;
          }
        }

        const sortedBlocks = Array.from(blockHeaders.entries()).sort((a, b) => a[0] - b[0]);
        for (const [bNum, hdr] of sortedBlocks) {
          await client.query(
            `INSERT INTO v3_indexed_blocks (chain_id, contract_address, block_number, block_hash, parent_hash)
             VALUES ($1, $2, $3, $4, $5)
             ON CONFLICT (chain_id, contract_address, block_number) DO UPDATE SET
               block_hash = EXCLUDED.block_hash,
               parent_hash = EXCLUDED.parent_hash;`,
            [chainId, contractAddress, bNum, hdr.hash, hdr.parentHash]
          );
        }
      }, pool);
    }

    return {
      success: true,
      reorgDetected,
      reorgAncestorBlock,
      processedEvents,
      fromBlock,
      toBlock: safeHead,
      safeHead,
    };
  } catch (err: any) {
    return {
      success: false,
      reorgDetected: false,
      processedEvents: 0,
      fromBlock: 0,
      toBlock: 0,
      safeHead: 0,
      error: err?.message || "Unknown v3 indexer error",
    };
  } finally {
    activeV3Syncs.delete(syncKey);
  }
}
