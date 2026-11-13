import { NextResponse } from "next/server";

export type ErrorCategory =
  | "VERIFICATION"
  | "SALES"
  | "SEAL"
  | "AUTH"
  | "RATE_LIMIT"
  | "SYSTEM";

export interface ErrorDefinition {
  code: string;
  httpStatus: number;
  category: ErrorCategory;
  title: string;
  message: string;
  remediation: string;
  dispensable: boolean;
  retriable: boolean;
}

export const ERROR_CATALOG: Record<string, ErrorDefinition> = {
  // ==========================================
  // 1. On-Chain Verification & Tier Evaluation
  // ==========================================
  UNIT_NOT_FOUND: {
    code: "UNIT_NOT_FOUND",
    httpStatus: 404,
    category: "VERIFICATION",
    title: "Unit Not Found",
    message: "Unit details could not be retrieved for the specified identifier or serial number.",
    remediation: "Verify the barcode or DataMatrix QR code is clean and undamaged. Re-scan the packaging. If the unit was recently minted, allow 15 seconds for Sepolia block inclusion.",
    dispensable: false,
    retriable: true,
  },
  UNREGISTERED_ID: {
    code: "UNREGISTERED_ID",
    httpStatus: 404,
    category: "VERIFICATION",
    title: "Unregistered Identifier",
    message: "Unit identifier exceeds the total registered units recorded in the on-chain registry.",
    remediation: "COUNTERFEIT WARNING: Do not dispense. Quarantine the packaging immediately and file an incident report via the POS Kiosk.",
    dispensable: false,
    retriable: false,
  },
  UNREGISTERED_MANUFACTURER: {
    code: "UNREGISTERED_MANUFACTURER",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Invalid Genesis Manufacturer",
    message: "Unit record has a zero-address manufacturer. The genesis state is corrupt or fraudulent.",
    remediation: "Quarantine unit immediately. Contact the compliance department with the unit ID and contract address.",
    dispensable: false,
    retriable: false,
  },
  ALREADY_SOLD_REPLAY: {
    code: "ALREADY_SOLD_REPLAY",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Duplicate / Replay Scan",
    message: "This unit was already marked SOLD and dispensed on-chain. The QR code or packaging may be cloned or reused.",
    remediation: "CRITICAL ALERT: Do NOT dispense. Verify patient record. Check physical packaging for tampering or duplicate labels. File an incident report.",
    dispensable: false,
    retriable: false,
  },
  DISPENSED_PRESCRIPTION: {
    code: "DISPENSED_PRESCRIPTION",
    httpStatus: 200,
    category: "VERIFICATION",
    title: "Authentic Dispensed Prescription",
    message: "Authentic dispensed medication child unit attached to an active prescription.",
    remediation: "Informational scan. Prescription already dispensed to verified patient. Secondary dispensing prohibited.",
    dispensable: false,
    retriable: false,
  },
  REJECTED_TRANSIT: {
    code: "REJECTED_TRANSIT",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Transit Quarantine",
    message: "Unit was rejected during transit custody handshake and placed in quarantine isolation.",
    remediation: "Dispensing is locked on-chain. Hold the medication in quarantine isolation until an authorized QA auditor inspects and clears the unit with an evidence hash.",
    dispensable: false,
    retriable: false,
  },
  RECALLED: {
    code: "RECALLED",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Batch Recall Alert",
    message: "Unit belongs to a batch that has been officially recalled by the manufacturer or regulatory authority.",
    remediation: "HALT DISPENSING: Place stock in marked recall bin. Initiate reverse logistics return to the manufacturer or QA facility.",
    dispensable: false,
    retriable: false,
  },
  EXPIRED: {
    code: "EXPIRED",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Medication Expired",
    message: "Unit has passed its safe shelf-life expiration date recorded on-chain.",
    remediation: "DO NOT DISPENSE: Dispose of or return according to standard hazardous pharmaceutical waste protocols.",
    dispensable: false,
    retriable: false,
  },
  CUSTODY_DIVERSION: {
    code: "CUSTODY_DIVERSION",
    httpStatus: 403,
    category: "VERIFICATION",
    title: "Custody Diversion Detected",
    message: "On-chain owner does not match this pharmacy dispensary wallet.",
    remediation: "Verify that the wholesale custody transfer was accepted by this dispensary on-chain. If foreign stock, quarantine immediately to prevent supply chain diversion.",
    dispensable: false,
    retriable: true,
  },
  IN_TRANSIT_PENDING_ACCEPTANCE: {
    code: "IN_TRANSIT_PENDING_ACCEPTANCE",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Transfer Pending Acceptance",
    message: "Unit has been dispatched and is awaiting delivery acceptance by the designated recipient.",
    remediation: "Log in with the recipient dispensary wallet and accept the pending transfer on-chain before attempting to dispense.",
    dispensable: false,
    retriable: true,
  },
  NOT_ACTIVE: {
    code: "NOT_ACTIVE",
    httpStatus: 400,
    category: "VERIFICATION",
    title: "Unit Inactive",
    message: "Unit lifecycle status is not ACTIVE (0). Dispensing cannot proceed.",
    remediation: "Check unit status on the block explorer. Contact the distributor or inventory manager.",
    dispensable: false,
    retriable: false,
  },

  // ==========================================
  // 2. Physical Scratch Seal (Tier 5)
  // ==========================================
  SEAL_INVALID: {
    code: "SEAL_INVALID",
    httpStatus: 400,
    category: "SEAL",
    title: "Invalid Scratch Seal Code",
    message: "The scratch-off security secret code does not match the cryptographic HMAC on record.",
    remediation: "Check for typos in the Crockford Base32 characters (avoid confusing 1/I/L or 0/O). Re-enter carefully. Repeated failures will trigger a security cooldown.",
    dispensable: false,
    retriable: true,
  },
  SEAL_LOCKED: {
    code: "SEAL_LOCKED",
    httpStatus: 423,
    category: "SEAL",
    title: "Seal Verification Locked",
    message: "Excessive failed verification attempts. Exponential backoff cooldown active.",
    remediation: "Wait for the cooldown timer to expire, or request an authorized manufacturer/admin to execute an EIP-712 ResetSeal transaction.",
    dispensable: false,
    retriable: true,
  },
  SEAL_ALREADY_CONSUMED: {
    code: "SEAL_ALREADY_CONSUMED",
    httpStatus: 200,
    category: "SEAL",
    title: "Seal Already Verified",
    message: "The physical scratch seal was already authenticated and consumed on prior inspection.",
    remediation: "Confirm packaging integrity. If the seal was scratched by the patient in-store, this is normal.",
    dispensable: true,
    retriable: false,
  },
  SEAL_STORE_DEGRADED: {
    code: "SEAL_STORE_DEGRADED",
    httpStatus: 200,
    category: "SEAL",
    title: "Seal Store Degraded",
    message: "Durable database is temporarily unreachable for physical scratch seal verification. On-chain authenticity (Tiers 1-4) is fully verified.",
    remediation: "Dispensing is permitted based on verified on-chain authenticity. Scratch seal verification will resume once database connectivity is restored.",
    dispensable: true,
    retriable: true,
  },
  ALREADY_ISSUED: {
    code: "ALREADY_ISSUED",
    httpStatus: 409,
    category: "SEAL",
    title: "Seal Already Issued",
    message: "A cryptographic tamper seal has already been issued for this unit.",
    remediation: "Print the original packaging label or use the existing registered secret.",
    dispensable: false,
    retriable: false,
  },
  UNAUTHORIZED_MANUFACTURER: {
    code: "UNAUTHORIZED_MANUFACTURER",
    httpStatus: 403,
    category: "SEAL",
    title: "Unauthorized Manufacturer",
    message: "Only the verified on-chain manufacturer or current unit owner can issue or modify seals.",
    remediation: "Authenticate with the manufacturer or current owner Ethereum wallet.",
    dispensable: false,
    retriable: false,
  },
  SERIAL_HASH_MISMATCH: {
    code: "SERIAL_HASH_MISMATCH",
    httpStatus: 400,
    category: "SEAL",
    title: "Serial Hash Mismatch",
    message: "Requested serialHash does not match the unit's on-chain serialHash.",
    remediation: "Verify the GTIN, Lot, and Serial parameters match the original unit packaging.",
    dispensable: false,
    retriable: false,
  },
  EXPIRED_SIGNATURE: {
    code: "EXPIRED_SIGNATURE",
    httpStatus: 400,
    category: "SEAL",
    title: "Signature Expired",
    message: "The EIP-712 ResetSeal signature deadline has passed.",
    remediation: "Generate a new EIP-712 signature with an updated deadline timestamp (within 1 hour).",
    dispensable: false,
    retriable: true,
  },
  INVALID_DEADLINE: {
    code: "INVALID_DEADLINE",
    httpStatus: 400,
    category: "SEAL",
    title: "Invalid Signature Deadline",
    message: "Deadline is in the past or exceeds the maximum allowable signing window (1 hour).",
    remediation: "Set a valid uint48 deadline within 3600 seconds of current block timestamp.",
    dispensable: false,
    retriable: true,
  },
  INVALID_SIGNATURE: {
    code: "INVALID_SIGNATURE",
    httpStatus: 400,
    category: "SEAL",
    title: "Invalid Signature",
    message: "Cryptographic signature format is malformed or ECDSA recovery failed.",
    remediation: "Re-sign the EIP-712 typed data structure using an authorized Web3 wallet.",
    dispensable: false,
    retriable: true,
  },
  SIGNER_MISMATCH: {
    code: "SIGNER_MISMATCH",
    httpStatus: 403,
    category: "SEAL",
    title: "Signer Not Authorized",
    message: "Recovered signature signer is neither the unit manufacturer nor the contract administrator.",
    remediation: "Connect the manufacturer or contract admin account in MetaMask/wallet.",
    dispensable: false,
    retriable: false,
  },
  REPLAYED_SIGNATURE: {
    code: "REPLAYED_SIGNATURE",
    httpStatus: 409,
    category: "SEAL",
    title: "Nonce Already Used",
    message: "This administrative reset nonce has already been consumed.",
    remediation: "Generate a fresh random 32-byte nonce for the new reset request.",
    dispensable: false,
    retriable: true,
  },

  // ==========================================
  // 3. POS Sales & Relayer Execution
  // ==========================================
  SPONSORED_SALES_DISABLED: {
    code: "SPONSORED_SALES_DISABLED",
    httpStatus: 503,
    category: "SALES",
    title: "Gas Sponsorship Disabled",
    message: "Gasless meta-transaction relaying is currently disabled by administrator configuration.",
    remediation: "Execute transaction directly via vendor Web3 wallet or contact system administrator.",
    dispensable: false,
    retriable: false,
  },
  IDEMPOTENCY_KEY_PAYLOAD_MISMATCH: {
    code: "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
    httpStatus: 409,
    category: "SALES",
    title: "Idempotency Conflict",
    message: "The provided Idempotency-Key was previously used with a different transaction body.",
    remediation: "Generate a new UUID v4 Idempotency-Key header for this distinct dispensing transaction.",
    dispensable: false,
    retriable: false,
  },
  UNIT_SALE_IN_PROGRESS: {
    code: "UNIT_SALE_IN_PROGRESS",
    httpStatus: 409,
    category: "SALES",
    title: "Sale In Progress",
    message: "A concurrent dispensing transaction is already in-flight for this unit under a 90-second lease.",
    remediation: "Wait up to 90 seconds for the existing transaction to confirm or lease to expire before retrying.",
    dispensable: false,
    retriable: true,
  },
  TRANSACTION_IN_PROGRESS: {
    code: "TRANSACTION_IN_PROGRESS",
    httpStatus: 409,
    category: "SALES",
    title: "Transaction Mining",
    message: "Dispensing transaction has been submitted to the Sepolia mempool and is awaiting block inclusion.",
    remediation: "Poll status using the idempotency key or txHash. Do not broadcast a duplicate transaction.",
    dispensable: false,
    retriable: true,
  },
  UNAUTHORIZED_TENANT_VENDOR: {
    code: "UNAUTHORIZED_TENANT_VENDOR",
    httpStatus: 403,
    category: "SALES",
    title: "Vendor Address Disallowed",
    message: "The specified vendor wallet address is not permitted for this tenant account.",
    remediation: "Check tenant allowed_vendors configuration in the management portal.",
    dispensable: false,
    retriable: false,
  },
  EXCEEDS_QUANTITY: {
    code: "EXCEEDS_QUANTITY",
    httpStatus: 400,
    category: "SALES",
    title: "Exceeds Available Quantity",
    message: "Requested dispensing quantity exceeds remaining inventory for this unit.",
    remediation: "Adjust dispensing quantity to match or be less than unit.quantity.",
    dispensable: false,
    retriable: true,
  },
  INVALID_QUANTITY: {
    code: "INVALID_QUANTITY",
    httpStatus: 400,
    category: "SALES",
    title: "Invalid Quantity",
    message: "Dispensing quantity must be a positive integer greater than zero.",
    remediation: "Enter a valid quantity (>= 1).",
    dispensable: false,
    retriable: true,
  },
  INVALID_UNIT_ID: {
    code: "INVALID_UNIT_ID",
    httpStatus: 400,
    category: "SALES",
    title: "Invalid Unit ID",
    message: "Unit ID must be a safe positive integer.",
    remediation: "Re-scan barcode or provide a valid numeric unitId.",
    dispensable: false,
    retriable: true,
  },
  TENANT_DAILY_QUOTA_EXCEEDED: {
    code: "TENANT_DAILY_QUOTA_EXCEEDED",
    httpStatus: 429,
    category: "SALES",
    title: "Tenant Quota Exceeded",
    message: "Daily gas sponsorship transaction quota exhausted for your tenant subscription tier.",
    remediation: "Upgrade tenant subscription tier or execute transactions directly using vendor wallet gas.",
    dispensable: false,
    retriable: false,
  },
  VENDOR_DAILY_QUOTA_EXCEEDED: {
    code: "VENDOR_DAILY_QUOTA_EXCEEDED",
    httpStatus: 429,
    category: "SALES",
    title: "Vendor Quota Exceeded",
    message: "Daily gas sponsorship limit reached for this vendor wallet.",
    remediation: "Wait until 00:00 UTC quota reset, or execute sales via native vendor gas.",
    dispensable: false,
    retriable: false,
  },
  RELAYER_INSUFFICIENT_GAS: {
    code: "RELAYER_INSUFFICIENT_GAS",
    httpStatus: 503,
    category: "SALES",
    title: "Relayer Gas Starved",
    message: "The PharmaTree relayer wallet balance is below the minimum operational gas threshold.",
    remediation: "Deposit Sepolia ETH to the relayer wallet: 0x335684Cfb813f673fed3f2bb87BF2778D4E96A72.",
    dispensable: false,
    retriable: true,
  },
  UNAUTHORIZED_FORWARD_SIGNER: {
    code: "UNAUTHORIZED_FORWARD_SIGNER",
    httpStatus: 403,
    category: "SALES",
    title: "Forwarder Signer Mismatch",
    message: "Recovered EIP-2771 forwarder signature signer does not match the requested vendor.",
    remediation: "Sign the ForwardRequest using the private key corresponding to vendorAddress.",
    dispensable: false,
    retriable: false,
  },
  SIMULATION_REVERTED: {
    code: "SIMULATION_REVERTED",
    httpStatus: 400,
    category: "SALES",
    title: "Pre-Flight Simulation Reverted",
    message: "EVM eth_estimateGas / callStatic pre-flight simulation reverted on Sepolia.",
    remediation: "Verify that unit ownership, status, quantity, and signer roles satisfy on-chain invariants.",
    dispensable: false,
    retriable: false,
  },
  ON_CHAIN_REVERT: {
    code: "ON_CHAIN_REVERT",
    httpStatus: 500,
    category: "SALES",
    title: "Transaction Reverted On-Chain",
    message: "Dispensing transaction was mined on Sepolia but execution reverted.",
    remediation: "Inspect the transaction receipt on Sepolia Etherscan for the exact revert reason string.",
    dispensable: false,
    retriable: false,
  },

  // ==========================================
  // 4. Authentication, Rate Limiting & Infra
  // ==========================================
  UNAUTHORIZED_TENANT: {
    code: "UNAUTHORIZED_TENANT",
    httpStatus: 401,
    category: "AUTH",
    title: "Unauthorized Tenant",
    message: "Valid X-Tenant-Key header required to access this endpoint.",
    remediation: "Include a registered API key in the X-Tenant-Key request header.",
    dispensable: false,
    retriable: true,
  },
  RATE_LIMITED: {
    code: "RATE_LIMITED",
    httpStatus: 429,
    category: "RATE_LIMIT",
    title: "Rate Limit Exceeded",
    message: "Request threshold exceeded for your IP or tenant window.",
    remediation: "Inspect the Retry-After header and delay subsequent requests.",
    dispensable: false,
    retriable: true,
  },
  RATE_LIMIT_SERVICE_UNAVAILABLE: {
    code: "RATE_LIMIT_SERVICE_UNAVAILABLE",
    httpStatus: 503,
    category: "RATE_LIMIT",
    title: "Rate Limiter Offline",
    message: "Upstash Redis sliding-window service is unreachable.",
    remediation: "Check Upstash Redis cluster status. In staging/dev, fallback memory limits apply automatically.",
    dispensable: false,
    retriable: true,
  },
  STORE_UNAVAILABLE: {
    code: "STORE_UNAVAILABLE",
    httpStatus: 503,
    category: "SYSTEM",
    title: "Durable Store Unavailable",
    message: "Durable PostgreSQL backing store is unreachable during a state-mutating operation (sale lease/quota reservation).",
    remediation: "Verify Neon Postgres cluster status and DATABASE_URL connection pooling.",
    dispensable: false,
    retriable: true,
  },
  RPC_FAILOVER_BUSY: {
    code: "RPC_FAILOVER_BUSY",
    httpStatus: 502,
    category: "SYSTEM",
    title: "Blockchain RPC Timeout",
    message: "Failed to communicate with Sepolia Ethereum RPC nodes after failover attempts.",
    remediation: "Verify internet connectivity and Alchemy / Infura / Public Sepolia RPC endpoints. Retry in 5 seconds.",
    dispensable: false,
    retriable: true,
  },
  INTERNAL_ERROR: {
    code: "INTERNAL_ERROR",
    httpStatus: 500,
    category: "SYSTEM",
    title: "Internal Server Error",
    message: "An unexpected server error occurred while processing the request.",
    remediation: "Inspect server logs for stack trace. Contact technical support if error persists.",
    dispensable: false,
    retriable: true,
  },
};

