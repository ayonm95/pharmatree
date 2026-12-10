"use client";

import React, { useState, useEffect, useRef, useCallback, useReducer } from "react";
import Link from "next/link";
import { ethers } from "ethers";
import {
  PHARMA_TREE_ABI,
  PHARMA_TREE_CONTRACT,
  PHARMA_TREE_FORWARDER_ABI,
  PHARMA_TREE_FORWARDER_CONTRACT,
  PHARMA_TREE_CHAIN_ID,
} from "@/lib/pharmaTree";
import { parseGs1DigitalLink, parseGs1ElementString, buildGs1DigitalLink } from "@/lib/gs1";
import { computeSerialHash, generateClientSerial, normalizeSerial } from "@/lib/serial";
import { isV3Enabled } from "@/lib/v3/contractConfig";
import { isBytes32Hex, parseScannedUnitInput, signForwardRequestWithBrowserWallet } from "@/components/v3/v3Client";
import { getKnownSerial, getKnownUnitData, getAllKnownSerials, saveKnownSerial } from "@/lib/clientUnits";
import {
  dispenseReducer,
  initialDispenseState,
  canStart,
  type DispenseEvent,
} from "@/lib/pos/dispenseMachine";
import { derivePosDisplayState } from "@/lib/pos/posDisplayState";
import {
  playBeepSuccess,
  playSirenAlarm,
  playDispensedSuccess,
  playClickSound,
  triggerHaptic,
} from "@/lib/audio-alerts";
import { useHardwareBarcodeScanner } from "@/hooks/useHardwareBarcodeScanner";
import { useChainData } from "@/hooks/useChainData";
import { Sidebar } from "@/components/wallet/Sidebar";
import { MobileNavDrawer } from "@/components/wallet/MobileNavDrawer";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { StatusBadge } from "@/components/ui/StatusBadge";
import { CopyableHash } from "@/components/ui/CopyableHash";
import { PosInspectionSkeleton } from "@/components/pos/PosInspectionSkeleton";
import { TransactionProgressModal } from "@/components/ui/TransactionProgressModal";
import { NetworkSyncBar } from "@/components/ui/NetworkSyncBar";
import { formatAddress } from "@/lib/format";
import {
  Scan,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Pill,
  Zap,
  Volume2,
  VolumeX,
  Camera,
  CameraOff,
  Keyboard,
  ExternalLink,
  History,
  Menu,
  Wallet,
  Plus,
  AlertOctagon,
  RotateCcw,
  Lock,
  Clock,
} from "lucide-react";

type VerificationResult = {
  isV3?: boolean;
  v3Status?: number;
  unitHash?: string;
  effectiveOwner?: string;
  boxId?: string | null;
  boxStatus?: string | null;
  box?: {
    boxId: string;
    owner: string;
    intendedReceiver?: string | null;
    status: string;
    memberCount: number;
    batchId: number;
  } | null;
  authentic: boolean;
  canDispense?: boolean;
  dispensable?: boolean;
  blockReason?: string | null;
  tierFailed?: number;
  reason?: string;
  message?: string;
  error?: string;
  unit?: {
    id: number;
    unitHash?: string;
    batchId?: number;
    boxId?: string | null;
    parentId?: string;
    rootId?: string;
    level?: number;
    levelName: string;
    manufacturer: string;
    currentOwner: string;
    pendingReceiver?: string;
    status: number;
    statusName: string;
    quantity: string;
    metadata: string;
    expiry?: number;
  };
  tiers?: {
    tier1_registered: boolean;
    tier2_unsold: boolean;
    tier3_custodyMatch: boolean;
    tier4_integrity: boolean;
    tier5_tamperValid: boolean;
  };
  diversionDetected?: boolean;
  packagingSerialVerified?: boolean;
  tamperSealStatus?: "verified" | "unverified" | "invalid" | "consumed" | "locked";
  tamperSealMessage?: string;
  consumedAt?: string | null;
  lockedUntil?: string | null;
  sealResult?: {
    valid: boolean;
    state: string;
    message?: string;
    failedAttempts?: number;
    lockedUntil?: string | null;
  };
  scanRecord?: {
    scanCount: number;
    firstScanTime: number;
    lastScanTime: number;
  };
};

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const win = window as any;
  if (!win.__pharmaAudioCtx) {
    const AudioContextClass = win.AudioContext || win.webkitAudioContext;
    if (AudioContextClass) {
      win.__pharmaAudioCtx = new AudioContextClass();
    }
  }
  if (win.__pharmaAudioCtx && win.__pharmaAudioCtx.state === "suspended") {
    win.__pharmaAudioCtx.resume().catch(() => {});
  }
  return win.__pharmaAudioCtx || null;
}

export function AudioAlertBanner({
  onEnable,
}: {
  onEnable?: () => void;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="audio-alert-banner"
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        padding: "var(--space-3) var(--space-4)",
        backgroundColor: "var(--color-primary-subtle)",
        border: "1px solid var(--color-primary-border)",
        borderRadius: "var(--radius-control)",
        marginBottom: "var(--space-4)",
        fontSize: "var(--text-sm)",
        color: "var(--color-text-main)",
        gap: "var(--space-3)",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
        <Volume2 size={18} style={{ color: "var(--color-primary)", flexShrink: 0 }} />
        <span>
          <strong>Audio Alerts Suspended:</strong> Modern browsers require user interaction before anti-counterfeit alarm sirens can sound.
        </span>
      </div>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={onEnable}
        style={{ whiteSpace: "nowrap", flexShrink: 0 }}
      >
        Enable Audio Alerts
      </Button>
    </div>
  );
}

export function CameraViewfinderContainer({
  children,
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-testid="camera-viewfinder-container"
      style={{
        aspectRatio: "4 / 3",
        minHeight: "280px",
        maxHeight: "360px",
        width: "100%",
        backgroundColor: "var(--color-bg-muted)",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        position: "relative",
        overflow: "hidden",
        ...style,
      }}
      {...props}
    >
      {children}
    </div>
  );
}

export function LockoutCountdownTimer({
  lockedUntil,
  onExpire,
}: {
  lockedUntil?: string | null;
  onExpire?: () => void;
}) {
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    if (lockedUntil) {
      const target = new Date(lockedUntil).getTime();
      return Math.max(0, Math.floor((target - Date.now()) / 1000));
    }
    return 86400; // 24-hour default cooldown
  });

  useEffect(() => {
    const target = lockedUntil ? new Date(lockedUntil).getTime() : Date.now() + 86400 * 1000;
    let interval: NodeJS.Timeout | null = null;
    const updateRemaining = () => {
      const remaining = Math.max(0, Math.floor((target - Date.now()) / 1000));
      setRemainingSeconds(remaining);
      if (remaining <= 0) {
        if (interval) {
          clearInterval(interval);
          interval = null;
        }
        if (onExpire) onExpire();
      }
    };
    updateRemaining();
    if (Math.max(0, Math.floor((target - Date.now()) / 1000)) > 0) {
      interval = setInterval(updateRemaining, 1000);
    }
    return () => {
      if (interval) clearInterval(interval);
    };
  }, [lockedUntil, onExpire]);

  const hours = Math.floor(remainingSeconds / 3600);
  const minutes = Math.floor((remainingSeconds % 3600) / 60);
  const seconds = remainingSeconds % 60;
  const formatted = `${hours.toString().padStart(2, "0")}h ${minutes
    .toString()
    .padStart(2, "0")}m ${seconds.toString().padStart(2, "0")}s`;

  return (
    <div
      role="timer"
      aria-live="polite"
      data-testid="lockout-countdown-timer"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: "6px",
        padding: "4px 10px",
        backgroundColor: "var(--color-danger-subtle)",
        border: "1px solid var(--color-danger-border)",
        borderRadius: "var(--radius-control)",
        color: "var(--color-danger-fg)",
        fontSize: "var(--text-xs)",
        fontWeight: 600,
        marginTop: "var(--space-2)",
      }}
    >
      <Clock size={14} style={{ color: "var(--color-danger-fg)", flexShrink: 0 }} />
      <span>
        {remainingSeconds > 0
          ? `Lockout expires in: ${formatted}`
          : "Lockout cooldown expired. Ready for re-verification."}
      </span>
    </div>
  );
}

type ScanActivityItem = {
  id: string;
  unitId: number;
  type: "VERIFIED" | "COUNTERFEIT" | "DISPENSED" | "QUARANTINED" | "NOTICE" | "QUARANTINE";
  title: string;
  timestamp: number;
  details: string;
  txHash?: string;
};

