import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import demoFixtures from "@/fixtures/demo-fixtures.json";
import sepoliaUnits from "@/fixtures/sepolia-units.json";
import { GET as getSealCodeRoute } from "@/app/api/demo/seal-code/route";
import { GET as getSandboxStatusRoute } from "@/app/api/demo/sandbox-status/route";
import { GET as getScanRoute } from "@/app/api/scan/route";
import { verifyCrockfordCode, computeSealVerifier } from "@/lib/sealVerifier";
import { isDemoSandboxUnit } from "@/lib/db";

const OLD_SEAL_CODES: Record<number, string> = {
  1: "P5NS8WJK6RAK",
  2: "NBHVG59Y348R",
  3: "63QRMM2XM7EB",
  4: "HNVWG278MFMQ",
  5: "JRWNQJ99JMME",
  6: "3YCNHXTV4950",
  7: "D5CB3SQGTCM7",
  8: "D3TCM0DS4KG7",
  9: "XBF837P8DF5V",
  10: "M71ZJVF2Y8VB",
};

const ROTATED_SEAL_CODES: Record<number, string> = {
  1: "98K01D85QXDB",
  2: "5GD66M8S537E",
  3: "D9692KEHX7FJ",
  4: "ABBAREWTDK2G",
  5: "SMXHZT8ZQJPF",
  6: "FGZPEBET2A33",
  7: "HMQ6C15JS28Q",
  8: "9DQV0V2D6QQH",
  9: "6CKKDBNKW731",
  10: "M9ZH3K0F6APT",
};

