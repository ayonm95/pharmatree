import { ethers } from "ethers";

export enum UnitStatus {
  None = 0,
  Active = 1,
  Sold = 2,
  Quarantined = 3,
}

export enum BatchStatus {
  Open = 0,
  Closed = 1,
}

export enum BoxStatus {
  None = 0,
  Open = 1,
  Sealed = 2,
  Shipped = 3,
  Received = 4,
  Closed = 5,
}

export const ZERO_ADDRESS = ethers.ZeroAddress;
export const ZERO_HASH = ethers.ZeroHash;
export const MAX_CHUNK_SIZE = 100;
export const MAX_REASON_BYTES = 256;
export const RECALL_CLEAR_DELAY = 86400; // 1 day
export const MIN_ADMIN_DELAY = 3 * 86400; // 3 days

export const ROLE_DEFAULT_ADMIN = ethers.ZeroHash;
export const ROLE_MANUFACTURER = ethers.keccak256(ethers.toUtf8Bytes("MANUFACTURER_ROLE"));
export const ROLE_HANDLER = ethers.keccak256(ethers.toUtf8Bytes("HANDLER_ROLE"));
export const ROLE_DISPENSER = ethers.keccak256(ethers.toUtf8Bytes("DISPENSER_ROLE"));
export const ROLE_QA = ethers.keccak256(ethers.toUtf8Bytes("QA_ROLE"));

export interface UnitRecord {
  batchId: number;
  ownerIdx: number;
  boxId: bigint;
  status: UnitStatus;
}

export interface BatchRecord {
  batchId: number;
  gtinHash: string;
  lotHash: string;
  manufacturer: string;
  expiry: number;
  status: BatchStatus;
  recalled: boolean;
  declaredCount: number;
  registeredCount: number;
  activeCount: number;
  soldCount: number;
  quarantinedCount: number;
  recallClearAfter: number;
  recallClearPending: boolean;
  recallClearEvidenceHash: string;
}

export interface BoxRecord {
  boxId: bigint;
  owner: string;
  intendedReceiver: string;
  batchId: number;
  memberCount: number;
  status: BoxStatus;
  preShipStatus: BoxStatus;
  receiveNonce: bigint;
  parentBoxId: bigint;
}

export class ModelError extends Error {
  readonly code: string;
  constructor(code: string, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
  }
}

export function normAddr(addr: string): string {
  return ethers.getAddress(addr);
}

export function normHash(h: string): string {
  return ethers.hexlify(ethers.zeroPadValue(h, 32)).toLowerCase();
}

export class PharmaTreeV3Model {
  public owners: string[] = [ZERO_ADDRESS];
  public ownerToIndex = new Map<string, number>();
  public batchCounter = 0;
  public batches = new Map<number, BatchRecord>();
  public units = new Map<string, UnitRecord>();
  public boxes = new Map<bigint, BoxRecord>();
  public roles = new Map<string, Set<string>>([
    [ROLE_DEFAULT_ADMIN, new Set()],
    [ROLE_MANUFACTURER, new Set()],
    [ROLE_HANDLER, new Set()],
    [ROLE_DISPENSER, new Set()],
    [ROLE_QA, new Set()],
  ]);

  // History trackers for temporal invariants (Invariant 2, 5, 6, 8, 9)
  public everSoldUnits = new Set<string>();
  private lastBatchRegisteredCount = new Map<number, number>();
  private shippedSnapshots = new Map<bigint, string[]>();

  constructor(initialAdmin: string) {
    const admin = normAddr(initialAdmin);
    if (admin === ZERO_ADDRESS) {
      throw new ModelError("AccessControlInvalidDefaultAdmin");
    }
    this.roles.get(ROLE_DEFAULT_ADMIN)!.add(admin);
  }

  public hasRole(role: string, account: string): boolean {
    const set = this.roles.get(role);
    return set ? set.has(normAddr(account)) : false;
  }

