import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { getAppEnv, isLive } from "@/lib/env";
import {
  checkRateLimitAsync,
  getClientIp,
  getRateLimitHeaders,
  isUpstashConfigured,
  isValidEthAddress,
} from "@/lib/rateLimit";
import {
  resolveTenantFromHeadersAsync,
  isVendorAllowedForTenant,
  type TenantRecord,
} from "@/lib/tenantAuth";
import { getReadonlyProvider } from "@/lib/rpc";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { parseSscc18 } from "@/lib/gs1";
import { computeSerialHash } from "@/lib/serial";
import { hashClientIp } from "@/lib/db";
import {
  getChainId,
  getForwarderAddress,
  getV3ContractAddress,
} from "./contractConfig";
import {
  DurableStoreUnavailable,
  getOperationByIdempotencyKey,
  getV3Box,
  getV3BoxBySscc,
  getV3Pool,
  markOperationFailed,
  markOperationMined,
  markOperationSubmitted,
  normalizeAddress,
  normalizeBoxId,
  reconcileExpiredOperations,
  releasePendingOperation,
  rollbackBoxAddUnits,
  updateSubmittingReceiveSessionByBox,
  type V3BoxRecord,
  type V3OperationType,
  type V3ReservationOutcome,
} from "./db";
import {
  decodeV3Error,
  getRelayerWallet,
  getV3ForwarderContract,
  hasV3Role,
  submitV3Transaction,
  v3Interface,
  V3RelayerError,
  type ForwardRequestInput,
} from "./pharmaTreeV3";
import {
  signForwardRequestWithVault,
  SignerVaultError,
} from "./signerVault";
import { parseV3Log, type ParsedV3EventInput } from "./indexer";

export const BYTES32_HEX_RE = /^0x[0-9a-f]{64}$/;
export const MAX_UINT128 = (BigInt(1) << BigInt(128)) - BigInt(1);

export function isProductionDeploymentEnv(): boolean {
  const appEnv = getAppEnv();
  return (
    process.env.VERCEL_ENV === "production" ||
    (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview") ||
    appEnv === "production" ||
    appEnv === "staging" ||
    isLive
  );
}

export function normalizeHexBytes32(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase();
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  if (!BYTES32_HEX_RE.test(prefixed)) return null;
  if (prefixed === ethers.ZeroHash) return null;
  return prefixed;
}

export function resolveUnitHashInput(input: {
  unitHash?: unknown;
  gtin?: unknown;
  lot?: unknown;
  serial?: unknown;
}): string | null {
  if (typeof input.unitHash === "string" && input.unitHash.trim().length > 0) {
    return normalizeHexBytes32(input.unitHash);
  }
  const gtin = typeof input.gtin === "string" ? input.gtin.trim() : "";
  const lot = typeof input.lot === "string" ? input.lot.trim() : "";
  const serial = typeof input.serial === "string" ? input.serial.trim() : "";
  if (gtin && lot && serial) {
    return computeSerialHash(gtin, lot, serial).toLowerCase();
  }
  return null;
}

export function parseBoxIdStrict(raw: string): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  try {
    let val: bigint;
    if (/^\d+$/.test(trimmed)) {
      val = BigInt(trimmed);
    } else if (/^0x[0-9a-fA-F]{1,32}$/.test(trimmed)) {
      val = BigInt(trimmed);
    } else {
      return null;
    }
    if (val <= BigInt(0) || val > MAX_UINT128) return null;
    return val.toString();
  } catch {
    return null;
  }
}

export async function resolveBoxIdentifier(
  rawIdentifier: string,
  chainId: number,
  contractAddress: string
): Promise<{ boxId: string; sscc: string | null; boxRecord: V3BoxRecord | null } | null> {
  const trimmed = String(rawIdentifier || "").trim();
  if (!trimmed) return null;

  const parsedSscc = parseSscc18(trimmed);
  if (parsedSscc) {
    const boxRecord = await getV3BoxBySscc(chainId, contractAddress, parsedSscc.sscc);
    if (!boxRecord) return null;
    return {
      boxId: normalizeBoxId(boxRecord.boxId),
      sscc: parsedSscc.sscc,
      boxRecord,
    };
  }

  const parsedId = parseBoxIdStrict(trimmed);
  if (!parsedId) return null;

  let boxRecord: V3BoxRecord | null = null;
  try {
    boxRecord = await getV3Box(chainId, contractAddress, parsedId);
  } catch (err) {
    if (err instanceof DurableStoreUnavailable) throw err;
  }

  return {
    boxId: parsedId,
    sscc: boxRecord?.sscc ?? null,
    boxRecord,
  };
}

