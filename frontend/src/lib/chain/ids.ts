import { ethers } from "ethers";

/** Random pack code. It is printed on the pack as a QR and is public on chain. */
export const newPackCode = (): string => ethers.hexlify(ethers.randomBytes(32));

export const newBoxId = (): bigint => BigInt(ethers.hexlify(ethers.randomBytes(16))) || 1n;

/** Medicine name and lot are stored on chain as bytes32 (up to 31 bytes of UTF-8). */
export function textToBytes32(text: string): string {
  const clean = text.trim();
  if (!clean) throw new Error("Text is required.");
  if (ethers.toUtf8Bytes(clean).length > 31) throw new Error("Use 31 characters or fewer.");
  return ethers.encodeBytes32String(clean);
}

export function bytes32ToText(value: string): string {
  try {
    return ethers.decodeBytes32String(value);
  } catch {
    return `${value.slice(0, 10)}…`;
  }
}

export function newLotNumber(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replaceAll("-", "");
  return `LOT-${day}-${ethers.hexlify(ethers.randomBytes(2)).slice(2).toUpperCase()}`;
}

/** Accepts a bare pack code or a scanned verify link. */
export function parsePackCode(input: string): string | null {
  const match = input.trim().match(/0x[0-9a-fA-F]{64}(?![0-9a-fA-F])/);
  return match ? match[0].toLowerCase() : null;
}

export function packVerifyUrl(origin: string, code: string): string {
  return `${origin}/verify?code=${code}`;
}
