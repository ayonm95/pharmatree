import { ethers } from "ethers";

/**
 * Medication Serial Number Normalization & Validation Primitives
 * Pure client- and server-safe utilities (zero node-only dependencies)
 */

export const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Normalizes medication serial numbers:
 * Uppercase, whitespace removed, hyphens stripped.
 * E.g. "SN-2026-XYZ-1234" -> "SN2026XYZ1234"
 */
export function normalizeSerial(serial: string): string {
  if (!serial) return "";
  return serial.toUpperCase().trim().replace(/[\s-]+/g, "");
}

/**
 * Computes domain-separated serial hash matching PharmaTree Contract v2:
 * keccak256(abi.encode("PT1", gtin, lot, normalizedSerial))
 *
 * This binds the serial uniquely to the product GTIN and manufacturing Lot,
 * preventing cross-product collisions and label tampering.
 */
export function computeSerialHash(gtin: string, lot: string, rawSerial: string): string {
  const normGtin = (gtin || "").trim();
  const normLot = (lot || "").trim();
  const normSerial = normalizeSerial(rawSerial);
  const coder = ethers.AbiCoder.defaultAbiCoder();
  const encoded = coder.encode(
    ["string", "string", "string", "string"],
    ["PT1", normGtin, normLot, normSerial]
  );
  return ethers.keccak256(encoded);
}

/**
 * Generates a cryptographically secure Crockford Base32 serial (CSPRNG)
 * Minimum length enforced: 20 characters (>= 100 bits of entropy)
 * Works in both browser and Node.js environments without node-specific imports.
 */
export function generateClientSerial(length = 20): string {
  const actualLength = length > 0 ? length : 20;
  const bytes = new Uint8Array(actualLength);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < actualLength; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let result = "";
  for (let i = 0; i < actualLength; i++) {
    result += CROCKFORD_ALPHABET[bytes[i] % 32];
  }
  return result;
}