function createIdempotencyKey(unitId: number | string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `pos-${unitId}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

async function signForwardRequestForSale(params: {
  unitId: number;
  ownerAddress: string;
  dispenseQty: number;
  totalAvail: number;
  childSerialHash: string;
}): Promise<Record<string, unknown> | undefined> {
  const { unitId, ownerAddress, dispenseQty, totalAvail, childSerialHash } = params;
  const provider = new ethers.BrowserProvider((window as any).ethereum);
  const signer = await provider.getSigner();
  const signerAddr = await signer.getAddress();
  if (signerAddr.toLowerCase() !== ownerAddress.toLowerCase()) {
    return undefined;
  }

  const forwarder = new ethers.Contract(
    PHARMA_TREE_FORWARDER_CONTRACT,
    PHARMA_TREE_FORWARDER_ABI,
    provider
  );
  const iface = new ethers.Interface(PHARMA_TREE_ABI);
  const calldata =
    dispenseQty >= totalAvail
      ? iface.encodeFunctionData("markAsSold", [unitId])
      : iface.encodeFunctionData("sellQuantityWithSerialHash", [unitId, dispenseQty, childSerialHash]);
  const forwardNonce = await forwarder.nonces(signerAddr);
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const forwardDomain = {
    name: "PharmaTreeForwarder",
    version: "1",
    chainId: Number(PHARMA_TREE_CHAIN_ID),
    verifyingContract: PHARMA_TREE_FORWARDER_CONTRACT,
  };
  const forwardTypes = {
    ForwardRequest: [
      { name: "from", type: "address" },
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "gas", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "deadline", type: "uint48" },
      { name: "data", type: "bytes" },
    ],
  };
  const forwardMessage = {
    from: signerAddr,
    to: PHARMA_TREE_CONTRACT,
    value: BigInt(0),
    gas: BigInt(500000),
    nonce: forwardNonce,
    deadline,
    data: calldata,
  };
  const signature = await signer.signTypedData(forwardDomain, forwardTypes, forwardMessage);
  return {
    from: signerAddr,
    to: PHARMA_TREE_CONTRACT,
    value: 0,
    gas: 500000,
    deadline,
    data: calldata,
    signature,
  };
}

export default function VendorPosPage() {
  const { account, connected, role, isAdmin, loading: chainLoading, connectWallet } = useChainData();

  // Navigation drawer for mobile
  const [mobileNavOpen, setMobileNavOpen] = useState(false);

  // Sound toggle
  const [soundEnabled, setSoundEnabled] = useState(true);

  // Scanner states
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraLoading, setCameraLoading] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState("");
  const [isVerifying, setIsVerifying] = useState(false);
  const [dispenseState, dispatchDispense] = useReducer(dispenseReducer, initialDispenseState);
  const dispenseStateRef = useRef(dispenseState);
  useEffect(() => {
    dispenseStateRef.current = dispenseState;
  }, [dispenseState]);
  const dispatchDispenseSync = useCallback((event: DispenseEvent) => {
    dispenseStateRef.current = dispenseReducer(dispenseStateRef.current, event);
    dispatchDispense(event);
  }, []);
  const attemptIdRef = useRef<number>(0);
  const lastIdempotencyKeyRef = useRef<string>("");
  const [v3Mode, setV3Mode] = useState<boolean>(() => isV3Enabled());
  const [v3UseManagedSigner, setV3UseManagedSigner] = useState<boolean>(true);
  const pendingAttemptMetaRef = useRef<{
    attemptId: number;
    unitId: number;
    unitHash?: string;
    preQuantity: number;
    attemptedQty: number;
  } | null>(null);
  const [isResolvingStatus, setIsResolvingStatus] = useState(false);
  const [resolveStatusNotice, setResolveStatusNotice] = useState<string | null>(null);
  const [isLoggingIncident, setIsLoggingIncident] = useState(false);
  const [audioSuspended, setAudioSuspended] = useState<boolean>(true);
  const stepTimer1Ref = useRef<NodeJS.Timeout | null>(null);
  const stepTimer2Ref = useRef<NodeJS.Timeout | null>(null);

  const isDispensing = dispenseState.kind === "in_flight";
  const dispenseStep: 1 | 2 | 3 | 4 = dispenseState.kind === "in_flight"
    ? dispenseState.step
    : dispenseState.kind === "confirmed"
    ? 4
    : dispenseState.kind === "unknown"
    ? 3
    : 1;
  const dispenseTxHash = dispenseState.kind === "confirmed" ? dispenseState.txHash : undefined;
  const dispenseError = dispenseState.kind === "failed" ? dispenseState.code : null;
  const showDispenseModal = dispenseState.kind !== "idle";

  useEffect(() => {
    if (typeof window !== "undefined") {
      const ctx = getAudioContext();
      if (ctx && ctx.state === "running") {
        setAudioSuspended(false);
      }
    }
    return () => {
      if (stepTimer1Ref.current) {
        clearTimeout(stepTimer1Ref.current);
        stepTimer1Ref.current = null;
      }
      if (stepTimer2Ref.current) {
        clearTimeout(stepTimer2Ref.current);
        stepTimer2Ref.current = null;
      }
    };
  }, []);

  const handleEnableAudio = async () => {
    try {
      const ctx = getAudioContext();
      if (ctx && ctx.state === "suspended") {
        await ctx.resume();
      }
      playClickSound();
    } catch (err) {
      console.warn("Failed to resume AudioContext:", err);
    }
    setAudioSuspended(false);
  };

  // Verification & Product Inspection state
  const [currentVerification, setCurrentVerification] = useState<VerificationResult | null>(null);
  const [scannedUnitId, setScannedUnitId] = useState<number | null>(null);
  const [scannedSerial, setScannedSerial] = useState<string>("");
  const [scannedGtin, setScannedGtin] = useState<string>("");
  const [scannedLot, setScannedLot] = useState<string>("");
  const [manualSerialInput, setManualSerialInput] = useState<string>("");
  const [manualGtinInput, setManualGtinInput] = useState<string>("");
  const [manualLotInput, setManualLotInput] = useState<string>("");
  const [scratchSecret, setScratchSecret] = useState("");
  const [dispenseQty, setDispenseQty] = useState<number>(1);
  const [dispenseResult, setDispenseResult] = useState<{
    txHash?: string | null;
    dispensedQty: number;
    remainingQty: number;
    soldUnitId?: number;
    isFractional?: boolean;
    childSerial?: string;
    isMined?: boolean;
  } | null>(null);
  const [incidentLoggedId, setIncidentLoggedId] = useState<string | null>(null);
  const [tenantInfo, setTenantInfo] = useState<{ id: string; tier: string; quotaRemaining?: number } | null>(null);
  const [showTenantPrompt, setShowTenantPrompt] = useState(false);
  const [tenantKeyInput, setTenantKeyInput] = useState("");
  const [hasTenantKey, setHasTenantKey] = useState(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const existing = sessionStorage.getItem("pharma_tenant_key") || "";
      setTenantKeyInput(existing);
      setHasTenantKey(Boolean(existing.trim()));
      const params = new URLSearchParams(window.location.search);
      if (params.get("v3") === "1" || params.get("version") === "v3") {
        setV3Mode(true);
      }
    }
  }, []);

  // Step 1.10: POS pre-sale card & 400ms activation delay bound to unit render
  const [confirmEnabled, setConfirmEnabled] = useState(false);
  const [renderVersion, setRenderVersion] = useState(0);
  const dispenseInFlightRef = useRef(false);

  // Recent scan history during this shift
  const [scanHistory, setScanHistory] = useState<ScanActivityItem[]>([]);

  // P3-01: Intelligent payload-aware scanner debounce
  const lastScannedTimeRef = useRef<number>(0);
  const lastScannedPayloadRef = useRef<string>("");
  const html5QrCodeRef = useRef<any>(null);

  // Active terminal vendor identity: default to pharmacy dispensary (holding unit #8) or connected account
  const [selectedDispensary, setSelectedDispensary] = useState<string>("0xe88a5608B536BCc9d557823234BacA9a00F2540B");
  const activeVendorAddress = account || selectedDispensary;

  // Process a scanned code
  const processScannedCode = useCallback(
    async (rawCode: string) => {
      if (dispenseStateRef.current.kind === "in_flight" || dispenseStateRef.current.kind === "unknown") {
        return;
      }
      const now = Date.now();
      // Debounce duplicate scans of the exact same barcode payload within 1200ms
      if (rawCode === lastScannedPayloadRef.current && now - lastScannedTimeRef.current < 1200) {
        return;
      }
      // Minimal optical bounce guard (250ms) for distinct codes
      if (now - lastScannedTimeRef.current < 250) {
        return;
      }
      lastScannedPayloadRef.current = rawCode;
      lastScannedTimeRef.current = now;

      const trimmedRaw = rawCode.trim();
      const parsedV3 = parseScannedUnitInput(trimmedRaw);
      const hasExplicitUnitHash =
        isBytes32Hex(trimmedRaw) || /(?:\?|&)unitHash=0x[0-9a-fA-F]{64}/i.test(trimmedRaw);
      const shouldUseV3 = hasExplicitUnitHash || (v3Mode && parsedV3.unitHash !== null);

      if (shouldUseV3 && parsedV3.unitHash) {
        setV3Mode(true);
        const unitHash = parsedV3.unitHash.toLowerCase();
        setScannedUnitId(null);
        setManualInput(unitHash);
        setScannedSerial(parsedV3.serial || "");
        setScannedGtin(parsedV3.gtin || "");
        setScannedLot(parsedV3.lot || "");
        setManualSerialInput(parsedV3.serial || "");
        setManualGtinInput(parsedV3.gtin || "");
        setManualLotInput(parsedV3.lot || "");
        setDispenseQty(1);
        setDispenseResult(null);
        setIncidentLoggedId(null);
        setScratchSecret(parsedV3.scratchSecret || "");
        setIsVerifying(true);

        try {
          const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
          const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
          if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

          const res = await fetch("/api/v3/pos/verify", {
            method: "POST",
            headers: reqHeaders,
            body: JSON.stringify({
              unitHash,
              gtin: parsedV3.gtin || undefined,
              lot: parsedV3.lot || undefined,
              serial: parsedV3.serial || undefined,
              gs1Payload: parsedV3.gs1Payload || undefined,
              scratchSecret: parsedV3.scratchSecret || undefined,
              vendorAddress: activeVendorAddress,
              audience: "pos",
            }),
          });

          const tId = res.headers.get("x-tenant-id");
          const tTier = res.headers.get("x-tenant-tier");
          const tQuota = res.headers.get("x-tenant-quota-remaining");
          if (tId) {
            setTenantInfo({
              id: tId,
              tier: tTier || "standard",
              quotaRemaining: tQuota !== null ? Number(tQuota) : undefined,
            });
          }

          const data = await res.json().catch(() => ({}));
          const rawStatus = Number(data.unit?.status ?? 0);
          const isSold = rawStatus === 2;
          const isQuarantined = rawStatus === 3;
          const isShipped =
            data.boxStatus === "SHIPPED" || data.blockReason === "IN_TRANSIT_PENDING_ACCEPTANCE";
          const mappedStatus = isSold ? 2 : isQuarantined ? 3 : isShipped ? 1 : 0;
          const batchIdNum = Number(data.unit?.batchId ?? 0);
          const boxIdStr = data.boxId ?? data.unit?.boxId ?? null;
          const boxStatusStr = data.boxStatus ?? data.box?.status ?? null;
          const boxSummary = boxIdStr
            ? `Box #${boxIdStr} (${boxStatusStr || "UNKNOWN"})`
            : "Loose (Unboxed)";
          const lotSummary = parsedV3.lot ? `Lot ${parsedV3.lot}` : `Batch #${batchIdNum}`;

          const adapted: VerificationResult = {
            ...data,
            isV3: true,
            v3Status: rawStatus,
            unitHash: data.unitHash || unitHash,
            effectiveOwner: data.effectiveOwner || data.unit?.effectiveOwner || data.unit?.owner,
            boxId: boxIdStr,
            boxStatus: boxStatusStr,
            box: data.box ?? null,
            error: !res.ok && res.status >= 500 ? data.error || `HTTP_${res.status}` : data.error,
            unit: data.unit
              ? {
                  id: batchIdNum,
                  unitHash: data.unitHash || unitHash,
                  batchId: batchIdNum,
                  boxId: boxIdStr,
                  rootId: String(batchIdNum),
                  levelName: boxIdStr ? "Boxed Unit (v3)" : "Loose Unit (v3)",
                  manufacturer: data.unit.owner || "",
                  currentOwner: data.effectiveOwner || data.unit.effectiveOwner || data.unit.owner || "",
                  pendingReceiver: data.box?.intendedReceiver || ethers.ZeroAddress,
                  status: mappedStatus,
                  statusName:
                    data.unit.statusName ||
                    (isSold ? "SOLD" : isQuarantined ? "QUARANTINED" : "ACTIVE"),
                  quantity: isSold ? "0" : "1",
                  metadata: `${lotSummary} · ${boxSummary}`,
                  expiry: data.unit.expiry,
                }
              : undefined,
          };

          setCurrentVerification(adapted);
          setDispenseQty(1);

          if (!res.ok && !data.unit) {
            if (soundEnabled) playSirenAlarm();
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "COUNTERFEIT",
                title: `ALERT: ${data.reason || data.error || "UNIT_NOT_FOUND"}`,
                timestamp: now,
                details: data.message || `Unit ${unitHash.slice(0, 14)}… not found on PharmaTreeV3.`,
              },
              ...prev.slice(0, 19),
            ]);
          } else if (adapted.authentic && (adapted.canDispense ?? adapted.dispensable)) {
            if (soundEnabled) playBeepSuccess();
            triggerHaptic(60);
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "VERIFIED",
                title: `Unit ${unitHash.slice(0, 14)}… (${boxSummary})`,
                timestamp: now,
                details: `Active 1 unit. Effective Owner: ${formatAddress(adapted.effectiveOwner || "")}`,
              },
              ...prev.slice(0, 19),
            ]);
          } else if (adapted.blockReason === "IN_TRANSIT_PENDING_ACCEPTANCE" || isShipped) {
            if (soundEnabled) playClickSound();
            triggerHaptic(40);
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "NOTICE",
                title: `IN-TRANSIT: Box #${boxIdStr || "?"} Shipped`,
                timestamp: now,
                details: data.message || "Unit is inside a Shipped box awaiting delivery receipt.",
              },
              ...prev.slice(0, 19),
            ]);
          } else if (adapted.blockReason === "BOX_NOT_RECEIVED" || adapted.blockReason === "BOX_CLOSED") {
            if (soundEnabled) playClickSound();
            triggerHaptic(40);
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "NOTICE",
                title: `BOX LOCKED: ${boxSummary}`,
                timestamp: now,
                details: data.message || `Unit inside ${boxStatusStr} box cannot be sold until Received.`,
              },
              ...prev.slice(0, 19),
            ]);
          } else if (adapted.blockReason === "REJECTED_QUARANTINE" || isQuarantined) {
            if (soundEnabled) playClickSound();
            triggerHaptic([100, 100]);
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "QUARANTINE",
                title: "QUARANTINE: Unit Isolated",
                timestamp: now,
                details: data.message || "Unit is quarantined on-chain.",
              },
              ...prev.slice(0, 19),
            ]);
          } else {
            if (soundEnabled) playSirenAlarm();
            triggerHaptic([200, 100, 200, 100, 300]);
            setScanHistory((prev) => [
              {
                id: `${now}-${unitHash}`,
                unitId: batchIdNum,
                type: "COUNTERFEIT",
                title: `ALERT: ${adapted.reason || adapted.blockReason || "BLOCKED"}`,
                timestamp: now,
                details: data.message || `Unit ${unitHash.slice(0, 14)}… failed v3 audit.`,
              },
              ...prev.slice(0, 19),
            ]);
          }
        } catch (err: any) {
          console.error("v3 verification failed:", err);
          if (soundEnabled) playClickSound();
          setCurrentVerification({
            isV3: true,
            unitHash,
            authentic: false,
            error: "NETWORK_ERROR",
            message: err?.message || "Failed to reach v3 verification endpoint.",
          });
        } finally {
          setIsVerifying(false);
        }
        return;
      }

      let cleanId = trimmedRaw;
      let extractedSerial: string | undefined = undefined;
      let extractedSecret: string | undefined = undefined;
      let extractedGtin = "";
      let extractedLot = "";

      // Check if URL with query parameters (e.g. /verify?id=10&serial=...&gtin=...&lot=...&secret=...)
      if (cleanId.includes("?") || cleanId.includes("&")) {
        try {
          const urlObj = new URL(cleanId, "https://pharmatree.local");
          const qId = urlObj.searchParams.get("id") || urlObj.searchParams.get("unitId");
          const qSerial = urlObj.searchParams.get("serial");
          const qSecret = urlObj.searchParams.get("secret");
          const qGtin = urlObj.searchParams.get("gtin");
          const qLot = urlObj.searchParams.get("lot");
          if (qId) cleanId = qId;
          if (qSerial) extractedSerial = qSerial;
          if (qSecret) extractedSecret = qSecret;
          if (qGtin) extractedGtin = qGtin;
          if (qLot) extractedLot = qLot;
        } catch {}
      } else if (cleanId.includes(":") || cleanId.includes(",")) {
        const parts = cleanId.split(/[:,\s]+/).map((s) => s.trim()).filter(Boolean);
        if (parts.length >= 1 && !isNaN(Number(parts[0]))) {
          cleanId = parts[0];
          if (parts[1]) extractedSerial = parts[1];
          if (parts[2]) extractedSecret = parts[2];
        }
      }

      // Check if code is a GS1 Digital Link or GS1 Element String
      const gs1Link = parseGs1DigitalLink(cleanId);
      const gs1Elem = !gs1Link ? parseGs1ElementString(cleanId) : null;
      const gs1 = gs1Link || gs1Elem;

      if (gs1) {
        if (gs1.serial) extractedSerial = gs1.serial;
        if (gs1.gtin) extractedGtin = gs1.gtin;
        if (gs1.lot) extractedLot = gs1.lot;
        // Ensure GS1 scans preserve GTIN, Lot, and Serial without replacing cleanId with numeric serial digits
      } else if (cleanId.includes("unitId=")) {
        const match = cleanId.match(/unitId=(\d+)/);
        if (match) cleanId = match[1];
      } else if (cleanId.includes("-")) {
        const parts = cleanId.split("-");
        const lastPart = parts[parts.length - 1];
        if (!isNaN(Number(lastPart))) cleanId = lastPart;
      }

      // If raw input looks like a bare packaging serial, check locally known units first
      if ((isNaN(Number(cleanId)) || Number(cleanId) <= 0) && !extractedSerial && !extractedGtin && typeof window !== "undefined") {
        const normalizedInput = normalizeSerial(cleanId);
        const localMatch = Object.values(getAllKnownSerials()).find(
          (entry) => normalizeSerial(entry.serial) === normalizedInput
        );
        if (localMatch) {
          cleanId = String(localMatch.unitId);
          extractedSerial = localMatch.serial;
          if (localMatch.gtin) extractedGtin = localMatch.gtin;
          if (localMatch.lot) extractedLot = localMatch.lot;
        } else if (normalizedInput.length >= 6) {
          extractedSerial = normalizedInput;
        }
      }

      const numId = Number(cleanId);
      const isNumValid = !isNaN(numId) && numId > 0;
      if (!isNumValid && !extractedSerial && !extractedGtin) {
        if (soundEnabled) playSirenAlarm();
        return;
      }

      const knownData = isNumValid && typeof window !== "undefined" ? getKnownUnitData(numId) : null;
      const knownSerial = isNumValid && typeof window !== "undefined" ? getKnownSerial(numId) : null;
      const activeSerial = extractedSerial || knownData?.serial || knownSerial || "";
      const activeGtin = extractedGtin || knownData?.gtin || "";
      const activeLot = extractedLot || knownData?.lot || "";
      const activeSecret = extractedSecret || "";

      if (isNumValid) {
        setScannedUnitId(numId);
        setManualInput(String(numId));
      }
      setScannedSerial(activeSerial);
      setScannedGtin(activeGtin);
      setScannedLot(activeLot);
      setManualSerialInput(activeSerial);
      setManualGtinInput(activeGtin);
      setManualLotInput(activeLot);
      setDispenseResult(null);
      setIncidentLoggedId(null);
      setScratchSecret(activeSecret);
      setIsVerifying(true);

      try {
        const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
        const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
        if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

        const effectiveAudience = activeSerial ? "pos" : "consumer";
        const res = await fetch("/api/pos/verify", {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify({
            unitId: isNumValid ? numId : undefined,
            serial: activeSerial || undefined,
            gtin: activeGtin || undefined,
            lot: activeLot || undefined,
            scratchSecret: activeSecret || undefined,
            vendorAddress: activeVendorAddress,
            audience: effectiveAudience,
          }),
        });

        const tId = res.headers.get("x-tenant-id");
        const tTier = res.headers.get("x-tenant-tier");
        const tQuota = res.headers.get("x-tenant-quota-remaining");
        if (tId) {
          setTenantInfo({
            id: tId,
            tier: tTier || "standard",
            quotaRemaining: tQuota !== null ? Number(tQuota) : undefined,
          });
        }

        const data: VerificationResult = await res.json();
        setCurrentVerification(data);

        const resolvedUnitId = data.unit?.id ? Number(data.unit.id) : (isNumValid ? numId : 0);
        if (resolvedUnitId > 0) {
          setScannedUnitId(resolvedUnitId);
          setManualInput(String(resolvedUnitId));
        }

        const historyId = resolvedUnitId || numId || 0;
        if (!res.ok || data.error) {
          if (soundEnabled) playClickSound();
          setScanHistory((prev) => [
            {
              id: `${now}-${historyId}`,
              unitId: historyId,
              type: "COUNTERFEIT",
              title: `SYSTEM NOTICE: ${data.error || "CONNECTION_FAILED"}`,
              timestamp: now,
              details: data.message || `System error verifying Unit #${historyId}. Please retry.`,
            },
            ...prev.slice(0, 19),
          ]);
        } else if (data.authentic && (data.canDispense ?? data.dispensable)) {
          if (soundEnabled) playBeepSuccess();
          triggerHaptic(60);

          const maxQ = data.unit?.quantity ? Number(data.unit.quantity) : 1;
          setDispenseQty(maxQ);

          setScanHistory((prev) => [
            {
              id: `${now}-${historyId}`,
              unitId: historyId,
              type: "VERIFIED",
              title: data.unit?.metadata || `Unit #${historyId}`,
              timestamp: now,
              details: `Stock Active: ${data.unit?.quantity} units. Owner: ${formatAddress(data.unit?.currentOwner || "")}`,
            },
            ...prev.slice(0, 19),
          ]);
        } else if (data.authentic && !activeSerial) {
          // Unit inspected on-chain without packaging serial: authentic stock unit, prompt for serial before dispensing
          if (soundEnabled) playClickSound();
          triggerHaptic(40);

          setScanHistory((prev) => [
            {
              id: `${now}-${historyId}`,
              unitId: historyId,
              type: "NOTICE",
              title: data.unit?.metadata || `Unit #${historyId}`,
              timestamp: now,
              details: `On-chain verified. Packaging serial unverified: scan packaging DataMatrix or enter serial to dispense.`,
            },
            ...prev.slice(0, 19),
          ]);
        } else if (data.blockReason === "IN_TRANSIT_PENDING_ACCEPTANCE" || data.unit?.status === 1) {
          // In-transit unit: authentic, dispensing locked until accepted, zero false counterfeit alarms
          if (soundEnabled) playClickSound();
          triggerHaptic(40);

          setScanHistory((prev) => [
            {
              id: `${now}-${numId}`,
              unitId: numId,
              type: "NOTICE",
              title: "IN-TRANSIT: Awaiting Delivery Acceptance",
              timestamp: now,
              details: data.message || `Unit #${numId} is in transit awaiting recipient acceptance.`,
            },
            ...prev.slice(0, 19),
          ]);
        } else if (data.blockReason === "REJECTED_QUARANTINE" || data.reason === "REJECTED_TRANSIT" || data.unit?.status === 3) {
          // Quarantined unit: quality failure, not counterfeit
          if (soundEnabled) playClickSound();
          triggerHaptic([100, 100]);

          setScanHistory((prev) => [
            {
              id: `${now}-${numId}`,
              unitId: numId,
              type: "QUARANTINE",
              title: "QUARANTINE: Batch Rejected in Transit",
              timestamp: now,
              details: data.message || `Unit #${numId} was rejected during transit and is held in quarantine.`,
            },
            ...prev.slice(0, 19),
          ]);
        } else {
          if (soundEnabled) playSirenAlarm();
          triggerHaptic([200, 100, 200, 100, 300]);

          const reasonLabel = data.reason || data.blockReason || "COUNTERFEIT_DETECTED";
          setScanHistory((prev) => [
            {
              id: `${now}-${numId}`,
              unitId: numId,
              type: "COUNTERFEIT",
              title: `ALERT: ${reasonLabel}`,
              timestamp: now,
              details: data.message || `Unit #${numId} failed on-chain audit.`,
            },
            ...prev.slice(0, 19),
          ]);
        }
      } catch (err: any) {
        console.error("Verification failed:", err);
        if (soundEnabled) playClickSound();
        setCurrentVerification({
          authentic: false,
          error: "NETWORK_ERROR",
          message: err.message || "Failed to reach verification endpoint. Please check your internet connection.",
        });
      } finally {
        setIsVerifying(false);
      }
    },
    [activeVendorAddress, soundEnabled, v3Mode]
  );

  // Hook hardware USB/Bluetooth barcode scanner gun
  useHardwareBarcodeScanner({
    onScan: (scannedText) => {
      processScannedCode(scannedText);
    },
    enabled: dispenseState.kind !== "in_flight" && dispenseState.kind !== "unknown",
  });

  // Camera initialization with html5-qrcode
  useEffect(() => {
    let isMounted = true;

    async function initCamera() {
      if (!cameraActive) {
        if (html5QrCodeRef.current) {
          try {
            await html5QrCodeRef.current.stop();
            html5QrCodeRef.current.clear();
          } catch {
            // Ignore
          }
          html5QrCodeRef.current = null;
        }
        return;
      }

      setCameraLoading(true);
      setCameraError(null);

      try {
        const { Html5Qrcode } = await import("html5-qrcode");
        if (!isMounted) return;

        const html5QrCode = new Html5Qrcode("pos-camera-viewfinder");
        html5QrCodeRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: "environment" },
          {
            fps: 15,
            qrbox: { width: 240, height: 240 },
            aspectRatio: 1.0,
          },
          (decodedText) => {
            processScannedCode(decodedText);
          },
          () => {}
        );
      } catch (err: any) {
        console.error("Camera startup error:", err);
        if (isMounted) {
          setCameraError(err.message || "Could not access optical camera device.");
          setCameraActive(false);
        }
      } finally {
        if (isMounted) setCameraLoading(false);
      }
    }

    initCamera();

    return () => {
      isMounted = false;
      if (html5QrCodeRef.current) {
        try {
          html5QrCodeRef.current.stop().catch(() => {});
          html5QrCodeRef.current.clear();
        } catch {}
      }
    };
  }, [cameraActive, processScannedCode]);

  // Handle on-chain status resolution when dispense outcome is unknown
  async function handleResolveStatus() {
    const currentState = dispenseStateRef.current;
    if (currentState.kind !== "unknown") return;
    const attemptId = currentState.attemptId;

    if (currentVerification?.isV3 && currentVerification.unitHash) {
      const unitHash = currentVerification.unitHash;
      const idemKey = lastIdempotencyKeyRef.current;
      setIsResolvingStatus(true);
      setResolveStatusNotice(null);
      try {
        const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
        const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
        if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

        if (idemKey) {
          const statusRes = await fetch(
            `/api/v3/pos/sale-status?idempotencyKey=${encodeURIComponent(idemKey)}`,
            { method: "GET", headers: reqHeaders }
          );
          if (dispenseStateRef.current.kind !== "unknown" || dispenseStateRef.current.attemptId !== attemptId) {
            return;
          }
          const statusJson = await statusRes.json().catch(() => ({}));
          if (statusRes.ok) {
            if (statusJson.outcome === "confirmed" || statusJson.status === "MINED") {
              setCurrentVerification((prev) =>
                prev?.unit
                  ? {
                      ...prev,
                      v3Status: 2,
                      canDispense: false,
                      dispensable: false,
                      unit: { ...prev.unit, status: 2, statusName: "SOLD", quantity: "0" },
                      tiers: prev.tiers ? { ...prev.tiers, tier2_unsold: false } : prev.tiers,
                    }
                  : prev
              );
              setDispenseResult({
                txHash: statusJson.txHash || null,
                dispensedQty: 1,
                remainingQty: 0,
                soldUnitId: currentVerification.unit?.id || 0,
                isFractional: false,
                isMined: true,
              });
              pendingAttemptMetaRef.current = null;
              setResolveStatusNotice(null);
              dispatchDispenseSync({
                type: "STATUS_RESOLVED",
                attemptId,
                outcome: "confirmed",
                txHash: statusJson.txHash,
              });
              if (soundEnabled) playDispensedSuccess();
              triggerHaptic([100, 50, 150]);
              return;
            }
            if (statusJson.outcome === "failed" || statusJson.status === "FAILED") {
              pendingAttemptMetaRef.current = null;
              setResolveStatusNotice(null);
              dispatchDispenseSync({
                type: "STATUS_RESOLVED",
                attemptId,
                outcome: "failed",
                code: statusJson.error || "NOT_EXECUTED",
              });
              return;
            }
          }
        }

        // Fallback to /api/v3/pos/verify on-chain state inspection
        const verifyRes = await fetch("/api/v3/pos/verify", {
          method: "POST",
          headers: reqHeaders,
          body: JSON.stringify({
            unitHash,
            gtin: scannedGtin || undefined,
            lot: scannedLot || undefined,
            serial: scannedSerial || undefined,
            vendorAddress: activeVendorAddress,
            audience: "pos",
          }),
        });
        if (dispenseStateRef.current.kind !== "unknown" || dispenseStateRef.current.attemptId !== attemptId) {
          return;
        }
        if (!verifyRes.ok) {
          setResolveStatusNotice(
            `Could not confirm on-chain status (HTTP ${verifyRes.status}). Re-dispensing remains locked.`
          );
          return;
        }
        const vJson = await verifyRes.json().catch(() => ({}));
        if (Number(vJson.unit?.status) === 2) {
          setCurrentVerification((prev) =>
            prev?.unit
              ? {
                  ...prev,
                  ...vJson,
                  isV3: true,
                  v3Status: 2,
                  unit: { ...prev.unit, status: 2, statusName: "SOLD", quantity: "0" },
                  tiers: vJson.tiers ?? prev.tiers,
                }
              : prev
          );
          setDispenseResult({
            txHash: null,
            dispensedQty: 1,
            remainingQty: 0,
            soldUnitId: currentVerification.unit?.id || 0,
            isFractional: false,
            isMined: true,
          });
          pendingAttemptMetaRef.current = null;
          setResolveStatusNotice(null);
          dispatchDispenseSync({
            type: "STATUS_RESOLVED",
            attemptId,
            outcome: "confirmed",
          });
          if (soundEnabled) playDispensedSuccess();
          triggerHaptic([100, 50, 150]);
        } else {
          setResolveStatusNotice(
            "Unit is still Active or transaction is pending confirmation. Re-dispensing remains locked."
          );
        }
      } catch (err) {
        console.error("v3 status resolution failed:", err);
        setResolveStatusNotice(
          "On-chain status check failed due to a network error. Re-dispensing remains locked."
        );
      } finally {
        setIsResolvingStatus(false);
      }
      return;
    }

    const unitId = currentVerification?.unit?.id ?? scannedUnitId;
    if (!unitId) {
      setResolveStatusNotice(
        "Unable to verify on-chain status: missing unit identifier. Re-dispensing remains locked."
      );
      return;
    }

    setIsResolvingStatus(true);
    setResolveStatusNotice(null);

    try {
      const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
      const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

      const knownData = typeof window !== "undefined" ? getKnownUnitData(Number(unitId)) : null;
      const serialToSend =
        scannedSerial ||
        (currentVerification?.unit as any)?.serial ||
        knownData?.serial ||
        (typeof window !== "undefined" ? getKnownSerial(Number(unitId)) : undefined) ||
        undefined;
      const gtinToSend = scannedGtin || knownData?.gtin || undefined;
      const lotToSend = scannedLot || knownData?.lot || undefined;

      const res = await fetch("/api/pos/verify", {
        method: "POST",
        headers: reqHeaders,
        body: JSON.stringify({
          unitId,
          serial: serialToSend,
          gtin: gtinToSend,
          lot: lotToSend,
          vendorAddress: activeVendorAddress,
          audience: "pos",
        }),
      });

      if (dispenseStateRef.current.kind !== "unknown" || dispenseStateRef.current.attemptId !== attemptId) {
        return;
      }

      if (!res.ok) {
        setResolveStatusNotice(
          `Could not confirm on-chain status (HTTP ${res.status}). Re-dispensing remains locked.`
        );
        return;
      }

      const data = await res.json();
      if (dispenseStateRef.current.kind !== "unknown" || dispenseStateRef.current.attemptId !== attemptId) {
        return;
      }

      const meta = pendingAttemptMetaRef.current;

      if (data.unit?.status === 2) {
        // Unit was confirmed sold on-chain
        setCurrentVerification((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            ...data,
            unit: data.unit ?? prev.unit,
            tiers: data.tiers ?? prev.tiers,
          };
        });
        if (meta && meta.attemptId === attemptId && meta.unitId === Number(unitId)) {
          setDispenseResult({
            txHash: data.unit?.txHash || null,
            dispensedQty: meta.attemptedQty,
            remainingQty: 0,
            soldUnitId: Number(unitId),
            isFractional: false,
            isMined: true,
          });
        }
        pendingAttemptMetaRef.current = null;
        setResolveStatusNotice(null);
        dispatchDispenseSync({
          type: "STATUS_RESOLVED",
          attemptId,
          outcome: "confirmed",
          txHash: data.unit?.txHash,
        });
        if (soundEnabled) playDispensedSuccess();
        triggerHaptic([100, 50, 150]);
      } else if (
        meta &&
        meta.attemptId === attemptId &&
        meta.unitId === Number(unitId) &&
        Number.isFinite(Number(data.unit?.quantity))
      ) {
        const observedQty = Number(data.unit.quantity);
        if (observedQty < meta.preQuantity) {
          // Stock decreased on-chain (e.g. fractional sale succeeded) -> NEVER unlock NOT_EXECUTED
          setCurrentVerification((prev) => {
            if (!prev) return prev;
            return {
              ...prev,
              ...data,
              unit: data.unit
                ? { ...data.unit, quantity: String(observedQty) }
                : prev.unit
                ? { ...prev.unit, quantity: String(observedQty) }
                : prev.unit,
              tiers: data.tiers ?? (prev.tiers ? { ...prev.tiers, tier2_unsold: observedQty > 0 } : prev.tiers),
            };
          });
          if (observedQty === meta.preQuantity - meta.attemptedQty) {
            setDispenseResult({
              txHash: data.unit?.txHash || null,
              dispensedQty: meta.attemptedQty,
              remainingQty: observedQty,
              soldUnitId: Number(unitId),
              isFractional: true,
              isMined: true,
            });
            pendingAttemptMetaRef.current = null;
            setResolveStatusNotice(null);
            dispatchDispenseSync({
              type: "STATUS_RESOLVED",
              attemptId,
              outcome: "confirmed",
              txHash: data.unit?.txHash,
            });
            if (soundEnabled) playDispensedSuccess();
            triggerHaptic([100, 50, 150]);
          } else {
            setResolveStatusNotice(
              `On-chain quantity decreased from ${meta.preQuantity} to ${observedQty} (concurrent stock change). Re-dispensing remains locked.`
            );
          }
        } else if (data.unit?.status === 0 && observedQty >= meta.preQuantity) {
          // Fail closed: /api/pos/verify reads mined state only; a tx may still be pending in Sepolia mempool
          setResolveStatusNotice(
            `Unit still shows Active on-chain (qty ${observedQty}). Verify no pending transaction exists in Sepolia mempool/Etherscan before retrying; re-dispensing remains locked.`
          );
        } else {
          setResolveStatusNotice(
            `Unable to confirm final on-chain status (status=${String(data.unit?.status)}). Re-dispensing remains locked.`
          );
        }
      } else {
        // Fail closed when snapshot metadata is missing or quantity is non-finite
        setResolveStatusNotice(
          "Could not safely verify pre-attempt quantity snapshot on-chain. Re-dispensing remains locked."
        );
      }
    } catch (err) {
      console.error("Status resolution failed:", err);
      setResolveStatusNotice(
        "On-chain status check failed due to a network error. Re-dispensing remains locked."
      );
    } finally {
      setIsResolvingStatus(false);
    }
  }

  // Execute dispensing
  async function handleDispense() {
    if (!currentVerification?.unit || !canDispense) return;
    if (!canStart(dispenseStateRef.current) || dispenseInFlightRef.current) return;
    if (!confirmEnabled) return;

    if (stepTimer1Ref.current) {
      clearTimeout(stepTimer1Ref.current);
      stepTimer1Ref.current = null;
    }
    if (stepTimer2Ref.current) {
      clearTimeout(stepTimer2Ref.current);
      stepTimer2Ref.current = null;
    }

    attemptIdRef.current += 1;
    const currentAttempt = attemptIdRef.current;
    const isV3Sale = Boolean(currentVerification.isV3 && currentVerification.unitHash);
    const v3UnitHash = currentVerification.unitHash || "";
    const unitId = currentVerification.unit.id;
    const preQuantity = isV3Sale ? 1 : Number(currentVerification.unit.quantity);
    const effectiveAttemptQty = isV3Sale ? 1 : dispenseQty;
    pendingAttemptMetaRef.current = {
      attemptId: currentAttempt,
      unitId: Number(unitId),
      ...(v3UnitHash ? { unitHash: v3UnitHash } : {}),
      preQuantity,
      attemptedQty: effectiveAttemptQty,
    };
    setResolveStatusNotice(null);
    dispenseInFlightRef.current = true;
    dispatchDispenseSync({ type: "START", attemptId: currentAttempt });

    const timeoutOverride =
      typeof window !== "undefined" && typeof (window as any).__PHARMA_V3_OP_TIMEOUT_MS === "number"
        ? (window as any).__PHARMA_V3_OP_TIMEOUT_MS
        : 30_000;
    const abortController = new AbortController();
    const timeoutId = setTimeout(() => {
      abortController.abort();
    }, timeoutOverride);

    try {
      const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
      const clientChildSerial = generateClientSerial(20);
      const idempotencyKey = createIdempotencyKey(isV3Sale ? v3UnitHash : unitId);
      lastIdempotencyKeyRef.current = idempotencyKey;

      const reqHeaders: Record<string, string> = {
        "Content-Type": "application/json",
        "Idempotency-Key": idempotencyKey,
      };
      if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

      let res: Response;
      let data: any;
      const maxRetries = 3;
      let attempt = 0;
      const delays = [1000, 2000, 4000];

      const knownData = typeof window !== "undefined" ? getKnownUnitData(unitId) : null;
      const serialToSend =
        scannedSerial ||
        (currentVerification?.unit as any)?.serial ||
        knownData?.serial ||
        (typeof window !== "undefined" ? getKnownSerial(unitId) : undefined) ||
        undefined;
      const gtinToSend = scannedGtin || knownData?.gtin || undefined;
      const lotToSend = scannedLot || knownData?.lot || undefined;
      const totalAvail = Number(currentVerification.unit.quantity);
      const effectiveChildGtin = gtinToSend || "00300123456785";
      const effectiveChildLot = lotToSend || `LOT-${String(unitId).padStart(4, "0")}`;
      const childPt1Hash = computeSerialHash(effectiveChildGtin, effectiveChildLot, clientChildSerial);

      // Build EIP-712 ForwardRequest automatically when custodian wallet is connected for third-party relayer execution
      let forwardRequest: Record<string, unknown> | undefined = undefined;
      const relayerAddr = (process.env.NEXT_PUBLIC_RELAYER_ADDRESS || "").toLowerCase();
      const ownerAddr = String(currentVerification.effectiveOwner || currentVerification.unit.currentOwner || "").toLowerCase();
      if (isV3Sale) {
        if (!v3UseManagedSigner) {
          const hasEthereum = typeof window !== "undefined" && Boolean((window as any).ethereum);
          if (!hasEthereum || !account || account.toLowerCase() !== ownerAddr || account.toLowerCase() === relayerAddr) {
            clearTimeout(timeoutId);
            const reasonMsg =
              !hasEthereum || !account
                ? `CUSTODY_MISMATCH_REQUIRES_SIGNATURE: MetaMask wallet is required when managed signer vault is disabled. Connect owner wallet (${formatAddress(ownerAddr)}) or enable tenant managed signer vault.`
                : account.toLowerCase() === relayerAddr
                ? "CUSTODY_MISMATCH_REQUIRES_SIGNATURE: Connected wallet matches relayer address; switch to the unit owner wallet or enable tenant managed signer vault."
                : `CUSTODY_MISMATCH_REQUIRES_SIGNATURE: Connected wallet (${formatAddress(account)}) does not match unit effective owner (${formatAddress(ownerAddr)}). Switch MetaMask account or enable tenant managed signer vault.`;
            pendingAttemptMetaRef.current = null;
            dispatchDispenseSync({
              type: "SERVER_ERROR",
              attemptId: currentAttempt,
              status: 400,
              code: reasonMsg,
              outcome: "not_executed",
            });
            if (soundEnabled) playSirenAlarm();
            triggerHaptic([300, 100, 300]);
            return;
          }

          try {
            forwardRequest = await signForwardRequestWithBrowserWallet({
              actorAddress: ownerAddr,
              method: "sellUnit",
              args: [v3UnitHash],
            });
          } catch (fwdErr: any) {
            clearTimeout(timeoutId);
            const msg =
              fwdErr?.code === 4001 || fwdErr?.code === "ACTION_REJECTED"
                ? "MetaMask EIP-712 ForwardRequest signature was rejected."
                : fwdErr?.message || "MetaMask EIP-712 ForwardRequest signing failed.";
            pendingAttemptMetaRef.current = null;
            dispatchDispenseSync({
              type: "SERVER_ERROR",
              attemptId: currentAttempt,
              status: 400,
              code: msg,
              outcome: "not_executed",
            });
            if (soundEnabled) playSirenAlarm();
            triggerHaptic([300, 100, 300]);
            return;
          }

          if (!forwardRequest) {
            clearTimeout(timeoutId);
            pendingAttemptMetaRef.current = null;
            dispatchDispenseSync({
              type: "SERVER_ERROR",
              attemptId: currentAttempt,
              status: 400,
              code: "CUSTODY_MISMATCH_REQUIRES_SIGNATURE: MetaMask EIP-712 ForwardRequest signing unavailable or returned no signature.",
              outcome: "not_executed",
            });
            if (soundEnabled) playSirenAlarm();
            triggerHaptic([300, 100, 300]);
            return;
          }
        }
      } else if (
        tenantKey &&
        typeof window !== "undefined" &&
        (window as any).ethereum &&
        account &&
        account.toLowerCase() === ownerAddr &&
        account.toLowerCase() !== relayerAddr
      ) {
        try {
          forwardRequest = await signForwardRequestForSale({
            unitId,
            ownerAddress: ownerAddr,
            dispenseQty,
            totalAvail,
            childSerialHash: childPt1Hash,
          });
        } catch (fwdErr: any) {
          if (fwdErr?.code === 4001 || fwdErr?.code === "ACTION_REJECTED") {
            throw new Error("MetaMask EIP-712 ForwardRequest signature was rejected.");
          }
        }
      }

      // Cosmetic progression (caps at step 3, never confirms)
      stepTimer1Ref.current = setTimeout(() => {
        dispatchDispenseSync({ type: "STEP", attemptId: currentAttempt });
      }, 300);
      stepTimer2Ref.current = setTimeout(() => {
        dispatchDispenseSync({ type: "STEP", attemptId: currentAttempt });
      }, 1000);

      while (true) {
        if (isV3Sale) {
          res = await fetch("/api/v3/pos/sell", {
            method: "POST",
            headers: reqHeaders,
            signal: abortController.signal,
            body: JSON.stringify({
              unitHash: v3UnitHash,
              vendorAddress: activeVendorAddress,
              scratchSecret: scratchSecret || undefined,
              serial: serialToSend,
              gtin: gtinToSend,
              lot: lotToSend,
              ...(forwardRequest
                ? { forwardRequest, useManagedSigner: false }
                : { useManagedSigner: v3UseManagedSigner }),
            }),
          });
        } else {
          res = await fetch("/api/pos/sell", {
            method: "POST",
            headers: reqHeaders,
            signal: abortController.signal,
            body: JSON.stringify({
              unitId,
              quantity: dispenseQty,
              vendorAddress: activeVendorAddress,
              scratchSecret,
              serial: serialToSend,
              gtin: gtinToSend,
              lot: lotToSend,
              childSerial: clientChildSerial,
              ...(forwardRequest ? { forwardRequest } : {}),
            }),
          });
        }

        const tId = res.headers.get("x-tenant-id");
        const tTier = res.headers.get("x-tenant-tier");
        const tQuota = res.headers.get("x-tenant-quota-remaining");
        if (tId) {
          setTenantInfo({
            id: tId,
            tier: tTier || "standard",
            quotaRemaining: tQuota !== null ? Number(tQuota) : undefined,
          });
        }

        data = await res.json().catch(() => ({}));

        // Step 1.4: Retry on 409 (concurrency lock / in-flight transaction) with exponential backoff for v2
        if (!isV3Sale && res.status === 409 && attempt < maxRetries) {
          const retryAfterSec = Number(res.headers.get("Retry-After")) || delays[attempt] / 1000;
          await new Promise((resolve) => setTimeout(resolve, retryAfterSec * 1000));
          attempt++;
          continue;
        }
        break;
      }

      clearTimeout(timeoutId);
      if (stepTimer1Ref.current) {
        clearTimeout(stepTimer1Ref.current);
        stepTimer1Ref.current = null;
      }
      if (stepTimer2Ref.current) {
        clearTimeout(stepTimer2Ref.current);
        stepTimer2Ref.current = null;
      }

      if (res.status >= 500) {
        const serverOutcome = data?.outcome === "not_executed" ? "not_executed" : undefined;
        dispatchDispenseSync({
          type: "SERVER_ERROR",
          attemptId: currentAttempt,
          status: res.status,
          code: data?.error || `HTTP_${res.status}`,
          outcome: serverOutcome,
        });
        if (dispenseStateRef.current.kind === "failed") {
          pendingAttemptMetaRef.current = null;
        }
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([300, 100, 300]);
        return;
      }

      if (res.ok && data.success) {
        pendingAttemptMetaRef.current = null;
        dispatchDispenseSync({
          type: "SERVER_OK",
          attemptId: currentAttempt,
          txHash: data.txHash,
        });
        if (soundEnabled) playDispensedSuccess();
        triggerHaptic([100, 50, 150]);

        if (isV3Sale) {
          setDispenseResult({
            txHash: data.txHash || null,
            dispensedQty: 1,
            remainingQty: 0,
            soldUnitId: unitId,
            isFractional: false,
            isMined: true,
          });

          setCurrentVerification((prev) => {
            if (!prev?.unit) return prev;
            return {
              ...prev,
              v3Status: 2,
              canDispense: false,
              dispensable: false,
              boxId: null,
              boxStatus: data.boxClosed ? "CLOSED" : prev.boxStatus,
              unit: {
                ...prev.unit,
                boxId: null,
                status: 2,
                statusName: "SOLD",
                quantity: "0",
              },
              tiers: {
                ...prev.tiers!,
                tier2_unsold: false,
              },
            };
          });

          setScanHistory((prev) => [
            {
              id: `${Date.now()}-${v3UnitHash}-sold`,
              unitId,
              type: "DISPENSED",
              title: `Sold 1x v3 Unit (${v3UnitHash.slice(0, 14)}…)`,
              timestamp: Date.now(),
              details: `Tx: ${formatAddress(data.txHash)}`,
              txHash: data.txHash || undefined,
            },
            ...prev,
          ]);
        } else {
          const totalAvail = Number(currentVerification.unit.quantity);
          const soldUnitId = data.soldUnitId || data.unitId || unitId;
          const isFractional = data.isFractional || dispenseQty < totalAvail;
          const nextRemaining = data.remainingQuantity ?? Math.max(0, totalAvail - dispenseQty);

          if (isFractional && soldUnitId && (data.childSerial || clientChildSerial)) {
            const finalChildSerial = data.childSerial || clientChildSerial;
            const medName = (currentVerification.unit?.metadata || "Medicine").split(",")[0]?.trim() || "Medicine";
            saveKnownSerial(
              soldUnitId,
              finalChildSerial,
              medName,
              childPt1Hash,
              effectiveChildGtin,
              effectiveChildLot
            );
          }

          setDispenseResult({
            txHash: data.txHash || null,
            dispensedQty: data.dispensedQuantity || dispenseQty,
            remainingQty: nextRemaining,
            soldUnitId,
            isFractional,
            childSerial: data.childSerial,
            isMined: true,
          });

          setCurrentVerification((prev) => {
            if (!prev?.unit) return prev;
            return {
              ...prev,
              unit: {
                ...prev.unit,
                status: nextRemaining === 0 ? 2 : 0,
                statusName: nextRemaining === 0 ? "Sold" : "Active",
                quantity: String(nextRemaining),
              },
              tiers: {
                ...prev.tiers!,
                tier2_unsold: nextRemaining > 0,
              },
            };
          });

          setScanHistory((prev) => [
            {
              id: `${Date.now()}-${unitId}-sold`,
              unitId,
              type: "DISPENSED",
              title: `Dispensed: ${dispenseQty}x ${currentVerification.unit?.metadata}`,
              timestamp: Date.now(),
              details: `Tx: ${formatAddress(data.txHash)} (Rem: ${nextRemaining})`,
              txHash: data.txHash || undefined,
            },
            ...prev,
          ]);
        }
      } else if (isV3Sale && data?.requiresClientSigning) {
        const msg = `CUSTODY_MISMATCH_REQUIRES_SIGNATURE: ${
          data?.message ||
          "Connect the unit owner's MetaMask wallet or enable the tenant managed signer vault before selling."
        }`;
        dispatchDispenseSync({
          type: "SERVER_ERROR",
          attemptId: currentAttempt,
          status: 400,
          code: msg,
          outcome: "not_executed",
        });
        pendingAttemptMetaRef.current = null;
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([300, 100, 300]);
      } else if (!isV3Sale && data.requiresClientSigning && (window as any).ethereum) {
        await executeDirectWalletSale({
          currentAttempt,
          unitId,
          totalAvail,
          dispenseQty,
          clientChildSerial,
          childPt1Hash,
          effectiveChildGtin,
          effectiveChildLot,
        });
      } else {
        const errorMsg =
          data?.error === "IN_TRANSIT_PENDING_ACCEPTANCE"
            ? `Unit In Transit: ${data.message || "Unit transfer pending acceptance"}`
            : data?.error === "REJECTED_QUARANTINE"
            ? `Sale Blocked: Unit Quarantined. ${data.message || "Packaging integrity failure"}`
            : data?.message || data?.error || `HTTP_${res.status}`;
        const serverOutcome = data?.outcome === "not_executed" ? "not_executed" : undefined;
        const isAmbiguous409 = res.status === 409 && serverOutcome !== "not_executed";
        dispatchDispenseSync({
          type: "SERVER_ERROR",
          attemptId: currentAttempt,
          status: isAmbiguous409 ? undefined : res.status < 500 ? res.status : 400,
          code: errorMsg,
          outcome: serverOutcome,
        });
        if (dispenseStateRef.current.kind === "failed") {
          pendingAttemptMetaRef.current = null;
        }
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([300, 100, 300]);
      }
    } catch (err: any) {
      console.error("Dispensing error:", err);
      clearTimeout(timeoutId);
      if (err.name === "AbortError") {
        dispatchDispenseSync({ type: "TIMEOUT", attemptId: currentAttempt });
      } else {
        dispatchDispenseSync({
          type: "SERVER_ERROR",
          attemptId: currentAttempt,
          status: undefined,
          code: err.reason || err.message || "NETWORK_ERROR",
        });
      }
      if (soundEnabled) playSirenAlarm();
      triggerHaptic([300, 100, 300]);
    } finally {
      if (stepTimer1Ref.current) {
        clearTimeout(stepTimer1Ref.current);
        stepTimer1Ref.current = null;
      }
      if (stepTimer2Ref.current) {
        clearTimeout(stepTimer2Ref.current);
        stepTimer2Ref.current = null;
      }
      dispenseInFlightRef.current = false;
    }
  }

  /**
   * Executes on-chain dispensing directly using the custodian's connected MetaMask wallet.
   * Used both when the relayer requests client signing and when a pharmacy owner dispenses
   * directly on-chain without a B2B tenant key.
   */
  async function executeDirectWalletSale(params: {
    currentAttempt: number;
    unitId: number;
    totalAvail: number;
    dispenseQty: number;
    clientChildSerial: string;
    childPt1Hash: string;
    effectiveChildGtin: string;
    effectiveChildLot: string;
  }) {
    const {
      currentAttempt,
      unitId,
      totalAvail,
      dispenseQty,
      clientChildSerial,
      childPt1Hash,
      effectiveChildGtin,
      effectiveChildLot,
    } = params;

    dispatchDispenseSync({ type: "STEP", attemptId: currentAttempt });
    const provider = new ethers.BrowserProvider((window as any).ethereum);
    const signer = await provider.getSigner();
    const contract = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_ABI, signer);

    let tx: ethers.ContractTransactionResponse;
    let generatedChildSerial: string | undefined = undefined;

    if (dispenseQty >= totalAvail) {
      tx = await contract.markAsSold(unitId);
    } else {
      generatedChildSerial = clientChildSerial;
      tx = await contract.sellQuantityWithSerialHash(unitId, dispenseQty, childPt1Hash);
    }
    dispatchDispenseSync({ type: "STEP", attemptId: currentAttempt });
    const receipt = await tx.wait(1);

    if (receipt?.status !== 1) {
      pendingAttemptMetaRef.current = null;
      dispatchDispenseSync({
        type: "SERVER_ERROR",
        attemptId: currentAttempt,
        status: 400,
        code: "TRANSACTION_REVERTED",
      });
      throw new Error("Dispense transaction reverted on-chain");
    }

    let createdChildId: number | null = null;
    if (generatedChildSerial && receipt?.logs) {
      for (const log of receipt.logs) {
        try {
          const parsed = contract.interface.parseLog(log);
          if (parsed && (parsed.name === "UnitCreated" || parsed.name === "RootUnitCreated")) {
            createdChildId = Number(parsed.args.unitId ?? parsed.args.id ?? parsed.args[0]);
            break;
          }
        } catch {}
      }
      if (createdChildId) {
        const medName = (currentVerification?.unit?.metadata || "Medicine").split(",")[0]?.trim() || "Medicine";
        saveKnownSerial(
          createdChildId,
          generatedChildSerial,
          medName,
          childPt1Hash,
          effectiveChildGtin,
          effectiveChildLot
        );
      }
    }

    const nextRemaining = Math.max(0, totalAvail - dispenseQty);
    pendingAttemptMetaRef.current = null;
    dispatchDispenseSync({
      type: "SERVER_OK",
      attemptId: currentAttempt,
      txHash: tx.hash,
    });
    if (soundEnabled) playDispensedSuccess();
    triggerHaptic([100, 50, 150]);
    setDispenseResult({
      txHash: tx.hash,
      dispensedQty: dispenseQty,
      remainingQty: nextRemaining,
      soldUnitId: createdChildId || unitId,
      childSerial: generatedChildSerial,
      isFractional: dispenseQty < totalAvail,
      isMined: receipt.status === 1,
    });
    setCurrentVerification((prev) => {
      if (!prev?.unit) return prev;
      return {
        ...prev,
        unit: {
          ...prev.unit,
          status: nextRemaining === 0 ? 2 : 0,
          statusName: nextRemaining === 0 ? "Sold" : "Active",
          quantity: String(nextRemaining),
        },
        tiers: {
          ...prev.tiers!,
          tier2_unsold: nextRemaining > 0,
        },
      };
    });
    setScanHistory((prev) => [
      {
        id: `${Date.now()}-${unitId}-sold`,
        unitId,
        type: "DISPENSED",
        title: `Dispensed: ${dispenseQty}x ${currentVerification?.unit?.metadata}`,
        timestamp: Date.now(),
        details: `Wallet Tx: ${formatAddress(tx.hash)} (Rem: ${nextRemaining})`,
        txHash: tx.hash,
      },
      ...prev,
    ]);
  }

  async function handleDirectWalletDispense() {
    if (!currentVerification?.unit || (!canDispense && !canDirectDispenseStandard)) return;
    if (!canStart(dispenseStateRef.current) || dispenseInFlightRef.current || !confirmEnabled) return;
    if (typeof window === "undefined" || !(window as any).ethereum) return;

    attemptIdRef.current += 1;
    const currentAttempt = attemptIdRef.current;
    const unitId = currentVerification.unit.id;
    const totalAvail = Number(currentVerification.unit.quantity);
    pendingAttemptMetaRef.current = {
      attemptId: currentAttempt,
      unitId: Number(unitId),
      preQuantity: totalAvail,
      attemptedQty: dispenseQty,
    };
    setResolveStatusNotice(null);
    dispenseInFlightRef.current = true;
    dispatchDispenseSync({ type: "START", attemptId: currentAttempt });

    try {
      const knownData = getKnownUnitData(unitId);
      const effectiveChildGtin = scannedGtin || knownData?.gtin || "00300123456785";
      const effectiveChildLot = scannedLot || knownData?.lot || `LOT-${String(unitId).padStart(4, "0")}`;
      const clientChildSerial = generateClientSerial(20);
      const childPt1Hash = computeSerialHash(effectiveChildGtin, effectiveChildLot, clientChildSerial);

      await executeDirectWalletSale({
        currentAttempt,
        unitId,
        totalAvail,
        dispenseQty,
        clientChildSerial,
        childPt1Hash,
        effectiveChildGtin,
        effectiveChildLot,
      });
    } catch (err: any) {
      pendingAttemptMetaRef.current = null;
      dispatchDispenseSync({
        type: "SERVER_ERROR",
        attemptId: currentAttempt,
        status: 400,
        code: err?.reason || err?.shortMessage || err?.message || "WALLET_TX_FAILED",
      });
      if (soundEnabled) playSirenAlarm();
      triggerHaptic([300, 100, 300]);
    } finally {
      dispenseInFlightRef.current = false;
    }
  }

  // Handle quarantine & incident report
  async function handleQuarantineIncident() {
    if (!scannedUnitId) return;
    setIsLoggingIncident(true);

    try {
      const res = await fetch("/api/pos/incident", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          unitId: scannedUnitId,
          rawPayload: String(scannedUnitId),
          tierFailed: currentVerification?.tierFailed || 1,
          reason: currentVerification?.reason || "COUNTERFEIT_DETECTED",
          message: currentVerification?.message || "Flagged and quarantined at POS scanner",
          vendorAddress: activeVendorAddress,
          terminalId: "POS-DISPENSARY-01",
        }),
      });

      const data = await res.json();
      if (data.success) {
        setIncidentLoggedId(data.incident.incidentId);
        triggerHaptic(100);

        setScanHistory((prev) => [
          {
            id: `${Date.now()}-${scannedUnitId}-quarantine`,
            unitId: scannedUnitId,
            type: "QUARANTINED",
            title: `Quarantined (${data.incident.incidentId})`,
            timestamp: Date.now(),
            details: `Reason: ${currentVerification?.reason || "Suspected Counterfeit"}`,
          },
          ...prev,
        ]);
      }
    } catch (err: any) {
      console.error("Failed to log incident:", err);
    } finally {
      setIsLoggingIncident(false);
    }
  }

  // Verify Scratch-Off Tamper Pin
  async function handleVerifyTamperPin() {
    if (!currentVerification?.unit || !scratchSecret.trim()) return;
    try {
      const tenantKey = typeof window !== "undefined" ? sessionStorage.getItem("pharma_tenant_key") : null;
      const reqHeaders: Record<string, string> = { "Content-Type": "application/json" };
      if (tenantKey) reqHeaders["X-Tenant-Key"] = tenantKey;

      const pinKnown = typeof window !== "undefined" ? getKnownUnitData(currentVerification.unit.id) : null;
      const pinSerial = scannedSerial || (currentVerification.unit as any)?.serial || pinKnown?.serial || undefined;
      const pinGtin = scannedGtin || pinKnown?.gtin || undefined;
      const pinLot = scannedLot || pinKnown?.lot || undefined;
      const isV3Verify = Boolean(currentVerification.isV3 && currentVerification.unitHash);
      const res = await fetch(isV3Verify ? "/api/v3/pos/verify" : "/api/pos/verify", {
        method: "POST",
        headers: reqHeaders,
        body: JSON.stringify(
          isV3Verify
            ? {
                unitHash: currentVerification.unitHash,
                scratchSecret: scratchSecret.trim(),
                serial: pinSerial,
                gtin: pinGtin,
                lot: pinLot,
                vendorAddress: activeVendorAddress,
                audience: pinSerial ? "pos" : "consumer",
              }
            : {
                unitId: currentVerification.unit.id,
                scratchSecret: scratchSecret.trim(),
                serial: pinSerial,
                gtin: pinGtin,
                lot: pinLot,
                vendorAddress: activeVendorAddress,
                audience: pinSerial ? "pos" : "consumer",
              }
        ),
      });
      const data = await res.json();
      if (data.tamperSealStatus === "verified" || data.tamperSealStatus === "consumed") {
        if (soundEnabled) playBeepSuccess();
        triggerHaptic(60);
      } else {
        if (soundEnabled) playSirenAlarm();
        triggerHaptic([200, 100, 200]);
      }
      setCurrentVerification((prev) => {
        if (!prev) return prev;
        return {
          ...prev,
          tamperSealStatus: data.tamperSealStatus,
          tamperSealMessage: data.tamperSealMessage,
          consumedAt: data.consumedAt,
          tiers: {
            ...prev.tiers!,
            tier5_tamperValid:
              data.tamperSealStatus === "verified" || data.tamperSealStatus === "consumed",
          },
        };
      });
    } catch (err) {
      console.error("Tamper seal verification request failed:", err);
    }
  }

  const {
    isInTransit,
    isQuarantined,
    isCounterfeitOrBad,
    canDispense,
    showDispenseReceipt,
    showLockedNotice,
  } = derivePosDisplayState(currentVerification, dispenseResult);

  const isHighRiskUnit = /\[HIGH-RISK\]|\[STRICT-SERIAL\]/i.test(
    currentVerification?.unit?.metadata || ""
  );
  const canDirectDispenseStandard = Boolean(
    currentVerification?.unit &&
      currentVerification.authentic &&
      !isHighRiskUnit &&
      currentVerification.blockReason === "UNVERIFIED_SERIAL" &&
      currentVerification.unit.status === 0 &&
      !currentVerification.diversionDetected &&
      Number(currentVerification.unit.quantity) > 0
  );

  const canCreate = Boolean(account) && (role.manufacturer || isAdmin);

  const handleDispenseRef = useRef(handleDispense);
  useEffect(() => {
    handleDispenseRef.current = handleDispense;
  });

  // Step 1.10: 400ms activation delay bound to displayed unit and render version
  useEffect(() => {
    setConfirmEnabled(false);
    setRenderVersion((v) => v + 1);

    if (
      !currentVerification?.unit ||
      (!canDispense && !canDirectDispenseStandard) ||
      Number(currentVerification.unit.quantity) === 0
    ) {
      return;
    }

    const timer = setTimeout(() => {
      setConfirmEnabled(true);
    }, 400);

    return () => clearTimeout(timer);
  }, [currentVerification?.unit, canDispense, canDirectDispenseStandard]);

  // P3-03 & Step 1.10: Two-key confirmed hotkey trigger for retail checkout (Ctrl+Enter / Cmd+Enter)
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      // Step 1.10: Barcode scanner trailing Enter and plain Enter without Ctrl/Cmd must NEVER trigger checkout
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        return;
      }

      // Do not trigger if user is actively typing in an input or textarea
      const target = e.target as HTMLElement;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        if (
          currentVerification?.unit &&
          canDispense &&
          canStart(dispenseStateRef.current) &&
          !isDispensing &&
          !dispenseInFlightRef.current &&
          confirmEnabled &&
          Number(currentVerification.unit.quantity) > 0
        ) {
          e.preventDefault();
          handleDispenseRef.current();
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [currentVerification, canDispense, dispenseState, isDispensing, confirmEnabled]);

  return (
    <div style={{ minHeight: "100vh", display: "flex", flexDirection: "column", backgroundColor: "var(--color-bg-page)" }}>
      <NetworkSyncBar active={isVerifying || isDispensing || Boolean(chainLoading)} />
      {/* Unified App Header */}
      <header
        style={{
          height: "64px",
          borderBottom: "1px solid var(--color-border-default)",
          backgroundColor: "var(--color-bg-surface)",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0 var(--space-4)",
          position: "sticky",
          top: 0,
          zIndex: "var(--z-sticky)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          <button
            type="button"
            className="mobile-nav-toggle"
            onClick={() => setMobileNavOpen(true)}
            aria-label="Open menu"
            style={{
              minWidth: "44px",
              minHeight: "44px",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              background: "none",
              border: "1px solid var(--color-border-default)",
              borderRadius: "var(--radius-control)",
              cursor: "pointer",
              color: "var(--color-text-main)",
            }}
          >
            <Menu size={20} />
          </button>
          <Link href="/" style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", textDecoration: "none" }}>
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "var(--radius-control)",
                backgroundColor: "var(--color-primary)",
                color: "#fff",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
              }}
              aria-hidden="true"
            >
              <Plus size={18} strokeWidth={3} />
            </div>
            <span style={{ fontSize: "var(--text-base)", fontWeight: 800, letterSpacing: "-0.02em", color: "var(--color-text-main)" }}>
              PHARMATREE
            </span>
          </Link>
          <span
            style={{
              backgroundColor: "var(--color-primary-subtle)",
              color: "var(--color-primary)",
              border: "1px solid var(--color-primary-border)",
              fontSize: "var(--text-xs)",
              padding: "2px 8px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 700,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
            }}
          >
            POS Scanner
          </span>
          <button
            type="button"
            data-testid="pos-v3-mode-toggle"
            onClick={() => setV3Mode((m) => !m)}
            style={{
              backgroundColor: v3Mode ? "var(--color-primary)" : "transparent",
              color: v3Mode ? "#ffffff" : "var(--color-text-muted)",
              border: "1px solid var(--color-border-default)",
              fontSize: "var(--text-xs)",
              padding: "2px 8px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 700,
              cursor: "pointer",
            }}
            title="Toggle v3 Unit-and-Box per-unit POS mode"
          >
            {v3Mode ? "v3 Per-Unit" : "v2"}
          </button>
          <button
            type="button"
            onClick={() => setShowTenantPrompt((v) => !v)}
            style={{
              backgroundColor: "var(--color-bg-surface-2, rgba(255, 255, 255, 0.05))",
              color: "var(--color-text-main)",
              border: "1px solid var(--color-border-default)",
              fontSize: "var(--text-xs)",
              padding: "2px 8px",
              borderRadius: "var(--radius-pill)",
              fontWeight: 600,
              letterSpacing: "0.02em",
              cursor: "pointer",
            }}
            title="Click to configure POS Terminal X-Tenant-Key"
          >
            {tenantInfo
              ? `Tenant: ${(tenantInfo as any).name || tenantInfo.id}${
                  tenantInfo.quotaRemaining !== undefined ? ` (${tenantInfo.quotaRemaining} tx left)` : ""
                }`
              : hasTenantKey
              ? "Terminal: Key Set"
              : "Terminal: Ready"}
          </button>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
          {/* Audio toggle button */}
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              playClickSound();
              setSoundEnabled(!soundEnabled);
            }}
            icon={soundEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            aria-label={soundEnabled ? "Audio ON - Mute audio alerts" : "Muted - Unmute audio alerts"}
          >
            {soundEnabled ? "Audio ON" : "Muted"}
          </Button>

          {/* Connect wallet button */}
          <Button
            variant={connected ? "outline" : "primary"}
            size="sm"
            onClick={() => void connectWallet()}
            loading={chainLoading}
            icon={<Wallet size={16} />}
          >
            {connected ? formatAddress(account) : "Connect Wallet"}
          </Button>
        </div>
      </header>

      {showTenantPrompt && (
        <div
          style={{
            borderBottom: "1px solid var(--color-border-default)",
            backgroundColor: "var(--color-bg-subtle)",
            padding: "var(--space-3) var(--space-4)",
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--space-3)",
          }}
        >
          <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600 }}>
            POS Terminal Auth Key (X-Tenant-Key in sessionStorage):
          </span>
          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flex: "1 1 320px", maxWidth: "520px" }}>
            <input
              type="password"
              value={tenantKeyInput}
              onChange={(e) => setTenantKeyInput(e.target.value)}
              placeholder="Paste tenant API key..."
              aria-label="POS Terminal Tenant Key"
              style={{
                flex: 1,
                height: "36px",
                padding: "0 var(--space-3)",
                borderRadius: "var(--radius-control)",
                border: "1px solid var(--color-border-default)",
                backgroundColor: "var(--color-bg-surface)",
                color: "var(--color-text-main)",
                fontSize: "var(--text-xs)",
              }}
            />
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                const cleaned = tenantKeyInput.trim();
                if (typeof window !== "undefined") {
                  if (cleaned) sessionStorage.setItem("pharma_tenant_key", cleaned);
                  else sessionStorage.removeItem("pharma_tenant_key");
                }
                setHasTenantKey(Boolean(cleaned));
                setShowTenantPrompt(false);
              }}
            >
              Save Key
            </Button>
            {hasTenantKey && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  if (typeof window !== "undefined") sessionStorage.removeItem("pharma_tenant_key");
                  setTenantKeyInput("");
                  setHasTenantKey(false);
                  setTenantInfo(null);
                  setShowTenantPrompt(false);
                }}
              >
                Clear
              </Button>
            )}
          </div>
        </div>
      )}

      {/* Main Body with Unified Sidebar & POS Content */}
      <div style={{ display: "flex", flex: 1 }}>
        <Sidebar activeMode="pos" canCreateUnit={canCreate} />
        <MobileNavDrawer
          isOpen={mobileNavOpen}
          onClose={() => setMobileNavOpen(false)}
          activeMode="pos"
          canCreateUnit={canCreate}
        />

        <main
          id="main-content"
          style={{
            flex: 1,
            padding: "var(--space-6) var(--space-4)",
            maxWidth: "1280px",
            margin: "0 auto",
            width: "100%",
            display: "flex",
            flexDirection: "column",
            gap: "var(--space-6)",
          }}
        >
          {soundEnabled && audioSuspended && (
            <AudioAlertBanner onEnable={handleEnableAudio} />
          )}

          {/* Top Status Indicators (Card row) */}
          <section
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))",
              gap: "var(--space-4)",
            }}
          >
            <Card padding="sm" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>
                Terminal Mode
              </span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)", display: "flex", alignItems: "center", gap: "6px" }}>
                <Scan size={16} color="var(--color-primary)" /> Retail Dispensary POS
              </strong>
            </Card>

            <Card padding="sm" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>
                Gasless Sponsor
              </span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-success)", display: "flex", alignItems: "center", gap: "6px" }}>
                <Zap size={16} /> Active (Sepolia Relayer)
              </strong>
            </Card>

            <Card padding="sm" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>
                  Active Dispensary ID
                </span>
                {!account && (
                  <div style={{ display: "flex", gap: "4px" }}>
                    <button
                      type="button"
                      onClick={() => setSelectedDispensary("0xe88a5608B536BCc9d557823234BacA9a00F2540B")}
                      title="Act as Pharmacy Dispensary (Owner of Unit #8)"
                      style={{
                        fontSize: "10px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        border: "1px solid var(--color-border-default)",
                        backgroundColor:
                          activeVendorAddress.toLowerCase() === "0xe88a5608b536bcc9d557823234baca9a00f2540b"
                            ? "var(--color-primary)"
                            : "transparent",
                        color:
                          activeVendorAddress.toLowerCase() === "0xe88a5608b536bcc9d557823234baca9a00f2540b"
                            ? "#ffffff"
                            : "var(--color-text-muted)",
                      }}
                    >
                      Pharmacy
                    </button>
                    <button
                      type="button"
                      onClick={() => setSelectedDispensary("0x65371f0ddFa0AD6e7655243cD2A2567328EA1537")}
                      title="Act as Manufacturer (Owner of Units #1, #7, #11)"
                      style={{
                        fontSize: "10px",
                        padding: "2px 6px",
                        borderRadius: "4px",
                        cursor: "pointer",
                        border: "1px solid var(--color-border-default)",
                        backgroundColor:
                          activeVendorAddress.toLowerCase() === "0x65371f0ddfa0ad6e7655243cd2a2567328ea1537"
                            ? "var(--color-primary)"
                            : "transparent",
                        color:
                          activeVendorAddress.toLowerCase() === "0x65371f0ddfa0ad6e7655243cd2a2567328ea1537"
                            ? "#ffffff"
                            : "var(--color-text-muted)",
                      }}
                    >
                      Mfr
                    </button>
                  </div>
                )}
              </div>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-text-main)" }}>
                <CopyableHash hash={activeVendorAddress} />
              </strong>
            </Card>

            <Card padding="sm" style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", fontWeight: 600, textTransform: "uppercase" }}>
                Hardware Scanner Wedge
              </span>
              <strong style={{ fontSize: "var(--text-sm)", color: "var(--color-success)", display: "flex", alignItems: "center", gap: "6px" }}>
                <Keyboard size={16} /> USB/BT Gun Ready
              </strong>
            </Card>
          </section>

          {/* Main POS Layout Grid: Left Scanner & Quick Tests | Right Verification & Actions */}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))",
              gap: "var(--space-6)",
              alignItems: "start",
            }}
          >
            {/* ================= LEFT COLUMN ================= */}
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
              {/* Camera Scanner Card */}
              <Card padding="none" style={{ overflow: "hidden" }}>
                <div
                  style={{
                    padding: "var(--space-4) var(--space-6)",
                    borderBottom: "1px solid var(--color-border-default)",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                    <Camera size={18} color="var(--color-primary)" />
                    <span style={{ fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-text-main)" }}>
                      Camera QR Viewfinder
                    </span>
                  </div>
                  <Button
                    variant={cameraActive ? "danger" : "primary"}
                    size="sm"
                    onClick={() => {
                      playClickSound();
                      setCameraActive(!cameraActive);
                    }}
                    icon={cameraActive ? <CameraOff size={14} /> : <Camera size={14} />}
                  >
                    {cameraActive ? "Stop Camera" : "Start Camera"}
                  </Button>
                </div>

                {/* Viewport */}
                <CameraViewfinderContainer>
                  {cameraActive ? (
                    <>
                      <div
                        id="pos-camera-viewfinder"
                        style={{
                          width: "100%",
                          height: "100%",
                          minHeight: "260px",
                          aspectRatio: "4 / 3",
                          maxHeight: "360px",
                        }}
                      />
                      {cameraLoading && (
                        <div style={{ position: "absolute", color: "var(--color-text-muted)", fontSize: "var(--text-sm)" }}>
                          Initializing optical camera stream...
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ textAlign: "center", padding: "var(--space-8)" }}>
                      <div
                        style={{
                          width: "56px",
                          height: "56px",
                          borderRadius: "var(--radius-pill)",
                          backgroundColor: "var(--color-bg-surface)",
                          border: "1px solid var(--color-border-default)",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          margin: "0 auto var(--space-3)",
                          color: "var(--color-text-muted)",
                        }}
                      >
                        <Scan size={26} />
                      </div>
                      <h4 style={{ margin: "0 0 var(--space-1)", fontSize: "var(--text-sm)", fontWeight: 600, color: "var(--color-text-main)" }}>
                        Camera Scanner Idle
                      </h4>
                      <p style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-xs)", color: "var(--color-text-muted)", maxWidth: "240px" }}>
                        Click &quot;Start Camera&quot; to scan QR codes on medicine packaging.
                      </p>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          playClickSound();
                          setCameraActive(true);
                        }}
                      >
                        Activate Camera
                      </Button>
                    </div>
                  )}

                  {cameraError && (
                    <div
                      style={{
                        position: "absolute",
                        bottom: "var(--space-2)",
                        left: "var(--space-2)",
                        right: "var(--space-2)",
                        backgroundColor: "var(--color-danger-bg)",
                        color: "var(--color-danger-fg)",
                        border: "1px solid var(--color-danger-border)",
                        padding: "var(--space-2) var(--space-3)",
                        borderRadius: "var(--radius-control)",
                        fontSize: "var(--text-xs)",
                      }}
                    >
                      {cameraError}
                    </div>
                  )}
                </CameraViewfinderContainer>
              </Card>

              {/* Manual Input & Simulation Presets */}
              <Card padding="md">
                <h4 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-text-main)" }}>
                  Manual Unit ID / Barcode Entry
                </h4>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (dispenseStateRef.current.kind === "in_flight" || dispenseStateRef.current.kind === "unknown") {
                      return;
                    }
                    if (manualInput.trim()) {
                      playClickSound();
                      processScannedCode(manualInput.trim());
                    }
                  }}
                  style={{ display: "flex", gap: "var(--space-2)" }}
                >
                  <input
                    type="text"
                    placeholder="Enter numerical unit ID (e.g. 1, 2, 8)"
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                    style={{
                      flex: 1,
                      backgroundColor: "var(--color-bg-surface)",
                      border: "1px solid var(--color-border-default)",
                      borderRadius: "var(--radius-control)",
                      padding: "8px 12px",
                      fontSize: "var(--text-sm)",
                      color: "var(--color-text-main)",
                      outline: "none",
                    }}
                  />
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={isVerifying}
                    disabled={!manualInput.trim() || isVerifying || dispenseState.kind === "in_flight" || dispenseState.kind === "unknown"}
                  >
                    Inspect
                  </Button>
                </form>
              </Card>
            </div>

            {/* ================= RIGHT COLUMN: PRODUCT INSPECTION & AUDIT ================= */}
            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
              {isVerifying ? (
                <div className="tab-stage-enter">
                  <PosInspectionSkeleton />
                </div>
              ) : currentVerification ? (
                <div className="panel-reveal" style={{ display: "flex", flexDirection: "column", gap: "var(--space-4)" }}>
                  {/* SYSTEM / NETWORK ISSUE NOTICE */}
                  {currentVerification.error && (
                    <div
                      style={{
                        backgroundColor: "var(--color-warning-bg)",
                        border: "2px solid var(--color-warning-border)",
                        borderRadius: "var(--radius-surface)",
                        padding: "var(--space-6)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-4)" }}>
                        <div
                          style={{
                            width: "44px",
                            height: "44px",
                            borderRadius: "var(--radius-control)",
                            backgroundColor: "var(--color-warning)",
                            color: "#fff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <AlertTriangle size={26} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
                            <span
                              style={{
                                backgroundColor: "var(--color-warning)",
                                color: "#fff",
                                fontSize: "var(--text-xs)",
                                fontWeight: 800,
                                padding: "2px 8px",
                                borderRadius: "var(--radius-pill)",
                                textTransform: "uppercase",
                                letterSpacing: "0.05em",
                              }}
                            >
                              System Notice
                            </span>
                            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-warning-fg)", fontWeight: 700 }}>
                              {currentVerification.error}
                            </span>
                          </div>
                          <h3 style={{ margin: "var(--space-2) 0 var(--space-1)", fontSize: "var(--text-lg)", fontWeight: 700, color: "var(--color-text-main)" }}>
                            Verification Incomplete (Network / Server Notice)
                          </h3>
                          <p style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-sm)", color: "var(--color-text-muted)", lineHeight: 1.5 }}>
                            {currentVerification.message}
                          </p>

                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                            <Button
                              variant="secondary"
                              size="sm"
                              onClick={() => {
                                const idToRetry = currentVerification?.isV3
                                  ? currentVerification.unitHash
                                  : scannedUnitId || currentVerification?.unit?.id;
                                if (idToRetry) processScannedCode(String(idToRetry));
                              }}
                              icon={<RotateCcw size={16} />}
                            >
                              Retry Verification
                            </Button>
                            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                              Note: The medicine itself has not failed audit. Please retry to confirm status.
                            </span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* IN-TRANSIT / AWAITING DELIVERY ACCEPTANCE CARD */}
                  {isInTransit && (
                    <div
                      style={{
                        backgroundColor: "var(--color-warning-bg)",
                        border: "2px solid var(--color-warning-border)",
                        borderRadius: "var(--radius-surface)",
                        padding: "var(--space-6)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-4)" }}>
                        <div
                          style={{
                            width: "44px",
                            height: "44px",
                            borderRadius: "var(--radius-control)",
                            backgroundColor: "var(--color-warning)",
                            color: "#fff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <Clock size={26} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
                            <span
                              style={{
                                backgroundColor: "var(--color-warning)",
                                color: "#fff",
                                fontSize: "var(--text-xs)",
                                fontWeight: 800,
                                padding: "2px 8px",
                                borderRadius: "var(--radius-pill)",
                                textTransform: "uppercase",
                                letterSpacing: "0.05em",
                              }}
                            >
                              IN TRANSIT: DISPENSING LOCKED
                            </span>
                            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-warning-fg)", fontWeight: 700 }}>
                              Custody Handshake Pending
                            </span>
                          </div>
                          <h3 style={{ margin: "var(--space-2) 0 var(--space-1)", fontSize: "var(--text-lg)", fontWeight: 700, color: "var(--color-warning-fg)" }}>
                            Shipment Awaiting Delivery Confirmation
                          </h3>
                          <p style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-sm)", color: "var(--color-text-main)", lineHeight: 1.5 }}>
                            {currentVerification.message || "This unit is currently in transit and cannot be dispensed until the custody transfer is accepted on-chain."}
                          </p>

                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                            {account && currentVerification.unit?.pendingReceiver && account.toLowerCase() === currentVerification.unit.pendingReceiver.toLowerCase() ? (
                              <Link href="/transfers" style={{ textDecoration: "none" }}>
                                <Button
                                  variant="primary"
                                  size="sm"
                                  icon={<CheckCircle2 size={16} />}
                                >
                                  Review &amp; Accept Transfer in Transfers
                                </Button>
                              </Link>
                            ) : account && currentVerification.unit?.currentOwner && account.toLowerCase() === currentVerification.unit.currentOwner.toLowerCase() ? (
                              <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                Pending recipient confirmation by{" "}
                                <CopyableHash hash={currentVerification.unit.pendingReceiver || ""} />. Cannot dispense while transfer is in flight.
                              </div>
                            ) : (
                              <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                Accept on the Transfers page with the designated pharmacy wallet ({formatAddress(currentVerification.unit?.pendingReceiver || "")}).
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* QUARANTINED BATCH ISOLATION CARD */}
                  {isQuarantined && (
                    <div
                      style={{
                        backgroundColor: "var(--color-warning-bg)",
                        border: "2px solid var(--color-danger)",
                        borderRadius: "var(--radius-surface)",
                        padding: "var(--space-6)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-4)" }}>
                        <div
                          style={{
                            width: "44px",
                            height: "44px",
                            borderRadius: "var(--radius-control)",
                            backgroundColor: "var(--color-danger)",
                            color: "#fff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <ShieldAlert size={26} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
                            <span
                              style={{
                                backgroundColor: "var(--color-danger)",
                                color: "#fff",
                                fontSize: "var(--text-xs)",
                                fontWeight: 800,
                                padding: "2px 8px",
                                borderRadius: "var(--radius-pill)",
                                textTransform: "uppercase",
                                letterSpacing: "0.05em",
                              }}
                            >
                              QUARANTINE ISOLATION
                            </span>
                            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-danger)", fontWeight: 700 }}>
                              Tier 4 Quality Rejection
                            </span>
                          </div>
                          <h3 style={{ margin: "var(--space-2) 0 var(--space-1)", fontSize: "var(--text-lg)", fontWeight: 700, color: "var(--color-danger-hover)" }}>
                            Transit Inspection Failure (Quarantined)
                          </h3>
                          <p style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-sm)", color: "var(--color-danger-fg)", lineHeight: 1.5 }}>
                            Quarantined. Contact the QA auditor. Dispensing stays blocked until QA clears it on-chain.
                          </p>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* CRITICAL COUNTERFEIT EMERGENCY ALERT */}
                  {isCounterfeitOrBad && (
                    <div
                      style={{
                        backgroundColor: "var(--color-danger-bg)",
                        border: "2px solid var(--color-danger)",
                        borderRadius: "var(--radius-surface)",
                        padding: "var(--space-6)",
                        boxShadow: "var(--shadow-md)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "flex-start", gap: "var(--space-4)" }}>
                        <div
                          style={{
                            width: "44px",
                            height: "44px",
                            borderRadius: "var(--radius-control)",
                            backgroundColor: "var(--color-danger)",
                            color: "#fff",
                            display: "flex",
                            alignItems: "center",
                            justifyContent: "center",
                            flexShrink: 0,
                          }}
                        >
                          <AlertOctagon size={26} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
                            <span
                              style={{
                                backgroundColor: "var(--color-danger)",
                                color: "#fff",
                                fontSize: "var(--text-xs)",
                                fontWeight: 800,
                                padding: "2px 8px",
                                borderRadius: "var(--radius-pill)",
                                textTransform: "uppercase",
                                letterSpacing: "0.05em",
                              }}
                            >
                              CRITICAL: DO NOT DISPENSE
                            </span>
                            <span style={{ fontSize: "var(--text-xs)", color: "var(--color-danger)", fontWeight: 700 }}>
                              Tier {currentVerification.tierFailed || (currentVerification.diversionDetected ? 3 : 2)} Violation
                            </span>
                          </div>
                          <h3 style={{ margin: "var(--space-2) 0 var(--space-1)", fontSize: "var(--text-lg)", fontWeight: 700, color: "var(--color-danger-hover)" }}>
                            {currentVerification.reason || "Counterfeit or Compromised Stock Detected"}
                          </h3>
                          <p style={{ margin: "0 0 var(--space-4)", fontSize: "var(--text-sm)", color: "var(--color-danger-fg)", lineHeight: 1.5 }}>
                            {currentVerification.message}
                          </p>

                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)", flexWrap: "wrap" }}>
                            <Button
                              variant="danger"
                              size="sm"
                              disabled={isLoggingIncident || Boolean(incidentLoggedId)}
                              onClick={handleQuarantineIncident}
                              icon={<ShieldAlert size={16} />}
                            >
                              {incidentLoggedId
                                ? `Quarantine Logged (${incidentLoggedId})`
                                : isLoggingIncident
                                ? "Logging Incident..."
                                : "Lock & Quarantine Stock"}
                            </Button>
                            {incidentLoggedId && (
                              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-success)", fontWeight: 600 }}>
                                Incident recorded on regulatory audit trail.
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Product Details & Audit Card */}
                  <Card padding="none" style={{ overflow: "hidden" }}>
                    {/* Header */}
                    <div
                      style={{
                        padding: "var(--space-4) var(--space-6)",
                        borderBottom: "1px solid var(--color-border-default)",
                        backgroundColor: currentVerification.error
                          ? "var(--color-warning-bg)"
                          : isCounterfeitOrBad
                          ? "var(--color-danger-bg)"
                          : isInTransit || isQuarantined
                          ? "var(--color-warning-bg)"
                          : "var(--color-success-bg)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        flexWrap: "wrap",
                        gap: "var(--space-2)",
                      }}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: "var(--space-3)" }}>
                        {currentVerification.error ? (
                          <AlertTriangle size={22} color="var(--color-warning)" />
                        ) : isCounterfeitOrBad ? (
                          <XCircle size={22} color="var(--color-danger)" />
                        ) : isInTransit ? (
                          <Clock size={22} color="var(--color-warning)" />
                        ) : isQuarantined ? (
                          <ShieldAlert size={22} color="var(--color-danger)" />
                        ) : (
                          <CheckCircle2 size={22} color="var(--color-success)" />
                        )}
                        <div>
                          <h3 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
                            {currentVerification.isV3 && currentVerification.unitHash
                              ? `Unit ${currentVerification.unitHash.slice(0, 14)}…`
                              : currentVerification.unit?.id || scannedUnitId
                              ? `Unit #${currentVerification.unit?.id || scannedUnitId}`
                              : "Unverified Unit"}
                          </h3>
                          <span
                            style={{
                              fontSize: "var(--text-xs)",
                              color: currentVerification.error
                                ? "var(--color-warning-fg)"
                                : isCounterfeitOrBad
                                ? "var(--color-danger-fg)"
                                : isInTransit || isQuarantined
                                ? "var(--color-warning-fg)"
                                : "var(--color-success-fg)",
                              fontWeight: 600,
                            }}
                          >
                            {currentVerification.error
                              ? "Verification Status Incomplete"
                              : isCounterfeitOrBad
                              ? "Integrity Audit Failed"
                              : isInTransit
                              ? "In Transit (Awaiting Acceptance)"
                              : isQuarantined
                              ? "Quarantine (Transit Rejected)"
                              : "Authentic & Verified on Sepolia"}
                          </span>
                        </div>
                      </div>

                      {currentVerification.unit && (
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          <span
                            style={{
                              backgroundColor: "var(--color-bg-surface)",
                              color: "var(--color-text-muted)",
                              border: "1px solid var(--color-border-default)",
                              fontSize: "var(--text-xs)",
                              padding: "2px 8px",
                              borderRadius: "var(--radius-control)",
                              fontWeight: 600,
                            }}
                          >
                            {currentVerification.unit.levelName}
                          </span>
                          <StatusBadge status={currentVerification.unit.status} />
                        </div>
                      )}
                    </div>

                    <div style={{ padding: "var(--space-6)" }}>
                      {/* Medication Info Grid */}
                      {currentVerification.unit && (
                        <div style={{ marginBottom: "var(--space-6)" }}>
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", marginBottom: "var(--space-3)" }}>
                            <Pill size={18} color="var(--color-primary)" />
                            <h4 style={{ margin: 0, fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
                              {currentVerification.unit.metadata}
                            </h4>
                          </div>

                          <div
                            style={{
                              display: "grid",
                              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
                              gap: "var(--space-3)",
                              backgroundColor: "var(--color-bg-muted)",
                              padding: "var(--space-4)",
                              borderRadius: "var(--radius-control)",
                              border: "1px solid var(--color-border-default)",
                            }}
                          >
                            <div>
                              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>Available Stock:</span>
                              <div style={{ fontSize: "var(--text-lg)", fontWeight: 800, color: "var(--color-success)", marginTop: "2px" }}>
                                {currentVerification.unit.quantity} units
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>Manufacturer:</span>
                              <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-main)", marginTop: "2px" }}>
                                <CopyableHash hash={currentVerification.unit.manufacturer} />
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>Current Owner:</span>
                              <div style={{ fontSize: "var(--text-xs)", color: "var(--color-text-main)", marginTop: "2px" }}>
                                <CopyableHash hash={currentVerification.unit.currentOwner} />
                              </div>
                            </div>
                            <div>
                              <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>QR Scan Frequency:</span>
                              <div style={{ fontSize: "var(--text-xs)", fontWeight: 600, color: currentVerification.scanRecord?.scanCount === 1 ? "var(--color-success)" : "var(--color-warning)", marginTop: "2px" }}>
                                {currentVerification.scanRecord?.scanCount === 1
                                  ? "First time scanned (Pristine)"
                                  : `Scanned ${currentVerification.scanRecord?.scanCount || 0} times`}
                              </div>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* 5-Tier Audit Checklist */}
                      {currentVerification.tiers && (
                        <div style={{ marginBottom: "var(--space-6)" }}>
                          <h5 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-xs)", color: "var(--color-text-muted)", textTransform: "uppercase", letterSpacing: "0.05em", fontWeight: 700 }}>
                            Anti-Counterfeiting 5-Tier Audit Checklist
                          </h5>
                          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-bg-subtle)", border: "1px solid var(--color-border-default)", fontSize: "var(--text-xs)" }}>
                              <span style={{ color: "var(--color-text-main)" }}>Tier 1: On-Chain Genesis Registration</span>
                              <span style={{ color: currentVerification.tiers.tier1_registered ? "var(--color-success)" : "var(--color-danger)", fontWeight: 700 }}>
                                {currentVerification.tiers.tier1_registered ? "✓ Valid Unit ID" : "✕ Unregistered ID"}
                              </span>
                            </div>

                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-bg-subtle)", border: "1px solid var(--color-border-default)", fontSize: "var(--text-xs)" }}>
                              <span style={{ color: "var(--color-text-main)" }}>Tier 2: Anti-Replay &amp; Double-Dispensing Lock</span>
                              <span style={{ color: isInTransit ? "var(--color-warning)" : currentVerification.tiers.tier2_unsold ? "var(--color-success)" : "var(--color-danger)", fontWeight: 700 }}>
                                {isInTransit
                                  ? "✓ Unsold (In-Transit)"
                                  : currentVerification.tiers.tier2_unsold
                                  ? "✓ Unsold & Active"
                                  : "✕ Already Sold (Replay Attack)"}
                              </span>
                            </div>

                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-bg-subtle)", border: "1px solid var(--color-border-default)", fontSize: "var(--text-xs)" }}>
                              <span style={{ color: "var(--color-text-main)" }}>Tier 3: Handshake Custody &amp; Anti-Diversion</span>
                              <span style={{ color: !currentVerification.diversionDetected ? "var(--color-success)" : "var(--color-warning)", fontWeight: 700 }}>
                                {!currentVerification.diversionDetected ? "✓ Authorized Dispensary Stock" : "⚠ Diverted Stock (Owner Mismatch)"}
                              </span>
                            </div>

                            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderRadius: "var(--radius-control)", backgroundColor: "var(--color-bg-subtle)", border: "1px solid var(--color-border-default)", fontSize: "var(--text-xs)" }}>
                              <span style={{ color: "var(--color-text-main)" }}>Tier 4: Transit Integrity &amp; Contamination</span>
                              <span style={{ color: isQuarantined ? "var(--color-danger)" : currentVerification.tiers.tier4_integrity ? "var(--color-success)" : "var(--color-danger)", fontWeight: 700 }}>
                                {isQuarantined
                                  ? "✕ Quarantined (Transit Rejected)"
                                  : currentVerification.tiers.tier4_integrity
                                  ? "✓ Verified Transit Handshake"
                                  : "✕ Rejected / Recalled Stock"}
                              </span>
                            </div>

                            {/* Tier 5 Scratch PIN (Collapsible for fast zero-friction checkout) */}
                            <details
                              style={{
                                padding: "8px 12px",
                                borderRadius: "var(--radius-control)",
                                backgroundColor: "var(--color-bg-subtle)",
                                border: "1px dashed var(--color-border-default)",
                                fontSize: "var(--text-xs)",
                              }}
                            >
                              <summary style={{ cursor: "pointer", display: "flex", alignItems: "center", justifyContent: "space-between", outline: "none", userSelect: "none" }}>
                                <span style={{ color: "var(--color-text-main)", fontWeight: 500 }}>
                                  Tier 5: Tamper Scratch Seal (Optional Inspection)
                                </span>
                                <span
                                  style={{
                                    color:
                                      currentVerification.tamperSealStatus === "verified" ||
                                      currentVerification.tamperSealStatus === "consumed"
                                        ? "var(--color-success)"
                                        : currentVerification.tamperSealStatus === "invalid" ||
                                          currentVerification.tamperSealStatus === "locked"
                                        ? "var(--color-danger)"
                                        : "var(--color-text-muted)",
                                    fontWeight: 700,
                                  }}
                                >
                                  {currentVerification.tamperSealStatus === "verified"
                                    ? "✓ Cryptographically Verified"
                                    : currentVerification.tamperSealStatus === "consumed"
                                    ? "✓ Seal Previously Verified"
                                    : currentVerification.tamperSealStatus === "locked"
                                    ? "⚠️ Locked (24h Cooldown)"
                                    : currentVerification.tamperSealStatus === "invalid"
                                    ? "✕ Invalid Secret Code"
                                    : "Click to Inspect"}
                                </span>
                              </summary>

                              <div style={{ marginTop: "var(--space-3)", paddingTop: "var(--space-2)", borderTop: "1px solid var(--color-border-default)" }}>
                                {currentVerification.tamperSealStatus === "consumed" ? (
                                  <p style={{ margin: "0", fontSize: "11px", color: "var(--color-success)" }}>
                                    ✓ Packaging tamper seal was already authenticated on {currentVerification.consumedAt ? new Date(currentVerification.consumedAt).toLocaleDateString() : "prior inspection"}. Stock is verified genuine.
                                  </p>
                                ) : currentVerification.tamperSealStatus === "locked" ? (
                                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
                                    <p style={{ margin: "0", fontSize: "11px", color: "var(--color-danger)" }}>
                                      ⚠️ Cooldown lock active due to repeated invalid guesses. Unit cannot be validated offline until lockout expires or manufacturer resets it.
                                    </p>
                                    <LockoutCountdownTimer
                                      lockedUntil={currentVerification.lockedUntil || currentVerification.sealResult?.lockedUntil}
                                    />
                                  </div>
                                ) : (
                                  <>
                                    <p style={{ margin: "0 0 6px", fontSize: "11px", color: "var(--color-text-muted)" }}>
                                      Standard checkout is 1-scan. For high-risk medications, optionally scratch and enter the 12-char Base32 code or 4-digit PIN:
                                    </p>
                                    {currentVerification.tamperSealStatus !== "verified" && (
                                      <div style={{ display: "flex", gap: "var(--space-2)" }}>
                                        <input
                                          type="text"
                                          placeholder="Enter 12-char scratch seal secret (e.g. 7X9K-2M4N-PQ8W)"
                                          value={scratchSecret}
                                          onChange={(e) => setScratchSecret(e.target.value)}
                                          style={{
                                            flex: 1,
                                            backgroundColor: "var(--color-bg-surface)",
                                            border: "1px solid var(--color-border-default)",
                                            borderRadius: "var(--radius-control)",
                                            padding: "6px 10px",
                                            fontSize: "var(--text-xs)",
                                            color: "var(--color-text-main)",
                                          }}
                                        />
                                        <Button variant="outline" size="sm" onClick={handleVerifyTamperPin}>
                                          Verify Code
                                        </Button>
                                      </div>
                                    )}
                                  </>
                                )}
                              </div>
                            </details>
                          </div>
                        </div>
                      )}

                      {/* DISPENSING / SALE SECTION (Active Only) */}
                      {canDispense && currentVerification.unit && (
                        <div
                          style={{
                            backgroundColor: "var(--color-primary-subtle)",
                            border: "1px solid var(--color-primary-border)",
                            borderRadius: "var(--radius-surface)",
                            padding: "var(--space-4)",
                          }}
                        >
                          <h4 style={{ margin: "0 0 var(--space-3)", fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-primary)" }}>
                            Point-of-Sale Dispensing Action
                          </h4>

                          {currentVerification.isV3 ? (
                            <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginBottom: "var(--space-4)" }}>
                              <div
                                data-testid="v3-pos-custody-summary"
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  flexWrap: "wrap",
                                  gap: "var(--space-2)",
                                  padding: "8px 12px",
                                  borderRadius: "var(--radius-control)",
                                  backgroundColor: "var(--color-bg-surface)",
                                  border: "1px solid var(--color-border-default)",
                                  fontSize: "var(--text-xs)",
                                }}
                              >
                                <span>
                                  <strong>Per-Unit Custody:</strong>{" "}
                                  {currentVerification.boxId
                                    ? `Inside Received Box #${currentVerification.boxId} (${currentVerification.boxStatus || "RECEIVED"})`
                                    : "Loose (Unboxed) Unit"}
                                </span>
                                <span style={{ fontWeight: 700, color: "var(--color-primary)" }}>
                                  1 Serialized Unit = 1 Sale
                                </span>
                              </div>

                              <label
                                htmlFor="v3-pos-managed-signer-toggle"
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: "8px",
                                  fontSize: "var(--text-xs)",
                                  color: "var(--color-text-main)",
                                  cursor: "pointer",
                                  padding: "4px 2px",
                                }}
                              >
                                <input
                                  id="v3-pos-managed-signer-toggle"
                                  type="checkbox"
                                  checked={v3UseManagedSigner}
                                  onChange={(e) => setV3UseManagedSigner(e.target.checked)}
                                  data-testid="v3-pos-managed-signer-toggle"
                                />
                                <span>
                                  Sign v3 sale with tenant managed signer vault (uncheck to sign via MetaMask)
                                </span>
                              </label>
                            </div>
                          ) : (
                            <div style={{ display: "flex", alignItems: "center", gap: "var(--space-4)", flexWrap: "wrap", marginBottom: "var(--space-4)" }}>
                              <div>
                                <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)", display: "block", marginBottom: "4px" }}>
                                  Dispense Quantity:
                                </span>
                                <div style={{ display: "flex", alignItems: "center", gap: "var(--space-1)" }}>
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    aria-label="Decrease dispense quantity"
                                    onClick={() => {
                                      playClickSound();
                                      setDispenseQty((q) => Math.max(1, q - 1));
                                    }}
                                  >
                                    -
                                  </Button>
                                  <input
                                    type="number"
                                    aria-label="Dispense quantity"
                                    min={1}
                                    max={Number(currentVerification.unit.quantity)}
                                    value={dispenseQty}
                                    onChange={(e) =>
                                      setDispenseQty(
                                        Math.min(Number(currentVerification.unit?.quantity || 1), Math.max(1, Number(e.target.value)))
                                      )
                                    }
                                    style={{
                                      width: "56px",
                                      textAlign: "center",
                                      backgroundColor: "var(--color-bg-surface)",
                                      border: "1px solid var(--color-border-default)",
                                      borderRadius: "var(--radius-control)",
                                      padding: "6px",
                                      color: "var(--color-text-main)",
                                      fontWeight: 700,
                                      fontSize: "var(--text-sm)",
                                    }}
                                  />
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    aria-label="Increase dispense quantity"
                                    onClick={() => {
                                      playClickSound();
                                      setDispenseQty((q) =>
                                        Math.min(Number(currentVerification.unit?.quantity || 1), q + 1)
                                      );
                                    }}
                                  >
                                    +
                                  </Button>
                                </div>
                              </div>

                              {/* Presets */}
                              <div style={{ display: "flex", gap: "var(--space-1)", alignItems: "flex-end" }}>
                                <Button variant="outline" size="sm" aria-label="Dispense 1 unit" onClick={() => setDispenseQty(1)}>
                                  1 Unit
                                </Button>
                                <Button variant="outline" size="sm" aria-label="Dispense 10 units" onClick={() => setDispenseQty(Math.min(10, Number(currentVerification.unit?.quantity || 1)))}>
                                  10 Units
                                </Button>
                                <Button variant="outline" size="sm" aria-label={`Dispense full pack of ${currentVerification.unit.quantity} units`} onClick={() => setDispenseQty(Number(currentVerification.unit?.quantity || 1))}>
                                  Full Pack ({currentVerification.unit.quantity})
                                </Button>
                              </div>
                            </div>
                          )}

                          {/* Step 1.10: Pre-Sale Card: Drug, Quantity, Lot, Expiry, Seal State */}
                          <div
                            data-testid="pos-presale-card"
                            data-render-version={renderVersion}
                            role="region"
                            aria-label="Pre-Sale Verification Summary"
                            style={{
                              backgroundColor: "var(--color-bg-surface)",
                              border: "1px solid var(--color-border-default)",
                              borderRadius: "var(--radius-control)",
                              padding: "var(--space-3)",
                              marginBottom: "var(--space-4)",
                              display: "flex",
                              flexDirection: "column",
                              gap: "var(--space-2)",
                            }}
                          >
                            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid var(--color-border-subtle)", paddingBottom: "6px" }}>
                              <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                <Pill size={16} color="var(--color-primary)" />
                                <span style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--color-text-main)" }} data-testid="presale-drug">
                                  {currentVerification.unit.metadata || "Pharmaceutical Item"}
                                </span>
                                <span style={{ fontSize: "10px", color: "var(--color-text-muted)" }}>
                                  {currentVerification.isV3 && currentVerification.unitHash
                                    ? `(${currentVerification.unitHash.slice(0, 12)}…)`
                                    : `(Unit #${currentVerification.unit.id})`}
                                </span>
                              </div>
                              <span
                                data-testid="presale-seal-state"
                                style={{
                                  fontSize: "11px",
                                  fontWeight: 700,
                                  padding: "2px 8px",
                                  borderRadius: "4px",
                                  backgroundColor: currentVerification.tamperSealStatus === "verified"
                                    ? "rgba(16, 185, 129, 0.15)"
                                    : currentVerification.tamperSealStatus === "invalid" || currentVerification.tamperSealStatus === "locked"
                                    ? "rgba(239, 68, 68, 0.15)"
                                    : "rgba(59, 130, 246, 0.15)",
                                  color: currentVerification.tamperSealStatus === "verified"
                                    ? "var(--color-success)"
                                    : currentVerification.tamperSealStatus === "invalid" || currentVerification.tamperSealStatus === "locked"
                                    ? "var(--color-danger)"
                                    : "var(--color-primary)",
                                }}
                              >
                                {currentVerification.tamperSealStatus === "verified"
                                  ? "✓ Seal Verified Authentic"
                                  : currentVerification.tamperSealStatus === "invalid"
                                  ? "✕ Seal Tampered"
                                  : currentVerification.tamperSealStatus === "locked"
                                  ? "⛔ Seal Cooldown Active"
                                  : currentVerification.tamperSealStatus === "consumed"
                                  ? "⚠ Seal Consumed"
                                  : "✓ Seal Intact"}
                              </span>
                            </div>

                            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: "8px", fontSize: "var(--text-xs)" }}>
                              <div>
                                <span style={{ color: "var(--color-text-muted)", display: "block", fontSize: "10px" }}>DISPENSE QTY:</span>
                                <span style={{ fontWeight: 800, color: "var(--color-primary)" }} data-testid="presale-qty">
                                  {dispenseQty} / {currentVerification.unit.quantity} units
                                </span>
                              </div>
                              <div>
                                <span style={{ color: "var(--color-text-muted)", display: "block", fontSize: "10px" }}>BATCH / LOT:</span>
                                <span style={{ fontWeight: 700, color: "var(--color-text-main)" }} data-testid="presale-lot">
                                  {currentVerification.unit.rootId && currentVerification.unit.rootId !== "0"
                                    ? `LOT-${String(currentVerification.unit.rootId).padStart(4, "0")}`
                                    : `LOT-${String(currentVerification.unit.id).padStart(4, "0")}`}
                                </span>
                              </div>
                              <div>
                                <span style={{ color: "var(--color-text-muted)", display: "block", fontSize: "10px" }}>EXPIRY DATE:</span>
                                <span style={{ fontWeight: 700, color: "var(--color-text-main)" }} data-testid="presale-expiry">
                                  {currentVerification.unit.expiry
                                    ? new Date(Number(currentVerification.unit.expiry) * 1000).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" })
                                    : "Dec 31, 2027 (Std Batch)"}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Fast Checkout Hotkey Hint */}
                          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "var(--space-2)", padding: "0 2px" }}>
                            <span style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>
                              Fast Checkout Mode:
                            </span>
                            <span style={{ fontSize: "11px", color: "var(--color-primary)", fontWeight: 700, display: "flex", alignItems: "center", gap: "4px" }}>
                              <Keyboard size={13} /> Press Ctrl + Enter to Sell
                            </span>
                          </div>

                          {/* Submit button: 48px visible Confirm button for touch kiosks with 400ms activation delay */}
                          <Button
                            variant="primary"
                            size="lg"
                            data-testid="pos-confirm-button"
                            aria-label={`Confirm sale of ${dispenseQty} unit(s)`}
                            loading={isDispensing}
                            disabled={!canStart(dispenseState) || isDispensing || !canDispense || !confirmEnabled || Number(currentVerification.unit.quantity) === 0}
                            onClick={handleDispense}
                            icon={<Zap size={18} />}
                            style={{
                              width: "100%",
                              minHeight: "48px",
                              fontSize: "15px",
                              fontWeight: 700,
                            }}
                          >
                            {dispenseState.kind === "unknown"
                              ? "Dispensing Blocked: Status Unknown (Check On-Chain Status)"
                              : isDispensing
                              ? "Broadcasting Dispensing Tx to Sepolia..."
                              : !canDispense
                              ? isInTransit
                                ? "Dispensing Locked: Unit In-Transit"
                                : isQuarantined
                                ? "Dispensing Locked: Unit Quarantined"
                                : "Dispensing Locked"
                              : !confirmEnabled
                              ? "Verifying Dispense Safety (400ms delay)..."
                              : `Confirm & Mark ${dispenseQty} Unit(s) as Sold (Gasless)`}
                          </Button>

                          {connected &&
                            account &&
                            currentVerification.unit.currentOwner?.toLowerCase() === account.toLowerCase() && (
                              <Button
                                variant="secondary"
                                size="md"
                                disabled={
                                  !canStart(dispenseState) ||
                                  isDispensing ||
                                  !canDispense ||
                                  !confirmEnabled ||
                                  Number(currentVerification.unit.quantity) === 0
                                }
                                onClick={handleDirectWalletDispense}
                                style={{
                                  width: "100%",
                                  marginTop: "var(--space-2)",
                                  minHeight: "42px",
                                  fontSize: "13px",
                                }}
                              >
                                Sign & Dispense Directly via Connected Wallet ({formatAddress(account)})
                              </Button>
                            )}
                        </div>
                      )}

                      {/* Receipt */}
                      {showDispenseReceipt && dispenseResult && (
                        <div
                          data-testid="pos-dispense-receipt"
                          style={{
                            marginTop: "var(--space-4)",
                            backgroundColor: "var(--color-success-bg)",
                            border: "1px solid var(--color-success-border)",
                            borderRadius: "var(--radius-control)",
                            padding: "var(--space-3)",
                          }}
                        >
                          <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-success)", fontWeight: 700, fontSize: "var(--text-sm)" }}>
                            <CheckCircle2 size={16} /> Dispensing Confirmed On-Chain!
                          </div>
                          <p style={{ margin: "4px 0 8px", fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                            {dispenseResult.isFractional ? (
                              <>
                                Dispensed portion: <strong>{dispenseResult.dispensedQty}</strong> unit(s) (Child Unit #{dispenseResult.soldUnitId || "Created"}). Remaining parent stock: <strong>{dispenseResult.remainingQty}</strong> units.
                              </>
                            ) : (
                              <>
                                Successfully sold {dispenseResult.dispensedQty} unit(s). Remaining stock: <strong>{dispenseResult.remainingQty}</strong>.
                              </>
                            )}
                          </p>
                          <div style={{ display: "flex", gap: "var(--space-3)", alignItems: "center", flexWrap: "wrap", marginTop: "var(--space-2)" }}>
                            {dispenseResult.txHash && (
                              <a
                                href={`https://sepolia.etherscan.io/tx/${dispenseResult.txHash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                style={{
                                  color: "var(--color-primary)",
                                  fontSize: "var(--text-xs)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "4px",
                                  textDecoration: "none",
                                  fontWeight: 600,
                                }}
                              >
                                View Sepolia Etherscan Receipt <ExternalLink size={12} />
                              </a>
                            )}

                            {dispenseResult.soldUnitId && dispenseResult.isMined && !currentVerification.isV3 && (
                              <Link
                                href={
                                  scannedGtin && scannedLot && dispenseResult.childSerial
                                    ? buildGs1DigitalLink({
                                        gtin: scannedGtin,
                                        lot: scannedLot,
                                        serial: dispenseResult.childSerial,
                                        baseUrl: typeof window !== "undefined" ? window.location.origin : undefined,
                                      })
                                    : `/verify?unitId=${dispenseResult.soldUnitId}${dispenseResult.childSerial ? `&serial=${encodeURIComponent(dispenseResult.childSerial)}` : ""}`
                                }
                                target="_blank"
                                style={{
                                  color: "var(--color-primary)",
                                  fontSize: "var(--text-xs)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "4px",
                                  textDecoration: "none",
                                  fontWeight: 600,
                                }}
                              >
                                View Patient QR Label (#{dispenseResult.soldUnitId}) <ExternalLink size={12} />
                              </Link>
                            )}
                            {currentVerification.isV3 && currentVerification.unitHash && dispenseResult.isMined && (
                              <Link
                                href={`/verify?unitHash=${encodeURIComponent(currentVerification.unitHash)}`}
                                target="_blank"
                                style={{
                                  color: "var(--color-primary)",
                                  fontSize: "var(--text-xs)",
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: "4px",
                                  textDecoration: "none",
                                  fontWeight: 600,
                                }}
                              >
                                View Patient Verification Portal <ExternalLink size={12} />
                              </Link>
                            )}
                          </div>
                        </div>
                      )}

                      {/* LOCKED DISPENSING NOTICES */}
                      {showLockedNotice && currentVerification.unit && (
                        <div style={{ marginTop: "var(--space-4)" }}>
                          {isInTransit ? (
                            <div
                              style={{
                                backgroundColor: "var(--color-warning-bg)",
                                border: "1px solid var(--color-warning-border)",
                                borderRadius: "var(--radius-control)",
                                padding: "var(--space-4)",
                                display: "flex",
                                flexDirection: "column",
                                gap: "var(--space-2)",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-warning-fg)", fontWeight: 700, fontSize: "var(--text-sm)" }}>
                                <Lock size={16} /> Dispensing Locked: Unit In-Transit (Awaiting Acceptance)
                              </div>
                              <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                This unit is currently in transit awaiting delivery acceptance by the receiving pharmacy. Confirm receipt on the Transfers page before dispensing to patients.
                              </p>
                            </div>
                          ) : isQuarantined ? (
                            <div
                              style={{
                                backgroundColor: "var(--color-danger-bg)",
                                border: "1px solid var(--color-danger-border)",
                                borderRadius: "var(--radius-control)",
                                padding: "var(--space-4)",
                                display: "flex",
                                flexDirection: "column",
                                gap: "var(--space-2)",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-danger-fg)", fontWeight: 700, fontSize: "var(--text-sm)" }}>
                                <ShieldAlert size={16} /> Dispensing Blocked: Unit Quarantined (Transit Rejected)
                              </div>
                              <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                This unit was rejected during transit or flagged for quality defects. Dispensing remains locked until cleared by an authorized QA auditor.
                              </p>
                            </div>
                          ) : currentVerification.isV3 &&
                            (currentVerification.blockReason === "BOX_NOT_RECEIVED" ||
                              currentVerification.blockReason === "BOX_CLOSED") ? (
                            <div
                              data-testid="v3-box-blocked-notice"
                              style={{
                                backgroundColor: "var(--color-warning-bg)",
                                border: "1px solid var(--color-warning-border)",
                                borderRadius: "var(--radius-control)",
                                padding: "var(--space-4)",
                                display: "flex",
                                flexDirection: "column",
                                gap: "var(--space-2)",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-warning-fg)", fontWeight: 700, fontSize: "var(--text-sm)" }}>
                                <Lock size={16} /> Sale Blocked: Box #{currentVerification.boxId} is {currentVerification.boxStatus || "Not Received"}
                              </div>
                              <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                {currentVerification.message || "Units inside an Open, Sealed, or Closed box cannot be sold. Ship and receive the box first."}
                              </p>
                            </div>
                          ) : (
                            <div
                              style={{
                                backgroundColor: "var(--color-bg-muted)",
                                border: "1px solid var(--color-border-default)",
                                borderRadius: "var(--radius-control)",
                                padding: "var(--space-4)",
                                display: "flex",
                                flexDirection: "column",
                                gap: "var(--space-2)",
                              }}
                            >
                              <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", color: "var(--color-text-main)", fontWeight: 700, fontSize: "var(--text-sm)" }}>
                                <Lock size={16} />{" "}
                                {currentVerification.blockReason === "UNVERIFIED_SERIAL" && !isHighRiskUnit
                                  ? "Standard Product — Serial Verification Optional"
                                  : isHighRiskUnit && currentVerification.blockReason === "UNVERIFIED_SERIAL"
                                  ? "High-Risk Product — Barcode / Serial Verification Required"
                                  : "Dispensing Unavailable"}
                              </div>
                              <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                                {currentVerification.blockReason === "UNVERIFIED_SERIAL" && !isHighRiskUnit
                                  ? "On-chain custody is verified. Packaging serial verification is optional for Standard products; you can dispense now with the custodian wallet or verify the barcode below."
                                  : currentVerification.message || "This unit cannot be dispensed at this time."}
                              </p>
                              {canDirectDispenseStandard && currentVerification.unit && (
                                <div
                                  style={{
                                    display: "flex",
                                    flexDirection: "column",
                                    gap: "var(--space-2)",
                                    padding: "var(--space-3)",
                                    borderRadius: "var(--radius-control)",
                                    border: "1px solid var(--color-primary-border)",
                                    backgroundColor: "var(--color-primary-subtle)",
                                    marginTop: "var(--space-1)",
                                  }}
                                >
                                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)", flexWrap: "wrap" }}>
                                    <label
                                      htmlFor="pos-optional-qty"
                                      style={{ fontSize: "var(--text-xs)", fontWeight: 700, color: "var(--color-text-main)" }}
                                    >
                                      Dispense Qty (Max {currentVerification.unit.quantity}):
                                    </label>
                                    <input
                                      id="pos-optional-qty"
                                      type="number"
                                      min={1}
                                      max={Number(currentVerification.unit.quantity)}
                                      value={dispenseQty}
                                      onChange={(e) => {
                                        const v = Math.max(1, Math.min(Number(currentVerification.unit!.quantity), Number(e.target.value) || 1));
                                        setDispenseQty(v);
                                      }}
                                      style={{
                                        width: "84px",
                                        height: "36px",
                                        padding: "0 var(--space-2)",
                                        borderRadius: "var(--radius-control)",
                                        border: "1px solid var(--color-border-default)",
                                        backgroundColor: "var(--color-bg-surface)",
                                        fontSize: "var(--text-xs)",
                                        fontWeight: 700,
                                        color: "var(--color-text-main)",
                                      }}
                                    />
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      onClick={() => setDispenseQty(Number(currentVerification.unit!.quantity))}
                                    >
                                      Full Pack
                                    </Button>
                                  </div>
                                  {connected &&
                                  account &&
                                  currentVerification.unit.currentOwner?.toLowerCase() === account.toLowerCase() ? (
                                    <Button
                                      type="button"
                                      variant="primary"
                                      size="md"
                                      loading={isDispensing}
                                      disabled={!canStart(dispenseState) || isDispensing || !confirmEnabled}
                                      onClick={handleDirectWalletDispense}
                                      icon={<Zap size={16} />}
                                      style={{ width: "100%", minHeight: "44px", fontWeight: 700 }}
                                    >
                                      {isDispensing
                                        ? "Broadcasting Dispensing Tx to Sepolia..."
                                        : !confirmEnabled
                                        ? "Verifying Dispense Safety (400ms delay)..."
                                        : `Sign & Dispense ${dispenseQty} Unit(s) (Optional Serial)`}
                                    </Button>
                                  ) : (
                                    <Button
                                      type="button"
                                      variant="primary"
                                      size="md"
                                      onClick={() => void connectWallet()}
                                      icon={<Wallet size={16} />}
                                      style={{ width: "100%", minHeight: "42px" }}
                                    >
                                      {connected
                                        ? `Switch MetaMask to Owner (${formatAddress(currentVerification.unit.currentOwner)}) to Dispense`
                                        : "Connect Custodian Wallet to Dispense"}
                                    </Button>
                                  )}
                                </div>
                              )}
                              {currentVerification.blockReason === "UNVERIFIED_SERIAL" && (
                                <form
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    const ser = manualSerialInput.trim();
                                    if (!ser || !currentVerification.unit) return;
                                    const uId = currentVerification.unit.id;
                                    const gtinPart = manualGtinInput.trim() ? `&gtin=${encodeURIComponent(manualGtinInput.trim())}` : "";
                                    const lotPart = manualLotInput.trim() ? `&lot=${encodeURIComponent(manualLotInput.trim())}` : "";
                                    void processScannedCode(`/verify?unitId=${uId}&serial=${encodeURIComponent(ser)}${gtinPart}${lotPart}`);
                                  }}
                                  style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", marginTop: "var(--space-2)" }}
                                >
                                  <div style={{ display: "flex", gap: "var(--space-2)", flexWrap: "wrap" }}>
                                    <input
                                      type="text"
                                      placeholder="Enter packaging serial (e.g. CD360...)"
                                      aria-label="Manual packaging serial"
                                      value={manualSerialInput}
                                      onChange={(e) => setManualSerialInput(e.target.value)}
                                      style={{
                                        flex: "2 1 180px",
                                        height: "38px",
                                        padding: "0 var(--space-3)",
                                        borderRadius: "var(--radius-control)",
                                        border: "1px solid var(--color-border-default)",
                                        backgroundColor: "var(--color-bg-surface)",
                                        fontSize: "var(--text-xs)",
                                        fontFamily: "var(--font-mono)",
                                        color: "var(--color-text-main)",
                                      }}
                                    />
                                    <input
                                      type="text"
                                      placeholder="GTIN-14 (if PT1)"
                                      aria-label="Optional GTIN-14"
                                      value={manualGtinInput}
                                      onChange={(e) => setManualGtinInput(e.target.value)}
                                      style={{
                                        flex: "1 1 120px",
                                        height: "38px",
                                        padding: "0 var(--space-3)",
                                        borderRadius: "var(--radius-control)",
                                        border: "1px solid var(--color-border-default)",
                                        backgroundColor: "var(--color-bg-surface)",
                                        fontSize: "var(--text-xs)",
                                        fontFamily: "var(--font-mono)",
                                        color: "var(--color-text-main)",
                                      }}
                                    />
                                    <input
                                      type="text"
                                      placeholder="Lot / Batch"
                                      aria-label="Optional Batch Lot"
                                      value={manualLotInput}
                                      onChange={(e) => setManualLotInput(e.target.value)}
                                      style={{
                                        flex: "1 1 110px",
                                        height: "38px",
                                        padding: "0 var(--space-3)",
                                        borderRadius: "var(--radius-control)",
                                        border: "1px solid var(--color-border-default)",
                                        backgroundColor: "var(--color-bg-surface)",
                                        fontSize: "var(--text-xs)",
                                        fontFamily: "var(--font-mono)",
                                        color: "var(--color-text-main)",
                                      }}
                                    />
                                  </div>
                                  <Button
                                    type="submit"
                                    variant="primary"
                                    size="sm"
                                    loading={isVerifying}
                                    disabled={!manualSerialInput.trim() || isVerifying}
                                  >
                                    Verify Packaging Serial
                                  </Button>
                                </form>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </Card>
                </div>
              ) : (
                /* Idle Prompt Card */
                <Card padding="lg" style={{ textAlign: "center" }}>
                  <div
                    style={{
                      width: "60px",
                      height: "60px",
                      borderRadius: "var(--radius-pill)",
                      backgroundColor: "var(--color-primary-subtle)",
                      border: "1px solid var(--color-primary-border)",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      margin: "0 auto var(--space-4)",
                      color: "var(--color-primary)",
                    }}
                  >
                    <Scan size={30} />
                  </div>
                  <h3 style={{ margin: "0 0 var(--space-2)", fontSize: "var(--text-base)", fontWeight: 700, color: "var(--color-text-main)" }}>
                    Ready to Scan Medicine Packaging
                  </h3>
                  <p style={{ margin: "0 auto var(--space-4)", fontSize: "var(--text-sm)", color: "var(--color-text-muted)", maxWidth: "380px" }}>
                    Aim your optical barcode gun or camera at any pharmaceutical QR code. The system verifies on-chain registration, checks for duplicate sold stickers, and guarantees zero double-spending.
                  </p>
                  <div style={{ display: "inline-flex", alignItems: "center", gap: "var(--space-2)", fontSize: "var(--text-xs)", color: "var(--color-success)", fontWeight: 600 }}>
                    <CheckCircle2 size={16} /> 5-Tier Anti-Counterfeit Interception Active
                  </div>
                </Card>
              )}

              {/* Shift Activity Log */}
              <Card padding="md">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: "var(--space-3)" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                    <History size={16} color="var(--color-text-muted)" />
                    <h4 style={{ margin: 0, fontSize: "var(--text-sm)", fontWeight: 700, color: "var(--color-text-main)" }}>
                      Shift Scan Activity Log
                    </h4>
                  </div>
                  <span style={{ fontSize: "var(--text-xs)", color: "var(--color-text-muted)" }}>
                    {scanHistory.length} event(s) recorded
                  </span>
                </div>

                {scanHistory.length === 0 ? (
                  <p style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--color-text-muted)", textAlign: "center", padding: "var(--space-4)" }}>
                    No scans recorded yet in this shift.
                  </p>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)", maxHeight: "240px", overflowY: "auto" }}>
                    {scanHistory.map((item) => (
                      <div
                        key={item.id}
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          padding: "8px 12px",
                          borderRadius: "var(--radius-control)",
                          backgroundColor: "var(--color-bg-subtle)",
                          border: "1px solid var(--color-border-default)",
                          fontSize: "var(--text-xs)",
                        }}
                      >
                        <div style={{ display: "flex", alignItems: "center", gap: "var(--space-2)" }}>
                          {item.type === "VERIFIED" && <CheckCircle2 size={16} color="var(--color-success)" />}
                          {item.type === "COUNTERFEIT" && <AlertTriangle size={16} color="var(--color-danger)" />}
                          {item.type === "DISPENSED" && <Zap size={16} color="var(--color-primary)" />}
                          {(item.type === "QUARANTINED" || item.type === "QUARANTINE") && <ShieldAlert size={16} color="var(--color-danger)" />}
                          {item.type === "NOTICE" && <Clock size={16} color="var(--color-warning)" />}
                          <div>
                            <div style={{ fontWeight: 600, color: "var(--color-text-main)" }}>{item.title}</div>
                            <div style={{ fontSize: "11px", color: "var(--color-text-muted)" }}>{item.details}</div>
                          </div>
                        </div>
                        <div style={{ fontSize: "11px", color: "var(--color-text-muted)", flexShrink: 0 }}>
                          {new Date(item.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            </div>
          </div>
        </main>
      </div>

      {/* Transaction Progress Stepper covering the 12-second Sepolia transaction wait */}
      <TransactionProgressModal
        isOpen={showDispenseModal}
        state={dispenseState}
        currentStep={dispenseStep}
        txHash={dispenseTxHash}
        error={dispenseError}
        onResolveStatus={handleResolveStatus}
        isResolvingStatus={isResolvingStatus}
        resolveStatusNotice={resolveStatusNotice}
        onClose={() => {
          pendingAttemptMetaRef.current = null;
          setResolveStatusNotice(null);
          dispatchDispenseSync({ type: "RESET" });
        }}
      />
    </div>
  );
}
