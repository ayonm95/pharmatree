import { ethers } from "ethers";
import { readonlyProvider } from "../rpc";
import type { AnyPgPool } from "../db";
import {
  getChainId,
  getForwarderAddress,
  getV3ContractAddress,
} from "./contractConfig";

export const DEFAULT_ADMIN_ROLE = ethers.ZeroHash;
export const MANUFACTURER_ROLE = ethers.id("MANUFACTURER_ROLE");
export const HANDLER_ROLE = ethers.id("HANDLER_ROLE");
export const DISPENSER_ROLE = ethers.id("DISPENSER_ROLE");
export const QA_ROLE = ethers.id("QA_ROLE");

export const RECEIVE_BOX_TYPEHASH = ethers.id(
  "ReceiveBox(uint128 boxId,bytes32 exceptionUnitsHash,bytes32 reasonHash,uint64 nonce,uint256 deadline)"
);

export const MIN_RELAYER_BALANCE_WEI = ethers.parseEther("0.001");
export const WARN_RELAYER_BALANCE_WEI = ethers.parseEther("0.005");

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

export const UNIT_STATUS_V3_NAMES = ["None", "Active", "Sold", "Quarantined"] as const;
export const BOX_STATUS_V3_NAMES = ["None", "Open", "Sealed", "Shipped", "Received", "Closed"] as const;
export const BATCH_STATUS_V3_NAMES = ["Open", "Closed"] as const;

export function unitStatusV3ToName(status: number): string {
  return UNIT_STATUS_V3_NAMES[status] ?? "Unknown";
}

export function boxStatusV3ToName(status: number): string {
  return BOX_STATUS_V3_NAMES[status] ?? "Unknown";
}

export function batchStatusV3ToName(status: number): string {
  return BATCH_STATUS_V3_NAMES[status] ?? "Unknown";
}