  public grantRole(caller: string, role: string, account: string): void {
    const c = normAddr(caller);
    const a = normAddr(account);
    if (role === ROLE_DEFAULT_ADMIN) {
      throw new ModelError("AccessControlEnforcedDefaultAdminRules");
    }
    if (!this.hasRole(ROLE_DEFAULT_ADMIN, c)) {
      throw new ModelError("AccessControlUnauthorizedAccount");
    }
    if (!this.roles.has(role)) {
      this.roles.set(role, new Set());
    }
    this.roles.get(role)!.add(a);
  }

  public revokeRole(caller: string, role: string, account: string): void {
    const c = normAddr(caller);
    const a = normAddr(account);
    if (role === ROLE_DEFAULT_ADMIN) {
      throw new ModelError("AccessControlEnforcedDefaultAdminRules");
    }
    if (!this.hasRole(ROLE_DEFAULT_ADMIN, c)) {
      throw new ModelError("AccessControlUnauthorizedAccount");
    }
    this.roles.get(role)?.delete(a);
  }

  private getOrCreateOwnerIndex(account: string): number {
    const addr = normAddr(account);
    let idx = this.ownerToIndex.get(addr) ?? 0;
    if (idx === 0) {
      idx = this.owners.length;
      this.owners.push(addr);
      this.ownerToIndex.set(addr, idx);
    }
    return idx;
  }

  private requireRole(role: string, caller: string): string {
    const c = normAddr(caller);
    if (!this.hasRole(role, c)) {
      throw new ModelError("AccessControlUnauthorizedAccount", c);
    }
    return c;
  }

  private requireOperator(caller: string): string {
    const c = normAddr(caller);
    if (!this.hasRole(ROLE_MANUFACTURER, c) && !this.hasRole(ROLE_HANDLER, c)) {
      throw new ModelError("UnauthorizedCaller", c);
    }
    return c;
  }

  private requireExistingBatch(batchId: number): BatchRecord {
    const b = this.batches.get(batchId);
    if (!b || batchId <= 0 || batchId > this.batchCounter) {
      throw new ModelError("BatchNotFound", String(batchId));
    }
    return b;
  }

  private requireExistingBox(boxId: bigint): BoxRecord {
    if (boxId === 0n) {
      throw new ModelError("InvalidBoxId");
    }
    const box = this.boxes.get(boxId);
    if (!box || box.status === BoxStatus.None) {
      throw new ModelError("BoxNotFound", boxId.toString());
    }
    return box;
  }

  public createBatch(
    caller: string,
    gtinHash: string,
    lotHash: string,
    expiry: number,
    declaredCount: number,
    blockTimestamp: number
  ): number {
    const c = this.requireRole(ROLE_MANUFACTURER, caller);
    const g = normHash(gtinHash);
    const l = normHash(lotHash);
    if (g === ZERO_HASH || l === ZERO_HASH) throw new ModelError("ZeroHash");
    if (expiry <= blockTimestamp) throw new ModelError("InvalidExpiry");
    if (declaredCount <= 0) throw new ModelError("InvalidCount");

    const batchId = ++this.batchCounter;
    this.batches.set(batchId, {
      batchId,
      gtinHash: g,
      lotHash: l,
      manufacturer: c,
      expiry,
      status: BatchStatus.Open,
      recalled: false,
      declaredCount,
      registeredCount: 0,
      activeCount: 0,
      soldCount: 0,
      quarantinedCount: 0,
      recallClearAfter: 0,
      recallClearPending: false,
      recallClearEvidenceHash: ZERO_HASH,
    });
    this.getOrCreateOwnerIndex(c);
    this.lastBatchRegisteredCount.set(batchId, 0);
    return batchId;
  }

