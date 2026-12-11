// Rebuilds who holds what from the contract's events. Pure: no network, no browser.
import { ethers } from "ethers";
import { ROLES, type RoleName } from "./config";
import { bytes32ToText } from "./ids";
import type { HistoryEntry } from "@/types/pharmatree";

export type ChainEvent = {
  name: string;
  args: any;
  block: number;
  logIndex: number;
  txHash: string;
};

export type TrailStep = { label: string; by: string; to?: string; time?: number; txHash: string };

export type PackStatus = "active" | "sold" | "quarantined";

export type Pack = {
  code: string;
  batchId: number;
  /** Owner while loose. A boxed pack belongs to the box owner (see ownerOf). */
  owner: string;
  boxId: bigint;
  status: PackStatus;
  soldBy?: string;
  soldAt?: number;
  quarantinedBy?: string;
  quarantinedAt?: number;
  /** What happened to this pack, oldest first. */
  trail: TrailStep[];
};

export type BoxStatus = "open" | "sealed" | "shipped" | "received" | "closed";

export type Box = {
  id: bigint;
  owner: string;
  receiver: string;
  batchId: number;
  status: BoxStatus;
  nonce: number;
  packs: Set<string>;
  shipment: number;
  shippedAt?: number;
};

export type Batch = {
  id: number;
  manufacturer: string;
  name: string;
  lot: string;
  expiry: number;
  recalled: boolean;
  recallClearAfter: number | null;
  createdAt: number;
  packs: string[];
  shipments: number;
};

export type Ledger = {
  batches: Map<number, Batch>;
  packs: Map<string, Pack>;
  boxes: Map<bigint, Box>;
  roles: Record<RoleName, Set<string>>;
  history: HistoryEntry[];
};

const BOX_STATUS: BoxStatus[] = ["closed", "open", "sealed", "shipped", "received", "closed"];

const ROLE_BY_HASH = new Map<string, RoleName>(
  (Object.keys(ROLES) as RoleName[]).map((name) => [ROLES[name], name])
);

export const shipmentRowId = (box: Box): string => `${box.batchId}-T${box.shipment}`;
export const holderSuffix = (address: string): string => address.slice(2, 6).toLowerCase();
export const ownerOf = (ledger: Ledger, pack: Pack): string =>
  pack.boxId ? ledger.boxes.get(pack.boxId)!.owner : pack.owner;

