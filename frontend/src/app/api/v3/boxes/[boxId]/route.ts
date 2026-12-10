import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { checkRateLimitAsync, getRateLimitHeaders } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { getReadonlyProvider } from "@/lib/rpc";
import {
  DurableStoreUnavailable,
  getV3Batch,
  getV3Pool,
} from "@/lib/v3/db";
import {
  BoxStatus,
  boxStatusV3ToName,
  fetchBatchInfo,
  fetchBoxInfo,
} from "@/lib/v3/pharmaTreeV3";
import {
  getV3RuntimeConfig,
  isProductionDeploymentEnv,
  resolveBoxIdentifier,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

function uniformBoxNotFound(headers: Record<string, string>) {
  return NextResponse.json(
    {
      success: false,
      error: "BOX_NOT_FOUND",
      message: "Box details could not be retrieved for the specified identifier.",
    },
    {
      status: 404,
      headers: {
        ...headers,
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}

/**
 * Public Box Resolver (SPEC §6.3):
 * Accepts 128-bit boxId or 18-digit SSCC.
 * Returns ONLY box state { boxId, status, memberCount, batchId, owner, intendedReceiver, recalled, sscc }.
 * NEVER returns box_members or any unit serials/hashes.
 * Uniform 404 + Cache-Control: no-store on unknown/invalid identifiers.
 */
export async function GET(
  req: NextRequest,
  context: { params: Promise<{ boxId: string }> }
) {
  const rl = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60_000,
    prefix: "v3-box-public-get",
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

  const { chainId, contractAddress } = getV3RuntimeConfig();
  if (!contractAddress || !ethers.isAddress(contractAddress)) {
    return NextResponse.json(
      { success: false, error: "V3_CONTRACT_NOT_CONFIGURED", message: "PharmaTreeV3 contract address not configured." },
      { status: 503, headers: rateHeaders }
    );
  }

  const { boxId: rawIdentifier } = await context.params;
  let resolved: { boxId: string; sscc: string | null; boxRecord: any } | null = null;
  try {
    resolved = await resolveBoxIdentifier(
      decodeURIComponent(rawIdentifier),
      chainId,
      contractAddress
    );
  } catch (err) {
    if (err instanceof DurableStoreUnavailable || err instanceof URIError) {
      resolved = null;
    } else {
      return NextResponse.json(
        { success: false, error: "INTERNAL_ERROR", message: sanitizeErrorMessage(err) },
        { status: 500, headers: rateHeaders }
      );
    }
  }

  if (!resolved) {
    return uniformBoxNotFound(rateHeaders);
  }

  try {
    const pool = getV3Pool();
    const dbBox = resolved.boxRecord;

    if (dbBox) {
      let recalled = false;
      if (dbBox.batchId > 0) {
        try {
          const b = await getV3Batch(chainId, contractAddress, dbBox.batchId, pool);
          recalled = Boolean(b?.recalled);
        } catch {
          // fallback to chain if needed
        }
      }
      return NextResponse.json(
        {
          success: true,
          boxId: dbBox.boxId,
          status: dbBox.status,
          memberCount: dbBox.memberCount,
          batchId: dbBox.batchId,
          owner: dbBox.ownerAddress,
          intendedReceiver: dbBox.status === "SHIPPED" ? dbBox.intendedReceiver : null,
          recalled,
          sscc: dbBox.sscc || resolved.sscc || null,
        },
        { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
      );
    }

    const provider = getReadonlyProvider();
    const chainBox = await fetchBoxInfo(resolved.boxId, contractAddress, provider);
    if (
      chainBox.status === BoxStatus.None ||
      !chainBox.owner ||
      chainBox.owner === ethers.ZeroAddress.toLowerCase()
    ) {
      return uniformBoxNotFound(rateHeaders);
    }

    let recalled = false;
    if (chainBox.batchId > 0) {
      try {
        const batch = await fetchBatchInfo(chainBox.batchId, contractAddress, provider);
        recalled = Boolean(batch.recalled);
      } catch {
        // ignore
      }
    }

    const statusUpper = boxStatusV3ToName(chainBox.status).toUpperCase();
    return NextResponse.json(
      {
        success: true,
        boxId: resolved.boxId,
        status: statusUpper,
        memberCount: chainBox.memberCount,
        batchId: chainBox.batchId,
        owner: chainBox.owner,
        intendedReceiver:
          chainBox.status === BoxStatus.Shipped &&
          chainBox.intendedReceiver !== ethers.ZeroAddress.toLowerCase()
            ? chainBox.intendedReceiver
            : null,
        recalled,
        sscc: resolved.sscc || null,
      },
      { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to resolve box status."),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
