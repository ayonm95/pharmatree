"use client";

import React, { useEffect, useRef } from "react";
import {
  Check,
  Loader2,
  ExternalLink,
  ShieldCheck,
  Lock,
  Send,
  Database,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  RefreshCw,
} from "lucide-react";
import { formatAddress } from "@/lib/format";
import type { DispenseState } from "@/lib/pos/dispenseMachine";

export interface TransactionProgressModalProps {
  isOpen: boolean;
  currentStep?: 1 | 2 | 3 | 4;
  txHash?: string;
  onClose?: () => void;
  error?: string | null;
  state?: DispenseState;
  onResolveStatus?: () => void;
  isResolvingStatus?: boolean;
  resolveStatusNotice?: string | null;
}

interface StepDef {
  number: 1 | 2 | 3 | 4;
  title: string;
  detail: string;
  icon: React.ComponentType<{ size?: number; className?: string; style?: React.CSSProperties }>;
}

const STEPS: StepDef[] = [
  {
    number: 1,
    title: "Locking Inventory Unit",
    detail: "Distributed Redis lock & concurrency guard",
    icon: Lock,
  },
  {
    number: 2,
    title: "Submitting Gasless Relayed Transaction",
    detail: "EIP-712 meta-transaction dispatched to relayer",
    icon: Send,
  },
  {
    number: 3,
    title: "Waiting for Sepolia Blockchain Finality (~12s)",
    detail: "Mining transaction on Ethereum Sepolia ledger",
    icon: ShieldCheck,
  },
  {
    number: 4,
    title: "Synchronizing Neon Ledger & Local State",
    detail: "Postgres provenance records & stock synchronized",
    icon: Database,
  },
];