export function getV3RuntimeConfig(): {
  chainId: number;
  contractAddress: string;
  forwarderAddress: string;
} {
  return {
    chainId: getChainId(),
    contractAddress: normalizeAddress(getV3ContractAddress()),
    forwarderAddress: normalizeAddress(getForwarderAddress()),
  };
}

export function v3NotExecutedResponse(
  error: string,
  message: string,
  status: number,
  headers: Record<string, string> = {},
  extra: Record<string, unknown> = {}
): NextResponse {
  return NextResponse.json(
    {
      success: false,
      error,
      outcome: "not_executed",
      message,
      ...extra,
    },
    { status, headers }
  );
}

export interface V3GuardContext {
  tenant: TenantRecord;
  rateHeaders: Record<string, string>;
  clientIp: string;
  chainId: number;
  contractAddress: string;
  forwarderAddress: string;
  provider: ethers.Provider;
}

/**
 * Steps 1-3 of SPEC.md §6.2:
 *  (1) Production Upstash guard -> 503
 *  (2) IP + Tenant sliding-window rate limits (failClosed: true) -> 503 / 429
 *  (3) Tenant Authentication (resolveTenantFromHeadersAsync) -> 401
 */
export async function guardV3Request(
  req: NextRequest,
  opts: {
    prefix: string;
    ipLimit?: number;
    tenantLimit?: number;
    requireContractConfigured?: boolean;
  }
): Promise<{ ok: true; ctx: V3GuardContext } | { ok: false; response: NextResponse }> {
  // 1. Production Upstash guard
  if (isProductionDeploymentEnv() && !isUpstashConfigured()) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "SPONSORED_TX_DISABLED",
        "Production deployment requires Upstash Redis configuration (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).",
        503
      ),
    };
  }

  // 2a. IP Rate Limit (failClosed: true)
  const ipRateLimit = await checkRateLimitAsync(req, {
    limit: opts.ipLimit ?? 30,
    windowMs: 60_000,
    prefix: `${opts.prefix}-ip`,
    failClosed: true,
  });
  const rateHeaders: Record<string, string> = getRateLimitHeaders(ipRateLimit);

  if (ipRateLimit.redisError) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "RATE_LIMIT_SERVICE_UNAVAILABLE",
        "Rate limiting service is temporarily unavailable. Transaction refused (fail-closed).",
        503,
        rateHeaders
      ),
    };
  }

  if (!ipRateLimit.allowed) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "RATE_LIMITED",
        "Request rate limit exceeded. Please pause briefly before retrying.",
        429,
        rateHeaders
      ),
    };
  }

  // 3. Tenant Authentication (Fail-Closed)
  let tenantResolution;
  try {
    tenantResolution = await resolveTenantFromHeadersAsync(req.headers);
  } catch (err: any) {
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return {
        ok: false,
        response: v3NotExecutedResponse(
          "STORE_UNAVAILABLE",
          "Durable store is unavailable to verify tenant credentials.",
          503,
          rateHeaders
        ),
      };
    }
    throw err;
  }

  if (!tenantResolution.authenticated || !tenantResolution.tenant) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        tenantResolution.error || "UNAUTHORIZED",
        tenantResolution.message ||
          "Valid X-Tenant-Key or Authorization Bearer token is required.",
        401,
        rateHeaders
      ),
    };
  }

  const tenant = tenantResolution.tenant;
  rateHeaders["X-Tenant-ID"] = tenant.id;
  rateHeaders["X-Tenant-Tier"] = tenant.tier;

  // 2b. Tenant Rate Limit (failClosed: true)
  const tenantRateLimit = await checkRateLimitAsync(req, {
    limit: opts.tenantLimit ?? 120,
    windowMs: 60_000,
    prefix: `${opts.prefix}-tenant`,
    customKey: tenant.id,
    failClosed: true,
  });

  if (tenantRateLimit.redisError) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "RATE_LIMIT_SERVICE_UNAVAILABLE",
        "Tenant rate limiting service is temporarily unavailable. Transaction refused (fail-closed).",
        503,
        rateHeaders
      ),
    };
  }

  if (!tenantRateLimit.allowed) {
    const tenantHeaders = getRateLimitHeaders(tenantRateLimit);
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "TENANT_RATE_LIMITED",
        `Tenant '${tenant.name}' rate limit exceeded. Please pause briefly.`,
        429,
        { ...rateHeaders, ...tenantHeaders }
      ),
    };
  }

  const { chainId, contractAddress, forwarderAddress } = getV3RuntimeConfig();
  if (opts.requireContractConfigured !== false && (!contractAddress || !ethers.isAddress(contractAddress))) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "V3_CONTRACT_NOT_CONFIGURED",
        "PharmaTreeV3 contract address is not configured.",
        503,
        rateHeaders
      ),
    };
  }

  return {
    ok: true,
    ctx: {
      tenant,
      rateHeaders,
      clientIp: getClientIp(req),
      chainId,
      contractAddress,
      forwarderAddress,
      provider: getReadonlyProvider(),
    },
  };
}

