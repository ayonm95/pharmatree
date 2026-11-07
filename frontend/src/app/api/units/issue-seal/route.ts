import { NextRequest, NextResponse } from "next/server";
import { upsertSealRecord, getSealRecord } from "@/lib/db";
import { generateCrockfordSecret, computeSealVerifier } from "@/lib/sealVerifier";
import { resolveTenantFromHeadersAsync } from "@/lib/tenantAuth";
import { checkRateLimitAsync, getRateLimitHeaders } from "@/lib/rateLimit";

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
  const auth = await resolveTenantFromHeadersAsync(req.headers, { allowDemoFallback: true });
  if (!auth.authenticated) {
    return NextResponse.json(
      { success: false, error: auth.error, message: auth.message },
      { status: 401 }
    );
  }

  // 3. Body validation
  const body = await req.json().catch(() => null);
  const { unitId, serialHash, chainId, contractAddress } = body ?? {};

  const cleanUnitId = unitId !== undefined && unitId !== null ? String(unitId).trim() : "";
  const cleanSerialHash = typeof serialHash === "string" ? serialHash.trim() : "";

  if (!cleanUnitId || !cleanSerialHash) {
    return NextResponse.json(
      { success: false, error: "BAD_REQUEST", message: "unitId and serialHash required" },
      { status: 400 }
    );
  }

  const effectiveChainId = chainId !== undefined && chainId !== null
    ? Number(chainId)
    : Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");
  const effectiveContract = contractAddress || process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT || "";

  // 4. Idempotency check: return 409 if active seal already exists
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

  // 5. Generate 12-char Crockford Base32 secret using CSPRNG
  const secret = generateCrockfordSecret(12);
  const verifier = computeSealVerifier(cleanUnitId, secret, "v2", {
    chainId: effectiveChainId,
    contractAddress: effectiveContract,
    serialHash: cleanSerialHash,
  });

  // 6. Upsert into durable store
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
    serialHash: cleanSerialHash,
  });

  // 7. Secret returned once for physical label printing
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
