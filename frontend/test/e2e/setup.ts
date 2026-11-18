import { vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  setMockNeonPool,
  resetInMemoryIncidents,
  resetInMemorySeals,
  resetInMemorySales,
  resetInMemorySealAttempts,
  resetInMemoryTenantQuotas,
  resetInMemoryResetNonces,
} from "@/lib/db";

// ============================================================================
// 1. Browser & DOM Polyfills
// ============================================================================

export interface MockOscillator {
  type: string;
  frequency: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

export interface MockGainNode {
  gain: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
}

export class MockAudioContext {
  state: "suspended" | "running" | "closed" = "suspended";
  currentTime = 0;
  destination = {};

  resume = vi.fn().mockImplementation(async () => {
    this.state = "running";
    return Promise.resolve();
  });

  suspend = vi.fn().mockImplementation(async () => {
    this.state = "suspended";
    return Promise.resolve();
  });

  close = vi.fn().mockImplementation(async () => {
    this.state = "closed";
    return Promise.resolve();
  });

  createOscillator = vi.fn().mockImplementation((): MockOscillator => ({
    type: "sine",
    frequency: {
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
    start: vi.fn(),
    stop: vi.fn(),
  }));

  createGain = vi.fn().mockImplementation((): MockGainNode => ({
    gain: {
      setValueAtTime: vi.fn(),
      exponentialRampToValueAtTime: vi.fn(),
    },
    connect: vi.fn(),
  }));
}

export class MockLocalStorage {
  private store = new Map<string, string>();

  getItem = vi.fn((key: string): string | null => this.store.get(key) ?? null);
  setItem = vi.fn((key: string, value: string): void => {
    this.store.set(key, String(value));
  });
  removeItem = vi.fn((key: string): void => {
    this.store.delete(key);
  });
  clear = vi.fn((): void => {
    this.store.clear();
  });
  key = vi.fn((index: number): string | null => Array.from(this.store.keys())[index] ?? null);

