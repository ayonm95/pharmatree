"use client";

import React, { useEffect, useReducer, useRef, useState } from "react";
import { ethers } from "ethers";
import { V3AppShell } from "./V3AppShell";
import {
  createV3IdempotencyKey,
  executeV3Operation,
  getDefaultRoleActors,
  signForwardRequestWithBrowserWallet,
} from "./v3Client";
import { createInitialOperationState, operationReducer } from "@/lib/v3/operationMachine";
import { MAX_QA_UNITS_PER_CALL, parseUnitHashes } from "@/lib/v3/qaUnitHashes";
import { useChainData } from "@/hooks/useChainData";

const inputStyle: React.CSSProperties = {
  width: "100%",
  padding: "var(--space-2)",
  borderRadius: "var(--radius-control)",
  border: "1px solid var(--color-border-default)",
  backgroundColor: "var(--color-bg-surface)",
  color: "var(--color-text-main)",
  fontFamily: "var(--font-mono, monospace)",
  fontSize: "var(--text-sm)",
};

const sectionStyle: React.CSSProperties = {
  border: "1px solid var(--color-border-default)",
  borderRadius: "var(--radius-card, 8px)",
  backgroundColor: "var(--color-bg-surface)",
  padding: "var(--space-4)",
  display: "flex",
  flexDirection: "column",
  gap: "var(--space-3)",
};

export function QaWorkspace() {
  const defaults = getDefaultRoleActors();
  const { account, role, roleResolved, connectWallet, connected } = useChainData();
  const [actorAddress, setActorAddress] = useState<string>(defaults.qa);
  const [hashesText, setHashesText] = useState("");
  const [reason, setReason] = useState("");
  const [evidence, setEvidence] = useState("");
  const [feedback, setFeedback] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [opState, dispatchOp] = useReducer(
    operationReducer,
    undefined,
    () => createInitialOperationState("quarantine")
  );
  const attemptIdRef = useRef(0);

  // Once a QA wallet is connected, act as that wallet instead of the configured default.
  useEffect(() => {
    if (account && role.qa) setActorAddress(account);
  }, [account, role.qa]);

  const busy = opState.kind === "in_flight";

  const run = async (kind: "quarantine" | "release") => {
    setFeedback(null);
    const parsed = parseUnitHashes(hashesText);
    if ("error" in parsed) {
      setFeedback({ tone: "error", text: parsed.error });
      return;
    }
    const hashes = parsed.hashes;
    let method: string;
    let args: unknown[];
    let url: string;
    let op: "quarantine" | "release_quarantine";
    let body: Record<string, unknown>;

    if (kind === "quarantine") {
      const text = reason.trim();
      if (!text) {
        setFeedback({ tone: "error", text: "Enter a reason for the quarantine." });
        return;
      }
      const reasonHash = ethers.keccak256(ethers.toUtf8Bytes(text)).toLowerCase();
      method = "quarantine";
      args = [hashes, reasonHash];
      url = "/api/v3/qa/quarantine";
      op = "quarantine";
      body = { actorAddress, unitHashes: hashes, reason: text };
    } else {
      const text = evidence.trim();
      if (!text) {
        setFeedback({ tone: "error", text: "Enter the evidence reference for the release." });
        return;
      }
      const evidenceHash = ethers.keccak256(ethers.toUtf8Bytes(text)).toLowerCase();
      method = "releaseQuarantine";
      args = [hashes, evidenceHash];
      url = "/api/v3/qa/release-quarantine";
      op = "release_quarantine";
      body = { actorAddress, unitHashes: hashes, evidence: text };
    }

    const attemptId = ++attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey(op);
    const forwardRequest = await signForwardRequestWithBrowserWallet({
      actorAddress,
      method,
      args,
    }).catch(() => undefined);

    const result = await executeV3Operation({
      url,
      body: { ...body, ...(forwardRequest ? { forwardRequest } : {}) },
      op,
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (result.ok) {
      const verb = kind === "quarantine" ? "Quarantined" : "Released";
      setFeedback({ tone: "ok", text: `${verb} ${hashes.length} unit(s).` });
      setHashesText("");
    } else if (result.unknown) {
      setFeedback({
        tone: "error",
        text: "The outcome is unknown. Check the unit status before retrying.",
      });
    } else {
      setFeedback({
        tone: "error",
        text: result.data?.message || `Request failed${result.status ? ` (${result.status})` : ""}.`,
      });
    }
  };

  const gate = !connected || !account ? (
    <div style={sectionStyle}>
      <p style={{ margin: 0, color: "var(--color-text-main)" }}>Connect the QA wallet to continue.</p>
      <button type="button" onClick={() => connectWallet()} style={{ alignSelf: "flex-start" }}>
        Connect wallet
      </button>
    </div>
  ) : roleResolved && !role.qa ? (
    <div style={sectionStyle}>
      <p style={{ margin: 0, color: "var(--color-text-main)" }}>
        This wallet does not hold QA_ROLE, so it cannot quarantine or release units.
      </p>
    </div>
  ) : null;

  return (
    <V3AppShell
      activeMode="qa"
      badgeLabel="QA"
      soundEnabled={soundEnabled}
      onToggleSound={() => setSoundEnabled((s) => !s)}
      busy={busy}
      actorAddress={actorAddress}
      onActorChange={setActorAddress}
    >
      <div>
        <h1 style={{ margin: 0, fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--color-text-main)" }}>
          QA: Quarantine and Release Units
        </h1>
        <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
          Paste the unit hashes (up to {MAX_QA_UNITS_PER_CALL}). Quarantine stops a unit from moving or selling; release clears it.
        </p>
      </div>

      {gate}

      {!gate && (
        <>
          <div style={sectionStyle}>
            <label style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)", fontWeight: 600 }}>
              Unit hashes (bytes32, one per line)
              <textarea
                value={hashesText}
                onChange={(e) => setHashesText(e.target.value)}
                rows={5}
                placeholder="0x…"
                style={{ ...inputStyle, marginTop: "var(--space-1)" }}
              />
            </label>
          </div>

          <div style={sectionStyle}>
            <h2 style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--color-text-main)" }}>Quarantine</h2>
            <label style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>
              Reason (hashed on-chain)
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                style={{ ...inputStyle, marginTop: "var(--space-1)" }}
              />
            </label>
            <button type="button" disabled={busy} onClick={() => run("quarantine")} style={{ alignSelf: "flex-start" }}>
              Quarantine units
            </button>
          </div>

          <div style={sectionStyle}>
            <h2 style={{ margin: 0, fontSize: "var(--text-base)", color: "var(--color-text-main)" }}>Release</h2>
            <label style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>
              Evidence reference (hashed on-chain)
              <input
                value={evidence}
                onChange={(e) => setEvidence(e.target.value)}
                style={{ ...inputStyle, marginTop: "var(--space-1)" }}
              />
            </label>
            <button type="button" disabled={busy} onClick={() => run("release")} style={{ alignSelf: "flex-start" }}>
              Release units
            </button>
          </div>

          {feedback && (
            <p
              role="status"
              style={{
                margin: 0,
                fontSize: "var(--text-sm)",
                color: feedback.tone === "ok" ? "var(--color-success, #0a7a3d)" : "var(--color-danger, #b42318)",
              }}
            >
              {feedback.text}
            </p>
          )}
        </>
      )}
    </V3AppShell>
  );
}
