// Turns the pack ledger into the quantity rows the screens show ("Unit #3, 40 in stock").
import { ethers } from "ethers";
import type { UnitRecord } from "@/types/pharmatree";
import { holderSuffix, ownerOf, shipmentRowId, type Batch, type Ledger, type Pack } from "./ledger";

export type RowKind = "stock" | "transit" | "sold" | "quarantine";

export type Row = {
  kind: RowKind;
  batchId: number;
  owner: string;
  /** Loose packs first, so taking part of a row opens as few boxes as possible. */
  packs: string[];
  boxId?: bigint;
};

export type RowSet = { units: UnitRecord[]; rows: Map<string, Row> };

const STATUS: Record<RowKind, number> = { stock: 0, transit: 1, sold: 2, quarantine: 3 };

function rowFor(ledger: Ledger, batch: Batch, pack: Pack): { id: string; row: Row } {
  const owner = ownerOf(ledger, pack);
  const box = pack.boxId ? ledger.boxes.get(pack.boxId)! : null;
  const base = { batchId: batch.id, owner, packs: [] as string[] };

  if (box?.status === "shipped") {
    return { id: shipmentRowId(box), row: { ...base, kind: "transit", boxId: box.id } };
  }
  if (pack.status === "sold") {
    return { id: `${batch.id}-S${holderSuffix(owner)}`, row: { ...base, kind: "sold" } };
  }
  if (pack.status === "quarantined") {
    return { id: `${batch.id}-Q${holderSuffix(owner)}`, row: { ...base, kind: "quarantine" } };
  }
  const isMaker = owner.toLowerCase() === batch.manufacturer.toLowerCase();
  return {
    id: isMaker ? String(batch.id) : `${batch.id}-H${holderSuffix(owner)}`,
    row: { ...base, kind: "stock" },
  };
}

export function buildRows(ledger: Ledger, now = Math.floor(Date.now() / 1000)): RowSet {
  const rows = new Map<string, Row>();

  for (const batch of ledger.batches.values()) {
    // The manufacturer's row anchors the batch even after everything has been sent on.
    rows.set(String(batch.id), { kind: "stock", batchId: batch.id, owner: batch.manufacturer, packs: [] });

    for (const code of batch.packs) {
      const pack = ledger.packs.get(code)!;
      // Packs in a box that was never sealed cannot be moved by this app; leave them out.
      if (pack.boxId && ledger.boxes.get(pack.boxId)!.status === "open") continue;
      const { id, row } = rowFor(ledger, batch, pack);
      const existing = rows.get(id) ?? row;
      if (pack.boxId) existing.packs.push(code);
      else existing.packs.unshift(code);
      rows.set(id, existing);
    }
  }

  const units: UnitRecord[] = [...rows.entries()].map(([id, row]) => {
    const batch = ledger.batches.get(row.batchId)!;
    const isRoot = id === String(batch.id);
    const box = row.boxId ? ledger.boxes.get(row.boxId)! : null;
    const first = row.packs.length ? ledger.packs.get(row.packs[0])! : null;
    const unit: UnitRecord = {
      id,
      displayId: id,
      parentId: isRoot ? "0" : String(batch.id),
      rootId: isRoot ? "0" : String(batch.id),
      level: isRoot ? 2 : 3,
      status: STATUS[row.kind],
      manufacturer: batch.manufacturer,
      currentOwner: row.owner,
      pendingReceiver: box ? box.receiver : ethers.ZeroAddress,
      metadata: `${batch.name},${batch.lot}`,
      quantity: String(row.packs.length),
      ownerLabel: row.owner,
      createdAt: batch.createdAt,
      expiry: batch.expiry,
      isRecalled: batch.recalled,
      isExpired: batch.expiry <= now,
    };
    if (box) {
      unit.initiatedAt = box.shippedAt;
      unit.initiatedFrom = box.owner;
      unit.initiatedTo = box.receiver;
    }
    if (row.kind === "sold") unit.soldAt = first?.soldAt;
    if (row.kind === "quarantine") {
      unit.rejectedBy = first?.quarantinedBy;
      unit.rejectedFrom = row.owner;
      unit.rejectedAt = first?.quarantinedAt;
    }
    return unit;
  });

  units.sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  return { units, rows };
}
