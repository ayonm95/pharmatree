import { NextRequest, NextResponse } from "next/server";
import { hashClientIp } from "@/lib/db";
import {
  computePayloadHash,
  DurableStoreUnavailable,
  getOperationByIdempotencyKey,
  getPartnerReceivePolicy,
  getReceiveSession,
  getV3BoxActiveMembers,
  getV3Pool,
  normalizeUnitHash,
  releasePendingOperation,
  reserveReceiveBox,
  updateReceiveSessionStatus,
} from "@/lib/v3/db";
import {
  BoxStatus,
  fetchBoxInfo,
  HANDLER_ROLE,
  MANUFACTURER_ROLE,
} from "@/lib/v3/pharmaTreeV3";
import {
  signReceiveBoxWithVault,
  SignerVaultError,
} from "@/lib/v3/signerVault";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  parseSafeJsonBody,
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-receive-session-finish",
    ipLimit: 30,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const { sessionId } = await context.params;
  const body = (await parseSafeJsonBody(req)) ?? {};
  const pool = getV3Pool();

  let session;
  try {
    session = await getReceiveSession(sessionId, pool);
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

  if (!session) {
    return v3NotExecutedResponse(
      "SESSION_NOT_FOUND",
      "Receive session not found.",
      404,
      ctx.rateHeaders
    );
  }
  if (session.tenantId !== ctx.tenant.id) {
    return v3NotExecutedResponse(
      "FORBIDDEN",
      "Receive session belongs to a different tenant.",
      403,
      ctx.rateHeaders
    );
  }
  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  if (session.status !== "OPEN") {
    let existingOp = null;
    try {
      existingOp = await getOperationByIdempotencyKey(idem.scopedKey, pool);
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

    if (
      existingOp &&
      existingOp.opType === "RECEIVE" &&
      existingOp.targetId === session.boxId
    ) {
      const payloadSessionId =
        existingOp.responsePayload &&
        typeof existingOp.responsePayload === "object" &&
        "sessionId" in existingOp.responsePayload
          ? String(existingOp.responsePayload.sessionId || "")
          : "";
      if (
        existingOp.status === "MINED" &&
        existingOp.responsePayload &&
        (!payloadSessionId || payloadSessionId === sessionId)
      ) {
        return NextResponse.json(existingOp.responsePayload, {
          status: 200,
          headers: { ...ctx.rateHeaders, "X-Idempotency-Replay": "true" },
        });
      }
      if (existingOp.status === "PENDING" || existingOp.status === "SUBMITTED") {
        return NextResponse.json(
          {
            success: false,
            error: "TRANSACTION_IN_PROGRESS",
            txHash: existingOp.txHash,
            idempotencyKey: existingOp.idempotencyKey,
            message:
              "An operation with this Idempotency-Key is currently in progress or awaiting confirmation.",
          },
          {
            status: 409,
            headers: { ...ctx.rateHeaders, "Retry-After": "2" },
          }
        );
      }
    }

    return v3NotExecutedResponse(
      "SESSION_NOT_OPEN",
      `Receive session is already ${session.status}.`,
      409,
      ctx.rateHeaders
    );
  }

  const roleCheck = await guardActorRole(ctx, session.receiverAddress, [
    MANUFACTURER_ROLE,
    HANDLER_ROLE,
  ]);
  if (!roleCheck.ok) return roleCheck.response;
  const receiverAddress = roleCheck.actor;

  let activeMembers;
  try {
    if (session.mode !== "VERIFIED") {
      const policy = await getPartnerReceivePolicy(
        ctx.tenant.id,
        receiverAddress,
        pool
      );
      if (!policy.allowedModes.includes(session.mode)) {
        return v3NotExecutedResponse(
          "RECEIVE_MODE_NOT_ALLOWED",
          `Receive mode '${session.mode}' is no longer allow-listed for ${receiverAddress}.`,
          403,
          ctx.rateHeaders
        );
      }
    }

    activeMembers = await getV3BoxActiveMembers(
      ctx.chainId,
      ctx.contractAddress,
      session.boxId,
      pool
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

  const scannedSet = new Set(session.scannedUnits.map(normalizeUnitHash));
  let exceptionUnits: string[] = [];

  if (session.mode === "VERIFIED") {
    exceptionUnits = activeMembers
      .map((m) => normalizeUnitHash(m.unitHash))
      .filter((uh) => !scannedSet.has(uh))
      .sort();
  } else if (session.mode === "SAMPLED") {
    const missingSamples = session.sampledTargets
      .map(normalizeUnitHash)
      .filter((t) => !scannedSet.has(t));
    if (missingSamples.length > 0) {
      return v3NotExecutedResponse(
        "SAMPLED_INCOMPLETE",
        `All sampled targets must be scanned valid before finishing (${missingSamples.length} remaining). Escalate to VERIFIED if any unit is missing.`,
        400,
        ctx.rateHeaders,
        { missingSamples }
      );
    }
    exceptionUnits = [];
  } else {
    // ACCEPT_ALL
    exceptionUnits = [];
  }

  if (exceptionUnits.length > 100) {
    return v3NotExecutedResponse(
      "CHUNK_SIZE_INVALID",
      "On-chain receiveBox supports at most 100 exceptionUnits.",
      400,
      ctx.rateHeaders
    );
  }

  const reason =
    typeof body.reason === "string"
      ? body.reason.trim()
      : exceptionUnits.length > 0
      ? "Missing units detected during verified receipt"
      : "";
  if (Buffer.byteLength(reason, "utf8") > 256) {
    return v3NotExecutedResponse(
      "REASON_TOO_LONG",
      "Exception reason must be <= 256 UTF-8 bytes.",
      400,
      ctx.rateHeaders
    );
  }

  // Fetch on-chain boxInfo for receiveNonce & intendedReceiver check
  let boxInfo;
  try {
    boxInfo = await fetchBoxInfo(session.boxId, ctx.contractAddress, ctx.provider);
  } catch (rpcErr: any) {
    return v3NotExecutedResponse(
      "RPC_FAILOVER_BUSY",
      rpcErr?.message || "Failed to read boxInfo from chain.",
      502,
      ctx.rateHeaders
    );
  }

  if (boxInfo.status !== BoxStatus.Shipped) {
    return v3NotExecutedResponse(
      "BOX_NOT_SHIPPED",
      `Box ${session.boxId} is not in Shipped status on-chain.`,
      400,
      ctx.rateHeaders
    );
  }
  if (boxInfo.intendedReceiver !== receiverAddress) {
    return v3NotExecutedResponse(
      "UNAUTHORIZED_RECEIVER",
      `On-chain intendedReceiver (${boxInfo.intendedReceiver}) does not match session receiver (${receiverAddress}).`,
      403,
      ctx.rateHeaders
    );
  }

  const useManagedSigner = Boolean(body.useManagedSigner);
  let signature = typeof body.signature === "string" ? body.signature.trim() : "";
  let deadline =
    body.deadline !== undefined && body.deadline !== null
      ? Number(body.deadline)
      : 0;

  if (!useManagedSigner) {
    const nowSec = Math.floor(Date.now() / 1000);
    if (!signature || !deadline || Number.isNaN(deadline)) {
      return v3NotExecutedResponse(
        "MISSING_RECEIVER_SIGNATURE",
        "Receiver EIP-712 ReceiveBox signature and deadline are required (or set useManagedSigner: true).",
        400,
        ctx.rateHeaders
      );
    }
    if (deadline < nowSec) {
      return v3NotExecutedResponse(
        "EXPIRED_SIGNATURE",
        "ReceiveBox signature deadline has expired.",
        400,
        ctx.rateHeaders
      );
    }
  }

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "RECEIVE",
    sessionId,
    boxId: session.boxId,
    receiverAddress,
    exceptionUnits,
    reason,
  });

  let reservation;
  try {
    reservation = await reserveReceiveBox(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        boxId: session.boxId,
        payloadHash,
      },
      pool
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

  const resGate = handleReservationOutcome(
    reservation,
    ctx.rateHeaders,
    "RECEIVE_IN_PROGRESS"
  );
  if (!resGate.acquired) return resGate.response;

  if (useManagedSigner) {
    try {
      deadline = Math.floor(Date.now() / 1000) + 600;
      const signed = await signReceiveBoxWithVault(
        {
          tenantId: ctx.tenant.id,
          signerAddress: receiverAddress,
          chainId: ctx.chainId,
          contractAddress: ctx.contractAddress,
          boxId: session.boxId,
          exceptionUnits,
          reason,
          nonce: boxInfo.receiveNonce,
          deadline,
          clientIpHash: hashClientIp(ctx.clientIp),
        },
        pool
      );
      signature = signed.signature;
    } catch (vaultErr: any) {
      const { releasePendingOperation } = await import("@/lib/v3/db");
      await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
      if (vaultErr instanceof SignerVaultError) {
        const status =
          vaultErr.code === "SIGNER_NOT_FOUND" || vaultErr.code === "SIGNER_REVOKED"
            ? 403
            : vaultErr.code === "SIGNER_DAILY_LIMIT_EXCEEDED"
            ? 429
            : 503;
        return v3NotExecutedResponse(
          vaultErr.code,
          vaultErr.message,
          status,
          ctx.rateHeaders
        );
      }
      if (vaultErr instanceof DurableStoreUnavailable) {
        return v3NotExecutedResponse(
          "STORE_UNAVAILABLE",
          vaultErr.message,
          503,
          ctx.rateHeaders
        );
      }
      throw vaultErr;
    }
  }

  let submittingSession;
  try {
    submittingSession = await updateReceiveSessionStatus(
      {
        sessionId,
        tenantId: ctx.tenant.id,
        status: "SUBMITTING",
        expectedStatus: "OPEN",
      },
      pool
    );
  } catch (err: any) {
    await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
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

  if (!submittingSession) {
    await releasePendingOperation(idem.scopedKey, pool).catch(() => {});
    return v3NotExecutedResponse(
      "SESSION_NOT_OPEN",
      "Receive session is no longer OPEN.",
      409,
      ctx.rateHeaders
    );
  }

  return executeReservedV3Tx({
    ctx,
    scopedKey: idem.scopedKey,
    opType: "RECEIVE",
    targetId: session.boxId,
    actor: receiverAddress,
    method: "receiveBox",
    args: [
      BigInt(session.boxId),
      exceptionUnits,
      reason,
      BigInt(deadline),
      signature,
    ],
    expectedEvent: "BoxReceived",
    forceDirect: true,
    onRollbacked: async () => {
      await updateReceiveSessionStatus(
        {
          sessionId,
          tenantId: ctx.tenant.id,
          status: "OPEN",
          expectedStatus: "SUBMITTING",
        },
        pool
      ).catch(() => {});
    },
    buildResponse: async ({ txHash, blockNumber, events, primaryEvent }) => {
      await updateReceiveSessionStatus(
        {
          sessionId,
          tenantId: ctx.tenant.id,
          status: "COMPLETED",
          txHash,
        },
        pool
      );

      return {
        success: true,
        txHash,
        blockNumber,
        sessionId,
        boxId: session.boxId,
        mode: session.mode,
        receiver: receiverAddress,
        acceptedCount: Number(primaryEvent.payload.acceptedCount),
        exceptionUnits,
        boxClosed: events.some((e) => e.eventName === "BoxClosed"),
        idempotencyKey: idem.scopedKey,
      };
    },
  });
}
