import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { isValidGtin14, calculateGtin14CheckDigit } from "../src/lib/gs1";
import { normalizeSerial, computeSerialHash } from "../src/lib/serial";

/**
 * Calculates WCAG 2.1 relative luminance for an sRGB hex color.
 * L = 0.2126 * R + 0.7152 * G + 0.0722 * B
 * where C = C_srgb <= 0.03928 ? C_srgb / 12.92 : ((C_srgb + 0.055) / 1.055) ^ 2.4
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
 * Calculates WCAG 2.1 contrast ratio between two hex colors.
 * Contrast Ratio = (L_lighter + 0.05) / (L_darker + 0.05)
 */
export function calculateContrastRatio(hex1: string, hex2: string): number {
  const l1 = relativeLuminance(hex1);
  const l2 = relativeLuminance(hex2);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("Step 1.2: GS1 Design Tokens & WCAG AA Contrast Verification", () => {
  const tokensPath = path.resolve(__dirname, "../src/styles/tokens.css");
  const pagePath = path.resolve(
    __dirname,
    "../src/app/01/[gtin]/10/[lot]/21/[serial]/page.tsx"
  );

  it("tokens.css must declare --color-brand-primary and --color-bg-surface-elevated", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");

    expect(content).toContain("--color-brand-primary");
    expect(content).toContain("--color-bg-surface-elevated");
  });

  it("tokens.css must contain dark mode media query and class declarations", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");

    expect(content).toContain("@media (prefers-color-scheme: dark)");
    expect(content).toContain("[data-theme=\"dark\"]");
  });

  it("tokens.css --color-text-subtle must achieve WCAG AA contrast (>= 4.5:1) against surface", () => {
    const content = fs.readFileSync(tokensPath, "utf-8");
    // Extract --color-text-subtle value from :root block
    const match = content.match(/--color-text-subtle:\s*([^;]+);/);
    expect(match).not.toBeNull();
    const subtleColor = match![1].trim();

    const lightSurface = "#ffffff";
    const contrast = calculateContrastRatio(subtleColor, lightSurface);
    // WCAG AA normal text mandates >= 4.5:1
    expect(contrast).toBeGreaterThanOrEqual(4.5);
  });

  it("Light mode target palette must satisfy WCAG AA contrast ratio (>= 4.5:1)", () => {
    const lightSurface = "#ffffff";
    const lightPage = "#f8fafc";

    const brandPrimary = "#0f766e";
    const textMain = "#0f172a";
    const textMuted = "#475569";
    const textSubtleRemediated = "#64748b";

    // Primary brand on surfaces
    expect(calculateContrastRatio(brandPrimary, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(brandPrimary, lightPage)).toBeGreaterThanOrEqual(4.5);

    // Text hierarchy on white surface
    expect(calculateContrastRatio(textMain, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textMuted, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textSubtleRemediated, lightSurface)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textSubtleRemediated, lightPage)).toBeGreaterThanOrEqual(4.5);

    // Primary button text (white on teal-700)
    expect(calculateContrastRatio("#ffffff", brandPrimary)).toBeGreaterThanOrEqual(4.5);
  });

  it("Dark mode target palette must satisfy WCAG AA contrast ratio (>= 4.5:1)", () => {
    const darkElevated = "#1e293b";
    const darkSurface = "#0f172a";
    const darkPage = "#090d16";

    const darkBrandPrimary = "#2dd4bf";
    const textMain = "#f8fafc";
    const textMuted = "#cbd5e1";
    const textSubtle = "#94a3b8";

    // Brand accent in dark mode
    expect(calculateContrastRatio(darkBrandPrimary, darkElevated)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(darkBrandPrimary, darkSurface)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(darkBrandPrimary, darkPage)).toBeGreaterThanOrEqual(4.5);

    // Text hierarchy on elevated dark surface
    expect(calculateContrastRatio(textMain, darkElevated)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textMuted, darkElevated)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textSubtle, darkElevated)).toBeGreaterThanOrEqual(4.5);
    expect(calculateContrastRatio(textSubtle, darkPage)).toBeGreaterThanOrEqual(4.5);
  });

  it("page.tsx must not contain uncompiled Tailwind utility classes", () => {
    const content = fs.readFileSync(pagePath, "utf-8");

    // Tailwind classes identified in Explorer 1's report that fail compilation
    const uncompiledTailwindClasses = [
      "min-h-screen",
      "bg-slate-950",
      "text-slate-100",
      "bg-slate-900",
      "border-slate-800",
      "rounded-2xl",
      "bg-emerald-500/10",
      "border-emerald-500/20",
      "text-emerald-400",
      "text-slate-400",
      "backdrop-blur-xl",
      "shadow-2xl",
      "bg-slate-800",
      "hover:bg-slate-700",
    ];

    const presentClasses: string[] = [];
    for (const cls of uncompiledTailwindClasses) {
      if (content.includes(cls)) {
        presentClasses.push(cls);
      }
    }

    // Must have zero uncompiled Tailwind utility classes
    expect(presentClasses).toEqual([]);
  });

  it("Validates GTIN-14 check digit and serial domain separation", () => {
    expect(isValidGtin14("00300123456785")).toBe(true);
    expect(isValidGtin14("00300123456784")).toBe(false);

    const validCheck = calculateGtin14CheckDigit("0030012345678");
    expect(validCheck).toBe(5);

    const sHash = computeSerialHash("00300123456785", "BATCH-89A", "CD36-0DWJ");
    expect(sHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
    expect(normalizeSerial("cd36-0dwj")).toBe("CD360DWJ");
  });
});
