import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { saveIncidentReport } from "@/lib/db";
import { parseGs1DigitalLink, parseGs1ElementString } from "@/lib/gs1";
import { computeSerialHash } from "@/lib/serial";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import {
  addReceiveSessionScan,
  DurableStoreUnavailable,
  getReceiveSession,
  getV3Box,
  getV3BoxActiveMembers,
  getV3Pool,
  getV3Unit,
  normalizeUnitHash,
} from "@/lib/v3/db";
import {
  guardV3Request,
  normalizeHexBytes32,
  parseSafeJsonBody,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

function resolveScannedUnitHash(body: Record<string, any>): string | null {
  const direct = normalizeHexBytes32(body.unitHash);
  if (direct) return direct;

  if (typeof body.gtin === "string" && typeof body.lot === "string" && typeof body.serial === "string") {
    const g = body.gtin.trim();
    const l = body.lot.trim();
    const s = body.serial.trim();
    if (g && l && s) {
      return computeSerialHash(g, l, s).toLowerCase();
    }
  }

  const rawPayload =
    typeof body.gs1Payload === "string"
      ? body.gs1Payload.trim()
      : typeof body.rawPayload === "string"
      ? body.rawPayload.trim()
      : "";
  if (rawPayload) {
    const parsed = parseGs1DigitalLink(rawPayload) || parseGs1ElementString(rawPayload);
    if (parsed?.gtin && parsed?.lot && parsed?.serial) {
      return computeSerialHash(parsed.gtin, parsed.lot, parsed.serial).toLowerCase();
    }
  }

  return null;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-receive-session-scan",
    ipLimit: 120,
    tenantLimit: 300,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const { sessionId } = await context.params;
  const body = await parseSafeJsonBody(req);
  if (!body) {
    return v3NotExecutedResponse(
      "INVALID_JSON",
      "Request body must be a valid JSON object.",
      400,
      ctx.rateHeaders
    );
  }

  const unitHash = resolveScannedUnitHash(body);
  if (!unitHash) {
    return v3NotExecutedResponse(
      "INVALID_UNIT_HASH",
      "A valid unitHash, gtin+lot+serial, or GS1 payload is required.",
      400,
      ctx.rateHeaders
    );
  }

  const pool = getV3Pool();

  try {
    const session = await getReceiveSession(sessionId, pool);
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
    if (session.status !== "OPEN") {
      return v3NotExecutedResponse(
        "SESSION_NOT_OPEN",
        `Receive session is ${session.status} and cannot accept scans.`,
        409,
        ctx.rateHeaders
      );
    }

    const activeMembers = await getV3BoxActiveMembers(
      session.chainId,
      session.contractAddress,
      session.boxId,
      pool
    );
    const isMember = activeMembers.some(
      (m) => normalizeUnitHash(m.unitHash) === unitHash
    );

    if (!isMember) {
      // Determine whether this is a wrong-lot unit or a swapped non-member unit
      let incidentReason: "WRONG_LOT" | "NON_MEMBER_SWAPPED_UNIT" =
        "NON_MEMBER_SWAPPED_UNIT";
      try {
        const [boxRec, unitRec] = await Promise.all([
          getV3Box(session.chainId, session.contractAddress, session.boxId, pool),
          getV3Unit(session.chainId, session.contractAddress, unitHash, pool),
        ]);
        if (boxRec && unitRec && boxRec.batchId > 0 && unitRec.batchId !== boxRec.batchId) {
          incidentReason = "WRONG_LOT";
        }
      } catch {
        // default to NON_MEMBER_SWAPPED_UNIT
      }

      const now = Math.floor(Date.now() / 1000);
      const incidentId = `INC-${now}-${crypto
        .createHash("sha256")
        .update(`${session.boxId}:${unitHash}:${now}`)
        .digest("hex")
        .slice(0, 8)
        .toUpperCase()}`;

      await saveIncidentReport({
        incidentId,
        unitId: unitHash,
        rawPayload: String(body.gs1Payload || body.rawPayload || unitHash),
        tierFailed: 3,
        reason: incidentReason,
        message: `Scanned unit ${unitHash} is not an active member of Box #${session.boxId} (${incidentReason}).`,
        vendorAddress: session.receiverAddress,
        terminalId: typeof body.terminalId === "string" ? body.terminalId : "RECEIVE-TERM-01",
        status: "QUARANTINED",
        timestamp: now,
        isoDate: new Date().toISOString(),
        tenantId: ctx.tenant.id,
      });

      return NextResponse.json(
        {
          success: false,
          matched: false,
          alert: true,
          error: incidentReason,
          reason: incidentReason,
          unitHash,
          boxId: session.boxId,
          incidentId,
          addedToExceptions: false,
          message: `MISMATCH ALERT (${incidentReason}): Unit ${unitHash} is NOT an active member of Box #${session.boxId}. Do not accept or include in on-chain exceptionUnits.`,
        },
        { status: 400, headers: ctx.rateHeaders }
      );
    }

    const updated = await addReceiveSessionScan(
      {
        sessionId,
        tenantId: ctx.tenant.id,
        unitHash,
      },
      pool
    );

    if (!updated) {
      return v3NotExecutedResponse(
        "SESSION_NOT_FOUND",
        "Receive session not found.",
        404,
        ctx.rateHeaders
      );
    }

    return NextResponse.json(
      {
        success: true,
        matched: true,
        alert: false,
        unitHash,
        scannedCount: updated.scannedUnits.length,
        expectedCount: updated.expectedCount,
        session: updated,
      },
      { headers: ctx.rateHeaders }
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
        message: sanitizeErrorMessage(err, "Failed to process receive scan."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}
