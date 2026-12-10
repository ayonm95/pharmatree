import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { generateSscc18, parseSscc18 } from "@/lib/gs1";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import { isVendorAllowedForTenant } from "@/lib/tenantAuth";
import {
  computePayloadHash,
  createOperationOrReplay,
  DurableStoreUnavailable,
  getV3Pool,
  listV3Boxes,
  normalizeAddress,
  setV3BoxSscc,
  type V3BoxStatus,
} from "@/lib/v3/db";
import { HANDLER_ROLE, MANUFACTURER_ROLE } from "@/lib/v3/pharmaTreeV3";
import {
  executeReservedV3Tx,
  extractScopedIdempotencyKey,
  guardActorRole,
  guardV3Request,
  handleReservationOutcome,
  parseBoxIdStrict,
  parseSafeJsonBody,
  resolveForwardRequestInput,
  safeReconcileV3,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-boxes-list",
    ipLimit: 60,
    tenantLimit: 240,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  try {
    const { searchParams } = new URL(req.url);
    const ownerParam = searchParams.get("owner")?.trim() || undefined;
    const receiverParam = searchParams.get("intendedReceiver")?.trim() || undefined;
    const statusParam = searchParams.get("status")?.trim().toUpperCase() as
      | V3BoxStatus
      | undefined;
    const limit = Math.min(Math.max(1, Number(searchParams.get("limit") || 50)), 200);
    const offset = Math.max(0, Number(searchParams.get("offset") || 0));

    if (ownerParam && !isVendorAllowedForTenant(ctx.tenant, ownerParam)) {
      return v3NotExecutedResponse(
        "UNAUTHORIZED_TENANT_VENDOR",
        "Requested owner address is outside tenant allowedVendors.",
        403,
        ctx.rateHeaders
      );
    }
    if (receiverParam && !isVendorAllowedForTenant(ctx.tenant, receiverParam)) {
      return v3NotExecutedResponse(
        "UNAUTHORIZED_TENANT_VENDOR",
        "Requested intendedReceiver address is outside tenant allowedVendors.",
        403,
        ctx.rateHeaders
      );
    }

    const boxes = await listV3Boxes(
      ctx.chainId,
      ctx.contractAddress,
      {
        ownerAddress: ownerParam ? normalizeAddress(ownerParam) : undefined,
        intendedReceiver: receiverParam ? normalizeAddress(receiverParam) : undefined,
        status: statusParam,
        limit,
        offset,
      },
      getV3Pool()
    );

    const scopedBoxes = ctx.tenant.allowedVendors.includes("*")
      ? boxes
      : boxes.filter(
          (b) =>
            isVendorAllowedForTenant(ctx.tenant, b.ownerAddress) ||
            (b.intendedReceiver ? isVendorAllowedForTenant(ctx.tenant, b.intendedReceiver) : false)
        );

    return NextResponse.json(
      {
        success: true,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        boxes: scopedBoxes,
        total: scopedBoxes.length,
      },
      { headers: { ...ctx.rateHeaders, "Cache-Control": "no-store" } }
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
        message: sanitizeErrorMessage(err, "Failed to list v3 boxes."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}

export async function POST(req: NextRequest) {
  const g = await guardV3Request(req, {
    prefix: "v3-boxes-create",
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

  let boxId: string | null = null;
  if (body.boxId !== undefined && body.boxId !== null && String(body.boxId).trim() !== "") {
    boxId = parseBoxIdStrict(String(body.boxId));
    if (!boxId) {
      return v3NotExecutedResponse(
        "INVALID_BOX_ID",
        "boxId must be a non-zero uint128 value.",
        400,
        ctx.rateHeaders
      );
    }
  } else {
    const rand = BigInt("0x" + crypto.randomBytes(16).toString("hex"));
    boxId = (rand === BigInt(0) ? BigInt(1) : rand).toString();
  }

  let sscc: string | null = null;
  if (typeof body.sscc === "string" && body.sscc.trim()) {
    const parsed = parseSscc18(body.sscc);
    if (!parsed) {
      return v3NotExecutedResponse(
        "INVALID_SSCC",
        "Provided SSCC-18 failed GS1 Mod-10 check digit validation.",
        400,
        ctx.rateHeaders
      );
    }
    sscc = parsed.sscc;
  } else if (body.generateSscc !== false) {
    const prefix =
      typeof body.companyPrefix === "string" && body.companyPrefix.trim()
        ? body.companyPrefix.trim()
        : "0614141";
    sscc = generateSscc18(boxId, prefix);
  }

  await safeReconcileV3(ctx.chainId, ctx.contractAddress, ctx.provider);

  const payloadHash = computePayloadHash({
    op: "CREATE_BOX",
    actor,
    boxId,
    sscc,
  });

  let reservation;
  try {
    reservation = await createOperationOrReplay(
      {
        idempotencyKey: idem.scopedKey,
        chainId: ctx.chainId,
        contractAddress: ctx.contractAddress,
        tenantId: ctx.tenant.id,
        opType: "CREATE_BOX",
        targetId: boxId,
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
    opType: "CREATE_BOX",
    targetId: boxId,
    actor,
    method: "createBox",
    args: [BigInt(boxId)],
    expectedEvent: "BoxCreated",
    forwardRequest,
    useManagedSigner: Boolean(body.useManagedSigner),
    buildResponse: async ({ txHash, blockNumber }) => {
      if (sscc) {
        await setV3BoxSscc(
          ctx.chainId,
          ctx.contractAddress,
          boxId!,
          sscc,
          getV3Pool(),
          { ownerAddress: actor, blockNumber }
        );
      }
      return {
        success: true,
        txHash,
        blockNumber,
        boxId,
        sscc,
        owner: actor,
        status: "OPEN",
        idempotencyKey: idem.scopedKey,
      };
    },
  });
}
