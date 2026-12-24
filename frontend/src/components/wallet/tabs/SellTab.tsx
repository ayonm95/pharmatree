"use client";

import React, { useState } from "react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { parsePackCode } from "@/lib/chain/ids";
import { ownerOf, type Ledger } from "@/lib/chain/ledger";
import { PackSummary, packVerdict } from "../PackSummary";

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
    <>
      <Card padding="lg" className="stack">
        <div className="field">
          <label htmlFor="pack-code" className="field-label">Scan or paste the pack code</label>
          <input id="pack-code" className="input font-mono" autoFocus autoComplete="off" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} placeholder="0x…" />
          {input && !code && <p className="error-text">That is not a pack code.</p>}
          {!canSell && <p className="field-hint">Selling needs a wallet with the Pharmacy role. You can still check codes here.</p>}
        </div>
        {ledger && code && (
          <div className="row">
            <Button size="lg" loading={loading} disabled={!sellable} onClick={() => void onSellPack(code).then((ok) => ok && setInput(""))}>
              Sell this pack
            </Button>
            {pack && canSell && !mine && <p className="muted small">This wallet does not hold that pack.</p>}
          </div>
        )}
        {code && !ledger && <p className="muted small">Reading the blockchain…</p>}
      </Card>
      {ledger && code && <PackSummary ledger={ledger} code={code} account={account} />}
    </>
  );
}
