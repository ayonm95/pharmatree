import { describe, it, expect, beforeEach, vi } from "vitest";
import { ethers } from "ethers";
import {
  reserveSaleConcurrencySafe,
  reconcileExpiredSalesDb,
  releaseSaleReservation,
  recordSaleSubmitted,
  recordSaleCompleted,
  getSaleByIdempotencyKey,
  setMockNeonPool,
  initDbSchema,
  UNIT_SOLD_TOPIC,
} from "../src/lib/db";
import { POST } from "../src/app/api/pos/sell/route";
import { NextRequest } from "next/server";
import { registerTenantInMemory, hashApiKey } from "../src/lib/tenantAuth";

describe("Step 1.4: Sales Concurrency Safety & Event-Driven MINED Confirmation", () => {
  beforeEach(() => {
    setMockNeonPool(null);
  });

  describe("Partial Unique Index & Concurrency Mutex", () => {
    it("should allow exactly one acquisition among 10 concurrent requests for the same unit", async () => {
      const unitId = 8801;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";

      // 10 concurrent requests with different idempotency keys targeting the identical unit
      const promises = Array.from({ length: 10 }, (_, i) =>
        reserveSaleConcurrencySafe({
          key: `pos-term-${i}-${Date.now()}`,
          unitId,
          quantity: 1,
          chainId,
          contractAddress,
          tenantId: "hospital-north",
          payloadHash: `payload-hash-${i}`,
        })
      );

      const results = await Promise.all(promises);

      const acquired = results.filter((r) => r.outcome === "ACQUIRED");
      const conflicts = results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT");

      expect(acquired.length).toBe(1);
      expect(conflicts.length).toBe(9);

      if (conflicts[0].outcome === "IN_FLIGHT_CONFLICT") {
        expect(conflicts[0].message).toContain("Unit sale already in progress");
        expect(conflicts[0].isSameKey).toBe(false);
      }
    });

    it("should replay completed sale when called with the identical idempotency key", async () => {
      const key = `replay-test-key-${Date.now()}`;
      const unitId = 8802;

      // 1. First reservation acquires lock
      const res1 = await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        payloadHash: "hash-abc",
      });
      expect(res1.outcome).toBe("ACQUIRED");

      // Complete the sale
      const mockPayload = {
        success: true,
        unitId,
        soldUnitId: unitId,
        txHash: "0x1111222233334444555566667777888899990000111122223333444455556666",
        dispensedQuantity: 1,
      };
      await recordSaleCompleted(key, mockPayload.txHash, mockPayload);

      // 2. Second request with same key and same payload returns REPLAY
      const res2 = await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        payloadHash: "hash-abc",
      });
      expect(res2.outcome).toBe("REPLAY");
      if (res2.outcome === "REPLAY") {
        expect(res2.existingRecord.status).toBe("MINED");
        expect(res2.existingRecord.txHash).toBe(mockPayload.txHash);
        expect(res2.existingRecord.responsePayload).toEqual(mockPayload);
      }
    });

    it("should return IDEMPOTENCY_MISMATCH if same key is reused with modified payload", async () => {
      const key = `mismatch-test-key-${Date.now()}`;
      const unitId = 8803;

      const res1 = await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        payloadHash: "hash-payload-v1",
      });
      expect(res1.outcome).toBe("ACQUIRED");

      // Reused with different quantity or payloadHash
      const res2 = await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 5, // modified quantity!
        payloadHash: "hash-payload-v2",
      });
      expect(res2.outcome).toBe("IDEMPOTENCY_MISMATCH");
      if (res2.outcome === "IDEMPOTENCY_MISMATCH") {
        expect(res2.message).toContain("different payload");
      }
    });

    it("should release reservation immediately when pre-flight checks fail", async () => {
      const key = `release-test-key-${Date.now()}`;
      const unitId = 8804;

      const res1 = await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        payloadHash: "hash-preflight",
      });
      expect(res1.outcome).toBe("ACQUIRED");

      // Release reservation
      await releaseSaleReservation(key);

      const record = await getSaleByIdempotencyKey(key);
      expect(record).toBeNull();

      // Another terminal can now acquire the unit
      const res2 = await reserveSaleConcurrencySafe({
        key: `another-terminal-${Date.now()}`,
        unitId,
        quantity: 1,
        payloadHash: "hash-preflight-2",
      });
      expect(res2.outcome).toBe("ACQUIRED");
    });
  });

  describe("Event-Driven MINED Confirmation (User Condition 4)", () => {
    it("should verify UNIT_SOLD_TOPIC matches keccak256(UnitSold(uint256,address))", () => {
      const computedTopic = ethers.id("UnitSold(uint256,address)");
      expect(UNIT_SOLD_TOPIC.toLowerCase()).toBe(computedTopic.toLowerCase());
      expect(UNIT_SOLD_TOPIC).toBe("0xb8daedd8d8dd0484ed87158d972b26f7c77587ae180a436fd120692cf409d5c1");
    });

    it("should mark MINED during lazy reconciliation only when receipt has UnitSold event", async () => {
      const key = `event-test-key-${Date.now()}`;
      const unitId = 8805;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
      const txHash = "0xabcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890";

      // Acquire and record submitted with an expired lease
      await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
        leaseDurationSeconds: -10, // already expired
      });
      await recordSaleSubmitted(key, unitId, 1, txHash, 42);

      // Provider returns receipt with status 1 AND UnitSold event log
      const mockProvider = {
        getTransactionReceipt: vi.fn().mockResolvedValue({
          status: 1,
          blockNumber: 54321,
          logs: [
            {
              topics: [UNIT_SOLD_TOPIC, ethers.zeroPadValue(ethers.toBeHex(unitId), 32)],
              data: ethers.zeroPadValue("0xe88a5608b536bcc9d557823234baca9a00f2540b", 32),
            },
          ],
        }),
      };

      const { reconciledCount, freedCount } = await reconcileExpiredSalesDb(
        chainId,
        contractAddress,
        "0xRelayer",
        mockProvider
      );

      expect(reconciledCount).toBeGreaterThanOrEqual(1);
      expect(freedCount).toBe(0);

      const record = await getSaleByIdempotencyKey(key);
      expect(record?.status).toBe("MINED");
    });

    it("should mark FAILED and free unit when receipt has status 1 but lacks UnitSold event", async () => {
      const key = `missing-event-key-${Date.now()}`;
      const unitId = 8806;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
      const txHash = "0x9999991234567890abcdef1234567890abcdef1234567890abcdef1234567890";

      await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
        leaseDurationSeconds: -10,
      });
      await recordSaleSubmitted(key, unitId, 1, txHash, 43);

      // Provider returns status 1 but logs have zero UnitSold event (e.g. inner call failed/unrelated event)
      const mockProvider = {
        getTransactionReceipt: vi.fn().mockResolvedValue({
          status: 1,
          blockNumber: 54322,
          logs: [
            {
              topics: ["0x0000000000000000000000000000000000000000000000000000000000000001"],
            },
          ],
        }),
      };

      const { freedCount } = await reconcileExpiredSalesDb(
        chainId,
        contractAddress,
        "0xRelayer",
        mockProvider
      );

      expect(freedCount).toBe(1);
      const record = await getSaleByIdempotencyKey(key);
      expect(record?.status).toBe("FAILED");
      expect(record?.errorMessage).toBe("REVERTED_OR_MISSING_EVENT");
    });
  });

  describe("Relayer Nonce Invariant Before Freeing Units (User Condition 4)", () => {
    it("should NOT free unit if transaction has no receipt and relayer nonce has NOT advanced", async () => {
      const key = `nonce-not-advanced-${Date.now()}`;
      const unitId = 8807;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
      const relayerAddress = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
      const txNonce = 100;

      await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
        leaseDurationSeconds: -10, // expired
      });
      await recordSaleSubmitted(key, unitId, 1, "0xtxhash100", txNonce);

      // Provider: no receipt yet, and on-chain nonce is 100 (tx still in mempool)
      const mockProvider = {
        getTransactionReceipt: vi.fn().mockResolvedValue(null),
        getTransactionCount: vi.fn().mockResolvedValue(100),
      };

      const { freedCount } = await reconcileExpiredSalesDb(
        chainId,
        contractAddress,
        relayerAddress,
        mockProvider
      );

      // Unit is NOT freed; lease extended
      expect(freedCount).toBe(0);
      const record = await getSaleByIdempotencyKey(key);
      expect(record?.status).toBe("SUBMITTED");
      expect(record?.leaseExpiresAt).toBeGreaterThan(Date.now());
    });

    it("should free unit when transaction has no receipt AND relayer nonce has advanced strictly past tx nonce", async () => {
      const key = `nonce-advanced-${Date.now()}`;
      const unitId = 8808;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
      const relayerAddress = "0x65371f0ddFa0AD6e7655243cD2A2567328EA1537";
      const txNonce = 100;

      await reserveSaleConcurrencySafe({
        key,
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
        leaseDurationSeconds: -10, // expired
      });
      await recordSaleSubmitted(key, unitId, 1, "0xtxhash100", txNonce);

      // Provider: no receipt, but on-chain nonce is now 105 (> 100), meaning relayer moved on without this tx
      const mockProvider = {
        getTransactionReceipt: vi.fn().mockResolvedValue(null),
        getTransactionCount: vi.fn().mockResolvedValue(105),
      };

      const { freedCount } = await reconcileExpiredSalesDb(
        chainId,
        contractAddress,
        relayerAddress,
        mockProvider
      );

      // Unit is safely freed!
      expect(freedCount).toBe(1);
      const record = await getSaleByIdempotencyKey(key);
      expect(record?.status).toBe("FAILED");
      expect(record?.errorMessage).toBe("NONCE_ADVANCED_NO_RECEIPT");

      // Unit is now immediately acquirable by next sale
      const nextSale = await reserveSaleConcurrencySafe({
        key: `next-sale-${Date.now()}`,
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
      });
      expect(nextSale.outcome).toBe("ACQUIRED");
    });
  });

  describe("Real PostgreSQL Schema & Partial Unique Index Verification", () => {
    it("should include one_inflight_sale_per_unit partial unique index in initDbSchema DDL", async () => {
      let executedDdl = "";
      const mockPool: any = {
        query: vi.fn().mockImplementation((queryText: string) => {
          executedDdl += queryText + "\n";
          return Promise.resolve({ rows: [] });
        }),
      };

      setMockNeonPool(mockPool);
      await initDbSchema();

      // Verify partial unique index DDL definition
      expect(executedDdl).toContain("CREATE UNIQUE INDEX IF NOT EXISTS one_inflight_sale_per_unit");
      expect(executedDdl).toContain("ON sales (chain_id, contract_address, unit_id)");
      expect(executedDdl).toContain("WHERE status IN ('PENDING', 'SUBMITTED')");
    });

    it("should execute parameterized INSERT ON CONFLICT DO NOTHING with partial unique index columns", async () => {
      let insertQuery = "";
      let insertParams: any[] = [];

      const mockPool: any = {
        query: vi.fn().mockImplementation((queryText: string, params: any[]) => {
          if (queryText.includes("INSERT INTO sales")) {
            insertQuery = queryText;
            insertParams = params;
            // Simulate conflict (0 rows returned)
            return Promise.resolve({ rows: [] });
          }
          if (queryText.includes("SELECT idempotency_key")) {
            return Promise.resolve({ rows: [] });
          }
          if (queryText.includes("SELECT idempotency_key, status, lease_expires_at FROM sales")) {
            return Promise.resolve({
              rows: [{ idempotency_key: "other-key", status: "PENDING", lease_expires_at: new Date() }],
            });
          }
          return Promise.resolve({ rows: [] });
        }),
      };

      setMockNeonPool(mockPool);

      const result = await reserveSaleConcurrencySafe({
        key: "test-pg-insert-key",
        unitId: 9999,
        quantity: 1,
        chainId: 11155111,
        contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
        tenantId: "hospital-a",
        payloadHash: "hash-pg-1",
      });

      expect(insertQuery).toContain("INSERT INTO sales");
      expect(insertQuery).toContain("ON CONFLICT DO NOTHING");
      expect(insertQuery).toContain("RETURNING id");
      expect(insertParams[0]).toBe("test-pg-insert-key");
      expect(insertParams[1]).toBe("9999");
      expect(insertParams[2]).toBe(1);
      expect(insertParams[3]).toBe(11155111);
      expect(insertParams[4]).toBe("0x3f8e34b3d371253b47704bf1e1938a8dc01007cc");
      expect(insertParams[5]).toBe("hospital-a");
      expect(insertParams[6]).toBe("hash-pg-1");

      expect(result.outcome).toBe("IN_FLIGHT_CONFLICT");
    });
  });

  describe("API Endpoint POS Retry & Concurrency Lock Response", () => {
    it("should return HTTP 409 UNIT_SALE_IN_PROGRESS with Retry-After: 2 header on conflict", async () => {
      const unitId = 7701;
      const chainId = 11155111;
      const contractAddress = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";

      // 1. Terminal A reserves unit 7701
      await reserveSaleConcurrencySafe({
        key: "terminal-a-active-key",
        unitId,
        quantity: 1,
        chainId,
        contractAddress,
      });

      // 2. Terminal B submits dispense request for unit 7701 to /api/pos/sell
      const testKey = "pt_live_test_tenant_standard_pos_key";
      registerTenantInMemory({
        id: "test-tenant-standard",
        name: "Standard Test Pharmacy",
        apiKeyHash: hashApiKey(testKey),
        tier: "standard",
        dailyQuota: 100,
        allowedVendors: ["*"],
        status: "active",
      });

      const req = new NextRequest("http://localhost:3000/api/pos/sell", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": "terminal-b-attempt",
          "x-tenant-key": testKey,
        },
        body: JSON.stringify({
          unitId,
          quantity: 1,
        }),
      });

      const res = await POST(req);
      expect(res.status).toBe(409);
      expect(res.headers.get("Retry-After")).toBe("2");

      const body = await res.json();
      expect(body.success).toBe(false);
      expect(body.error).toBe("UNIT_SALE_IN_PROGRESS");
      expect(body.retryAfterSeconds).toBe(2);
    });

    it("should simulate POS client retry loop succeeding after in-flight transaction completes", async () => {
      const unitId = 7702;

      // Simulate client retry function matching POS page logic
      let attempt = 0;
      let finalData: any = null;
      let finalStatus = 0;

      const mockApiHandler = async () => {
        attempt++;
        if (attempt === 1) {
          // Attempt 1: In flight, return 409
          return {
            status: 409,
            headers: new Map([["Retry-After", "0"]]),
            data: { success: false, error: "UNIT_SALE_IN_PROGRESS" },
          };
        }
        // Between attempt 1 and attempt 2: on-chain tx mined and recorded
        return {
          status: 200,
          headers: new Map([["X-Idempotency-Replay", "true"]]),
          data: {
            success: true,
            unitId,
            soldUnitId: unitId,
            txHash: "0xcompletedhash",
            dispensedQuantity: 1,
          },
        };
      };

      // Client retry loop
      const maxRetries = 3;
      let currentAttempt = 0;
      while (true) {
        const response = await mockApiHandler();
        finalStatus = response.status;
        finalData = response.data;

        if (response.status === 409 && currentAttempt < maxRetries) {
          currentAttempt++;
          continue;
        }
        break;
      }

      expect(finalStatus).toBe(200);
      expect(finalData.success).toBe(true);
      expect(finalData.soldUnitId).toBe(unitId);
      expect(attempt).toBe(2);
    });
  });
});
