/**
 * Milestone M2: PharmaTree v3 Indexer, Idempotent Replay, Reorg Rollback,
 * Rebuild Checksum & Reconciliation Test Suite.
 */

import { describe, it, expect, beforeEach } from "vitest";
import { ethers } from "ethers";
import {
  v3EventInterface,
  syncV3ChainEvents,
  getV3Confirmations,
} from "../src/lib/v3/indexer";
import {
  normalizeUnitHash,
  setV3BoxSscc,
  getV3BoxBySscc,
  getV3Box,
} from "../src/lib/v3/db";
import {
  rebuildV3Database,
  computeV3StateChecksum,
} from "../../backend/scripts/rebuild-v3-db";
import { reconcileV3DbVsChain } from "../../backend/scripts/reconcile-v3-db-chain";

interface MockBlock {
  number: number;
  hash: string;
  parentHash: string;
}

interface MockLog {
  topics: string[];
  data: string;
  transactionHash: string;
  index: number;
  blockNumber: number;
  blockHash: string;
}

/**
 * Faithful in-memory SQL store for v3 projection, event, and block tables
 * supporting BEGIN / COMMIT / ROLLBACK transaction snapshots.
 */
class InMemoryV3SqlPool {
  private batches = new Map<string, any>();
  private boxes = new Map<string, any>();
  private units = new Map<string, any>();
  private boxMembers: any[] = [];
  private events: any[] = [];
  private indexedBlocks = new Map<string, any>();
  private nextEventId = 1;
  private nextMemberId = 1;

  private snapshot: any = null;

  private cloneState() {
    return {
      batches: new Map(Array.from(this.batches.entries()).map(([k, v]) => [k, { ...v }])),
      boxes: new Map(Array.from(this.boxes.entries()).map(([k, v]) => [k, { ...v }])),
      units: new Map(Array.from(this.units.entries()).map(([k, v]) => [k, { ...v }])),
      boxMembers: this.boxMembers.map((m) => ({ ...m })),
      events: this.events.map((e) => ({ ...e, payload: structuredClone(e.payload) })),
      indexedBlocks: new Map(
        Array.from(this.indexedBlocks.entries()).map(([k, v]) => [k, { ...v }])
      ),
      nextEventId: this.nextEventId,
      nextMemberId: this.nextMemberId,
    };
  }

  private restoreState(snap: any) {
    this.batches = snap.batches;
    this.boxes = snap.boxes;
    this.units = snap.units;
    this.boxMembers = snap.boxMembers;
    this.events = snap.events;
    this.indexedBlocks = snap.indexedBlocks;
    this.nextEventId = snap.nextEventId;
    this.nextMemberId = snap.nextMemberId;
  }

  async connect() {
    return {
      query: (sql: string, params?: any[]) => this.query(sql, params),
      release: () => {},
    };
  }

  async end() {}

  async query(sql: string, params: any[] = []): Promise<{ rows: any[]; rowCount: number }> {
    const s = sql.trim();

    if (/^SET\s+/i.test(s)) return { rows: [], rowCount: 0 };
    if (/^BEGIN$/i.test(s)) {
      this.snapshot = this.cloneState();
      return { rows: [], rowCount: 0 };
    }
    if (/^COMMIT$/i.test(s)) {
      this.snapshot = null;
      return { rows: [], rowCount: 0 };
    }
    if (/^ROLLBACK$/i.test(s)) {
      if (this.snapshot) {
        this.restoreState(this.snapshot);
        this.snapshot = null;
      }
      return { rows: [], rowCount: 0 };
    }

    // v3_indexed_blocks
    if (/SELECT\s+block_number,\s*block_hash,\s*parent_hash[\s\S]*FROM\s+v3_indexed_blocks/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.indexedBlocks.values())
        .filter((b) => b.chain_id === cid && b.contract_address === addr.toLowerCase())
        .sort((a, b) => b.block_number - a.block_number)
        .slice(0, 1);
      return { rows, rowCount: rows.length };
    }
    if (/SELECT\s+block_number,\s*block_hash[\s\S]*FROM\s+v3_indexed_blocks/i.test(s)) {
      const [cid, addr, maxBlk, lim] = params;
      const rows = Array.from(this.indexedBlocks.values())
        .filter(
          (b) =>
            b.chain_id === cid &&
            b.contract_address === addr.toLowerCase() &&
            b.block_number <= maxBlk
        )
        .sort((a, b) => b.block_number - a.block_number)
        .slice(0, lim);
      return { rows, rowCount: rows.length };
    }
    if (/INSERT\s+INTO\s+v3_indexed_blocks/i.test(s)) {
      const [cid, addr, bNum, bHash, pHash] = params;
      const k = `${cid}:${addr.toLowerCase()}:${bNum}`;
      this.indexedBlocks.set(k, {
        chain_id: cid,
        contract_address: addr.toLowerCase(),
        block_number: bNum,
        block_hash: bHash.toLowerCase(),
        parent_hash: pHash.toLowerCase(),
      });
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE\s+FROM\s+v3_indexed_blocks/i.test(s)) {
      const [cid, addr, blk] = params;
      for (const [k, v] of this.indexedBlocks.entries()) {
        if (v.chain_id === cid && v.contract_address === addr.toLowerCase()) {
          if (blk === undefined || v.block_number > blk) {
            this.indexedBlocks.delete(k);
          }
        }
      }
      return { rows: [], rowCount: 1 };
    }

    // v3_events
    if (/INSERT\s+INTO\s+v3_events/i.test(s)) {
      const [
        chain_id,
        contract_address,
        tx_hash,
        log_index,
        block_number,
        block_hash,
        event_name,
        batch_id,
        box_id,
        unit_hash,
        actor_address,
        target_address,
        payloadStr,
      ] = params;
      const dup = this.events.find(
        (e) => e.chain_id === chain_id && e.tx_hash === tx_hash && e.log_index === log_index
      );
      if (dup) {
        return { rows: [], rowCount: 0 };
      }
      const id = this.nextEventId++;
      this.events.push({
        id,
        chain_id,
        contract_address: contract_address.toLowerCase(),
        tx_hash,
        log_index,
        block_number,
        block_hash,
        event_name,
        batch_id,
        box_id,
        unit_hash,
        actor_address,
        target_address,
        payload: JSON.parse(payloadStr),
      });
      return { rows: [{ id }], rowCount: 1 };
    }
    if (/DELETE\s+FROM\s+v3_events/i.test(s)) {
      const [cid, addr, blk] = params;
      this.events = this.events.filter((e) => {
        if (e.chain_id !== cid || e.contract_address !== addr.toLowerCase()) return true;
        return blk !== undefined ? e.block_number <= blk : false;
      });
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+\*\s+FROM\s+v3_events/i.test(s)) {
      const [cid, addr, upTo] = params;
      const rows = this.events
        .filter(
          (e) =>
            e.chain_id === cid &&
            e.contract_address === addr.toLowerCase() &&
            (upTo === undefined || e.block_number <= upTo)
        )
        .sort((a, b) =>
          a.block_number !== b.block_number
            ? a.block_number - b.block_number
            : a.log_index - b.log_index
        );
      return { rows, rowCount: rows.length };
    }

