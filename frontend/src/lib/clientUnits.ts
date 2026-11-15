/**
 * Client-Side Unit & Serial Registry Helper
 * Persists serial numbers of units created in the browser so that
 * Public QR codes and verification links can carry the legitimate serial
 * without leaking it to the blockchain public calldata.
 */

export interface KnownUnitSerial {
  unitId: string;
  serial: string;
  name?: string;
  serialHash?: string;
  gtin?: string;
  lot?: string;
  savedAt: number;
}

const SERIALS_STORAGE_KEY = "pharmatree_known_serials";

export function saveKnownSerial(
  unitId: string | number,
  serial: string,
  name?: string,
  serialHash?: string,
  gtin?: string,
  lot?: string
): void {
  if (typeof window === "undefined" || !unitId || !serial) return;
  try {
    const raw = localStorage.getItem(SERIALS_STORAGE_KEY) || "{}";
    const map: Record<string, KnownUnitSerial> = JSON.parse(raw);
    map[String(unitId)] = {
      unitId: String(unitId),
      serial: serial.trim(),
      name,
      serialHash,
      gtin: gtin ? gtin.trim() : undefined,
      lot: lot ? lot.trim() : undefined,
      savedAt: Date.now(),
    };
    localStorage.setItem(SERIALS_STORAGE_KEY, JSON.stringify(map));
  } catch (err) {
    console.warn("Failed to save known unit serial to localStorage:", err);
  }
}

export function getKnownSerial(unitId: string | number): string | null {
  if (typeof window === "undefined" || !unitId) return null;
  try {
    const raw = localStorage.getItem(SERIALS_STORAGE_KEY) || "{}";
    const map: Record<string, KnownUnitSerial> = JSON.parse(raw);
    const entry = map[String(unitId)];
    return entry?.serial || null;
  } catch {
    return null;
  }
}

export function getKnownUnitData(unitId: string | number): KnownUnitSerial | null {
  if (typeof window === "undefined" || !unitId) return null;
  try {
    const raw = localStorage.getItem(SERIALS_STORAGE_KEY) || "{}";
    const map: Record<string, KnownUnitSerial> = JSON.parse(raw);
    return map[String(unitId)] || null;
  } catch {
    return null;
  }
}

export function getAllKnownSerials(): Record<string, KnownUnitSerial> {
  if (typeof window === "undefined") return {};
  try {
    const raw = localStorage.getItem(SERIALS_STORAGE_KEY) || "{}";
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
