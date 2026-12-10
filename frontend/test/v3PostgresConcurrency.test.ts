/**
 * Milestone M2: PharmaTree v3 Postgres Concurrency, Partial Unique Index,
 * Canonical Row Locking, Idempotency & Signer Vault Test Suite.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from "vitest";
import { Pool as PgPool } from "pg";
import { ethers } from "ethers";
import fs from "fs";
import path from "path";
import {
  setMockV3Pool,
  DurableStoreUnavailable,
  computePayloadHash,
  createOperationOrReplay,
  markOperationMined,
  markOperationFailed,
  reserveBoxAddUnits,
  rollbackBoxAddUnits,
  reserveShipBox,
  reserveReceiveBox,
  reserveSellUnit,
  withRelayerLock,
  getV3Unit,
  getPartnerReceivePolicy,
} from "../src/lib/v3/db";
import {
  encryptSignerPrivateKey,
  decryptSignerPrivateKey,
  registerPosSigner,
  revokePosSigner,
  signReceiveBoxWithVault,
  signForwardRequestWithVault,
  RECEIVE_BOX_EIP712_TYPES,
  FORWARD_REQUEST_EIP712_TYPES,
  SignerVaultError,
} from "../src/lib/v3/signerVault";
import { runMigrations } from "../../database/migrate";

const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
const hasRealDb = Boolean(databaseUrl);

export function assertSafeTestDatabase(dbUrl: string | undefined): void {
  if (!dbUrl || dbUrl.trim() === "") {
    throw new Error("[SECURITY GUARD] Refusing to run tests: DATABASE_URL is missing or empty.");
  }
  if (
    process.env.NODE_ENV === "production" ||
    process.env.VERCEL_ENV === "production" ||
    process.env.APP_ENV === "production"
  ) {
    throw new Error("[SECURITY GUARD] Refusing to run database mutation tests in production.");
  }
  const parsed = new URL(dbUrl);
  const hostname = parsed.hostname.toLowerCase();
  const cleanHost = hostname.replace(/^\[|\]$/g, "");
  const cloudKeywords = ["neon.tech", "aws", "rds", "supabase", "elephantsql", "render.com", "fly.dev"];
  if (cloudKeywords.some((kw) => hostname.includes(kw))) {
    throw new Error(`[SECURITY GUARD] Refusing cloud database: ${hostname}`);
  }
  const allowedHosts = ["localhost", "127.0.0.1", "::1", "postgres", "0.0.0.0"];
  if (!allowedHosts.includes(hostname) && !allowedHosts.includes(cleanHost)) {
    throw new Error(`[SECURITY GUARD] Host '${hostname}' is not an allowed local test host.`);
  }
  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName.includes("test")) {
    throw new Error(`[SECURITY GUARD] Database name '${dbName}' must contain 'test'.`);
  }
}

describe("Milestone M2: PharmaTree v3 Postgres Concurrency & Signer Vault", () => {
  const chainId = 31337;
  const contractAddress = "0x1111111111111111111111111111111111111111";
  const forwarderAddress = "0x2222222222222222222222222222222222222222";
  const testEncKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

  describe("Fail-Closed Store Unavailability (Runs in All Environments)", () => {
    let origEncKey: string | undefined;

    beforeEach(() => {
      origEncKey = process.env.SIGNER_ENCRYPTION_KEY;
      setMockV3Pool(null);
    });

    afterEach(() => {
      setMockV3Pool(undefined);
      if (origEncKey !== undefined) process.env.SIGNER_ENCRYPTION_KEY = origEncKey;
      else delete process.env.SIGNER_ENCRYPTION_KEY;
    });

    it("throws DurableStoreUnavailable when pool is null across v3 db operations", async () => {
      await expect(
        createOperationOrReplay({
          idempotencyKey: "null-pool-op",
          chainId,
          contractAddress,
          tenantId: "t1",
          opType: "SEAL",
          targetId: "100",
          payloadHash: "abc",
        })
      ).rejects.toThrow(DurableStoreUnavailable);

      await expect(
        reserveBoxAddUnits({
          idempotencyKey: "null-pool-add",
          chainId,
          contractAddress,
          tenantId: "t1",
          boxId: "100",
          unitHashes: [ethers.keccak256(ethers.toUtf8Bytes("u1"))],
          payloadHash: "abc",
        })
      ).rejects.toThrow(DurableStoreUnavailable);

      await expect(
        reserveShipBox({
          idempotencyKey: "null-pool-ship",
          chainId,
          contractAddress,
          tenantId: "t1",
          boxId: "100",
          payloadHash: "abc",
        })
      ).rejects.toThrow(DurableStoreUnavailable);

      await expect(
        reserveSellUnit({
          idempotencyKey: "null-pool-sell",
          chainId,
          contractAddress,
          tenantId: "t1",
          unitHash: ethers.keccak256(ethers.toUtf8Bytes("u1")),
          payloadHash: "abc",
        })
      ).rejects.toThrow(DurableStoreUnavailable);

      await expect(withRelayerLock(async () => "ok")).rejects.toThrow(DurableStoreUnavailable);
      await expect(getV3Unit(chainId, contractAddress, ethers.ZeroHash)).rejects.toThrow(
        DurableStoreUnavailable
      );
      await expect(getPartnerReceivePolicy("t1", contractAddress)).rejects.toThrow(
        DurableStoreUnavailable
      );
    });

    it("throws DurableStoreUnavailable when Postgres endpoint is unreachable", async () => {
      const unreachablePool = new PgPool({
        connectionString: "postgresql://postgres:testpassword@127.0.0.1:5439/nonexistent",
        connectionTimeoutMillis: 300,
      });
      setMockV3Pool(unreachablePool);

      try {
        await expect(
          reserveReceiveBox({
            idempotencyKey: "unreachable-rcv",
            chainId,
            contractAddress,
            tenantId: "t1",
            boxId: "100",
            payloadHash: "abc",
          })
        ).rejects.toThrow(DurableStoreUnavailable);
      } finally {
        await unreachablePool.end().catch(() => {});
      }
    });
  });

  describe("Signer Vault AES-256-GCM Envelope & EIP-712 Signing", () => {
    it("fails closed when SIGNER_ENCRYPTION_KEY is missing or malformed", () => {
      const wallet = ethers.Wallet.createRandom();
      const orig = process.env.SIGNER_ENCRYPTION_KEY;
      try {
        delete process.env.SIGNER_ENCRYPTION_KEY;
        expect(() =>
          encryptSignerPrivateKey(wallet.privateKey, "tenant-a", wallet.address)
        ).toThrow(SignerVaultError);

        process.env.SIGNER_ENCRYPTION_KEY = "too-short";
        expect(() =>
          encryptSignerPrivateKey(wallet.privateKey, "tenant-a", wallet.address)
        ).toThrow(SignerVaultError);
      } finally {
        if (orig !== undefined) process.env.SIGNER_ENCRYPTION_KEY = orig;
        else delete process.env.SIGNER_ENCRYPTION_KEY;
      }
    });

    it("encrypts and decrypts with AAD binding and rejects tampering or cross-tenant transplant", () => {
      const wallet = ethers.Wallet.createRandom();
      const envelope = encryptSignerPrivateKey(
        wallet.privateKey,
        "tenant-a",
        wallet.address,
        testEncKey
      );
      expect(envelope.startsWith("v1:")).toBe(true);
      expect(envelope).not.toContain(wallet.privateKey.slice(2));

      const recovered = decryptSignerPrivateKey(
        envelope,
        "tenant-a",
        wallet.address,
        testEncKey
      );
      expect(recovered.toLowerCase()).toBe(wallet.privateKey.toLowerCase());

      // Cross-tenant transplant fails GCM AAD auth
      expect(() =>
        decryptSignerPrivateKey(envelope, "tenant-b", wallet.address, testEncKey)
      ).toThrow(SignerVaultError);

      // Tampered ciphertext fails GCM auth
      const parts = envelope.split(":");
      const flipped =
        parts[3].slice(0, -2) + (parts[3].slice(-2) === "ff" ? "00" : "ff");
      expect(() =>
        decryptSignerPrivateKey(
          `${parts[0]}:${parts[1]}:${parts[2]}:${flipped}`,
          "tenant-a",
          wallet.address,
          testEncKey
        )
      ).toThrow(SignerVaultError);
    });

    it("enforces daily limit, revocation, append-only audit log, and produces valid EIP-712 signatures", async () => {
      const wallet = ethers.Wallet.createRandom();
      const envelope = encryptSignerPrivateKey(
        wallet.privateKey,
        "tenant-vault",
        wallet.address,
        testEncKey
      );

      let signerStatus: "ACTIVE" | "REVOKED" = "ACTIVE";
      const auditRows: Array<{ outcome: string; opType: string; targetId: string }> = [];

      const mockClient = {
        query: async (sql: string, params: any[] = []) => {
          if (/FROM\s+v3_pos_signers/i.test(sql)) {
            return {
              rows: [
                {
                  tenant_id: "tenant-vault",
                  signer_address: wallet.address.toLowerCase(),
                  encrypted_private_key: envelope,
                  key_version: 1,
                  daily_limit: 2,
                  status: signerStatus,
                },
              ],
            };
          }
          if (/SELECT\s+COUNT\(\*\)::INTEGER\s+AS\s+cnt/i.test(sql) && /v3_signer_audit_log/i.test(sql)) {
            const signedCount = auditRows.filter((r) => r.outcome === "SIGNED").length;
            return { rows: [{ cnt: signedCount }] };
          }
          if (/INSERT\s+INTO\s+v3_signer_audit_log/i.test(sql)) {
            auditRows.push({
              opType: params[2],
              targetId: params[3],
              outcome: sql.includes("'SIGNED'")
                ? "SIGNED"
                : sql.includes("'DENIED_DAILY_LIMIT'")
                ? "DENIED_DAILY_LIMIT"
                : "DENIED_REVOKED",
            });
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      };
      const mockPool = { connect: async () => mockClient };

      const boxId = 987654321n;
      const exUnit = ethers.keccak256(ethers.toUtf8Bytes("EX-1"));
      const deadline = Math.floor(Date.now() / 1000) + 600;

      // 1. Sign ReceiveBox #1
      const sig1 = await signReceiveBoxWithVault(
        {
          tenantId: "tenant-vault",
          signerAddress: wallet.address,
          chainId,
          contractAddress,
          boxId,
          exceptionUnits: [exUnit],
          reason: "Damaged blister",
          nonce: 0n,
          deadline,
          encryptionKey: testEncKey,
        },
        mockPool
      );
      const recoveredRcv = ethers.verifyTypedData(
        { name: "PharmaTreeV3", version: "3", chainId, verifyingContract: contractAddress },
        RECEIVE_BOX_EIP712_TYPES,
        {
          boxId,
          exceptionUnitsHash: ethers.solidityPackedKeccak256(["bytes32"], [exUnit]),
          reasonHash: ethers.keccak256(ethers.toUtf8Bytes("Damaged blister")),
          nonce: 0n,
          deadline: BigInt(deadline),
        },
        sig1.signature
      );
      expect(recoveredRcv.toLowerCase()).toBe(wallet.address.toLowerCase());

      // 2. Sign ForwardRequest #2
      const calldata = "0x12345678";
      const sig2 = await signForwardRequestWithVault(
        {
          tenantId: "tenant-vault",
          signerAddress: wallet.address,
          chainId,
          forwarderAddress,
          opType: "SELL",
          targetId: exUnit,
          request: {
            from: wallet.address,
            to: contractAddress,
            value: 0n,
            gas: 300000n,
            nonce: 0n,
            deadline,
            data: calldata,
          },
          encryptionKey: testEncKey,
        },
        mockPool
      );
      const recoveredFwd = ethers.verifyTypedData(
        { name: "PharmaTreeForwarder", version: "1", chainId, verifyingContract: forwarderAddress },
        FORWARD_REQUEST_EIP712_TYPES,
        {
          from: wallet.address,
          to: contractAddress,
          value: 0n,
          gas: 300000n,
          nonce: 0n,
          deadline,
          data: calldata,
        },
        sig2.signature
      );
      expect(recoveredFwd.toLowerCase()).toBe(wallet.address.toLowerCase());

      // 3. 3rd signing exceeds daily limit (2)
      await expect(
        signReceiveBoxWithVault(
          {
            tenantId: "tenant-vault",
            signerAddress: wallet.address,
            chainId,
            contractAddress,
            boxId,
            exceptionUnits: [],
            reason: "",
            nonce: 1n,
            deadline,
            encryptionKey: testEncKey,
          },
          mockPool
        )
      ).rejects.toThrow(/daily limit/i);

      // 4. Revoked signer fails closed
      signerStatus = "REVOKED";
      await expect(
        signReceiveBoxWithVault(
          {
            tenantId: "tenant-vault",
            signerAddress: wallet.address,
            chainId,
            contractAddress,
            boxId,
            exceptionUnits: [],
            reason: "",
            nonce: 1n,
            deadline,
            encryptionKey: testEncKey,
          },
          mockPool
        )
      ).rejects.toThrow(/revoked/i);

      expect(auditRows.map((r) => r.outcome)).toEqual([
        "SIGNED",
        "SIGNED",
        "DENIED_DAILY_LIMIT",
        "DENIED_REVOKED",
      ]);
    });
  });

  const describeLiveDb = hasRealDb ? describe : describe.skip;
  describeLiveDb("Live PostgreSQL Concurrency, Canonical Locks & Partial Unique Index", () => {
    let livePool: PgPool;
    const liveContract = "0x3333333333333333333333333333333333333333";
    const mfr = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const pharmacy = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    async function seedTestBatchBoxUnits(suffix: string) {
      const batchId = Math.floor(Math.random() * 100000) + 1000;
      const boxId = `9900${batchId}`;
      const unit1 = ethers.keccak256(ethers.toUtf8Bytes(`unit-${suffix}-1-${batchId}`));
      const unit2 = ethers.keccak256(ethers.toUtf8Bytes(`unit-${suffix}-2-${batchId}`));

      await livePool.query(
        `INSERT INTO v3_batches (
           chain_id, contract_address, batch_id, gtin_hash, lot_hash, expiry,
           declared_count, manufacturer, status, recalled, registered_count,
           active_count, sold_count, quarantined_count, created_block
         ) VALUES ($1, $2, $3, $4, $5, $6, 10, $7, 'OPEN', FALSE, 2, 2, 0, 0, 1)
         ON CONFLICT DO NOTHING;`,
        [
          chainId,
          liveContract,
          batchId,
          ethers.keccak256(ethers.toUtf8Bytes("gtin")),
          ethers.keccak256(ethers.toUtf8Bytes("lot")),
          Math.floor(Date.now() / 1000) + 86400 * 365,
          mfr,
        ]
      );

      await livePool.query(
        `INSERT INTO v3_boxes (
           chain_id, contract_address, box_id, parent_box_id, batch_id,
           owner_address, status, member_count, receive_nonce, updated_block
         ) VALUES ($1, $2, $3, '0', $4, $5, 'OPEN', 0, 0, 1)
         ON CONFLICT DO NOTHING;`,
        [chainId, liveContract, boxId, batchId, mfr]
      );

      for (const uh of [unit1, unit2]) {
        await livePool.query(
          `INSERT INTO v3_units (
             chain_id, contract_address, unit_hash, batch_id, status,
             owner_address, box_id, updated_block
           ) VALUES ($1, $2, $3, $4, 'ACTIVE', $5, NULL, 1)
           ON CONFLICT DO NOTHING;`,
          [chainId, liveContract, uh, batchId, mfr]
        );
      }

      return { batchId, boxId, unit1, unit2 };
    }

    async function cleanupLiveContract() {
      await livePool.query(`DELETE FROM v3_operations WHERE chain_id = $1 AND LOWER(contract_address) = $2;`, [chainId, liveContract]);
      await livePool.query(`DELETE FROM v3_box_members WHERE chain_id = $1 AND LOWER(contract_address) = $2;`, [chainId, liveContract]);
      await livePool.query(`DELETE FROM v3_units WHERE chain_id = $1 AND LOWER(contract_address) = $2;`, [chainId, liveContract]);
      await livePool.query(`DELETE FROM v3_boxes WHERE chain_id = $1 AND LOWER(contract_address) = $2;`, [chainId, liveContract]);
      await livePool.query(`DELETE FROM v3_batches WHERE chain_id = $1 AND LOWER(contract_address) = $2;`, [chainId, liveContract]);
      await livePool.query(`DELETE FROM v3_pos_signers WHERE tenant_id = 'live-vault-tenant';`);
      await livePool.query(`DELETE FROM v3_signer_audit_log WHERE tenant_id = 'live-vault-tenant';`);
    }

    beforeAll(async () => {
      assertSafeTestDatabase(databaseUrl);
      livePool = new PgPool({ connectionString: databaseUrl });
      const migrationsDir = path.resolve(__dirname, "../../database/migrations");
      // Ensure 004 schema exists idempotently
      await runMigrations({ pool: livePool, migrationsDir });
      // Also verify 004_pharmatree_v3_schema.sql can be executed idempotently
      const sql004 = fs.readFileSync(path.join(migrationsDir, "004_pharmatree_v3_schema.sql"), "utf-8");
      await livePool.query(sql004);
      setMockV3Pool(livePool);
      await cleanupLiveContract();
    });

    afterAll(async () => {
      await cleanupLiveContract().catch(() => {});
      setMockV3Pool(undefined);
      await livePool.end().catch(() => {});
    });

    it("10 parallel reserveBoxAddUnits claims across different boxes for same unit: exactly 1 wins and 9 conflict", async () => {
      const { unit1 } = await seedTestBatchBoxUnits("add10");
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          reserveBoxAddUnits({
            idempotencyKey: `add10-${i}-${Date.now()}-${Math.random()}`,
            chainId,
            contractAddress: liveContract,
            tenantId: "t-live",
            boxId: `5500${i}`,
            unitHashes: [unit1],
            payloadHash: computePayloadHash({ box: `5500${i}`, unit1 }),
          })
        )
      );

      const acquired = results.filter((r) => r.outcome === "ACQUIRED");
      const conflicts = results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT");
      expect(acquired.length).toBe(1);
      expect(conflicts.length).toBe(9);

      const activeRows = await livePool.query(
        `SELECT COUNT(*)::INTEGER AS cnt FROM v3_box_members
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3 AND active = TRUE;`,
        [chainId, liveContract, unit1]
      );
      expect(activeRows.rows[0].cnt).toBe(1);

      // Rollback frees the pre-broadcast v3_box_members claim so another add can succeed
      const winner = acquired[0] as Extract<typeof acquired[number], { outcome: "ACQUIRED" }>;
      await rollbackBoxAddUnits({
        idempotencyKey: winner.operation.idempotencyKey,
        chainId,
        contractAddress: liveContract,
        errorMessage: "SIMULATION_REVERT",
      });

      const afterRollback = await reserveBoxAddUnits({
        idempotencyKey: `add10-retry-${Date.now()}`,
        chainId,
        contractAddress: liveContract,
        tenantId: "t-live",
        boxId: "55099",
        unitHashes: [unit1],
        payloadHash: computePayloadHash({ box: "55099", unit1 }),
      });
      expect(afterRollback.outcome).toBe("ACQUIRED");
    });

    it("2 parallel reserveReceiveBox claims on same box: 1 wins and 1 gets IN_FLIGHT_CONFLICT", async () => {
      const { boxId } = await seedTestBatchBoxUnits("rcv2");
      const results = await Promise.all([
        reserveReceiveBox({
          idempotencyKey: `rcv-1-${Date.now()}-${Math.random()}`,
          chainId,
          contractAddress: liveContract,
          tenantId: "t-live",
          boxId,
          payloadHash: computePayloadHash({ boxId }),
        }),
        reserveReceiveBox({
          idempotencyKey: `rcv-2-${Date.now()}-${Math.random()}`,
          chainId,
          contractAddress: liveContract,
          tenantId: "t-live",
          boxId,
          payloadHash: computePayloadHash({ boxId }),
        }),
      ]);

      expect(results.filter((r) => r.outcome === "ACQUIRED").length).toBe(1);
      expect(results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT").length).toBe(1);
    });

    it("reserveSellUnit vs reserveShipBox race on a unit inside a RECEIVED box: strictly serialized", async () => {
      const { batchId, boxId, unit1 } = await seedTestBatchBoxUnits("sell-ship");
      await livePool.query(
        `UPDATE v3_boxes SET status = 'RECEIVED', owner_address = $4, member_count = 1
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND box_id = $3;`,
        [chainId, liveContract, boxId, pharmacy]
      );
      await livePool.query(
        `UPDATE v3_units SET box_id = $4, owner_address = $5
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3;`,
        [chainId, liveContract, unit1, boxId, pharmacy]
      );
      await livePool.query(
        `INSERT INTO v3_box_members (chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash)
         VALUES ($1, $2, $3, $4, TRUE, 1, '0xseed')
         ON CONFLICT DO NOTHING;`,
        [chainId, liveContract, boxId, unit1]
      );

      const results = await Promise.all([
        reserveSellUnit({
          idempotencyKey: `race-sell-${Date.now()}-${Math.random()}`,
          chainId,
          contractAddress: liveContract,
          tenantId: "t-live",
          unitHash: unit1,
          payloadHash: computePayloadHash({ unit1, batchId }),
        }),
        reserveShipBox({
          idempotencyKey: `race-ship-${Date.now()}-${Math.random()}`,
          chainId,
          contractAddress: liveContract,
          tenantId: "t-live",
          boxId,
          payloadHash: computePayloadHash({ boxId }),
        }),
      ]);

      expect(results.filter((r) => r.outcome === "ACQUIRED").length).toBe(1);
      expect(results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT").length).toBe(1);
    });

    it("10 parallel reserveSellUnit locks on 1 unit: 1 wins and 9 conflict + idempotency replay/mismatch", async () => {
      const { unit2 } = await seedTestBatchBoxUnits("double-sell");
      const keys = Array.from({ length: 10 }, (_, i) => `sell10-${i}-${Date.now()}-${Math.random()}`);
      const payloadHash = computePayloadHash({ unitHash: unit2 });

      const results = await Promise.all(
        keys.map((k) =>
          reserveSellUnit({
            idempotencyKey: k,
            chainId,
            contractAddress: liveContract,
            tenantId: "t-live",
            unitHash: unit2,
            payloadHash,
          })
        )
      );

      const winners = results.filter((r) => r.outcome === "ACQUIRED");
      expect(winners.length).toBe(1);
      expect(results.filter((r) => r.outcome === "IN_FLIGHT_CONFLICT").length).toBe(9);

      const winnerKey = (winners[0] as Extract<typeof winners[number], { outcome: "ACQUIRED" }>)
        .operation.idempotencyKey;

      // Mark MINED -> identical key replays, mismatched payload returns IDEMPOTENCY_MISMATCH
      await markOperationMined(winnerKey, "0xdeadbeef", { sold: true });
      const replay = await reserveSellUnit({
        idempotencyKey: winnerKey,
        chainId,
        contractAddress: liveContract,
        tenantId: "t-live",
        unitHash: unit2,
        payloadHash,
      });
      expect(replay.outcome).toBe("REPLAY");

      const mismatch = await reserveSellUnit({
        idempotencyKey: winnerKey,
        chainId,
        contractAddress: liveContract,
        tenantId: "t-live",
        unitHash: unit2,
        payloadHash: computePayloadHash({ unitHash: "different" }),
      });
      expect(mismatch.outcome).toBe("IDEMPOTENCY_MISMATCH");

      // Mark FAILED on a new key and verify retry succeeds
      const retryKey = `retry-op-${Date.now()}`;
      await createOperationOrReplay({
        idempotencyKey: retryKey,
        chainId,
        contractAddress: liveContract,
        tenantId: "t-live",
        opType: "SEAL",
        targetId: "8888",
        payloadHash: "p1",
      });
      await markOperationFailed(retryKey, "PRE_BROADCAST_ERR");
      const retried = await createOperationOrReplay({
        idempotencyKey: retryKey,
        chainId,
        contractAddress: liveContract,
        tenantId: "t-live",
        opType: "SEAL",
        targetId: "8888",
        payloadHash: "p1",
      });
      expect(retried.outcome).toBe("ACQUIRED");
    });

    it("Mutation test: direct competing v3_box_members active-row insert fails when idx_v3_one_active_box_per_unit is dropped, succeeds in blocking when restored", async () => {
      assertSafeTestDatabase(databaseUrl);
      const targetUnit = ethers.keccak256(ethers.toUtf8Bytes(`mut-unit-${Date.now()}`));

      // 1. With partial unique index present, 2nd active insert fails with 23505
      await livePool.query(
        `INSERT INTO v3_box_members (chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash)
         VALUES ($1, $2, '1001', $3, TRUE, 10, '0xaa');`,
        [chainId, liveContract, targetUnit]
      );
      await expect(
        livePool.query(
          `INSERT INTO v3_box_members (chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash)
           VALUES ($1, $2, '1002', $3, TRUE, 10, '0xbb');`,
          [chainId, liveContract, targetUnit]
        )
      ).rejects.toMatchObject({ code: "23505" });

      // 2. Mutation: drop idx_v3_one_active_box_per_unit -> competing insert succeeds (invariant broken!)
      await livePool.query(`DROP INDEX IF EXISTS idx_v3_one_active_box_per_unit;`);
      await livePool.query(
        `INSERT INTO v3_box_members (chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash)
         VALUES ($1, $2, '1002', $3, TRUE, 10, '0xbb');`,
        [chainId, liveContract, targetUnit]
      );
      const brokenCount = await livePool.query(
        `SELECT COUNT(*)::INTEGER AS cnt FROM v3_box_members
         WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3 AND active = TRUE;`,
        [chainId, liveContract, targetUnit]
      );
      expect(brokenCount.rows[0].cnt).toBe(2);

      // 3. Clean duplicate and restore index
      await livePool.query(
        `DELETE FROM v3_box_members WHERE chain_id = $1 AND LOWER(contract_address) = $2 AND unit_hash = $3 AND box_id = '1002';`,
        [chainId, liveContract, targetUnit]
      );
      await livePool.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS idx_v3_one_active_box_per_unit
         ON v3_box_members (chain_id, contract_address, unit_hash)
         WHERE active = TRUE;`
      );

      // 4. Verify protection restored
      await expect(
        livePool.query(
          `INSERT INTO v3_box_members (chain_id, contract_address, box_id, unit_hash, active, added_block, added_tx_hash)
           VALUES ($1, $2, '1002', $3, TRUE, 10, '0xbb');`,
          [chainId, liveContract, targetUnit]
        )
      ).rejects.toMatchObject({ code: "23505" });
    });

    it("Live Postgres signerVault daily limit & append-only audit log", async () => {
      const wallet = ethers.Wallet.createRandom();
      const orig = process.env.SIGNER_ENCRYPTION_KEY;
      process.env.SIGNER_ENCRYPTION_KEY = testEncKey;
      try {
        await registerPosSigner({
          tenantId: "live-vault-tenant",
          signerAddress: wallet.address,
          privateKey: wallet.privateKey,
          dailyLimit: 1,
        });

        await signReceiveBoxWithVault({
          tenantId: "live-vault-tenant",
          signerAddress: wallet.address,
          chainId,
          contractAddress: liveContract,
          boxId: 123n,
          exceptionUnits: [],
          reason: "",
          nonce: 0n,
          deadline: Math.floor(Date.now() / 1000) + 300,
        });

        await expect(
          signReceiveBoxWithVault({
            tenantId: "live-vault-tenant",
            signerAddress: wallet.address,
            chainId,
            contractAddress: liveContract,
            boxId: 124n,
            exceptionUnits: [],
            reason: "",
            nonce: 0n,
            deadline: Math.floor(Date.now() / 1000) + 300,
          })
        ).rejects.toThrow(/daily limit/i);

        await revokePosSigner("live-vault-tenant", wallet.address);

        const logs = await livePool.query(
          `SELECT outcome FROM v3_signer_audit_log WHERE tenant_id = 'live-vault-tenant' ORDER BY id ASC;`
        );
        expect(logs.rows.map((r: any) => r.outcome)).toEqual(["SIGNED", "DENIED_DAILY_LIMIT"]);
      } finally {
        if (orig !== undefined) process.env.SIGNER_ENCRYPTION_KEY = orig;
        else delete process.env.SIGNER_ENCRYPTION_KEY;
      }
    });
  });
});
