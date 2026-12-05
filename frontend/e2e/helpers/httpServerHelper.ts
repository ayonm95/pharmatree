import http, { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ethers } from "ethers";

export const DEFAULT_CONTRACT_ADDRESS = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
export const DEFAULT_FORWARDER_ADDRESS = "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";
export const DEFAULT_ADMIN_ADDRESS = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
export const DEFAULT_MANUFACTURER_ADDRESS = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
export const DEFAULT_PHARMACY_ADDRESS = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
export const DEFAULT_QA_ADDRESS = "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70";
export const DEFAULT_UNPRIVILEGED_ADDRESS = "0x1111111111111111111111111111111111111111";

export const PHARMA_TREE_ABI = [
  "function admin() view returns (address)",
  "function pendingAdmin() view returns (address)",
  "function unitCounter() view returns (uint256)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function isManufacturer(address) view returns (bool)",
  "function isHandler(address) view returns (bool)",
  "function isDispenser(address) view returns (bool)",
  "function isQA(address) view returns (bool)",
  "function recalledRoots(uint256) view returns (bool)",
  "function unitBySerialHash(bytes32 _serialHash) view returns (uint256)",
  "function usedSerialHash(bytes32) view returns (bool)",
  "function getChildren(uint256 _parentId) view returns (uint256[])",
  "function getUnitDetails(uint256 _id) view returns (tuple(uint256 parentId, uint256 rootId, uint8 level, address manufacturer, address currentOwner, address pendingReceiver, uint8 status, uint256 quantity, string metadata, bytes32 serialHash, uint256 expiry))",
  "event UnitCreated(uint256 indexed id, uint256 indexed parentId, uint8 level, address indexed owner)",
  "event TransferInitiated(uint256 indexed id, address indexed from, address indexed to)",
  "event TransferCompleted(uint256 indexed id, address indexed from, address indexed to)",
  "event TransferRejected(uint256 indexed id, address indexed from, address indexed rejectedBy)",
  "event TransferCancelled(uint256 indexed id, address indexed cancelledBy)",
  "event UnitSold(uint256 indexed id, address indexed soldBy)",
  "event RootRecalled(uint256 indexed rootId, address indexed recalledBy, bytes32 reasonHash)",
  "event RootUnrecalled(uint256 indexed rootId, address indexed unrecalledBy, bytes32 reasonHash)",
] as const;

const iface = new ethers.Interface(PHARMA_TREE_ABI);

const DEFAULT_ADMIN_ROLE = ethers.ZeroHash;
const MANUFACTURER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("MANUFACTURER_ROLE"));
const HANDLER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("HANDLER_ROLE"));
const DISPENSER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DISPENSER_ROLE"));
const QA_ROLE = ethers.keccak256(ethers.toUtf8Bytes("QA_ROLE"));

export function computePt1SerialHash(gtin: string, lot: string, rawSerial: string): string {
  const normGtin = (gtin || "").trim();
  const normLot = (lot || "").trim();
  const normSerial = (rawSerial || "").toUpperCase().trim().replace(/[\s-]+/g, "");
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ["string", "string", "string", "string"],
    ["PT1", normGtin, normLot, normSerial]
  );
  return ethers.keccak256(encoded);
}

export function computeBareSerialHash(rawSerial: string): string {
  const normSerial = (rawSerial || "").toUpperCase().trim().replace(/[\s-]+/g, "");
  return ethers.keccak256(ethers.toUtf8Bytes(normSerial));
}

export interface MockUnitRecord {
  unitId: number;
  parentId: number;
  rootId: number;
  level: number;
  manufacturer: string;
  currentOwner: string;
  pendingReceiver: string;
  status: number;
  quantity: number;
  metadata: string;
  serialHash: string;
  expiry: number;
  serial?: string;
  gtin?: string;
  lot?: string;
  isRecalled?: boolean;
}

export interface MockRpcLog {
  address: string;
  topics: string[];
  data: string;
  blockNumber: string;
  transactionHash: string;
  transactionIndex: string;
  blockHash: string;
  logIndex: string;
  removed: boolean;
}

export interface MockRpcFaultMode {
  httpStatus?: number;
  httpBody?: string;
  rpcError?: { code: number; message: string };
  delayMs?: number;
  hang?: boolean;
}

