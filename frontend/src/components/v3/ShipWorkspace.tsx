"use client";

import React, { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ethers } from "ethers";
import {
  AlertOctagon,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  Send,
  Truck,
} from "lucide-react";
import { playBeepSuccess, playSirenAlarm } from "@/lib/audio-alerts";
import { formatAddress } from "@/lib/format";
import {
  getSavedRecipients,
  saveRecipient,
  type RecipientEntry,
} from "@/lib/recipientBook";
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
  resolveV3OperationStatus,
  signForwardRequestWithBrowserWallet,
} from "./v3Client";

interface BoxSummary {
  boxId: string;
  sscc: string | null;
  batchId: number;
  ownerAddress?: string;
  owner?: string;
  intendedReceiver: string | null;
  status: string;
  memberCount: number;
  recalled?: boolean;
}

export function ShipWorkspace() {
  const defaultActors = getDefaultRoleActors();
  const [actorAddress, setActorAddress] = useState<string>(defaultActors.manufacturer);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [boxes, setBoxes] = useState<BoxSummary[]>([]);
  const [loadingBoxes, setLoadingBoxes] = useState(false);
  const [selectedBox, setSelectedBox] = useState<BoxSummary | null>(null);
  const [lookupInput, setLookupInput] = useState("");
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [savedRecipients, setSavedRecipients] = useState<RecipientEntry[]>([]);
  const [receiverAddress, setReceiverAddress] = useState<string>(defaultActors.handler);
  const [receiverLabel, setReceiverLabel] = useState<string>("");
  const [confirmedCount, setConfirmedCount] = useState(false);

  const [opState, dispatchOp] = useReducer(
    operationReducer,
    undefined,
    () => createInitialOperationState("ship")
  );
  const opStateRef = useRef<OperationState>(opState);
  useEffect(() => {
    opStateRef.current = opState;
  }, [opState]);
  const attemptIdRef = useRef(0);
  const [showModal, setShowModal] = useState(false);
  const [isResolvingStatus, setIsResolvingStatus] = useState(false);
  const [resolveNotice, setResolveNotice] = useState<string | null>(null);
  const [shippedBanner, setShippedBanner] = useState<{
    boxId: string;
    receiver: string;
    txHash?: string;
  } | null>(null);

  useEffect(() => {
    setSavedRecipients(getSavedRecipients());
  }, []);

  const loadBoxes = useCallback(async () => {
    setLoadingBoxes(true);
    try {
      const res = await fetch("/api/v3/boxes?limit=100", {
        method: "GET",
        headers: buildV3Headers(),
      });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.boxes)) {
          const shippable = data.boxes.filter((b: BoxSummary) =>
            ["SEALED", "RECEIVED", "SHIPPED"].includes(String(b.status).toUpperCase())
          );
          setBoxes(shippable);
        }
      }
    } catch {
      // non-fatal
    } finally {
      setLoadingBoxes(false);
    }
  }, []);

  useEffect(() => {
    void loadBoxes();
  }, [loadBoxes]);

  const handleLookupBox = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setLookupError(null);
    const parsedId = parseScannedBoxInput(lookupInput);
    if (!parsedId) {
      setLookupError("Enter a valid 128-bit Box ID, Box QR URL, or 18-digit SSCC.");
      return;
    }

    try {
      const res = await fetch(`/api/v3/boxes/${encodeURIComponent(parsedId)}`, {
        method: "GET",
        headers: buildV3Headers(),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        setLookupError(data?.message || "Box not found.");
        return;
      }
      const normalized: BoxSummary = {
        boxId: data.boxId,
        sscc: data.sscc ?? null,
        batchId: Number(data.batchId ?? 0),
        owner: data.owner,
        ownerAddress: data.owner,
        intendedReceiver: data.intendedReceiver ?? null,
        status: String(data.status || "").toUpperCase(),
        memberCount: Number(data.memberCount ?? 0),
        recalled: Boolean(data.recalled),
      };
      setSelectedBox(normalized);
      setConfirmedCount(false);
    } catch (err: any) {
      setLookupError(err?.message || "Failed to look up box.");
    }
  };

  const isValidReceiver =
    ethers.isAddress(receiverAddress.trim()) &&
    receiverAddress.trim().toLowerCase() !== actorAddress.trim().toLowerCase();

  const canShipSelected =
    Boolean(selectedBox) &&
    (selectedBox?.status === "SEALED" || selectedBox?.status === "RECEIVED") &&
    Number(selectedBox?.memberCount ?? 0) > 0 &&
    !selectedBox?.recalled &&
    isValidReceiver &&
    confirmedCount &&
    canStartOperation(opState);

  const handleShipBox = async () => {
    if (!selectedBox || !canShipSelected) return;
    setResolveNotice(null);
    setShippedBanner(null);

    const targetReceiver = ethers.getAddress(receiverAddress.trim());
    attemptIdRef.current += 1;
    const attemptId = attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey("ship");
    setShowModal(true);

    const forwardRequest = await signForwardRequestWithBrowserWallet({
      actorAddress,
      method: "shipBox",
      args: [BigInt(selectedBox.boxId), targetReceiver],
    }).catch(() => undefined);

    const result = await executeV3Operation({
      url: `/api/v3/boxes/${encodeURIComponent(selectedBox.boxId)}/ship`,
      body: {
        actorAddress,
        receiverAddress: targetReceiver,
        ...(forwardRequest ? { forwardRequest } : {}),
      },
      op: "ship",
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (result.ok) {
      const updatedSaved = saveRecipient(targetReceiver, receiverLabel.trim() || undefined);
      setSavedRecipients(updatedSaved);
      setSelectedBox((prev) =>
        prev ? { ...prev, status: "SHIPPED", intendedReceiver: targetReceiver.toLowerCase() } : prev
      );
      setShippedBanner({
        boxId: selectedBox.boxId,
        receiver: targetReceiver,
        txHash: result.data?.txHash,
      });
      if (soundEnabled) playBeepSuccess();
      void loadBoxes();
    } else if (soundEnabled) {
      playSirenAlarm();
    }
  };

  const handleCancelShipment = async () => {
    if (!selectedBox || selectedBox.status !== "SHIPPED" || !canStartOperation(opState)) return;
    setResolveNotice(null);
    attemptIdRef.current += 1;
    const attemptId = attemptIdRef.current;
    const idempotencyKey = createV3IdempotencyKey("cancel-ship");
    setShowModal(true);

    const forwardRequest = await signForwardRequestWithBrowserWallet({
      actorAddress,
      method: "cancelShipment",
      args: [BigInt(selectedBox.boxId)],
    }).catch(() => undefined);

    const result = await executeV3Operation({
      url: `/api/v3/boxes/${encodeURIComponent(selectedBox.boxId)}/cancel-shipment`,
      body: {
        actorAddress,
        ...(forwardRequest ? { forwardRequest } : {}),
      },
      op: "cancel_shipment",
      attemptId,
      idempotencyKey,
      dispatch: dispatchOp,
    });

    if (result.ok) {
      const restored = result.data?.restoredStatus || "SEALED";
      setSelectedBox((prev) => (prev ? { ...prev, status: restored, intendedReceiver: null } : prev));
      setShippedBanner(null);
      if (soundEnabled) playBeepSuccess();
      void loadBoxes();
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
      if (result.outcome === "confirmed" && selectedBox) {
        if (opStateRef.current.op === "ship") {
          setSelectedBox((prev) =>
            prev ? { ...prev, status: "SHIPPED", intendedReceiver: receiverAddress.toLowerCase() } : prev
          );
          setShippedBanner({
            boxId: selectedBox.boxId,
            receiver: receiverAddress,
            txHash: result.data?.txHash,
          });
        } else if (opStateRef.current.op === "cancel_shipment") {
          setSelectedBox((prev) => (prev ? { ...prev, status: "SEALED", intendedReceiver: null } : prev));
        }
        if (soundEnabled) playBeepSuccess();
      }
    } finally {
      setIsResolvingStatus(false);
    }
  };

  return (
    <V3AppShell
      activeMode="ship"
      badgeLabel="Ship Boxes"
      soundEnabled={soundEnabled}
      onToggleSound={() => setSoundEnabled((s) => !s)}
      busy={opState.kind === "in_flight"}
      actorAddress={actorAddress}
      onActorChange={setActorAddress}
    >
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--space-3)" }}>
        <div>
          <h1 style={{ margin: 0, fontSize: "var(--text-xl)", fontWeight: 800, color: "var(--color-text-main)" }}>
            Ship Sealed or Received Box
          </h1>
          <p style={{ margin: "4px 0 0", fontSize: "var(--text-sm)", color: "var(--color-text-muted)" }}>
            Select a sealed or received box, bind an authorized receiver, confirm unit count, and dispatch on-chain.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          icon={<RefreshCw size={14} />}
          loading={loadingBoxes}
          onClick={() => void loadBoxes()}
        >
          Refresh Boxes
        </Button>
      </div>

      {/* Lookup + Select Box */}
      <Card padding="md">
        <h2 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
          1. Select or Scan Box (Sealed / Received / Shipped)
        </h2>

        <form onSubmit={(e) => void handleLookupBox(e)} style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", marginBottom: "var(--space-3)" }}>
          <input
            type="text"
            value={lookupInput}
            onChange={(e) => setLookupInput(e.target.value)}
            placeholder="Scan Box QR URL, Box ID, or 18-digit SSCC..."
            aria-label="Lookup Box by ID or SSCC"
            data-testid="ship-box-lookup-input"
            style={{
              flex: "1 1 280px",
              height: "40px",
              padding: "0 var(--space-3)",
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--color-border-default)",
              backgroundColor: "var(--color-bg-surface)",
              color: "var(--color-text-main)",
              fontSize: "var(--text-sm)",
            }}
          />
          <Button type="submit" variant="secondary" size="md" data-testid="ship-box-lookup-btn">
            Load Box
          </Button>
        </form>

        {lookupError && (
          <div role="alert" style={{ color: "var(--color-danger-fg)", fontSize: "var(--text-xs)", marginBottom: "var(--space-3)" }}>
            {lookupError}
          </div>
        )}

        {boxes.length > 0 && (
          <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
            <label htmlFor="ship-box-select" style={{ fontSize: "12px", fontWeight: 600, color: "var(--color-text-muted)" }}>
              Available Boxes ({boxes.length})
            </label>
            <select
              id="ship-box-select"
              data-testid="ship-box-select"
              value={selectedBox?.boxId || ""}
              onChange={(e) => {
                const found = boxes.find((b) => b.boxId === e.target.value);
                if (found) {
                  setSelectedBox(found);
                  setConfirmedCount(false);
                }
              }}
              style={{
                height: "40px",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--color-border-default)",
                backgroundColor: "var(--color-bg-surface)",
                color: "var(--color-text-main)",
                padding: "0 10px",
                fontSize: "var(--text-sm)",
              }}
            >
              <option value="">-- Choose a box --</option>
              {boxes.map((b) => (
                <option key={b.boxId} value={b.boxId}>
                  Box #{b.boxId.slice(0, 12)}… · {b.status} · {b.memberCount} units
                </option>
              ))}
            </select>
          </div>
        )}

        {selectedBox && (
          <div
            data-testid="ship-selected-box-summary"
            style={{
              marginTop: "var(--space-4)",
              padding: "var(--space-3)",
              borderRadius: "var(--radius-control)",
              backgroundColor: "var(--color-bg-muted)",
              border: "1px solid var(--color-border-default)",
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))",
              gap: "var(--space-3)",
              fontSize: "var(--text-xs)",
            }}
          >
            <div>
              <span style={{ color: "var(--color-text-muted)" }}>Box ID</span>
              <div style={{ fontWeight: 700, fontFamily: "var(--font-mono)" }}>#{selectedBox.boxId.slice(0, 16)}…</div>
            </div>
            <div>
              <span style={{ color: "var(--color-text-muted)" }}>Status</span>
              <div style={{ fontWeight: 700 }} data-testid="ship-box-status">{selectedBox.status}</div>
            </div>
            <div>
              <span style={{ color: "var(--color-text-muted)" }}>Unit Count</span>
              <div style={{ fontWeight: 700 }}>{selectedBox.memberCount} units</div>
            </div>
            <div>
              <span style={{ color: "var(--color-text-muted)" }}>Batch</span>
              <div style={{ fontWeight: 700 }}>#{selectedBox.batchId}</div>
            </div>
          </div>
        )}
      </Card>

      {/* Receiver & Dispatch */}
      {selectedBox && selectedBox.status === "SHIPPED" ? (
        <Card padding="md" style={{ border: "1px solid var(--color-warning-border)", backgroundColor: "var(--color-warning-subtle)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: "var(--space-3)" }}>
            <div>
              <h2 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-warning-fg)" }}>
                Box Currently In Transit
              </h2>
              <p style={{ margin: "4px 0 0", fontSize: "var(--text-xs)", color: "var(--color-warning-fg)" }}>
                Intended Receiver: {selectedBox.intendedReceiver ? formatAddress(selectedBox.intendedReceiver) : "Unknown"}
              </p>
            </div>
            <Button
              type="button"
              variant="danger"
              size="md"
              icon={<RotateCcw size={16} />}
              disabled={!canStartOperation(opState)}
              onClick={() => void handleCancelShipment()}
              data-testid="ship-cancel-shipment-btn"
            >
              Cancel Shipment
            </Button>
          </div>
        </Card>
      ) : (
        <Card padding="md">
          <h2 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
            2. Authorized Receiver &amp; Dispatch Confirmation
          </h2>

          <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap", marginBottom: "var(--space-3)" }}>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setReceiverAddress(defaultActors.handler);
                setReceiverLabel("Authorized Pharmacy");
              }}
            >
              Pharmacy ({formatAddress(defaultActors.handler)})
            </Button>
            {savedRecipients.slice(0, 4).map((r) => (
              <Button
                key={r.address}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setReceiverAddress(r.address);
                  setReceiverLabel(r.label || "");
                }}
              >
                {r.label ? `${r.label} (${formatAddress(r.address)})` : formatAddress(r.address)}
              </Button>
            ))}
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))", gap: "var(--space-3)", marginBottom: "var(--space-4)" }}>
            <div>
              <label htmlFor="ship-receiver-addr" style={{ display: "block", fontSize: "12px", fontWeight: 600, marginBottom: "4px" }}>
                Receiver Ethereum Address (HANDLER_ROLE or MANUFACTURER_ROLE)
              </label>
              <input
                id="ship-receiver-addr"
                type="text"
                value={receiverAddress}
                onChange={(e) => setReceiverAddress(e.target.value)}
                placeholder="0x..."
                data-testid="ship-receiver-input"
                style={{
                  width: "100%",
                  height: "40px",
                  padding: "0 var(--space-3)",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  fontFamily: "var(--font-mono)",
                  fontSize: "var(--text-xs)",
                }}
              />
            </div>
            <div>
              <label htmlFor="ship-receiver-label" style={{ display: "block", fontSize: "12px", fontWeight: 600, marginBottom: "4px" }}>
                Partner Label (saved to Recipient Book)
              </label>
              <input
                id="ship-receiver-label"
                type="text"
                value={receiverLabel}
                onChange={(e) => setReceiverLabel(e.target.value)}
                placeholder="e.g. Regional Pharmacy Hub"
                style={{
                  width: "100%",
                  height: "40px",
                  padding: "0 var(--space-3)",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--color-border-default)",
                  backgroundColor: "var(--color-bg-surface)",
                  color: "var(--color-text-main)",
                  fontSize: "var(--text-xs)",
                }}
              />
            </div>
          </div>

          {selectedBox?.recalled && (
            <div role="alert" style={{ marginBottom: "var(--space-3)", padding: "var(--space-3)", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-danger-bg)", color: "var(--color-danger-fg)", fontSize: "var(--text-xs)", display: "flex", alignItems: "center", gap: "8px" }}>
              <AlertOctagon size={16} />
              <span>Batch #{selectedBox.batchId} is recalled. Shipping is blocked.</span>
            </div>
          )}

          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "var(--text-sm)", marginBottom: "var(--space-4)", cursor: "pointer" }}>
            <input
              type="checkbox"
              checked={confirmedCount}
              onChange={(e) => setConfirmedCount(e.target.checked)}
              data-testid="ship-confirm-count-checkbox"
            />
            <span>
              I confirm physical seal integrity and unit count ({selectedBox?.memberCount ?? 0} units) for dispatch.
            </span>
          </label>

          <Button
            type="button"
            variant="primary"
            size="lg"
            icon={<Send size={16} />}
            disabled={!canShipSelected}
            onClick={() => void handleShipBox()}
            data-testid="ship-submit-btn"
          >
            <Truck size={16} style={{ display: "none" }} />
            Dispatch Shipment On-Chain
          </Button>
        </Card>
      )}

      {shippedBanner && (
        <div
          role="status"
          data-testid="ship-confirmed-banner"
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
            <strong>Box #{shippedBanner.boxId} Shipped!</strong> Bound to receiver{" "}
            <code>{formatAddress(shippedBanner.receiver)}</code>.
          </div>
        </div>
      )}

      <V3OperationModal
        isOpen={showModal}
        state={opState}
        title={opState.op === "cancel_shipment" ? "Cancelling Shipment" : "Shipping Box On-Chain"}
        onClose={() => {
          setShowModal(false);
          dispatchOp({ type: "RESET", op: "ship" });
        }}
        onResolveStatus={() => void handleResolveStatus()}
        isResolvingStatus={isResolvingStatus}
        resolveNotice={resolveNotice}
      />
    </V3AppShell>
  );
}
