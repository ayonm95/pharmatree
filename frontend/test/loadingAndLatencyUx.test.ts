import { describe, it, expect } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";
import { PosInspectionSkeleton } from "../src/components/pos/PosInspectionSkeleton";
import { TransactionProgressModal } from "../src/components/ui/TransactionProgressModal";
import { NetworkSyncBar } from "../src/components/ui/NetworkSyncBar";
import { StockDonutChart } from "../src/components/wallet/charts/StockDonutChart";
import { CreateTabSkeleton, AdminTabSkeleton } from "../src/components/wallet/TabSkeletons";

describe("Milestone M1: Loading Animation & Server-Latency UX Hardening", () => {
  describe("Feature 1 & 2: POS Inspection Skeleton & Route Fallbacks", () => {
    it("should render PosInspectionSkeleton with min-height 560px and aria-busy=true", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain('aria-busy="true"');
      expect(html).toContain("min-height:560px");
      expect(html).toContain("Auditing On-Chain Provenance...");
    });

    it("should render all 5 anti-counterfeiting tier checklist rows in PosInspectionSkeleton", () => {
      const html = renderToString(React.createElement(PosInspectionSkeleton));
      expect(html).toContain("Tier 1: On-Chain Genesis Registration");
      expect(html).toContain("Tier 2: Anti-Replay &amp; Double-Dispensing Lock");
      expect(html).toContain("Tier 3: Handshake Custody &amp; Anti-Diversion");
      expect(html).toContain("Tier 4: Transit Integrity &amp; Contamination");
      expect(html).toContain("Tier 5: Tamper Scratch Seal (Optional Inspection)");
    });
  });

  describe("Feature 3: Transaction Progress Stepper (TransactionProgressModal)", () => {
    it("should return null when isOpen is false", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: false,
          currentStep: 1,
        })
      );
      expect(html).toBe("");
    });

    it("should render all 4 visual progress steps when open", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 1,
        })
      );
      expect(html).toContain('role="dialog"');
      expect(html).toContain('aria-modal="true"');
      expect(html).toContain("Locking Inventory Unit");
      expect(html).toContain("Submitting Gasless Relayed Transaction");
      expect(html).toContain("Waiting for Sepolia Blockchain Finality (~12s)");
      expect(html).toContain("Synchronizing Neon Ledger &amp; Local State");
    });

    it("should display Sepolia Finality active state and radar pulse on step 3", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 3,
        })
      );
      expect(html).toContain("radar-pulse");
      expect(html).toContain("sync-shimmer");
      expect(html).toContain("Step 3 of 4: Blockchain settlement in progress");
    });

    it("should display transaction confirmed banner and tx hash link on step 4 completion", () => {
      const mockTx = "0x4b78c8a14b532982d63f03bcf7fa7425164d6dbfe0a911a37c043e742c8dcf62";
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 4,
          txHash: mockTx,
          onClose: () => {},
        })
      );
      expect(html).toContain("Transaction Confirmed");
      expect(html).toContain("https://sepolia.etherscan.io/tx/" + mockTx);
      expect(html).toContain("Done");
    });

    it("should display failure reason and Dismiss button when error is present", () => {
      const html = renderToString(
        React.createElement(TransactionProgressModal, {
          isOpen: true,
          currentStep: 2,
          error: "Gasless relay node rejected: Invalid signature or insufficient quota",
          onClose: () => {},
        })
      );
      expect(html).toContain("Transaction Failed");
      expect(html).toContain("Failure Reason");
      expect(html).toContain("Gasless relay node rejected: Invalid signature or insufficient quota");
      expect(html).toContain("Dismiss");
    });
  });

  describe("Feature 4: Top-Bar Network Sync Bar (NetworkSyncBar)", () => {
    it("should render with opacity 0 when inactive", () => {
      const html = renderToString(
        React.createElement(NetworkSyncBar, {
          active: false,
        })
      );
      expect(html).toContain('role="status"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain("opacity:0");
      expect(html).not.toContain("sync-shimmer");
    });

    it("should render with opacity 1 and sync-shimmer animation when active", () => {
      const html = renderToString(
        React.createElement(NetworkSyncBar, {
          active: true,
          label: "Querying Sepolia RPC...",
        })
      );
      expect(html).toContain("opacity:1");
      expect(html).toContain("sync-shimmer");
      expect(html).toContain("Querying Sepolia RPC...");
    });
  });

  describe("Feature 5: Animated SVG Donut Chart (StockDonutChart)", () => {
    it("should render SVG with smooth CSS transition on stroke-dasharray and stroke-dashoffset", () => {
      const html = renderToString(
        React.createElement(StockDonutChart, {
          activeCount: 15,
          pendingCount: 5,
          soldCount: 10,
        })
      );
      expect(html).toContain("stroke-dasharray");
      expect(html).toContain("stroke-dashoffset");
      expect(html).toContain("stroke-dasharray 600ms cubic-bezier(0.16, 1, 0.3, 1)");
      expect(html).toContain("50%"); // 15 / 30 = 50%
    });
  });

  describe("Feature 6: Create & Admin Tab Skeletons", () => {
    it("should render CreateTabSkeleton with form input placeholders and button", () => {
      const html = renderToString(React.createElement(CreateTabSkeleton));
      expect(html).toContain("skeleton-pulse");
      expect(html).toContain("fade-in");
      expect(html).toContain("max-width:720px");
    });

    it("should render AdminTabSkeleton with role management form structure", () => {
      const html = renderToString(React.createElement(AdminTabSkeleton));
      expect(html).toContain("skeleton-pulse");
      expect(html).toContain("fade-in");
      expect(html).toContain("max-width:720px");
    });
  });
});
