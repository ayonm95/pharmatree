import { NextRequest, NextResponse } from "next/server";
import { checkRateLimitAsync, getRateLimitHeaders, parseSafePositiveInt } from "@/lib/rateLimit";
import { isDemoSandboxUnit } from "@/lib/db";

export async function GET(req: NextRequest) {
  const rateLimit = await checkRateLimitAsync(req, {
    limit: 60,
    windowMs: 60 * 1000,
    prefix: "demo-seal",
  });
  const rateHeaders = getRateLimitHeaders(rateLimit);

  if (rateLimit.redisError && process.env.NODE_ENV === "production") {
    return NextResponse.json(
      { error: "SERVICE_UNAVAILABLE", message: "Rate limiter offline." },
      { status: 503, headers: rateHeaders }
    );
  }

  if (!rateLimit.allowed) {
    return NextResponse.json(
      { error: "RATE_LIMITED", message: "Too many seal code requests." },
      { status: 429, headers: rateHeaders }
    );
  }

  const { searchParams } = new URL(req.url);
  const rawId = searchParams.get("id") || searchParams.get("unitId");
  const unitId = parseSafePositiveInt(rawId);
  const contract = searchParams.get("contract") || undefined;
  const rawChain = searchParams.get("chainId");
  const chainId = rawChain ? Number(rawChain) : undefined;

  const noCacheHeaders = {
    ...rateHeaders,
    "Cache-Control": "no-store, no-cache, must-revalidate",
  };

  if (process.env.VERCEL_ENV === "production" || !unitId || !isDemoSandboxUnit(unitId, contract, chainId)) {
    return NextResponse.json(
      { error: "NOT_FOUND", message: "Demo unit not found or sandbox is disabled." },
      { status: 404, headers: noCacheHeaders }
    );
  }

  const envCodesRaw = process.env.DEMO_SEAL_CODES;
  if (!envCodesRaw) {
    return NextResponse.json(
      { error: "NOT_CONFIGURED", message: "Demo seal codes not configured in environment." },
      { status: 404, headers: noCacheHeaders }
    );
  }

  try {
    const codeMap = JSON.parse(envCodesRaw);
    const code = codeMap[String(unitId)];
    if (!code || typeof code !== "string") {
      return NextResponse.json(
        { error: "NOT_FOUND", message: `Demo seal code not available for unit #${unitId}.` },
        { status: 404, headers: noCacheHeaders }
      );
    }

    return NextResponse.json(
      { unitId: String(unitId), sealCode: code },
      { status: 200, headers: noCacheHeaders }
    );
  } catch {
    return NextResponse.json(
      { error: "SERVER_ERROR", message: "Failed to parse demo seal codes." },
      { status: 500, headers: noCacheHeaders }
    );
  }
}
