"use client";

import React, { useCallback, useEffect, useReducer, useRef, useState } from "react";
import {
  AlertOctagon,
  Box,
  CheckCircle2,
  PackageCheck,
  Plus,
  RefreshCw,
  Scan,
  ShieldAlert,
} from "lucide-react";
import { useHardwareBarcodeScanner } from "@/hooks/useHardwareBarcodeScanner";
import { playBeepSuccess, playClickSound, playSirenAlarm, triggerHaptic } from "@/lib/audio-alerts";
import { generateSscc18 } from "@/lib/gs1";
import { formatAddress } from "@/lib/format";
import {
  createInitialOperationState,
  operationReducer,
  type OperationState,
} from "@/lib/v3/operationMachine";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { V3AppShell } from "./V3AppShell";
import { V3OperationModal } from "./V3OperationModal";
import { BoxLabelPrint } from "./BoxLabelPrint";
import {
  buildV3Headers,
  createV3IdempotencyKey,
  executeV3Operation,
  generateCsprngBoxId128,
  getDefaultRoleActors,
  parseScannedUnitInput,
  resolveV3OperationStatus,
  signForwardRequestWithBrowserWallet,
} from "./v3Client";

interface OpenBoxSummary {
  boxId: string;
  sscc: string | null;
  batchId: number;
  ownerAddress: string;
  status: string;
  memberCount: number;
}

interface PackedUnitEntry {
  unitHash: string;
  batchId: number;
  lot?: string;
  serial?: string;
  expiry?: number;
}

