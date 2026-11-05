import { UnitRecord } from "@/types/pharmatree";

export interface TransferBadgeState {
  label: string;
  variant: "success" | "warning" | "danger" | "info";
  status: number;
}

/**
 * Returns role-adaptive status badge information for a pharmaceutical unit.
 * Ensures pending transfers are never prematurely marked as "Transferred",
 * and distinguishes between recipient ("Awaiting Transfer Acceptance")
 * and sender/observers ("Pending Transfer Acceptance").
 */
export function getTransferBadgeState(
  unit: Pick<UnitRecord, "status"> & Partial<Pick<UnitRecord, "currentOwner" | "pendingReceiver">>,
  connectedAccount?: string | null
): TransferBadgeState {
  const account = (connectedAccount || "").toLowerCase();
  const owner = (unit.currentOwner || "").toLowerCase();
  const receiver = (unit.pendingReceiver || "").toLowerCase();

  // Status 1: PendingTransfer
  if (unit.status === 1) {
    if (account && receiver && account === receiver) {
      return {
        label: "Awaiting Transfer Acceptance",
        variant: "warning",
        status: 1,
      };
    }
    return {
      label: "Pending Transfer Acceptance",
      variant: "warning",
      status: 1,
    };
  }

  // Status 0: Active / In stock
  if (unit.status === 0) {
    if (account && owner && account === owner) {
      return {
        label: "In stock",
        variant: "success",
        status: 0,
      };
    }
    return {
      label: "Transferred",
      variant: "info",
      status: 0,
    };
  }

  // Status 2: Sold
  if (unit.status === 2) {
    return {
      label: "Sold",
      variant: "info",
      status: 2,
    };
  }

  // Status 3: Rejected
  if (unit.status === 3) {
    return {
      label: "Rejected",
      variant: "danger",
      status: 3,
    };
  }

  return {
    label: "Unknown",
    variant: "info",
    status: unit.status,
  };
}
