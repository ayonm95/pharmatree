"use client";

import React, { useEffect } from "react";
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  Loader2,
  RefreshCw,
} from "lucide-react";
import { formatAddress } from "@/lib/format";
import type { OperationState } from "@/lib/v3/operationMachine";

export interface V3OperationModalProps {
  isOpen: boolean;
  state: OperationState;
  title?: string;
  onClose?: () => void;
  onResolveStatus?: () => void;
  isResolvingStatus?: boolean;
  resolveNotice?: string | null;
}

const OP_STEPS = [
  { num: 1 as const, title: "Acquiring Operation Lock", detail: "Idempotency reservation & concurrency guard" },
  { num: 2 as const, title: "Relaying Signed Transaction", detail: "Submitting PharmaTreeV3 transaction" },
  { num: 3 as const, title: "Awaiting Blockchain Finality", detail: "Confirming receipt & event logs" },
  { num: 4 as const, title: "Ledger Synchronized", detail: "On-chain & Postgres projections updated" },
];

export function V3OperationModal({
  isOpen,
  state,
  title = "Blockchain Operation",
  onClose,
  onResolveStatus,
  isResolvingStatus = false,
  resolveNotice,
}: V3OperationModalProps) {
  const isUnknown = state.kind === "unknown";
  const isComplete = state.kind === "confirmed";
  const isError = state.kind === "failed";
  const effectiveStep: 1 | 2 | 3 | 4 =
    state.kind === "in_flight"
      ? state.step
      : isComplete
      ? 4
      : isUnknown
      ? 3
      : 1;
  const txHash = state.kind === "confirmed" || state.kind === "unknown" ? state.txHash : undefined;

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (isComplete || isError) && !isUnknown && onClose) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isComplete, isError, isUnknown, onClose]);

  if (!isOpen || state.kind === "idle") return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="v3-op-modal-title"
      data-testid="v3-operation-modal"
      style={{
        position: "fixed",
        inset: 0,
        zIndex: "var(--z-modal)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "var(--space-4)",
        backgroundColor: "rgba(15, 23, 42, 0.65)",
        backdropFilter: "blur(6px)",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "480px",
          backgroundColor: "var(--color-bg-surface)",
          border: "1px solid var(--color-border-default)",
          borderRadius: "var(--radius-surface)",
          boxShadow: "var(--shadow-md)",
          overflow: "hidden",
        }}
      >
        <div
          style={{
            padding: "var(--space-5) var(--space-6)",
            borderBottom: "1px solid var(--color-border-default)",
            backgroundColor: isUnknown
              ? "var(--color-warning-subtle)"
              : isError
              ? "var(--color-danger-subtle)"
              : isComplete
              ? "var(--color-success-subtle)"
              : "var(--color-bg-subtle)",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
          }}
        >
          <div
            style={{
              width: "36px",
              height: "36px",
              borderRadius: "var(--radius-pill)",
              backgroundColor: isUnknown
                ? "var(--color-warning)"
                : isError
                ? "var(--color-danger)"
                : isComplete
                ? "var(--color-success)"
                : "var(--color-primary)",
              color: "#ffffff",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {isUnknown ? (
              <AlertTriangle size={20} />
            ) : isError ? (
              <AlertCircle size={20} />
            ) : isComplete ? (
              <CheckCircle2 size={20} />
            ) : (
              <Loader2 size={20} style={{ animation: "spin 1.2s linear infinite" }} />
            )}
          </div>
          <div>
            <h2
              id="v3-op-modal-title"
              style={{
                margin: 0,
                fontSize: "var(--text-base)",
                fontWeight: 700,
                color: isUnknown
                  ? "var(--color-warning-fg)"
                  : isError
                  ? "var(--color-danger-fg)"
                  : "var(--color-text-main)",
              }}
            >
              {isUnknown
                ? "Operation Status Unknown"
                : isError
                ? "Operation Failed"
                : isComplete
                ? "Operation Confirmed"
                : title}
            </h2>
            <p style={{ margin: "2px 0 0", fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
              {isUnknown
                ? "Network timeout or ambiguous server response — re-submission blocked until resolved"
                : isError
                ? "Transaction did not execute on-chain"
                : isComplete
                ? "Confirmed on-chain"
                : `Step ${effectiveStep} of 4 in progress`}
            </p>
          </div>
        </div>

        {isUnknown && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="v3-op-unknown-alert"
            style={{
              margin: "var(--space-4) var(--space-6) 0",
              padding: "var(--space-3) var(--space-4)",
              backgroundColor: "var(--color-warning-subtle)",
              border: "1px solid var(--color-warning-border)",
              borderRadius: "var(--radius-control)",
              fontSize: "var(--text-xs)",
              color: "var(--color-warning-fg)",
            }}
          >
            <strong>Ambiguous Outcome ({state.reason}):</strong> The transaction may have been broadcast. Click &quot;Check Operation Status&quot; before retrying.
            {resolveNotice && (
              <div style={{ marginTop: "6px", fontWeight: 600 }} data-testid="v3-op-resolve-notice">
                {resolveNotice}
              </div>
            )}
          </div>
        )}

        {isError && (
          <div
            role="alert"
            aria-live="assertive"
            data-testid="v3-op-error-alert"
            style={{
              margin: "var(--space-4) var(--space-6) 0",
              padding: "var(--space-3) var(--space-4)",
              backgroundColor: "var(--color-danger-subtle)",
              border: "1px solid var(--color-danger-border)",
              borderRadius: "var(--radius-control)",
              fontSize: "var(--text-xs)",
              color: "var(--color-danger-fg)",
            }}
          >
            <strong>{state.code}:</strong> {state.message || "Operation failed before execution."}
          </div>
        )}

        <div style={{ padding: "var(--space-5) var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
          {OP_STEPS.map((s) => {
            const done = !isError && !isUnknown && (effectiveStep > s.num || isComplete);
            const failed = isError && effectiveStep === s.num;
            const ambig = isUnknown && effectiveStep === s.num;
            const active = !isComplete && !isError && !isUnknown && effectiveStep === s.num;
            return (
              <div key={s.num} style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                <div
                  style={{
                    width: "26px",
                    height: "26px",
                    borderRadius: "var(--radius-pill)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "12px",
                    fontWeight: 700,
                    backgroundColor: done
                      ? "var(--color-success)"
                      : failed
                      ? "var(--color-danger)"
                      : ambig
                      ? "var(--color-warning)"
                      : active
                      ? "var(--color-primary)"
                      : "var(--color-bg-muted)",
                    color: done || failed || ambig || active ? "#ffffff" : "var(--color-text-muted)",
                    flexShrink: 0,
                  }}
                >
                  {done ? <Check size={14} /> : s.num}
                </div>
                <div>
                  <div style={{ fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--color-text-main)" }}>
                    {s.title}
                  </div>
                  <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>{s.detail}</div>
                </div>
              </div>
            );
          })}
        </div>

        {txHash && (
          <div
            style={{
              padding: "var(--space-3) var(--space-6)",
              backgroundColor: "var(--color-bg-muted)",
              borderTop: "1px solid var(--color-border-default)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              fontSize: "var(--text-xs)",
            }}
          >
            <span style={{ fontFamily: "var(--font-mono)" }}>Tx: {formatAddress(txHash)}</span>
            <a
              href={`https://sepolia.etherscan.io/tx/${txHash}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{ color: "var(--color-primary)", fontWeight: 600, display: "inline-flex", alignItems: "center", gap: "4px" }}
            >
              Explorer <ExternalLink size={12} />
            </a>
          </div>
        )}

        {(isComplete || isError || isUnknown) && (
          <div
            style={{
              padding: "var(--space-4) var(--space-6)",
              borderTop: "1px solid var(--color-border-default)",
              display: "flex",
              justifyContent: "flex-end",
              gap: "var(--space-3)",
            }}
          >
            {isUnknown && onResolveStatus && (
              <button
                type="button"
                onClick={onResolveStatus}
                disabled={isResolvingStatus}
                style={{
                  height: "38px",
                  padding: "0 var(--space-4)",
                  backgroundColor: "var(--color-warning)",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "var(--radius-control)",
                  fontSize: "var(--text-sm)",
                  fontWeight: 600,
                  cursor: isResolvingStatus ? "not-allowed" : "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                }}
              >
                <RefreshCw size={15} />
                <span>{isResolvingStatus ? "Checking Status..." : "Check Operation Status"}</span>
              </button>
            )}
            {!isUnknown && onClose && (
              <button
                type="button"
                onClick={onClose}
                style={{
                  height: "38px",
                  padding: "0 var(--space-4)",
                  backgroundColor: isComplete ? "var(--color-success)" : "var(--color-danger)",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "var(--radius-control)",
                  fontSize: "var(--text-sm)",
                  fontWeight: 600,
                  cursor: "pointer",
                }}
              >
                {isComplete ? "Done" : "Dismiss"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
