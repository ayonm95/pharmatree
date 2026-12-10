import { NextRequest } from "next/server";
import { isValidEthAddress } from "@/lib/rateLimit";
import {
  computePayloadHash,
  DurableStoreUnavailable,
  getV3Pool,
  normalizeAddress,
  reserveShipBox,
} from "@/lib/v3/db";
import {
  HANDLER_ROLE,
  hasV3Role,
  MANUFACTURER_ROLE,
} from "@/lib/v3/pharmaTreeV3";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  parseSafeJsonBody,
  resolveBoxIdentifier,
  resolveForwardRequestInput,
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ boxId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-boxes-ship",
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

  const forwardRequest = resolveForwardRequestInput(body.forwardRequest);
  const rawActor =
    body.actorAddress || body.vendorAddress || forwardRequest?.from;

  const roleCheck = await guardActorRole(ctx, rawActor, [
    MANUFACTURER_ROLE,
    HANDLER_ROLE,
  ]);
  if (!roleCheck.ok) return roleCheck.response;
  const actor = roleCheck.actor;

  const idem = extractScopedIdempotencyKey(req, ctx.tenant.id, ctx.rateHeaders);
  if (!idem.ok) return idem.response;

  const rawReceiver = body.receiverAddress || body.receiver;
  if (!rawReceiver || !isValidEthAddress(rawReceiver)) {
    return v3NotExecutedResponse(
      "INVALID_RECEIVER",
      "A valid receiverAddress is required.",
      400,
      ctx.rateHeaders
    );
  }
  const receiverAddress = normalizeAddress(rawReceiver);
  if (receiverAddress === actor) {
    return v3NotExecutedResponse(
      "INVALID_RECEIVER",
      "receiverAddress cannot be the same as the sender.",
      400,
      ctx.rateHeaders
    );
  }

  try {
    const isReceiverOperator =
      (await hasV3Role(MANUFACTURER_ROLE, receiverAddress, ctx.contractAddress, ctx.provider)) ||
      (await hasV3Role(HANDLER_ROLE, receiverAddress, ctx.contractAddress, ctx.provider));
    if (!isReceiverOperator) {
      return v3NotExecutedResponse(
        "INVALID_RECEIVER",
        `Receiver ${receiverAddress} does not hold MANUFACTURER_ROLE or HANDLER_ROLE on-chain.`,
        400,
        ctx.rateHeaders
      );
    }
  } catch (rpcErr: any) {
    return v3NotExecutedResponse(
      "RPC_FAILOVER_BUSY",
      rpcErr?.message || "Failed to verify receiver on-chain role.",
      502,
      ctx.rateHeaders
    );
  }

  const { boxId: rawIdentifier } = await context.params;
  let resolvedBox;
  try {
    resolvedBox = await resolveBoxIdentifier(
      decodeURIComponent(rawIdentifier),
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

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "SHIP",
    actor,
    boxId: resolvedBox.boxId,
    receiverAddress,
  });

  let reservation;
  try {
    reservation = await reserveShipBox(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        boxId: resolvedBox.boxId,
        payloadHash,
      },
      getV3Pool()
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

  const resGate = handleReservationOutcome(reservation, ctx.rateHeaders);
  if (!resGate.acquired) return resGate.response;

  return executeReservedV3Tx({
    ctx,
    scopedKey: idem.scopedKey,
    opType: "SHIP",
    targetId: resolvedBox.boxId,
    actor,
    method: "shipBox",
    args: [BigInt(resolvedBox.boxId), receiverAddress],
    expectedEvent: "BoxShipped",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber }) => ({
      success: true,
      txHash,
      blockNumber,
      boxId: resolvedBox.boxId,
      from: actor,
      intendedReceiver: receiverAddress,
      status: "SHIPPED",
      idempotencyKey: idem.scopedKey,
    }),
  });
}
