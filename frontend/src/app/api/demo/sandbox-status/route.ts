import { NextRequest, NextResponse } from "next/server";

export async function GET(_req?: NextRequest) {
  void _req;
  const isSandbox =
    process.env.VERCEL_ENV !== "production" &&
    (process.env.DEMO_SANDBOX_ENABLED === "true" ||
      (process.env.NODE_ENV !== "production" && process.env.DEMO_SANDBOX_ENABLED !== "false"));

  const contract = (
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT ||
    "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc"
  ).toLowerCase();
  const chainId = Number(process.env.NEXT_PUBLIC_CHAIN_ID || "11155111");

  return NextResponse.json(
    {
      enabled: isSandbox,
      sandboxEnabled: isSandbox,
      contractAddress: contract,
      chainId,
      allowlist: isSandbox ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [],
    },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store, no-cache, must-revalidate",
      },
    }
  );
}
