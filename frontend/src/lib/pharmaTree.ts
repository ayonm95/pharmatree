import { ethers } from "ethers";
import sepoliaDeployments from "../deployments/sepolia.json";
import { readonlyProvider } from "./rpc";
import { computeSerialHash, normalizeSerial } from "./serial";

/**
 * Resolves the legacy bare-hash cutoff dynamically from environment variables,
 * falling back to the verified Sepolia on-chain unitCounter (14).
 * Exposed via NEXT_PUBLIC_ for isomorphic client & server consistency.
 */
export function getLegacyBareHashMaxUnitId(): number {
  const envVal =
    typeof process !== "undefined" && process.env
      ? process.env.NEXT_PUBLIC_LEGACY_BARE_HASH_MAX_UNIT_ID ||
        process.env.LEGACY_BARE_HASH_MAX_UNIT_ID
      : undefined;
  if (envVal) {
    const parsed = parseInt(envVal, 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 14;
}

export const LEGACY_BARE_HASH_MAX_UNIT_ID: number = getLegacyBareHashMaxUnitId();

export { computeSerialHash, normalizeSerial };
export const computeDomainSeparatedUnitHash = computeSerialHash;

export const PHARMA_TREE_ABI = [
  "function admin() view returns (address)",
  "function pendingAdmin() view returns (address)",
  "function unitCounter() view returns (uint256)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function isManufacturer(address) view returns (bool)",
  "function isHandler(address) view returns (bool)",
  "function isDispenser(address) view returns (bool)",
  "function isQA(address) view returns (bool)",
  "function addManufacturer(address _mfr)",
  "function addHandler(address _handler)",
  "function addDispenser(address _dispenser)",
  "function addQA(address _qa)",
  "function removeManufacturer(address _mfr)",
  "function removeHandler(address _handler)",
  "function removeDispenser(address _dispenser)",
  "function removeQA(address _qa)",
  "function proposeNewAdmin(address _newAdmin)",
  "function cancelAdminTransfer()",
  "function acceptAdmin()",
  "function recallRoot(uint256 _rootId, bytes32 _reasonHash)",
  "function unrecallRoot(uint256 _rootId, bytes32 _reasonHash)",
  "function recalledRoots(uint256) view returns (bool)",
  "function createRootUnit(uint8 _level, string _metadata, uint256 _quantity, bytes32 _serialHash, uint256 _expiry) returns (uint256)",
  "function createChildUnitsBatch(uint256 _parentId, uint8 _childLevel, string _metadata, bytes32[] _serialHashes, uint256[] _quantities)",
  "function initiateTransfer(uint256 _id, address _receiver) returns (uint256)",
  "function initiatePartialTransfer(uint256 _id, address _receiver, uint256 _quantity) returns (uint256)",
  "function acceptTransfer(uint256 _id)",
  "function rejectTransfer(uint256 _id)",
  "function cancelTransfer(uint256 _id)",
  "function clearRejected(uint256 _id, bytes32 _evidenceHash)",
  "function proposeReassignment(uint256 _unitId, address _newCustodian, bytes32 _reasonHash)",
  "function cancelReassignment(uint256 _unitId)",
  "function executeReassignment(uint256 _unitId)",
  "function markAsSold(uint256 _id)",
  "function sellQuantityWithSerialHash(uint256 _id, uint256 _quantity, bytes32 _childSerialHash) returns (uint256)",
  "function verifySerial(uint256 _id, string _serial) view returns (bool)",
  "function unitBySerialHash(bytes32 _serialHash) view returns (uint256)",
  "function usedSerialHash(bytes32) view returns (bool)",
  "function getChildren(uint256 _parentId) view returns (uint256[])",
  "function getUnitDetails(uint256 _id) view returns (tuple(uint256 parentId, uint256 rootId, uint8 level, address manufacturer, address currentOwner, address pendingReceiver, uint8 status, uint256 quantity, string metadata, bytes32 serialHash, uint256 expiry))",

  "event UnitCreated(uint256 indexed id, uint256 indexed parentId, uint8 level, address indexed owner)",
  "event TransferInitiated(uint256 indexed id, address indexed from, address indexed to)",
  "event TransferCompleted(uint256 indexed id, address indexed from, address indexed to)",
  "event TransferRejected(uint256 indexed id, address indexed from, address indexed rejectedBy)",
  "event TransferCancelled(uint256 indexed id, address indexed cancelledBy)",
  "event RejectedCleared(uint256 indexed id, address indexed clearedBy, bytes32 evidenceHash)",
  "event ReassignmentProposed(uint256 indexed unitId, address indexed proposedBy, address indexed newCustodian, bytes32 reasonHash)",
  "event ReassignmentCancelled(uint256 indexed unitId, address indexed cancelledBy)",
  "event CustodyReassignmentInitiated(uint256 indexed unitId, address indexed previousOwner, address indexed newCustodian, bytes32 reasonHash)",
  "event AdminTransferProposed(address indexed currentAdmin, address indexed proposedAdmin)",
  "event AdminTransferCompleted(address indexed previousAdmin, address indexed newAdmin)",
  "event AdminTransferCancelled(address indexed cancelledAdmin)",
  "event UnitSold(uint256 indexed id, address indexed soldBy)",
  "event RootRecalled(uint256 indexed rootId, address indexed recalledBy, bytes32 reasonHash)",
  "event RootUnrecalled(uint256 indexed rootId, address indexed unrecalledBy, bytes32 reasonHash)"
] as const;
export const PHARMA_TREE_CONTRACT =
  process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT ||
  sepoliaDeployments.contracts?.PharmaTree?.address ||
  "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
export const PHARMA_TREE_CHAIN_ID = BigInt(
  process.env.NEXT_PUBLIC_CHAIN_ID ||
  sepoliaDeployments.chainId ||
  "11155111"
);

export const PHARMA_TREE_FORWARDER_ABI = [
  "function nonces(address owner) view returns (uint256)",
  "function verify(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature) request) view returns (bool)",
  "function execute(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature) request) payable",
  "function executeBatch(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address payable refundReceiver) payable",
] as const;

export const PHARMA_TREE_FORWARDER_CONTRACT =
  process.env.NEXT_PUBLIC_TRUSTED_FORWARDER ||
  process.env.TRUSTED_FORWARDER ||
  sepoliaDeployments.contracts?.PharmaTreeForwarder?.address ||
  "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";

export const UNIT_LEVELS = [
  "Container",
  "Shipment",
  "Batch",
  "Box",
  "IndividualItem",
] as const;

export const UNIT_STATUS = ["Active", "PendingTransfer", "Sold", "Rejected"] as const;

export function unitLevelToName(level: number) {
  return UNIT_LEVELS[level] ?? "Unknown";
}

export function unitStatusToName(status: number) {
  return UNIT_STATUS[status] ?? "Unknown";
}

export function getPharmaTreeContract(
  contractAddress: string = PHARMA_TREE_CONTRACT,
  runner?: ethers.ContractRunner
): ethers.Contract {
  return new ethers.Contract(contractAddress, PHARMA_TREE_ABI, runner || readonlyProvider);
}

export function getPharmaTreeForwarderContract(
  contractAddress: string = PHARMA_TREE_FORWARDER_CONTRACT,
  runner?: ethers.ContractRunner
): ethers.Contract {
  return new ethers.Contract(contractAddress, PHARMA_TREE_FORWARDER_ABI, runner || readonlyProvider);
}
