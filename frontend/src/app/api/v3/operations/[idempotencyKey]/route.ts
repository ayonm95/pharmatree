import { NextRequest } from "next/server";
import { resolveOperationStatusRequest } from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ idempotencyKey: string }> }
) {
  const { idempotencyKey } = await context.params;
  return resolveOperationStatusRequest(req, idempotencyKey);
}