  public registerUnits(caller: string, batchId: number, unitHashes: string[]): void {
    const c = this.requireRole(ROLE_MANUFACTURER, caller);
    const b = this.requireExistingBatch(batchId);
    if (c !== b.manufacturer) throw new ModelError("UnauthorizedCaller");
    if (b.status !== BatchStatus.Open) throw new ModelError("BatchNotOpen");
    const len = unitHashes.length;
    if (len === 0 || len > MAX_CHUNK_SIZE) throw new ModelError("ChunkSizeInvalid");
    if (b.registeredCount + len > b.declaredCount) throw new ModelError("ExceedsDeclaredCount");

    const mfrIdx = this.getOrCreateOwnerIndex(c);
    // Validate first before mutating so atomicity matches EVM revert
    const seen = new Set<string>();
    const normalized = unitHashes.map((raw) => {
      const h = normHash(raw);
      if (h === ZERO_HASH) throw new ModelError("ZeroHash");
      if (this.units.has(h) || seen.has(h)) throw new ModelError("UnitAlreadyRegistered", h);
      seen.add(h);
      return h;
    });

    for (const h of normalized) {
      this.units.set(h, {
        batchId,
        ownerIdx: mfrIdx,
        boxId: 0n,
        status: UnitStatus.Active,
      });
    }

    b.registeredCount += len;
    b.activeCount += len;
    this.lastBatchRegisteredCount.set(batchId, b.registeredCount);
  }

  public closeBatch(caller: string, batchId: number): void {
    const c = normAddr(caller);
    const b = this.requireExistingBatch(batchId);
    const authorized =
      (this.hasRole(ROLE_MANUFACTURER, c) && c === b.manufacturer) ||
      this.hasRole(ROLE_QA, c) ||
      this.hasRole(ROLE_DEFAULT_ADMIN, c);
    if (!authorized) throw new ModelError("UnauthorizedCaller");
    if (b.status !== BatchStatus.Open) throw new ModelError("BatchAlreadyClosed");
    b.status = BatchStatus.Closed;
  }

  public reopenBatch(caller: string, batchId: number, reasonHash: string): void {
    this.requireRole(ROLE_QA, caller);
    const b = this.requireExistingBatch(batchId);
    if (b.status !== BatchStatus.Closed) throw new ModelError("BatchNotOpen");
    if (normHash(reasonHash) === ZERO_HASH) throw new ModelError("ZeroHash");
    if (b.registeredCount >= b.declaredCount) throw new ModelError("ExceedsDeclaredCount");
    b.status = BatchStatus.Open;
  }

  public createBox(caller: string, boxId: bigint): void {
    const c = this.requireOperator(caller);
    if (boxId === 0n) throw new ModelError("InvalidBoxId");
    const existing = this.boxes.get(boxId);
    if (existing && existing.status !== BoxStatus.None) throw new ModelError("BoxAlreadyExists");

    this.boxes.set(boxId, {
      boxId,
      owner: c,
      intendedReceiver: ZERO_ADDRESS,
      batchId: 0,
      memberCount: 0,
      status: BoxStatus.Open,
      preShipStatus: BoxStatus.None,
      receiveNonce: 0n,
      parentBoxId: 0n,
    });
    this.getOrCreateOwnerIndex(c);
  }

  public addUnits(caller: string, boxId: bigint, unitHashes: string[], blockTimestamp: number): void {
    const c = this.requireOperator(caller);
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Open) throw new ModelError("InvalidBoxState");
    if (box.owner !== c) throw new ModelError("NotBoxOwner");
    const len = unitHashes.length;
    if (len === 0 || len > MAX_CHUNK_SIZE) throw new ModelError("ChunkSizeInvalid");

    const callerIdx = this.ownerToIndex.get(c) ?? 0;
    let targetBatchId = box.batchId;
    const seen = new Set<string>();
    const normalized = unitHashes.map((raw) => {
      const h = normHash(raw);
      const u = this.units.get(h);
      if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
      if (u.status !== UnitStatus.Active) throw new ModelError("UnitNotActive", h);
      if (u.boxId !== 0n || seen.has(h)) throw new ModelError("UnitAlreadyBoxed", h);
      if (u.ownerIdx !== callerIdx || callerIdx === 0) throw new ModelError("NotEffectiveOwner", h);

      const b = this.batches.get(u.batchId)!;
      if (b.recalled) throw new ModelError("BatchIsRecalled");
      if (blockTimestamp >= b.expiry) throw new ModelError("UnitExpired", h);

      if (targetBatchId === 0) {
        targetBatchId = u.batchId;
      } else if (u.batchId !== targetBatchId) {
        throw new ModelError("BatchMismatch");
      }
      seen.add(h);
      return h;
    });