export const PHARMA_TREE_V3_ABI = [
  // Constants & role getters
  "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
  "function MANUFACTURER_ROLE() view returns (bytes32)",
  "function HANDLER_ROLE() view returns (bytes32)",
  "function DISPENSER_ROLE() view returns (bytes32)",
  "function QA_ROLE() view returns (bytes32)",
  "function MIN_ADMIN_DELAY() view returns (uint48)",
  "function RECALL_CLEAR_DELAY() view returns (uint48)",
  "function MAX_CHUNK_SIZE() view returns (uint256)",
  "function MAX_REASON_BYTES() view returns (uint256)",
  "function RECEIVE_BOX_TYPEHASH() view returns (bytes32)",

  // Governance & AccessControl
  "function defaultAdmin() view returns (address)",
  "function defaultAdminDelay() view returns (uint48)",
  "function defaultAdminDelayIncreaseWait() view returns (uint48)",
  "function pendingDefaultAdmin() view returns (address newAdmin, uint48 schedule)",
  "function pendingDefaultAdminDelay() view returns (uint48 newDelay, uint48 schedule)",
  "function hasRole(bytes32 role, address account) view returns (bool)",
  "function getRoleAdmin(bytes32 role) view returns (bytes32)",
  "function grantRole(bytes32 role, address account)",
  "function revokeRole(bytes32 role, address account)",
  "function renounceRole(bytes32 role, address account)",
  "function beginDefaultAdminTransfer(address newAdmin)",
  "function acceptDefaultAdminTransfer()",
  "function cancelDefaultAdminTransfer()",
  "function changeDefaultAdminDelay(uint48 newDelay)",
  "function rollbackDefaultAdminDelay()",
  "function isTrustedForwarder(address forwarder) view returns (bool)",
  "function trustedForwarder() view returns (address)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",

  // Views
  "function batchCounter() view returns (uint32)",
  "function ownerToIndex(address account) view returns (uint32)",
  "function ownerAt(uint32 idx) view returns (address)",
  "function effectiveOwner(bytes32 unitHash) view returns (address)",
  "function unitInfo(bytes32 unitHash) view returns (uint32 batchId, address owner, uint128 boxId, uint8 status, bool batchRecalled, uint48 expiry)",
  "function boxInfo(uint128 boxId) view returns (address owner, address intendedReceiver, uint32 batchId, uint32 memberCount, uint8 status, uint8 preShipStatus, uint64 receiveNonce, uint128 parentBoxId)",
  "function batchInfo(uint32 batchId) view returns (bytes32 gtinHash, bytes32 lotHash, address manufacturer, uint48 expiry, uint8 status, bool recalled, uint32 declaredCount, uint32 registeredCount, uint32 activeCount, uint32 soldCount, uint32 quarantinedCount, bool recallClearPending, uint48 recallClearAfter)",

  // Mutating functions
  "function createBatch(bytes32 gtinHash, bytes32 lotHash, uint48 expiry, uint32 declaredCount) returns (uint32 batchId)",
  "function registerUnits(uint32 batchId, bytes32[] unitHashes)",
  "function closeBatch(uint32 batchId)",
  "function reopenBatch(uint32 batchId, bytes32 reasonHash)",
  "function createBox(uint128 boxId)",
  "function addUnits(uint128 boxId, bytes32[] unitHashes)",
  "function removeUnits(uint128 boxId, bytes32[] unitHashes)",
  "function sealBox(uint128 boxId)",
  "function shipBox(uint128 boxId, address receiver)",
  "function cancelShipment(uint128 boxId)",
  "function receiveBox(uint128 boxId, bytes32[] exceptionUnits, string reason, uint256 deadline, bytes sig)",
  "function sellUnit(bytes32 unitHash)",
  "function quarantine(bytes32[] unitHashes, bytes32 reasonHash)",
  "function releaseQuarantine(bytes32[] unitHashes, bytes32 evidenceHash)",
  "function recallBatch(uint32 batchId, bytes32 reasonHash)",
  "function proposeClearRecall(uint32 batchId, bytes32 evidenceHash)",
  "function clearRecall(uint32 batchId)",
  "function cancelClearRecall(uint32 batchId)",

  // Events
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

  // Custom Errors
  "error ZeroAddress()",
  "error ZeroHash()",
  "error InvalidExpiry()",
  "error InvalidCount()",
  "error ChunkSizeInvalid()",
  "error DelayBelowMinimum(uint48 provided, uint48 minimum)",
  "error BatchNotFound(uint32 batchId)",
  "error BatchNotOpen(uint32 batchId)",
  "error BatchAlreadyClosed(uint32 batchId)",
  "error ExceedsDeclaredCount()",
  "error UnitAlreadyRegistered(bytes32 unitHash)",
  "error UnitNotFound(bytes32 unitHash)",
  "error UnitNotActive(bytes32 unitHash, uint8 current)",
  "error UnitNotQuarantined(bytes32 unitHash)",
  "error UnitAlreadyBoxed(bytes32 unitHash, uint128 existingBoxId)",
  "error UnitNotInBox(bytes32 unitHash, uint128 boxId)",
  "error UnitExpired(bytes32 unitHash)",
  "error NotEffectiveOwner(bytes32 unitHash, address expected, address actual)",
  "error InvalidBoxId()",
  "error BoxAlreadyExists(uint128 boxId)",
  "error BoxNotFound(uint128 boxId)",
  "error InvalidBoxState(uint128 boxId, uint8 expected, uint8 actual)",
  "error NotBoxOwner(uint128 boxId, address expected, address actual)",
  "error EmptyBox(uint128 boxId)",
  "error BatchMismatch(uint32 expectedBatchId, uint32 actualBatchId)",
  "error BatchIsRecalled(uint32 batchId)",
  "error BatchAlreadyRecalled(uint32 batchId)",
  "error BatchNotRecalled(uint32 batchId)",
  "error RecallClearNotPending(uint32 batchId)",
  "error RecallClearTimelockActive(uint48 executeAfter, uint256 currentTime)",
  "error InvalidReceiver(address receiver)",
  "error SignatureExpired(uint256 deadline, uint256 currentTime)",
  "error InvalidReceiverSignature()",
  "error UnauthorizedCaller(address caller)",
  "error ReasonTooLong()",
  "error AccessControlUnauthorizedAccount(address account, bytes32 neededRole)",
  "error AccessControlBadConfirmation()",
  "error AccessControlEnforcedDefaultAdminDelay(uint48 schedule)",
  "error AccessControlEnforcedDefaultAdminRules()",
  "error AccessControlInvalidDefaultAdmin(address defaultAdmin)",
] as const;

