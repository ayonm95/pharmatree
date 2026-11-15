import { describe, it, expect, beforeEach } from "vitest";
import {
  hashApiKey,
  verifyApiKeyHash,
  resolveTenantFromHeaders,
  isVendorAllowedForTenant,
  checkTenantDailyQuota,
  resetTenantQuotaMemory,
  registerTenantInMemory,
  TenantRecord,
} from "../src/lib/tenantAuth";

describe("Tenant Authentication & Authorization System (TDD)", () => {
  beforeEach(() => {
    resetTenantQuotaMemory();
  });

  describe("API Key Hashing & Constant-Time Verification", () => {
    it("should compute SHA-256 hash of API key", () => {
      const key = "pt_live_enterprise_pharmacy_secret_12345";
      const hash1 = hashApiKey(key);
      const hash2 = hashApiKey(key);

      expect(hash1).toBe(hash2);
      expect(hash1.length).toBe(64); // 256-bit hex
      expect(hash1).not.toBe(key);
    });

    it("should verify valid API key hash with timing-safe comparison", () => {
      const key = "pt_live_city_hospital_abc987";
      const hash = hashApiKey(key);

      expect(verifyApiKeyHash(key, hash)).toBe(true);
      expect(verifyApiKeyHash("pt_live_city_hospital_wrong", hash)).toBe(false);
      expect(verifyApiKeyHash("", hash)).toBe(false);
    });
  });

  describe("Tenant Resolution from Request Headers", () => {
    it("should resolve explicit test-tenant-standard fixture with valid X-Tenant-Key", () => {
      const testKey = "pt_live_test_tenant_standard_secret_2026";
      const testHash = hashApiKey(testKey);

      registerTenantInMemory({
        id: "test-tenant-standard",
        name: "Standard Test Pharmacy",
        apiKeyHash: testHash,
        tier: "standard",
        dailyQuota: 100,
        allowedVendors: ["*"],
        status: "active",
      });

      const headers = new Headers({
        "x-tenant-key": testKey,
      });

      const result = resolveTenantFromHeaders(headers);
      expect(result.authenticated).toBe(true);
      expect(result.tenant?.id).toBe("test-tenant-standard");
      expect(result.tenant?.tier).toBe("standard");
      expect(result.tenant?.dailyQuota).toBe(100);
    });

    it("should reject missing header with MISSING_TENANT_KEY unconditionally", () => {
      const headers = new Headers();
      const result = resolveTenantFromHeaders(headers);

      expect(result.authenticated).toBe(false);
      expect(result.error).toBe("MISSING_TENANT_KEY");
      expect(result.tenant).toBeUndefined();
    });

    it("should resolve an enterprise tenant with valid X-Tenant-Key", () => {
      const testKey = "pt_live_mercy_general_rx_8829";
      const testHash = hashApiKey(testKey);

      registerTenantInMemory({
        id: "tenant-mercy-general",
        name: "Mercy General Hospital Pharmacy",
        apiKeyHash: testHash,
        tier: "enterprise",
        dailyQuota: 500,
        allowedVendors: ["0xe88a5608b536bcc9d557823234baca9a00f2540b"],
        status: "active",
      });

      const headers = new Headers({
        "x-tenant-key": testKey,
      });

      const result = resolveTenantFromHeaders(headers);
      expect(result.authenticated).toBe(true);
      expect(result.tenant?.id).toBe("tenant-mercy-general");
      expect(result.tenant?.tier).toBe("enterprise");
      expect(result.tenant?.dailyQuota).toBe(500);
    });

    it("should resolve Bearer token in Authorization header", () => {
      const testKey = "pt_live_st_jude_rx_3321";
      const testHash = hashApiKey(testKey);

      registerTenantInMemory({
        id: "tenant-st-jude",
        name: "St Jude Medical Center",
        apiKeyHash: testHash,
        tier: "enterprise",
        dailyQuota: 250,
        allowedVendors: ["*"],
        status: "active",
      });

      const headers = new Headers({
        authorization: `Bearer ${testKey}`,
      });

      const result = resolveTenantFromHeaders(headers);
      expect(result.authenticated).toBe(true);
      expect(result.tenant?.id).toBe("tenant-st-jude");
    });

    it("should reject invalid or tampered API keys", () => {
      const headers = new Headers({
        "x-tenant-key": "pt_live_forged_key_00000000",
      });

      const result = resolveTenantFromHeaders(headers);
      expect(result.authenticated).toBe(false);
      expect(result.error).toBe("INVALID_TENANT_KEY");
    });

    it("should reject suspended tenants", () => {
      const testKey = "pt_live_suspended_rx_0000";
      const testHash = hashApiKey(testKey);

      registerTenantInMemory({
        id: "tenant-suspended-rx",
        name: "Suspended Pharmacy Network",
        apiKeyHash: testHash,
        tier: "enterprise",
        dailyQuota: 100,
        allowedVendors: ["*"],
        status: "suspended",
      });

      const headers = new Headers({
        "x-tenant-key": testKey,
      });

      const result = resolveTenantFromHeaders(headers);
      expect(result.authenticated).toBe(false);
      expect(result.error).toBe("TENANT_SUSPENDED");
    });
  });

  describe("Vendor Whitelist Authorization", () => {
    it("should allow any vendor when tenant has wildcard permission (*)", () => {
      const tenant: TenantRecord = {
        id: "tenant-wildcard",
        name: "Wildcard Tenant",
        apiKeyHash: "hash",
        tier: "enterprise",
        dailyQuota: 100,
        allowedVendors: ["*"],
        status: "active",
      };

      expect(isVendorAllowedForTenant(tenant, "0xe88a5608b536bcc9d557823234baca9a00f2540b")).toBe(true);
      expect(isVendorAllowedForTenant(tenant, "0x1111111111111111111111111111111111111111")).toBe(true);
    });

    it("should only allow whitelisted vendor addresses for specific tenants", () => {
      const authorizedVendor = "0xe88a5608b536bcc9d557823234baca9a00f2540b";
      const unauthorizedVendor = "0x2222222222222222222222222222222222222222";

      const tenant: TenantRecord = {
        id: "tenant-restricted",
        name: "Restricted Clinic",
        apiKeyHash: "hash",
        tier: "enterprise",
        dailyQuota: 50,
        allowedVendors: [authorizedVendor],
        status: "active",
      };

      expect(isVendorAllowedForTenant(tenant, authorizedVendor)).toBe(true);
      expect(isVendorAllowedForTenant(tenant, unauthorizedVendor)).toBe(false);
    });
  });

  describe("Tenant Daily Quota & Throttling", () => {
    it("should enforce daily quota limits and decrement remaining quota", async () => {
      const tenantId = "tenant-quota-test";
      const limit = 3;

      const q1 = await checkTenantDailyQuota(tenantId, limit);
      expect(q1.allowed).toBe(true);
      expect(q1.count).toBe(1);
      expect(q1.remaining).toBe(2);

      const q2 = await checkTenantDailyQuota(tenantId, limit);
      expect(q2.allowed).toBe(true);
      expect(q2.count).toBe(2);
      expect(q2.remaining).toBe(1);

      const q3 = await checkTenantDailyQuota(tenantId, limit);
      expect(q3.allowed).toBe(true);
      expect(q3.count).toBe(3);
      expect(q3.remaining).toBe(0);

      const q4 = await checkTenantDailyQuota(tenantId, limit);
      expect(q4.allowed).toBe(false);
      expect(q4.count).toBe(4);
      expect(q4.remaining).toBe(0);
    });

    it("should partition tenant quota per-IP so one user cannot exhaust transactions for another IP", async () => {
      const tenantId = "test-tenant-standard";
      const ipAttacker = "198.51.100.1";
      const ipRecruiter = "203.0.113.88";
      const perIpLimit = 3;

      // Attacker exhausts their 3 transactions
      for (let i = 0; i < perIpLimit; i++) {
        const res = await checkTenantDailyQuota(tenantId, perIpLimit, ipAttacker);
        expect(res.allowed).toBe(true);
      }
      const attackerExhausted = await checkTenantDailyQuota(tenantId, perIpLimit, ipAttacker);
      expect(attackerExhausted.allowed).toBe(false);
      expect(attackerExhausted.remaining).toBe(0);

      // Recruiter visits from a different IP and still gets their full allowance
      const recruiterFirstCall = await checkTenantDailyQuota(tenantId, perIpLimit, ipRecruiter);
      expect(recruiterFirstCall.allowed).toBe(true);
      expect(recruiterFirstCall.count).toBe(1);
      expect(recruiterFirstCall.remaining).toBe(2);
    });
  });

  describe("Tier Quota Lookup & Fail-Closed Policies", () => {
    it("should resolve canonical quotas and support standard as alias for starter", async () => {
      const { getQuotaForTier, TIER_QUOTAS } = await import("../src/lib/tenantAuth");
      expect(getQuotaForTier("sandbox")).toBe(TIER_QUOTAS.sandbox);
      expect(getQuotaForTier("starter")).toBe(TIER_QUOTAS.starter);
      expect(getQuotaForTier("standard")).toBe(TIER_QUOTAS.starter); // Alias check
      expect(getQuotaForTier("enterprise")).toBe(TIER_QUOTAS.enterprise);
    });

    it("should fail closed and return null for unrecognized tiers", async () => {
      const { getQuotaForTier } = await import("../src/lib/tenantAuth");
      expect(getQuotaForTier("unknown")).toBeNull();
      expect(getQuotaForTier("free")).toBeNull();
      expect(getQuotaForTier("vip")).toBeNull();
      expect(getQuotaForTier("")).toBeNull();
      expect(getQuotaForTier(undefined as any)).toBeNull();
    });

    it("should fail closed in checkTenantDailyQuota when limit is zero or negative", async () => {
      const resZero = await checkTenantDailyQuota("tenant-test", 0);
      expect(resZero.allowed).toBe(false);
      expect(resZero.remaining).toBe(0);

      const resNeg = await checkTenantDailyQuota("tenant-test", -10);
      expect(resNeg.allowed).toBe(false);
      expect(resNeg.remaining).toBe(0);
    });
  });

  describe("Anti-Replay Nonce Verification for Administrative Resets", () => {
    it("should consume fresh nonce once and reject replays within expiration window", async () => {
      const { consumeResetNonce, resetResetNoncesMemory } = await import("../src/lib/tenantAuth");
      resetResetNoncesMemory();

      const unitId = 42;
      const nonce = "nonce-uuid-test-999";

      // First use succeeds
      const first = await consumeResetNonce(nonce, unitId);
      expect(first.success).toBe(true);

      // Replay with identical nonce fails immediately
      const replay = await consumeResetNonce(nonce, unitId);
      expect(replay.success).toBe(false);
      expect(replay.error).toBe("NONCE_ALREADY_USED");
    });

    it("should scope nonces by chainId and contract address", async () => {
      const { consumeResetNonce, resetResetNoncesMemory } = await import("../src/lib/tenantAuth");
      resetResetNoncesMemory();

      const unitId = 42;
      const nonce = "multi-contract-nonce-123";
      const contractA = "0x1111111111111111111111111111111111111111";
      const contractB = "0x2222222222222222222222222222222222222222";

      // Consuming for contractA on Sepolia succeeds
      const resA = await consumeResetNonce(nonce, unitId, 11155111, contractA);
      expect(resA.success).toBe(true);

      // Replay on contractA fails
      const replayA = await consumeResetNonce(nonce, unitId, 11155111, contractA);
      expect(replayA.success).toBe(false);

      // Consuming same nonce for contractB succeeds (isolated scope)
      const resB = await consumeResetNonce(nonce, unitId, 11155111, contractB);
      expect(resB.success).toBe(true);
    });
  });
});
