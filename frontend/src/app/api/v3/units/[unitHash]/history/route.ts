import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { checkRateLimitAsync, getRateLimitHeaders } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { getReadonlyProvider } from "@/lib/rpc";
import {
  DurableStoreUnavailable,
  getV3Pool,
  getV3Unit,
  getV3UnitHistory,
} from "@/lib/v3/db";
import {
  fetchBoxInfo,
  fetchUnitInfo,
  UnitStatus,
  unitStatusV3ToName,
  boxStatusV3ToName,
} from "@/lib/v3/pharmaTreeV3";
import {
  getV3RuntimeConfig,
  isProductionDeploymentEnv,
  normalizeHexBytes32,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ unitHash: string }> }
) {
  const rl = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60_000,
    prefix: "v3-unit-history",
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

  const { unitHash: rawUnitHash } = await context.params;
  const unitHash = normalizeHexBytes32(rawUnitHash);
  if (!unitHash) {
    return NextResponse.json(
      {
        success: false,
        error: "UNIT_NOT_FOUND",
        message: "Unit details could not be retrieved for the specified identifier.",
      },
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
    const pool = getV3Pool();
    let dbUnit = null;
    let events: any[] = [];

    try {
      dbUnit = await getV3Unit(chainId, contractAddress, unitHash, pool);
      events = await getV3UnitHistory(chainId, contractAddress, unitHash, pool);
    } catch (dbErr) {
      if (!(dbErr instanceof DurableStoreUnavailable)) {
        throw dbErr;
      }
    }

    let unitSummary: Record<string, unknown> | null = dbUnit
      ? {
          unitHash: dbUnit.unitHash,
          batchId: dbUnit.batchId,
          status: dbUnit.status,
          ownerAddress: dbUnit.ownerAddress,
          effectiveOwner: dbUnit.effectiveOwner,
          boxId: dbUnit.boxId,
          boxStatus: dbUnit.boxStatus ?? null,
          batchRecalled: dbUnit.batchRecalled ?? false,
          batchExpiry: dbUnit.batchExpiry ?? 0,
        }
      : null;

    if (!unitSummary) {
      const chainUnit = await fetchUnitInfo(unitHash, contractAddress, getReadonlyProvider());
      if (!chainUnit || chainUnit.batchId <= 0 || chainUnit.status === UnitStatus.None) {
        return NextResponse.json(
          {
            success: false,
            error: "UNIT_NOT_FOUND",
            message: "Unit details could not be retrieved for the specified identifier.",
          },
          { status: 404, headers: { ...rateHeaders, "Cache-Control": "no-store" } }
        );
      }

      const boxIdStr =
        chainUnit.boxId && chainUnit.boxId !== "0" ? chainUnit.boxId : null;
      let boxStatus: string | null = null;
      let effectiveOwner = chainUnit.owner;
      if (boxIdStr) {
        try {
          const box = await fetchBoxInfo(boxIdStr, contractAddress, getReadonlyProvider());
          boxStatus = boxStatusV3ToName(box.status).toUpperCase();
          if (box.owner && box.owner !== ethers.ZeroAddress.toLowerCase()) {
            effectiveOwner = box.owner;
          }
        } catch {
          // ignore
        }
      }

      unitSummary = {
        unitHash,
        batchId: chainUnit.batchId,
        status: unitStatusV3ToName(chainUnit.status).toUpperCase(),
        ownerAddress: chainUnit.owner,
        effectiveOwner,
        boxId: boxIdStr,
        boxStatus,
        batchRecalled: chainUnit.batchRecalled,
        batchExpiry: chainUnit.expiry,
      };
    }

    const sanitizedHistory = events.map((ev) => ({
      eventName: ev.eventName,
      txHash: ev.txHash,
      blockNumber: ev.blockNumber,
      logIndex: ev.logIndex,
      batchId: ev.batchId,
      boxId: ev.boxId,
      actorAddress: ev.actorAddress,
      targetAddress: ev.targetAddress,
      createdAt: ev.createdAt,
    }));

    return NextResponse.json(
      {
        success: true,
        unitHash,
        unit: unitSummary,
        history: sanitizedHistory,
      },
      { headers: { ...rateHeaders, "Cache-Control": "no-store" } }
    );
  } catch (err: any) {
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to load unit custody history."),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
