import { ethers } from "ethers";
import type { HistoryEntry } from "@/types/pharmatree";

export const RECIPIENT_BOOK_STORAGE_KEY = "pharmatree_recipient_book";

export interface RecipientEntry {
  address: string;
  label?: string;
  transferCount: number;
  lastTransferredAt: number;
}

function normalizeTimestampMs(ts?: number): number {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) {
    return 0;
  }
  return ts < 1_000_000_000_000 ? Math.round(ts * 1000) : Math.round(ts);
}

function sortRecipients(entries: RecipientEntry[]): RecipientEntry[] {
  return [...entries].sort(
    (a, b) =>
      b.transferCount - a.transferCount ||
      b.lastTransferredAt - a.lastTransferredAt ||
      a.address.localeCompare(b.address)
  );
}

function writeSavedRecipients(entries: RecipientEntry[]): void {
  if (typeof window === "undefined" || !window.localStorage) return;
  try {
    localStorage.setItem(RECIPIENT_BOOK_STORAGE_KEY, JSON.stringify(entries));
  } catch (err) {
    console.warn("Failed to persist recipient book to localStorage:", err);
  }
}

export function getSavedRecipients(): RecipientEntry[] {
  if (typeof window === "undefined" || !window.localStorage) return [];
  try {
    const raw = localStorage.getItem(RECIPIENT_BOOK_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    const deduped = new Map<string, RecipientEntry>();
    for (const item of parsed) {
      if (!item || typeof item.address !== "string") continue;
      const trimmed = item.address.trim();
      if (!ethers.isAddress(trimmed)) continue;
      const checksummed = ethers.getAddress(trimmed);
      const key = checksummed.toLowerCase();
      const count = typeof item.transferCount === "number" && item.transferCount > 0 ? item.transferCount : 1;
      const lastAt = normalizeTimestampMs(item.lastTransferredAt);
      const cleanLabel = typeof item.label === "string" && item.label.trim() ? item.label.trim() : undefined;

      const existing = deduped.get(key);
      if (existing) {
        deduped.set(key, {
          address: checksummed,
          label: cleanLabel || existing.label,
          transferCount: existing.transferCount + count,
          lastTransferredAt: Math.max(existing.lastTransferredAt, lastAt),
        });
      } else {
        deduped.set(key, {
          address: checksummed,
          ...(cleanLabel ? { label: cleanLabel } : {}),
          transferCount: count,
          lastTransferredAt: lastAt,
        });
      }
    }

    return sortRecipients(Array.from(deduped.values()));
  } catch {
    return [];
  }
}

export function saveRecipient(
  address: string,
  label?: string,
  timestampMs?: number
): RecipientEntry[] {
  const trimmed = typeof address === "string" ? address.trim() : "";
  if (!ethers.isAddress(trimmed)) {
    return getSavedRecipients();
  }

  const checksummed = ethers.getAddress(trimmed);
  const key = checksummed.toLowerCase();
  const cleanLabel = typeof label === "string" && label.trim() ? label.trim() : undefined;
  const effectiveTs = normalizeTimestampMs(timestampMs ?? Date.now());

  const current = getSavedRecipients();
  const map = new Map<string, RecipientEntry>(
    current.map((entry) => [entry.address.toLowerCase(), entry])
  );

  const existing = map.get(key);
  if (existing) {
    map.set(key, {
      address: checksummed,
      ...((cleanLabel || existing.label) ? { label: cleanLabel || existing.label } : {}),
      transferCount: existing.transferCount + 1,
      lastTransferredAt: Math.max(existing.lastTransferredAt, effectiveTs),
    });
  } else {
    map.set(key, {
      address: checksummed,
      ...(cleanLabel ? { label: cleanLabel } : {}),
      transferCount: 1,
      lastTransferredAt: effectiveTs,
    });
  }

  const sorted = sortRecipients(Array.from(map.values()));
  writeSavedRecipients(sorted);
  return sorted;
}

export function removeSavedRecipient(address: string): RecipientEntry[] {
  const key = typeof address === "string" ? address.trim().toLowerCase() : "";
  const next = getSavedRecipients().filter((entry) => entry.address.toLowerCase() !== key);
  writeSavedRecipients(next);
  return next;
}

export function mergeRecipientsWithHistory(params: {
  saved?: RecipientEntry[];
  history?: HistoryEntry[];
  account?: string;
} = {}): RecipientEntry[] {
  const lowerSelf = params.account ? params.account.trim().toLowerCase() : "";
  const baseSaved = params.saved ?? getSavedRecipients();
  const merged = new Map<string, RecipientEntry>();

  for (const entry of baseSaved) {
    if (!entry?.address || !ethers.isAddress(entry.address)) continue;
    const checksummed = ethers.getAddress(entry.address);
    const key = checksummed.toLowerCase();
    if (lowerSelf && key === lowerSelf) continue;
    merged.set(key, {
      address: checksummed,
      ...(entry.label ? { label: entry.label } : {}),
      transferCount: entry.transferCount,
      lastTransferredAt: normalizeTimestampMs(entry.lastTransferredAt),
    });
  }

  const history = params.history ?? [];
  const initiatedPairs = new Set<string>();
  const historyAgg = new Map<string, { address: string; count: number; latestTs: number; seenTxs: Set<string> }>();

  // First record TransferInitiated so corresponding TransferCompleted for the same (unitId, receiver) isn't double-counted
  for (const h of history) {
    if (h.type === "TransferInitiated" && h.to && ethers.isAddress(h.to)) {
      initiatedPairs.add(`${h.id}:${h.to.toLowerCase()}`);
    }
  }

  history.forEach((h, idx) => {
    if (h.type !== "TransferInitiated" && h.type !== "TransferCompleted") return;
    if (!h.to || !ethers.isAddress(h.to)) return;
    const checksummed = ethers.getAddress(h.to);
    const key = checksummed.toLowerCase();
    if (lowerSelf && key === lowerSelf) return;
    if (lowerSelf && h.from && h.from.toLowerCase() !== lowerSelf) {
      return;
    }

    const pairKey = `${h.id}:${key}`;
    if (h.type === "TransferCompleted" && initiatedPairs.has(pairKey)) {
      const existingHist = historyAgg.get(key);
      const tsMs = normalizeTimestampMs(h.timestamp);
      if (existingHist && tsMs > existingHist.latestTs) {
        existingHist.latestTs = tsMs;
      }
      return;
    }

    const txToken = h.txHash ? `${h.txHash}:${h.id}:${h.type}` : `idx-${idx}-${h.id}`;
    const tsMs = normalizeTimestampMs(h.timestamp);
    const prev = historyAgg.get(key);
    if (prev) {
      if (!prev.seenTxs.has(txToken)) {
        prev.seenTxs.add(txToken);
        prev.count += 1;
      }
      prev.latestTs = Math.max(prev.latestTs, tsMs);
    } else {
      historyAgg.set(key, {
        address: checksummed,
        count: 1,
        latestTs: tsMs,
        seenTxs: new Set([txToken]),
      });
    }
  });

  for (const [key, hist] of historyAgg.entries()) {
    const existing = merged.get(key);
    if (existing) {
      merged.set(key, {
        address: existing.address,
        ...(existing.label ? { label: existing.label } : {}),
        transferCount: Math.max(existing.transferCount, hist.count),
        lastTransferredAt: Math.max(existing.lastTransferredAt, hist.latestTs),
      });
    } else {
      merged.set(key, {
        address: hist.address,
        transferCount: hist.count,
        lastTransferredAt: hist.latestTs,
      });
    }
  }

  return sortRecipients(Array.from(merged.values()));
}
