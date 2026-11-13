import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import {
  PHARMA_TREE_CONTRACT,
  PHARMA_TREE_CHAIN_ID,
  getPharmaTreeContract,
} from "@/lib/pharmaTree";
import { readonlyProvider } from "@/lib/rpc";
import {
  checkRateLimit,
  getRateLimitHeaders,
  isValidEthAddress,
  parseSafePositiveInt,
} from "@/lib/rateLimit";
import { resetSealLock } from "@/lib/sealVerifier";
import { saveUnitEvent } from "@/lib/db";
import { consumeResetNonce } from "@/lib/tenantAuth";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";

export async function POST(req: NextRequest) {
  const rateLimit = checkRateLimit(req, {
    limit: 20,
    windowMs: 60 * 1000,
    prefix: "seal-reset",
  });
  const rateHeaders = getRateLimitHeaders(rateLimit);

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: "RATE_LIMITED", message: "Rate limit exceeded. Please retry momentarily." },
      { status: 429, headers: rateHeaders }
    );
  }

  try {
    const body = await req.json();
    const unitId = parseSafePositiveInt(body.unitId);
    const callerAddress = typeof body.callerAddress === "string" ? body.callerAddress.trim() : "";
    const signature = typeof body.signature === "string" ? body.signature.trim() : "";
    const rawNonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
    const deadline = typeof body.deadline === "number" ? body.deadline : (body.deadline ? Number(body.deadline) : 0);
    const clientIdentifier = typeof body.clientIdentifier === "string" ? body.clientIdentifier.trim() : undefined;
    const cleanContractAddress = typeof body.contractAddress === "string" && isValidEthAddress(body.contractAddress)
      ? body.contractAddress.toLowerCase().trim()
      : PHARMA_TREE_CONTRACT.toLowerCase();
    const cleanChainId = typeof body.chainId === "number" ? body.chainId : Number(PHARMA_TREE_CHAIN_ID || 11155111);

    if (!unitId || !isValidEthAddress(callerAddress) || !signature || !rawNonce || !deadline) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_PARAMETERS",
          message: "unitId, valid Ethereum callerAddress, EIP-712 signature, bytes32 nonce, and deadline are required.",
        },
        { status: 400, headers: rateHeaders }
      );
    }

    // Format bytes32 nonce
    const cleanNonce = rawNonce.startsWith("0x") && rawNonce.length === 66
      ? rawNonce.toLowerCase()
      : ethers.keccak256(ethers.toUtf8Bytes(rawNonce)).toLowerCase();

    // Verify deadline (at most 10 minutes from now, and not expired)
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec > deadline) {
      return NextResponse.json(
        {
          success: false,
          error: "EXPIRED_SIGNATURE",
          message: "Reset signature deadline has expired. Please sign a fresh challenge.",
        },
        { status: 401, headers: rateHeaders }
      );
    }
    if (deadline - nowSec > 10 * 60) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_DEADLINE",
          message: "Signature deadline cannot exceed 10 minutes from creation.",
        },
        { status: 400, headers: rateHeaders }
      );
    }

    // EIP-712 domain-separated typed data verification (SEC-P1-07)
    // Typed data: ResetSeal(uint256 unitId, bytes32 nonce, uint256 deadline)
    const domain = {
      name: "PharmaTree",
      version: "2",
      chainId: cleanChainId,
      verifyingContract: cleanContractAddress,
    };
    const types = {
      ResetSeal: [
        { name: "unitId", type: "uint256" },
        { name: "nonce", type: "bytes32" },
        { name: "deadline", type: "uint256" },
      ],
    };
    const value = {
      unitId,
      nonce: cleanNonce,
      deadline,
    };

    let recovered = "";
    try {
      recovered = ethers.verifyTypedData(domain, types, value, signature).toLowerCase();
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_SIGNATURE",
          message: "EIP-712 ResetSeal signature verification failed. Domain, types, or parameters mismatch.",
        },
        { status: 400, headers: rateHeaders }
      );
    }

    // Reject zero address
    if (!recovered || recovered === ethers.ZeroAddress.toLowerCase()) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_SIGNATURE",
          message: "Recovered signer is null or zero address.",
        },
        { status: 400, headers: rateHeaders }
      );
    }

    if (recovered !== callerAddress.toLowerCase()) {
      return NextResponse.json(
        {
          success: false,
          error: "SIGNER_MISMATCH",
          message: `Recovered signer (${recovered}) does not match declared caller address (${callerAddress}).`,
        },
        { status: 403, headers: rateHeaders }
      );
    }

    // Query roles from the SAME contract named in domain.verifyingContract
    const contract = getPharmaTreeContract(cleanContractAddress, readonlyProvider);
    const MANUFACTURER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("MANUFACTURER_ROLE"));
    const [hasMfrRole, unitData, admin] = await Promise.all([
      contract.hasRole(MANUFACTURER_ROLE, recovered),
      contract.getUnitDetails(unitId),
      contract.admin(),
    ]);

    const isRootMfr = unitData.manufacturer.toLowerCase() === recovered;
    const isAdmin = admin.toLowerCase() === recovered;

    if (!isAdmin && (!hasMfrRole || !isRootMfr)) {
      return NextResponse.json(
        {
          success: false,
          error: "UNAUTHORIZED",
          message: "Signer must hold MANUFACTURER_ROLE on this contract and be the root manufacturer of this unit.",
        },
        { status: 403, headers: rateHeaders }
      );
    }

    // Atomically consume single-use nonce scoped by (chainId, contract, nonce)
    const nonceResult = await consumeResetNonce(cleanNonce, unitId, cleanChainId, cleanContractAddress);
    if (!nonceResult.success) {
      return NextResponse.json(
        {
          success: false,
          error: nonceResult.error || "REPLAYED_SIGNATURE",
          message: "This administrative reset signature or nonce has already been consumed. Please generate a fresh nonce.",
        },
        { status: 409, headers: rateHeaders }
      );
    }

    const resetResult = await resetSealLock(
      unitId,
      callerAddress,
      unitData.manufacturer,
      admin,
      clientIdentifier,
      cleanChainId,
      cleanContractAddress
    );

    if (!resetResult.success) {
      return NextResponse.json(
        { success: false, error: "UNAUTHORIZED", message: resetResult.message },
        { status: 403, headers: rateHeaders }
      );
    }

    // Record immutable regulatory audit trail for the administrative reset
    try {
      await saveUnitEvent({
        unitId: String(unitId),
        eventName: "SEAL_LOCKOUT_RESET",
        fromAddress: callerAddress,
        toAddress: unitData.manufacturer,
        blockNumber: 0,
        txHash: `auth-reset-${Date.now()}-${callerAddress.slice(0, 10)}`,
        timestamp: Math.floor(Date.now() / 1000),
      });
    } catch (auditErr) {
      console.warn("Non-fatal: could not write audit log for seal reset:", auditErr);
    }

    return NextResponse.json(
      {
        success: true,
        unitId,
        message: resetResult.message,
        resetBy: callerAddress,
        timestamp: Math.floor(Date.now() / 1000),
      },
      { headers: rateHeaders }
    );
  } catch (err: any) {
    if (err?.name === "DurableStoreUnavailable" || err?.code === "STORE_UNAVAILABLE") {
      return NextResponse.json(
        {
          success: false,
          error: "STORE_UNAVAILABLE",
          message: err.message || "Durable store is unavailable.",
        },
        { status: 503, headers: rateHeaders }
      );
    }
    console.error("Error in /api/pos/seal/reset:", err);
    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: sanitizeErrorMessage(err, "Failed to reset seal lockout."),
      },
      { status: 500, headers: rateHeaders }
    );
  }
}
