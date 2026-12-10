import Link from "next/link";
import { redirect, notFound } from "next/navigation";
import { ethers } from "ethers";
import { getUnitsPaginated } from "@/lib/db";
import { isValidGtin14 } from "@/lib/gs1";
import { computeSerialHash, normalizeSerial } from "@/lib/serial";
import { PHARMA_TREE_CONTRACT, getPharmaTreeContract } from "@/lib/pharmaTree";
import { readonlyProvider } from "@/lib/rpc";
import { getChainId, getV3ContractAddress, isV3Enabled } from "@/lib/v3/contractConfig";
import { fetchUnitInfo, UnitStatus } from "@/lib/v3/pharmaTreeV3";
import { getV3Unit } from "@/lib/v3/db";

interface Props {
  params: Promise<{
    gtin: string;
    lot: string;
    serial: string;
  }>;
  searchParams: Promise<{
    "17"?: string;
  }>;
}

export default async function Gs1DigitalLinkResolverPage({ params, searchParams }: Props) {
  const { gtin, lot, serial } = await params;
  const query = await searchParams;
  const expiry = query?.["17"];

  // 1. Strict GTIN-14 Validation (Luhn check digit & 14-digit format)
  // Rejects malformed/truncated GTINs with unified 404 to eliminate existence oracles
  if (!isValidGtin14(gtin)) {
    notFound();
  }

  const decodedLot = decodeURIComponent(lot).trim();
  const decodedSerial = decodeURIComponent(serial).trim();
  const normalizedS = normalizeSerial(decodedSerial);
  const sHash = computeSerialHash(gtin, decodedLot, decodedSerial).toLowerCase();

  // 1b. PharmaTree v3 Unit-and-Box Lookup (when v3 enabled or v3 contract configured)
  const v3Addr = getV3ContractAddress();
  if ((isV3Enabled() || (v3Addr && ethers.isAddress(v3Addr))) && v3Addr && ethers.isAddress(v3Addr)) {
    let foundV3 = false;
    try {
      const unitInfo = await fetchUnitInfo(sHash, v3Addr, readonlyProvider);
      if (unitInfo && unitInfo.batchId > 0 && unitInfo.status !== UnitStatus.None) {
        foundV3 = true;
      }
    } catch (err: any) {
      if (err?.digest?.startsWith("NEXT_")) throw err;
    }

    if (!foundV3) {
      try {
        const dbUnit = await getV3Unit(getChainId(), v3Addr, sHash);
        if (dbUnit && dbUnit.batchId > 0) {
          foundV3 = true;
        }
      } catch (err: any) {
        if (err?.digest?.startsWith("NEXT_")) throw err;
      }
    }

    if (foundV3) {
      redirect(
        `/verify?unitHash=${sHash}&serial=${encodeURIComponent(decodedSerial)}&gtin=${encodeURIComponent(gtin)}&lot=${encodeURIComponent(decodedLot)}${expiry ? `&expiry=${encodeURIComponent(expiry)}` : ""}`
      );
    }
  }

  let resolvedUnitId: string | null = null;

  // 2. Direct On-Chain Resolution via domain-separated unitBySerialHash (v2 read-only fallback)
  try {
    const contract = getPharmaTreeContract(PHARMA_TREE_CONTRACT, readonlyProvider);
    const unitId = await contract.unitBySerialHash(sHash);

    if (unitId > BigInt(0)) {
      resolvedUnitId = unitId.toString();
    }
  } catch (err: any) {
    if (err?.digest?.startsWith("NEXT_")) throw err;
    console.warn("GS1 resolver on-chain lookup notice:", err);
  }

  // 3. Database Projection Resolution (if on-chain lookup returned 0)
  if (!resolvedUnitId) {
    try {
      const { units } = await getUnitsPaginated({ limit: 100 });
      const matchedUnit = units.find(
        (u) =>
          (u.gtin === gtin || !u.gtin) &&
          u.lot?.toLowerCase() === decodedLot.toLowerCase() &&
          normalizeSerial(u.serial || "") === normalizedS
      );

      if (matchedUnit) {
        resolvedUnitId = String(matchedUnit.unitId);
      }
    } catch (err: any) {
      if (err?.digest?.startsWith("NEXT_")) throw err;
      console.warn("GS1 resolver database lookup notice:", err);
    }
  }

  // 4. Nonexistent, Mismatched, or Tampered Unit -> Unified 404 (Zero Existence Oracle)
  if (!resolvedUnitId) {
    notFound();
  }

  // 5. Authentic Unit Found -> Redirect to Verification Portal
  redirect(
    `/verify?unitId=${resolvedUnitId}&serial=${encodeURIComponent(decodedSerial)}&gtin=${encodeURIComponent(gtin)}&lot=${encodeURIComponent(decodedLot)}${expiry ? `&expiry=${encodeURIComponent(expiry)}` : ""}`
  );

  // Fallback rendering (unreachable after redirect/notFound, uses pure design tokens)
  return (
    <main
      style={{
        minHeight: "100vh",
        backgroundColor: "var(--color-bg-page)",
        color: "var(--color-text-main)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        padding: "16px",
        fontFamily: "var(--font-sans)",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "512px",
          backgroundColor: "var(--color-bg-surface-elevated)",
          border: "1px solid var(--color-border-default)",
          borderRadius: "var(--radius-surface)",
          padding: "32px",
          boxShadow: "var(--shadow-md)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "24px" }}>
          <div
            style={{
              height: "40px",
              width: "40px",
              borderRadius: "var(--radius-control)",
              backgroundColor: "var(--color-primary-subtle)",
              border: "1px solid var(--color-primary-border)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              color: "var(--color-brand-primary)",
              fontWeight: 700,
            }}
          >
            GS1
          </div>
          <div>
            <h1 style={{ fontSize: "var(--text-xl)", fontWeight: 700, color: "var(--color-text-main)", margin: 0 }}>
              GS1 Digital Link Resolver
            </h1>
            <p style={{ fontSize: "var(--text-xs)", color: "var(--color-text-subtle)", margin: 0 }}>
              Standard Healthcare Product Identification
            </p>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            backgroundColor: "var(--color-bg-muted)",
            borderRadius: "var(--radius-control)",
            padding: "16px",
            border: "1px solid var(--color-border-subtle)",
            fontFamily: "var(--font-mono)",
            fontSize: "var(--text-sm)",
          }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: "4px", borderBottom: "1px solid var(--color-border-default)" }}>
            <span style={{ color: "var(--color-text-muted)" }}>GTIN (01):</span>
            <span style={{ color: "var(--color-brand-primary)", fontWeight: 600 }}>{gtin}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", paddingBottom: "4px", borderBottom: "1px solid var(--color-border-default)" }}>
            <span style={{ color: "var(--color-text-muted)" }}>Batch/Lot (10):</span>
            <span style={{ color: "var(--color-text-main)" }}>{decodedLot}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ color: "var(--color-text-muted)" }}>Serial (21):</span>
            <span style={{ color: "var(--color-text-main)" }}>{decodedSerial}</span>
          </div>
        </div>

        <div style={{ marginTop: "24px", display: "flex", flexDirection: "column", gap: "12px" }}>
          <Link
            href={`/verify?unitId=${resolvedUnitId}&serial=${encodeURIComponent(decodedSerial)}&gtin=${encodeURIComponent(gtin)}&lot=${encodeURIComponent(decodedLot)}`}
            style={{
              width: "100%",
              textAlign: "center",
              padding: "12px 16px",
              backgroundColor: "var(--color-brand-primary)",
              color: "var(--color-primary-fg)",
              fontWeight: 600,
              borderRadius: "var(--radius-control)",
              textDecoration: "none",
            }}
          >
            Open Verification Portal
          </Link>
        </div>
      </div>
    </main>
  );
}
