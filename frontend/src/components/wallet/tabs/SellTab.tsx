"use client";

import React, { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { parsePackCode } from "@/lib/chain/ids";
import { ownerOf, type Ledger } from "@/lib/chain/ledger";
import { PackSummary, packVerdict } from "../PackSummary";
import { headingStyle, inputStyle, labelStyle, mutedStyle } from "../fields";

interface SellTabProps {
  account: string;
  canSell: boolean;
  ledger: Ledger | null;
  loading: boolean;
  onSellPack: (code: string) => Promise<boolean>;
}

export function SellTab({ account, canSell, ledger, loading, onSellPack }: SellTabProps) {
  const [input, setInput] = useState("");
  const code = parsePackCode(input);
  const pack = code ? ledger?.packs.get(code) : undefined;
  const mine = Boolean(ledger && pack && account && ownerOf(ledger, pack) === account);
  const sellable = Boolean(ledger && code && mine && canSell && packVerdict(ledger, code).label === "Genuine");

  return (
    <div className="fade-in" style={{ maxWidth: "720px" }}>
      <Card padding="lg">
        <h2 style={headingStyle}>Sell a pack</h2>
        <label htmlFor="pack-code" style={labelStyle}>Scan or paste the pack code</label>
        <input
          id="pack-code"
          autoFocus
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Pack code or verification link"
          style={{ ...inputStyle, fontFamily: "var(--font-mono)" }}
        />
        {input && !code && <p style={mutedStyle}>That is not a pack code.</p>}
        {!canSell && <p style={mutedStyle}>Selling needs a wallet with the Pharmacy role. You can still check codes.</p>}

        {ledger && code && (
          <div style={{ marginTop: "var(--space-5)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
            <PackSummary ledger={ledger} code={code} />
            {pack && canSell && !mine && <p style={mutedStyle}>This wallet does not hold that pack.</p>}
            <div>
              <Button
                variant="primary"
                loading={loading}
                disabled={!sellable || loading}
                onClick={() => void onSellPack(code).then((ok) => ok && setInput(""))}
              >
                Sell this pack
              </Button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