    // Wipes
    if (/DELETE\s+FROM\s+v3_box_members/i.test(s)) {
      const [cid, addr] = params;
      this.boxMembers = this.boxMembers.filter(
        (m) => !(m.chain_id === cid && m.contract_address === addr.toLowerCase())
      );
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE\s+FROM\s+v3_units/i.test(s)) {
      const [cid, addr] = params;
      for (const [k, v] of this.units.entries()) {
        if (v.chain_id === cid && v.contract_address === addr.toLowerCase()) {
          this.units.delete(k);
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE\s+FROM\s+v3_boxes/i.test(s)) {
      const [cid, addr] = params;
      for (const [k, v] of this.boxes.entries()) {
        if (v.chain_id === cid && v.contract_address === addr.toLowerCase()) {
          this.boxes.delete(k);
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (/DELETE\s+FROM\s+v3_batches/i.test(s)) {
      const [cid, addr] = params;
      for (const [k, v] of this.batches.entries()) {
        if (v.chain_id === cid && v.contract_address === addr.toLowerCase()) {
          this.batches.delete(k);
        }
      }
      return { rows: [], rowCount: 1 };
    }

    // Batches CRUD
    if (/INSERT\s+INTO\s+v3_batches/i.test(s)) {
      const [cid, addr, batchId, gtinHash, lotHash, expiry, declaredCount, manufacturer, createdBlock] =
        params;
      const k = `${cid}:${addr.toLowerCase()}:${batchId}`;
      if (!this.batches.has(k)) {
        this.batches.set(k, {
          chain_id: cid,
          contract_address: addr.toLowerCase(),
          batch_id: batchId,
          gtin_hash: gtinHash,
          lot_hash: lotHash,
          gtin: null,
          lot: null,
          expiry,
          declared_count: declaredCount,
          manufacturer,
          status: "OPEN",
          recalled: false,
          registered_count: 0,
          active_count: 0,
          sold_count: 0,
          quarantined_count: 0,
          recall_clear_pending: false,
          recall_clear_after: 0,
          created_block: createdBlock,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+batch_id,\s*gtin,\s*lot[\s\S]*FROM\s+v3_batches/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.batches.values())
        .filter(
          (b) =>
            b.chain_id === cid &&
            b.contract_address === addr.toLowerCase() &&
            (b.gtin !== null || b.lot !== null)
        )
        .map((b) => ({ batch_id: b.batch_id, gtin: b.gtin ?? null, lot: b.lot ?? null }));
      return { rows, rowCount: rows.length };
    }
    if (/UPDATE\s+v3_batches/i.test(s)) {
      const [cid, addr, batchId] = params;
      const b = this.batches.get(`${cid}:${addr.toLowerCase()}:${batchId}`);
      if (!b) return { rows: [], rowCount: 0 };
      if (/SET\s+gtin\s*=\s*COALESCE/i.test(s)) {
        b.gtin = b.gtin ?? params[3];
        b.lot = b.lot ?? params[4];
      } else if (/registered_count\s*=\s*registered_count\s*\+\s*\$4/i.test(s)) {
        b.registered_count += params[3];
        b.active_count += params[3];
      } else if (/SET\s+status\s*=\s*'CLOSED'/i.test(s)) {
        b.status = "CLOSED";
      } else if (/SET\s+status\s*=\s*'OPEN'/i.test(s)) {
        b.status = "OPEN";
      } else if (/quarantined_count\s*=\s*quarantined_count\s*\+\s*\$4/i.test(s)) {
        b.active_count = Math.max(0, b.active_count - params[3]);
        b.quarantined_count += params[3];
      } else if (/sold_count\s*=\s*sold_count\s*\+\s*1/i.test(s)) {
        b.active_count = Math.max(0, b.active_count - 1);
        b.sold_count += 1;
      } else if (/quarantined_count\s*=\s*quarantined_count\s*\+\s*1/i.test(s)) {
        b.active_count = Math.max(0, b.active_count - 1);
        b.quarantined_count += 1;
      } else if (/active_count\s*=\s*active_count\s*\+\s*1/i.test(s)) {
        b.quarantined_count = Math.max(0, b.quarantined_count - 1);
        b.active_count += 1;
      } else if (/SET\s+recalled\s*=\s*TRUE/i.test(s)) {
        b.recalled = true;
        b.recall_clear_pending = false;
        b.recall_clear_after = 0;
      } else if (/SET\s+recall_clear_pending\s*=\s*TRUE/i.test(s)) {
        b.recall_clear_pending = true;
        b.recall_clear_after = params[3];
      } else if (/SET\s+recalled\s*=\s*FALSE/i.test(s)) {
        b.recalled = false;
        b.recall_clear_pending = false;
        b.recall_clear_after = 0;
      } else if (/SET\s+recall_clear_pending\s*=\s*FALSE/i.test(s)) {
        b.recall_clear_pending = false;
        b.recall_clear_after = 0;
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+\*\s+FROM\s+v3_batches/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.batches.values())
        .filter((b) => b.chain_id === cid && b.contract_address === addr.toLowerCase())
        .sort((a, b) => a.batch_id - b.batch_id);
      return { rows, rowCount: rows.length };
    }

    // Boxes CRUD
    if (/INSERT\s+INTO\s+v3_boxes/i.test(s)) {
      if (/\bsscc\b/i.test(s)) {
        const [cid, addr, boxId, sscc, owner, blk] = params;
        const k = `${cid}:${addr.toLowerCase()}:${boxId}`;
        const existing = this.boxes.get(k);
        if (existing) {
          existing.sscc = sscc;
          return { rows: [existing], rowCount: 1 };
        }
        const created = {
          chain_id: cid,
          contract_address: addr.toLowerCase(),
          box_id: boxId,
          parent_box_id: "0",
          sscc,
          batch_id: 0,
          owner_address: owner,
          intended_receiver: null,
          status: "OPEN",
          pre_ship_status: null,
          member_count: 0,
          receive_nonce: 0,
          updated_block: blk,
        };
        this.boxes.set(k, created);
        return { rows: [created], rowCount: 1 };
      }

      const [cid, addr, boxId, parentBoxId, owner, blk] = params;
      const k = `${cid}:${addr.toLowerCase()}:${boxId}`;
      const existing = this.boxes.get(k);
      if (existing) {
        existing.owner_address = owner;
        existing.updated_block = blk;
      } else {
        this.boxes.set(k, {
          chain_id: cid,
          contract_address: addr.toLowerCase(),
          box_id: boxId,
          parent_box_id: parentBoxId,
          sscc: null,
          batch_id: 0,
          owner_address: owner,
          intended_receiver: null,
          status: "OPEN",
          pre_ship_status: null,
          member_count: 0,
          receive_nonce: 0,
          updated_block: blk,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+box_id,\s*sscc[\s\S]*FROM\s+v3_boxes/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.boxes.values())
        .filter(
          (b) =>
            b.chain_id === cid &&
            b.contract_address === addr.toLowerCase() &&
            b.sscc !== null &&
            b.sscc !== undefined
        )
        .map((b) => ({ box_id: b.box_id, sscc: b.sscc }));
      return { rows, rowCount: rows.length };
    }
    if (/SELECT\s+owner_address,\s*status,\s*member_count[\s\S]*FROM\s+v3_boxes/i.test(s)) {
      const [cid, addr, boxId] = params;
      const b = this.boxes.get(`${cid}:${addr.toLowerCase()}:${boxId}`);
      return { rows: b ? [b] : [], rowCount: b ? 1 : 0 };
    }
    if (/UPDATE\s+v3_boxes/i.test(s)) {
      const [cid, addr, boxId] = params;
      const b = this.boxes.get(`${cid}:${addr.toLowerCase()}:${boxId}`);
      if (!b) return { rows: [], rowCount: 0 };
      if (/SET\s+sscc\s*=\s*COALESCE/i.test(s)) {
        b.sscc = b.sscc ?? params[3];
      } else if (/CASE\s+WHEN\s+batch_id\s*=\s*0/i.test(s)) {
        if (b.batch_id === 0) b.batch_id = params[3];
        b.member_count += params[4];
        b.updated_block = params[5];
      } else if (/member_count\s*=\s*GREATEST\(0,\s*member_count\s*-\s*\$4\)/i.test(s)) {
        b.member_count = Math.max(0, b.member_count - params[3]);
        b.updated_block = params[4];
      } else if (/SET\s+status\s*=\s*'SEALED'/i.test(s)) {
        b.status = "SEALED";
        b.updated_block = params[3];
      } else if (/SET\s+status\s*=\s*'SHIPPED'/i.test(s)) {
        b.status = "SHIPPED";
        b.pre_ship_status = params[3];
        b.intended_receiver = params[4];
        b.updated_block = params[5];
      } else if (/SET\s+status\s*=\s*\$4,\s*intended_receiver\s*=\s*NULL/i.test(s)) {
        b.status = params[3];
        b.intended_receiver = null;
        b.updated_block = params[4];
      } else if (/SET\s+owner_address\s*=\s*\$4/i.test(s)) {
        b.owner_address = params[3];
        b.intended_receiver = null;
        b.receive_nonce = params[4];
        b.status = params[5];
        b.updated_block = params[6];
      } else if (/SET\s+status\s*=\s*'CLOSED'/i.test(s)) {
        b.status = "CLOSED";
        b.updated_block = params[3];
      } else if (/member_count\s*=\s*GREATEST\(0,\s*member_count\s*-\s*1\)/i.test(s)) {
        b.member_count = Math.max(0, b.member_count - 1);
        b.updated_block = params[3];
      } else if (/SET\s+member_count\s*=\s*\$4,\s*batch_id\s*=\s*CASE/i.test(s)) {
        b.member_count = params[3];
        if (params[4]) b.batch_id = 0;
        b.updated_block = params[5];
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+\*\s+FROM\s+v3_boxes/i.test(s)) {
      const [cid, addr] = params;
      if (/AND\s+box_id\s*=\s*\$3/i.test(s)) {
        const b = this.boxes.get(`${cid}:${addr.toLowerCase()}:${params[2]}`);
        return { rows: b ? [b] : [], rowCount: b ? 1 : 0 };
      }
      if (/AND\s+sscc\s*=\s*\$3/i.test(s)) {
        const rows = Array.from(this.boxes.values()).filter(
          (b) => b.chain_id === cid && b.contract_address === addr.toLowerCase() && b.sscc === params[2]
        );
        return { rows: rows.slice(0, 1), rowCount: rows.length > 0 ? 1 : 0 };
      }
      const rows = Array.from(this.boxes.values())
        .filter((b) => b.chain_id === cid && b.contract_address === addr.toLowerCase())
        .sort((a, b) => a.box_id.localeCompare(b.box_id));
      return { rows, rowCount: rows.length };
    }

    // Units CRUD
    if (/INSERT\s+INTO\s+v3_units/i.test(s)) {
      const [cid, addr, uh, batchId, owner, blk] = params;
      const k = `${cid}:${addr.toLowerCase()}:${uh}`;
      if (!this.units.has(k)) {
        this.units.set(k, {
          chain_id: cid,
          contract_address: addr.toLowerCase(),
          unit_hash: uh,
          batch_id: batchId,
          status: "ACTIVE",
          owner_address: owner,
          box_id: null,
          remaining_count: null,
          updated_block: blk,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+unit_hash,\s*remaining_count[\s\S]*FROM\s+v3_units/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.units.values())
        .filter(
          (u) =>
            u.chain_id === cid &&
            u.contract_address === addr.toLowerCase() &&
            u.remaining_count !== null &&
            u.remaining_count !== undefined
        )
        .map((u) => ({ unit_hash: u.unit_hash, remaining_count: u.remaining_count }));
      return { rows, rowCount: rows.length };
    }
    if (/SELECT\s+batch_id\s+FROM\s+v3_units/i.test(s)) {
      const [cid, addr, uh] = params;
      const u = this.units.get(`${cid}:${addr.toLowerCase()}:${uh}`);
      return { rows: u ? [{ batch_id: u.batch_id }] : [], rowCount: u ? 1 : 0 };
    }
    if (/UPDATE\s+v3_units/i.test(s)) {
      if (/WHERE\s+chain_id\s*=\s*\$1\s+AND\s+LOWER\(contract_address\)\s*=\s*\$2\s+AND\s+box_id\s*=\s*\$3/i.test(s)) {
        const [cid, addr, boxId, receiver, blk] = params;
        for (const u of this.units.values()) {
          if (u.chain_id === cid && u.contract_address === addr.toLowerCase() && u.box_id === boxId) {
            u.owner_address = receiver;
            u.updated_block = blk;
          }
        }
        return { rows: [], rowCount: 1 };
      }
      const [cid, addr, uh] = params;
      const u = this.units.get(`${cid}:${addr.toLowerCase()}:${uh}`);
      if (!u) return { rows: [], rowCount: 0 };
      if (/SET\s+remaining_count\s*=\s*COALESCE/i.test(s)) {
        u.remaining_count = u.remaining_count ?? params[3];
      } else if (/SET\s+box_id\s*=\s*\$4,\s*updated_block\s*=\s*\$5/i.test(s)) {
        u.box_id = params[3];
        u.updated_block = params[4];
      } else if (/status\s*=\s*'QUARANTINED'[\s\S]*RETURNING\s+batch_id/i.test(s)) {
        u.box_id = null;
        u.owner_address = params[3];
        u.status = "QUARANTINED";
        u.updated_block = params[4];
        return { rows: [{ batch_id: u.batch_id }], rowCount: 1 };
      } else if (/SET\s+box_id\s*=\s*NULL,\s*owner_address\s*=\s*\$4/i.test(s)) {
        u.box_id = null;
        u.owner_address = params[3];
        u.updated_block = params[4];
      } else if (/SET\s+status\s*=\s*'SOLD'/i.test(s)) {
        u.status = "SOLD";
        u.box_id = null;
        u.owner_address = params[3];
        u.updated_block = params[4];
      } else if (/SET\s+status\s*=\s*'QUARANTINED'/i.test(s)) {
        u.status = "QUARANTINED";
        u.box_id = null;
        if (params[3]) u.owner_address = params[3];
        u.updated_block = params[4];
      } else if (/SET\s+status\s*=\s*'ACTIVE'/i.test(s)) {
        u.status = "ACTIVE";
        u.updated_block = params[3];
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+u\.unit_hash,\s*u\.batch_id,\s*u\.status,\s*u\.box_id/i.test(s)) {
      const [cid, addr] = params;
      const rows = Array.from(this.units.values())
        .filter((u) => u.chain_id === cid && u.contract_address === addr.toLowerCase())
        .sort((a, b) => a.unit_hash.localeCompare(b.unit_hash))
        .map((u) => {
          const box = u.box_id
            ? this.boxes.get(`${cid}:${addr.toLowerCase()}:${u.box_id}`)
            : null;
          return {
            ...u,
            effective_owner: box ? box.owner_address : u.owner_address,
          };
        });
      return { rows, rowCount: rows.length };
    }

    // Box members CRUD
    if (/INSERT\s+INTO\s+v3_box_members/i.test(s)) {
      const [cid, addr, boxId, uh, addedBlk, addedTx] = params;
      const existing = this.boxMembers.find(
        (m) =>
          m.chain_id === cid &&
          m.contract_address === addr.toLowerCase() &&
          m.unit_hash === uh &&
          m.active === true
      );
      if (existing) {
        existing.box_id = boxId;
        existing.added_block = addedBlk;
        existing.added_tx_hash = addedTx;
      } else {
        this.boxMembers.push({
          id: this.nextMemberId++,
          chain_id: cid,
          contract_address: addr.toLowerCase(),
          box_id: boxId,
          unit_hash: uh,
          active: true,
          added_block: addedBlk,
          added_tx_hash: addedTx,
          removed_block: null,
          removed_tx_hash: null,
          removed_reason: null,
        });
      }
      return { rows: [], rowCount: 1 };
    }
    if (/UPDATE\s+v3_box_members/i.test(s)) {
      const [cid, addr, boxId, uh, blk, txHash] = params;
      for (const m of this.boxMembers) {
        if (
          m.chain_id === cid &&
          m.contract_address === addr.toLowerCase() &&
          m.box_id === boxId &&
          m.unit_hash === uh &&
          m.active === true
        ) {
          m.active = false;
          m.removed_block = blk;
          m.removed_tx_hash = txHash;
        }
      }
      return { rows: [], rowCount: 1 };
    }
    if (/SELECT\s+COUNT\(\*\)::INTEGER\s+AS\s+cnt[\s\S]*FROM\s+v3_box_members/i.test(s)) {
      const [cid, addr, boxId] = params;
      const cnt = this.boxMembers.filter(
        (m) =>
          m.chain_id === cid &&
          m.contract_address === addr.toLowerCase() &&
          m.box_id === boxId &&
          m.active === true
      ).length;
      return { rows: [{ cnt }], rowCount: 1 };
    }

    // Direct test mutation helper: force drift on unit or box
    throw new Error(`Unhandled SQL in InMemoryV3SqlPool: ${s.slice(0, 120)}`);
  }

  getUnitRaw(chainId: number, contractAddress: string, unitHash: string) {
    return this.units.get(`${chainId}:${contractAddress.toLowerCase()}:${unitHash.toLowerCase()}`);
  }
  getBoxRaw(chainId: number, contractAddress: string, boxId: string) {
    return this.boxes.get(`${chainId}:${contractAddress.toLowerCase()}:${boxId}`);
  }
  getBatchRaw(chainId: number, contractAddress: string, batchId: number) {
    return this.batches.get(`${chainId}:${contractAddress.toLowerCase()}:${batchId}`);
  }
  getEventCount() {
    return this.events.length;
  }
}

/**
 * Simulates a canonical EVM chain emitting real ABI-encoded PharmaTreeV3 logs
 * and maintaining authoritative on-chain state for batchInfo/boxInfo/unitInfo/effectiveOwner.
 */
class MockV3Chain {
  blocks = new Map<number, MockBlock>();
  logs: MockLog[] = [];
  latestBlock = 0;

  batches = new Map<number, any>();
  boxes = new Map<string, any>();
  units = new Map<string, any>();

  constructor(private readonly contractAddress: string) {
    this.ensureBlock(9, ethers.keccak256(ethers.toUtf8Bytes("blk-9")), ethers.ZeroHash);
  }

  ensureBlock(num: number, hash?: string, parentHash?: string) {
    if (!hash && this.blocks.has(num)) {
      return this.blocks.get(num)!;
    }
    const prev = this.blocks.get(num - 1);
    const b: MockBlock = {
      number: num,
      hash: (hash || ethers.keccak256(ethers.toUtf8Bytes(`blk-${num}-canonical`))).toLowerCase(),
      parentHash: (parentHash || prev?.hash || ethers.ZeroHash).toLowerCase(),
    };
    this.blocks.set(num, b);
    if (num > this.latestBlock) this.latestBlock = num;
    return b;
  }

  emitLog(blockNumber: number, txHash: string, logIndex: number, eventName: string, args: any[]) {
    const blk = this.ensureBlock(blockNumber);
    const fragment = v3EventInterface.getEvent(eventName)!;
    const encoded = v3EventInterface.encodeEventLog(fragment, args);
    this.logs.push({
      topics: encoded.topics,
      data: encoded.data,
      transactionHash: txHash.toLowerCase(),
      index: logIndex,
      blockNumber,
      blockHash: blk.hash,
    });
  }

  readonly provider = {
    getBlockNumber: async () => this.latestBlock,
    getBlock: async (num: number) => this.blocks.get(num) || null,
    getLogs: async (filter: { address: string; fromBlock: number; toBlock: number }) =>
      this.logs.filter(
        (l) => l.blockNumber >= filter.fromBlock && l.blockNumber <= filter.toBlock
      ),
  };

  readonly contract = {
    batchCounter: async () => this.batches.size,
    effectiveOwner: async (unitHash: string) => {
      const u = this.units.get(normalizeUnitHash(unitHash));
      if (!u) return ethers.ZeroAddress;
      if (u.boxId && u.boxId !== "0") {
        return this.boxes.get(u.boxId)?.owner || ethers.ZeroAddress;
      }
      return u.owner;
    },
    unitInfo: async (unitHash: string) => {
      const u = this.units.get(normalizeUnitHash(unitHash));
      if (!u) return [0, ethers.ZeroAddress, 0n, 0, false, 0];
      const b = this.batches.get(u.batchId);
      const eff = await this.contract.effectiveOwner(unitHash);
      return [u.batchId, eff, BigInt(u.boxId || "0"), u.statusCode, Boolean(b?.recalled), b?.expiry || 0];
    },
    boxInfo: async (boxId: bigint) => {
      const bx = this.boxes.get(boxId.toString());
      if (!bx) return [ethers.ZeroAddress, ethers.ZeroAddress, 0, 0, 0, 0, 0n, 0n];
      return [
        bx.owner,
        bx.intendedReceiver || ethers.ZeroAddress,
        bx.batchId,
        bx.memberCount,
        bx.statusCode,
        bx.preShipStatusCode,
        BigInt(bx.receiveNonce),
        BigInt(bx.parentBoxId || "0"),
      ];
    },
    batchInfo: async (batchId: number) => {
      const b = this.batches.get(batchId);
      return [
        b.gtinHash,
        b.lotHash,
        b.manufacturer,
        b.expiry,
        b.statusCode,
        b.recalled,
        b.declaredCount,
        b.registeredCount,
        b.activeCount,
        b.soldCount,
        b.quarantinedCount,
        b.recallClearPending,
        b.recallClearAfter,
      ];
    },
  };
}

describe("Milestone M2: PharmaTree v3 Indexer, Reorg Rollback & Rebuild Parity", () => {
  const chainId = 31337;
  const contractAddress = "0x4444444444444444444444444444444444444444";
  const mfr = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const dist = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const pharmacy = "0xcccccccccccccccccccccccccccccccccccccccc";
  const qa = "0xdddddddddddddddddddddddddddddddddddddddd";
  const admin = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

  let pool: InMemoryV3SqlPool;
  let chain: MockV3Chain;

  const gtinHash = ethers.keccak256(ethers.toUtf8Bytes("07046261398572"));
  const lotHash = ethers.keccak256(ethers.toUtf8Bytes("LOT-V3-001"));
  const expiry = 1900000000;
  const u1 = ethers.keccak256(ethers.toUtf8Bytes("U1"));
  const u2 = ethers.keccak256(ethers.toUtf8Bytes("U2"));
  const u3 = ethers.keccak256(ethers.toUtf8Bytes("U3"));
  const box1 = "1000000000000000001";
  const box2 = "1000000000000000002";

  beforeEach(() => {
    pool = new InMemoryV3SqlPool();
    chain = new MockV3Chain(contractAddress);
  });

  function seedFullLifecycleOnChain() {
    const reasonHash = ethers.keccak256(ethers.toUtf8Bytes("QA reason"));
    const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes("QA evidence"));

    // Block 10: BatchCreated, UnitsRegistered, BatchClosed, BatchReopened
    chain.emitLog(10, "0x01", 0, "BatchCreated", [1, mfr, gtinHash, lotHash, expiry, 5]);
    chain.emitLog(10, "0x02", 0, "UnitsRegistered", [1, mfr, [u1, u2, u3]]);
    chain.emitLog(10, "0x03", 0, "BatchClosed", [1, mfr]);
    chain.emitLog(10, "0x04", 0, "BatchReopened", [1, qa, reasonHash]);

    // Block 11: BoxCreated, UnitsAdded, BoxSealed, BoxShipped, ShipmentCancelled
    chain.emitLog(11, "0x05", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    chain.emitLog(11, "0x06", 0, "UnitsAdded", [BigInt(box1), mfr, [u1, u2]]);
    chain.emitLog(11, "0x07", 0, "BoxSealed", [BigInt(box1), mfr]);
    chain.emitLog(11, "0x08", 0, "BoxShipped", [BigInt(box1), mfr, dist, 2]);
    chain.emitLog(11, "0x09", 0, "ShipmentCancelled", [BigInt(box1), mfr, 2]);

    // Block 12: Shipped -> Received by dist with u2 excepted (quarantined to mfr)
    chain.emitLog(12, "0x0a", 0, "BoxShipped", [BigInt(box1), mfr, dist, 2]);
    chain.emitLog(12, "0x0b", 0, "ExceptionsReported", [BigInt(box1), mfr, dist, [u2], "Missing seal"]);
    chain.emitLog(12, "0x0b", 1, "BoxReceived", [BigInt(box1), mfr, dist, 1, 0n]);

    // Block 13: Re-ship to pharmacy -> Receive intact -> UnitsRemoved(u1) -> add u1 to box2 -> UnitSold(u1) -> BoxClosed(box1)
    chain.emitLog(13, "0x0c", 0, "BoxShipped", [BigInt(box1), dist, pharmacy, 4]);
    chain.emitLog(13, "0x0d", 0, "BoxReceived", [BigInt(box1), dist, pharmacy, 1, 1n]);
    chain.emitLog(13, "0x0e0", 0, "UnitsRemoved", [BigInt(box1), pharmacy, [u1]]);
    chain.emitLog(13, "0x0e0", 1, "BoxClosed", [BigInt(box1)]);
    chain.emitLog(13, "0x0e", 0, "UnitSold", [u1, 1, pharmacy, 0n]);

    // Block 14: UnitReleased(u2), Box2 created + u3 added + u3 quarantined (emptying Open box2 -> batchId=0)
    chain.emitLog(14, "0x0f", 0, "UnitReleased", [u2, 1, qa, evidenceHash]);
    chain.emitLog(14, "0x10", 0, "BoxCreated", [BigInt(box2), mfr, 0n]);
    chain.emitLog(14, "0x11", 0, "UnitsAdded", [BigInt(box2), mfr, [u3]]);
    chain.emitLog(14, "0x12", 0, "UnitQuarantined", [u3, 1, qa, reasonHash, BigInt(box2)]);

    // Block 15: BatchRecalled -> RecallClearProposed -> RecallClearCancelled -> RecallClearProposed -> BatchRecallCleared
    chain.emitLog(15, "0x13", 0, "BatchRecalled", [1, qa, reasonHash]);
    chain.emitLog(15, "0x14", 0, "RecallClearProposed", [1, qa, evidenceHash, 1800000000]);
    chain.emitLog(15, "0x15", 0, "RecallClearCancelled", [1, qa]);
    chain.emitLog(15, "0x16", 0, "RecallClearProposed", [1, qa, evidenceHash, 1800000100]);
    chain.emitLog(15, "0x17", 0, "BatchRecallCleared", [1, admin, evidenceHash]);

    // Set final authoritative on-chain state
    chain.batches.set(1, {
      gtinHash,
      lotHash,
      manufacturer: mfr,
      expiry,
      statusCode: 0, // Open
      recalled: false,
      declaredCount: 5,
      registeredCount: 3,
      activeCount: 1, // u2 active
      soldCount: 1, // u1 sold
      quarantinedCount: 1, // u3 quarantined
      recallClearPending: false,
      recallClearAfter: 0,
    });

    chain.boxes.set(box1, {
      owner: pharmacy,
      intendedReceiver: ethers.ZeroAddress,
      batchId: 1,
      memberCount: 0,
      statusCode: 5, // Closed
      preShipStatusCode: 4, // Received
      receiveNonce: 2,
      parentBoxId: "0",
    });

    chain.boxes.set(box2, {
      owner: mfr,
      intendedReceiver: ethers.ZeroAddress,
      batchId: 0, // Reset when Open box emptied by quarantine
      memberCount: 0,
      statusCode: 1, // Open
      preShipStatusCode: 0,
      receiveNonce: 0,
      parentBoxId: "0",
    });

    chain.units.set(u1, { batchId: 1, owner: pharmacy, boxId: "0", statusCode: 2 }); // Sold
    chain.units.set(u2, { batchId: 1, owner: mfr, boxId: "0", statusCode: 1 }); // Active
    chain.units.set(u3, { batchId: 1, owner: mfr, boxId: "0", statusCode: 3 }); // Quarantined
  }

  it("applies all 20 events idempotently (replaying twice yields 0 duplicate mutations) and matches chain checksum on rebuild", async () => {
    seedFullLifecycleOnChain();

    const res1 = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(res1.success).toBe(true);
    expect(res1.processedEvents).toBe(26);
    expect(res1.reorgDetected).toBe(false);

    // Verify Open box2 batchId was reset to 0 after UnitQuarantined emptied it
    const b2 = pool.getBoxRaw(chainId, contractAddress, box2);
    expect(b2.status).toBe("OPEN");
    expect(b2.batch_id).toBe(0);
    expect(b2.member_count).toBe(0);

    // Replay same range again -> 0 processedEvents, state unchanged
    const res2 = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      forceFromBlock: 10,
      pool,
    });
    expect(res2.success).toBe(true);
    expect(res2.processedEvents).toBe(0);
    expect(pool.getEventCount()).toBe(26);

    // Rebuild DB from v3_events and verify SHA-256 checksum & field-by-field parity vs chain
    const rebuildRes = await rebuildV3Database({
      chainId,
      contractAddress,
      pool,
      contract: chain.contract,
      verifyChain: true,
    });
    expect(rebuildRes.ok).toBe(true);
    expect(rebuildRes.mismatches).toEqual([]);
    expect(rebuildRes.dbChecksum).toBe(rebuildRes.chainChecksum);
    expect(rebuildRes.counts).toEqual({ batches: 1, boxes: 2, units: 3 });

    // Reconcile passes with 0 mismatches
    const recOk = await reconcileV3DbVsChain({
      chainId,
      contractAddress,
      pool,
      contract: chain.contract,
      sampleSize: 10,
    });
    expect(recOk.ok).toBe(true);
    expect(recOk.mismatches).toEqual([]);

    // Inject DB drift on box1 owner -> reconcile detects mismatch and emits alert
    const rawBox1 = pool.getBoxRaw(chainId, contractAddress, box1);
    rawBox1.owner_address = dist;
    const recFail = await reconcileV3DbVsChain({
      chainId,
      contractAddress,
      pool,
      contract: chain.contract,
      sampleSize: 10,
    });
    expect(recFail.ok).toBe(false);
    expect(recFail.alert).toBe("V3_DB_CHAIN_MISMATCH");
    expect(recFail.mismatches.some((m) => m.entity === "box" && m.field === "ownerAddress")).toBe(true);
  });

  it("bulk-updates v3_units.owner_address on BoxReceived without per-unit writes on-chain", async () => {
    chain.emitLog(10, "0x01", 0, "BatchCreated", [1, mfr, gtinHash, lotHash, expiry, 5]);
    chain.emitLog(10, "0x02", 0, "UnitsRegistered", [1, mfr, [u1, u2]]);
    chain.emitLog(10, "0x03", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    chain.emitLog(10, "0x04", 0, "UnitsAdded", [BigInt(box1), mfr, [u1, u2]]);
    chain.emitLog(10, "0x05", 0, "BoxSealed", [BigInt(box1), mfr]);
    chain.emitLog(10, "0x06", 0, "BoxShipped", [BigInt(box1), mfr, dist, 2]);
    chain.emitLog(11, "0x07", 0, "BoxReceived", [BigInt(box1), mfr, dist, 2, 0n]);

    const res = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(res.success).toBe(true);

    expect(pool.getUnitRaw(chainId, contractAddress, u1).owner_address).toBe(dist);
    expect(pool.getUnitRaw(chainId, contractAddress, u2).owner_address).toBe(dist);
    expect(pool.getBoxRaw(chainId, contractAddress, box1).owner_address).toBe(dist);
    expect(pool.getBoxRaw(chainId, contractAddress, box1).receive_nonce).toBe(1);
  });

  it("detects chain reorg, deletes orphaned v3_events and v3_indexed_blocks, rebuilds to ancestor, and applies canonical re-mined events even with identical (txHash, logIndex)", async () => {
    // Blocks 10..13 canonical
    chain.emitLog(10, "0x01", 0, "BatchCreated", [1, mfr, gtinHash, lotHash, expiry, 5]);
    chain.emitLog(10, "0x02", 0, "UnitsRegistered", [1, mfr, [u1]]);
    chain.emitLog(11, "0x03", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    chain.emitLog(12, "0x04", 0, "UnitsAdded", [BigInt(box1), mfr, [u1]]);
    chain.emitLog(13, "0x05", 0, "BoxSealed", [BigInt(box1), mfr]);

    // Fork blocks 14..15: shipped to dist, received, and u1 SOLD
    chain.ensureBlock(14, ethers.keccak256(ethers.toUtf8Bytes("fork-14")), chain.blocks.get(13)!.hash);
    chain.emitLog(14, "0xf14", 0, "BoxShipped", [BigInt(box1), mfr, dist, 2]);
    chain.emitLog(14, "0xf14b", 0, "BoxReceived", [BigInt(box1), mfr, dist, 1, 0n]);

    chain.ensureBlock(15, ethers.keccak256(ethers.toUtf8Bytes("fork-15")), chain.blocks.get(14)!.hash);
    chain.emitLog(15, "0xf15", 0, "UnitSold", [u1, 1, dist, BigInt(box1)]);

    const forkSync = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(forkSync.success).toBe(true);
    expect(pool.getUnitRaw(chainId, contractAddress, u1).status).toBe("SOLD");

    // Reorg at block 14: ancestor is 13.
    // Canonical block 14 re-mines a BoxShipped with the SAME txHash "0xf14" & logIndex 0,
    // but to pharmacy instead of dist, and u1 is NOT sold!
    chain.logs = chain.logs.filter((l) => l.blockNumber <= 13);
    const blk13 = chain.blocks.get(13)!;
    const canon14 = chain.ensureBlock(
      14,
      ethers.keccak256(ethers.toUtf8Bytes("canon-14")),
      blk13.hash
    );
    chain.ensureBlock(
      15,
      ethers.keccak256(ethers.toUtf8Bytes("canon-15")),
      canon14.hash
    );
    chain.emitLog(14, "0xf14", 0, "BoxShipped", [BigInt(box1), mfr, pharmacy, 2]);
    chain.emitLog(15, "0xc15", 0, "BoxReceived", [BigInt(box1), mfr, pharmacy, 1, 0n]);

    const reorgSync = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(reorgSync.success).toBe(true);
    expect(reorgSync.reorgDetected).toBe(true);
    expect(reorgSync.reorgAncestorBlock).toBe(13);

    // Orphaned UnitSold was rolled back and canonical BoxReceived(pharmacy) with reused txHash 0xf14 applied!
    const unitAfter = pool.getUnitRaw(chainId, contractAddress, u1);
    const boxAfter = pool.getBoxRaw(chainId, contractAddress, box1);
    const batchAfter = pool.getBatchRaw(chainId, contractAddress, 1);

    expect(unitAfter.status).toBe("ACTIVE");
    expect(unitAfter.owner_address).toBe(pharmacy);
    expect(boxAfter.owner_address).toBe(pharmacy);
    expect(boxAfter.status).toBe("RECEIVED");
    expect(batchAfter.sold_count).toBe(0);
    expect(batchAfter.active_count).toBe(1);
  });

  it("respects confirmation depth defaults (0 on 31337, 2 on 11155111) and only indexes up to safeHead", async () => {
    expect(getV3Confirmations(31337)).toBe(0);
    expect(getV3Confirmations(11155111)).toBe(2);

    chain.emitLog(10, "0x01", 0, "BatchCreated", [1, mfr, gtinHash, lotHash, expiry, 5]);
    chain.emitLog(11, "0x02", 0, "UnitsRegistered", [1, mfr, [u1]]);
    chain.emitLog(12, "0x03", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    chain.ensureBlock(13);

    // latestBlock = 13, confirmations = 2 => safeHead = 11 (block 12 BoxCreated excluded)
    const res = await syncV3ChainEvents({
      provider: chain.provider,
      chainId: 11155111,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(res.success).toBe(true);
    expect(res.safeHead).toBe(11);
    expect(res.processedEvents).toBe(2);
    expect(pool.getBoxRaw(11155111, contractAddress, box1)).toBeUndefined();
  });

  it("computeV3StateChecksum is deterministic regardless of input array order", () => {
    const snapA = {
      batches: [],
      boxes: [
        {
          boxId: "2",
          parentBoxId: "0",
          batchId: 1,
          ownerAddress: mfr,
          intendedReceiver: null,
          status: "OPEN",
          preShipStatus: null,
          memberCount: 0,
          receiveNonce: 0,
        },
        {
          boxId: "1",
          parentBoxId: "0",
          batchId: 1,
          ownerAddress: mfr,
          intendedReceiver: null,
          status: "OPEN",
          preShipStatus: null,
          memberCount: 0,
          receiveNonce: 0,
        },
      ],
      units: [
        { unitHash: u2, batchId: 1, status: "ACTIVE", effectiveOwner: mfr, boxId: null },
        { unitHash: u1, batchId: 1, status: "ACTIVE", effectiveOwner: mfr, boxId: null },
      ],
    };
    const snapB = {
      batches: [],
      boxes: [...snapA.boxes].reverse(),
      units: [...snapA.units].reverse(),
    };
    expect(computeV3StateChecksum(snapA)).toBe(computeV3StateChecksum(snapB));
  });

  it("persists SSCC via setV3BoxSscc before BoxCreated is indexed and preserves sscc when BoxCreated replays", async () => {
    const sscc = "006141411234567897";

    // 1. POST /api/v3/boxes writes SSCC before confirmation-delayed BoxCreated is indexed
    const preIndexBox = await setV3BoxSscc(chainId, contractAddress, box1, sscc, pool, {
      ownerAddress: mfr,
      blockNumber: 12,
    });
    expect(preIndexBox).not.toBeNull();
    expect(preIndexBox!.sscc).toBe(sscc);
    expect(preIndexBox!.ownerAddress).toBe(mfr);
    expect(preIndexBox!.status).toBe("OPEN");

    const resolvedBeforeIndex = await getV3BoxBySscc(chainId, contractAddress, sscc, pool);
    expect(resolvedBeforeIndex?.boxId).toBe(box1);
    expect(resolvedBeforeIndex?.sscc).toBe(sscc);

    // 2. Indexer subsequently processes BoxCreated -> ON CONFLICT DO UPDATE preserves existing sscc
    chain.emitLog(12, "0xbc1", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    const syncRes = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 12,
      pool,
    });
    expect(syncRes.success).toBe(true);
    expect(syncRes.processedEvents).toBe(1);

    const resolvedAfterIndex = await getV3BoxBySscc(chainId, contractAddress, sscc, pool);
    expect(resolvedAfterIndex).not.toBeNull();
    expect(resolvedAfterIndex!.boxId).toBe(box1);
    expect(resolvedAfterIndex!.sscc).toBe(sscc);
    expect(resolvedAfterIndex!.ownerAddress).toBe(mfr);
    expect(resolvedAfterIndex!.updatedBlock).toBe(12);

    const byId = await getV3Box(chainId, contractAddress, box1, pool);
    expect(byId?.sscc).toBe(sscc);
  });

  it("preserves off-chain metadata (v3_boxes.sscc, v3_batches.gtin/lot, v3_units.remaining_count) across chain reorg rollback and rebuildV3Database", async () => {
    const sscc1 = "006141410000000018";
    const ssccOrphan = "006141410000000025";

    // Blocks 10..11 canonical; block 12 fork creates box2 (to be orphaned)
    chain.emitLog(10, "0x01", 0, "BatchCreated", [1, mfr, gtinHash, lotHash, expiry, 5]);
    chain.emitLog(10, "0x02", 0, "UnitsRegistered", [1, mfr, [u1, u2]]);
    chain.emitLog(11, "0x03", 0, "BoxCreated", [BigInt(box1), mfr, 0n]);
    chain.emitLog(11, "0x04", 0, "UnitsAdded", [BigInt(box1), mfr, [u1]]);

    chain.ensureBlock(12, ethers.keccak256(ethers.toUtf8Bytes("fork-12")), chain.blocks.get(11)!.hash);
    chain.emitLog(12, "0xf12", 0, "BoxCreated", [BigInt(box2), mfr, 0n]);

    const firstSync = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(firstSync.success).toBe(true);

    // Populate off-chain metadata on batch 1, box1, orphaned box2, and unit u1
    await setV3BoxSscc(chainId, contractAddress, box1, sscc1, pool);
    await setV3BoxSscc(chainId, contractAddress, box2, ssccOrphan, pool);
    const batch1 = pool.getBatchRaw(chainId, contractAddress, 1);
    batch1.gtin = "07046261398572";
    batch1.lot = "LOT-V3-001";
    const unit1 = pool.getUnitRaw(chainId, contractAddress, u1);
    unit1.remaining_count = 7;

    // Reorg at block 12: ancestor is 11; canonical block 12 seals box1 instead of creating box2
    chain.logs = chain.logs.filter((l) => l.blockNumber <= 11);
    const blk11 = chain.blocks.get(11)!;
    chain.ensureBlock(12, ethers.keccak256(ethers.toUtf8Bytes("canon-12")), blk11.hash);
    chain.emitLog(12, "0xc12", 0, "BoxSealed", [BigInt(box1), mfr]);

    const reorgSync = await syncV3ChainEvents({
      provider: chain.provider,
      chainId,
      contractAddress,
      deploymentBlock: 10,
      pool,
    });
    expect(reorgSync.success).toBe(true);
    expect(reorgSync.reorgDetected).toBe(true);
    expect(reorgSync.reorgAncestorBlock).toBe(11);

    // Surviving box1 keeps sscc1, batch1 keeps gtin/lot, unit1 keeps remaining_count; orphaned box2 is gone
    const box1AfterReorg = await getV3BoxBySscc(chainId, contractAddress, sscc1, pool);
    expect(box1AfterReorg?.boxId).toBe(box1);
    expect(box1AfterReorg?.status).toBe("SEALED");
    expect(pool.getBoxRaw(chainId, contractAddress, box2)).toBeUndefined();
    expect(pool.getBatchRaw(chainId, contractAddress, 1).gtin).toBe("07046261398572");
    expect(pool.getBatchRaw(chainId, contractAddress, 1).lot).toBe("LOT-V3-001");
    expect(pool.getUnitRaw(chainId, contractAddress, u1).remaining_count).toBe(7);

    // Rebuild from v3_events (fromChain: false) preserves all off-chain metadata
    const rebuildFromEvents = await rebuildV3Database({
      chainId,
      contractAddress,
      pool,
      fromChain: false,
    });
    expect(rebuildFromEvents.ok).toBe(true);
    expect((await getV3BoxBySscc(chainId, contractAddress, sscc1, pool))?.boxId).toBe(box1);
    expect(pool.getBatchRaw(chainId, contractAddress, 1).gtin).toBe("07046261398572");
    expect(pool.getBatchRaw(chainId, contractAddress, 1).lot).toBe("LOT-V3-001");
    expect(pool.getUnitRaw(chainId, contractAddress, u1).remaining_count).toBe(7);

    // Rebuild from chain (fromChain: true) also preserves all off-chain metadata
    const rebuildFromChain = await rebuildV3Database({
      chainId,
      contractAddress,
      pool,
      provider: chain.provider,
      deploymentBlock: 10,
      fromChain: true,
    });
    expect(rebuildFromChain.ok).toBe(true);
    expect((await getV3BoxBySscc(chainId, contractAddress, sscc1, pool))?.boxId).toBe(box1);
    expect(pool.getBatchRaw(chainId, contractAddress, 1).gtin).toBe("07046261398572");
    expect(pool.getBatchRaw(chainId, contractAddress, 1).lot).toBe("LOT-V3-001");
    expect(pool.getUnitRaw(chainId, contractAddress, u1).remaining_count).toBe(7);
  });
});
