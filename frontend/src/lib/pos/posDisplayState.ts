export interface PosVerificationSummary {
  authentic?: boolean;
  canDispense?: boolean;
  dispensable?: boolean;
  blockReason?: string | null;
  reason?: string;
  error?: string;
  diversionDetected?: boolean;
  unit?: {
    id: number;
    status: number;
    quantity: string;
  };
  tiers?: {
    tier1_registered: boolean;
    tier2_unsold: boolean;
    tier3_custodyMatch: boolean;
    tier4_integrity: boolean;
    tier5_tamperValid: boolean;
  };
}

export interface PosDispenseResultSummary {
  txHash?: string | null;
  dispensedQty: number;
  remainingQty: number;
  soldUnitId?: number;
  isFractional?: boolean;
  childSerial?: string;
  isMined?: boolean;
}

export interface PosDisplayState {
  isInTransit: boolean;
  isQuarantined: boolean;
  isCounterfeitOrBad: boolean;
  canDispense: boolean;
  showDispenseReceipt: boolean;
  showLockedNotice: boolean;
}

export function derivePosDisplayState(
  currentVerification: PosVerificationSummary | null | undefined,
  dispenseResult: PosDispenseResultSummary | null | undefined
): PosDisplayState {
  const isInTransit =
    Boolean(currentVerification?.unit) &&
    (currentVerification?.blockReason === "IN_TRANSIT_PENDING_ACCEPTANCE" ||
      currentVerification?.unit?.status === 1);

  const isQuarantined =
    Boolean(currentVerification?.unit) &&
    (currentVerification?.blockReason === "REJECTED_QUARANTINE" ||
      currentVerification?.reason === "REJECTED_TRANSIT" ||
      currentVerification?.unit?.status === 3);

  const isCounterfeitOrBad =
    !dispenseResult &&
    Boolean(currentVerification) &&
    !currentVerification?.error &&
    !isInTransit &&
    !isQuarantined &&
    (!currentVerification?.authentic ||
      !currentVerification?.tiers?.tier2_unsold ||
      Boolean(currentVerification?.diversionDetected) ||
      currentVerification?.tiers?.tier4_integrity === false);

  const canDispense =
    Boolean(currentVerification?.canDispense ?? currentVerification?.dispensable) &&
    !isCounterfeitOrBad &&
    !isInTransit &&
    !isQuarantined &&
    Number(currentVerification?.unit?.status ?? 0) === 0;

  const showDispenseReceipt = Boolean(dispenseResult && currentVerification?.unit);
  const showLockedNotice = Boolean(!dispenseResult && !canDispense && currentVerification?.unit);

  return {
    isInTransit,
    isQuarantined,
    isCounterfeitOrBad,
    canDispense,
    showDispenseReceipt,
    showLockedNotice,
  };
}
