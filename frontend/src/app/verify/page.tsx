"use client";

import React, { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { PackSummary } from "@/components/wallet/PackSummary";
import { headingStyle, inputStyle, labelStyle, mutedStyle } from "@/components/wallet/fields";
import { parsePackCode } from "@/lib/chain/ids";
import { loadLedger } from "@/lib/chain/load";
import type { Ledger } from "@/lib/chain/ledger";
import { getReadonlyProvider } from "@/lib/rpc";

/** Public pack check. Reads the blockchain directly; no wallet needed. */
function Verify() {
  const router = useRouter();
  const code = parsePackCode(useSearchParams().get("code") || "");
  const [input, setInput] = useState(code || "");
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!code) return;
    let live = true;
    setError("");
    loadLedger(getReadonlyProvider()).then(
      (next) => live && setLedger(next),
      () => live && setError("Could not read the blockchain. Check your connection and try again.")
    );
    return () => {
      live = false;
    };
  }, [code]);

  return (
    <main id="main-content" style={{ maxWidth: "640px", margin: "0 auto", padding: "var(--space-6) var(--space-4)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
      <Link href="/" style={{ fontWeight: 800, color: "var(--color-text-main)" }}>PHARMATREE</Link>
      <Card padding="lg">
        <h1 style={headingStyle}>Check a medicine pack</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const next = parsePackCode(input);
            if (next) router.push(`/verify?code=${next}`);
            else setError("That is not a pack code.");
          }}
          style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}
        >
          <div>
            <label htmlFor="verify-code" style={labelStyle}>Pack code or scanned link</label>
            <input id="verify-code" value={input} onChange={(e) => setInput(e.target.value)} style={{ ...inputStyle, fontFamily: "var(--font-mono)" }} />
          </div>
          <div>
            <Button type="submit" variant="primary">Check pack</Button>
          </div>
        </form>
        {error && <p role="alert" style={{ color: "var(--color-danger)", fontSize: "var(--text-sm)" }}>{error}</p>}
      </Card>
      {code && !error && (
        <Card padding="lg">
          {ledger ? <PackSummary ledger={ledger} code={code} /> : <p style={mutedStyle}>Reading the blockchain…</p>}
        </Card>
      )}
    </main>
  );
}

export default function VerifyPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