/**
 * Step 4 of SPEC.md §6.2:
 *  Verify actorAddress is valid, in tenant.allowedVendors, and holds at least one required on-chain role.
 */
export async function guardActorRole(
  ctx: V3GuardContext,
  actorAddress: string | undefined | null,
  requiredRoles: string[]
): Promise<{ ok: true; actor: string } | { ok: false; response: NextResponse }> {
  if (!actorAddress || !isValidEthAddress(actorAddress)) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "INVALID_ACTOR_ADDRESS",
        "A valid Ethereum actorAddress (or vendorAddress / forwardRequest.from) is required.",
        400,
        ctx.rateHeaders
      ),
    };
  }

  const actor = normalizeAddress(actorAddress);
  if (!isVendorAllowedForTenant(ctx.tenant, actor)) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "UNAUTHORIZED_TENANT_VENDOR",
        `Address ${actor} is not permitted for tenant '${ctx.tenant.name}'.`,
        403,
        ctx.rateHeaders
      ),
    };
  }

  try {
    let authorized = false;
    for (const role of requiredRoles) {
      if (await hasV3Role(role, actor, ctx.contractAddress, ctx.provider)) {
        authorized = true;
        break;
      }
    }
    if (!authorized) {
      return {
        ok: false,
        response: v3NotExecutedResponse(
          "UNAUTHORIZED_ROLE",
          `Address ${actor} does not hold the required on-chain PharmaTreeV3 role.`,
          403,
          ctx.rateHeaders
        ),
      };
    }
  } catch (rpcErr) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "RPC_FAILOVER_BUSY",
        sanitizeErrorMessage(rpcErr, "Failed to verify on-chain role permissions."),
        502,
        ctx.rateHeaders
      ),
    };
  }

  return { ok: true, actor };
}

export function extractScopedIdempotencyKey(
  req: NextRequest,
  tenantId: string,
  rateHeaders: Record<string, string> = {}
): { ok: true; rawKey: string; scopedKey: string } | { ok: false; response: NextResponse } {
  const raw =
    req.headers.get("idempotency-key") || req.headers.get("x-idempotency-key");
  const trimmed = raw ? raw.trim() : "";
  if (!trimmed) {
    return {
      ok: false,
      response: v3NotExecutedResponse(
        "MISSING_IDEMPOTENCY_KEY",
        "An Idempotency-Key or X-Idempotency-Key header is required for state-changing operations.",
        400,
        rateHeaders
      ),
    };
  }
  const combined = `${tenantId}:${trimmed}`;
  const scopedKey =
    combined.length <= 160
      ? combined
      : `${tenantId}:${crypto.createHash("sha256").update(combined).digest("hex")}`;
  return { ok: true, rawKey: trimmed, scopedKey };
}