export function PackWorkspace() {
  const defaultActors = getDefaultRoleActors();
  const [actorAddress, setActorAddress] = useState<string>(defaultActors.manufacturer);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [openBoxes, setOpenBoxes] = useState<OpenBoxSummary[]>([]);
  const [loadingBoxes, setLoadingBoxes] = useState(false);

  const [activeBox, setActiveBox] = useState<OpenBoxSummary | null>(null);
  const [targetCount, setTargetCount] = useState<number>(10);
  const [packedUnits, setPackedUnits] = useState<PackedUnitEntry[]>([]);
  const [lockedBatchId, setLockedBatchId] = useState<number | null>(null);
  const [lockedLot, setLockedLot] = useState<string>("");
  const [lockedExpiry, setLockedExpiry] = useState<number>(0);

  const [manualUnitInput, setManualUnitInput] = useState("");
  const [scanAlarm, setScanAlarm] = useState<{ code: string; message: string } | null>(null);
  const [lastScanNotice, setLastScanNotice] = useState<string | null>(null);
  const [isScanningUnit, setIsScanningUnit] = useState(false);

  const [sealedLabelData, setSealedLabelData] = useState<{
    boxId: string;
    sscc: string | null;
    unitCount: number;
    batchId: number;
    lot: string;
    expiry: number;
  } | null>(null);

  const [opState, dispatchOp] = useReducer(
    operationReducer,
    undefined,
    () => createInitialOperationState("create_box")
  );
  const opStateRef = useRef<OperationState>(opState);
  useEffect(() => {
    opStateRef.current = opState;
  }, [opState]);
  const attemptIdRef = useRef(0);
  const [isResolvingStatus, setIsResolvingStatus] = useState(false);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);
  const [showModal, setShowModal] = useState(false);

  // 1200ms identical-payload debounce + 250ms optical bounce filter
  const lastScanTimeRef = useRef(0);
  const lastScanPayloadRef = useRef("");
  const packQueueLockRef = useRef(false);

  const loadOpenBoxes = useCallback(async () => {
    setLoadingBoxes(true);
    try {
      const res = await fetch("/api/v3/boxes?status=OPEN&limit=50", {
        method: "GET",
        headers: buildV3Headers(),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.boxes)) {
          setOpenBoxes(data.boxes);
        }
      }
    } catch {
      // non-fatal initial load
    } finally {
      setLoadingBoxes(false);
    }
  }, []);

  useEffect(() => {
    void loadOpenBoxes();
  }, [loadOpenBoxes]);

  const handleCreateOpenBox = async () => {
    if (opStateRef.current.kind === "in_flight" || opStateRef.current.kind === "unknown") return;
    setScanAlarm(null);
    setSealedLabelData(null);
    setResolveNotice(null);

    let boxId: string;
    let sscc: string;
    try {
      boxId = generateCsprngBoxId128();
      sscc = generateSscc18(boxId);
    } catch (err: any) {
      setScanAlarm({
        code: "BOX_ID_ERROR",
        message: err?.message || "Failed to generate CSPRNG 128-bit boxId.",
      });
      return;
    }

    attemptIdRef.current += 1;
    const attemptId = attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey("create-box");
    setShowModal(true);

    const forwardRequest = await signForwardRequestWithBrowserWallet({
      actorAddress,
      method: "createBox",
      args: [BigInt(boxId)],
    }).catch(() => undefined);

    const result = await executeV3Operation({
      url: "/api/v3/boxes",
      body: {
        actorAddress,
        boxId,
        sscc,
        ...(forwardRequest ? { forwardRequest } : {}),
      },
      op: "create_box",
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (result.ok) {
      const created: OpenBoxSummary = {
        boxId: String(result.data.boxId || boxId),
        sscc: result.data.sscc || sscc,
        batchId: 0,
        ownerAddress: result.data.owner || actorAddress.toLowerCase(),
        status: "OPEN",
        memberCount: 0,
      };
      setActiveBox(created);
      setPackedUnits([]);
      setLockedBatchId(null);
      setLockedLot("");
      setLockedExpiry(0);
      setOpenBoxes((prev) => [created, ...prev.filter((b) => b.boxId !== created.boxId)]);
      if (soundEnabled) playBeepSuccess();
      setShowModal(false);
      dispatchOp({ type: "RESET", op: "add_units" });
    } else if (soundEnabled) {
      playSirenAlarm();
    }
  };

  const handleSelectExistingBox = (box: OpenBoxSummary) => {
    if (opStateRef.current.kind === "unknown" || opStateRef.current.kind === "in_flight") return;
    setActiveBox(box);
    setPackedUnits([]);
    setLockedBatchId(box.batchId > 0 ? box.batchId : null);
    setLockedLot(box.batchId > 0 ? `BATCH-${box.batchId}` : "");
    setScanAlarm(null);
    setSealedLabelData(null);
  };

  const triggerAlarm = useCallback(
    (code: string, message: string) => {
      setScanAlarm({ code, message });
      if (soundEnabled) playSirenAlarm();
      triggerHaptic([200, 100, 200, 100, 300]);
    },
    [soundEnabled]
  );

  const processUnitScan = useCallback(
    async (rawPayload: string) => {
      if (!activeBox || activeBox.status !== "OPEN") {
        triggerAlarm("NO_ACTIVE_BOX", "Select or create an Open box before scanning units.");
        return;
      }
      if (
        opStateRef.current.kind === "in_flight" ||
        opStateRef.current.kind === "unknown" ||
        packQueueLockRef.current
      ) {
        return;
      }

      const trimmed = rawPayload.trim();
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
      if (!parsed.unitHash) {
        triggerAlarm(
          "INVALID_UNIT_CODE",
          "Could not parse unitHash or GS1 GTIN/Lot/Serial from scanned input."
        );
        return;
      }

      const unitHash = parsed.unitHash.toLowerCase();

      // (a) Duplicate unit in current pack
      if (packedUnits.some((u) => u.unitHash === unitHash)) {
        triggerAlarm(
          "DUPLICATE_UNIT",
          `Duplicate scan blocked: Unit ${unitHash.slice(0, 14)}… is already packed in Box #${activeBox.boxId}.`
        );
        return;
      }

      packQueueLockRef.current = true;
      setIsScanningUnit(true);
      setScanAlarm(null);

      try {
        // Verify unit state via /api/v3/pos/verify before adding
        const verifyRes = await fetch("/api/v3/pos/verify", {
          method: "POST",
          headers: buildV3Headers(),
          body: JSON.stringify({
            unitHash,
            gtin: parsed.gtin,
            lot: parsed.lot,
            serial: parsed.serial,
            gs1Payload: parsed.gs1Payload,
            vendorAddress: actorAddress,
            audience: "pos",
          }),
        });

        const verifyData = await verifyRes.json().catch(() => ({}));

        if (!verifyRes.ok && verifyRes.status === 404) {
          triggerAlarm(
            "UNIT_NOT_FOUND",
            `Unit ${unitHash.slice(0, 14)}… is not registered on PharmaTreeV3.`
          );
          return;
        }

        const unit = verifyData?.unit;
        if (!unit) {
          triggerAlarm(
            verifyData?.error || "VERIFY_FAILED",
            verifyData?.message || "Failed to verify unit state before packing."
          );
          return;
        }

        // (d) Quarantined / sold / recalled / expired checks
        if (Number(unit.status) === 2) {
          triggerAlarm("UNIT_SOLD", `Unit ${unitHash.slice(0, 14)}… is already SOLD and cannot be boxed.`);
          return;
        }
        if (Number(unit.status) === 3) {
          triggerAlarm(
            "UNIT_QUARANTINED",
            `Unit ${unitHash.slice(0, 14)}… is QUARANTINED and cannot be packed.`
          );
          return;
        }
        if (unit.batchRecalled) {
          triggerAlarm(
            "BATCH_RECALLED",
            `Unit ${unitHash.slice(0, 14)}… belongs to a RECALLED batch (#${unit.batchId}).`
          );
          return;
        }
        const nowSec = Math.floor(Date.now() / 1000);
        if (unit.expiry && Number(unit.expiry) > 0 && nowSec >= Number(unit.expiry)) {
          triggerAlarm("UNIT_EXPIRED", `Unit ${unitHash.slice(0, 14)}… is EXPIRED.`);
          return;
        }

        // (c) Unit already boxed elsewhere
        if (unit.boxId && unit.boxId !== "0") {
          triggerAlarm(
            "UNIT_ALREADY_BOXED",
            `Unit ${unitHash.slice(0, 14)}… is already boxed in Box #${unit.boxId}.`
          );
          return;
        }

        // (b) Wrong lot / wrong batch
        const unitBatchId = Number(unit.batchId);
        if (lockedBatchId !== null && unitBatchId !== lockedBatchId) {
          triggerAlarm(
            "WRONG_LOT",
            `Wrong lot/batch! Box is locked to Batch #${lockedBatchId}${lockedLot ? ` (${lockedLot})` : ""}, but scanned unit belongs to Batch #${unitBatchId}.`
          );
          return;
        }

        // Ownership check
        const effectiveOwner = String(verifyData.effectiveOwner || unit.effectiveOwner || unit.owner || "").toLowerCase();
        if (effectiveOwner && actorAddress && effectiveOwner !== actorAddress.toLowerCase()) {
          triggerAlarm(
            "OWNER_MISMATCH",
            `Unit is owned by ${formatAddress(effectiveOwner)}, not active operator ${formatAddress(actorAddress)}.`
          );
          return;
        }

        // Add unit via operationReducer
        attemptIdRef.current += 1;
        const attemptId = attemptIdRef.current;
        const idempotencyKey = createV3IdempotencyKey("add-unit");

        const forwardRequest = await signForwardRequestWithBrowserWallet({
          actorAddress,
          method: "addUnits",
          args: [BigInt(activeBox.boxId), [unitHash]],
        }).catch(() => undefined);

        const addResult = await executeV3Operation({
          url: `/api/v3/boxes/${encodeURIComponent(activeBox.boxId)}/add-units`,
          body: {
            actorAddress,
            unitHashes: [unitHash],
            ...(forwardRequest ? { forwardRequest } : {}),
          },
          op: "add_units",
          attemptId,
          idempotencyKey,
          dispatch: dispatchOp,
        });

        if (addResult.ok) {
          const entry: PackedUnitEntry = {
            unitHash,
            batchId: unitBatchId,
            lot: parsed.lot || (lockedLot || `BATCH-${unitBatchId}`),
            serial: parsed.serial,
            expiry: Number(unit.expiry || 0),
          };
          setPackedUnits((prev) => [...prev, entry]);
          setLockedBatchId((prev) => prev ?? unitBatchId);
          if (parsed.lot && !lockedLot) setLockedLot(parsed.lot);
          if (unit.expiry && !lockedExpiry) setLockedExpiry(Number(unit.expiry));
          setActiveBox((prev) =>
            prev
              ? {
                  ...prev,
                  batchId: prev.batchId || unitBatchId,
                  memberCount: prev.memberCount + 1,
                }
              : prev
          );
          setLastScanNotice(`Packed unit ${unitHash.slice(0, 14)}… (Batch #${unitBatchId})`);
          setManualUnitInput("");
          if (soundEnabled) playBeepSuccess();
          triggerHaptic([40, 30, 40]);
          dispatchOp({ type: "RESET", op: "add_units" });
        } else {
          if (addResult.unknown) {
            setShowModal(true);
            setResolveNotice(null);
          } else {
            triggerAlarm(
              addResult.data?.error || `HTTP_${addResult.status || 400}`,
              addResult.data?.message || "Failed to add unit to box."
            );
            dispatchOp({ type: "RESET", op: "add_units" });
          }
        }
      } catch (err: any) {
        triggerAlarm("NETWORK_ERROR", err?.message || "Unexpected error verifying or packing unit.");
      } finally {
        packQueueLockRef.current = false;
        setIsScanningUnit(false);
      }
    },
    [
      activeBox,
      actorAddress,
      lockedBatchId,
      lockedExpiry,
      lockedLot,
      packedUnits,
      soundEnabled,
      triggerAlarm,
    ]
  );

  useHardwareBarcodeScanner({
    onScan: (txt) => {
      void processUnitScan(txt);
    },
    maxIntervalMs: 60,
    enabled:
      Boolean(activeBox) &&
      activeBox?.status === "OPEN" &&
      opState.kind !== "in_flight" &&
      opState.kind !== "unknown",
  });

  const handleSealAndPrint = async () => {
    if (!activeBox || activeBox.memberCount <= 0) return;
    if (opStateRef.current.kind === "in_flight" || opStateRef.current.kind === "unknown") return;

    setScanAlarm(null);
    setResolveNotice(null);
    attemptIdRef.current += 1;
    const attemptId = attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey("seal");
    setShowModal(true);

    const forwardRequest = await signForwardRequestWithBrowserWallet({
      actorAddress,
      method: "sealBox",
      args: [BigInt(activeBox.boxId)],
    }).catch(() => undefined);

    const res = await executeV3Operation({
      url: `/api/v3/boxes/${encodeURIComponent(activeBox.boxId)}/seal`,
      body: {
        actorAddress,
        ...(forwardRequest ? { forwardRequest } : {}),
      },
      op: "seal",
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (res.ok) {
      setActiveBox((prev) => (prev ? { ...prev, status: "SEALED" } : prev));
      setOpenBoxes((prev) => prev.filter((b) => b.boxId !== activeBox.boxId));
      setSealedLabelData({
        boxId: activeBox.boxId,
        sscc: activeBox.sscc || generateSscc18(activeBox.boxId),
        unitCount: activeBox.memberCount,
        batchId: lockedBatchId ?? activeBox.batchId,
        lot: lockedLot || `BATCH-${lockedBatchId ?? activeBox.batchId}`,
        expiry: lockedExpiry,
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
      if (result.outcome === "confirmed") {
        if (opStateRef.current.op === "seal" && activeBox) {
          setActiveBox((prev) => (prev ? { ...prev, status: "SEALED" } : prev));
          setSealedLabelData({
            boxId: activeBox.boxId,
            sscc: activeBox.sscc || generateSscc18(activeBox.boxId),
            unitCount: activeBox.memberCount,
            batchId: lockedBatchId ?? activeBox.batchId,
            lot: lockedLot || `BATCH-${lockedBatchId ?? activeBox.batchId}`,
            expiry: lockedExpiry,
          });
        }
        if (soundEnabled) playBeepSuccess();
      }
    } finally {
      setIsResolvingStatus(false);
    }
  };

  const currentCount = activeBox?.memberCount ?? packedUnits.length;

  return (
    <V3AppShell
      activeMode="pack"
      badgeLabel="Pack Boxes"
      soundEnabled={soundEnabled}
      onToggleSound={() => setSoundEnabled((s) => !s)}
      busy={isScanningUnit || opState.kind === "in_flight"}
      actorAddress={actorAddress}
      onActorChange={setActorAddress}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--space-3)" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--color-text-main)" }}>
            Pack Units into Custody Box
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
            Scan serialized units into an Open box with real-time duplicate, wrong-lot, and already-boxed protection.
          </p>
        </div>
        <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "center" }}>
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={<RefreshCw size={14} />}
            loading={loadingBoxes}
            onClick={() => void loadOpenBoxes()}
          >
            Refresh Open Boxes
          </Button>
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={<Plus size={14} />}
            disabled={opState.kind === "in_flight" || opState.kind === "unknown"}
            onClick={() => void handleCreateOpenBox()}
            data-testid="pack-create-box-btn"
          >
            New Open Box (CSPRNG + SSCC-18)
          </Button>
        </div>
      </div>

      {/* Box Selector & Pack Counter */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "var(--space-4)" }}>
        <Card padding="md">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "var(--space-2)" }}>
            <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", color: "var(--color-text-muted)" }}>
              Active Box
            </span>
            {activeBox && (
              <span
                data-testid="pack-box-status"
                style={{
                  fontSize: "11px",
                  fontWeight: 700,
                  padding: "2px 8px",
                  borderRadius: "var(--radius-pill)",
                  backgroundColor:
                    activeBox.status === "SEALED" ? "var(--color-success-subtle)" : "var(--color-primary-subtle)",
                  color: activeBox.status === "SEALED" ? "var(--color-success-fg)" : "var(--color-primary)",
                }}
              >
                {activeBox.status}
              </span>
            )}
          </div>
          {activeBox ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "4px", fontSize: "var(--text-xs)" }}>
              <strong style={{ fontSize: "var(--text-sm)", fontFamily: "var(--font-mono)" }} data-testid="pack-active-box-id">
                #{activeBox.boxId}
              </strong>
              <span>SSCC-18: <code style={{ fontFamily: "var(--font-mono)" }}>(00){activeBox.sscc || generateSscc18(activeBox.boxId)}</code></span>
              <span>Owner: {formatAddress(activeBox.ownerAddress)}</span>
            </div>
          ) : (
            <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
              Click &quot;New Open Box&quot; or select an existing Open box below.
            </div>
          )}

          {openBoxes.length > 0 && (
            <div style={{ marginTop: "var(--space-3)", display: "flex", flexDirection: "column", gap: "6px" }}>
              <label htmlFor="open-box-select" style={{ fontSize: "11px", fontWeight: 600, color: "var(--color-text-muted)" }}>
                Existing Open Boxes ({openBoxes.length})
              </label>
              <select
                id="open-box-select"
                value={activeBox?.boxId || ""}
                onChange={(e) => {
                  const found = openBoxes.find((b) => b.boxId === e.target.value);
                  if (found) handleSelectExistingBox(found);
                }}
                style={{
                  height: "36px",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  padding: "0 8px",
                  fontSize: "var(--text-xs)",
                }}
              >
                <option value="">-- Select Open Box --</option>
                {openBoxes.map((b) => (
                  <option key={b.boxId} value={b.boxId}>
                    Box #{b.boxId.slice(0, 12)}… ({b.memberCount} units)
                  </option>
                ))}
              </select>
            </div>
          )}
        </Card>

        <Card padding="md">
          <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, textTransform: "uppercase", color: "var(--color-text-muted)" }}>
            Pack Progress &amp; Lot Lock
          </span>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginTop: "var(--space-2)" }}>
            <strong
              data-testid="pack-counter"
              style={{ fontSize: "var(--text-2xl)", fontWeight: 800, color: "var(--color-primary)", fontVariantNumeric: "tabular-nums" }}
            >
              {currentCount} of {targetCount}
            </strong>
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "var(--text-xs)" }}>
              <label htmlFor="pack-target-count">Target:</label>
              <input
                id="pack-target-count"
                type="number"
                min={1}
                max={100}
                value={targetCount}
                onChange={(e) => setTargetCount(Math.min(100, Math.max(1, Number(e.target.value) || 1)))}
                style={{
                  width: "60px",
                  height: "32px",
                  textAlign: "center",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  fontWeight: 700,
                }}
              />
            </div>
          </div>
          <div style={{ marginTop: "var(--space-2)", fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }} data-testid="pack-lot-lock">
            {lockedBatchId !== null
              ? `Locked to Batch #${lockedBatchId}${lockedLot ? ` · Lot ${lockedLot}` : ""}`
              : "Batch lock will bind to first valid unit scanned"}
          </div>
        </Card>
      </div>

      {/* Visual + Audio Alarm Banner */}
      {scanAlarm && (
        <div
          role="alert"
          aria-live="assertive"
          data-testid="pack-alarm-banner"
          style={{
            padding: "var(--space-4)",
            backgroundColor: "var(--color-danger-bg)",
            border: "2px solid var(--color-danger)",
            borderRadius: "var(--radius-surface)",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            color: "var(--color-danger-fg)",
          }}
        >
          <AlertOctagon size={24} style={{ flexShrink: 0 }} />
          <div>
            <strong style={{ display: "block", fontSize: "var(--text-sm)" }}>
              PACK ALARM: {scanAlarm.code}
            </strong>
            <span style={{ fontSize: "var(--text-xs)" }}>{scanAlarm.message}</span>
          </div>
        </div>
      )}

      {lastScanNotice && !scanAlarm && (
        <div
          role="status"
          aria-live="polite"
          data-testid="pack-last-notice"
          style={{
            padding: "var(--space-3) var(--space-4)",
            backgroundColor: "var(--color-success-bg)",
            border: "1px solid var(--color-success-border)",
            borderRadius: "var(--radius-control)",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-2)",
            fontSize: "var(--text-xs)",
            color: "var(--color-success-fg)",
            fontWeight: 600,
          }}
        >
          <CheckCircle2 size={16} />
          <span>{lastScanNotice}</span>
        </div>
      )}

      {/* Scanner Input & Seal Action */}
      <Card padding="md">
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--space-3)", marginBottom: "var(--space-3)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
            <Scan size={18} color="var(--color-primary)" />
            <h2 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
              Continuous Scanner-Wedge / Unit Barcode Input
            </h2>
          </div>
          <Button
            type="button"
            variant="primary"
            size="md"
            icon={<PackageCheck size={16} />}
            disabled={
              !activeBox ||
              activeBox.status !== "OPEN" ||
              currentCount <= 0 ||
              opState.kind === "in_flight" ||
              opState.kind === "unknown"
            }
            onClick={() => void handleSealAndPrint()}
            data-testid="pack-seal-btn"
          >
            Seal &amp; Print Box Label
          </Button>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (manualUnitInput.trim()) {
              playClickSound();
              void processUnitScan(manualUnitInput.trim());
            }
          }}
          style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}
        >
          <input
            type="text"
            value={manualUnitInput}
            onChange={(e) => setManualUnitInput(e.target.value)}
            placeholder="Scan GS1 DataMatrix / Digital Link or paste 0x unitHash..."
            aria-label="Scan unit barcode or unitHash"
            data-testid="pack-unit-input"
            disabled={!activeBox || activeBox.status !== "OPEN"}
            style={{
              flex: "1 1 320px",
              height: "42px",
              padding: "0 var(--space-3)",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--color-border-default)",
              backgroundColor: "var(--color-bg-surface)",
              color: "var(--color-text-main)",
              fontSize: "var(--text-sm)",
              fontFamily: "var(--font-mono)",
            }}
          />
          <Button
            type="submit"
            variant="secondary"
            size="md"
            loading={isScanningUnit}
            disabled={!activeBox || activeBox.status !== "OPEN" || !manualUnitInput.trim() || isScanningUnit}
            data-testid="pack-add-unit-btn"
          >
            Add Unit
          </Button>
        </form>

        {/* Packed Units List */}
        <div style={{ marginTop: "var(--space-4)" }}>
          <h3 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-xs)", textTransform: "uppercase", color: "var(--color-text-muted)" }}>
            Units in Current Box ({packedUnits.length})
          </h3>
          {packedUnits.length === 0 ? (
            <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", padding: "var(--space-3)", backgroundColor: "var(--color-bg-muted)", borderRadius: "var(--radius-control)" }}>
              No units scanned into this session yet. Use a hardware barcode scanner or paste a unitHash / GS1 payload above.
            </div>
          ) : (
            <ul
              data-testid="pack-units-list"
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "grid",
                gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
                gap: "var(--space-2)",
              }}
            >
              {packedUnits.map((u, idx) => (
                <li
                  key={u.unitHash}
                  style={{
                    padding: "8px 10px",
                    borderRadius: "var(--radius-control)",
                    border: "1px solid var(--color-border-default)",
                    backgroundColor: "var(--color-bg-subtle)",
                    fontSize: "12px",
                    fontFamily: "var(--font-mono)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: "8px",
                  }}
                >
                  <span>
                    #{idx + 1} {u.unitHash.slice(0, 12)}…{u.unitHash.slice(-6)}
                  </span>
                  <Box size={14} color="var(--color-primary)" />
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      {sealedLabelData && (
        <BoxLabelPrint
          boxId={sealedLabelData.boxId}
          sscc={sealedLabelData.sscc}
          unitCount={sealedLabelData.unitCount}
          batchId={sealedLabelData.batchId}
          lot={sealedLabelData.lot}
          expiry={sealedLabelData.expiry}
        />
      )}

      {opState.kind === "unknown" && !showModal && (
        <Card padding="md" style={{ border: "1px solid var(--color-warning-border)", backgroundColor: "var(--color-warning-subtle)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--space-3)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-warning-fg)", fontSize: "var(--text-sm)" }}>
              <ShieldAlert size={18} />
              <span>Operation status unknown — resolve status before continuing.</span>
            </div>
            <Button type="button" size="sm" variant="secondary" onClick={() => setShowModal(true)}>
              Resolve Status
            </Button>
          </div>
        </Card>
      )}

      <V3OperationModal
        isOpen={showModal}
        state={opState}
        title={opState.op === "seal" ? "Sealing Box On-Chain" : "Processing Box Operation"}
        onClose={() => {
          setShowModal(false);
          dispatchOp({ type: "RESET", op: "add_units" });
        }}
        onResolveStatus={() => void handleResolveStatus()}
        isResolvingStatus={isResolvingStatus}
        resolveNotice={resolveNotice}
      />
    </V3AppShell>
  );
}