export function buildLedger(events: ChainEvent[], blockTimes: Map<number, number> = new Map()): Ledger {
  const ledger: Ledger = {
    batches: new Map(),
    packs: new Map(),
    boxes: new Map(),
    roles: { manufacturer: new Set(), handler: new Set(), dispenser: new Set(), qa: new Set() },
    history: [],
  };
  const { batches, packs, boxes, roles } = ledger;
  const historyByKey = new Map<string, HistoryEntry>();

  const ordered = [...events].sort((a, b) => a.block - b.block || a.logIndex - b.logIndex);

  for (const ev of ordered) {
    const a = ev.args;
    const time = blockTimes.get(ev.block);

    /** One history line per (transaction, row); `count` accumulates across events. */
    const log = (type: string, id: string, batchId: number, count: number, extra: Partial<HistoryEntry> = {}) => {
      const key = `${ev.txHash}|${type}|${id}`;
      const found = historyByKey.get(key);
      if (found) {
        found.quantity = String(Number(found.quantity) + count);
        return;
      }
      const entry: HistoryEntry = {
        id,
        batchId: String(batchId),
        type,
        txHash: ev.txHash,
        blockNumber: ev.block,
        timestamp: time,
        quantity: String(count),
        ...extra,
      };
      historyByKey.set(key, entry);
      ledger.history.push(entry);
    };

    const step = (code: string, label: string, by: string, to?: string) =>
      packs.get(code)!.trail.push({ label, by, to, time, txHash: ev.txHash });

    switch (ev.name) {
      case "RoleGranted": {
        const role = ROLE_BY_HASH.get(a.role);
        if (role) roles[role].add(ethers.getAddress(a.account));
        break;
      }
      case "RoleRevoked": {
        const role = ROLE_BY_HASH.get(a.role);
        if (role) roles[role].delete(ethers.getAddress(a.account));
        break;
      }
      case "BatchCreated":
        batches.set(Number(a.batchId), {
          id: Number(a.batchId),
          manufacturer: a.manufacturer,
          name: bytes32ToText(a.gtinHash),
          lot: bytes32ToText(a.lotHash),
          expiry: Number(a.expiry),
          recalled: false,
          recallClearAfter: null,
          createdAt: time ?? 0,
          packs: [],
          shipments: 0,
        });
        break;
      case "UnitsRegistered": {
        const batchId = Number(a.batchId);
        for (const code of a.unitHashes as string[]) {
          packs.set(code, { code, batchId, owner: a.manufacturer, boxId: 0n, status: "active", trail: [] });
          batches.get(batchId)!.packs.push(code);
          step(code, "Made", a.manufacturer);
        }
        log("UnitCreated", String(batchId), batchId, a.unitHashes.length, { from: a.manufacturer });
        break;
      }
      case "BoxCreated":
        boxes.set(BigInt(a.boxId), {
          id: BigInt(a.boxId),
          owner: a.owner,
          receiver: ethers.ZeroAddress,
          batchId: 0,
          status: "open",
          nonce: 0,
          packs: new Set(),
          shipment: 0,
        });
        break;
      case "UnitsAdded": {
        const box = boxes.get(BigInt(a.boxId))!;
        for (const code of a.unitHashes as string[]) {
          const pack = packs.get(code)!;
          pack.boxId = box.id;
          box.packs.add(code);
          box.batchId = pack.batchId;
        }
        break;
      }
      case "UnitsRemoved": {
        const box = boxes.get(BigInt(a.boxId))!;
        for (const code of a.unitHashes as string[]) {
          const pack = packs.get(code)!;
          pack.boxId = 0n;
          pack.owner = a.actor;
          box.packs.delete(code);
        }
        break;
      }
      case "BoxSealed":
        boxes.get(BigInt(a.boxId))!.status = "sealed";
        break;
      case "BoxShipped": {
        const box = boxes.get(BigInt(a.boxId))!;
        const batch = batches.get(box.batchId)!;
        box.shipment = ++batch.shipments;
        box.status = "shipped";
        box.receiver = a.receiver;
        box.shippedAt = time;
        for (const code of box.packs) step(code, "Sent", a.from, a.receiver);
        log("TransferInitiated", shipmentRowId(box), box.batchId, box.packs.size, { from: a.from, to: a.receiver });
        break;
      }
      case "ShipmentCancelled": {
        const box = boxes.get(BigInt(a.boxId))!;
        log("TransferCancelled", shipmentRowId(box), box.batchId, box.packs.size, { from: a.actor, to: box.receiver });
        for (const code of box.packs) step(code, "Send cancelled", a.actor);
        box.status = BOX_STATUS[Number(a.restoredStatus)];
        box.receiver = ethers.ZeroAddress;
        box.nonce += 1;
        break;
      }
      case "ExceptionsReported": {
        const box = boxes.get(BigInt(a.boxId))!;
        for (const code of a.exceptionUnits as string[]) {
          const pack = packs.get(code)!;
          pack.boxId = 0n;
          pack.owner = a.sender;
          pack.status = "quarantined";
          pack.quarantinedBy = a.receiver;
          pack.quarantinedAt = time;
          box.packs.delete(code);
          step(code, "Rejected on delivery", a.receiver, a.sender);
        }
        log("TransferRejected", shipmentRowId(box), box.batchId, a.exceptionUnits.length, {
          from: a.sender,
          to: a.receiver,
          rejectedBy: a.receiver,
        });
        break;
      }
      case "BoxReceived": {
        const box = boxes.get(BigInt(a.boxId))!;
        box.owner = a.receiver;
        box.receiver = ethers.ZeroAddress;
        box.status = box.packs.size ? "received" : "closed";
        box.nonce += 1;
        for (const code of box.packs) step(code, "Received", a.receiver);
        if (box.packs.size) {
          log("TransferCompleted", shipmentRowId(box), box.batchId, box.packs.size, { from: a.from, to: a.receiver });
        }
        break;
      }
      case "BoxClosed":
        boxes.get(BigInt(a.boxId))!.status = "closed";
        break;
      case "UnitSold": {
        const pack = packs.get(a.unitHash)!;
        if (pack.boxId) boxes.get(pack.boxId)!.packs.delete(pack.code);
        pack.boxId = 0n;
        pack.owner = a.soldBy;
        pack.status = "sold";
        pack.soldBy = a.soldBy;
        pack.soldAt = time;
        step(pack.code, "Sold", a.soldBy);
        log("UnitSold", `${pack.batchId}-S${holderSuffix(a.soldBy)}`, pack.batchId, 1, { from: a.soldBy });
        break;
      }
      case "UnitQuarantined": {
        const pack = packs.get(a.unitHash)!;
        if (pack.boxId) {
          const box = boxes.get(pack.boxId)!;
          pack.owner = box.owner;
          box.packs.delete(pack.code);
          pack.boxId = 0n;
        }
        pack.status = "quarantined";
        pack.quarantinedBy = a.by;
        pack.quarantinedAt = time;
        step(pack.code, "Put on hold", a.by);
        break;
      }
      case "UnitReleased": {
        const pack = packs.get(a.unitHash)!;
        pack.status = "active";
        pack.quarantinedBy = undefined;
        step(pack.code, "Hold released", a.by);
        log("UnitReclaimed", String(pack.batchId), pack.batchId, 1, { from: a.by });
        break;
      }
      case "BatchRecalled":
        batches.get(Number(a.batchId))!.recalled = true;
        break;
      case "RecallClearProposed":
        batches.get(Number(a.batchId))!.recallClearAfter = Number(a.executeAfter);
        break;
      case "RecallClearCancelled":
        batches.get(Number(a.batchId))!.recallClearAfter = null;
        break;
      case "BatchRecallCleared": {
        const batch = batches.get(Number(a.batchId))!;
        batch.recalled = false;
        batch.recallClearAfter = null;
        break;
      }
    }
  }

  ledger.history.reverse();
  return ledger;
}