export interface MockRpcStateInput {
  chainIdHex?: string;
  blockNumberHex?: string;
  blockTimestampHex?: string;
  admin?: string;
  pendingAdmin?: string;
  unitCounter?: number;
  manufacturers?: string[];
  handlers?: string[];
  dispensers?: string[];
  qas?: string[];
  recalledRoots?: number[];
  units?: MockUnitRecord[];
  serialHashToUnitId?: Record<string, number>;
  logs?: MockRpcLog[];
  balances?: Record<string, string>;
  contractCode?: Record<string, string>;
}

export interface MutableMockRpcState {
  chainIdHex: string;
  blockNumberHex: string;
  blockTimestampHex: string;
  admin: string;
  pendingAdmin: string;
  unitCounter: number;
  manufacturers: Set<string>;
  handlers: Set<string>;
  dispensers: Set<string>;
  qas: Set<string>;
  recalledRoots: Set<number>;
  units: Map<number, MockUnitRecord>;
  serialHashToUnitId: Map<string, number>;
  logs: MockRpcLog[];
  balances: Map<string, string>;
  contractCode: Map<string, string>;
}

export function buildDefaultMockUnits(): MockUnitRecord[] {
  const futureExpiry = Math.floor(Date.now() / 1000) + 365 * 86400;
  const expiredTimestamp = Math.floor(Date.now() / 1000) - 30 * 86400;

  return [
    {
      unitId: 1,
      parentId: 0,
      rootId: 1,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 50,
      metadata: "Paracetamol 500mg",
      serial: "CD360DWJZHAXPCNRDVF7",
      serialHash: "0x797a283e8388e60a6adc5dd524e582121cc059bb23abae84b33e93de446b6eab",
      expiry: futureExpiry,
    },
    {
      unitId: 2,
      parentId: 0,
      rootId: 2,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 2,
      quantity: 0,
      metadata: "Amoxicillin 250mg",
      serial: "SGGJ9W55VG8HTN8N0NMM",
      serialHash: "0xdab6b94eb86d1135f4c964ca77eaefb6d7c53adc0303113d5195cdd2c7311d2f",
      expiry: futureExpiry,
    },
    {
      unitId: 3,
      parentId: 0,
      rootId: 3,
      level: 0,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 1,
      metadata: "Demo Pallet Alpha",
      serial: "X9Y4ZDHJHV2ZD567PF1A",
      serialHash: "0x209e57a90f146d982d8999357e78720992ee12fd09ef7ae2a92cf73cfeca1a39",
      expiry: futureExpiry,
    },
    {
      unitId: 4,
      parentId: 3,
      rootId: 3,
      level: 1,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 1,
      metadata: "Demo Case 01",
      serial: "0XMRF9BQW7B9VVYKXY8F",
      serialHash: "0xc5fb25ba0a8c96a20a18273f5b475938b1723244a13e469faaa043ea8e904fb9",
      expiry: futureExpiry,
    },
    {
      unitId: 5,
      parentId: 4,
      rootId: 3,
      level: 3,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 1,
      metadata: "Demo Box 01",
      serial: "S7NY46QGMKAFTSCK1K0N",
      serialHash: "0x01c23b43680da8c0ee8bc1496d48695f5ca01d875d3b6e9c41c46abec7016759",
      expiry: futureExpiry,
    },
    {
      unitId: 6,
      parentId: 5,
      rootId: 3,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 1,
      metadata: "Demo Blister Pack 01",
      serial: "5X2169CMC620WYKJC7ZN",
      serialHash: "0x3f592bf2ac2f10891a83a06b2385f9b5eff88ceb57d821ca36e34cb15d8927ca",
      expiry: futureExpiry,
    },
    {
      unitId: 7,
      parentId: 0,
      rootId: 7,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 100,
      metadata: "Azithromycin 500mg",
      serial: "Y3S8B9648EN1GYA8NPNB",
      serialHash: "0x16c9d7cf97a496f07a866c4a6869c6cade38431b2c0e5e243a81568fdd6256fd",
      expiry: futureExpiry,
    },
    {
      unitId: 8,
      parentId: 0,
      rootId: 8,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 20,
      metadata: "Ibuprofen 400mg",
      serial: "B8N2XJDCMN47KM60M55A",
      serialHash: "0x593c6bcb975fad0d2f02dae3b67aaffe9b47b776357e41f82f1d9a13377b4b64",
      expiry: futureExpiry,
    },
    {
      unitId: 9,
      parentId: 0,
      rootId: 9,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: DEFAULT_PHARMACY_ADDRESS,
      status: 1,
      quantity: 10,
      metadata: "Cold-Chain Insulin Glargine",
      serial: "Y3HJ0SH82SMS3JNW2KXG",
      serialHash: "0xaf42a5a612cf13f39d39eed13c5092e751f6f7ca438f7e747f751693e697e124",
      expiry: futureExpiry,
    },
    {
      unitId: 10,
      parentId: 0,
      rootId: 10,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_MANUFACTURER_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 3,
      quantity: 30,
      metadata: "Doxycycline 100mg",
      serial: "3VWXZ4BDNP3VKYDMZV6P",
      serialHash: "0x5510c6c9060e62a4a56cbd6157dede8f35b6054074ad80cd046f44296a6c0ebb",
      expiry: futureExpiry,
    },
    {
      unitId: 11,
      parentId: 0,
      rootId: 11,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 200,
      metadata: "Ibuprofen 400mg (Recalled Batch)",
      serial: "RC881928301928374610",
      gtin: "00312345678982",
      lot: "LOT-2026-RECALL",
      serialHash: computeBareSerialHash("RC881928301928374610"),
      expiry: futureExpiry,
      isRecalled: true,
    },
    {
      unitId: 12,
      parentId: 0,
      rootId: 12,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 60,
      metadata: "Ciprofloxacin 500mg (Tamper Locked)",
      serial: "LK991928301928374612",
      gtin: "00312345678999",
      lot: "LOT-2026-LOCK",
      serialHash: computeBareSerialHash("LK991928301928374612"),
      expiry: futureExpiry,
    },
    {
      unitId: 13,
      parentId: 0,
      rootId: 13,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 15,
      metadata: "Metformin 500mg (Expired)",
      serial: "EXP13192830192837461",
      gtin: "00312345678937",
      lot: "LOT-2024-EXP",
      serialHash: computeBareSerialHash("EXP13192830192837461"),
      expiry: expiredTimestamp,
    },
    {
      unitId: 14,
      parentId: 0,
      rootId: 14,
      level: 4,
      manufacturer: DEFAULT_MANUFACTURER_ADDRESS,
      currentOwner: DEFAULT_PHARMACY_ADDRESS,
      pendingReceiver: ethers.ZeroAddress,
      status: 0,
      quantity: 40,
      metadata: "Atorvastatin 20mg",
      serial: "ATV14192830192837461",
      gtin: "00312345678944",
      lot: "LOT-2026-14",
      serialHash: computeBareSerialHash("ATV14192830192837461"),
      expiry: futureExpiry,
    },
  ];
}