    box.batchId = targetBatchId;
    for (const h of normalized) {
      this.units.get(h)!.boxId = boxId;
    }
    box.memberCount += len;
  }

  public removeUnits(caller: string, boxId: bigint, unitHashes: string[]): void {
    const c = this.requireOperator(caller);
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Received && box.status !== BoxStatus.Sealed) throw new ModelError("InvalidBoxState");
    if (box.owner !== c) throw new ModelError("NotBoxOwner");
    const len = unitHashes.length;
    if (len === 0 || len > MAX_CHUNK_SIZE) throw new ModelError("ChunkSizeInvalid");

    const seen = new Set<string>();
    const normalized = unitHashes.map((raw) => {
      const h = normHash(raw);
      const u = this.units.get(h);
      if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
      if (u.boxId !== boxId || seen.has(h)) throw new ModelError("UnitNotInBox", h);
      if (u.status !== UnitStatus.Active) throw new ModelError("UnitNotActive", h);
      seen.add(h);
      return h;
    });

    const callerIdx = this.getOrCreateOwnerIndex(c);
    for (const h of normalized) {
      const u = this.units.get(h)!;
      u.boxId = 0n;
      u.ownerIdx = callerIdx;
    }
    box.memberCount -= len;
    if (box.memberCount === 0) {
      box.status = BoxStatus.Closed;
    }
  }

  public sealBox(caller: string, boxId: bigint): void {
    const c = this.requireOperator(caller);
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Open) throw new ModelError("InvalidBoxState");
    if (box.owner !== c) throw new ModelError("NotBoxOwner");
    if (box.memberCount === 0) throw new ModelError("EmptyBox");
    box.status = BoxStatus.Sealed;
  }

  public shipBox(caller: string, boxId: bigint, receiver: string, blockTimestamp: number): void {
    const c = this.requireOperator(caller);
    const r = normAddr(receiver);
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Sealed && box.status !== BoxStatus.Received) {
      throw new ModelError("InvalidBoxState");
    }
    if (box.owner !== c) throw new ModelError("NotBoxOwner");
    if (box.memberCount === 0) throw new ModelError("EmptyBox");
    if (r === ZERO_ADDRESS || r === c) throw new ModelError("InvalidReceiver");
    if (!this.hasRole(ROLE_MANUFACTURER, r) && !this.hasRole(ROLE_HANDLER, r)) {
      throw new ModelError("InvalidReceiver");
    }
    const b = this.batches.get(box.batchId)!;
    if (b.recalled) throw new ModelError("BatchIsRecalled");
    if (blockTimestamp >= b.expiry) throw new ModelError("UnitExpired");

    box.preShipStatus = box.status;
    box.status = BoxStatus.Shipped;
    box.intendedReceiver = r;

    // Record snapshot for Shipped-freeze invariant
    const members: string[] = [];
    for (const [h, u] of this.units.entries()) {
      if (u.boxId === boxId) members.push(h);
    }
    members.sort();
    this.shippedSnapshots.set(boxId, members);
  }

  public cancelShipment(caller: string, boxId: bigint): void {
    const c = this.requireOperator(caller);
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Shipped) throw new ModelError("InvalidBoxState");
    if (box.owner !== c) throw new ModelError("NotBoxOwner");

    box.status = box.preShipStatus;
    box.intendedReceiver = ZERO_ADDRESS;
    box.receiveNonce += 1n;
    this.shippedSnapshots.delete(boxId);
  }

  public receiveBox(
    boxId: bigint,
    exceptionUnits: string[],
    reason: string,
    deadline: number,
    signerRecovered: string,
    blockTimestamp: number
  ): void {
    const box = this.requireExistingBox(boxId);
    if (box.status !== BoxStatus.Shipped) throw new ModelError("InvalidBoxState");
    const receiver = box.intendedReceiver;
    if (receiver === ZERO_ADDRESS) throw new ModelError("InvalidReceiver");
    if (!this.hasRole(ROLE_MANUFACTURER, receiver) && !this.hasRole(ROLE_HANDLER, receiver)) {
      throw new ModelError("UnauthorizedCaller");
    }
    const b = this.batches.get(box.batchId)!;
    if (b.recalled) throw new ModelError("BatchIsRecalled");
    if (blockTimestamp > deadline) throw new ModelError("SignatureExpired");
    if (Buffer.byteLength(reason, "utf8") > MAX_REASON_BYTES) throw new ModelError("ReasonTooLong");
    if (exceptionUnits.length > MAX_CHUNK_SIZE) throw new ModelError("ChunkSizeInvalid");
    if (normAddr(signerRecovered) !== receiver) throw new ModelError("InvalidReceiverSignature");

    const seen = new Set<string>();
    const normalizedEx = exceptionUnits.map((raw) => {
      const h = normHash(raw);
      const u = this.units.get(h);
      if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
      if (u.boxId !== boxId || seen.has(h)) throw new ModelError("UnitNotInBox", h);
      if (u.status !== UnitStatus.Active) throw new ModelError("UnitNotActive", h);
      seen.add(h);
      return h;
    });

    box.receiveNonce += 1n;
    const preReceiptOwner = box.owner;
    if (normalizedEx.length > 0) {
      const preIdx = this.getOrCreateOwnerIndex(preReceiptOwner);
      for (const h of normalizedEx) {
        const u = this.units.get(h)!;
        u.boxId = 0n;
        u.ownerIdx = preIdx;
        u.status = UnitStatus.Quarantined;
      }
      b.activeCount -= normalizedEx.length;
      b.quarantinedCount += normalizedEx.length;
      box.memberCount -= normalizedEx.length;
    }

    box.owner = receiver;
    box.intendedReceiver = ZERO_ADDRESS;
    this.getOrCreateOwnerIndex(receiver);
    box.status = box.memberCount === 0 ? BoxStatus.Closed : BoxStatus.Received;
    this.shippedSnapshots.delete(boxId);
  }

  public sellUnit(caller: string, unitHash: string, blockTimestamp: number): void {
    const c = this.requireRole(ROLE_DISPENSER, caller);
    const h = normHash(unitHash);
    const u = this.units.get(h);
    if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
    if (u.status !== UnitStatus.Active) throw new ModelError("UnitNotActive", h);

    const b = this.batches.get(u.batchId)!;
    if (b.recalled) throw new ModelError("BatchIsRecalled");
    if (blockTimestamp >= b.expiry) throw new ModelError("UnitExpired", h);

    if (u.boxId !== 0n) {
      const box = this.boxes.get(u.boxId)!;
      if (box.status !== BoxStatus.Received) throw new ModelError("InvalidBoxState");
      if (box.owner !== c) throw new ModelError("NotEffectiveOwner");
      u.ownerIdx = this.getOrCreateOwnerIndex(box.owner);
      u.boxId = 0n;
      box.memberCount -= 1;
      if (box.memberCount === 0) {
        box.status = BoxStatus.Closed;
      }
    } else {
      const owner = this.owners[u.ownerIdx];
      if (owner !== c) throw new ModelError("NotEffectiveOwner");
    }

    u.status = UnitStatus.Sold;
    b.activeCount -= 1;
    b.soldCount += 1;
    this.everSoldUnits.add(h);
  }

  public quarantine(caller: string, unitHashes: string[], reasonHash: string): void {
    this.requireRole(ROLE_QA, caller);
    if (unitHashes.length === 0 || unitHashes.length > MAX_CHUNK_SIZE) {
      throw new ModelError("ChunkSizeInvalid");
    }
    if (normHash(reasonHash) === ZERO_HASH) throw new ModelError("ZeroHash");

    // Pre-validate full batch atomically by simulating or checking sequential state
    const seen = new Set<string>();
    for (const raw of unitHashes) {
      const h = normHash(raw);
      const u = this.units.get(h);
      if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
      if (u.status !== UnitStatus.Active || seen.has(h)) throw new ModelError("UnitNotActive", h);
      if (u.boxId !== 0n) {
        const box = this.boxes.get(u.boxId)!;
        if (box.status === BoxStatus.Shipped) throw new ModelError("InvalidBoxState");
      }
      seen.add(h);
    }

    for (const raw of unitHashes) {
      const h = normHash(raw);
      const u = this.units.get(h)!;
      if (u.boxId !== 0n) {
        const box = this.boxes.get(u.boxId)!;
        u.ownerIdx = this.getOrCreateOwnerIndex(box.owner);
        u.boxId = 0n;
        box.memberCount -= 1;
        if (box.memberCount === 0) {
          if (box.status === BoxStatus.Open) {
            box.batchId = 0;
          } else {
            box.status = BoxStatus.Closed;
          }
        }
      }
      u.status = UnitStatus.Quarantined;
      const b = this.batches.get(u.batchId)!;
      b.activeCount -= 1;
      b.quarantinedCount += 1;
    }
  }

  public releaseQuarantine(caller: string, unitHashes: string[], evidenceHash: string): void {
    this.requireRole(ROLE_QA, caller);
    if (unitHashes.length === 0 || unitHashes.length > MAX_CHUNK_SIZE) {
      throw new ModelError("ChunkSizeInvalid");
    }
    if (normHash(evidenceHash) === ZERO_HASH) throw new ModelError("ZeroHash");

    const seen = new Set<string>();
    for (const raw of unitHashes) {
      const h = normHash(raw);
      const u = this.units.get(h);
      if (!u || u.batchId === 0) throw new ModelError("UnitNotFound", h);
      if (u.status !== UnitStatus.Quarantined || seen.has(h)) {
        throw new ModelError("UnitNotQuarantined", h);
      }
      seen.add(h);
    }

    for (const raw of unitHashes) {
      const h = normHash(raw);
      const u = this.units.get(h)!;
      u.status = UnitStatus.Active;
      const b = this.batches.get(u.batchId)!;
      b.quarantinedCount -= 1;
      b.activeCount += 1;
    }
  }

  public recallBatch(caller: string, batchId: number, reasonHash: string): void {
    const c = normAddr(caller);
    const b = this.requireExistingBatch(batchId);
    const authorized =
      this.hasRole(ROLE_QA, c) ||
      this.hasRole(ROLE_DEFAULT_ADMIN, c) ||
      (this.hasRole(ROLE_MANUFACTURER, c) && c === b.manufacturer);
    if (!authorized) throw new ModelError("UnauthorizedCaller");
    if (b.recalled) throw new ModelError("BatchAlreadyRecalled");
    if (normHash(reasonHash) === ZERO_HASH) throw new ModelError("ZeroHash");

    b.recalled = true;
    b.recallClearPending = false;
    b.recallClearAfter = 0;
    b.recallClearEvidenceHash = ZERO_HASH;
  }

  public proposeClearRecall(
    caller: string,
    batchId: number,
    evidenceHash: string,
    blockTimestamp: number
  ): void {
    this.requireRole(ROLE_QA, caller);
    const b = this.requireExistingBatch(batchId);
    if (!b.recalled) throw new ModelError("BatchNotRecalled");
    if (normHash(evidenceHash) === ZERO_HASH) throw new ModelError("ZeroHash");

    b.recallClearPending = true;
    b.recallClearAfter = blockTimestamp + RECALL_CLEAR_DELAY;
    b.recallClearEvidenceHash = normHash(evidenceHash);
  }

  public clearRecall(caller: string, batchId: number, blockTimestamp: number): void {
    this.requireRole(ROLE_DEFAULT_ADMIN, caller);
    const b = this.requireExistingBatch(batchId);
    if (!b.recalled) throw new ModelError("BatchNotRecalled");
    if (!b.recallClearPending) throw new ModelError("RecallClearNotPending");
    if (blockTimestamp < b.recallClearAfter) throw new ModelError("RecallClearTimelockActive");

    b.recalled = false;
    b.recallClearPending = false;
    b.recallClearAfter = 0;
    b.recallClearEvidenceHash = ZERO_HASH;
  }

  public cancelClearRecall(caller: string, batchId: number): void {
    const c = normAddr(caller);
    const b = this.requireExistingBatch(batchId);
    if (!this.hasRole(ROLE_QA, c) && !this.hasRole(ROLE_DEFAULT_ADMIN, c)) {
      throw new ModelError("UnauthorizedCaller");
    }
    if (!b.recallClearPending) throw new ModelError("RecallClearNotPending");
    b.recallClearPending = false;
    b.recallClearAfter = 0;
    b.recallClearEvidenceHash = ZERO_HASH;
  }

  // --- Views ---

  public effectiveOwner(unitHash: string): string {
    const h = normHash(unitHash);
    const u = this.units.get(h);
    if (!u || u.batchId === 0) return ZERO_ADDRESS;
    if (u.boxId !== 0n) {
      return this.boxes.get(u.boxId)!.owner;
    }
    return this.owners[u.ownerIdx];
  }

  public unitInfo(unitHash: string) {
    const h = normHash(unitHash);
    const u = this.units.get(h);
    if (!u || u.batchId === 0) {
      return {
        batchId: 0,
        owner: ZERO_ADDRESS,
        boxId: 0n,
        status: UnitStatus.None,
        batchRecalled: false,
        expiry: 0,
      };
    }
    const b = this.batches.get(u.batchId)!;
    return {
      batchId: u.batchId,
      owner: this.effectiveOwner(h),
      boxId: u.boxId,
      status: u.status,
      batchRecalled: b.recalled,
      expiry: b.expiry,
    };
  }

  public boxInfo(boxId: bigint) {
    const box = this.boxes.get(boxId);
    if (!box) {
      return {
        owner: ZERO_ADDRESS,
        intendedReceiver: ZERO_ADDRESS,
        batchId: 0,
        memberCount: 0,
        status: BoxStatus.None,
        preShipStatus: BoxStatus.None,
        receiveNonce: 0n,
        parentBoxId: 0n,
      };
    }
    return { ...box };
  }

  public batchInfo(batchId: number) {
    const b = this.batches.get(batchId);
    if (!b) {
      return {
        gtinHash: ZERO_HASH,
        lotHash: ZERO_HASH,
        manufacturer: ZERO_ADDRESS,
        expiry: 0,
        status: BatchStatus.Open,
        recalled: false,
        declaredCount: 0,
        registeredCount: 0,
        activeCount: 0,
        soldCount: 0,
        quarantinedCount: 0,
        recallClearPending: false,
        recallClearAfter: 0,
      };
    }
    return {
      gtinHash: b.gtinHash,
      lotHash: b.lotHash,
      manufacturer: b.manufacturer,
      expiry: b.expiry,
      status: b.status,
      recalled: b.recalled,
      declaredCount: b.declaredCount,
      registeredCount: b.registeredCount,
      activeCount: b.activeCount,
      soldCount: b.soldCount,
      quarantinedCount: b.quarantinedCount,
      recallClearPending: b.recallClearPending,
      recallClearAfter: b.recallClearAfter,
    };
  }

  // --- Invariants 1-9 Verification ---

  public assertInvariants(): void {
    // Track per-box and per-batch tallies directly from unit table
    const boxMemberActual = new Map<bigint, string[]>();
    const batchTallies = new Map<
      number,
      { registered: number; active: number; sold: number; quarantined: number }
    >();

    for (const [h, u] of this.units.entries()) {
      if (u.batchId === 0) continue;

      // Batch tally
      let tally = batchTallies.get(u.batchId);
      if (!tally) {
        tally = { registered: 0, active: 0, sold: 0, quarantined: 0 };
        batchTallies.set(u.batchId, tally);
      }
      tally.registered += 1;
      if (u.status === UnitStatus.Active) tally.active += 1;
      else if (u.status === UnitStatus.Sold) tally.sold += 1;
      else if (u.status === UnitStatus.Quarantined) tally.quarantined += 1;
      else throw new Error(`Invariant 9 violated: invalid unit status ${u.status} for ${h}`);

      // Invariant 2: Sold is terminal and has no box
      if (u.status === UnitStatus.Sold && u.boxId !== 0n) {
        throw new Error(`Invariant 2 violated: sold unit ${h} still in box ${u.boxId}`);
      }
      if (this.everSoldUnits.has(h) && u.status !== UnitStatus.Sold) {
        throw new Error(`Invariant 2 violated: sold unit ${h} transitioned to ${u.status}`);
      }

      // Invariant 1 & 4: Exclusive box membership & effective owner
      if (u.boxId !== 0n) {
        const box = this.boxes.get(u.boxId);
        if (!box || box.status === BoxStatus.None || box.status === BoxStatus.Closed) {
          throw new Error(`Invariant 1 violated: unit ${h} points to invalid/closed box ${u.boxId}`);
        }
        if (u.status !== UnitStatus.Active) {
          throw new Error(`Invariant 1 violated: non-active unit ${h} is in box ${u.boxId}`);
        }
        if (u.batchId !== box.batchId) {
          throw new Error(`Invariant 1 violated: unit ${h} batch ${u.batchId} != box batch ${box.batchId}`);
        }
        if (this.effectiveOwner(h) !== box.owner) {
          throw new Error(`Invariant 4 violated: effectiveOwner(${h}) != box.owner`);
        }
        const list = boxMemberActual.get(u.boxId) ?? [];
        list.push(h);
        boxMemberActual.set(u.boxId, list);
      }
    }

    // Invariant 1 & 5 & 8 & 9 on boxes
    for (const [boxId, box] of this.boxes.entries()) {
      const actualMembers = boxMemberActual.get(boxId) ?? [];
      if (box.memberCount !== actualMembers.length) {
        throw new Error(
          `Invariant 1 violated: box ${boxId} memberCount=${box.memberCount} != actual=${actualMembers.length}`
        );
      }
      if (box.status === BoxStatus.Closed && box.memberCount !== 0) {
        throw new Error(`Invariant 9 violated: Closed box ${boxId} has memberCount=${box.memberCount}`);
      }
      if ((box.status === BoxStatus.Sealed || box.status === BoxStatus.Shipped || box.status === BoxStatus.Received) && box.memberCount === 0) {
        throw new Error(`Invariant 9 violated: box ${boxId} in status ${box.status} has memberCount=0`);
      }
      if (box.status === BoxStatus.Shipped) {
        const snap = this.shippedSnapshots.get(boxId);
        if (!snap) {
          throw new Error(`Invariant 5 violated: shipped box ${boxId} missing snapshot`);
        }
        const sortedActual = [...actualMembers].sort();
        if (
          sortedActual.length !== snap.length ||
          sortedActual.some((v, idx) => v !== snap[idx])
        ) {
          throw new Error(`Invariant 5 violated: shipped box ${boxId} membership mutated`);
        }
      }
    }

    // Invariant 6 on batches
    for (const [batchId, b] of this.batches.entries()) {
      const tally = batchTallies.get(batchId) ?? { registered: 0, active: 0, sold: 0, quarantined: 0 };
      if (b.registeredCount !== b.activeCount + b.soldCount + b.quarantinedCount) {
        throw new Error(
          `Invariant 6 violated: batch ${batchId} registered=${b.registeredCount} != sum=${
            b.activeCount + b.soldCount + b.quarantinedCount
          }`
        );
      }
      if (b.registeredCount > b.declaredCount) {
        throw new Error(`Invariant 6 violated: batch ${batchId} registered > declared`);
      }
      if (
        tally.registered !== b.registeredCount ||
        tally.active !== b.activeCount ||
        tally.sold !== b.soldCount ||
        tally.quarantined !== b.quarantinedCount
      ) {
        throw new Error(`Invariant 6 violated: batch ${batchId} counters mismatch unit table`);
      }
    }
  }
}