export function handleReservationOutcome(
  reservation: V3ReservationOutcome,
  rateHeaders: Record<string, string>,
  conflictErrorCode = "OPERATION_IN_PROGRESS"
): { acquired: true } | { acquired: false; response: NextResponse } {
  if (reservation.outcome === "ACQUIRED") {
    return { acquired: true };
  }

  if (reservation.outcome === "IDEMPOTENCY_MISMATCH") {
    return {
      acquired: false,
      response: v3NotExecutedResponse(
        "IDEMPOTENCY_KEY_PAYLOAD_MISMATCH",
        reservation.message,
        422,
        rateHeaders
      ),
    };
  }

  if (reservation.outcome === "IN_FLIGHT_CONFLICT") {
    return {
      acquired: false,
      response: NextResponse.json(
        {
          success: false,
          error: conflictErrorCode,
          ...(!reservation.isSameKey ? { outcome: "not_executed" as const } : {}),
          ...(reservation.reason ? { reason: reservation.reason } : {}),
          message: reservation.message,
          retryAfterSeconds: 2,
        },
        {
          status: 409,
          headers: { ...rateHeaders, "Retry-After": "2" },
        }
      ),
    };
  }

  // REPLAY
  const existing = reservation.existingRecord;
  if (existing.status === "MINED" && existing.responsePayload) {
    return {
      acquired: false,
      response: NextResponse.json(existing.responsePayload, {
        status: 200,
        headers: {
          ...rateHeaders,
          "X-Idempotency-Replay": "true",
        },
      }),
    };
  }

  return {
    acquired: false,
    response: NextResponse.json(
      {
        success: false,
        error: "TRANSACTION_IN_PROGRESS",
        txHash: existing.txHash,
        idempotencyKey: existing.idempotencyKey,
        message:
          "An operation with this Idempotency-Key is currently in progress or awaiting confirmation.",
      },
      {
        status: 409,
        headers: { ...rateHeaders, "Retry-After": "2" },
      }
    ),
  };
}

export function resolveForwardRequestInput(raw: unknown): ForwardRequestInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.from !== "string" ||
    typeof obj.to !== "string" ||
    typeof obj.data !== "string" ||
    typeof obj.signature !== "string" ||
    obj.gas === undefined ||
    obj.deadline === undefined
  ) {
    return null;
  }
  return {
    from: obj.from,
    to: obj.to,
    value: (obj.value as any) ?? 0,
    gas: obj.gas as any,
    nonce: obj.nonce as any,
    deadline: Number(obj.deadline),
    data: obj.data,
    signature: obj.signature,
  };
}

export function extractParsedV3Events(
  receipt: ethers.TransactionReceipt | { logs?: any[] } | null | undefined,
  chainId: number,
  contractAddress: string
): ParsedV3EventInput[] {
  if (!receipt || !Array.isArray(receipt.logs)) return [];
  const normContract = normalizeAddress(contractAddress);
  const results: ParsedV3EventInput[] = [];
  for (const log of receipt.logs) {
    if (log.address && normalizeAddress(log.address) !== normContract) continue;
    try {
      const parsed = parseV3Log(log, chainId, normContract);
      if (parsed) results.push(parsed);
    } catch {
      // ignore non-PharmaTreeV3 logs (e.g. Forwarder events)
    }
  }
  return results;
}

export async function safeReconcileV3(
  chainId: number,
  contractAddress: string,
  provider: ethers.Provider
): Promise<void> {
  try {
    let relayerAddress: string | undefined;
    try {
      relayerAddress = getRelayerWallet(provider).address;
    } catch {
      // relayer not configured; still expire unbroadcast PENDING leases
    }
    await reconcileExpiredOperations(
      chainId,
      contractAddress,
      relayerAddress,
      provider,
      getV3Pool()
    );
  } catch (err) {
    console.warn("[v3/apiGuard] Lazy reconciliation warning:", err);
  }
}

export interface ExecuteV3RouteTxParams {
  ctx: V3GuardContext;
  scopedKey: string;
  opType: V3OperationType;
  targetId: string;
  actor: string;
  method: string;
  args: unknown[];
  expectedEvent: string;
  forwardRequest?: ForwardRequestInput | null;
  useManagedSigner?: boolean;
  signerGas?: bigint | number;
  forceDirect?: boolean;
  onBeforeRollback?: () => Promise<void>;
  onRollbacked?: (errorMessage: string) => Promise<void>;
  buildResponse: (info: {
    txHash: string;
    blockNumber: number;
    nonce: number;
    lowBalanceWarning: boolean;
    events: ParsedV3EventInput[];
    primaryEvent: ParsedV3EventInput;
  }) => Promise<Record<string, unknown>> | Record<string, unknown>;
}

