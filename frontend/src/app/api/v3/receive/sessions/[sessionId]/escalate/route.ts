import { NextRequest, NextResponse } from "next/server";
import { sanitizeErrorMessage } from "@/lib/errorSanitizer";
import {
  DurableStoreUnavailable,
  escalateReceiveSession,
  getReceiveSession,
  getV3Pool,
  updateReceiveSessionStatus,
} from "@/lib/v3/db";
import {
  guardV3Request,
  parseSafeJsonBody,
  v3NotExecutedResponse,
} from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ sessionId: string }> }
) {
  const g = await guardV3Request(req, {
    prefix: "v3-receive-session-escalate",
    ipLimit: 30,
    tenantLimit: 120,
  });
  if (!g.ok) return g.response;
  const { ctx } = g;

  const { sessionId } = await context.params;
  const body = (await parseSafeJsonBody(req)) ?? {};
  const action =
    typeof body.action === "string" ? body.action.trim().toLowerCase() : "escalate";

  if (action !== "escalate" && action !== "cancel") {
    return v3NotExecutedResponse(
      "INVALID_ACTION",
      "action must be 'escalate' or 'cancel'.",
      400,
      ctx.rateHeaders
    );
  }

  const pool = getV3Pool();

  try {
    const existing = await getReceiveSession(sessionId, pool);
    if (!existing) {
      return v3NotExecutedResponse(
        "SESSION_NOT_FOUND",
        "Receive session not found.",
        404,
        ctx.rateHeaders
      );
    }
    if (existing.tenantId !== ctx.tenant.id) {
      return v3NotExecutedResponse(
        "FORBIDDEN",
        "Receive session belongs to a different tenant.",
        403,
        ctx.rateHeaders
      );
    }
    if (existing.status !== "OPEN") {
      return v3NotExecutedResponse(
        "SESSION_NOT_OPEN",
        `Receive session is ${existing.status} and cannot be modified.`,
        409,
        ctx.rateHeaders
      );
    }

    const updated =
      action === "cancel"
        ? await updateReceiveSessionStatus(
            {
              sessionId,
              tenantId: ctx.tenant.id,
              status: "CANCELLED",
            },
            pool
          )
        : await escalateReceiveSession(sessionId, ctx.tenant.id, pool);

    if (!updated) {
      return v3NotExecutedResponse(
        "SESSION_NOT_OPEN",
        "Session could not be updated.",
        409,
        ctx.rateHeaders
      );
    }

    return NextResponse.json(
      {
        success: true,
        action,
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
        message: sanitizeErrorMessage(err, "Failed to update receive session."),
      },
      { status: 500, headers: ctx.rateHeaders }
    );
  }
}
