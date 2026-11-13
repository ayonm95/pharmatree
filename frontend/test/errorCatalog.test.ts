import { describe, it, expect } from "vitest";
import {
  ERROR_CATALOG,
  getErrorDefinition,
  createErrorResponse,
  mapTierFailureToError,
  isRetriableError,
} from "@/lib/errorCatalog";

describe("Unified Error Catalog (errorCatalog.ts)", () => {
  it("should have valid definitions for all catalog entries", () => {
    for (const [code, def] of Object.entries(ERROR_CATALOG)) {
      expect(def.code).toBe(code);
      expect(def.httpStatus).toBeGreaterThanOrEqual(200);
      expect(def.httpStatus).toBeLessThan(600);
      expect(typeof def.title).toBe("string");
      expect(typeof def.message).toBe("string");
      expect(typeof def.remediation).toBe("string");
      expect(typeof def.dispensable).toBe("boolean");
      expect(typeof def.retriable).toBe("boolean");
    }
  });

  it("should correctly lookup known error codes case-insensitively", () => {
    const def1 = getErrorDefinition("unit_not_found");
    expect(def1.code).toBe("UNIT_NOT_FOUND");
    expect(def1.httpStatus).toBe(404);
    expect(def1.dispensable).toBe(false);

    const def2 = getErrorDefinition("SEAL_STORE_DEGRADED");
    expect(def2.httpStatus).toBe(200);
    expect(def2.dispensable).toBe(true);
  });

  it("should provide safe fallback for unknown error codes", () => {
    const unknown = getErrorDefinition("SOME_NONEXISTENT_CODE");
    expect(unknown.code).toBe("SOME_NONEXISTENT_CODE");
    expect(unknown.httpStatus).toBe(500);
    expect(unknown.dispensable).toBe(false);
  });

  it("should map tier failures to standard catalog errors", () => {
    expect(mapTierFailureToError(1, null).code).toBe("UNIT_NOT_FOUND");
    expect(mapTierFailureToError(2, null).code).toBe("ALREADY_SOLD_REPLAY");
    expect(mapTierFailureToError(3, null).code).toBe("CUSTODY_DIVERSION");
    expect(mapTierFailureToError(4, null).code).toBe("RECALLED");
    expect(mapTierFailureToError(5, null).code).toBe("SEAL_INVALID");
    expect(mapTierFailureToError(null, "EXPIRED").code).toBe("EXPIRED");
  });

  it("should create standardized NextResponse with proper payload and status", async () => {
    const res = createErrorResponse("RATE_LIMITED", {
      details: { retryAfterSeconds: 30 },
      headers: { "Retry-After": "30" },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");

    const data = await res.json();
    expect(data.error).toBe("RATE_LIMITED");
    expect(data.category).toBe("RATE_LIMIT");
    expect(data.authentic).toBe(false);
    expect(data.dispensable).toBe(false);
    expect(data.details).toEqual({ retryAfterSeconds: 30 });
  });

  it("should accurately determine retriability", () => {
    expect(isRetriableError("RATE_LIMITED")).toBe(true);
    expect(isRetriableError("SEAL_LOCKED")).toBe(true);
    expect(isRetriableError("ALREADY_SOLD_REPLAY")).toBe(false);
    expect(isRetriableError("UNREGISTERED_ID")).toBe(false);
  });
});
