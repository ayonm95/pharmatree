import { describe, it, expect, beforeEach, vi } from "vitest";

// Vitest alias mapping for Next.js path aliases in test execution
vi.mock("@/lib/rateLimit", () => import("../src/lib/rateLimit"));
vi.mock("@/lib/db", () => import("../src/lib/db"));
vi.mock("@/lib/tenantAuth", () => import("../src/lib/tenantAuth"));

import { NextRequest } from "next/server";
import { GET, POST } from "../src/app/api/pos/incident/route";
import {
  registerTenantInMemory,
  hashApiKey,
  resetTenantQuotaMemory,
} from "../src/lib/tenantAuth";
import * as dbModule from "../src/lib/db";

// Dynamic/type-safe accessor for resetInMemoryIncidents during TDD transition
const resetInMemoryIncidents =
  (dbModule as any).resetInMemoryIncidents || (() => {});
const saveIncidentReport = dbModule.saveIncidentReport;
type DbIncidentReport = dbModule.DbIncidentReport & { tenantId?: string };

describe("Step 1.1: Incident API Authentication & Tenant Isolation (SEC-P2-008)", () => {
  const TENANT_A_KEY = "pt_live_hospital_alpha_secret_key_1111";
  const TENANT_A_ID = "tenant-hospital-alpha";

  const TENANT_B_KEY = "pt_live_clinic_beta_secret_key_2222";
  const TENANT_B_ID = "tenant-clinic-beta";

  const SUSPENDED_KEY = "pt_live_suspended_rx_secret_key_3333";
  const SUSPENDED_ID = "tenant-suspended-rx";

  beforeEach(() => {
    resetTenantQuotaMemory();
    resetInMemoryIncidents();

    // Register Tenant Alpha (Active Enterprise)
    registerTenantInMemory({
      id: TENANT_A_ID,
      name: "Hospital Alpha Network",
      apiKeyHash: hashApiKey(TENANT_A_KEY),
      tier: "enterprise",
      dailyQuota: 500,
      allowedVendors: ["*"],
      status: "active",
    });

    // Register Tenant Beta (Active Enterprise)
    registerTenantInMemory({
      id: TENANT_B_ID,
      name: "Clinic Beta Group",
      apiKeyHash: hashApiKey(TENANT_B_KEY),
      tier: "enterprise",
      dailyQuota: 500,
      allowedVendors: ["*"],
      status: "active",
    });

    // Register Suspended Tenant
    registerTenantInMemory({
      id: SUSPENDED_ID,
      name: "Suspended Pharmacy LLC",
      apiKeyHash: hashApiKey(SUSPENDED_KEY),
      tier: "enterprise",
      dailyQuota: 500,
      allowedVendors: ["*"],
      status: "suspended",
    });
  });

  // ---------------------------------------------------------------------------
  // Test Case 1: Unauthenticated GET returns HTTP 401 Unauthorized
  // ---------------------------------------------------------------------------
  it("Test Case 1: should return HTTP 401 Unauthorized when no tenant headers are supplied", async () => {
    const req = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
    });

    const res = await GET(req);
    expect(res.status).toBe(401);

    const body = await res.json();
    expect(body.error).toMatch(/UNAUTHORIZED/);
    expect(body.message).toMatch(/tenant/i);

    // Verify Cache-Control: no-store is present even on 401 error responses
    const cacheHeader = res.headers.get("cache-control");
    expect(cacheHeader).not.toBeNull();
    expect(cacheHeader).toContain("no-store");
  });

  // ---------------------------------------------------------------------------
  // Test Case 2: Invalid Tenant Credentials returns HTTP 401
  // ---------------------------------------------------------------------------
  it("Test Case 2: should return HTTP 401 Unauthorized for invalid keys, forged Bearer tokens, or suspended accounts", async () => {
    // 2a: Bogus / unrecognized X-Tenant-Key
    const reqBogus = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        "x-tenant-key": "pt_live_unrecognized_fake_key_99999",
      },
    });
    const resBogus = await GET(reqBogus);
    expect(resBogus.status).toBe(401);
    const bodyBogus = await resBogus.json();
    expect(bodyBogus.error).toMatch(/UNAUTHORIZED|INVALID_TENANT_KEY/);

    // 2b: Forged Bearer token via Authorization header
    const reqBearer = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        authorization: "Bearer pt_live_forged_bearer_token_8888",
      },
    });
    const resBearer = await GET(reqBearer);
    expect(resBearer.status).toBe(401);

    // 2c: Suspended tenant credentials
    const reqSuspended = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        "x-tenant-key": SUSPENDED_KEY,
      },
    });
    const resSuspended = await GET(reqSuspended);
    expect(resSuspended.status).toBe(401);
    const bodySuspended = await resSuspended.json();
    expect(bodySuspended.error).toMatch(/UNAUTHORIZED|TENANT_SUSPENDED/);

    // 2d: Empty/malformed authorization header
    const reqEmpty = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        "x-tenant-key": "   ",
      },
    });
    const resEmpty = await GET(reqEmpty);
    expect(resEmpty.status).toBe(401);
  });

  // ---------------------------------------------------------------------------
  // Test Case 3: Tenant Data Isolation (Tenant B cannot see Tenant A's incidents)
  // ---------------------------------------------------------------------------
  it("Test Case 3: should enforce strict tenant data isolation (Tenant B cannot observe Tenant A's incidents)", async () => {
    // Step A: Tenant Alpha reports a confidential counterfeit incident via POST
    const alphaPostReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "POST",
      headers: {
        "x-tenant-key": TENANT_A_KEY,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        unitId: "UNIT-ALPHA-CONFIDENTIAL-001",
        tierFailed: 1,
        reason: "COUNTERFEIT_DETECTED",
        message: "Confiscated suspect unit at Alpha Main Dispensary",
        notes: "Privileged investigative notes: batch seized by Alpha Security",
        coordinates: { latitude: 37.7749, longitude: -122.4194 },
      }),
    });
    const alphaPostRes = await POST(alphaPostReq);
    expect(alphaPostRes.status).toBe(200);

    // Step B: Tenant Beta calls GET /api/pos/incident
    const betaGetReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        "x-tenant-key": TENANT_B_KEY,
      },
    });
    const betaGetRes = await GET(betaGetReq);
    expect(betaGetRes.status).toBe(200);

    const betaBody = await betaGetRes.json();
    const betaIncidents: any[] = Array.isArray(betaBody) ? betaBody : betaBody.incidents;

    // Tenant Beta must receive an empty array (0 incidents)
    expect(betaIncidents).toHaveLength(0);
    const leakCheck = betaIncidents.find((i) => i.unitId === "UNIT-ALPHA-CONFIDENTIAL-001");
    expect(leakCheck).toBeUndefined();

    // Step C: Tenant Alpha calls GET /api/pos/incident
    const alphaGetReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        "x-tenant-key": TENANT_A_KEY,
      },
    });
    const alphaGetRes = await GET(alphaGetReq);
    expect(alphaGetRes.status).toBe(200);

    const alphaBody = await alphaGetRes.json();
    const alphaIncidents: any[] = Array.isArray(alphaBody) ? alphaBody : alphaBody.incidents;

    expect(alphaIncidents.length).toBeGreaterThanOrEqual(1);
    const alphaItem = alphaIncidents.find((i) => i.unitId === "UNIT-ALPHA-CONFIDENTIAL-001");
    expect(alphaItem).toBeDefined();
    expect(alphaItem.unitId).toBe("UNIT-ALPHA-CONFIDENTIAL-001");
  });

  // ---------------------------------------------------------------------------
  // Test Case 4: Field Stripping Verification
  // ---------------------------------------------------------------------------
  it("Test Case 4: should strip all sensitive fields and return strictly { id, unitId, tier, createdAt }", async () => {
    // Seed an incident directly with rich sensitive telemetry
    const richReport: DbIncidentReport = {
      incidentId: "INC-TEST-STRIP-9999",
      unitId: "UNIT-LEAK-TEST-999",
      rawPayload: "RAW-BARCODE-PAYLOAD-WITH-SERIAL",
      tierFailed: 3,
      reason: "DIVERSION_SUSPECTED",
      message: "Unit belongs to competitor supply route",
      vendorAddress: "0x1589df48e9f04926e260bf813c42dfb4a71893a3",
      terminalId: "POS-TERMINAL-VAULT-07",
      coordinates: { latitude: 51.5074, longitude: -0.1278 },
      notes: "CONFIDENTIAL FORENSIC LOG: Cashier ID 402, CCTV Tape #12",
      status: "QUARANTINED",
      timestamp: Math.floor(Date.now() / 1000),
      isoDate: new Date().toISOString(),
      tenantId: TENANT_A_ID,
    };
    await saveIncidentReport(richReport as any);

    // Query GET /api/pos/incident as Tenant Alpha
    const req = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: {
        authorization: `Bearer ${TENANT_A_KEY}`,
      },
    });
    const res = await GET(req);
    expect(res.status).toBe(200);

    const body = await res.json();
    const list: any[] = Array.isArray(body) ? body : body.incidents;
    const item = list.find((i) => i.unitId === "UNIT-LEAK-TEST-999");
    expect(item).toBeDefined();

    // Whitelist verification: Object keys must contain ONLY the 4 authorized fields
    const objectKeys = Object.keys(item).sort();
    expect(objectKeys).toEqual(["createdAt", "id", "tier", "unitId"]);

    // Explicit negative assertions for all sensitive or operational fields
    expect(item.lat).toBeUndefined();
    expect(item.lng).toBeUndefined();
    expect(item.latitude).toBeUndefined();
    expect(item.longitude).toBeUndefined();
    expect(item.coordinates).toBeUndefined();
    expect(item.notes).toBeUndefined();
    expect(item.device_fingerprint).toBeUndefined();
    expect(item.rawPayload).toBeUndefined();
    expect(item.message).toBeUndefined();
    expect(item.vendorAddress).toBeUndefined();
    expect(item.terminalId).toBeUndefined();
    expect(item.status).toBeUndefined();
    expect(item.timestamp).toBeUndefined();

    // Data type integrity checks
    expect(typeof item.id).toBe("string");
    expect(item.id).toBe("INC-TEST-STRIP-9999");
    expect(typeof item.unitId).toBe("string");
    expect(item.unitId).toBe("UNIT-LEAK-TEST-999");
    expect(typeof item.tier).toBe("number");
    expect(item.tier).toBe(3);
    expect(typeof item.createdAt).toBe("string");
    expect(new Date(item.createdAt).getTime()).not.toBeNaN();
  });

  // ---------------------------------------------------------------------------
  // Test Case 5: Response Headers: Cache-Control: no-store
  // ---------------------------------------------------------------------------
  it("Test Case 5: should emit 'Cache-Control: no-store' on both 200 OK and 401 Unauthorized responses", async () => {
    // 5a: Authenticated 200 response
    const authReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
      headers: { "x-tenant-key": TENANT_A_KEY },
    });
    const authRes = await GET(authReq);
    expect(authRes.status).toBe(200);
    const authCacheHeader = authRes.headers.get("cache-control");
    expect(authCacheHeader).not.toBeNull();
    expect(authCacheHeader).toContain("no-store");

    // 5b: Unauthenticated 401 response
    const unauthReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "GET",
    });
    const unauthRes = await GET(unauthReq);
    expect(unauthRes.status).toBe(401);
    const unauthCacheHeader = unauthRes.headers.get("cache-control");
    expect(unauthCacheHeader).not.toBeNull();
    expect(unauthCacheHeader).toContain("no-store");
  });

  // ---------------------------------------------------------------------------
  // Test Case 6: Preserving Existing Functionality & Regression Prevention
  // ---------------------------------------------------------------------------
  it("Test Case 6: should preserve POS quarantine reporting workflow with coarse GPS rounding", async () => {
    // POST /api/pos/incident from POS kiosk continues to accept valid incident submissions
    const postReq = new NextRequest("http://localhost:3000/api/pos/incident", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tenant-key": TENANT_A_KEY,
      },
      body: JSON.stringify({
        unitId: "UNIT-REGRESSION-VERIFY-001",
        tierFailed: 2,
        reason: "ALREADY_SOLD_REPLAY",
        message: "Attempted replay of dispensed medication",
        terminalId: "POS-TERM-REGRESSION",
        coordinates: {
          latitude: 37.774929,
          longitude: -122.419416,
        },
      }),
    });
    const postRes = await POST(postReq);
    expect(postRes.status).toBe(200);

    const postData = await postRes.json();
    expect(postData.success).toBe(true);
    expect(postData.incident.incidentId).toBeDefined();
    expect(postData.incident.unitId).toBe("UNIT-REGRESSION-VERIFY-001");
    // Verify coordinates are rounded to 2 decimal places for terminal privacy
    expect(postData.incident.coordinates).toBeDefined();
    expect(postData.incident.coordinates.latitude).toBe(37.77);
    expect(postData.incident.coordinates.longitude).toBe(-122.42);
  });
});
