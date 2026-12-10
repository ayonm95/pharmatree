import { NextRequest } from "next/server";
import { resolveOperationStatusRequest } from "@/lib/v3/apiGuard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const idempotencyKey =
    searchParams.get("idempotencyKey") ||
    searchParams.get("key") ||
    "";
  return resolveOperationStatusRequest(req, idempotencyKey);
}