  get length(): number {
    return this.store.size;
  }
}

const originalNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
const originalWindowDesc = Object.getOwnPropertyDescriptor(globalThis, "window");

export function installDomPolyfills() {
  const listeners = new Map<string, Set<(...args: any[]) => void>>();

  const mockNavigator: any = {
    vibrate: vi.fn().mockReturnValue(true),
    mediaDevices: {
      getUserMedia: vi.fn().mockResolvedValue({
        getTracks: () => [{ stop: vi.fn() }],
      }),
    },
  };

  const mockWindow: any = {
    addEventListener: vi.fn((event: string, fn: (...args: any[]) => void) => {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
    }),
    removeEventListener: vi.fn((event: string, fn: (...args: any[]) => void) => {
      listeners.get(event)?.delete(fn);
    }),
    dispatchEvent: vi.fn((event: any) => {
      const set = listeners.get(event?.type);
      if (set) {
        for (const fn of set) fn(event);
      }
      return true;
    }),
    matchMedia: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
    AudioContext: MockAudioContext,
    webkitAudioContext: MockAudioContext,
    localStorage: new MockLocalStorage(),
    navigator: mockNavigator,
    location: {
      href: "http://localhost:3000",
      origin: "http://localhost:3000",
      pathname: "/",
    },
    scrollY: 0,
  };

  Object.defineProperty(globalThis, "window", {
    value: mockWindow,
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, "navigator", {
    value: mockNavigator,
    configurable: true,
    writable: true,
  });
}

export function uninstallDomPolyfills() {
  if (originalWindowDesc) {
    Object.defineProperty(globalThis, "window", originalWindowDesc);
  } else {
    try {
      delete (globalThis as any).window;
    } catch {}
  }

  if (originalNavigatorDesc) {
    Object.defineProperty(globalThis, "navigator", originalNavigatorDesc);
  } else {
    try {
      delete (globalThis as any).navigator;
    } catch {}
  }
}

// ============================================================================
// 2. Database Reset Helper
// ============================================================================

export function resetE2eDatabase(): void {
  setMockNeonPool(null);
  resetInMemoryIncidents();
  resetInMemorySeals();
  resetInMemorySales();
  resetInMemorySealAttempts();
  resetInMemoryTenantQuotas();
  resetInMemoryResetNonces();
}

// ============================================================================
// 3. Smart Contract & RPC Provider Mock Factories
// ============================================================================

export interface MockUnitData {
  unitId: number;
  gtin?: string;
  lot?: string;
  serial?: string;
  serialHash: string;
  status: number; // 0: None, 1: Active, 2: Sold, 3: Recalled
  packagingLevel?: number;
  expiryDate?: number;
}

export function createMockPharmaTreeContract(customUnits: Record<number, Partial<MockUnitData>> = {}) {
  const unitsMap = new Map<number, MockUnitData>();

  // Default seeded units 1 to 14
  for (let id = 1; id <= 14; id++) {
    unitsMap.set(id, {
      unitId: id,
      gtin: "00300010000000",
      lot: "LOT-2026-X",
      serial: `SN-UNIT-${id}`,
      serialHash: `0x${id.toString(16).padStart(64, "0")}`,
      status: 1, // Active
      packagingLevel: id === 3 ? 4 : id === 4 ? 3 : id === 5 ? 2 : 1, // Pallet, Case, Box, Item
      expiryDate: Math.floor(Date.now() / 1000) + 31536000,
      ...customUnits[id],
    });
  }

  return {
    unitCounter: vi.fn().mockResolvedValue(BigInt(unitsMap.size)),
    getUnitDetails: vi.fn().mockImplementation(async (id: number | bigint) => {
      const numId = Number(id);
      const u = unitsMap.get(numId);
      if (!u) {
        throw new Error("UnitNotFound");
      }
      return {
        unitId: BigInt(u.unitId),
        parentUnitId: BigInt(0),
        currentOwner: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
        status: BigInt(u.status),
        packagingLevel: BigInt(u.packagingLevel ?? 1),
        gtin: u.gtin ?? "00300010000000",
        lot: u.lot ?? "LOT-2026-X",
        serialHash: u.serialHash,
        creationTime: BigInt(1700000000),
        lastUpdateTime: BigInt(1700000000),
      };
    }),
    isDispenser: vi.fn().mockResolvedValue(true),
    isManufacturer: vi.fn().mockResolvedValue(true),
    markAsSold: vi.fn().mockImplementation(async (id: number | bigint) => {
      const numId = Number(id);
      const u = unitsMap.get(numId);
      if (u) {
        u.status = 2; // Sold
      }
      return {
        hash: "0x" + "a".repeat(64),
        wait: vi.fn().mockResolvedValue({ status: 1, blockNumber: 1234567 }),
      };
    }),
    recalledRoots: vi.fn().mockResolvedValue(false),
    unitBySerialHash: vi.fn().mockImplementation(async (hash: string) => {
      for (const [id, u] of unitsMap.entries()) {
        if (u.serialHash.toLowerCase() === hash.toLowerCase()) {
          return BigInt(id);
        }
      }
      return BigInt(0);
    }),
  };
}

export function createMockRpcProvider() {
  return {
    getNetwork: vi.fn().mockResolvedValue({ name: "sepolia", chainId: BigInt(11155111) }),
    getCode: vi.fn().mockResolvedValue("0x608060405234801561001057600080fd5b50"),
    getBalance: vi.fn().mockResolvedValue(BigInt("1000000000000000000")),
    getBlockNumber: vi.fn().mockResolvedValue(6543210),
  };
}

// ============================================================================
// 4. Fixture Loaders
// ============================================================================

export function loadDemoFixtures(): any[] {
  const filePath = path.resolve(__dirname, "../fixtures/demo-fixtures.json");
  return JSON.parse(fs.readFileSync(filePath, "utf-8"));
}

export function loadSepoliaUnits(): any[] {
  const filePath = path.resolve(__dirname, "../fixtures/sepolia-units.json");
  return JSON.parse(fs.readFileSync(filePath, "utf-8"));
}
