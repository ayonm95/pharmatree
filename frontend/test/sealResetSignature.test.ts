import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { ethers } from "ethers";
import {
  verifyUnitSeal,
  registerUnitSeal,
} from "../src/lib/sealVerifier";
import { resetInMemoryResetNonces, resetInMemorySealAttempts } from "../src/lib/db";
import { POST as sealResetPost } from "../src/app/api/pos/seal/reset/route";

const CONTRACT_A = "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc";
const CONTRACT_B = "0x1111111111111111111111111111111111111111";
const CHAIN_ID = 11155111;

// Mock readonlyProvider with contract calls for EIP-712 role verification
const mfrWallet = ethers.Wallet.createRandom();
const nonMfrWallet = ethers.Wallet.createRandom();

vi.mock("@/lib/rpc", () => {
  return {
    readonlyProvider: {
      call: vi.fn(),
      getBlockNumber: vi.fn().mockResolvedValue(1000000),
    },
  };
});

// Mock getPharmaTreeContract to simulate on-chain RBAC
vi.mock("@/lib/pharmaTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pharmaTree")>();
  return {
    ...actual,
    getPharmaTreeContract: (target: string, runner?: any) => {
      return {
        target,
        runner,
        hasRole: (role: string, account: string) => {
          if (
            String(target).toLowerCase() === CONTRACT_A.toLowerCase() &&
            String(account).toLowerCase() === mfrWallet.address.toLowerCase()
          ) {
            return Promise.resolve(true);
          }
          return Promise.resolve(false);
        },
        getUnitDetails: () => {
          return Promise.resolve({
            manufacturer: mfrWallet.address,
            status: 0,
          });
        },
        admin: () => {
          return Promise.resolve(mfrWallet.address);
        },
      } as unknown as ethers.Contract;
    },
  };
});