export function TransactionProgressModal({
  isOpen,
  currentStep,
  txHash,
  onClose,
  error,
  state,
  onResolveStatus,
  isResolvingStatus = false,
  resolveStatusNotice,
}: TransactionProgressModalProps) {
  const modalRef = useRef<HTMLDivElement>(null);

  const isUnknown = state?.kind === "unknown";
  const isComplete = state ? state.kind === "confirmed" : (currentStep === 4 && !error);
  const isError = state ? state.kind === "failed" : Boolean(error);
  const effectiveStep: 1 | 2 | 3 | 4 = state
    ? state.kind === "in_flight"
      ? state.step
      : isComplete
      ? 4
      : isUnknown
      ? 3
      : 1
    : (currentStep ?? 1);
  const effectiveTxHash = (state && "txHash" in state && state.txHash) || txHash;
  const effectiveError = (state && state.kind === "failed" && state.code) || error;
  const unknownReason = state?.kind === "unknown" ? state.reason : undefined;

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && (isComplete || isError) && !isUnknown && onClose) {
        onClose();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, isComplete, isError, isUnknown, onClose]);

  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tx-progress-title"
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
      className="fade-in"
    >
      <div
        ref={modalRef}
        tabIndex={-1}
        style={{
          width: "100%",
          maxWidth: "480px",
          backgroundColor: "var(--color-bg-surface)",
          border: "1px solid var(--color-border-default)",
          borderRadius: "var(--radius-surface)",
          boxShadow: "var(--shadow-md)",
          overflow: "hidden",
          outline: "none",
          transform: "translate3d(0, 0, 0)",
        }}
      >
        {/* Modal Header */}
        <div
          style={{
            padding: "var(--space-5) var(--space-6)",
            borderBottom: "1px solid var(--color-border-default)",
            backgroundColor: isUnknown
              ? "var(--color-warning-subtle, rgba(245, 158, 11, 0.15))"
              : isError
              ? "var(--color-danger-subtle)"
              : isComplete
              ? "var(--color-success-subtle)"
              : "var(--color-bg-subtle)",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
            <div
              style={{
                width: "36px",
                height: "36px",
                borderRadius: "var(--radius-pill)",
                backgroundColor: isUnknown
                  ? "var(--color-warning, #d97706)"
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
              className={effectiveStep === 3 && !isComplete && !isError && !isUnknown ? "radar-pulse" : undefined}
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
                id="tx-progress-title"
                style={{
                  margin: 0,
                  fontSize: "var(--text-base)",
                  fontWeight: 700,
                  color: isUnknown
                    ? "var(--color-warning-fg, #b45309)"
                    : isError
                    ? "var(--color-danger-fg)"
                    : "var(--color-text-main)",
                }}
              >
                {isUnknown
                  ? "Transaction Status Unknown"
                  : isError
                  ? "Transaction Failed"
                  : isComplete
                  ? "Transaction Confirmed"
                  : "Processing On-Chain Sale"}
              </h2>
              <p
                style={{
                  margin: "2px 0 0 0",
                  fontSize: "var(--text-xs)",
                  color: isUnknown
                    ? "var(--color-warning-fg, #b45309)"
                    : isError
                    ? "var(--color-danger-fg)"
                    : isComplete
                    ? "var(--color-success-fg)"
                    : "var(--color-text-muted)",
                }}
              >
                {isUnknown
                  ? "Outcome uncertain — request timed out, connection dropped, or server returned an ambiguous status (409/5xx)"
                  : isError
                  ? "Blockchain settlement or inventory lock failed"
                  : isComplete
                  ? "Dispensing recorded on Sepolia & Neon ledger"
                  : `Step ${effectiveStep} of 4: Blockchain settlement in progress`}
              </p>
            </div>
          </div>
        </div>

        {/* Unknown State Warning Card */}
        {isUnknown && (
          <>
            <div
              role="alert"
              aria-live="assertive"
              style={{
                margin: "var(--space-4) var(--space-6) 0 var(--space-6)",
                padding: "var(--space-3) var(--space-4)",
                backgroundColor: "var(--color-warning-subtle, rgba(245, 158, 11, 0.12))",
                border: "1px solid var(--color-warning-border, rgba(245, 158, 11, 0.4))",
                borderRadius: "var(--radius-control)",
                display: "flex",
                alignItems: "flex-start",
                gap: "var(--space-3)",
              }}
            >
              <AlertTriangle size={18} style={{ color: "var(--color-warning-fg, #b45309)", flexShrink: 0, marginTop: "2px" }} />
              <div style={{ flex: 1 }}>
                <div
                  style={{
                    fontSize: "var(--text-xs)",
                    fontWeight: 700,
                    color: "var(--color-warning-fg, #b45309)",
                    textTransform: "uppercase",
                    letterSpacing: "0.05em",
                  }}
                >
                  Warning: Status Ambiguous
                </div>
                <div
                  style={{
                    marginTop: "2px",
                    fontSize: "var(--text-sm)",
                    color: "var(--color-warning-fg, #92400e)",
                    lineHeight: "var(--line-sm)",
                  }}
                >
                  Sale may have already executed on Sepolia. Re-dispensing is locked to prevent double-charging or inventory desync. Please check on-chain transaction status.
                  {unknownReason && (
                    <div style={{ marginTop: "4px", fontSize: "var(--text-xs)", opacity: 0.85, fontFamily: "var(--font-mono)" }}>
                      Reason: {unknownReason}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {resolveStatusNotice && (
              <div
                role="status"
                aria-live="polite"
                data-testid="pos-resolve-status-notice"
                style={{
                  margin: "var(--space-3) var(--space-6) 0 var(--space-6)",
                  padding: "var(--space-3) var(--space-4)",
                  backgroundColor: "var(--color-warning-subtle, rgba(245, 158, 11, 0.16))",
                  border: "1px solid var(--color-warning-border, rgba(245, 158, 11, 0.55))",
                  borderRadius: "var(--radius-control)",
                  fontSize: "var(--text-xs)",
                  fontWeight: 600,
                  color: "var(--color-warning-fg, #92400e)",
                  lineHeight: "var(--line-sm)",
                }}
              >
                {resolveStatusNotice}
              </div>
            )}
          </>
        )}

        {/* Error Details Card */}
        {isError && (
          <div
            role="alert"
            aria-live="assertive"
            style={{
              margin: "var(--space-4) var(--space-6) 0 var(--space-6)",
              padding: "var(--space-3) var(--space-4)",
              backgroundColor: "var(--color-danger-subtle)",
              border: "1px solid var(--color-danger-border)",
              borderRadius: "var(--radius-control)",
              display: "flex",
              alignItems: "flex-start",
              gap: "var(--space-3)",
            }}
          >
            <AlertCircle size={18} style={{ color: "var(--color-danger-fg)", flexShrink: 0, marginTop: "2px" }} />
            <div style={{ flex: 1 }}>
              <div
                style={{
                  fontSize: "var(--text-xs)",
                  fontWeight: 700,
                  color: "var(--color-danger-fg)",
                  textTransform: "uppercase",
                  letterSpacing: "0.05em",
                }}
              >
                Failure Reason
              </div>
              <div
                style={{
                  marginTop: "2px",
                  fontSize: "var(--text-sm)",
                  color: "var(--color-danger-fg)",
                  wordBreak: "break-word",
                  lineHeight: "var(--line-sm)",
                }}
              >
                {effectiveError}
              </div>
            </div>
          </div>
        )}

        {/* Steps List */}
        <div style={{ padding: "var(--space-6)", display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
          {STEPS.map((step, idx) => {
            const isFinished = !isError && !isUnknown ? (effectiveStep > step.number || isComplete) : (effectiveStep > step.number && !isUnknown);
            const isFailed = isError && effectiveStep === step.number;
            const isStepUnknown = isUnknown && step.number === effectiveStep;
            const isCurrent = effectiveStep === step.number && !isComplete && !isError && !isUnknown;
            const isPending = effectiveStep < step.number;
            const StepIcon = step.icon;

            return (
              <div key={step.number} style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-3)", position: "relative" }}>
                {/* Vertical Connector Line */}
                {idx < STEPS.length - 1 && (
                  <div
                    style={{
                      position: "absolute",
                      left: "15px",
                      top: "32px",
                      bottom: "-16px",
                      width: "2px",
                      backgroundColor: isFinished ? "var(--color-success)" : "var(--color-border-default)",
                      transition: "background-color 300ms ease",
                    }}
                    aria-hidden="true"
                  />
                )}

                {/* Step Indicator Circle */}
                <div
                  style={{
                    width: "32px",
                    height: "32px",
                    borderRadius: "var(--radius-pill)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    flexShrink: 0,
                    zIndex: 1,
                    backgroundColor: isFinished
                      ? "var(--color-success)"
                      : isFailed
                      ? "var(--color-danger)"
                      : isStepUnknown
                      ? "var(--color-warning, #d97706)"
                      : isCurrent
                      ? "var(--color-primary)"
                      : "var(--color-bg-muted)",
                    color: isFinished || isFailed || isStepUnknown || isCurrent ? "#ffffff" : "var(--color-text-subtle)",
                    border: isPending ? "1px solid var(--color-border-default)" : "none",
                    transition: "all 250ms ease",
                  }}
                  className={isCurrent && step.number === 3 && !isError && !isUnknown ? "radar-pulse" : undefined}
                >
                  {isFinished ? (
                    <Check size={16} strokeWidth={3} />
                  ) : isFailed ? (
                    <AlertCircle size={16} />
                  ) : isStepUnknown ? (
                    <AlertTriangle size={16} />
                  ) : isCurrent ? (
                    <StepIcon size={16} />
                  ) : (
                    <span style={{ fontSize: "var(--text-xs)", fontWeight: 700 }}>{step.number}</span>
                  )}
                </div>

                {/* Step Text Details */}
                <div style={{ flex: 1, paddingTop: "2px" }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span
                      style={{
                        fontSize: "var(--text-sm)",
                        fontWeight: isCurrent || isFailed || isStepUnknown ? 700 : isFinished ? 600 : 500,
                        color: isFailed
                          ? "var(--color-danger-fg)"
                          : isStepUnknown
                          ? "var(--color-warning-fg, #b45309)"
                          : isCurrent
                          ? "var(--color-primary)"
                          : isFinished
                          ? "var(--color-text-main)"
                          : "var(--color-text-muted)",
                      }}
                    >
                      {step.title}
                    </span>
                    {isFailed && (
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          color: "var(--color-danger-fg)",
                          backgroundColor: "var(--color-danger-subtle)",
                          border: "1px solid var(--color-danger-border)",
                          padding: "2px 8px",
                          borderRadius: "var(--radius-pill)",
                        }}
                      >
                        Failed
                      </span>
                    )}
                    {isStepUnknown && (
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          color: "var(--color-warning-fg, #b45309)",
                          backgroundColor: "var(--color-warning-subtle, rgba(245, 158, 11, 0.15))",
                          border: "1px solid var(--color-warning-border, rgba(245, 158, 11, 0.4))",
                          padding: "2px 8px",
                          borderRadius: "var(--radius-pill)",
                        }}
                      >
                        Ambiguous
                      </span>
                    )}
                    {isCurrent && (
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          color: "var(--color-primary)",
                          backgroundColor: "var(--color-primary-subtle)",
                          padding: "2px 8px",
                          borderRadius: "var(--radius-pill)",
                        }}
                      >
                        Active
                      </span>
                    )}
                    {isFinished && (
                      <span
                        style={{
                          fontSize: "11px",
                          fontWeight: 700,
                          color: "var(--color-success)",
                        }}
                      >
                        ✓ Done
                      </span>
                    )}
                  </div>
                  <p style={{ margin: "2px 0 0 0", fontSize: "var(--text-xs)", color: isFailed ? "var(--color-danger-fg)" : isStepUnknown ? "var(--color-warning-fg, #b45309)" : "var(--color-text-muted)" }}>
                    {step.detail}
                  </p>

                  {/* Active Step 3 Shimmer Bar (Sepolia finality wait) */}
                  {isCurrent && step.number === 3 && !isError && !isUnknown && (
                    <div
                      style={{
                        marginTop: "var(--space-2)",
                        height: "4px",
                        backgroundColor: "var(--color-bg-muted)",
                        borderRadius: "var(--radius-pill)",
                        overflow: "hidden",
                        position: "relative",
                      }}
                    >
                      <div
                        style={{
                          position: "absolute",
                          inset: 0,
                          background: "linear-gradient(90deg, transparent, var(--color-primary), transparent)",
                          width: "60%",
                        }}
                        className="sync-shimmer"
                      />
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {/* Transaction Hash Reference */}
        {effectiveTxHash && (
          <div
            style={{
              padding: "var(--space-3) var(--space-6)",
              backgroundColor: "var(--color-bg-muted)",
              borderTop: "1px solid var(--color-border-default)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
            }}
          >
            <div style={{ display: "flex", flexDirection: "column" }}>
              <span style={{ fontSize: "11px", color: "var(--color-text-muted)", textTransform: "uppercase", fontWeight: 600 }}>
                Sepolia Tx Hash
              </span>
              <span style={{ fontSize: "var(--text-xs)", fontFamily: "var(--font-mono)", color: "var(--color-text-main)" }}>
                {formatAddress(effectiveTxHash)}
              </span>
            </div>
            <a
              href={`https://sepolia.etherscan.io/tx/${effectiveTxHash}`}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "4px",
                fontSize: "var(--text-xs)",
                color: "var(--color-primary)",
                fontWeight: 600,
                textDecoration: "none",
              }}
            >
              <span>Explorer</span>
              <ExternalLink size={13} />
            </a>
          </div>
        )}

        {/* Footer Action */}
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
                  padding: "0 var(--space-5)",
                  backgroundColor: "var(--color-warning, #d97706)",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "var(--radius-control)",
                  fontSize: "var(--text-sm)",
                  fontWeight: 600,
                  cursor: isResolvingStatus ? "not-allowed" : "pointer",
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "var(--space-2)",
                  opacity: isResolvingStatus ? 0.7 : 1,
                  transition: "opacity var(--duration-fast) var(--ease-default)",
                }}
              >
                {isResolvingStatus ? (
                  <>
                    <Loader2 size={16} style={{ animation: "spin 1.2s linear infinite" }} />
                    <span>Checking On-Chain Status...</span>
                  </>
                ) : (
                  <>
                    <RefreshCw size={16} />
                    <span>Check On-Chain Status</span>
                  </>
                )}
              </button>
            )}

            {!isUnknown && (isComplete || isError) && onClose && (
              <button
                type="button"
                onClick={onClose}
                style={{
                  height: "38px",
                  padding: "0 var(--space-5)",
                  backgroundColor: isComplete
                    ? "var(--color-success)"
                    : isError
                    ? "var(--color-danger)"
                    : "var(--color-text-main)",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: "var(--radius-control)",
                  fontSize: "var(--text-sm)",
                  fontWeight: 600,
                  cursor: "pointer",
                  transition: "opacity var(--duration-fast) var(--ease-default)",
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
