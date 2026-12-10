import { NextRequest } from "next/server";
import {
  computePayloadHash,
  DurableStoreUnavailable,
  getV3Pool,
  reserveBoxAddUnits,
  rollbackBoxAddUnits,
} from "@/lib/v3/db";
import { HANDLER_ROLE, MANUFACTURER_ROLE } from "@/lib/v3/pharmaTreeV3";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  normalizeHexBytes32,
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
    prefix: "v3-boxes-add-units",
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

  const rawUnits = Array.isArray(body.unitHashes) ? body.unitHashes : [];
  const unitHashes: string[] = [];
  for (const raw of rawUnits) {
    const h = normalizeHexBytes32(raw);
    if (!h) {
      return v3NotExecutedResponse(
        "INVALID_UNIT_HASH",
        "Every unitHash must be a non-zero 32-byte 0x hex string.",
        400,
        ctx.rateHeaders
      );
    }
    unitHashes.push(h);
  }

  if (unitHashes.length === 0 || unitHashes.length > 100) {
    return v3NotExecutedResponse(
      "INVALID_CHUNK_SIZE",
      "addUnits requires between 1 and 100 unit hashes.",
      400,
      ctx.rateHeaders
    );
  }

  if (new Set(unitHashes).size !== unitHashes.length) {
    return v3NotExecutedResponse(
      "DUPLICATE_UNIT_HASH",
      "Duplicate unitHashes are not permitted in a single addUnits request.",
      400,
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
    op: "ADD_UNITS",
    actor,
    boxId: resolvedBox.boxId,
    unitHashes,
  });

  let reservation;
  try {
    reservation = await reserveBoxAddUnits(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        boxId: resolvedBox.boxId,
        unitHashes,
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

  const resGate = handleReservationOutcome(
    reservation,
    ctx.rateHeaders,
    "BOX_ADD_CONFLICT"
  );
  if (!resGate.acquired) return resGate.response;

  try {
    return await executeReservedV3Tx({
      ctx,
      scopedKey: idem.scopedKey,
      opType: "ADD_UNITS",
      targetId: resolvedBox.boxId,
      actor,
      method: "addUnits",
      args: [BigInt(resolvedBox.boxId), unitHashes],
      expectedEvent: "UnitsAdded",
      forwardRequest,
      useManagedSigner: Boolean(body.useManagedSigner),
      buildResponse: ({ txHash, blockNumber }) => ({
        success: true,
        txHash,
        blockNumber,
        boxId: resolvedBox.boxId,
        addedCount: unitHashes.length,
        unitHashes,
        idempotencyKey: idem.scopedKey,
      }),
    });
  } catch (unexpectedErr: any) {
    await rollbackBoxAddUnits(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        errorMessage: unexpectedErr?.message || "ADD_UNITS_FAILED",
      },
      getV3Pool()
    ).catch(() => {});
    throw unexpectedErr;
  }
}