export const PHARMA_TREE_V3_FORWARDER_ABI = [
  "function nonces(address owner) view returns (uint256)",
  "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
  "function verify(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature) request) view returns (bool)",
  "function execute(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature) request) payable",
  "function executeBatch(tuple(address from, address to, uint256 value, uint256 gas, uint48 deadline, bytes data, bytes signature)[] requests, address payable refundReceiver) payable",
  "error ERC2771ForwarderExpiredRequest(uint48 deadline)",
  "error ERC2771ForwarderInvalidSigner(address signer, address from)",
  "error ERC2771ForwarderMismatchedValue(uint256 requestedValue, uint256 msgValue)",
  "error ERC2771UntrustfulTarget(address target, address forwarder)",
  "error FailedCall()",
  "error InvalidAccountNonce(address account, uint256 currentNonce)",
] as const;

export const v3Interface = new ethers.Interface(PHARMA_TREE_V3_ABI);
export const v3ForwarderInterface = new ethers.Interface(PHARMA_TREE_V3_FORWARDER_ABI);

export interface V3UnitInfo {
  batchId: number;
  owner: string;
  boxId: string;
  status: UnitStatus;
  batchRecalled: boolean;
  expiry: number;
}

export interface V3BoxInfo {
  owner: string;
  intendedReceiver: string;
  batchId: number;
  memberCount: number;
  status: BoxStatus;
  preShipStatus: BoxStatus;
  receiveNonce: bigint;
  parentBoxId: string;
}

export interface V3BatchInfo {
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
  recallClearPending: boolean;
  recallClearAfter: number;
}

export interface ForwardRequestInput {
  from: string;
  to: string;
  value?: bigint | string | number;
  gas: bigint | string | number;
  nonce?: bigint | string | number;
  deadline: number;
  data: string;
  signature: string;
}

export const RECEIVE_BOX_EIP712_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

export const FORWARD_REQUEST_EIP712_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

export class V3RelayerError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly outcome: "not_executed" | "unknown";
  readonly decodedError?: { name: string; args: unknown[] } | null;

  constructor(
    code: string,
    message: string,
    httpStatus = 500,
    outcome: "not_executed" | "unknown" = "not_executed",
    decodedError: { name: string; args: unknown[] } | null = null
  ) {
    super(message);
    this.name = "V3RelayerError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.outcome = outcome;
    this.decodedError = decodedError;
  }
}

function resolveV3Address(override?: string): string {
  const addr = (override ?? getV3ContractAddress()).trim();
  if (!addr || !ethers.isAddress(addr)) {
    throw new V3RelayerError(
      "V3_CONTRACT_NOT_CONFIGURED",
      "PharmaTreeV3 contract address is not configured or invalid.",
      503,
      "not_executed"
    );
  }
  return addr;
}

function resolveForwarderAddress(override?: string): string {
  const addr = (override ?? getForwarderAddress()).trim();
  if (!addr || !ethers.isAddress(addr)) {
    throw new V3RelayerError(
      "FORWARDER_NOT_CONFIGURED",
      "PharmaTreeForwarder contract address is not configured or invalid.",
      503,
      "not_executed"
    );
  }
  return addr;
}

export function getV3Contract(
  contractAddress?: string,
  runner?: ethers.ContractRunner
): ethers.Contract {
  const address = resolveV3Address(contractAddress);
  return new ethers.Contract(address, PHARMA_TREE_V3_ABI, runner || readonlyProvider);
}

export function getV3ForwarderContract(
  forwarderAddress?: string,
  runner?: ethers.ContractRunner
): ethers.Contract {
  const address = resolveForwarderAddress(forwarderAddress);
  return new ethers.Contract(address, PHARMA_TREE_V3_FORWARDER_ABI, runner || readonlyProvider);
}

