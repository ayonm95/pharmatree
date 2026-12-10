import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { ethers } from "ethers";
import { parseSafePositiveInt } from "@/lib/rateLimit";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import {
  createReceiveSession,
  DurableStoreUnavailable,
  getPartnerReceivePolicy,
  getV3BoxActiveMembers,
  getV3Pool,
  type V3ReceiveMode,
} from "@/lib/v3/db";
import {
  BoxStatus,
  fetchBoxInfo,
  HANDLER_ROLE,
  MANUFACTURER_ROLE,
} from "@/lib/v3/pharmaTreeV3";
import {
  guardActorRole,
  guardV3Request,
  parseSafeJsonBody,
  resolveBoxIdentifier,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

const ALLOWED_MODES = new Set<V3ReceiveMode>(["VERIFIED", "SAMPLED", "ACCEPT_ALL"]);

function pickRandomSample(items: string[], count: number): string[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, count);
}

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-receive-session-open",
    ipLimit: 30,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const body = await parseSafeJsonBody(req);
  if (!body) {
    return v3NotExecutedResponse(
      "INVALID_JSON",
      "Request body must be a valid JSON object.",
      400,
      ctx.rateHeaders
    );
  }

  const rawReceiver = body.receiverAddress || body.actorAddress || body.vendorAddress;
  const roleCheck = await guardActorRole(ctx, rawReceiver, [
    MANUFACTURER_ROLE,
    HANDLER_ROLE,
  ]);
  if (!roleCheck.ok) return roleCheck.response;
  const receiverAddress = roleCheck.actor;

  const rawBoxIdentifier = body.boxId ?? body.sscc;
  if (!rawBoxIdentifier || String(rawBoxIdentifier).trim() === "") {
    return v3NotExecutedResponse(
      "INVALID_BOX_ID",
      "boxId or sscc is required to open a receive session.",
      400,
      ctx.rateHeaders
    );
  }

  const pool = getV3Pool();
  let resolvedBox;
  try {
    resolvedBox = await resolveBoxIdentifier(
      String(rawBoxIdentifier),
      ctx.chainId,
      ctx.contractAddress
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
    throw err;
  }

  if (!resolvedBox) {
    return v3NotExecutedResponse(
      "BOX_NOT_FOUND",
      "Box identifier or SSCC could not be resolved.",
      404,
      ctx.rateHeaders
    );
  }

  const requestedMode = (
    typeof body.mode === "string" ? body.mode.trim().toUpperCase() : "VERIFIED"
  ) as V3ReceiveMode;
  if (!ALLOWED_MODES.has(requestedMode)) {
    return v3NotExecutedResponse(
      "INVALID_RECEIVE_MODE",
      "mode must be VERIFIED, SAMPLED, or ACCEPT_ALL.",
      400,
      ctx.rateHeaders
    );
  }

  // Verify box state & intendedReceiver (prefer DB projection if present, verify on-chain if available)
  let boxStatusStr = resolvedBox.boxRecord?.status;
  let intendedReceiver = resolvedBox.boxRecord?.intendedReceiver;
  let expectedCount = resolvedBox.boxRecord?.memberCount ?? 0;

  try {
    const chainBox = await fetchBoxInfo(resolvedBox.boxId, ctx.contractAddress, ctx.provider);
    if (chainBox.status !== BoxStatus.None) {
      boxStatusStr =
        chainBox.status === BoxStatus.Shipped
          ? "SHIPPED"
          : chainBox.status === BoxStatus.Received
          ? "RECEIVED"
          : chainBox.status === BoxStatus.Sealed
          ? "SEALED"
          : chainBox.status === BoxStatus.Closed
          ? "CLOSED"
          : "OPEN";
      intendedReceiver =
        chainBox.intendedReceiver !== ethers.ZeroAddress.toLowerCase()
          ? chainBox.intendedReceiver
          : null;
      expectedCount = chainBox.memberCount;
    }
  } catch {
    if (!resolvedBox.boxRecord) {
      return v3NotExecutedResponse(
        "BOX_NOT_FOUND",
        "Box details could not be retrieved.",
        404,
        ctx.rateHeaders
      );
    }
  }

  if (boxStatusStr !== "SHIPPED") {
    return v3NotExecutedResponse(
      "BOX_NOT_SHIPPED",
      `Box ${resolvedBox.boxId} is in status ${boxStatusStr || "UNKNOWN"} and cannot be received.`,
      400,
      ctx.rateHeaders
    );
  }

  if (!intendedReceiver || intendedReceiver.toLowerCase() !== receiverAddress) {
    return v3NotExecutedResponse(
      "UNAUTHORIZED_RECEIVER",
      `Receiver ${receiverAddress} is not the intendedReceiver for box ${resolvedBox.boxId}.`,
      403,
      ctx.rateHeaders
    );
  }

  try {
    if (requestedMode !== "VERIFIED") {
      const policy = await getPartnerReceivePolicy(
        ctx.tenant.id,
        receiverAddress,
        pool
      );
      if (!policy.allowedModes.includes(requestedMode)) {
        return v3NotExecutedResponse(
          "RECEIVE_MODE_NOT_ALLOWED",
          `Receive mode '${requestedMode}' is not allow-listed for partner ${receiverAddress}.`,
          403,
          ctx.rateHeaders
        );
      }
    }

    const activeMembers = await getV3BoxActiveMembers(
      ctx.chainId,
      ctx.contractAddress,
      resolvedBox.boxId,
      pool
    );
    const memberHashes = activeMembers.map((m) => m.unitHash);
    if (memberHashes.length > 0) {
      expectedCount = memberHashes.length;
    }

    let sampledTargets: string[] = [];
    if (requestedMode === "SAMPLED") {
      if (memberHashes.length === 0) {
        return v3NotExecutedResponse(
          "EMPTY_BOX_MEMBERS",
          "Cannot open SAMPLED receive session without active box member records.",
          400,
          ctx.rateHeaders
        );
      }
      const requestedSample =
        body.sampleCount !== undefined
          ? parseSafePositiveInt(body.sampleCount, memberHashes.length)
          : null;
      const sampleCount =
        requestedSample ?? Math.max(1, Math.ceil(memberHashes.length * 0.2));
      sampledTargets = pickRandomSample(memberHashes, sampleCount);
    }

    const session = await createReceiveSession(
      {
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        boxId: resolvedBox.boxId,
        receiverAddress,
        mode: requestedMode,
        sampledTargets,
        expectedCount,
      },
      pool
    );

    return NextResponse.json(
      {
        success: true,
        session,
      },
      { status: 201, headers: ctx.rateHeaders }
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
        outcome: "not_executed",
        message: sanitizeErrorMessage(err, "Failed to open receive session."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}