export function createMockRpcState(initialState?: MockRpcStateInput): MutableMockRpcState {
  const units = initialState?.units ?? buildDefaultMockUnits();
  const unitMap = new Map<number, MockUnitRecord>();
  const serialHashToUnitId = new Map<string, number>();
  const recalledRoots = new Set<number>(initialState?.recalledRoots ?? []);

  for (const unit of units) {
    unitMap.set(unit.unitId, { ...unit });
    if (unit.serialHash) {
      serialHashToUnitId.set(unit.serialHash.toLowerCase(), unit.unitId);
    }
    if (unit.gtin && unit.lot && unit.serial) {
      serialHashToUnitId.set(
        computePt1SerialHash(unit.gtin, unit.lot, unit.serial).toLowerCase(),
        unit.unitId
      );
    }
    if (unit.isRecalled) {
      recalledRoots.add(unit.rootId || unit.unitId);
    }
  }

  if (initialState?.serialHashToUnitId) {
    for (const [hash, id] of Object.entries(initialState.serialHashToUnitId)) {
      serialHashToUnitId.set(hash.toLowerCase(), id);
    }
  }

  const maxUnitId = units.reduce((max, u) => Math.max(max, u.unitId), 0);

  return {
    chainIdHex: initialState?.chainIdHex ?? "0xaa36a7",
    blockNumberHex: initialState?.blockNumberHex ?? "0xb7c226",
    blockTimestampHex: initialState?.blockTimestampHex ?? "0x673e0000",
    admin: initialState?.admin ?? DEFAULT_ADMIN_ADDRESS,
    pendingAdmin: initialState?.pendingAdmin ?? ethers.ZeroAddress,
    unitCounter: initialState?.unitCounter ?? maxUnitId,
    manufacturers: new Set(
      (initialState?.manufacturers ?? [DEFAULT_MANUFACTURER_ADDRESS]).map((a) => a.toLowerCase())
    ),
    handlers: new Set(
      (initialState?.handlers ?? [DEFAULT_PHARMACY_ADDRESS]).map((a) => a.toLowerCase())
    ),
    dispensers: new Set(
      (initialState?.dispensers ?? [DEFAULT_PHARMACY_ADDRESS]).map((a) => a.toLowerCase())
    ),
    qas: new Set(
      (initialState?.qas ?? [DEFAULT_QA_ADDRESS]).map((a) => a.toLowerCase())
    ),
    recalledRoots,
    units: unitMap,
    serialHashToUnitId,
    logs: initialState?.logs ? [...initialState.logs] : [],
    balances: new Map(
      Object.entries(initialState?.balances ?? {}).map(([k, v]) => [k.toLowerCase(), v])
    ),
    contractCode: new Map(
      Object.entries({
        [DEFAULT_CONTRACT_ADDRESS.toLowerCase()]: "0x60806040",
        [DEFAULT_FORWARDER_ADDRESS.toLowerCase()]: "0x60806040",
        ...(initialState?.contractCode ?? {}),
      }).map(([k, v]) => [k.toLowerCase(), v])
    ),
  };
}

