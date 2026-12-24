"use client";

import React, { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { BlankSheet } from "@/components/PackSheet";
import { repeatState } from "@/lib/sheet";
import { PackLookup } from "@/components/PackLookup";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Logo } from "@/components/ui/Logo";
import { PackSummary } from "@/components/wallet/PackSummary";
import { parsePackCode } from "@/lib/chain/ids";
import { loadLedger } from "@/lib/chain/load";
import type { Ledger } from "@/lib/chain/ledger";
import { getReadonlyProvider } from "@/lib/rpc";

/** Public pack check. Reads the blockchain directly; no wallet needed. */
function Verify() {
  const raw = useSearchParams().get("code") || "";
  const code = parsePackCode(raw);
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [failed, setFailed] = useState(false);

  const read = useCallback(() => {
    setFailed(false);
    loadLedger(getReadonlyProvider()).then(setLedger, () => setFailed(true));
  }, []);

  useEffect(() => {
    if (code) read();
  }, [code, read]);

  return (
    <div className="public">
      <header className="topbar" style={{ justifyContent: "space-between" }}>
        <Logo />
        <Link href="/" className="link small">Open the ledger</Link>
      </header>

      <main id="main-content" className="stack-lg" style={{ gap: "var(--space-6)" }}>
        {!code && (
          <section className="carton">
            <h1>Check a medicine pack</h1>
            <p className="carton-lede">Scan the QR code on the pack with your phone camera, or paste its code here.</p>
            <div className="hero-actions form-width"><PackLookup initial={raw} /></div>
            {raw && <p role="alert" className="error-text" style={{ marginTop: "var(--space-3)" }}>The link you opened does not contain a valid pack code.</p>}
          </section>
        )}

        {code && failed && (
          <Card padding="lg" className="stack" role="alert">
            <h1>This pack could not be checked</h1>
            <p className="muted">The blockchain did not answer. This says nothing about the pack itself. Check your connection and try again.</p>
            <div><Button onClick={read}>Try again</Button></div>
          </Card>
        )}

        {code && !failed && !ledger && (
          <Card padding="lg" className="stack" aria-busy="true">
            <h1>Checking this pack</h1>
            <p className="muted">Reading its record from the blockchain.</p>
            <BlankSheet states={repeatState("empty", 60)} />
          </Card>
        )}

        {code && !failed && ledger && <PackSummary ledger={ledger} code={code} heading="h1" />}

        {code && (
          <Card padding="lg" className="stack">
            <h2>Check another pack</h2>
            <PackLookup key={code} />
          </Card>
        )}
      </main>
    </div>
  );
}

export default function VerifyPage() {
  return (
    <Suspense>
      <Verify />
    </Suspense>
  );
}
