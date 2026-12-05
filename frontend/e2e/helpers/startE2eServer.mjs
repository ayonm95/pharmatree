import http from "node:http";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ethers } from "ethers";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDir = path.resolve(__dirname, "../..");

const DEFAULT_CONTRACT_ADDRESS = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
const DEFAULT_FORWARDER_ADDRESS = "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";
const DEFAULT_ADMIN_ADDRESS = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
const DEFAULT_MANUFACTURER_ADDRESS = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
const DEFAULT_PHARMACY_ADDRESS = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
const DEFAULT_QA_ADDRESS = "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70";

const PHARMA_TREE_ABI = [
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
];

const iface = new ethers.Interface(PHARMA_TREE_ABI);

const DEFAULT_ADMIN_ROLE = ethers.ZeroHash;
const MANUFACTURER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("MANUFACTURER_ROLE"));
const HANDLER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("HANDLER_ROLE"));
const DISPENSER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DISPENSER_ROLE"));
const QA_ROLE = ethers.keccak256(ethers.toUtf8Bytes("QA_ROLE"));

function computePt1SerialHash(gtin, lot, rawSerial) {
  const normGtin = (gtin || "").trim();
  const normLot = (lot || "").trim();
  const normSerial = (rawSerial || "").toUpperCase().trim().replace(/[\s-]+/g, "");
  const encoded = ethers.AbiCoder.defaultAbiCoder().encode(
    ["string", "string", "string", "string"],
    ["PT1", normGtin, normLot, normSerial]
  );
  return ethers.keccak256(encoded);
}

function computeBareSerialHash(rawSerial) {
  const normSerial = (rawSerial || "").toUpperCase().trim().replace(/[\s-]+/g, "");
  return ethers.keccak256(ethers.toUtf8Bytes(normSerial));
}