export function handleMockJsonRpcCall(
  state: MutableMockRpcState,
  payload: { id?: unknown; jsonrpc?: string; method?: string; params?: any[] }
): { jsonrpc: string; id: unknown; result?: unknown; error?: { code: number; message: string } } {
  const id = payload?.id ?? 1;
  const method = payload?.method ?? "";
  const params = Array.isArray(payload?.params) ? payload.params : [];

  try {
    switch (method) {
      case "eth_chainId":
        return { jsonrpc: "2.0", id, result: state.chainIdHex };
      case "net_version":
        return { jsonrpc: "2.0", id, result: String(parseInt(state.chainIdHex, 16)) };
      case "eth_blockNumber":
        return { jsonrpc: "2.0", id, result: state.blockNumberHex };
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return { jsonrpc: "2.0", id, result: "0x3b9aca00" };
      case "eth_getTransactionCount":
        return { jsonrpc: "2.0", id, result: "0x1" };
      case "eth_getBalance": {
        const addr = String(params[0] || "").toLowerCase();
        return { jsonrpc: "2.0", id, result: state.balances.get(addr) ?? "0x0de0b6b3a7640000" };
      }
      case "eth_getCode": {
        const addr = String(params[0] || "").toLowerCase();
        return { jsonrpc: "2.0", id, result: state.contractCode.get(addr) ?? "0x60806040" };
      }
      case "eth_getBlockByNumber": {
        const requestedNum =
          params[0] && params[0] !== "latest" ? String(params[0]) : state.blockNumberHex;
        return {
          jsonrpc: "2.0",
          id,
          result: {
            number: requestedNum,
            hash: `0x${"1".repeat(64)}`,
            parentHash: `0x${"0".repeat(64)}`,
            timestamp: state.blockTimestampHex,
            transactions: [],
          },
        };
      }
      case "eth_getLogs": {
        const filter = (params[0] || {}) as {
          address?: string | string[];
          fromBlock?: string;
          toBlock?: string;
          topics?: Array<string | string[] | null>;
        };
        const fromNum = filter.fromBlock && filter.fromBlock !== "latest" ? parseInt(filter.fromBlock, 16) : 0;
        const toNum =
          filter.toBlock && filter.toBlock !== "latest"
            ? parseInt(filter.toBlock, 16)
            : Number.MAX_SAFE_INTEGER;
        const allowedAddrs = filter.address
          ? new Set((Array.isArray(filter.address) ? filter.address : [filter.address]).map((a) => a.toLowerCase()))
          : null;

        const matched = state.logs.filter((log) => {
          if (allowedAddrs && !allowedAddrs.has(log.address.toLowerCase())) return false;
          const bNum = parseInt(log.blockNumber, 16);
          if (bNum < fromNum || bNum > toNum) return false;
          if (Array.isArray(filter.topics)) {
            for (let i = 0; i < filter.topics.length; i++) {
              const t = filter.topics[i];
              if (t === null || t === undefined) continue;
              const logTopic = (log.topics[i] || "").toLowerCase();
              if (Array.isArray(t)) {
                if (!t.some((cand) => cand.toLowerCase() === logTopic)) return false;
              } else if (t.toLowerCase() !== logTopic) {
                return false;
              }
            }
          }
          return true;
        });
        return { jsonrpc: "2.0", id, result: matched };
      }
      case "eth_call": {
        const callObj = (params[0] || {}) as { to?: string; data?: string };
        const data = callObj.data || "0x";
        const parsed = iface.parseTransaction({ data });
        if (!parsed) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message: `Unsupported selector in mock eth_call: ${data.slice(0, 10)}` },
          };
        }

        switch (parsed.name) {
          case "admin":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("admin", [state.admin]),
            };
          case "pendingAdmin":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("pendingAdmin", [state.pendingAdmin]),
            };
          case "unitCounter":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("unitCounter", [BigInt(state.unitCounter)]),
            };
          case "isManufacturer": {
            const addr = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isManufacturer", [state.manufacturers.has(addr)]),
            };
          }
          case "isHandler": {
            const addr = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isHandler", [state.handlers.has(addr)]),
            };
          }
          case "isDispenser": {
            const addr = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isDispenser", [state.dispensers.has(addr)]),
            };
          }
          case "isQA": {
            const addr = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isQA", [state.qas.has(addr)]),
            };
          }
          case "hasRole": {
            const roleHash = String(parsed.args[0]).toLowerCase();
            const addr = String(parsed.args[1]).toLowerCase();
            let granted = false;
            if (roleHash === DEFAULT_ADMIN_ROLE.toLowerCase()) {
              granted = addr === state.admin.toLowerCase();
            } else if (roleHash === MANUFACTURER_ROLE.toLowerCase()) {
              granted = state.manufacturers.has(addr);
            } else if (roleHash === HANDLER_ROLE.toLowerCase()) {
              granted = state.handlers.has(addr);
            } else if (roleHash === DISPENSER_ROLE.toLowerCase()) {
              granted = state.dispensers.has(addr);
            } else if (roleHash === QA_ROLE.toLowerCase()) {
              granted = state.qas.has(addr);
            }
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("hasRole", [granted]),
            };
          }
          case "recalledRoots": {
            const rootId = Number(parsed.args[0]);
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("recalledRoots", [state.recalledRoots.has(rootId)]),
            };
          }
          case "unitBySerialHash": {
            const hash = String(parsed.args[0]).toLowerCase();
            const matchedId = state.serialHashToUnitId.get(hash) ?? 0;
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("unitBySerialHash", [BigInt(matchedId)]),
            };
          }
          case "usedSerialHash": {
            const hash = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("usedSerialHash", [state.serialHashToUnitId.has(hash)]),
            };
          }
          case "getChildren": {
            const parentId = Number(parsed.args[0]);
            const children: bigint[] = [];
            for (const unit of state.units.values()) {
              if (unit.parentId === parentId) {
                children.push(BigInt(unit.unitId));
              }
            }
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("getChildren", [children]),
            };
          }
          case "getUnitDetails": {
            const unitId = Number(parsed.args[0]);
            const unit = state.units.get(unitId);
            if (!unit) {
              return {
                jsonrpc: "2.0",
                id,
                result: iface.encodeFunctionResult("getUnitDetails", [
                  [
                    0n,
                    0n,
                    0,
                    ethers.ZeroAddress,
                    ethers.ZeroAddress,
                    ethers.ZeroAddress,
                    0,
                    0n,
                    "",
                    ethers.ZeroHash,
                    0n,
                  ],
                ]),
              };
            }
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("getUnitDetails", [
                [
                  BigInt(unit.parentId),
                  BigInt(unit.rootId),
                  unit.level,
                  unit.manufacturer,
                  unit.currentOwner,
                  unit.pendingReceiver,
                  unit.status,
                  BigInt(unit.quantity),
                  unit.metadata,
                  unit.serialHash,
                  BigInt(unit.expiry),
                ],
              ]),
            };
          }
          default:
            return {
              jsonrpc: "2.0",
              id,
              error: { code: -32000, message: `Unhandled eth_call function: ${parsed.name}` },
            };
        }
      }
      default:
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
    }
  } catch (err: any) {
    return {
      jsonrpc: "2.0",
      id,
      error: { code: -32603, message: err?.message || "Internal mock RPC error" },
    };
  }
}

