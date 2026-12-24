"use client";

import React, { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { Batch, Ledger } from "@/lib/chain/ledger";
import { countStates, describePack, isInvolved, PACK_STATES, packState, STATE_LABELS, type PackState } from "@/lib/sheet";

interface PackSheetProps {
  ledger: Ledger;
  batch: Batch;
  account?: string;
  /** Fade packs this wallet neither holds nor is receiving. */
  focusMine?: boolean;
  /** Pack code to ring. */
  selected?: string;
  /** Press the packs in one by one on first paint. */
  animate?: boolean;
}

const summary = (counts: Record<PackState, number>) =>
  PACK_STATES.filter((s) => counts[s]).map((s) => `${counts[s]} ${STATE_LABELS[s].toLowerCase()}`).join(", ");

/** One cell per pack. Every cell opens that pack's public record. */
export function PackSheet({ ledger, batch, account = "", focusMine = false, selected, animate = false }: PackSheetProps) {
  const router = useRouter();
  const counts = countStates(ledger, batch.packs);
  const root = useRef<HTMLDivElement>(null);
  const selectedIndex = selected ? batch.packs.indexOf(selected) : -1;
  const [active, setActive] = useState<number | null>(null);
  const [tabStop, setTabStop] = useState(Math.max(0, selectedIndex));
  const shown = active ?? (selectedIndex >= 0 ? selectedIndex : null);

  const onKeyDown = (event: React.KeyboardEvent) => {
    const columns = getComputedStyle(root.current!).gridTemplateColumns.split(" ").length;
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: columns, ArrowUp: -columns }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = tabStop + step;
    if (next < 0 || next >= batch.packs.length) return;
    (root.current!.children[next] as HTMLElement).focus();
  };

  return (
    <div className="sheet-wrap">
      <div
        ref={root}
        className={`sheet ${animate ? "sheet-press" : ""}`}
        role="group"
        aria-label={`${batch.packs.length} packs of ${batch.name}: ${summary(counts)}. Use the arrow keys to move between packs.`}
        onKeyDown={onKeyDown}
        onMouseLeave={() => setActive(null)}
        onBlur={() => setActive(null)}
      >
        {batch.packs.map((code, i) => {
          const faded = focusMine && !isInvolved(ledger, code, account);
          return (
            <a
              key={code}
              href={`/verify?code=${code}`}
              tabIndex={i === tabStop ? 0 : -1}
              className={`cell is-${packState(ledger, code)} ${faded ? "is-other" : ""} ${code === selected ? "is-selected" : ""}`}
              style={animate ? ({ "--i": i } as React.CSSProperties) : undefined}
              aria-label={`Pack ${i + 1}, ${describePack(ledger, code, account)}`}
              aria-current={code === selected || undefined}
              onMouseEnter={() => setActive(i)}
              onFocus={() => {
                setTabStop(i);
                setActive(i);
              }}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                router.push(`/verify?code=${code}`);
              }}
            />
          );
        })}
      </div>
      <div className={`sheet-foot ${shown !== null ? "has-readout" : ""}`}>
        <SheetLegend counts={counts} />
        <p className="sheet-readout" aria-hidden="true">
          {shown !== null && `Pack ${shown + 1} of ${batch.packs.length}: ${describePack(ledger, batch.packs[shown], account)}`}
        </p>
      </div>
    </div>
  );
}

/** Cells with no single record behind them: loading, a batch being drafted, or a total. */
export function BlankSheet({ states }: { states: (PackState | "empty" | "void")[] }) {
  return (
    <div className="sheet-wrap" aria-hidden="true">
      <div className={`sheet ${states.length > 100 ? "sheet-dense" : ""}`}>
        {states.map((state, i) => <span key={i} className={`cell ${state === "void" ? "is-void-pack" : `is-${state}`}`} />)}
      </div>
    </div>
  );
}

export function SheetLegend({ counts, voided = 0 }: { counts: Record<PackState, number>; voided?: number }) {
  return (
    <ul className="legend">
      {PACK_STATES.filter((state) => counts[state] > 0).map((state) => (
        <li key={state}>
          <span className={`pip is-${state}`} aria-hidden="true" />
          <span><strong>{counts[state].toLocaleString()}</strong> {STATE_LABELS[state].toLowerCase()}</span>
        </li>
      ))}
      {voided > 0 && (
        <li>
          <span className="pip is-void-pack" aria-hidden="true" />
          <span><strong>{voided.toLocaleString()}</strong> recalled or expired</span>
        </li>
      )}
    </ul>
  );
}