function buildUnits() {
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

const units = buildUnits();
const unitMap = new Map();
const serialHashToUnitId = new Map();
const recalledRoots = new Set();

for (const u of units) {
  unitMap.set(u.unitId, u);
  if (u.serialHash) {
    serialHashToUnitId.set(u.serialHash.toLowerCase(), u.unitId);
  }
  if (u.gtin && u.lot && u.serial) {
    serialHashToUnitId.set(
      computePt1SerialHash(u.gtin, u.lot, u.serial).toLowerCase(),
      u.unitId
    );
  }
  if (u.isRecalled) {
    recalledRoots.add(u.rootId || u.unitId);
  }
}

const manufacturers = new Set([DEFAULT_MANUFACTURER_ADDRESS.toLowerCase()]);
const handlers = new Set([DEFAULT_PHARMACY_ADDRESS.toLowerCase()]);
const dispensers = new Set([DEFAULT_PHARMACY_ADDRESS.toLowerCase()]);
const qas = new Set([DEFAULT_QA_ADDRESS.toLowerCase()]);
const unitCounter = units.reduce((m, u) => Math.max(m, u.unitId), 0);

function handleJsonRpc(payload) {
  const id = payload?.id ?? 1;
  const method = payload?.method ?? "";
  const params = Array.isArray(payload?.params) ? payload.params : [];

  try {
    switch (method) {
      case "eth_chainId":
        return { jsonrpc: "2.0", id, result: "0xaa36a7" };
      case "net_version":
        return { jsonrpc: "2.0", id, result: "11155111" };
      case "eth_blockNumber":
        return { jsonrpc: "2.0", id, result: "0xb7c226" };
      case "eth_gasPrice":
      case "eth_maxPriorityFeePerGas":
        return { jsonrpc: "2.0", id, result: "0x3b9aca00" };
      case "eth_getTransactionCount":
        return { jsonrpc: "2.0", id, result: "0x1" };
      case "eth_getBalance":
        return { jsonrpc: "2.0", id, result: "0x0de0b6b3a7640000" };
      case "eth_getCode": {
        const addr = String(params[0] || "").toLowerCase();
        const isKnown =
          addr === DEFAULT_CONTRACT_ADDRESS.toLowerCase() ||
          addr === DEFAULT_FORWARDER_ADDRESS.toLowerCase();
        return { jsonrpc: "2.0", id, result: isKnown ? "0x60806040" : "0x60806040" };
      }
      case "eth_getBlockByNumber": {
        const num = params[0] && params[0] !== "latest" ? String(params[0]) : "0xb7c226";
        return {
          jsonrpc: "2.0",
          id,
          result: {
            number: num,
            hash: `0x${"1".repeat(64)}`,
            parentHash: `0x${"0".repeat(64)}`,
            timestamp: "0x673e0000",
            transactions: [],
          },
        };
      }
      case "eth_getLogs":
        return { jsonrpc: "2.0", id, result: [] };
      case "eth_call": {
        const data = params[0]?.data || "0x";
        const parsed = iface.parseTransaction({ data });
        if (!parsed) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32000, message: `Unsupported selector: ${data.slice(0, 10)}` },
          };
        }
        switch (parsed.name) {
          case "admin":
            return { jsonrpc: "2.0", id, result: iface.encodeFunctionResult("admin", [DEFAULT_ADMIN_ADDRESS]) };
          case "pendingAdmin":
            return { jsonrpc: "2.0", id, result: iface.encodeFunctionResult("pendingAdmin", [ethers.ZeroAddress]) };
          case "unitCounter":
            return { jsonrpc: "2.0", id, result: iface.encodeFunctionResult("unitCounter", [BigInt(unitCounter)]) };
          case "isManufacturer":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isManufacturer", [manufacturers.has(String(parsed.args[0]).toLowerCase())]),
            };
          case "isHandler":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isHandler", [handlers.has(String(parsed.args[0]).toLowerCase())]),
            };
          case "isDispenser":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isDispenser", [dispensers.has(String(parsed.args[0]).toLowerCase())]),
            };
          case "isQA":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("isQA", [qas.has(String(parsed.args[0]).toLowerCase())]),
            };
          case "hasRole": {
            const roleHash = String(parsed.args[0]).toLowerCase();
            const addr = String(parsed.args[1]).toLowerCase();
            let granted = false;
            if (roleHash === DEFAULT_ADMIN_ROLE.toLowerCase()) granted = addr === DEFAULT_ADMIN_ADDRESS.toLowerCase();
            else if (roleHash === MANUFACTURER_ROLE.toLowerCase()) granted = manufacturers.has(addr);
            else if (roleHash === HANDLER_ROLE.toLowerCase()) granted = handlers.has(addr);
            else if (roleHash === DISPENSER_ROLE.toLowerCase()) granted = dispensers.has(addr);
            else if (roleHash === QA_ROLE.toLowerCase()) granted = qas.has(addr);
            return { jsonrpc: "2.0", id, result: iface.encodeFunctionResult("hasRole", [granted]) };
          }
          case "recalledRoots":
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("recalledRoots", [recalledRoots.has(Number(parsed.args[0]))]),
            };
          case "unitBySerialHash": {
            const h = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("unitBySerialHash", [BigInt(serialHashToUnitId.get(h) ?? 0)]),
            };
          }
          case "usedSerialHash": {
            const h = String(parsed.args[0]).toLowerCase();
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("usedSerialHash", [serialHashToUnitId.has(h)]),
            };
          }
          case "getChildren": {
            const pid = Number(parsed.args[0]);
            const childIds = units.filter((u) => u.parentId === pid).map((u) => BigInt(u.unitId));
            return { jsonrpc: "2.0", id, result: iface.encodeFunctionResult("getChildren", [childIds]) };
          }
          case "getUnitDetails": {
            const uid = Number(parsed.args[0]);
            const u = unitMap.get(uid);
            if (!u) {
              return {
                jsonrpc: "2.0",
                id,
                result: iface.encodeFunctionResult("getUnitDetails", [
                  [0n, 0n, 0, ethers.ZeroAddress, ethers.ZeroAddress, ethers.ZeroAddress, 0, 0n, "", ethers.ZeroHash, 0n],
                ]),
              };
            }
            return {
              jsonrpc: "2.0",
              id,
              result: iface.encodeFunctionResult("getUnitDetails", [
                [
                  BigInt(u.parentId),
                  BigInt(u.rootId),
                  u.level,
                  u.manufacturer,
                  u.currentOwner,
                  u.pendingReceiver,
                  u.status,
                  BigInt(u.quantity),
                  u.metadata,
                  u.serialHash,
                  BigInt(u.expiry),
                ],
              ]),
            };
          }
          default:
            return { jsonrpc: "2.0", id, error: { code: -32000, message: `Unhandled eth_call: ${parsed.name}` } };
        }
      }
      default:
        return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
    }
  } catch (err) {
    return { jsonrpc: "2.0", id, error: { code: -32603, message: err?.message || "Internal error" } };
  }
}