async function readRequestBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function listenOnEphemeralPort(server: http.Server): Promise<number> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        reject(new Error("Failed to bind server to ephemeral port"));
        return;
      }
      resolve(addr.port);
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

export async function createMockRpcServer(initialState?: MockRpcStateInput) {
  const state = createMockRpcState(initialState);
  let faultMode: MockRpcFaultMode | null = null;
  const requests: Array<{ method: string; params: unknown[] }> = [];

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(405, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
      return;
    }

    const raw = await readRequestBody(req);

    if (faultMode?.hang) {
      return; // Intentionally leave socket open until client times out
    }
    if (faultMode?.delayMs && faultMode.delayMs > 0) {
      await new Promise((r) => setTimeout(r, faultMode!.delayMs));
    }
    if (faultMode?.httpStatus) {
      res.writeHead(faultMode.httpStatus, { "Content-Type": "application/json" });
      res.end(faultMode.httpBody ?? JSON.stringify({ error: `HTTP ${faultMode.httpStatus}` }));
      return;
    }

    let parsed: any;
    try {
      parsed = JSON.parse(raw);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
      return;
    }

    const processOne = (item: any) => {
      requests.push({ method: String(item?.method ?? ""), params: Array.isArray(item?.params) ? item.params : [] });
      if (faultMode?.rpcError) {
        return {
          jsonrpc: "2.0",
          id: item?.id ?? 1,
          error: faultMode.rpcError,
        };
      }
      return handleMockJsonRpcCall(state, item);
    };

    const reply = Array.isArray(parsed) ? parsed.map(processOne) : processOne(parsed);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(reply));
  });

  const port = await listenOnEphemeralPort(server);
  const url = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    url,
    state,
    setFaultMode(mode: MockRpcFaultMode | null) {
      faultMode = mode;
    },
    resetFaultMode() {
      faultMode = null;
    },
    getRequestCount() {
      return requests.length;
    },
    getRequests() {
      return [...requests];
    },
    clearRequests() {
      requests.length = 0;
    },
    updateUnit(unitId: number, patch: Partial<MockUnitRecord>) {
      const existing = state.units.get(unitId);
      if (!existing) throw new Error(`Unit #${unitId} does not exist in mock state`);
      const updated = { ...existing, ...patch };
      state.units.set(unitId, updated);
      if (updated.serialHash) {
        state.serialHashToUnitId.set(updated.serialHash.toLowerCase(), unitId);
      }
    },
    addUnit(unit: MockUnitRecord) {
      state.units.set(unit.unitId, { ...unit });
      if (unit.unitId > state.unitCounter) {
        state.unitCounter = unit.unitId;
      }
      if (unit.serialHash) {
        state.serialHashToUnitId.set(unit.serialHash.toLowerCase(), unit.unitId);
      }
      if (unit.gtin && unit.lot && unit.serial) {
        state.serialHashToUnitId.set(
          computePt1SerialHash(unit.gtin, unit.lot, unit.serial).toLowerCase(),
          unit.unitId
        );
      }
    },
    setUnitCounter(count: number) {
      state.unitCounter = count;
    },
    close: () => closeServer(server),
  };
}

