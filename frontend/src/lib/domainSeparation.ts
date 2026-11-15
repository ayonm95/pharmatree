/**
 * Domain Separation Proxy
 * Re-exports domain separation primitives from serial.ts conforming to ADR-001 specification.
 */
export {
  computeSerialHash,
  normalizeSerial,
  CROCKFORD_ALPHABET,
  generateClientSerial,
} from "./serial";
