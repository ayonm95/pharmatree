"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { AlertTriangle, ArrowLeft, Box, Plus, ShieldAlert, XCircle } from "lucide-react";
import { formatAddress } from "@/lib/format";
import { Card } from "@/components/ui/Card";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { Skeleton } from "@/components/ui/Skeleton";

interface PublicBoxData {
  boxId: string;
  status: string;
  memberCount: number;
  batchId: number;
  owner: string;
  intendedReceiver: string | null;
  recalled: boolean;
  sscc: string | null;
}

export function BoxPublicStatusView({ boxId }: { boxId: string }) {
  const [data, setData] = useState<PublicBoxData | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setNotFound(false);
      try {
        const res = await fetch(`/api/v3/boxes/${encodeURIComponent(boxId)}`, {
          method: "GET",
          cache: "no-store",
        });
        const json = await res.json().catch(() => ({}));
        if (!cancelled) {
          if (!res.ok || !json.success) {
            setData(null);
            setNotFound(true);
          } else {
            setData({
              boxId: json.boxId,
              status: String(json.status || "UNKNOWN"),
              memberCount: Number(json.memberCount ?? 0),
              batchId: Number(json.batchId ?? 0),
              owner: String(json.owner || ""),
              intendedReceiver: json.intendedReceiver ?? null,
              recalled: Boolean(json.recalled),
              sscc: json.sscc ?? null,
            });
          }
        }
      } catch {
        if (!cancelled) {
          setData(null);
          setNotFound(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [boxId]);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", backgroundColor: "var(--color-bg-page)" }}>
      <header
        style={{
          height: "64px",
          borderBottom: "1px solid var(--color-border-default)",
          backgroundColor: "var(--color-bg-surface)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 var(--space-4)",
        }}
      >
        <Link href="/" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", textDecoration: "none" }}>
          <div
            style={{
              width: "32px",
              height: "32px",
              borderRadius: "var(--radius-control)",
              backgroundColor: "var(--color-primary)",
              color: "#fff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
            aria-hidden="true"
          >
            <Plus size={18} strokeWidth={3} />
          </div>
          <span style={{ fontSize: "var(--text-base)", fontWeight: 800, color: "var(--color-text-main)" }}>
            PHARMATREE BOX STATUS
          </span>
        </Link>
        <Link
          href="/verify"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            fontSize: "var(--text-xs)",
            fontWeight: 600,
            color: "var(--color-text-main)",
          }}
        >
          <ArrowLeft size={14} /> Unit Verification
        </Link>
      </header>

      <main
        id="main-content"
        style={{
          flex: 1,
          maxWidth: "720px",
          margin: "0 auto",
          width: "100%",
          padding: "var(--space-8) var(--space-4)",
          display: "flex",
          flexDirection: "column",
          gap: "var(--space-4)",
        }}
      >
        {loading ? (
          <Card padding="lg">
            <Skeleton width="220px" height="24px" />
            <div style={{ marginTop: "12px" }}>
              <Skeleton width="100%" height="80px" />
            </div>
          </Card>
        ) : notFound || !data ? (
          <Card
            padding="lg"
            data-testid="box-public-not-found"
            style={{
              border: "1px solid var(--color-danger-border)",
              backgroundColor: "var(--color-danger-subtle)",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
              <XCircle size={28} color="var(--color-danger)" />
              <div>
                <h1 style={{ margin: 0, fontSize: "var(--text-lg)", fontWeight: 700, color: "var(--color-danger-fg)" }}>
                  Box Not Found
                </h1>
                <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>
                  Box details could not be retrieved for the specified identifier.
                </p>
              </div>
            </div>
          </Card>
        ) : (
          <Card padding="lg" data-testid="box-public-status-card">
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--space-3)", marginBottom: "var(--space-4)" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                <Box size={22} color="var(--color-primary)" />
                <h1 style={{ margin: 0, fontSize: "var(--text-lg)", fontWeight: 800, color: "var(--color-text-main)" }}>
                  Custody Box Status
                </h1>
              </div>
              <span
                data-testid="box-public-status-badge"
                style={{
                  padding: "4px 12px",
                  borderRadius: "var(--radius-pill)",
                  fontSize: "var(--text-xs)",
                  fontWeight: 700,
                  backgroundColor: data.recalled
                    ? "var(--color-danger-bg)"
                    : data.status === "SHIPPED"
                    ? "var(--color-warning-bg)"
                    : "var(--color-primary-subtle)",
                  color: data.recalled
                    ? "var(--color-danger-fg)"
                    : data.status === "SHIPPED"
                    ? "var(--color-warning-fg)"
                    : "var(--color-primary)",
                }}
              >
                {data.status}
              </span>
            </div>

            {data.recalled && (
              <div
                role="alert"
                style={{
                  marginBottom: "var(--space-4)",
                  padding: "var(--space-3)",
                  borderRadius: "var(--radius-control)",
                  backgroundColor: "var(--color-danger-bg)",
                  border: "1px solid var(--color-danger-border)",
                  color: "var(--color-danger-fg)",
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  fontSize: "var(--text-xs)",
                  fontWeight: 700,
                }}
              >
                <ShieldAlert size={18} />
                <span>BATCH RECALLED: Do not dispense or accept contents of this box.</span>
              </div>
            )}

            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
                gap: "var(--space-4)",
                padding: "var(--space-4)",
                backgroundColor: "var(--color-bg-muted)",
                borderRadius: "var(--radius-control)",
                fontSize: "var(--text-xs)",
              }}
            >
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Box ID</span>
                <div style={{ fontWeight: 700, fontFamily: "var(--font-mono)", wordBreak: "break-all" }}>
                  {data.boxId}
                </div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>GS1 SSCC-18</span>
                <div style={{ fontWeight: 700, fontFamily: "var(--font-mono)" }}>
                  {data.sscc ? `(00)${data.sscc}` : "Not assigned"}
                </div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Member Unit Count</span>
                <div style={{ fontWeight: 700 }}>{data.memberCount}</div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Batch ID</span>
                <div style={{ fontWeight: 700 }}>#{data.batchId}</div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Current Owner</span>
                <div style={{ marginTop: "2px" }}>
                  <CopyableHash hash={data.owner} />
                </div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Intended Receiver</span>
                <div style={{ fontWeight: 600, fontFamily: "var(--font-mono)" }}>
                  {data.intendedReceiver ? formatAddress(data.intendedReceiver) : "None"}
                </div>
              </div>
            </div>

            <div
              style={{
                marginTop: "var(--space-4)",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "11px",
                color: "var(--color-text-muted)",
              }}
            >
              <AlertTriangle size={14} />
              <span>
                Privacy protection active: public box resolution reports container state only and never exposes unit serial numbers or member lists.
              </span>
            </div>
          </Card>
        )}
      </main>
    </div>
  );
}
