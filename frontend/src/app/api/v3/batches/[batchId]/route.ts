import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { checkRateLimitAsync, getRateLimitHeaders, parseSafePositiveInt } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { getReadonlyProvider } from "@/lib/rpc";
import { DurableStoreUnavailable, getV3Batch, getV3Pool } from "@/lib/v3/db";
import { batchStatusV3ToName, fetchBatchInfo } from "@/lib/v3/pharmaTreeV3";
import { getV3RuntimeConfig, isProductionDeploymentEnv } from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ batchId: string }> }
) {
  const rl = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60_000,
    prefix: "v3-batch-get",
    failClosed: isProductionDeploymentEnv(),
  });
  const rateHeaders = getRateLimitHeaders(rl);

  if (rl.redisError) {
    return NextResponse.json(
      { success: false, error: "RATE_LIMIT_SERVICE_UNAVAILABLE", message: "Rate limiter unavailable." },
      { status: 503, headers: rateHeaders }
    );
  }
  if (!rl.allowed) {
    return NextResponse.json(
      { success: false, error: "RATE_LIMITED", message: "Rate limit exceeded." },
      { status: 429, headers: rateHeaders }
    );
  }

  const { batchId: rawBatchId } = await context.params;
  const batchId = parseSafePositiveInt(rawBatchId, 4_294_967_295);
  if (!batchId) {
    return NextResponse.json(
      { success: false, error: "BATCH_NOT_FOUND", message: "Batch could not be found." },
      { status: 404, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  }

  const { chainId, contractAddress } = getV3RuntimeConfig();
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    return NextResponse.json(
      { success: false, error: "V3_CONTRACT_NOT_CONFIGURED", message: "PharmaTreeV3 contract address not configured." },
      { status: 503, headers: rateHeaders }
    );
  }

  try {
    let dbBatch = null;
    try {
      dbBatch = await getV3Batch(chainId, contractAddress, batchId, getV3Pool());
    } catch (dbErr) {
      if (dbErr instanceof DurableStoreUnavailable) {
        // Allow on-chain fallback if DB is unavailable for read-only lookup
        dbBatch = null;
      } else {
        throw dbErr;
      }
    }

    if (dbBatch) {
      return NextResponse.json(
        { success: true, batch: dbBatch },
        { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    const chainBatch = await fetchBatchInfo(batchId, contractAddress, getReadonlyProvider());
    if (!chainBatch.manufacturer || chainBatch.manufacturer === ethers.ZeroAddress.toLowerCase()) {
      return NextResponse.json(
        { success: false, error: "BATCH_NOT_FOUND", message: "Batch could not be found." },
        { status: 404, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    return NextResponse.json(
      {
        success: true,
        batch: {
          chainId,
          contractAddress,
          batchId,
          gtinHash: chainBatch.gtinHash,
          lotHash: chainBatch.lotHash,
          gtin: null,
          lot: null,
          expiry: chainBatch.expiry,
          declaredCount: chainBatch.declaredCount,
          manufacturer: chainBatch.manufacturer,
          status: batchStatusV3ToName(chainBatch.status).toUpperCase(),
          recalled: chainBatch.recalled,
          registeredCount: chainBatch.registeredCount,
          activeCount: chainBatch.activeCount,
          soldCount: chainBatch.soldCount,
          quarantinedCount: chainBatch.quarantinedCount,
          recallClearPending: chainBatch.recallClearPending,
          recallClearAfter: chainBatch.recallClearAfter,
        },
      },
      { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to retrieve batch."),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
