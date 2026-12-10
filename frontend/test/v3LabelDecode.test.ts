/**
 * Milestone M4: Automated Software Label Generation & Round-Trip Decode Self-Check
 *
 * Verifies that unit GS1 Digital Link QRs, unit GS1 DataMatrix barcodes,
 * box /box/{boxId} QRs, and box GS1-128 / DataMatrix SSCC-18 barcodes render
 * cleanly via `qrcode` + `bwip-js` and round-trip deterministically through
 * PharmaTree's GS1 & scanner parsers.
 */

import { describe, it, expect } from "vitest";
import crypto from "crypto";
import QRCode from "qrcode";
import bwipjs from "bwip-js";
import {
  buildGs1DigitalLink,
  computeSsccCheckDigit,
  formatGs1ElementDataMatrixString,
  formatGtin14,
  formatSscc18,
  generateGs1DataMatrixBase64,
  generateGs1DataMatrixSvg,
  generateSscc18,
  isValidGtin14,
  isValidSscc18,
  parseGs1DigitalLink,
  parseGs1ElementString,
  parseSscc18,
} from "../src/lib/gs1";
import { computeSerialHash, generateClientSerial } from "../src/lib/serial";
import {
  parseScannedBoxInput,
  parseScannedUnitInput,
} from "../src/components/v3/v3Client";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function csprng128BitBoxId(): string {
  const bytes = crypto.randomBytes(16);
  const val = BigInt(`0x${bytes.toString("hex")}`);
  return (val === 0n ? 1n : val).toString();
}

