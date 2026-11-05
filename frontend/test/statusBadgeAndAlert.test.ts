import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { getTransferBadgeState } from "../src/lib/statusFormatters";
import { UnitRecord } from "../src/types/pharmatree";

/**
 * WCAG 2.1 Relative Luminance & Contrast Ratio Functions
 * Calculates relative luminance for an sRGB hex color according to W3C formula:
 * L = 0.2126 * R + 0.7152 * G + 0.0722 * B
 */
export function relativeLuminance(hex: string): number {
  const cleanHex = hex.replace("#", "").trim();
  const rgb = cleanHex.match(/.{2}/g)!.map((x) => parseInt(x, 16) / 255);
  const transform = rgb.map((c) =>
    c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)
  );
  return 0.2126 * transform[0] + 0.7152 * transform[1] + 0.0722 * transform[2];
}

/**
 * Calculates WCAG 2.1 contrast ratio between two hex colors:
 * Contrast Ratio = (L_lighter + 0.05) / (L_darker + 0.05)
 */
export function calculateContrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Step 3.2: Transfer Status Badge Semantics & State Disambiguation", () => {
  const senderAddress = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
  const receiverAddress = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";
  const observerAddress = "0x17dD1171E5eeCB2aD06A4520b6C1335581ECab70";

  const pendingUnit: Pick<UnitRecord, "status" | "currentOwner" | "pendingReceiver"> = {
    status: 1, // PendingTransfer
    currentOwner: senderAddress,
    pendingReceiver: receiverAddress,
  };

  it("should return 'Awaiting Transfer Acceptance' for the designated receiver", () => {
    const badge = getTransferBadgeState(pendingUnit, receiverAddress);
    expect(badge.label).toBe("Awaiting Transfer Acceptance");
    expect(badge.variant).toBe("warning");
    expect(badge.status).toBe(1);
  });

  it("should return 'Pending Transfer Acceptance' for the current owner (sender)", () => {
    const badge = getTransferBadgeState(pendingUnit, senderAddress);
    expect(badge.label).toBe("Pending Transfer Acceptance");
    expect(badge.variant).toBe("warning");
    expect(badge.status).toBe(1);
  });

  it("should return 'Pending Transfer Acceptance' for an unrelated observer", () => {
    const badge = getTransferBadgeState(pendingUnit, observerAddress);
    expect(badge.label).toBe("Pending Transfer Acceptance");
    expect(badge.variant).toBe("warning");
    expect(badge.status).toBe(1);
  });

  it("should handle case-insensitive Ethereum address matching", () => {
    const lowerReceiver = receiverAddress.toLowerCase();
    const upperReceiver = receiverAddress.toUpperCase();
    expect(getTransferBadgeState(pendingUnit, lowerReceiver).label).toBe("Awaiting Transfer Acceptance");
    expect(getTransferBadgeState(pendingUnit, upperReceiver).label).toBe("Awaiting Transfer Acceptance");
  });

  it("should never display 'Transferred' while a transfer is pending acceptance", () => {
    expect(getTransferBadgeState(pendingUnit, receiverAddress).label).not.toBe("Transferred");
    expect(getTransferBadgeState(pendingUnit, senderAddress).label).not.toBe("Transferred");
    expect(getTransferBadgeState(pendingUnit, observerAddress).label).not.toBe("Transferred");
  });

  it("should return 'In stock' when status is Active (0) and user holds custody", () => {
    const activeUnit = { status: 0, currentOwner: receiverAddress, pendingReceiver: "" };
    const badge = getTransferBadgeState(activeUnit, receiverAddress);
    expect(badge.label).toBe("In stock");
    expect(badge.variant).toBe("success");
  });

  it("should return 'Transferred' only after transfer acceptance when viewed by previous custodian", () => {
    const transferredUnit = { status: 0, currentOwner: receiverAddress, pendingReceiver: "" };
    const badge = getTransferBadgeState(transferredUnit, senderAddress);
    expect(badge.label).toBe("Transferred");
    expect(badge.variant).toBe("info");
  });
});

describe("Step 3.3: Dark-Theme Alert Banner Tokens & WCAG AA Contrast", () => {
  const tokensPath = path.resolve(__dirname, "../src/styles/tokens.css");
  const walletViewPath = path.resolve(__dirname, "../src/components/wallet/PharmaWalletView.tsx");

  it("tokens.css must define dark-mode warning tokens in [data-theme='dark']", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");
    const darkSection = content.split('[data-theme="dark"]')[1];
    expect(darkSection).toBeDefined();

    expect(darkSection).toContain("--color-warning");
    expect(darkSection).toContain("--color-warning-subtle");
    expect(darkSection).toContain("--color-warning-border");
    expect(darkSection).toContain("--color-warning-fg");
  });

  it("dark-mode --color-warning-subtle must have low relative luminance (<= 0.15) to prevent glare", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");
    const darkSection = content.split('[data-theme="dark"]')[1];
    const match = darkSection.match(/--color-warning-subtle:\s*([^;]+);/);
    expect(match).not.toBeNull();
    const bgHex = match![1].trim();

    const lum = relativeLuminance(bgHex);
    // Pale yellow is ~0.96; dark container must be <= 0.15 to prevent eye strain
    expect(lum).toBeLessThanOrEqual(0.15);
  });

  it("dark-mode warning text must achieve WCAG AA contrast (>= 4.5:1) against container", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");
    const darkSection = content.split('[data-theme="dark"]')[1];

    const fgMatch = darkSection.match(/--color-warning-fg:\s*([^;]+);/);
    const bgMatch = darkSection.match(/--color-warning-subtle:\s*([^;]+);/);
    expect(fgMatch).not.toBeNull();
    expect(bgMatch).not.toBeNull();

    const fgHex = fgMatch![1].trim();
    const bgHex = bgMatch![1].trim();

    const contrast = calculateContrastRatio(fgHex, bgHex);
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });

  it("PharmaWalletView.tsx notification banner must include role='alert'", () => {
    const content = fs.readFileSync(walletViewPath, "utf-8");
    expect(content).toContain('role="alert"');
  });
});
