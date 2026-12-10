import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { upsertSealRecord, getSealRecord } from "@/lib/db";
import { generateCrockfordSecret, computeSealVerifier } from "@/lib/sealVerifier";
import { resolveTenantFromHeadersAsync, isVendorAllowedForTenant, consumeResetNonce } from "@/lib/tenantAuth";
import { checkRateLimitAsync, getRateLimitHeaders, isUpstashConfigured } from "@/lib/rateLimit";
import { isLive } from "@/lib/env";
import { isV3Enabled } from "@/lib/v3/contractConfig";
import { getPharmaTreeContract } from "@/lib/pharmaTree";
import { readonlyProvider } from "@/lib/rpc";
import { computeSerialHash } from "@/lib/serial";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (isV3Enabled()) {
    const isProductionDeployment =
      process.env.VERCEL_ENV === "production" ||
      (process.env.NODE_ENV === "production" && process.env.VERCEL_ENV !== "preview") ||
      isLive;

    if (isProductionDeployment && !isUpstashConfigured()) {
      return NextResponse.json(
        {
          success: false,
          error: "SPONSORED_TX_DISABLED",
          outcome: "not_executed",
          message:
            "Production deployment requires Upstash Redis configuration (UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN).",
        },
        { status: 503 }
      );
    }

    const rl = await checkRateLimitAsync(req, {
      limit: 10,
      windowMs: 60_000,
      prefix: "issue-seal",
      failClosed: true,
    });
    const rateHeaders = getRateLimitHeaders(rl);

    if (rl.redisError) {
      return NextResponse.json(
        {
          success: false,
          error: "RATE_LIMIT_SERVICE_UNAVAILABLE",
          outcome: "not_executed",
          message: "Rate limiting service is temporarily unavailable. Transaction refused (fail-closed).",
        },
        { status: 503, headers: rateHeaders }
      );
    }

    if (!rl.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: "RATE_LIMITED",
          outcome: "not_executed",
          message: "Rate limit exceeded for seal issuance.",
        },
        { status: 429, headers: rateHeaders }
      );
    }

    const auth = await resolveTenantFromHeadersAsync(req.headers);
    if (!auth.authenticated || !auth.tenant) {
      return NextResponse.json(
        {
          success: false,
          error: auth.error || "UNAUTHORIZED",
          outcome: "not_executed",
          message: auth.message || "Tenant authentication required",
        },
        { status: 401, headers: rateHeaders }
      );
    }

    return NextResponse.json(
      {
        success: false,
        error: "V2_READ_ONLY",
        outcome: "not_executed",
        message: "PharmaTree v2 seal issuance is read-only under CONTRACT_VERSION=v3. Use /api/v3/units/issue-seal.",
      },
      { status: 410, headers: rateHeaders }
    );
  }

  // 1. Rate limit: 10 mint-seal issuances per minute per IP
  const rl = await checkRateLimitAsync(req, { limit: 10, windowMs: 60_000, prefix: "issue-seal" });
  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: "RATE_LIMITED", message: "Rate limit exceeded for seal issuance." },
      { status: 429, headers: getRateLimitHeaders(rl) }
    );
  }

  // 2. Tenant Auth
  const auth = await resolveTenantFromHeadersAsync(req.headers);
  if (!auth.authenticated || !auth.tenant) {
    return NextResponse.json(
      { success: false, error: auth.error || "UNAUTHORIZED", message: auth.message || "Tenant authentication required" },
      { status: 401 }
    );
  }

  // 3. Body validation
  const body = await req.json().catch(() => null);
  const {
    unitId,
    serialHash,
    chainId,
    contractAddress,
    callerAddress,
    signature,
    nonce,
    deadline,
    gtin,
    lot,
    serial,
    rawSerial,
  } = body ?? {};

  const cleanUnitId = unitId !== undefined && unitId !== null ? String(unitId).trim() : "";
  if (!/^\d+$/.test(cleanUnitId) || BigInt(cleanUnitId) <= BigInt(0)) {
    return NextResponse.json(
      { success: false, error: "INVALID_UNIT_ID", message: "unitId must be a positive integer" },
      { status: 400 }
    );
  }

  const providedSerial =
    serial !== undefined && serial !== null
      ? String(serial).trim()
      : rawSerial !== undefined && rawSerial !== null
      ? String(rawSerial).trim()
      : "";

  let resolvedSerialHash = typeof serialHash === "string" ? serialHash.trim().toLowerCase() : "";

  // If serialHash was omitted but preimage is provided, derive normalizedRequestedHash
  if (!resolvedSerialHash && gtin && lot && providedSerial) {
    resolvedSerialHash = computeSerialHash(String(gtin), String(lot), providedSerial).toLowerCase();
  }

  const normalizedRequestedHash = resolvedSerialHash.startsWith("0x")
    ? resolvedSerialHash
    : (resolvedSerialHash ? `0x${resolvedSerialHash}` : "");

  if (!/^0x[0-9a-f]{64}$/.test(normalizedRequestedHash)) {
    return NextResponse.json(
      { success: false, error: "INVALID_SERIAL_HASH", message: "serialHash must be a 32-byte hex string (0x...)" },
      { status: 400 }
    );
  }

  // If preimage (gtin, lot, serial/rawSerial) is provided, validate computeSerialHash matches normalizedRequestedHash
  if (gtin && lot && providedSerial) {
    const computedPt1 = computeSerialHash(String(gtin), String(lot), providedSerial).toLowerCase();
    if (computedPt1 !== normalizedRequestedHash.toLowerCase()) {
      return NextResponse.json(
        {
          success: false,
          error: "PT1_HASH_MISMATCH",
          message: "Provided serialHash does not match computed PT1 domain hash from GTIN, lot, and serial.",
        },
        { status: 400 }
      );
    }
  }

  const rawSig = typeof signature === "string" ? signature.trim() : "";
  const rawNonce = typeof nonce === "string" ? nonce.trim() : "";
  const numDeadline = typeof deadline === "number" ? deadline : (deadline ? Number(deadline) : 0);

  if (!rawSig || !rawNonce || !numDeadline || isNaN(numDeadline)) {
    return NextResponse.json(
      {
        success: false,
        error: "INVALID_PARAMETERS",
        message: "unitId, serialHash, EIP-712 signature, bytes32 nonce, and deadline are required.",
      },
      { status: 400 }
    );
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec > numDeadline) {
    return NextResponse.json(
      {
        success: false,
        error: "EXPIRED_SIGNATURE",
        message: "Seal issuance signature deadline has expired. Please sign a fresh challenge.",
      },
      { status: 401 }
    );
  }
  if (numDeadline - nowSec > 10 * 60) {
    return NextResponse.json(
      {
        success: false,
        error: "INVALID_DEADLINE",
        message: "Signature deadline cannot exceed 10 minutes from creation.",
      },
      { status: 400 }
    );
  }

  const cleanNonce = rawNonce.startsWith("0x") && rawNonce.length === 66
    ? rawNonce.toLowerCase()
    : ethers.keccak256(ethers.toUtf8Bytes(rawNonce)).toLowerCase();

  const effectiveChainId = chainId !== undefined && chainId !== null
    ? Number(chainId)
    : Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const effectiveContract = (contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc").toLowerCase().trim();
  if (!ethers.isAddress(effectiveContract)) {
    return NextResponse.json(
      { success: false, error: "INVALID_CONTRACT_ADDRESS", message: "contractAddress must be a valid Ethereum address" },
      { status: 400 }
    );
  }

  // 4. On-chain unit existence and status check
  const contract = getPharmaTreeContract(effectiveContract, readonlyProvider);
  let unitData: any;
  try {
    unitData = await contract.getUnitDetails(BigInt(cleanUnitId));
  } catch (rpcErr: any) {
    const errMsg = String(rpcErr?.message || rpcErr?.shortMessage || "");
    if (errMsg.includes("Unit does not exist") || errMsg.includes("revert")) {
      return NextResponse.json(
        { success: false, error: "UNIT_NOT_FOUND", message: `Unit #${cleanUnitId} does not exist on-chain.` },
        { status: 404 }
      );
    }
    return NextResponse.json(
      { success: false, error: "RPC_UNAVAILABLE", message: "Sepolia RPC query failed while reading on-chain unit details." },
      { status: 503 }
    );
  }

  const isZeroAddr = (a: any) => !a || a === ethers.ZeroAddress || a === "0x0000000000000000000000000000000000000000";
  if (!unitData || (isZeroAddr(unitData.manufacturer) && isZeroAddr(unitData.currentOwner))) {
    return NextResponse.json(
      { success: false, error: "UNIT_NOT_FOUND", message: `Unit #${cleanUnitId} is not initialized on contract.` },
      { status: 404 }
    );
  }

  // Lifecycle status gating
  const unitStatus = Number(unitData.status ?? 0);
  if (unitStatus === 2) {
    return NextResponse.json(
      { success: false, error: "ALREADY_SOLD", message: "Cannot issue seal: unit was already dispensed/sold on-chain." },
      { status: 400 }
    );
  }
  if (unitStatus === 3) {
    return NextResponse.json(
      { success: false, error: "REJECTED_QUARANTINE", message: "Cannot issue seal: unit is quarantined." },
      { status: 400 }
    );
  }

  // Serial hash validation
  const onChainSerialHash = String(unitData.serialHash || "").toLowerCase();
  if (!onChainSerialHash || onChainSerialHash === ethers.ZeroHash) {
    return NextResponse.json(
      { success: false, error: "UNIT_HAS_NO_SERIAL", message: "Unit registered without serial hash." },
      { status: 400 }
    );
  }
  if (onChainSerialHash !== normalizedRequestedHash) {
    return NextResponse.json(
      { success: false, error: "SERIAL_HASH_MISMATCH", message: "Requested serialHash does not match on-chain registered serialHash for unit." },
      { status: 400 }
    );
  }

  // EIP-712 IssueSeal signature verification (Manufacturer-only)
  const domain = {
    name: "PharmaTree",
    version: "2",
    chainId: effectiveChainId,
    verifyingContract: effectiveContract,
  };
  const types = {
    IssueSeal: [
      { name: "unitId", type: "uint256" },
      { name: "serialHash", type: "bytes32" },
      { name: "nonce", type: "bytes32" },
      { name: "deadline", type: "uint256" },
    ],
  };
  const value = {
    unitId: cleanUnitId,
    serialHash: normalizedRequestedHash,
    nonce: cleanNonce,
    deadline: numDeadline,
  };

  let recovered = "";
  try {
    recovered = ethers.verifyTypedData(domain, types, value, rawSig).toLowerCase();
  } catch {
    return NextResponse.json(
      {
        success: false,
        error: "INVALID_SIGNATURE",
        message: "EIP-712 IssueSeal signature verification failed. Domain, types, or parameters mismatch.",
      },
      { status: 400 }
    );
  }

  if (!recovered || recovered === ethers.ZeroAddress.toLowerCase()) {
    return NextResponse.json(
      { success: false, error: "INVALID_SIGNATURE", message: "Recovered signer is null or zero address." },
      { status: 400 }
    );
  }

  // Caller authorization: STRICTLY unit manufacturer only
  const unitManufacturer = String(unitData.manufacturer || "").toLowerCase();
  if (recovered !== unitManufacturer) {
    return NextResponse.json(
      {
        success: false,
        error: "FORBIDDEN",
        message: "Only the genesis unit manufacturer can authorize seal issuance. Distributors, current owners, or third parties cannot obtain scratch secrets.",
      },
      { status: 403 }
    );
  }

  if (callerAddress && String(callerAddress).trim().toLowerCase() !== recovered) {
    return NextResponse.json(
      {
        success: false,
        error: "SIGNER_MISMATCH",
        message: `Recovered signer (${recovered}) does not match declared caller address (${callerAddress}).`,
      },
      { status: 403 }
    );
  }

  if (!isVendorAllowedForTenant(auth.tenant, unitManufacturer)) {
    return NextResponse.json(
      {
        success: false,
        error: "FORBIDDEN",
        message: "Tenant is not authorized for this unit's manufacturer.",
      },
      { status: 403 }
    );
  }

  // Single-use nonce replay defense scoped across chain, contract, and nonce
  const issueNonceKey = ethers.keccak256(ethers.toUtf8Bytes(`issue:${cleanNonce}`)).toLowerCase();
  const nonceResult = await consumeResetNonce(issueNonceKey, Number(cleanUnitId), effectiveChainId, effectiveContract);
  if (!nonceResult.success) {
    return NextResponse.json(
      {
        success: false,
        error: "REPLAYED_SIGNATURE",
        message: "This seal issuance signature or nonce has already been consumed. Please generate a fresh nonce.",
      },
      { status: 409 }
    );
  }

  // 5. Idempotency check: return 409 if active seal already exists
  const existing = await getSealRecord(cleanUnitId, effectiveContract, effectiveChainId);
  if (existing && existing.state === "active") {
    return NextResponse.json(
      {
        success: false,
        error: "ALREADY_ISSUED",
        message: `Seal already issued for unit #${cleanUnitId}. Print the original label.`,
      },
      { status: 409 }
    );
  }

  // 6. Generate 12-char Crockford Base32 secret using CSPRNG
  const secret = generateCrockfordSecret(12);
  const verifier = computeSealVerifier(cleanUnitId, secret, "v2", {
    chainId: effectiveChainId,
    contractAddress: effectiveContract,
    serialHash: normalizedRequestedHash,
  });

  // 7. Upsert into durable store with composite key
  await upsertSealRecord({
    unitId: cleanUnitId,
    verifier,
    scheme: 2,
    state: "active",
    failedAttempts: 0,
    lockedUntil: null,
    consumedAt: null,
    chainId: effectiveChainId,
    contractAddress: effectiveContract,
    serialHash: normalizedRequestedHash,
  });

  // 8. Secret returned once for physical label printing
  return NextResponse.json(
    {
      success: true,
      unitId: cleanUnitId,
      secret,
    },
    { status: 201 }
  );
}

export async function GET() {
  return NextResponse.json(
    {
      success: false,
      error: "METHOD_NOT_ALLOWED",
      message: "GET not supported on /api/units/issue-seal. Seal issuance is POST-only.",
    },
    { status: 405, headers: { Allow: "POST" } }
  );
}