/**
 * Retrieves the error definition from the catalog with a safe fallback.
 */
export function getErrorDefinition(code: string): ErrorDefinition {
  const norm = (code || "").trim().toUpperCase();
  if (ERROR_CATALOG[norm]) {
    return ERROR_CATALOG[norm];
  }
  return {
    code: norm || "UNKNOWN_ERROR",
    httpStatus: 500,
    category: "SYSTEM",
    title: "Unknown Error",
    message: "An unrecognized error occurred.",
    remediation: "Review transaction parameters and system logs.",
    dispensable: false,
    retriable: false,
  };
}

/**
 * Creates a standardized JSON NextResponse for an error code with optional overrides.
 */
export function createErrorResponse(
  code: string,
  overrides?: {
    message?: string;
    remediation?: string;
    details?: any;
    headers?: HeadersInit;
  }
): NextResponse {
  const def = getErrorDefinition(code);
  const body = {
    success: false,
    authentic: false,
    error: def.code,
    category: def.category,
    title: def.title,
    message: overrides?.message || def.message,
    remediation: overrides?.remediation || def.remediation,
    dispensable: def.dispensable,
    retriable: def.retriable,
    ...(overrides?.details ? { details: overrides.details } : {}),
  };

  return NextResponse.json(body, {
    status: def.httpStatus,
    headers: overrides?.headers,
  });
}

/**
 * Maps a tier evaluation failure reason to its catalog definition.
 */
export function mapTierFailureToError(
  tierFailed: number | null,
  reason: string | null
): ErrorDefinition {
  if (reason && ERROR_CATALOG[reason]) {
    return ERROR_CATALOG[reason];
  }
  if (tierFailed === 1) return ERROR_CATALOG.UNIT_NOT_FOUND;
  if (tierFailed === 2) return ERROR_CATALOG.ALREADY_SOLD_REPLAY;
  if (tierFailed === 3) return ERROR_CATALOG.CUSTODY_DIVERSION;
  if (tierFailed === 4) return ERROR_CATALOG.RECALLED;
  if (tierFailed === 5) return ERROR_CATALOG.SEAL_INVALID;
  return getErrorDefinition("INTERNAL_ERROR");
}

/**
 * Checks if an error is retriable without changing inputs.
 */
export function isRetriableError(code: string): boolean {
  return getErrorDefinition(code).retriable;
}
