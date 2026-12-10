"use client";

import React, { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Scan,
  ShieldAlert,
} from "lucide-react";
import { useHardwareBarcodeScanner } from "@/hooks/useHardwareBarcodeScanner";
import { playBeepSuccess, playClickSound, playSirenAlarm, triggerHaptic } from "@/lib/audio-alerts";
import { formatAddress } from "@/lib/format";
import {
  canStartOperation,
  createInitialOperationState,
  operationReducer,
  type OperationState,
} from "@/lib/v3/operationMachine";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { V3AppShell } from "./V3AppShell";
import { V3OperationModal } from "./V3OperationModal";
import {
  buildV3Headers,
  createV3IdempotencyKey,
  executeV3Operation,
  getDefaultRoleActors,
  parseScannedBoxInput,
  parseScannedUnitInput,
  resolveV3OperationStatus,
  signReceiveBoxWithBrowserWallet,
} from "./v3Client";

type ReceiveMode = "VERIFIED" | "SAMPLED" | "ACCEPT_ALL";

interface ReceiveBoxState {
  boxId: string;
  sscc: string | null;
  status: string;
  memberCount: number;
  batchId: number;
  owner: string;
  intendedReceiver: string | null;
  recalled: boolean;
}

interface ReceiveSessionState {
  sessionId: string;
  boxId: string;
  receiverAddress: string;
  mode: ReceiveMode;
  sampledTargets: string[];
  scannedUnits: string[];
  expectedCount: number;
  status: string;
}