export async function fetchUnitInfo(
  unitHash: string,
  contractAddress?: string,
  runner?: ethers.ContractRunner
): Promise<V3UnitInfo> {
  const contract = getV3Contract(contractAddress, runner);
  const raw = await contract.unitInfo(unitHash.toLowerCase());
  return {
    batchId: Number(raw.batchId ?? raw[0]),
    owner: String(raw.owner ?? raw[1]).toLowerCase(),
    boxId: BigInt(raw.boxId ?? raw[2] ?? 0).toString(),
    status: Number(raw.status ?? raw[3]) as UnitStatus,
    batchRecalled: Boolean(raw.batchRecalled ?? raw[4]),
    expiry: Number(raw.expiry ?? raw[5]),
  };
}

export async function fetchBoxInfo(
  boxId: string | bigint | number,
  contractAddress?: string,
  runner?: ethers.ContractRunner
): Promise<V3BoxInfo> {
  const contract = getV3Contract(contractAddress, runner);
  const raw = await contract.boxInfo(BigInt(boxId));
  return {
    owner: String(raw.owner ?? raw[0]).toLowerCase(),
    intendedReceiver: String(raw.intendedReceiver ?? raw[1]).toLowerCase(),
    batchId: Number(raw.batchId ?? raw[2]),
    memberCount: Number(raw.memberCount ?? raw[3]),
    status: Number(raw.status ?? raw[4]) as BoxStatus,
    preShipStatus: Number(raw.preShipStatus ?? raw[5]) as BoxStatus,
    receiveNonce: BigInt(raw.receiveNonce ?? raw[6] ?? 0),
    parentBoxId: BigInt(raw.parentBoxId ?? raw[7] ?? 0).toString(),
  };
}

export async function fetchBatchInfo(
  batchId: number | bigint,
  contractAddress?: string,
  runner?: ethers.ContractRunner
): Promise<V3BatchInfo> {
  const contract = getV3Contract(contractAddress, runner);
  const raw = await contract.batchInfo(BigInt(batchId));
  return {
    gtinHash: String(raw.gtinHash ?? raw[0]).toLowerCase(),
    lotHash: String(raw.lotHash ?? raw[1]).toLowerCase(),
    manufacturer: String(raw.manufacturer ?? raw[2]).toLowerCase(),
    expiry: Number(raw.expiry ?? raw[3]),
    status: Number(raw.status ?? raw[4]) as BatchStatus,
    recalled: Boolean(raw.recalled ?? raw[5]),
    declaredCount: Number(raw.declaredCount ?? raw[6]),
    registeredCount: Number(raw.registeredCount ?? raw[7]),
    activeCount: Number(raw.activeCount ?? raw[8]),
    soldCount: Number(raw.soldCount ?? raw[9]),
    quarantinedCount: Number(raw.quarantinedCount ?? raw[10]),
    recallClearPending: Boolean(raw.recallClearPending ?? raw[11]),
    recallClearAfter: Number(raw.recallClearAfter ?? raw[12]),
  };
}

export async function fetchEffectiveOwner(
  unitHash: string,
  contractAddress?: string,
  runner?: ethers.ContractRunner
): Promise<string> {
  const contract = getV3Contract(contractAddress, runner);
  const owner = await contract.effectiveOwner(unitHash.toLowerCase());
  return String(owner).toLowerCase();
}

export async function hasV3Role(
  role: string,
  account: string,
  contractAddress?: string,
  runner?: ethers.ContractRunner
): Promise<boolean> {
  const contract = getV3Contract(contractAddress, runner);
  return Boolean(await contract.hasRole(role, account));
}

export function computeExceptionUnitsHash(exceptionUnits: string[]): string {
  if (!exceptionUnits || exceptionUnits.length === 0) {
    return ethers.keccak256("0x");
  }
  const normalized = exceptionUnits.map((h) => h.trim().toLowerCase());
  return ethers.solidityPackedKeccak256(
    normalized.map(() => "bytes32"),
    normalized
  );
}

export function computeReasonHash(reason: string): string {
  return ethers.keccak256(ethers.toUtf8Bytes(reason ?? ""));
}

export function getPharmaTreeV3Domain(chainId?: number, contractAddress?: string) {
  return {
    name: "PharmaTreeV3",
    version: "3",
    chainId: BigInt(chainId ?? getChainId()),
    verifyingContract: ethers.getAddress(resolveV3Address(contractAddress)),
  };
}