export interface MockEndpointResponse {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
  delayMs?: number;
}

export interface RecordedEndpointRequest {
  method: string;
  url: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  jsonBody: unknown;
}

export async function createMockMonitorTargetServer(initial?: {
  ready?: MockEndpointResponse | MockEndpointResponse[];
  sell?: MockEndpointResponse | MockEndpointResponse[];
  webhook?: MockEndpointResponse;
  heartbeat?: MockEndpointResponse;
}) {
  let readyQueue: MockEndpointResponse[] = initial?.ready
    ? Array.isArray(initial.ready)
      ? [...initial.ready]
      : [initial.ready]
    : [{ status: 200, body: { ready: true, status: "ready", commitSha: "e2e-mock" } }];

  let sellQueue: MockEndpointResponse[] = initial?.sell
    ? Array.isArray(initial.sell)
      ? [...initial.sell]
      : [initial.sell]
    : [{ status: 401, body: { error: "MISSING_TENANT_KEY" } }];

  let webhookResponse: MockEndpointResponse = initial?.webhook ?? { status: 200, body: { ok: true } };
  let heartbeatResponse: MockEndpointResponse = initial?.heartbeat ?? { status: 200, body: { ok: true } };

  const requests = {
    ready: [] as RecordedEndpointRequest[],
    sell: [] as RecordedEndpointRequest[],
    webhook: [] as RecordedEndpointRequest[],
    heartbeat: [] as RecordedEndpointRequest[],
  };

  const popOrLast = (queue: MockEndpointResponse[]): MockEndpointResponse => {
    if (queue.length === 0) return { status: 500, body: { error: "NO_RESPONSE_CONFIGURED" } };
    if (queue.length === 1) return queue[0];
    return queue.shift()!;
  };

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const rawBody = await readRequestBody(req);
    let jsonBody: unknown = null;
    try {
      jsonBody = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      jsonBody = null;
    }

    const reqPath = (req.url || "/").split("?")[0];
    const record: RecordedEndpointRequest = {
      method: req.method || "GET",
      url: req.url || "/",
      headers: req.headers,
      rawBody,
      jsonBody,
    };

    let spec: MockEndpointResponse;
    if (reqPath === "/api/ready") {
      requests.ready.push(record);
      spec = popOrLast(readyQueue);
    } else if (reqPath === "/api/pos/sell") {
      requests.sell.push(record);
      spec = popOrLast(sellQueue);
    } else if (reqPath === "/webhook") {
      requests.webhook.push(record);
      spec = webhookResponse;
    } else if (reqPath === "/heartbeat") {
      requests.heartbeat.push(record);
      spec = heartbeatResponse;
    } else {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not Found" }));
      return;
    }

    if (spec.delayMs && spec.delayMs > 0) {
      await new Promise((r) => setTimeout(r, spec.delayMs));
    }

    const isString = typeof spec.body === "string";
    res.writeHead(spec.status, {
      "Content-Type": isString ? "text/plain" : "application/json",
      ...(spec.headers ?? {}),
    });
    res.end(spec.body === undefined ? "" : isString ? String(spec.body) : JSON.stringify(spec.body));
  });

  const port = await listenOnEphemeralPort(server);
  const url = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    url,
    requests,
    setReadyResponses(responses: MockEndpointResponse | MockEndpointResponse[]) {
      readyQueue = Array.isArray(responses) ? [...responses] : [responses];
    },
    setSellResponses(responses: MockEndpointResponse | MockEndpointResponse[]) {
      sellQueue = Array.isArray(responses) ? [...responses] : [responses];
    },
    setWebhookResponse(response: MockEndpointResponse) {
      webhookResponse = response;
    },
    setHeartbeatResponse(response: MockEndpointResponse) {
      heartbeatResponse = response;
    },
    resetRequests() {
      requests.ready.length = 0;
      requests.sell.length = 0;
      requests.webhook.length = 0;
      requests.heartbeat.length = 0;
    },
    close: () => closeServer(server),
  };
}