/**
 * Executes a pre-reserved v3 transaction through Steps 6 & 7 of SPEC.md §6.2:
 *  - Validates forwardRequest / signs with managed signer vault / or checks direct mode
 *  - Checks relayer balance breaker (< 0.001 ETH -> 503 not_executed)
 *  - Runs staticCall / forwarder.verify (rolls back reservation/pre-claim on pre-broadcast failure)
 *  - Acquires withRelayerLock + records SUBMITTED in onSubmitted
 *  - Never confirms on timeout -> returns outcome: "unknown"
 */
export async function executeReservedV3Tx(
  params: ExecuteV3RouteTxParams
): Promise<NextResponse> {
  const { ctx, scopedKey, opType, targetId, actor, method, args, expectedEvent } = params;
  const pool = getV3Pool();
  let broadcastSubmitted = false;
  let submittedTxHash: string | null = null;

  const rollbackReservation = async (reason: string, markFailed = false) => {
    try {
      if (opType === "ADD_UNITS") {
        await rollbackBoxAddUnits(
          {
            idempotencyKey: scopedKey,
            chainId: ctx.chainId,
            contractAddress: ctx.contractAddress,
            errorMessage: markFailed ? reason : undefined,
          },
          pool
        );
      } else if (markFailed) {
        await markOperationFailed(scopedKey, reason, pool);
      } else {
        await releasePendingOperation(scopedKey, pool);
      }
      if (params.onRollbacked) {
        await params.onRollbacked(reason);
      }
    } catch (rbErr) {
      console.warn("[v3/apiGuard] Failed to rollback reservation:", rbErr);
    }
  };

  try {
    let txResult;
    const expectedSelector = v3Interface.getFunction(method)?.selector?.toLowerCase();

    if (params.forwardRequest) {
      const fwd = params.forwardRequest;
      if (normalizeAddress(fwd.from) !== actor) {
        await rollbackReservation("UNAUTHORIZED_FORWARD_SIGNER");
        return v3NotExecutedResponse(
          "UNAUTHORIZED_FORWARD_SIGNER",
          `ForwardRequest.from (${fwd.from}) does not match actor (${actor}).`,
          403,
          ctx.rateHeaders
        );
      }
      if (normalizeAddress(fwd.to) !== ctx.contractAddress) {
        await rollbackReservation("INVALID_FORWARD_TARGET");
        return v3NotExecutedResponse(
          "INVALID_FORWARD_TARGET",
          "ForwardRequest.to must target the configured PharmaTreeV3 contract.",
          400,
          ctx.rateHeaders
        );
      }
      if (expectedSelector && !String(fwd.data || "").toLowerCase().startsWith(expectedSelector)) {
        await rollbackReservation("INVALID_FORWARD_CALLDATA");
        return v3NotExecutedResponse(
          "INVALID_FORWARD_CALLDATA",
          `ForwardRequest calldata selector does not match ${method}.`,
          400,
          ctx.rateHeaders
        );
      }

      txResult = await submitV3Transaction({
        mode: "forward",
        forwardRequest: fwd,
        forwarderAddress: ctx.forwarderAddress,
        provider: ctx.provider,
        confirmations: 1,
        pool,
        onSubmitted: async (txHash, nonce) => {
          broadcastSubmitted = true;
          submittedTxHash = txHash;
          await markOperationSubmitted(scopedKey, txHash, nonce, pool);
        },
      });
    } else if (params.useManagedSigner) {
      const calldata = v3Interface.encodeFunctionData(method, args);
      const forwarder = getV3ForwarderContract(ctx.forwarderAddress, ctx.provider);
      const nonce = await forwarder.nonces(actor);
      const deadline = Math.floor(Date.now() / 1000) + 600;
      const gas = BigInt(params.signerGas ?? 450_000);

      const signed = await signForwardRequestWithVault(
        {
          tenantId: ctx.tenant.id,
          signerAddress: actor,
          chainId: ctx.chainId,
          forwarderAddress: ctx.forwarderAddress,
          opType,
          targetId,
          request: {
            from: actor,
            to: ctx.contractAddress,
            value: BigInt(0),
            gas,
            nonce,
            deadline,
            data: calldata,
          },
          clientIpHash: hashClientIp(ctx.clientIp),
        },
        pool
      );

      txResult = await submitV3Transaction({
        mode: "forward",
        forwardRequest: {
          from: actor,
          to: ctx.contractAddress,
          value: BigInt(0),
          gas,
          nonce,
          deadline,
          data: calldata,
          signature: signed.signature,
        },
        forwarderAddress: ctx.forwarderAddress,
        provider: ctx.provider,
        confirmations: 1,
        pool,
        onSubmitted: async (txHash, txNonce) => {
          broadcastSubmitted = true;
          submittedTxHash = txHash;
          await markOperationSubmitted(scopedKey, txHash, txNonce, pool);
        },
      });
    } else if (params.forceDirect) {
      txResult = await submitV3Transaction({
        mode: "direct",
        method,
        args,
        contractAddress: ctx.contractAddress,
        provider: ctx.provider,
        confirmations: 1,
        pool,
        onSubmitted: async (txHash, nonce) => {
          broadcastSubmitted = true;
          submittedTxHash = txHash;
          await markOperationSubmitted(scopedKey, txHash, nonce, pool);
        },
      });
    } else {
      const relayerWallet = getRelayerWallet(ctx.provider);
      if (normalizeAddress(relayerWallet.address) !== actor) {
        await rollbackReservation("CUSTODY_MISMATCH_REQUIRES_SIGNATURE");
        return v3NotExecutedResponse(
          "CUSTODY_MISMATCH_REQUIRES_SIGNATURE",
          "Actor differs from relayer; provide a signed EIP-712 forwardRequest or set useManagedSigner: true.",
          400,
          ctx.rateHeaders,
          { requiresClientSigning: true, actor }
        );
      }

      txResult = await submitV3Transaction({
        mode: "direct",
        method,
        args,
        contractAddress: ctx.contractAddress,
        provider: ctx.provider,
        relayerWallet,
        confirmations: 1,
        pool,
        onSubmitted: async (txHash, nonce) => {
          broadcastSubmitted = true;
          submittedTxHash = txHash;
          await markOperationSubmitted(scopedKey, txHash, nonce, pool);
        },
      });
    }

    broadcastSubmitted = true;
    submittedTxHash = submittedTxHash || txResult.txHash;

    if (txResult.lowBalanceWarning) {
      ctx.rateHeaders["X-Relayer-Gas-Low"] = "true";
    }

    const events = extractParsedV3Events(
      txResult.receipt,
      ctx.chainId,
      ctx.contractAddress
    );
    const primaryEvent = events.find((e) => e.eventName === expectedEvent);
    if (!primaryEvent) {
      const msg = `Transaction ${txResult.txHash} mined without expected ${expectedEvent} event.`;
      await rollbackReservation(msg, true);
      return NextResponse.json(
        {
          success: false,
          error: "MISSING_EXPECTED_EVENT",
          outcome: "unknown",
          txHash: txResult.txHash,
          idempotencyKey: scopedKey,
          message: msg,
        },
        { status: 500, headers: ctx.rateHeaders }
      );
    }

    const responsePayload = await params.buildResponse({
      txHash: txResult.txHash,
      blockNumber: txResult.blockNumber,
      nonce: txResult.nonce,
      lowBalanceWarning: txResult.lowBalanceWarning,
      events,
      primaryEvent,
    });

    await markOperationMined(scopedKey, txResult.txHash, responsePayload, pool);
    return NextResponse.json(responsePayload, { headers: ctx.rateHeaders });
  } catch (err: any) {
    if (err instanceof SignerVaultError) {
      await rollbackReservation(err.code);
      const status =
        err.code === "SIGNER_NOT_FOUND" || err.code === "SIGNER_REVOKED" || err.code === "SIGNER_FROM_MISMATCH"
          ? 403
          : err.code === "SIGNER_DAILY_LIMIT_EXCEEDED"
          ? 429
          : 503;
      return v3NotExecutedResponse(err.code, err.message, status, ctx.rateHeaders);
    }

    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      if (!broadcastSubmitted) {
        await rollbackReservation("STORE_UNAVAILABLE");
        return v3NotExecutedResponse(
          "STORE_UNAVAILABLE",
          err.message || "Durable store unavailable.",
          503,
          ctx.rateHeaders
        );
      }
      return NextResponse.json(
        {
          success: false,
          error: "STORE_UNAVAILABLE",
          outcome: "unknown",
          txHash: submittedTxHash,
          idempotencyKey: scopedKey,
          message: "Transaction was submitted, but durable store became unavailable while recording status.",
        },
        { status: 503, headers: ctx.rateHeaders }
      );
    }

    if (err instanceof V3RelayerError) {
      if (err.outcome === "not_executed" && !broadcastSubmitted) {
        await rollbackReservation(err.code);
        return v3NotExecutedResponse(
          err.code,
          err.message,
          err.httpStatus,
          ctx.rateHeaders,
          err.decodedError ? { decodedError: err.decodedError } : {}
        );
      }
      // Post-broadcast revert or unknown
      if (err.code === "TRANSACTION_REVERTED") {
        await rollbackReservation(err.message, true);
      }
      return NextResponse.json(
        {
          success: false,
          error: err.code,
          outcome: "unknown",
          txHash: submittedTxHash,
          idempotencyKey: scopedKey,
          message: sanitizeErrorMessage(err, "Transaction outcome is unknown; poll operation status."),
        },
        { status: err.httpStatus >= 400 ? err.httpStatus : 500, headers: ctx.rateHeaders }
      );
    }

    if (!broadcastSubmitted) {
      const decoded = decodeV3Error(err);
      await rollbackReservation(decoded?.message || "PRE_BROADCAST_ERROR");
      return v3NotExecutedResponse(
        "TRANSACTION_FAILED",
        sanitizeErrorMessage(err, "Failed to submit v3 transaction."),
        500,
        ctx.rateHeaders,
        decoded ? { decodedError: decoded } : {}
      );
    }

    // Broadcast already occurred (e.g. tx.wait timed out or network failed): NEVER confirm, return unknown
    return NextResponse.json(
      {
        success: false,
        error: "CONFIRMATION_UNKNOWN",
        outcome: "unknown",
        txHash: submittedTxHash,
        idempotencyKey: scopedKey,
        message: sanitizeErrorMessage(
          err,
          "Transaction broadcast succeeded, but confirmation timed out. Poll operation status."
        ),
      },
      { status: 504, headers: ctx.rateHeaders }
    );
  }
}

