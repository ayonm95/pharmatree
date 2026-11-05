import { describe, it, expect, vi, beforeEach } from "vitest";

// Vitest alias mapping for Next.js path aliases in test execution
vi.mock("@/lib/gs1", () => import("../src/lib/gs1"));
vi.mock("@/lib/serial", () => import("../src/lib/serial"));

// Mock next/navigation primitives for App Router Server Component testing
const mockRedirect = vi.fn((url: string) => {
  const err = new Error(`NEXT_REDIRECT;replace;${url};307;`);
  (err as any).digest = `NEXT_REDIRECT;replace;${url};307;`;
  throw err;
});

const mockNotFound = vi.fn(() => {
  const err = new Error("NEXT_HTTP_ERROR_FALLBACK;404");
  (err as any).digest = "NEXT_HTTP_ERROR_FALLBACK;404";
  throw err;
});

vi.mock("next/navigation", () => ({
  redirect: (url: string) => mockRedirect(url),
  notFound: () => mockNotFound(),
}));

// Mock database projection to ensure deterministic, isolated execution
const DEMO_UNIT_1 = {
  unitId: "1",
  gtin: "00300123456785",
  lot: "BATCH-89A",
  serial: "CD360DWJZHAXPCNRDVF7",
  metadata: "Paracetamol 500mg, 50 tablets",
  currentOwner: "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72",
  status: 0,
  level: 4,
  quantity: "50",
};

vi.mock("@/lib/db", () => ({
  getUnitsPaginated: vi.fn(async () => ({
    units: [DEMO_UNIT_1],
    nextCursor: null,
    total: 1,
  })),
}));

// Mock on-chain RPC & contract constants
vi.mock("@/lib/rpc", () => ({
  readonlyProvider: {},
}));

vi.mock("@/lib/pharmaTree", () => ({
  PHARMA_TREE_CONTRACT: "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc",
  PHARMA_TREE_ABI: [],
}));

vi.mock("ethers", async () => {
  const actual: any = await vi.importActual("ethers");

  class MockContract {
    unitBySerialHash = vi.fn(async (sHash: string) => {
      if (!sHash) return BigInt(0);
      const coder = actual.ethers.AbiCoder.defaultAbiCoder();
      const encoded = coder.encode(
        ["string", "string", "string", "string"],
        ["PT1", "00300123456785", "BATCH-89A", "CD360DWJZHAXPCNRDVF7"]
      );
      const expectedDomainHash = actual.ethers.keccak256(encoded);
      if (sHash.toLowerCase() === expectedDomainHash.toLowerCase()) {
        return BigInt(1);
      }
      // Bare hash matches demo unit 1 in Sepolia Contract v2
      const bareHash = actual.ethers.keccak256(
        actual.ethers.toUtf8Bytes("CD360DWJZHAXPCNRDVF7")
      );
      if (sHash.toLowerCase() === bareHash.toLowerCase()) {
        return BigInt(1);
      }
      return BigInt(0);
    });

    units = vi.fn(async () => ({
      metadata: "Paracetamol 500mg, 50 tablets",
    }));

    getUnitDetails = vi.fn(async () => [
      BigInt(1),
      BigInt(1),
      0,
      0,
      0,
      "0x335684Cfb813f673fed3f2bb87BF2778D4E96A72",
      "0x0000000000000000000000000000000000000000",
      "0x0000000000000000000000000000000000000000",
      "Paracetamol 500mg, 50 tablets",
    ]);
  }

  return {
    ...actual,
    Contract: MockContract,
    ethers: {
      ...actual.ethers,
      Contract: MockContract,
    },
  };
});

import { computeSerialHash, normalizeSerial } from "../src/lib/serial";
import {
  isValidGtin14,
  calculateGtin14CheckDigit,
  buildGs1DigitalLink,
  parseGs1DigitalLink,
} from "../src/lib/gs1";
import nextConfig from "../next.config";
import { ethers } from "ethers";