export function getForwarderDomain(chainId?: number, forwarderAddress?: string) {
  return {
    name: "PharmaTreeForwarder",
    version: "1",
    chainId: BigInt(chainId ?? getChainId()),
    verifyingContract: ethers.getAddress(resolveForwarderAddress(forwarderAddress)),
  };
}

export function getReceiveBoxTypedData(params: {
  chainId?: number;
  contractAddress?: string;
  boxId: bigint | string;
  exceptionUnits: string[];
  reason: string;
  nonce: bigint | number;
  deadline: bigint | number;
}) {
  const exceptionUnitsHash = computeExceptionUnitsHash(params.exceptionUnits);
  const reasonHash = computeReasonHash(params.reason);
  const domain = getPharmaTreeV3Domain(params.chainId, params.contractAddress);
  const message = {
    boxId: BigInt(params.boxId),
    exceptionUnitsHash,
    reasonHash,
    nonce: BigInt(params.nonce),
    deadline: BigInt(params.deadline),
  };

  return {
    domain,
    types: RECEIVE_BOX_EIP712_TYPES,
    primaryType: "ReceiveBox" as const,
    message,
    exceptionUnitsHash,
    reasonHash,
  };
}

export function getForwardRequestTypedData(params: {
  chainId?: number;
  forwarderAddress?: string;
  from: string;
  to: string;
  value?: bigint | number;
  gas: bigint | number;
  nonce: bigint | number;
  deadline: number;
  data: string;
}) {
  const domain = getForwarderDomain(params.chainId, params.forwarderAddress);
  const message = {
    from: ethers.getAddress(params.from),
    to: ethers.getAddress(params.to),
    value: BigInt(params.value ?? 0),
    gas: BigInt(params.gas),
    nonce: BigInt(params.nonce),
    deadline: Number(params.deadline),
    data: params.data,
  };

  return {
    domain,
    types: FORWARD_REQUEST_EIP712_TYPES,
    primaryType: "ForwardRequest" as const,
    message,
  };
}

export async function checkRelayerBalance(
  provider: ethers.Provider,
  relayerAddress: string
): Promise<{
  balanceWei: bigint;
  balanceEth: string;
  sufficient: boolean;
  lowWarning: boolean;
}> {
  const balanceWei = await provider.getBalance(relayerAddress);
  return {
    balanceWei,
    balanceEth: ethers.formatEther(balanceWei),
    sufficient: balanceWei >= MIN_RELAYER_BALANCE_WEI,
    lowWarning: balanceWei >= MIN_RELAYER_BALANCE_WEI && balanceWei < WARN_RELAYER_BALANCE_WEI,
  };
}

export function getRelayerWallet(provider?: ethers.Provider): ethers.Wallet {
  const relayerKey = process.env.RELAYER_PRIVATE_KEY?.trim();
  if (!relayerKey) {
    throw new V3RelayerError(
      "RELAYER_NOT_CONFIGURED",
      "No server relayer key configured.",
      503,
      "not_executed"
    );
  }
  const cleanKey = relayerKey.startsWith("0x") ? relayerKey : `0x${relayerKey}`;
  return new ethers.Wallet(cleanKey, provider || readonlyProvider);
}

export function decodeV3Error(
  err: unknown
): { name: string; args: unknown[]; message: string } | null {
  const e = err as { data?: string; info?: { error?: { data?: string } } };
  const rawData = e?.data || e?.info?.error?.data;
  if (typeof rawData === "string" && rawData.startsWith("0x") && rawData.length >= 10) {
    for (const iface of [v3Interface, v3ForwarderInterface]) {
      try {
        const parsed = iface.parseError(rawData);
        if (parsed) {
          const args = Array.from(parsed.args || []);
          return {
            name: parsed.name,
            args,
            message: `${parsed.name}(${args.map((a) => String(a)).join(", ")})`,
          };
        }
      } catch {
        // try next interface
      }
    }
  }
  return null;
}

