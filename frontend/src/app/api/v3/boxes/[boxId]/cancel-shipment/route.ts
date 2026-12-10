import { NextRequest } from "next/server";
import {
  computePayloadHash,
  DurableStoreUnavailable,
  getV3Pool,
  reserveCancelShipment,
} from "@/lib/v3/db";
import { HANDLER_ROLE, MANUFACTURER_ROLE } from "@/lib/v3/pharmaTreeV3";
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
    prefix: "v3-boxes-cancel-shipment",
    ipLimit: 30,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const body = (await parseSafeJsonBody(req)) ?? {};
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
    op: "CANCEL_SHIPMENT",
    actor,
    boxId: resolvedBox.boxId,
  });

  let reservation;
  try {
    reservation = await reserveCancelShipment(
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
    opType: "CANCEL_SHIPMENT",
    targetId: resolvedBox.boxId,
    actor,
    method: "cancelShipment",
    args: [BigInt(resolvedBox.boxId)],
    expectedEvent: "ShipmentCancelled",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: ({ txHash, blockNumber, primaryEvent }) => ({
      success: true,
      txHash,
      blockNumber,
      boxId: resolvedBox.boxId,
      restoredStatus: Number(primaryEvent.payload.restoredStatus) === 4 ? "RECEIVED" : "SEALED",
      actor,
      idempotencyKey: idem.scopedKey,
    }),
  });
}