describe("Step 1.2: GS1 Digital Link Resolver & Unified 404 Security (P3-07/08)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // ---------------------------------------------------------------------------
  // TC1: Valid GS1 Digital Link Path Resolves Known Demo Unit
  // ---------------------------------------------------------------------------
  describe("TC1: Valid GS1 Digital Link Resolution", () => {
    it("should compute correct domain-separated serialHash matching PT1 contract schema", () => {
      const gtin = "00300123456785";
      const lot = "BATCH-89A";
      const serial = "CD360DWJZHAXPCNRDVF7";

      const hash = computeSerialHash(gtin, lot, serial);
      expect(hash).toMatch(/^0x[0-9a-fA-F]{64}$/);

      // Verify that bare hash differs from domain-separated hash
      const bareKeccak = ethers.keccak256(ethers.toUtf8Bytes(normalizeSerial(serial)));
      expect(hash.toLowerCase()).not.toBe(bareKeccak.toLowerCase());
    });

    it("should resolve known Demo Unit #1 and redirect to verification portal with authentic parameters", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      const params = Promise.resolve({
        gtin: "00300123456785",
        lot: "BATCH-89A",
        serial: "CD360DWJZHAXPCNRDVF7",
      });
      const searchParams = Promise.resolve({ "17": "261231" });

      try {
        const res = await Gs1DigitalLinkResolverPage({ params, searchParams });
        // If the page renders directly without redirecting:
        expect(mockNotFound).not.toHaveBeenCalled();
        expect(res).toBeDefined();
      } catch (err: any) {
        // If the page initiates redirect:
        if (err?.digest?.startsWith("NEXT_REDIRECT")) {
          expect(mockRedirect).toHaveBeenCalledWith(
            expect.stringContaining("unitId=1")
          );
          expect(mockRedirect).toHaveBeenCalledWith(
            expect.stringContaining("serial=CD360DWJZHAXPCNRDVF7")
          );
        } else {
          throw err;
        }
      }
    });
  });

  // ---------------------------------------------------------------------------
  // TC2: Unknown Serial Returns Unified 404
  // ---------------------------------------------------------------------------
  describe("TC2: Unknown Serial Returns Unified 404", () => {
    it("should trigger notFound() when serial does not exist on-chain or in database", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      const params = Promise.resolve({
        gtin: "00300123456785",
        lot: "BATCH-89A",
        serial: "ZZZZ9999UNKNOWN7777",
      });
      const searchParams = Promise.resolve({});

      let caughtError: any = null;
      try {
        await Gs1DigitalLinkResolverPage({ params, searchParams });
      } catch (err) {
        caughtError = err;
      }

      expect(mockNotFound).toHaveBeenCalledTimes(1);
      expect(caughtError).not.toBeNull();
      expect(caughtError?.digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(mockRedirect).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TC3: Malformed GTIN Returns Identical Unified 404 (Existence Oracle Defense)
  // ---------------------------------------------------------------------------
  describe("TC3: Malformed GTIN Returns Identical 404", () => {
    it("3a: should trigger identical notFound() on non-numeric GTIN", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      const params = Promise.resolve({
        gtin: "00300123ABCD85",
        lot: "BATCH-89A",
        serial: "CD360DWJZHAXPCNRDVF7",
      });

      let caughtError: any = null;
      try {
        await Gs1DigitalLinkResolverPage({ params, searchParams: Promise.resolve({}) });
      } catch (err) {
        caughtError = err;
      }

      expect(mockNotFound).toHaveBeenCalledTimes(1);
      expect(caughtError?.digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it("3b: should trigger identical notFound() on truncated GTIN (11 digits)", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      const params = Promise.resolve({
        gtin: "00300123456",
        lot: "BATCH-89A",
        serial: "CD360DWJZHAXPCNRDVF7",
      });

      let caughtError: any = null;
      try {
        await Gs1DigitalLinkResolverPage({ params, searchParams: Promise.resolve({}) });
      } catch (err) {
        caughtError = err;
      }

      expect(mockNotFound).toHaveBeenCalledTimes(1);
      expect(caughtError?.digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(mockRedirect).not.toHaveBeenCalled();
    });

    it("3c: should trigger identical notFound() on invalid Modulo 10 check digit", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      // Base 13 is "0030012345678", correct check digit is 5. Supplying 4:
      const badCheckDigitGtin = "00300123456784";
      expect(isValidGtin14(badCheckDigitGtin)).toBe(false);

      const params = Promise.resolve({
        gtin: badCheckDigitGtin,
        lot: "BATCH-89A",
        serial: "CD360DWJZHAXPCNRDVF7",
      });

      let caughtError: any = null;
      try {
        await Gs1DigitalLinkResolverPage({ params, searchParams: Promise.resolve({}) });
      } catch (err) {
        caughtError = err;
      }

      expect(mockNotFound).toHaveBeenCalledTimes(1);
      expect(caughtError?.digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(mockRedirect).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TC4: Mismatched Lot Returns Identical Unified 404 (Domain Separation Proof)
  // ---------------------------------------------------------------------------
  describe("TC4: Mismatched Lot Returns Identical 404", () => {
    it("should fail resolution and trigger notFound() when serial belongs to different lot", async () => {
      const { default: Gs1DigitalLinkResolverPage } = await import(
        "../src/app/01/[gtin]/10/[lot]/21/[serial]/page"
      );

      // Genuine GTIN and Serial for Unit #1, but forged lot:
      const params = Promise.resolve({
        gtin: "00300123456785",
        lot: "LOT-TAMPERED-FORGED",
        serial: "CD360DWJZHAXPCNRDVF7",
      });

      let caughtError: any = null;
      try {
        await Gs1DigitalLinkResolverPage({ params, searchParams: Promise.resolve({}) });
      } catch (err) {
        caughtError = err;
      }

      expect(mockNotFound).toHaveBeenCalledTimes(1);
      expect(caughtError?.digest).toBe("NEXT_HTTP_ERROR_FALLBACK;404");
      expect(mockRedirect).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TC5: Security Headers Configuration
  // ---------------------------------------------------------------------------
  describe("TC5: Security Headers Configuration", () => {
    it("should configure Referrer-Policy: no-referrer on /01/:path*", async () => {
      const config = (nextConfig as any).default || nextConfig;
      expect(typeof config.headers).toBe("function");
      const headerRules = await config.headers();

      const gs1Rule = headerRules.find(
        (r: any) => r.source === "/01/:path*" || r.source === "/01/(.*)"
      );
      expect(gs1Rule).toBeDefined();

      const referrerHeader = gs1Rule.headers.find(
        (h: any) => h.key.toLowerCase() === "referrer-policy"
      );
      expect(referrerHeader).toBeDefined();
      expect(referrerHeader.value).toBe("no-referrer");
    });

    it("should configure Cache-Control: no-store on /01/:path*", async () => {
      const config = (nextConfig as any).default || nextConfig;
      const headerRules = await config.headers();
      const gs1Rule = headerRules.find(
        (r: any) => r.source === "/01/:path*" || r.source === "/01/(.*)"
      );
      expect(gs1Rule).toBeDefined();

      const cacheHeader = gs1Rule.headers.find(
        (h: any) => h.key.toLowerCase() === "cache-control"
      );
      expect(cacheHeader).toBeDefined();
      expect(cacheHeader.value).toContain("no-store");
    });
  });

  // ---------------------------------------------------------------------------
  // TC6: GS1 Helper Functions & Regression Conservation
  // ---------------------------------------------------------------------------
  describe("TC6: GS1 Helper Functions & Regression Conservation", () => {
    it("should validate and format 14-digit GTINs using Luhn Modulo 10", () => {
      const base13 = "0030012345678";
      const checkDigit = calculateGtin14CheckDigit(base13);
      expect(checkDigit).toBe(5);

      const validGtin = `${base13}${checkDigit}`;
      expect(isValidGtin14(validGtin)).toBe(true);
      expect(isValidGtin14("12345")).toBe(false);
      expect(isValidGtin14("00300123456780")).toBe(false);
    });

    it("should correctly parse standard GS1 Digital Link URIs", () => {
      const url =
        "https://pharmatree.io/01/00300123456785/10/BATCH-89A/21/CD360DWJZHAXPCNRDVF7?17=261231";
      const parsed = parseGs1DigitalLink(url);
      expect(parsed).not.toBeNull();
      expect(parsed?.gtin).toBe("00300123456785");
      expect(parsed?.lot).toBe("BATCH-89A");
      expect(parsed?.serial).toBe("CD360DWJZHAXPCNRDVF7");
      expect(parsed?.expiry).toBe("261231");
    });

    it("should correctly build standard GS1 Digital Link URIs", () => {
      const built = buildGs1DigitalLink({
        gtin: "00300123456785",
        lot: "BATCH-89A",
        serial: "CD360DWJZHAXPCNRDVF7",
        expiry: "261231",
      });
      expect(built).toBe(
        "https://pharmatree.io/01/00300123456785/10/BATCH-89A/21/CD360DWJZHAXPCNRDVF7?17=261231"
      );
    });
  });
});