export type StaticFixtureEntry =
  | string
  | {
      content: string;
      contentType?: string;
      status?: number;
    };

export async function createStaticFixtureServer(fixturesMap: Record<string, StaticFixtureEntry>) {
  const normalized = new Map<string, { content: string; contentType: string; status: number }>();
  for (const [rawRoute, entry] of Object.entries(fixturesMap)) {
    const route = rawRoute.startsWith("/") ? rawRoute : `/${rawRoute}`;
    if (typeof entry === "string") {
      normalized.set(route, {
        content: entry,
        contentType: route.endsWith(".json") ? "application/json" : "text/html; charset=utf-8",
        status: 200,
      });
    } else {
      normalized.set(route, {
        content: entry.content,
        contentType: entry.contentType ?? (route.endsWith(".json") ? "application/json" : "text/html; charset=utf-8"),
        status: entry.status ?? 200,
      });
    }
  }

  const server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqPath = (req.url || "/").split("?")[0];
    const hit = normalized.get(reqPath);
    if (!hit) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }
    res.writeHead(hit.status, { "Content-Type": hit.contentType });
    res.end(hit.content);
  });

  const port = await listenOnEphemeralPort(server);
  const url = `http://127.0.0.1:${port}`;

  return {
    server,
    port,
    url,
    close: () => closeServer(server),
  };
}

export function createTempDir(prefix = "pharmatree-e2e-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function removeTempDir(dirPath: string): void {
  if (dirPath && fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
}