async function executeWithNonceRetry<T>(
  wallet: ethers.Wallet,
  sendFn: (nonce: number) => Promise<T>,
  maxRetries = 3
): Promise<T> {
  let attempt = 0;
  while (attempt < maxRetries) {
    try {
      const nonce = await wallet.getNonce("pending");
      return await sendFn(nonce);
    } catch (err: any) {
      attempt++;
      const msg = String(err?.message || "").toLowerCase();
      const isNonceCollision =
        msg.includes("nonce") ||
        msg.includes("replacement transaction underpriced") ||
        msg.includes("already known");
      if (isNonceCollision && attempt < maxRetries) {
        const jitterMs = 300 + Math.floor(Math.random() * 500) * attempt;
        await new Promise((res) => setTimeout(res, jitterMs));
        continue;
      }
      throw err;
    }
  }
  throw new Error("Relayer transaction failed after maximum nonce retries");
}

function toForwarderTuple(req: ForwardRequestInput) {
  return {
    from: ethers.getAddress(req.from),
    to: ethers.getAddress(req.to),
    value: BigInt(req.value ?? 0),
    gas: BigInt(req.gas),
    deadline: Number(req.deadline),
    data: req.data,
    signature: req.signature,
  };
}

export interface ExecuteV3TxResult {
  txHash: string;
  blockNumber: number;
  nonce: number;
  receipt: ethers.TransactionReceipt;
  lowBalanceWarning: boolean;
}

export async function executeForwardedV3Tx(opts: {
  forwardRequest: ForwardRequestInput;
  forwarderAddress?: string;
  provider?: ethers.Provider;
  relayerWallet?: ethers.Wallet;
  confirmations?: number;
  pool?: AnyPgPool | null;
  onSubmitted?: (txHash: string, nonce: number) => Promise<void> | void;
}): Promise<ExecuteV3TxResult> {
  if (typeof window !== "undefined") {
    throw new Error("executeForwardedV3Tx is server-only.");
  }

  const provider = opts.provider || opts.relayerWallet?.provider || readonlyProvider;
  const relayerWallet = opts.relayerWallet || getRelayerWallet(provider);

  const balanceStatus = await checkRelayerBalance(provider, relayerWallet.address);
  if (!balanceStatus.sufficient) {
    throw new V3RelayerError(
      "RELAYER_INSUFFICIENT_GAS",
      "Gasless relayer pool depleted below safety threshold (< 0.001 ETH).",
      503,
      "not_executed"
    );
  }

  const forwarder = getV3ForwarderContract(opts.forwarderAddress, relayerWallet);
  const fwdTuple = toForwarderTuple(opts.forwardRequest);

  const isValid = await forwarder.verify(fwdTuple);
  if (!isValid) {
    throw new V3RelayerError(
      "INVALID_FORWARD_SIGNATURE",
      "The forward request signature or deadline failed verification.",
      400,
      "not_executed"
    );
  }

  try {
    await forwarder.execute.staticCall(fwdTuple);
  } catch (simErr: any) {
    const decoded = decodeV3Error(simErr);
    const reason =
      decoded?.message ||
      simErr?.reason ||
      simErr?.shortMessage ||
      simErr?.message ||
      "Execution simulation reverted";
    throw new V3RelayerError(
      "SIMULATION_REVERTED",
      `Pre-execution staticCall reverted: ${reason}`,
      400,
      "not_executed",
      decoded ? { name: decoded.name, args: decoded.args } : null
    );
  }

  const { withRelayerLock } = await import("./db");

  let tx: ethers.TransactionResponse;
  try {
    tx = await withRelayerLock(
      () =>
        executeWithNonceRetry(relayerWallet, (nonce) =>
          forwarder.execute(fwdTuple, { nonce })
        ),
      opts.pool
    );
  } catch (broadcastErr: any) {
    if (broadcastErr instanceof V3RelayerError) throw broadcastErr;
    throw new V3RelayerError(
      "RELAYER_BROADCAST_FAILED",
      broadcastErr?.message || "Failed to broadcast forwarded transaction.",
      500,
      "not_executed"
    );
  }

  if (opts.onSubmitted) {
    await opts.onSubmitted(tx.hash, tx.nonce);
  }

  const confirmations = opts.confirmations ?? 1;
  const receipt = await tx.wait(confirmations);
  if (!receipt || receipt.status === 0) {
    throw new V3RelayerError(
      "TRANSACTION_REVERTED",
      `Transaction reverted on-chain (txHash: ${tx.hash})`,
      500,
      "unknown"
    );
  }

  return {
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    nonce: tx.nonce,
    receipt,
    lowBalanceWarning: balanceStatus.lowWarning,
  };
}

