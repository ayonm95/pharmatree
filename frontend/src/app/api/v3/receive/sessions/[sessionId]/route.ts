import { NextRequest, NextResponse } from "next/server";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import {
  DurableStoreUnavailable,
  getReceiveSession,
  getV3BoxActiveMembers,
  getV3Pool,
  normalizeUnitHash,
} from "@/lib/v3/db";
import { guardV3Request, v3NotExecutedResponse } from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-receive-session-get",
    ipLimit: 60,
    tenantLimit: 240,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const { sessionId } = await context.params;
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

    const members = await getV3BoxActiveMembers(
      session.chainId,
      session.contractAddress,
      session.boxId,
      pool
    );
    const scannedSet = new Set(session.scannedUnits.map(normalizeUnitHash));
    const missingUnits = members
      .map((m) => normalizeUnitHash(m.unitHash))
      .filter((uh) => !scannedSet.has(uh));

    return NextResponse.json(
      {
        success: true,
        session,
        missingUnits,
        sampledRemaining: session.sampledTargets.filter(
          (t) => !scannedSet.has(normalizeUnitHash(t))
        ),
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
        message: sanitizeErrorMessage(err, "Failed to retrieve receive session."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}