export function ReceiveWorkspace() {
  const defaultActors = getDefaultRoleActors();
  const [receiverAddress, setReceiverAddress] = useState<string>(defaultActors.handler);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [boxInput, setBoxInput] = useState("");
  const [boxInfo, setBoxInfo] = useState<ReceiveBoxState | null>(null);
  const [boxError, setBoxError] = useState<string | null>(null);
  const [loadingBox, setLoadingBox] = useState(false);

  const [mode, setMode] = useState<ReceiveMode>("VERIFIED");
  const [session, setSession] = useState<ReceiveSessionState | null>(null);
  const [missingUnits, setMissingUnits] = useState<string[]>([]);
  const [sampledRemaining, setSampledRemaining] = useState<string[]>([]);
  const [openingSession, setOpeningSession] = useState(false);

  const [unitInput, setUnitInput] = useState("");
  const [isScanningUnit, setIsScanningUnit] = useState(false);
  const [scanAlarm, setScanAlarm] = useState<{ code: string; message: string; incidentId?: string } | null>(null);
  const [lastMatchNotice, setLastMatchNotice] = useState<string | null>(null);

  const [showFinishDialog, setShowFinishDialog] = useState(false);
  const [exceptionReason, setExceptionReason] = useState("");
  const [useManagedSigner, setUseManagedSigner] = useState(true);

  const [opState, dispatchOp] = useReducer(
    operationReducer,
    undefined,
    () => createInitialOperationState("receive")
  );
  const opStateRef = useRef<OperationState>(opState);
  useEffect(() => {
    opStateRef.current = opState;
  }, [opState]);
  const attemptIdRef = useRef(0);
  const [showOpModal, setShowOpModal] = useState(false);
  const [isResolvingStatus, setIsResolvingStatus] = useState(false);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);
  const [receivedReceipt, setReceivedReceipt] = useState<{
    boxId: string;
    acceptedCount: number;
    exceptionUnits: string[];
    txHash?: string;
  } | null>(null);

  // 1200ms identical-payload debounce + 250ms optical bounce filter
  const lastScanTimeRef = useRef(0);
  const lastScanPayloadRef = useRef("");
  const scanLockRef = useRef(false);

  const refreshSession = useCallback(async (sessionId: string) => {
    try {
      const res = await fetch(`/api/v3/receive/sessions/${encodeURIComponent(sessionId)}`, {
        method: "GET",
        headers: buildV3Headers(),
      });
      if (res.ok) {
        const data = await res.json();
        if (data.session) setSession(data.session);
        if (Array.isArray(data.missingUnits)) setMissingUnits(data.missingUnits);
        if (Array.isArray(data.sampledRemaining)) setSampledRemaining(data.sampledRemaining);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const handleLoadBox = async (rawVal?: string) => {
    const candidate = parseScannedBoxInput(rawVal ?? boxInput);
    setBoxError(null);
    setReceivedReceipt(null);
    if (!candidate) {
      setBoxError("Invalid Box QR URL, Box ID, or 18-digit SSCC.");
      return;
    }

    setLoadingBox(true);
    try {
      const res = await fetch(`/api/v3/boxes/${encodeURIComponent(candidate)}`, {
        method: "GET",
        headers: buildV3Headers(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setBoxInfo(null);
        setBoxError(data?.message || "Box not found.");
        return;
      }
      setBoxInfo({
        boxId: data.boxId,
        sscc: data.sscc ?? null,
        status: String(data.status || "").toUpperCase(),
        memberCount: Number(data.memberCount ?? 0),
        batchId: Number(data.batchId ?? 0),
        owner: data.owner,
        intendedReceiver: data.intendedReceiver ?? null,
        recalled: Boolean(data.recalled),
      });
      setSession(null);
      setMissingUnits([]);
      setSampledRemaining([]);
      setScanAlarm(null);
    } catch (err: any) {
      setBoxError(err?.message || "Failed to fetch box state.");
    } finally {
      setLoadingBox(false);
    }
  };

  const handleOpenSession = async () => {
    if (!boxInfo) return;
    setOpeningSession(true);
    setBoxError(null);
    setScanAlarm(null);
    try {
      const res = await fetch("/api/v3/receive/sessions", {
        method: "POST",
        headers: buildV3Headers(),
        body: JSON.stringify({
          boxId: boxInfo.boxId,
          receiverAddress,
          mode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setBoxError(data?.message || data?.error || "Failed to open receive session.");
        if (soundEnabled) playSirenAlarm();
        return;
      }
      setSession(data.session);
      await refreshSession(data.session.sessionId);
      if (soundEnabled) playBeepSuccess();
    } catch (err: any) {
      setBoxError(err?.message || "Failed to open receive session.");
    } finally {
      setOpeningSession(false);
    }
  };

  const processReceiveUnitScan = useCallback(
    async (rawCode: string) => {
      if (!session || session.status !== "OPEN" || scanLockRef.current) return;
      const trimmed = rawCode.trim();
      if (!trimmed) return;

      const now = Date.now();
      if (trimmed === lastScanPayloadRef.current && now - lastScanTimeRef.current < 1200) {
        return;
      }
      if (now - lastScanTimeRef.current < 250) {
        return;
      }
      lastScanPayloadRef.current = trimmed;
      lastScanTimeRef.current = now;

      const parsed = parseScannedUnitInput(trimmed);
      if (!parsed.unitHash && !(parsed.gtin && parsed.lot && parsed.serial)) {
        setScanAlarm({
          code: "INVALID_BARCODE",
          message: "Could not parse unitHash or GS1 payload from scanned unit.",
        });
        if (soundEnabled) playSirenAlarm();
        return;
      }

      scanLockRef.current = true;
      setIsScanningUnit(true);
      setScanAlarm(null);

      try {
        const res = await fetch(
          `/api/v3/receive/sessions/${encodeURIComponent(session.sessionId)}/scan`,
          {
            method: "POST",
            headers: buildV3Headers(),
            body: JSON.stringify({
              unitHash: parsed.unitHash ?? undefined,
              gtin: parsed.gtin,
              lot: parsed.lot,
              serial: parsed.serial,
              gs1Payload: parsed.gs1Payload,
            }),
          }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.alert || !data.matched) {
          setScanAlarm({
            code: data?.error || data?.reason || "MISMATCH_ALERT",
            message: data?.message || "Scanned unit is NOT an active member of this box!",
            incidentId: data?.incidentId,
          });
          if (soundEnabled) playSirenAlarm();
          triggerHaptic([200, 100, 200, 100, 300]);
          return;
        }

        if (data.session) setSession(data.session);
        setLastMatchNotice(
          `Verified unit ${String(data.unitHash || "").slice(0, 14)}… (${data.scannedCount} / ${data.expectedCount})`
        );
        setUnitInput("");
        await refreshSession(session.sessionId);
        if (soundEnabled) playBeepSuccess();
        triggerHaptic([40, 30, 40]);
      } catch (err: any) {
        setScanAlarm({
          code: "SCAN_NETWORK_ERROR",
          message: err?.message || "Network error during receive unit scan.",
        });
        if (soundEnabled) playSirenAlarm();
      } finally {
        scanLockRef.current = false;
        setIsScanningUnit(false);
      }
    },
    [refreshSession, session, soundEnabled]
  );

  useHardwareBarcodeScanner({
    onScan: (txt) => {
      void processReceiveUnitScan(txt);
    },
    maxIntervalMs: 60,
    enabled: Boolean(session && session.status === "OPEN") && !showFinishDialog && opState.kind !== "in_flight",
  });

  const handleEscalateToVerified = async () => {
    if (!session || session.mode !== "SAMPLED") return;
    try {
      const res = await fetch(
        `/api/v3/receive/sessions/${encodeURIComponent(session.sessionId)}/escalate`,
        {
          method: "POST",
          headers: buildV3Headers(),
          body: JSON.stringify({ action: "escalate" }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.session) {
        setSession(data.session);
        await refreshSession(session.sessionId);
      }
    } catch {
      // ignore
    }
  };

  const handleConfirmFinish = async () => {
    if (!session || !canStartOperation(opState)) return;
    setResolveNotice(null);
    setScanAlarm(null);

    const effectiveReason =
      exceptionReason.trim() ||
      (missingUnits.length > 0 ? "Missing units quarantined on verified receipt" : "");

    let signaturePayload: { signature: string; deadline: number } | undefined;
    if (!useManagedSigner) {
      try {
        signaturePayload = await signReceiveBoxWithBrowserWallet({
          receiverAddress,
          boxId: session.boxId,
          exceptionUnits: session.mode === "VERIFIED" ? missingUnits : [],
          reason: effectiveReason,
        });
      } catch (err: any) {
        const msg =
          err?.code === 4001 || err?.code === "ACTION_REJECTED"
            ? "MetaMask ReceiveBox EIP-712 signature was rejected."
            : err?.message || "MetaMask ReceiveBox EIP-712 signing failed.";
        setShowFinishDialog(false);
        setShowOpModal(false);
        setScanAlarm({
          code: "WALLET_SIGNING_FAILED",
          message: msg,
        });
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([200, 100, 200, 100, 300]);
        return;
      }

      if (!signaturePayload) {
        setShowFinishDialog(false);
        setShowOpModal(false);
        setScanAlarm({
          code: "WALLET_SIGNATURE_REQUIRED",
          message: `MetaMask wallet is unavailable or not connected as intended receiver (${formatAddress(
            receiverAddress
          )}). Connect the receiver MetaMask wallet or enable the tenant managed signer vault.`,
        });
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([200, 100, 200, 100, 300]);
        return;
      }
    }

    setShowFinishDialog(false);
    attemptIdRef.current += 1;
    const attemptId = attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey("receive");
    setShowOpModal(true);

    const result = await executeV3Operation({
      url: `/api/v3/receive/sessions/${encodeURIComponent(session.sessionId)}/finish`,
      body: {
        reason: effectiveReason,
        useManagedSigner,
        ...(signaturePayload ? signaturePayload : {}),
      },
      op: "receive",
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (result.ok) {
      setSession((prev) => (prev ? { ...prev, status: "COMPLETED" } : prev));
      setBoxInfo((prev) =>
        prev ? { ...prev, status: result.data?.boxClosed ? "CLOSED" : "RECEIVED" } : prev
      );
      setReceivedReceipt({
        boxId: session.boxId,
        acceptedCount: Number(result.data?.acceptedCount ?? session.scannedUnits.length),
        exceptionUnits: Array.isArray(result.data?.exceptionUnits)
          ? result.data.exceptionUnits
          : [],
        txHash: result.data?.txHash,
      });
      if (soundEnabled) playBeepSuccess();
    } else if (soundEnabled) {
      playSirenAlarm();
    }
  };

  const handleResolveStatus = async () => {
    if (opStateRef.current.kind !== "unknown" || !opStateRef.current.idempotencyKey) return;
    setIsResolvingStatus(true);
    setResolveNotice(null);
    try {
      const result = await resolveV3OperationStatus({
        idempotencyKey: opStateRef.current.idempotencyKey,
        attemptId: opStateRef.current.attemptId,
        dispatch: dispatchOp,
      });
      setResolveNotice(result.message);
      if (result.outcome === "confirmed" && session) {
        setSession((prev) => (prev ? { ...prev, status: "COMPLETED" } : prev));
        setReceivedReceipt({
          boxId: session.boxId,
          acceptedCount: session.scannedUnits.length,
          exceptionUnits: missingUnits,
          txHash: result.data?.txHash,
        });
        if (soundEnabled) playBeepSuccess();
      }
    } finally {
      setIsResolvingStatus(false);
    }
  };

  const hasMissing = session?.mode === "VERIFIED" && missingUnits.length > 0;

  return (
    <V3AppShell
      activeMode="receive"
      badgeLabel="Receive Boxes"
      soundEnabled={soundEnabled}
      onToggleSound={() => setSoundEnabled((s) => !s)}
      busy={loadingBox || openingSession || isScanningUnit || opState.kind === "in_flight"}
      actorAddress={receiverAddress}
      onActorChange={setReceiverAddress}
    >
      <div>
        <h1 style={{ margin: 0, fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--color-text-main)" }}>
          Receive Shipped Box &amp; Verify Contents
        </h1>
        <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
          Scan the outer Box QR/SSCC, verify member units in Verified mode, isolate swapped units, and quarantine missing exceptions on-chain.
        </p>
      </div>

      {/* Step 1: Scan Box QR */}
      <Card padding="md">
        <h2 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
          1. Scan Box QR or Enter Box ID / SSCC-18
        </h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleLoadBox();
          }}
          style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}
        >
          <input
            type="text"
            value={boxInput}
            onChange={(e) => setBoxInput(e.target.value)}
            placeholder="https://.../box/{boxId}, numeric boxId, or 18-digit SSCC..."
            aria-label="Scan Box QR or SSCC"
            data-testid="receive-box-input"
            style={{
              flex: "1 1 320px",
              height: "42px",
              padding: "0 var(--space-3)",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--color-border-default)",
              backgroundColor: "var(--color-bg-surface)",
              color: "var(--color-text-main)",
              fontSize: "var(--text-sm)",
            }}
          />
          <Button type="submit" variant="primary" size="md" loading={loadingBox} data-testid="receive-load-box-btn">
            Load Box
          </Button>
        </form>

        {boxError && (
          <div role="alert" style={{ marginTop: "var(--space-3)", color: "var(--color-danger-fg)", fontSize: "var(--text-xs)" }}>
            {boxError}
          </div>
        )}

        {boxInfo && (
          <div
            data-testid="receive-box-summary"
            style={{
              marginTop: "var(--space-4)",
              padding: "var(--space-4)",
              borderRadius: "var(--radius-control)",
              backgroundColor: "var(--color-bg-muted)",
              border: "1px solid var(--color-border-default)",
              display: "flex",
              flexDirection: "column",
              gap: "var(--space-3)",
            }}
          >
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "var(--space-3)", fontSize: "var(--text-xs)" }}>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Box ID</span>
                <div style={{ fontWeight: 700, fontFamily: "var(--font-mono)" }}>#{boxInfo.boxId.slice(0, 16)}…</div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Status</span>
                <div style={{ fontWeight: 700 }}>{boxInfo.status}</div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Expected Units</span>
                <div style={{ fontWeight: 700 }}>{boxInfo.memberCount}</div>
              </div>
              <div>
                <span style={{ color: "var(--color-text-muted)" }}>Intended Receiver</span>
                <div style={{ fontWeight: 700, fontFamily: "var(--font-mono)" }}>
                  {boxInfo.intendedReceiver ? formatAddress(boxInfo.intendedReceiver) : "None"}
                </div>
              </div>
            </div>

            {!session && boxInfo.status === "SHIPPED" && (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--space-3)" }}>
                <label htmlFor="receive-mode-select" style={{ fontSize: "var(--text-xs)", fontWeight: 600 }}>
                  Receive Policy Mode:
                </label>
                <select
                  id="receive-mode-select"
                  value={mode}
                  onChange={(e) => setMode(e.target.value as ReceiveMode)}
                  data-testid="receive-mode-select"
                  style={{
                    height: "36px",
                    borderRadius: "var(--radius-control)",
                    border: "1px solid var(--color-border-default)",
                    backgroundColor: "var(--color-bg-surface)",
                    color: "var(--color-text-main)",
                    padding: "0 10px",
                    fontSize: "var(--text-xs)",
                  }}
                >
                  <option value="VERIFIED">VERIFIED (Scan every unit — default)</option>
                  <option value="SAMPLED">SAMPLED (Allow-listed partners only)</option>
                  <option value="ACCEPT_ALL">ACCEPT_ALL (Allow-listed partners only)</option>
                </select>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  loading={openingSession}
                  onClick={() => void handleOpenSession()}
                  data-testid="receive-open-session-btn"
                >
                  Start Receive Session
                </Button>
              </div>
            )}
          </div>
        )}
      </Card>

      {/* Step 2: Active Receive Session */}
      {session && session.status === "OPEN" && (
        <Card padding="md">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "var(--space-3)", marginBottom: "var(--space-3)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
              <Scan size={18} color="var(--color-primary)" />
              <div>
                <h2 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
                  2. Scan Contents ({session.mode} Mode)
                </h2>
                <span data-testid="receive-progress" style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-primary)" }}>
                  {session.scannedUnits.length} / {session.expectedCount} units scanned
                </span>
              </div>
            </div>

            <div style={{ display: "flex", gap: "var(--space-2)" }}>
              {session.mode === "SAMPLED" && (
                <Button type="button" variant="outline" size="sm" onClick={() => void handleEscalateToVerified()}>
                  Escalate to Verified
                </Button>
              )}
              <Button
                type="button"
                variant={hasMissing ? "danger" : "primary"}
                size="md"
                icon={<ClipboardCheck size={16} />}
                onClick={() => setShowFinishDialog(true)}
                data-testid="receive-finish-btn"
              >
                {hasMissing ? `Finish with Exceptions (${missingUnits.length} Missing)` : "Finish Receipt"}
              </Button>
            </div>
          </div>

          {scanAlarm && (
            <div
              role="alert"
              aria-live="assertive"
              data-testid="receive-alarm-banner"
              style={{
                marginBottom: "var(--space-3)",
                padding: "var(--space-4)",
                backgroundColor: "var(--color-danger-bg)",
                border: "2px solid var(--color-danger)",
                borderRadius: "var(--radius-control)",
                color: "var(--color-danger-fg)",
                display: "flex",
                alignItems: "center",
                gap: "var(--space-3)",
              }}
            >
              <AlertOctagon size={24} style={{ flexShrink: 0 }} />
              <div>
                <strong style={{ display: "block", fontSize: "var(--text-sm)" }}>
                  MISMATCH ALERT: {scanAlarm.code}
                </strong>
                <span style={{ fontSize: "var(--text-xs)" }}>
                  {scanAlarm.message}
                  {scanAlarm.incidentId ? ` (Incident: ${scanAlarm.incidentId})` : ""}
                </span>
              </div>
            </div>
          )}

          {lastMatchNotice && !scanAlarm && (
            <div
              role="status"
              style={{
                marginBottom: "var(--space-3)",
                padding: "var(--space-3)",
                backgroundColor: "var(--color-success-bg)",
                border: "1px solid var(--color-success-border)",
                borderRadius: "var(--radius-control)",
                color: "var(--color-success-fg)",
                fontSize: "var(--text-xs)",
                fontWeight: 600,
                display: "flex",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <CheckCircle2 size={16} />
              <span>{lastMatchNotice}</span>
            </div>
          )}

          {session.mode !== "ACCEPT_ALL" && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (unitInput.trim()) {
                  playClickSound();
                  void processReceiveUnitScan(unitInput.trim());
                }
              }}
              style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", marginBottom: "var(--space-4)" }}
            >
              <input
                type="text"
                value={unitInput}
                onChange={(e) => setUnitInput(e.target.value)}
                placeholder="Scan unit GS1 barcode or paste 0x unitHash..."
                aria-label="Scan received unit"
                data-testid="receive-unit-input"
                style={{
                  flex: "1 1 320px",
                  height: "42px",
                  padding: "0 var(--space-3)",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "var(--text-sm)",
                }}
              />
              <Button
                type="submit"
                variant="secondary"
                size="md"
                loading={isScanningUnit}
                disabled={!unitInput.trim() || isScanningUnit}
                data-testid="receive-scan-unit-btn"
              >
                Verify Scan
              </Button>
            </form>
          )}

          {/* Missing Units List */}
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "var(--space-4)" }}>
            <div>
              <h3 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-xs)", textTransform: "uppercase", color: "var(--color-text-muted)" }}>
                Missing Units ({missingUnits.length})
              </h3>
              <ul
                data-testid="receive-missing-list"
                style={{
                  listStyle: "none",
                  margin: 0,
                  padding: 0,
                  display: "flex",
                  flexDirection: "column",
                  gap: "4px",
                  maxHeight: "220px",
                  overflowY: "auto",
                }}
              >
                {missingUnits.length === 0 ? (
                  <li style={{ fontSize: "var(--text-xs)", color: "var(--color-success-fg)", fontWeight: 600 }}>
                    ✓ All expected units verified!
                  </li>
                ) : (
                  missingUnits.map((uh) => (
                    <li
                      key={uh}
                      style={{
                        padding: "6px 8px",
                        borderRadius: "var(--radius-control)",
                        backgroundColor: "var(--color-warning-subtle)",
                        border: "1px solid var(--color-warning-border)",
                        fontSize: "11px",
                        fontFamily: "var(--font-mono)",
                        color: "var(--color-warning-fg)",
                      }}
                    >
                      {uh}
                    </li>
                  ))
                )}
              </ul>
            </div>

            {session.mode === "SAMPLED" && (
              <div>
                <h3 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-xs)", textTransform: "uppercase", color: "var(--color-text-muted)" }}>
                  Sampled Targets Remaining ({sampledRemaining.length})
                </h3>
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: "4px" }}>
                  {sampledRemaining.map((uh) => (
                    <li key={uh} style={{ fontSize: "11px", fontFamily: "var(--font-mono)" }}>
                      {uh}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </Card>
      )}

      {/* Finish with Exceptions Confirmation Dialog */}
      {showFinishDialog && session && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="receive-finish-dialog-title"
          data-testid="receive-finish-dialog"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: "var(--z-modal)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "var(--space-4)",
            backgroundColor: "rgba(15, 23, 42, 0.65)",
          }}
        >
          <Card padding="lg" style={{ width: "100%", maxWidth: "520px" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginBottom: "var(--space-3)" }}>
              {hasMissing ? <AlertTriangle size={20} color="var(--color-warning)" /> : <ShieldAlert size={20} color="var(--color-primary)" />}
              <h2 id="receive-finish-dialog-title" style={{ margin: 0, fontSize: "var(--text-lg)", fontWeight: 700 }}>
                {hasMissing
                  ? `Confirm Finish with ${missingUnits.length} Exception(s)`
                  : "Confirm Box Receipt"}
              </h2>
            </div>

            {hasMissing ? (
              <div style={{ marginBottom: "var(--space-3)" }}>
                <p style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-xs)", color: "var(--color-danger-fg)", fontWeight: 600 }}>
                  The following {missingUnits.length} unscanned unit(s) will be detached from the box and QUARANTINED on-chain:
                </p>
                <ul
                  data-testid="receive-dialog-exceptions"
                  style={{
                    margin: 0,
                    padding: "var(--space-2)",
                    listStyle: "none",
                    backgroundColor: "var(--color-danger-subtle)",
                    border: "1px solid var(--color-danger-border)",
                    borderRadius: "var(--radius-control)",
                    maxHeight: "140px",
                    overflowY: "auto",
                    fontSize: "11px",
                    fontFamily: "var(--font-mono)",
                  }}
                >
                  {missingUnits.map((uh) => (
                    <li key={uh}>{uh}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
                Accept custody of Box #{session.boxId} ({session.scannedUnits.length} verified units) with zero exceptions.
              </p>
            )}

            <div style={{ marginBottom: "var(--space-3)" }}>
              <label htmlFor="receive-exception-reason" style={{ display: "block", fontSize: "12px", fontWeight: 600, marginBottom: "4px" }}>
                Exception / Receipt Reason (optional, &lt;= 256 bytes)
              </label>
              <input
                id="receive-exception-reason"
                type="text"
                value={exceptionReason}
                onChange={(e) => setExceptionReason(e.target.value)}
                placeholder={hasMissing ? "Missing from physical carton on arrival" : "Verified intact"}
                style={{
                  width: "100%",
                  height: "38px",
                  padding: "0 var(--space-3)",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  fontSize: "var(--text-xs)",
                }}
              />
            </div>

            <label
              htmlFor="receive-managed-signer-toggle"
              style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "var(--text-xs)", marginBottom: "var(--space-4)", cursor: "pointer" }}
            >
              <input
                id="receive-managed-signer-toggle"
                type="checkbox"
                checked={useManagedSigner}
                onChange={(e) => setUseManagedSigner(e.target.checked)}
                data-testid="receive-managed-signer-toggle"
              />
              <span>Sign ReceiveBox EIP-712 with tenant managed signer vault (uncheck to sign via MetaMask)</span>
            </label>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "var(--space-2)" }}>
              <Button type="button" variant="outline" size="sm" onClick={() => setShowFinishDialog(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant={hasMissing ? "danger" : "primary"}
                size="sm"
                onClick={() => void handleConfirmFinish()}
                data-testid="receive-confirm-finish-btn"
              >
                {hasMissing ? "Quarantine Missing & Receive" : "Sign & Receive Box"}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {receivedReceipt && (
        <div
          role="status"
          data-testid="receive-confirmed-banner"
          style={{
            padding: "var(--space-4)",
            borderRadius: "var(--radius-surface)",
            backgroundColor: "var(--color-success-bg)",
            border: "1px solid var(--color-success-border)",
            color: "var(--color-success-fg)",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            fontSize: "var(--text-sm)",
          }}
        >
          <CheckCircle2 size={20} />
          <div>
            <strong>Box #{receivedReceipt.boxId} Received!</strong> Accepted {receivedReceipt.acceptedCount} unit(s);{" "}
            {receivedReceipt.exceptionUnits.length} exception(s) quarantined.
          </div>
        </div>
      )}

      <V3OperationModal
        isOpen={showOpModal}
        state={opState}
        title="Finalizing Box Receipt"
        onClose={() => {
          setShowOpModal(false);
          dispatchOp({ type: "RESET", op: "receive" });
        }}
        onResolveStatus={() => void handleResolveStatus()}
        isResolvingStatus={isResolvingStatus}
        resolveNotice={resolveNotice}
      />
    </V3AppShell>
  );
}