describe("Step 1.11 — Demo Selector from Fixtures & Secret Rotation", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.DEMO_SANDBOX_ENABLED = "true";
    process.env.DEMO_SEAL_CODES = JSON.stringify(ROTATED_SEAL_CODES);
    process.env.NEXT_PUBLIC_CHAIN_ID = "11155111";
    process.env.NEXT_PUBLIC_PHARMA_TREE_CONTRACT = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  describe("1. Fixture Integrity & Anti-Drift", () => {
    it("should contain exactly 10 demo fixtures matching sequential IDs 1 through 10", () => {
      expect(demoFixtures).toHaveLength(10);
      demoFixtures.forEach((fixture, index) => {
        expect(fixture.unitId).toBe(index + 1);
        expect(fixture.serial).toBeDefined();
        expect(fixture.serial.length).toBeGreaterThanOrEqual(20);
        expect(fixture.name).toBeDefined();
        expect(fixture.status).toBeDefined();
        expect(fixture.expectedVerdict).toBeDefined();
        expect(fixture.scenario).toBeDefined();
      });
    });

    it("should contain Unit #7 (Azithromycin 500mg) in demo fixtures", () => {
      const unit7 = demoFixtures.find((f) => f.unitId === 7);
      expect(unit7).toBeDefined();
      expect(unit7?.name).toContain("Azithromycin");
      expect(unit7?.serial).toBe("Y3S8B9648EN1GYA8NPNB");
      expect(unit7?.status).toBe("Active");
    });

    it("should not contain any sealSecret or private keys in demo-fixtures.json", () => {
      demoFixtures.forEach((f: any) => {
        expect(f.sealSecret).toBeUndefined();
        expect(f.sealCode).toBeUndefined();
        expect(f.secret).toBeUndefined();
      });
    });

    it("should strip all sealSecret properties from embedded sepolia-units.json fallback", () => {
      expect(sepoliaUnits).toHaveLength(10);
      sepoliaUnits.forEach((unit: any) => {
        expect(unit.sealSecret).toBeUndefined();
        expect(unit.sealCode).toBeUndefined();
        expect(unit.secret).toBeUndefined();
        expect(unit.verifier).toMatch(/^v2:[0-9a-f]{64}$/);
      });
    });
  });

  describe("2. Cryptographic Seal Rotation & Old Code Invalidation", () => {
    it("should invalidate all 10 old seal codes against rotated verifiers", () => {
      for (const unit of sepoliaUnits) {
        const oldCode = OLD_SEAL_CODES[unit.unitId];
        const isValid = verifyCrockfordCode(oldCode, unit.verifier, unit.unitId, {
          chainId: 11155111,
          contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
          serialHash: unit.serialHash,
        });
        expect(isValid).toBe(false);
      }
    });

    it("should validate all 10 new rotated seal codes against updated verifiers", () => {
      for (const unit of sepoliaUnits) {
        const newCode = ROTATED_SEAL_CODES[unit.unitId];
        const isValid = verifyCrockfordCode(newCode, unit.verifier, unit.unitId, {
          chainId: 11155111,
          contractAddress: "0x3f8e34b3d371253b47704bf1e1938a8dc01007cc",
          serialHash: unit.serialHash,
        });
        expect(isValid).toBe(true);
      }
    });
  });

  describe("3. Sandbox Gating & Server-Side Seal Code Endpoint", () => {
    it("should successfully dispense demo seal code when sandbox is enabled", async () => {
      const req = new NextRequest("http://localhost:3000/api/demo/seal-code?unitId=7");
      const res = await getSealCodeRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.unitId).toBe("7");
      expect(json.sealCode).toBe("HMQ6C15JS28Q");
    });

    it("should accept ?id=7 as an alias for ?unitId=7", async () => {
      const req = new NextRequest("http://localhost:3000/api/demo/seal-code?id=7");
      const res = await getSealCodeRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.unitId).toBe("7");
      expect(json.sealCode).toBe("HMQ6C15JS28Q");
    });

    it("should return uniform 404 for out-of-allowlist unit IDs (e.g. 999)", async () => {
      const req = new NextRequest("http://localhost:3000/api/demo/seal-code?id=999");
      const res = await getSealCodeRoute(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toBe("NOT_FOUND");
    });

    it("should return uniform 404 when sandbox is disabled (production guard)", async () => {
      process.env.DEMO_SANDBOX_ENABLED = "false";
      const req = new NextRequest("http://localhost:3000/api/demo/seal-code?id=7");
      const res = await getSealCodeRoute(req);
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error).toBe("NOT_FOUND");
    });

    it("should report correct sandbox status via /api/demo/sandbox-status", async () => {
      process.env.DEMO_SANDBOX_ENABLED = "true";
      const resOn = await getSandboxStatusRoute(new NextRequest("http://localhost:3000/api/demo/sandbox-status"));
      const jsonOn = await resOn.json();
      expect(jsonOn.sandboxEnabled).toBe(true);

      process.env.DEMO_SANDBOX_ENABLED = "false";
      const resOff = await getSandboxStatusRoute(new NextRequest("http://localhost:3000/api/demo/sandbox-status"));
      const jsonOff = await resOff.json();
      expect(jsonOff.sandboxEnabled).toBe(false);
    });
  });

  describe("4. Route Parameter Aliases & Anti-Enumeration Guards", () => {
    it("should accept ?id= in /api/scan route", async () => {
      const req = new NextRequest("http://localhost:3000/api/scan?id=1");
      const res = await getScanRoute(req);
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.unitId).toBe("1");
    });

    it("should identify demo units correctly via isDemoSandboxUnit()", () => {
      process.env.DEMO_SANDBOX_ENABLED = "true";
      expect(isDemoSandboxUnit(7)).toBe(true);
      expect(isDemoSandboxUnit(1)).toBe(true);
      expect(isDemoSandboxUnit(10)).toBe(true);
      expect(isDemoSandboxUnit(11)).toBe(false);
      expect(isDemoSandboxUnit(999)).toBe(false);

      process.env.DEMO_SANDBOX_ENABLED = "false";
      expect(isDemoSandboxUnit(7)).toBe(false);
    });
  });
});