describe("Step 1.7: Remove Downgrade Paths & Bind Reset Signatures", () => {
  const origEnv = process.env.NODE_ENV;
  const origSandbox = process.env.DEMO_SANDBOX_ENABLED;
  const origContract = process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT;
  const origChainId = process.env.NEXT_PUBLIC_CHAIN_ID;

  beforeEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = "test";
    process.env.DEMO_SANDBOX_ENABLED = "false";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = CONTRACT_A;
    process.env.NEXT_PUBLIC_CHAIN_ID = String(CHAIN_ID);
    resetInMemoryResetNonces();
    resetInMemorySealAttempts();
  });

  afterEach(() => {
    (process.env as Record<string, string | undefined>).NODE_ENV = origEnv;
    if (origSandbox) process.env.DEMO_SANDBOX_ENABLED = origSandbox;
    else delete process.env.DEMO_SANDBOX_ENABLED;
    if (origContract) process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = origContract;
    if (origChainId) process.env.NEXT_PUBLIC_CHAIN_ID = origChainId;
    resetInMemoryResetNonces();
    resetInMemorySealAttempts();
  });

  describe("Seal Verifier Downgrade Elimination", () => {
    it("should reject v1: verifier for non-demo unit (unit #105) even with correct secret", async () => {
      const nonDemoUnit = "105";
      const secret = "CROCKFORD123";

      // Register v1: verifier
      await registerUnitSeal(nonDemoUnit, secret, 1, "v1");

      const result = await verifyUnitSeal({
        unitId: nonDemoUnit,
        secret,
        manufacturerAddress: mfrWallet.address,
      });

      expect(result.valid).toBe(false);
      expect(result.state).toBe("invalid");
      expect(result.message).toContain("Legacy v1: verifier rejected");
    });

    it("should allow v1: verifier for demo unit (#1) when DEMO_SANDBOX_ENABLED is true", async () => {
      process.env.DEMO_SANDBOX_ENABLED = "true";
      const demoUnit = "1";
      const secret = "DEMOSECRET12";

      await registerUnitSeal(demoUnit, secret, 1, "v1");

      const result = await verifyUnitSeal({
        unitId: demoUnit,
        secret,
        manufacturerAddress: mfrWallet.address,
      });

      expect(result.valid).toBe(true);
      expect(result.state).toBe("verified");
    });

    it("should verify v2: domain-separated verifier for non-demo units", async () => {
      const nonDemoUnit = "106";
      const secret = "DOMAINV2SEC1";

      await registerUnitSeal(nonDemoUnit, secret, 1, "v2", {
        chainId: CHAIN_ID,
        contractAddress: CONTRACT_A,
        serialHash: "0x1234567890abcdef",
      });

      const result = await verifyUnitSeal({
        unitId: nonDemoUnit,
        secret,
        manufacturerAddress: mfrWallet.address,
        chainId: CHAIN_ID,
        contractAddress: CONTRACT_A,
        serialHash: "0x1234567890abcdef",
      });

      expect(result.valid).toBe(true);
      expect(result.state).toBe("verified");
    });
  });

  describe("EIP-712 Typed Data Reset Seal Signatures", () => {
    const domainA = {
      name: "PharmaTree",
      version: "2",
      chainId: CHAIN_ID,
      verifyingContract: CONTRACT_A,
    };

    const types = {
      ResetSeal: [
        { name: "unitId", type: "uint256" },
        { name: "nonce", type: "bytes32" },
        { name: "deadline", type: "uint256" },
      ],
    };

    it("should successfully reset lockout with valid EIP-712 signature from authorized manufacturer", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300; // 5 min in future

      const value = { unitId, nonce, deadline };
      const signature = await mfrWallet.signTypedData(domainA, types, value);

      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({
          unitId,
          callerAddress: mfrWallet.address,
          signature,
          nonce,
          deadline,
          contractAddress: CONTRACT_A,
          chainId: CHAIN_ID,
        }),
      });

      const res = await sealResetPost(req);
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.success).toBe(true);
    });

    it("should reject replayed nonce with HTTP 409", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300;

      const value = { unitId, nonce, deadline };
      const signature = await mfrWallet.signTypedData(domainA, types, value);

      const makeReq = () =>
        new NextRequest("http://localhost:3000/api/pos/seal/reset", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
          body: JSON.stringify({
            unitId,
            callerAddress: mfrWallet.address,
            signature,
            nonce,
            deadline,
            contractAddress: CONTRACT_A,
            chainId: CHAIN_ID,
          }),
        });

      // First request: succeeds
      const res1 = await sealResetPost(makeReq());
      expect(res1.status).toBe(200);

      // Second request with same nonce: 409 Conflict
      const res2 = await sealResetPost(makeReq());
      expect(res2.status).toBe(409);
      const data2 = await res2.json();
      expect(data2.error).toBe("NONCE_ALREADY_USED");
    });

    it("should fail verification when signature created for Contract A is submitted to Contract B", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300;

      // Signed for CONTRACT_A
      const value = { unitId, nonce, deadline };
      const signature = await mfrWallet.signTypedData(domainA, types, value);

      // Sent to CONTRACT_B
      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({
          unitId,
          callerAddress: mfrWallet.address,
          signature,
          nonce,
          deadline,
          contractAddress: CONTRACT_B,
          chainId: CHAIN_ID,
        }),
      });

      const res = await sealResetPost(req);
      // Because domain verifyingContract is CONTRACT_B, recovering typed data yields a completely different address
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toBe("SIGNER_MISMATCH");
    });

    it("should reject signatures without EIP-712 domain (plain personal_sign)", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300;

      // Plain message signature without typed data domain
      const plainSig = await mfrWallet.signMessage(`Reset unit ${unitId}`);

      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({
          unitId,
          callerAddress: mfrWallet.address,
          signature: plainSig,
          nonce,
          deadline,
          contractAddress: CONTRACT_A,
          chainId: CHAIN_ID,
        }),
      });

      const res = await sealResetPost(req);
      // Plain signature fails typed data verification
      expect([400, 403]).toContain(res.status);
      const data = await res.json();
      expect(["INVALID_SIGNATURE", "SIGNER_MISMATCH"]).toContain(data.error);
    });

    it("should reject signatures with expired deadline with HTTP 401", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const pastDeadline = Math.floor(Date.now() / 1000) - 60; // 1 min in past

      const value = { unitId, nonce, deadline: pastDeadline };
      const signature = await mfrWallet.signTypedData(domainA, types, value);

      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({
          unitId,
          callerAddress: mfrWallet.address,
          signature,
          nonce,
          deadline: pastDeadline,
          contractAddress: CONTRACT_A,
          chainId: CHAIN_ID,
        }),
      });

      const res = await sealResetPost(req);
      expect(res.status).toBe(401);
      const data = await res.json();
      expect(data.error).toBe("EXPIRED_SIGNATURE");
    });

    it("should reject unauthorized signer lacking MANUFACTURER_ROLE with HTTP 403", async () => {
      const unitId = 105;
      const nonce = ethers.hexlify(ethers.randomBytes(32));
      const deadline = Math.floor(Date.now() / 1000) + 300;

      const value = { unitId, nonce, deadline };
      const signature = await nonMfrWallet.signTypedData(domainA, types, value);

      const req = new NextRequest("http://localhost:3000/api/pos/seal/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-vercel-forwarded-for": "198.51.100.1" },
        body: JSON.stringify({
          unitId,
          callerAddress: nonMfrWallet.address,
          signature,
          nonce,
          deadline,
          contractAddress: CONTRACT_A,
          chainId: CHAIN_ID,
        }),
      });

      const res = await sealResetPost(req);
      expect(res.status).toBe(403);
      const data = await res.json();
      expect(data.error).toBe("UNAUTHORIZED");
    });
  });
});
