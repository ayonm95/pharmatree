import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import {
  PHARMA_TREE_CONTRACT,
  PHARMA_TREE_CHAIN_ID,
  getPharmaTreeContract,
  unitLevelToName,
  unitStatusToName,
  getLegacyBareHashMaxUnitId,
} from "@/lib/pharmaTree";
import { readonlyProvider } from "@/lib/rpc";
import {
  checkRateLimitAsync,
  getRateLimitHeaders,
  isValidEthAddress,
  parseSafePositiveInt,
  sanitizeInputString,
  getClientIp,
} from "@/lib/rateLimit";
import { recordScanAtomic, getSealRecord } from "@/lib/db";
import { evaluateTiers } from "@/lib/tierEvaluator";
import { verifyUnitSeal } from "@/lib/sealVerifier";
import { normalizeSerial, computeSerialHash } from "@/lib/serial";
import { resolveTenantFromHeaders } from "@/lib/tenantAuth";
import { getAppEnv } from "@/lib/env";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";

export async function POST(req: NextRequest) {
  // Rate limiting: 120 verification queries/min per IP
  const rateLimit = await checkRateLimitAsync(req, {
    limit: 120,
    windowMs: 60 * 1000,
    prefix: "pos-verify",
  });
  const rateHeaders = getRateLimitHeaders(rateLimit);

  if (rateLimit.redisError && getAppEnv() === "production") {
    return NextResponse.json(
      {
        authentic: false,
        error: "RATE_LIMIT_SERVICE_UNAVAILABLE",
        message: "Verification service temporarily unavailable. Rate limiter offline.",
      },
      { status: 503, headers: rateHeaders }
    );
  }

  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        authentic: false,
        error: "RATE_LIMITED",
        message: "Verification query rate limit exceeded. Please retry momentarily.",
      },
      { status: 429, headers: rateHeaders }
    );
  }

  // Multi-Tenant Context Resolution
  const tenantResolution = resolveTenantFromHeaders(req.headers);
  if (tenantResolution.authenticated && tenantResolution.tenant) {
    rateHeaders["X-Tenant-ID"] = tenantResolution.tenant.id;
    rateHeaders["X-Tenant-Tier"] = tenantResolution.tenant.tier;
  }

  try {
    const body = await req.json();
    const rawVendor = typeof body.vendorAddress === "string" ? body.vendorAddress.trim() : "";
    const vendorAddress = isValidEthAddress(rawVendor) ? rawVendor.toLowerCase() : undefined;
    const scratchSecret = sanitizeInputString(body.scratchSecret || "", 32);
    const rawSerial = typeof body.serial === "string" ? body.serial.trim() : undefined;

    const ip = getClientIp(req);
    const contract = getPharmaTreeContract(PHARMA_TREE_CONTRACT, readonlyProvider);

    const uniform404 = async () => {
      return NextResponse.json(
        {
          authentic: false,
          tierFailed: 1,
          reason: "UNIT_NOT_FOUND",
          message: "Unit details could not be retrieved for the specified identifier or serial.",
        },
        {
          status: 404,
          headers: {
            ...rateHeaders,
            "Cache-Control": "no-store, no-cache, must-revalidate",
          },
        }
      );
    };

    let unitId = parseSafePositiveInt(body.unitId);
    let computedSerialHash: string | null = null;
    if (body.serialHash && typeof body.serialHash === "string" && body.serialHash.startsWith("0x")) {
      computedSerialHash = body.serialHash;
    } else if (rawSerial) {
      if (body.gtin && body.lot) {
        computedSerialHash = computeSerialHash(body.gtin, body.lot, rawSerial);
      } else {
        computedSerialHash = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(rawSerial)));
      }
    }

    if (!unitId && !computedSerialHash) {
      return await uniform404();
    }

    // 1. Query unit counter on-chain dynamically BEFORE cutoff application
    let totalUnits: bigint;
    try {
      totalUnits = await contract.unitCounter();
    } catch {
      return NextResponse.json(
        {
          authentic: false,
          error: "RPC_FAILOVER_BUSY",
          message: "Failed to communicate with Sepolia RPC nodes. Please retry scan.",
        },
        { status: 502, headers: rateHeaders }
      );
    }

    if (computedSerialHash) {
      try {
        let onChainUnitId = await contract.unitBySerialHash(computedSerialHash);

        // Fallback: ONLY allow bare hash fallback for legacy units (unitId <= maxLegacyCutoff)
        const maxLegacyCutoff = getLegacyBareHashMaxUnitId();
        const allowBareFallback = !unitId || unitId <= maxLegacyCutoff;
        if (onChainUnitId === BigInt(0) && rawSerial && allowBareFallback) {
          const bareHash = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(rawSerial)));
          const rawBareHash = ethers.keccak256(ethers.toUtf8Bytes(rawSerial));
          if (bareHash.toLowerCase() !== computedSerialHash.toLowerCase()) {
            const candidateId = await contract.unitBySerialHash(bareHash);
            if (candidateId > BigInt(0) && candidateId <= BigInt(maxLegacyCutoff) && candidateId <= totalUnits) {
              onChainUnitId = candidateId;
            }
          }
          if (onChainUnitId === BigInt(0) && rawBareHash.toLowerCase() !== computedSerialHash.toLowerCase()) {
            const candidateId = await contract.unitBySerialHash(rawBareHash);
            if (candidateId > BigInt(0) && candidateId <= BigInt(maxLegacyCutoff) && candidateId <= totalUnits) {
              onChainUnitId = candidateId;
            }
          }
        }

        // If computedSerialHash was bare because GTIN/Lot was omitted and matched unit > maxLegacyCutoff:
        if (onChainUnitId > BigInt(maxLegacyCutoff) && (!body.gtin || !body.lot) && !body.serialHash) {
          onChainUnitId = BigInt(0);
        }

        if (unitId) {
          // If both id and serial are given and disagree, return the same uniform 404
          if (onChainUnitId > BigInt(0) && BigInt(unitId) !== onChainUnitId) {
            return await uniform404();
          }
        } else if (onChainUnitId > BigInt(0)) {
          unitId = Number(onChainUnitId);
        }
      } catch (err) {
        console.warn("unitBySerialHash lookup non-fatal error:", err);
      }
    }

    if (!unitId) {
      return await uniform404();
    }

    // Check if ID is out of bounds (uniform 404 response without information leakage)
    if (BigInt(unitId) > totalUnits) {
      try {
        await recordScanAtomic(String(unitId), ip, "pos_terminal");
      } catch (scanErr) {
        console.warn("Scan telemetry error for unregistered unit:", scanErr);
      }
      return await uniform404();
    }

    // 2. Fetch on-chain unit details
    const unitData = await contract.getUnitDetails(unitId);
    let scanRec: any = null;
    try {
      scanRec = await recordScanAtomic(String(unitId), ip, "pos_terminal");
    } catch (scanErr) {
      console.warn("Scan telemetry recording non-fatal error:", scanErr);
    }

    const parentId = unitData.parentId.toString();
    const rootId = unitData.rootId.toString();
    const level = Number(unitData.level);
    const manufacturer = unitData.manufacturer;
    const currentOwner = unitData.currentOwner;
    const pendingReceiver = unitData.pendingReceiver;
    const status = Number(unitData.status);
    const quantity = unitData.quantity.toString();
    const metadata = unitData.metadata;
    const serialHash = unitData.serialHash ? String(unitData.serialHash) : undefined;
    const expiry = unitData.expiry !== undefined ? Number(unitData.expiry) : 0;

    let isRecalled = false;
    try {
      const rId = rootId === "0" ? unitId : Number(rootId);
      isRecalled = await contract.recalledRoots(rId);
    } catch {}

    const levelName = unitLevelToName(level);
    const statusName = unitStatusToName(status);

    const unitObj = {
      parentId,
      rootId,
      level,
      manufacturer,
      currentOwner,
      pendingReceiver,
      status,
      quantity,
      metadata,
      serialHash,
      expiry,
      isRecalled,
    };

    // 3. Scratch Seal Evaluation (Decoupled from On-Chain Tiers 1-4)
    let sealRecord: any = null;
    let sealResult: any = null;
    let sealStoreDegraded = false;

    try {
      sealRecord = await getSealRecord(String(unitId), PHARMA_TREE_CONTRACT, Number(PHARMA_TREE_CHAIN_ID));

      if (scratchSecret) {
        sealResult = await verifyUnitSeal({
          unitId,
          secret: scratchSecret,
          manufacturerAddress: manufacturer,
          clientIdentifier: ip,
          contractAddress: PHARMA_TREE_CONTRACT,
          chainId: Number(PHARMA_TREE_CHAIN_ID),
          serialHash: serialHash,
        });
        sealRecord = await getSealRecord(String(unitId), PHARMA_TREE_CONTRACT, Number(PHARMA_TREE_CHAIN_ID));
      }
    } catch (sealErr: any) {
      // Degraded Store Handling:
      // If seal row is missing or database is down, NEVER return 503 STORE_UNAVAILABLE.
      // Tiers 1-4 are evaluated on-chain from Sepolia RPC regardless of database state.
      console.warn("[POS Verify] Seal store degraded or unavailable; continuing on-chain tier evaluation:", sealErr);
      sealStoreDegraded = true;
      sealRecord = null;
      if (scratchSecret) {
        sealResult = {
          valid: false,
          state: "unverified",
          message: "Seal verification store temporarily degraded. On-chain authenticity verified.",
        };
      }
    }

    const audience = body.audience === "consumer" ? "consumer" : "pos";

    // 4. Pure 5-Tier Evaluation
    const evalResult = evaluateTiers({
      unitId,
      totalUnitsOnChain: totalUnits,
      serial: rawSerial,
      gtin: body.gtin,
      lot: body.lot,
      audience,
      unit: unitObj,
      vendorAddress,
      scratchSecret,
      sealRecord: sealRecord
        ? {
            state: sealRecord.state,
            consumedAt: sealRecord.consumedAt,
            failedAttempts: sealRecord.failedAttempts,
            lockedUntil: sealRecord.lockedUntil,
          }
        : null,
    });

    // Uniform 404 for missing unit or wrong/missing serial on serialized units (zero info leak)
    if (evalResult.reason === "UNIT_NOT_FOUND") {
      return await uniform404();
    }

    if (!evalResult.authentic) {
      return NextResponse.json(
        {
          authentic: false,
          canDispense: false,
          dispensable: false,
          blockReason: evalResult.blockReason,
          tierFailed: evalResult.tierFailed,
          reason: evalResult.reason,
          message: evalResult.message,
          tiers: evalResult.tiers,
          diversionDetected: evalResult.diversionDetected,
          packagingSerialVerified: evalResult.packagingSerialVerified,
          tamperSealStatus: sealStoreDegraded ? "unavailable" : (sealRecord === null ? "not_provisioned" : evalResult.tamperSealStatus),
          sealProvisioned: sealStoreDegraded ? undefined : sealRecord !== null,
          sealStoreDegraded: sealStoreDegraded ? true : undefined,
          unit: {
            id: unitId,
            parentId,
            rootId,
            level,
            levelName,
            manufacturer,
            currentOwner,
            pendingReceiver,
            status,
            statusName,
            quantity,
            metadata,
            expiry,
          },
          scanRecord: scanRec,
          sealResult: sealResult || undefined,
        },
        { headers: rateHeaders }
      );
    }

    return NextResponse.json(
      {
        authentic: true,
        canDispense: evalResult.dispensable,
        dispensable: evalResult.dispensable,
        blockReason: evalResult.blockReason,
        tierFailed: evalResult.tierFailed,
        reason: evalResult.reason,
        message: evalResult.message,
        unit: {
          id: unitId,
          parentId,
          rootId,
          level,
          levelName,
          manufacturer,
          currentOwner,
          pendingReceiver,
          status,
          statusName,
          quantity,
          metadata,
          expiry,
        },
        tiers: evalResult.tiers,
        diversionDetected: evalResult.diversionDetected,
        packagingSerialVerified: evalResult.packagingSerialVerified,
        tamperSealStatus: sealStoreDegraded ? "unavailable" : (sealRecord === null ? "not_provisioned" : evalResult.tamperSealStatus),
        tamperSealMessage: sealStoreDegraded
          ? "Seal verification store temporarily degraded. On-chain authenticity verified."
          : (sealRecord === null
            ? "Seal: not provisioned. This unit was registered on-chain prior to physical scratch-seal provisioning."
            : (sealResult?.message || (sealRecord?.consumedAt ? `Seal authenticated on ${sealRecord.consumedAt}` : undefined))),
        consumedAt: sealRecord?.consumedAt || null,
        sealProvisioned: sealStoreDegraded ? undefined : sealRecord !== null,
        sealStoreDegraded: sealStoreDegraded ? true : undefined,
        scanRecord: scanRec,
        sealResult: sealResult || undefined,
      },
      { headers: rateHeaders }
    );
  } catch (err: any) {
    console.error("Error in /api/pos/verify:", err);
    return NextResponse.json(
      {
        authentic: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to verify unit on-chain"),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