describe("Milestone M4: v3 Unit & Box Label Render and Round-Trip Decode Self-Check", () => {
  const gtin = formatGtin14("00300123456785");
  const lot = "LOT-V3-2026A";
  const expiryYYMMDD = "281231";

  it("renders valid PNG/SVG QR and GS1 DataMatrix barcodes for a serialized unit and round-trips PT1 unitHash", async () => {
    expect(isValidGtin14(gtin)).toBe(true);
    const serial = generateClientSerial(20);
    const expectedHash = computeSerialHash(gtin, lot, serial).toLowerCase();

    const digitalLink = buildGs1DigitalLink({
      gtin,
      lot,
      serial,
      expiry: expiryYYMMDD,
      baseUrl: "https://pharmatree.io",
    });

    // 1. QR matrix, SVG & PNG data URL generation
    const qrMatrix = QRCode.create(digitalLink, { errorCorrectionLevel: "M" });
    expect(qrMatrix.modules.size).toBeGreaterThanOrEqual(21);
    const qrSvg = await QRCode.toString(digitalLink, { type: "svg", margin: 1 });
    expect(qrSvg).toContain("<svg");
    const qrPng = await QRCode.toBuffer(digitalLink, { type: "png", width: 256 });
    expect(qrPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // 2. GS1 DataMatrix element string SVG & PNG generation via bwip-js
    const dmString = formatGs1ElementDataMatrixString({
      gtin,
      lot,
      serial,
      expiry: expiryYYMMDD,
    });
    expect(dmString).toContain(`\x1d(21)${serial}`);

    const dmSvg = generateGs1DataMatrixSvg(dmString);
    expect(dmSvg).toContain("<svg");
    const dmDataUrl = await generateGs1DataMatrixBase64(dmString);
    expect(dmDataUrl.startsWith("data:image/png;base64,")).toBe(true);
    const dmPng = Buffer.from(dmDataUrl.split(",")[1], "base64");
    expect(dmPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // 3. Round-trip parse checks
    const parsedLink = parseGs1DigitalLink(digitalLink);
    expect(parsedLink).toEqual({
      gtin,
      lot,
      serial,
      expiry: expiryYYMMDD,
    });

    const parsedElem = parseGs1ElementString(dmString);
    expect(parsedElem).toEqual({
      gtin,
      lot,
      serial,
      expiry: expiryYYMMDD,
    });

    const scanFromLink = parseScannedUnitInput(digitalLink);
    const scanFromDm = parseScannedUnitInput(dmString);
    const scanFromHash = parseScannedUnitInput(expectedHash);

    expect(scanFromLink.unitHash).toBe(expectedHash);
    expect(scanFromDm.unitHash).toBe(expectedHash);
    expect(scanFromHash.unitHash).toBe(expectedHash);
  });

  it("renders valid QR, GS1-128, and DataMatrix barcodes for a 128-bit Box + SSCC-18 and round-trips cleanly", async () => {
    const boxId = csprng128BitBoxId();
    const sscc = generateSscc18(boxId);
    expect(isValidSscc18(sscc)).toBe(true);
    expect(computeSsccCheckDigit(sscc.slice(0, 17))).toBe(sscc[17]);

    const ssccElement = `(00)${sscc}`;
    const boxQrUrl = `https://pharmatree.io/box/${boxId}`;

    // 1. Box QR URL generation
    const boxQrPng = await QRCode.toBuffer(boxQrUrl, { type: "png", width: 256 });
    expect(boxQrPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // 2. GS1-128 & DataMatrix SSCC-18 generation via bwip-js
    const gs1128Png = await bwipjs.toBuffer({
      bcid: "gs1-128",
      text: ssccElement,
      scale: 2,
      height: 12,
      includetext: true,
    });
    expect(gs1128Png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    const ssccDmPng = await bwipjs.toBuffer({
      bcid: "datamatrix",
      text: ssccElement,
      scale: 3,
      includetext: false,
    });
    expect(ssccDmPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // 3. Round-trip parse checks
    const parsedSsccBracket = parseSscc18(ssccElement);
    const parsedSsccRaw = parseSscc18(sscc);
    const parsedSsccAi = parseSscc18(`00${sscc}`);
    const parsedSsccDl = parseSscc18(`https://pharmatree.io/00/${sscc}`);

    expect(parsedSsccBracket?.sscc).toBe(sscc);
    expect(parsedSsccRaw?.sscc).toBe(sscc);
    expect(parsedSsccAi?.sscc).toBe(sscc);
    expect(parsedSsccDl?.sscc).toBe(sscc);

    expect(parseScannedBoxInput(boxQrUrl)).toBe(boxId);
    expect(parseScannedBoxInput(boxId)).toBe(boxId);
    expect(parseScannedBoxInput(ssccElement)).toBe(sscc);
    expect(parseScannedBoxInput(sscc)).toBe(sscc);

    // Tampered check digit must be rejected
    const badDigit = String((Number(sscc[17]) + 1) % 10);
    const badSscc = `${sscc.slice(0, 17)}${badDigit}`;
    expect(isValidSscc18(badSscc)).toBe(false);
    expect(parseSscc18(badSscc)).toBeNull();
  });

  it("round-trips 25 CSPRNG serialized unit labels and 128-bit box SSCC labels without collision", () => {
    const seenHashes = new Set<string>();
    const seenBoxIds = new Set<string>();

    for (let i = 0; i < 25; i++) {
      const serial = generateClientSerial(20);
      const unitHash = computeSerialHash(gtin, lot, serial).toLowerCase();
      expect(seenHashes.has(unitHash)).toBe(false);
      seenHashes.add(unitHash);

      const link = buildGs1DigitalLink({ gtin, lot, serial, expiry: expiryYYMMDD });
      const dm = formatGs1ElementDataMatrixString({ gtin, lot, serial, expiry: expiryYYMMDD });
      expect(parseScannedUnitInput(link).unitHash).toBe(unitHash);
      expect(parseScannedUnitInput(dm).unitHash).toBe(unitHash);

      const boxId = csprng128BitBoxId();
      expect(seenBoxIds.has(boxId)).toBe(false);
      seenBoxIds.add(boxId);

      const sscc = generateSscc18(boxId);
      expect(isValidSscc18(sscc)).toBe(true);
      expect(formatSscc18(0, sscc.slice(1, 17))).toBe(sscc);
      expect(parseScannedBoxInput(`https://pharmatree.io/box/${boxId}`)).toBe(boxId);
      expect(parseScannedBoxInput(`(00)${sscc}`)).toBe(sscc);
    }
  });
});