function sha256Hex(val) {
  return crypto.createHash("sha256").update(val).digest("hex");
}

function buildDefaultTenantsConfig() {
  return JSON.stringify([
    {
      id: "e2e-tenant-primary",
      name: "E2E Pharmacy Primary",
      apiKeyHash: sha256Hex("e2e-test-tenant-key-001"),
      tier: "enterprise",
      dailyQuota: 1000,
      allowedVendors: ["*"],
      status: "active",
    },
    {
      id: "e2e-tenant-restricted",
      name: "E2E Restricted Pharmacy",
      apiKeyHash: sha256Hex("e2e-test-tenant-key-restricted"),
      tier: "sandbox",
      dailyQuota: 10,
      allowedVendors: [DEFAULT_PHARMACY_ADDRESS.toLowerCase()],
      status: "active",
    },
    {
      id: "e2e-tenant-suspended",
      name: "E2E Suspended Tenant",
      apiKeyHash: sha256Hex("e2e-test-tenant-key-suspended"),
      tier: "starter",
      dailyQuota: 100,
      allowedVendors: ["*"],
      status: "suspended",
    },
  ]);
}

const rpcServer = http.createServer(async (req, res) => {
  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Method Not Allowed" }));
    return;
  }

  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }));
    return;
  }

  const reply = Array.isArray(parsed) ? parsed.map(handleJsonRpc) : handleJsonRpc(parsed);
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(reply));
});

const port = String(process.env.E2E_PORT || "3100");
let nextChild = null;
let shuttingDown = false;

function shutdown(signal, exitCode = 0) {
  if (shuttingDown) return;
  shuttingDown = true;

  const finalize = () => {
    try {
      rpcServer.close(() => process.exit(exitCode));
      setTimeout(() => process.exit(exitCode), 500).unref();
    } catch {
      process.exit(exitCode);
    }
  };

  if (nextChild && nextChild.exitCode === null && nextChild.signalCode === null) {
    nextChild.once("exit", () => finalize());
    try {
      nextChild.kill(signal || "SIGTERM");
    } catch {
      finalize();
    }
    setTimeout(() => {
      try {
        if (nextChild && nextChild.exitCode === null) nextChild.kill("SIGKILL");
      } catch {}
      finalize();
    }, 3000).unref();
  } else {
    finalize();
  }
}

process.on("SIGINT", () => shutdown("SIGINT", 0));
process.on("SIGTERM", () => shutdown("SIGTERM", 0));
process.on("SIGHUP", () => shutdown("SIGHUP", 0));

rpcServer.listen(0, "127.0.0.1", () => {
  const addr = rpcServer.address();
  if (!addr || typeof addr === "string") {
    console.error("[startE2eServer] Failed to bind mock RPC server");
    process.exit(1);
  }
  const mockRpcUrl = `http://127.0.0.1:${addr.port}`;
  console.log(`[startE2eServer] Mock JSON-RPC listening on ${mockRpcUrl}`);

  const childEnv = {
    ...process.env,
    SEPOLIA_RPC_URL: mockRpcUrl,
    RPC_URL: mockRpcUrl,
    DATABASE_URL: "",
    POSTGRES_URL: "",
    UPSTASH_REDIS_REST_URL: "",
    UPSTASH_REDIS_REST_TOKEN: "",
    RELAYER_PRIVATE_KEY: "",
    PHARMA_TENANTS_CONFIG: process.env.PHARMA_TENANTS_CONFIG || buildDefaultTenantsConfig(),
    READY_TOKEN: process.env.READY_TOKEN || "e2e-ready-token",
  };

  nextChild = spawn("npx", ["next", "start", "-p", port, "-H", "127.0.0.1"], {
    cwd: frontendDir,
    env: childEnv,
    stdio: "inherit",
  });

  nextChild.on("error", (err) => {
    console.error("[startE2eServer] Failed to start next start:", err);
    shutdown("SIGTERM", 1);
  });

  nextChild.on("exit", (code, sig) => {
    if (!shuttingDown) {
      console.error(`[startE2eServer] next start exited unexpectedly (code=${code}, signal=${sig})`);
      shutdown("SIGTERM", code ?? 1);
    }
  });
});
