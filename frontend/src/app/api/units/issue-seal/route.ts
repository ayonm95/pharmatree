import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { upsertSealRecord, getSealRecord } from "@/lib/db";
import { generateCrockfordSecret, computeSealVerifier } from "@/lib/sealVerifier";
import { resolveTenantFromHeadersAsync, isVendorAllowedForTenant } from "@/lib/tenantAuth";
import { checkRateLimitAsync, getRateLimitHeaders } from "@/lib/rateLimit";
import { getPharmaTreeContract } from "@/lib/pharmaTree";
import { readonlyProvider } from "@/lib/rpc";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  // 1. Rate limit: 10 mint-seal issuances per minute per IP
  const rl = await checkRateLimitAsync(req, { limit: 10, windowMs: 60_000, prefix: "issue-seal" });
  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: "RATE_LIMITED", message: "Rate limit exceeded for seal issuance." },
      { status: 429, headers: getRateLimitHeaders(rl) }
    );
  }

  // 2. Tenant Auth
  const auth = await resolveTenantFromHeadersAsync(req.headers, { allowDemoFallback: false });
  if (!auth.authenticated || !auth.tenant) {
    return NextResponse.json(
      { success: false, error: auth.error || "UNAUTHORIZED", message: auth.message || "Tenant authentication required" },
      { status: 401 }
    );
  }

  // 3. Body validation
  const body = await req.json().catch(() => null);
  const { unitId, serialHash, chainId, contractAddress, callerAddress } = body ?? {};

  const cleanUnitId = unitId !== undefined && unitId !== null ? String(unitId).trim() : "";
  if (!/^\d+$/.test(cleanUnitId) || BigInt(cleanUnitId) <= BigInt(0)) {
    return NextResponse.json(
      { success: false, error: "INVALID_UNIT_ID", message: "unitId must be a positive integer" },
      { status: 400 }
    );
  }

  const cleanSerialHash = typeof serialHash === "string" ? serialHash.trim().toLowerCase() : "";
  const normalizedRequestedHash = cleanSerialHash.startsWith("0x") ? cleanSerialHash : `0x${cleanSerialHash}`;
  if (!/^0x[0-9a-f]{64}$/.test(normalizedRequestedHash)) {
    return NextResponse.json(
      { success: false, error: "INVALID_SERIAL_HASH", message: "serialHash must be a 32-byte hex string (0x...)" },
      { status: 400 }
    );
  }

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

  // Caller authorization: verified on-chain manufacturer or current owner
  const unitManufacturer = String(unitData.manufacturer || "").toLowerCase();
  const unitCurrentOwner = String(unitData.currentOwner || "").toLowerCase();

  const declaredCaller = (callerAddress || req.headers.get("x-caller-address") || "").trim().toLowerCase();

  let isAuthorized = false;
  if (declaredCaller) {
    if (declaredCaller === unitManufacturer || declaredCaller === unitCurrentOwner) {
      if (isVendorAllowedForTenant(auth.tenant, declaredCaller)) {
        isAuthorized = true;
      }
    }
  } else {
    if (isVendorAllowedForTenant(auth.tenant, unitManufacturer) || isVendorAllowedForTenant(auth.tenant, unitCurrentOwner)) {
      isAuthorized = true;
    }
  }

  if (!isAuthorized) {
    return NextResponse.json(
      {
        success: false,
        error: "FORBIDDEN",
        message: "Caller or tenant is not authorized to issue seals for this unit's manufacturer or owner.",
      },
      { status: 403 }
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
