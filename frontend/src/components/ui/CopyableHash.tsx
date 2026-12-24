"use client";

import React, { useState } from "react";
import { Copy, Check } from "lucide-react";
import { formatAddress } from "@/lib/format";

export function CopyableHash({ hash = "", truncateLength = 4 }: { hash?: string; truncateLength?: number }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(hash);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked: the full value is still in the title.
    }
  };

  return (
    <span className="hash" title={hash}>
      {formatAddress(hash, truncateLength)}
      {hash && (
        <button type="button" onClick={handleCopy} aria-label={copied ? "Copied" : `Copy ${hash}`}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        </button>
      )}
    </span>
  );
}
