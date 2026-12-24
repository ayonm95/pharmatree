import React from "react";
import { ExternalLink } from "lucide-react";
import type { Ledger } from "@/lib/chain/ledger";
import type { HistoryEntry } from "@/types/pharmatree";
import { formatDate } from "@/lib/format";
import { holderName, plural, type PackState } from "@/lib/sheet";

const PIP: Record<string, PackState> = {
  UnitCreated: "stock",
  TransferInitiated: "transit",
  TransferCompleted: "stock",
  TransferRejected: "hold",
  TransferCancelled: "stock",
  UnitSold: "sold",
  UnitReclaimed: "stock",
};

function sentence(entry: HistoryEntry, ledger: Ledger, account: string): string {
  const name = ledger.batches.get(Number(entry.batchId))?.name ?? "medicine";
  const packs = `${plural(Number(entry.quantity ?? 1), "pack")} of ${name}`;
  const from = holderName(ledger, entry.from, account);
  const to = holderName(ledger, entry.to, account);
  const inner = (who: string) => (who === "You" ? "you" : who);
  switch (entry.type) {
    case "UnitCreated": return `${from} made ${packs}`;
    case "TransferInitiated": return `${from} sent ${packs} to ${inner(to)}`;
    case "TransferCompleted": return `${to} accepted ${packs} from ${inner(from)}`;
    case "TransferRejected": return `${to} rejected ${packs} from ${inner(from)}`;
    case "TransferCancelled": return `${from} cancelled sending ${packs} to ${inner(to)}`;
    case "UnitSold": return `${from} sold ${packs}`;
    case "UnitReclaimed": return `${from} released ${packs} from hold`;
    default: return `${entry.type}: ${packs}`;
  }
}

export function ActivityList({ entries, ledger, account }: { entries: HistoryEntry[]; ledger: Ledger; account: string }) {
  return (
    <ul className="rows">
      {entries.map((entry) => (
        <li key={`${entry.txHash}-${entry.type}-${entry.id}`} className="event">
          <span className={`pip is-${PIP[entry.type] ?? "stock"}`} aria-hidden="true" />
          <span>{sentence(entry, ledger, account)}</span>
          <span className="event-side tabular-nums">
            {formatDate(entry.timestamp)}
            <a className="link" href={`https://sepolia.etherscan.io/tx/${entry.txHash}`} target="_blank" rel="noreferrer" aria-label="View transaction on Etherscan">
              <ExternalLink size={15} aria-hidden="true" />
            </a>
          </span>
        </li>
      ))}
    </ul>
  );
}
