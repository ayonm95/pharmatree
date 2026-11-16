import sepoliaDeployments from "../../deployments/sepolia.json";

/**
 * Hard upper bound for legacy bare-hash matching.
 * Units 1 through 14 were seeded on Sepolia using un-prefixed keccak256(toUtf8Bytes(serial)).
 * No unit > 14 was ever created with a bare hash, so allowing any cutoff > 14
 * would violate PT1 domain separation security invariants.
 */
export const MAX_ALLOWED_LEGACY_CUTOFF = 14;

/**
 * Asserts that a candidate legacy cutoff integer is valid, positive, and <= 14.
 *
 * @throws Error with "SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14. Found: ${cutoff}"
 */
export function assertValidLegacyCutoff(cutoff: number): number {
  if (
    typeof cutoff !== "number" ||
    !Number.isInteger(cutoff) ||
    cutoff < 0 ||
    cutoff > MAX_ALLOWED_LEGACY_CUTOFF
  ) {
    throw new Error(
      `SECURITY_INVARIANT_VIOLATION: Legacy bare-hash cutoff cannot exceed 14. Found: ${cutoff}`
    );
  }
  return cutoff;
}

/**
 * Loads the legacy bare-hash cutoff strictly from the server-side deployment manifest,
 * validating against MAX_ALLOWED_LEGACY_CUTOFF via assertValidLegacyCutoff.
 */
export function loadLegacyCutoff(customManifest?: { legacyBareHashMaxUnitId?: number }): number {
  const manifest = customManifest ?? (sepoliaDeployments as { legacyBareHashMaxUnitId?: number });
  const rawCutoff = manifest?.legacyBareHashMaxUnitId ?? MAX_ALLOWED_LEGACY_CUTOFF;
  return assertValidLegacyCutoff(rawCutoff);
}

/**
 * Server-only immutable legacy bare-hash cutoff constant.
 */
export const LEGACY_BARE_HASH_MAX_UNIT_ID: number = loadLegacyCutoff();

/**
 * Accessor returning the immutable legacy bare-hash cutoff.
 * Does NOT inspect or permit client-side environment variables (e.g. NEXT_PUBLIC_*).
 */
export function getLegacyBareHashMaxUnitId(): number {
  return loadLegacyCutoff();
}
