import { describe, it, expect } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { derivePosDisplayState } from "../src/lib/pos/posDisplayState";
import { TransactionProgressModal } from "../src/components/ui/TransactionProgressModal";

describe("POS Full-Pack Receipt State & Unknown Modal Copy", () => {
  it("keeps receipt visible and suppresses counterfeit alert after a full-pack 200 sale", () => {
    const verificationAfterFullPackSale = {
      authentic: true,
      canDispense: true,
      blockReason: null,
      unit: {
        id: 42,
        status: 2,
        quantity: "0",
      },
      tiers: {
        tier1_registered: true,
        tier2_unsold: false,
        tier3_custodyMatch: true,
        tier4_integrity: true,
        tier5_tamperValid: true,
      },
    };
    const dispenseResult = {
      txHash: "0xabc123",
      dispensedQty: 10,
      remainingQty: 0,
      soldUnitId: 42,
      isFractional: false,
      isMined: true,
    };

    const state = derivePosDisplayState(verificationAfterFullPackSale, dispenseResult);

    expect(state.isInTransit).toBe(false);
    expect(state.isQuarantined).toBe(false);
    expect(state.isCounterfeitOrBad).toBe(false);
    expect(state.canDispense).toBe(false);
    expect(state.showDispenseReceipt).toBe(true);
    expect(state.showLockedNotice).toBe(false);
  });

  it("keeps receipt visible and suppresses replay alert when handleResolveStatus confirms status 2", () => {
    const resolvedVerification = {
      authentic: false,
      canDispense: false,
      blockReason: "ALREADY_SOLD_REPLAY",
      unit: {
        id: 42,
        status: 2,
        quantity: "0",
      },
      tiers: {
        tier1_registered: true,
        tier2_unsold: false,
        tier3_custodyMatch: true,
        tier4_integrity: true,
        tier5_tamperValid: true,
      },
    };
    const dispenseResult = {
      txHash: null,
      dispensedQty: 10,
      remainingQty: 0,
      soldUnitId: 42,
      isFractional: false,
      isMined: true,
    };

    const state = derivePosDisplayState(resolvedVerification, dispenseResult);

    expect(state.isInTransit).toBe(false);
    expect(state.isQuarantined).toBe(false);
    expect(state.isCounterfeitOrBad).toBe(false);
    expect(state.canDispense).toBe(false);
    expect(state.showDispenseReceipt).toBe(true);
    expect(state.showLockedNotice).toBe(false);
  });

  it("allows further dispensing and shows receipt after a partial-pack 200 sale", () => {
    const partialSaleVerification = {
      authentic: true,
      canDispense: true,
      blockReason: null,
      unit: {
        id: 42,
        status: 0,
        quantity: "7",
      },
      tiers: {
        tier1_registered: true,
        tier2_unsold: true,
        tier3_custodyMatch: true,
        tier4_integrity: true,
        tier5_tamperValid: true,
      },
    };
    const dispenseResult = {
      txHash: "0xdef456",
      dispensedQty: 3,
      remainingQty: 7,
      soldUnitId: 43,
      isFractional: true,
      childSerial: "SN-CHILD-1",
      isMined: true,
    };

    const state = derivePosDisplayState(partialSaleVerification, dispenseResult);

    expect(state.isCounterfeitOrBad).toBe(false);
    expect(state.canDispense).toBe(true);
    expect(state.showDispenseReceipt).toBe(true);
    expect(state.showLockedNotice).toBe(false);
  });

  it("triggers counterfeit alert and locked notice on fresh re-scan of a sold unit (negative control)", () => {
    const rescanVerification = {
      authentic: false,
      canDispense: false,
      blockReason: "ALREADY_SOLD_REPLAY",
      unit: {
        id: 42,
        status: 2,
        quantity: "0",
      },
      tiers: {
        tier1_registered: true,
        tier2_unsold: false,
        tier3_custodyMatch: true,
        tier4_integrity: true,
        tier5_tamperValid: true,
      },
    };

    const state = derivePosDisplayState(rescanVerification, null);

    expect(state.isInTransit).toBe(false);
    expect(state.isQuarantined).toBe(false);
    expect(state.isCounterfeitOrBad).toBe(true);
    expect(state.canDispense).toBe(false);
    expect(state.showDispenseReceipt).toBe(false);
    expect(state.showLockedNotice).toBe(true);
  });

  it("locks dispensing without counterfeit alert for in-transit and quarantined units", () => {
    const inTransitState = derivePosDisplayState(
      {
        authentic: true,
        canDispense: false,
        blockReason: "IN_TRANSIT_PENDING_ACCEPTANCE",
        unit: { id: 50, status: 1, quantity: "10" },
      },
      null
    );
    expect(inTransitState.isInTransit).toBe(true);
    expect(inTransitState.isQuarantined).toBe(false);
    expect(inTransitState.isCounterfeitOrBad).toBe(false);
    expect(inTransitState.canDispense).toBe(false);
    expect(inTransitState.showDispenseReceipt).toBe(false);
    expect(inTransitState.showLockedNotice).toBe(true);

    const quarantinedState = derivePosDisplayState(
      {
        authentic: false,
        canDispense: false,
        blockReason: "REJECTED_QUARANTINE",
        unit: { id: 51, status: 3, quantity: "10" },
      },
      null
    );
    expect(quarantinedState.isInTransit).toBe(false);
    expect(quarantinedState.isQuarantined).toBe(true);
    expect(quarantinedState.isCounterfeitOrBad).toBe(false);
    expect(quarantinedState.canDispense).toBe(false);
    expect(quarantinedState.showDispenseReceipt).toBe(false);
    expect(quarantinedState.showLockedNotice).toBe(true);
  });

  it("renders TransactionProgressModal unknown state with generalized 409/5xx and timeout subtitle", () => {
    const html = renderToString(
      React.createElement(TransactionProgressModal, {
        isOpen: true,
        state: {
          kind: "unknown",
          attemptId: 1,
          reason: "HTTP 409 ambiguous state",
        },
        onResolveStatus: () => {},
      })
    );

    expect(html).toContain("Transaction Status Unknown");
    expect(html).toContain("Warning: Status Ambiguous");
    expect(html).toContain("timed out");
    expect(html).toContain("409/5xx");
    expect(html).not.toContain("connection was interrupted or server responded with 5xx");
  });
});
