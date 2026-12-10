import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { checkRateLimitAsync, getRateLimitHeaders, isUpstashConfigured } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { DurableStoreUnavailable, getV3Pool, listV3Batches, normalizeAddress } from "@/lib/v3/db";
import { getV3RuntimeConfig, isProductionDeploymentEnv, v3NotExecutedResponse } from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  if (isProductionDeploymentEnv() && !isUpstashConfigured()) {
    return v3NotExecutedResponse(
      "SERVICE_UNAVAILABLE",
      "Production deployment requires Upstash Redis configuration.",
      503
    );
  }

  const rl = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60_000,
    prefix: "v3-batches-list",
    failClosed: isProductionDeploymentEnv(),
  });
  const rateHeaders = getRateLimitHeaders(rl);

  if (rl.redisError) {
    return v3NotExecutedResponse(
      "RATE_LIMIT_SERVICE_UNAVAILABLE",
      "Rate limiting service temporarily unavailable.",
      503,
      rateHeaders
    );
  }
  if (!rl.allowed) {
    return v3NotExecutedResponse("RATE_LIMITED", "Rate limit exceeded.", 429, rateHeaders);
  }

  const { chainId, contractAddress } = getV3RuntimeConfig();
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    return v3NotExecutedResponse(
      "V3_CONTRACT_NOT_CONFIGURED",
      "PharmaTreeV3 contract address is not configured.",
      503,
      rateHeaders
    );
  }

  try {
    const { searchParams } = new URL(req.url);
    const manufacturer = searchParams.get("manufacturer")?.trim() || undefined;
    const limit = Math.min(Math.max(1, Number(searchParams.get("limit") || 50)), 200);
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));

    const batches = await listV3Batches(
      chainId,
      contractAddress,
      {
        manufacturer: manufacturer ? normalizeAddress(manufacturer) : undefined,
        limit,
        offset,
      },
      getV3Pool()
    );

    return NextResponse.json(
      {
        success: true,
        chainId,
        contractAddress,
        batches,
        total: batches.length,
      },
      { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    if (err instanceof DurableStoreUnavailable || err?.code === "STORE_UNAVAILABLE") {
      return v3NotExecutedResponse(
        "STORE_UNAVAILABLE",
        err.message || "Durable store unavailable.",
        503,
        rateHeaders
      );
    }
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to retrieve v3 batches."),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