export async function submitV3Transaction(
  opts:
    | {
        mode?: "forward";
        forwardRequest: ForwardRequestInput;
        forwarderAddress?: string;
        provider?: ethers.Provider;
        relayerWallet?: ethers.Wallet;
        confirmations?: number;
        pool?: AnyPgPool | null;
        onSubmitted?: (txHash: string, nonce: number) => Promise<void> | void;
      }
    | {
        mode: "direct";
        method: string;
        args: unknown[];
        contractAddress?: string;
        provider?: ethers.Provider;
        relayerWallet?: ethers.Wallet;
        confirmations?: number;
        pool?: AnyPgPool | null;
        onSubmitted?: (txHash: string, nonce: number) => Promise<void> | void;
      }
): Promise<ExecuteV3TxResult> {
  if ("forwardRequest" in opts && opts.forwardRequest) {
    return executeForwardedV3Tx(opts);
  }

  if (opts.mode !== "direct") {
    throw new V3RelayerError(
      "INVALID_TX_SUBMISSION",
      "Either forwardRequest or direct method/args must be supplied.",
      400,
      "not_executed"
    );
  }

  if (typeof window !== "undefined") {
    throw new Error("submitV3Transaction is server-only.");
  }

  const provider = opts.provider || opts.relayerWallet?.provider || readonlyProvider;
  const relayerWallet = opts.relayerWallet || getRelayerWallet(provider);

  const balanceStatus = await checkRelayerBalance(provider, relayerWallet.address);
  if (!balanceStatus.sufficient) {
    throw new V3RelayerError(
      "RELAYER_INSUFFICIENT_GAS",
      "Gasless relayer pool depleted below safety threshold (< 0.001 ETH).",
      503,
      "not_executed"
    );
  }

  const contract = getV3Contract(opts.contractAddress, relayerWallet);
  const fn = contract[opts.method] as any;
  if (typeof fn !== "function" || typeof fn.staticCall !== "function") {
    throw new V3RelayerError(
      "INVALID_CONTRACT_METHOD",
      `Method ${opts.method} does not exist on PharmaTreeV3.`,
      400,
      "not_executed"
    );
  }

  try {
    await fn.staticCall(...opts.args);
  } catch (simErr: any) {
    const decoded = decodeV3Error(simErr);
    const reason =
      decoded?.message ||
      simErr?.reason ||
      simErr?.shortMessage ||
      simErr?.message ||
      "Execution simulation reverted";
    throw new V3RelayerError(
      "SIMULATION_REVERTED",
      `Pre-execution staticCall reverted: ${reason}`,
      400,
      "not_executed",
      decoded ? { name: decoded.name, args: decoded.args } : null
    );
  }

  const { withRelayerLock } = await import("./db");

  let tx: ethers.TransactionResponse;
  try {
    tx = await withRelayerLock(
      () =>
        executeWithNonceRetry(relayerWallet, (nonce) =>
          fn(...opts.args, { nonce })
        ),
      opts.pool
    );
  } catch (broadcastErr: any) {
    if (broadcastErr instanceof V3RelayerError) throw broadcastErr;
    throw new V3RelayerError(
      "RELAYER_BROADCAST_FAILED",
      broadcastErr?.message || "Failed to broadcast v3 transaction.",
      500,
      "not_executed"
    );
  }

  if (opts.onSubmitted) {
    await opts.onSubmitted(tx.hash, tx.nonce);
  }

  const confirmations = opts.confirmations ?? 1;
  const receipt = await tx.wait(confirmations);
  if (!receipt || receipt.status === 0) {
    throw new V3RelayerError(
      "TRANSACTION_REVERTED",
      `Transaction reverted on-chain (txHash: ${tx.hash})`,
      500,
      "unknown"
    );
  }

  return {
    txHash: tx.hash,
    blockNumber: receipt.blockNumber,
    nonce: tx.nonce,
    receipt,
    lowBalanceWarning: balanceStatus.lowWarning,
  };
}