export async function parseSafeJsonBody(
  req: NextRequest
): Promise<Record<string, any> | null> {
  try {
    const parsed = await req.json();
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return parsed as Record<string, any>;
  } catch {
    return null;
  }
}

export const V3_OP_EXPECTED_EVENT: Record<V3OperationType, string> = {
  CREATE_BATCH: "BatchCreated",
  REGISTER_UNITS: "UnitsRegistered",
  CLOSE_BATCH: "BatchClosed",
  REOPEN_BATCH: "BatchReopened",
  CREATE_BOX: "BoxCreated",
  ADD_UNITS: "UnitsAdded",
  REMOVE_UNITS: "UnitsRemoved",
  SEAL: "BoxSealed",
  SHIP: "BoxShipped",
  CANCEL_SHIPMENT: "ShipmentCancelled",
  RECEIVE: "BoxReceived",
  SELL: "UnitSold",
  QUARANTINE: "UnitQuarantined",
  RELEASE_QUARANTINE: "UnitReleased",
  RECALL_BATCH: "BatchRecalled",
  PROPOSE_CLEAR_RECALL: "RecallClearProposed",
  CLEAR_RECALL: "BatchRecallCleared",
  CANCEL_CLEAR_RECALL: "RecallClearCancelled",
};

export async function resolveOperationStatusRequest(
  req: NextRequest,
  rawIdempotencyKey: string
): Promise<NextResponse> {
  const g = await guardV3Request(req, {
    prefix: "v3-operation-status",
    ipLimit: 120,
    tenantLimit: 360,
    requireContractConfigured: false,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const trimmed = decodeURIComponent(rawIdempotencyKey || "").trim();
  if (!trimmed) {
    return v3NotExecutedResponse(
      "MISSING_IDEMPOTENCY_KEY",
      "idempotencyKey is required.",
      400,
      ctx.rateHeaders
    );
  }

  const pool = getV3Pool();

  try {
    const scopedCandidate = trimmed.startsWith(`${ctx.tenant.id}:`)
      ? trimmed
      : `${ctx.tenant.id}:${trimmed}`;

    let op = await getOperationByIdempotencyKey(scopedCandidate, pool);
    if (!op && scopedCandidate !== trimmed) {
      op = await getOperationByIdempotencyKey(trimmed, pool);
    }

    if (!op) {
      return NextResponse.json(
        {
          success: false,
          error: "OPERATION_NOT_FOUND",
          message: "No operation found for the specified idempotencyKey.",
        },
        { status: 404, headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (op.tenantId !== ctx.tenant.id) {
      return NextResponse.json(
        {
          success: false,
          error: "FORBIDDEN",
          message: "Operation belongs to a different tenant.",
        },
        { status: 403, headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (op.status === "MINED") {
      return NextResponse.json(
        {
          success: true,
          status: "MINED",
          outcome: "confirmed",
          idempotencyKey: op.idempotencyKey,
          opType: op.opType,
          targetId: op.targetId,
          txHash: op.txHash,
          result: op.responsePayload,
        },
        { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (op.status === "FAILED") {
      return NextResponse.json(
        {
          success: false,
          status: "FAILED",
          outcome: "failed",
          idempotencyKey: op.idempotencyKey,
          opType: op.opType,
          targetId: op.targetId,
          txHash: op.txHash,
          error: op.errorMessage || "OPERATION_FAILED",
          message: op.errorMessage || "Operation failed.",
        },
        { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    if (op.status === "SUBMITTED" && op.txHash) {
      try {
        const receipt = await ctx.provider.getTransactionReceipt(op.txHash);
        if (receipt) {
          const expectedEvent = V3_OP_EXPECTED_EVENT[op.opType];
          const events = extractParsedV3Events(
            receipt,
            op.chainId,
            op.contractAddress
          );
          const matchedEvent = expectedEvent
            ? events.find((e) => e.eventName === expectedEvent)
            : events[0];

          if (Number(receipt.status) === 1 && matchedEvent) {
            const payload = op.responsePayload || {
              success: true,
              txHash: op.txHash,
              blockNumber: receipt.blockNumber,
              opType: op.opType,
              targetId: op.targetId,
              event: matchedEvent.payload,
              idempotencyKey: op.idempotencyKey,
            };
            await markOperationMined(op.idempotencyKey, op.txHash, payload, pool);
            if (op.opType === "RECEIVE") {
              await updateSubmittingReceiveSessionByBox(
                {
                  chainId: op.chainId,
                  contractAddress: op.contractAddress,
                  tenantId: op.tenantId,
                  boxId: op.targetId,
                  status: "COMPLETED",
                  txHash: op.txHash,
                },
                pool
              );
            }
            return NextResponse.json(
              {
                success: true,
                status: "MINED",
                outcome: "confirmed",
                idempotencyKey: op.idempotencyKey,
                opType: op.opType,
                targetId: op.targetId,
                txHash: op.txHash,
                blockNumber: receipt.blockNumber,
                result: payload,
              },
              { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
            );
          }

          const failMsg =
            Number(receipt.status) === 0
              ? `Transaction reverted on-chain (txHash: ${op.txHash})`
              : `Transaction mined without expected ${expectedEvent} event`;
          await markOperationFailed(op.idempotencyKey, failMsg, pool);
          if (op.opType === "RECEIVE") {
            await updateSubmittingReceiveSessionByBox(
              {
                chainId: op.chainId,
                contractAddress: op.contractAddress,
                tenantId: op.tenantId,
                boxId: op.targetId,
                status: "OPEN",
              },
              pool
            );
          }
          return NextResponse.json(
            {
              success: false,
              status: "FAILED",
              outcome: "failed",
              idempotencyKey: op.idempotencyKey,
              opType: op.opType,
              targetId: op.targetId,
              txHash: op.txHash,
              error: "TX_REVERTED",
              message: failMsg,
            },
            { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
          );
        }
      } catch (rpcErr) {
        console.warn("[v3/operations] Receipt lookup warning:", rpcErr);
      }
    }

    return NextResponse.json(
      {
        success: false,
        status: op.status,
        outcome: op.txHash ? "unknown" : "pending",
        idempotencyKey: op.idempotencyKey,
        opType: op.opType,
        targetId: op.targetId,
        txHash: op.txHash,
        message:
          op.status === "SUBMITTED"
            ? "Transaction is submitted and awaiting block confirmation."
            : "Operation is pending submission.",
      },
      { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return v3NotExecutedResponse(
        "STORE_UNAVAILABLE",
        err.message || "Durable store unavailable.",
        503,
        ctx.rateHeaders
      );
    }
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to resolve operation status."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}
