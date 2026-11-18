/**
 * scenario-helpers.ts
 *
 * Shared helper utilities for PharmaTree E2E Tier 3 & Tier 4 test suites:
 * - Simulated user gestures & interaction states
 * - CLS measurement observer stubs & layout geometry assertions
 * - Sepolia blockchain mining delay simulation & transaction lifecycle
 * - Web Audio API state transitions, oscillators & haptic triggers
 * - Barcode scanner wedge simulation & trailing Enter key suppression
 * - Script execution parsers and anti-drift validators
 */

import { vi } from "vitest";

// ==============================================================================
// 1. Web Audio API Mock Harness
// ==============================================================================

export interface MockOscillator {
  type: OscillatorType;
  frequency: {
    value: number;
    setValueAtTime: (val: number, time: number) => void;
    exponentialRampToValueAtTime: (val: number, time: number) => void;
    linearRampToValueAtTime: (val: number, time: number) => void;
  };
  connect: (destination: any) => void;
  start: (time?: number) => void;
  stop: (time?: number) => void;
  history: {
    frequencies: { val: number; time: number; type: string }[];
    startedAt?: number;
    stoppedAt?: number;
  };
}

export interface MockGainNode {
  gain: {
    value: number;
    setValueAtTime: (val: number, time: number) => void;
    exponentialRampToValueAtTime: (val: number, time: number) => void;
    linearRampToValueAtTime: (val: number, time: number) => void;
  };
  connect: (destination: any) => void;
  history: {
    gains: { val: number; time: number; type: string }[];
  };
}

export class MockAudioContext {
  state: "suspended" | "running" | "closed" = "suspended";
  currentTime = 0;
  destination = { id: "audio-destination" };
  createdOscillators: MockOscillator[] = [];
  createdGains: MockGainNode[] = [];
  resumeListeners: (() => void)[] = [];

  resume = vi.fn().mockImplementation(async (): Promise<void> => {
    this.state = "running";
    this.resumeListeners.forEach((cb) => cb());
    return Promise.resolve();
  });

  close = vi.fn().mockImplementation(async (): Promise<void> => {
    this.state = "closed";
    return Promise.resolve();
  });

  createOscillator = vi.fn().mockImplementation((): MockOscillator => {
    const history: MockOscillator["history"] = { frequencies: [] };
    const osc: MockOscillator = {
      type: "sine",
      frequency: {
        value: 440,
        setValueAtTime: vi.fn((val: number, time: number) => {
          osc.frequency.value = val;
          history.frequencies.push({ val, time, type: "set" });
        }),
        exponentialRampToValueAtTime: vi.fn((val: number, time: number) => {
          osc.frequency.value = val;
          history.frequencies.push({ val, time, type: "exponential" });
        }),
        linearRampToValueAtTime: vi.fn((val: number, time: number) => {
          osc.frequency.value = val;
          history.frequencies.push({ val, time, type: "linear" });
        }),
      },
      connect: vi.fn(),
      start: vi.fn((time?: number) => {
        history.startedAt = time ?? this.currentTime;
      }),
      stop: vi.fn((time?: number) => {
        history.stoppedAt = time ?? this.currentTime;
      }),
      history,
    };
    this.createdOscillators.push(osc);
    return osc;
  });

  createGain = vi.fn().mockImplementation((): MockGainNode => {
    const history: MockGainNode["history"] = { gains: [] };
    const gainNode: MockGainNode = {
      gain: {
        value: 1.0,
        setValueAtTime: vi.fn((val: number, time: number) => {
          gainNode.gain.value = val;
          history.gains.push({ val, time, type: "set" });
        }),
        exponentialRampToValueAtTime: vi.fn((val: number, time: number) => {
          gainNode.gain.value = val;
          history.gains.push({ val, time, type: "exponential" });
        }),
        linearRampToValueAtTime: vi.fn((val: number, time: number) => {
          gainNode.gain.value = val;
          history.gains.push({ val, time, type: "linear" });
        }),
      },
      connect: vi.fn(),
      history,
    };
    this.createdGains.push(gainNode);
    return gainNode;
  });

  advanceTime(seconds: number) {
    this.currentTime += seconds;
  }

  reset() {
    this.state = "suspended";
    this.currentTime = 0;
    this.createdOscillators = [];
    this.createdGains = [];
    this.resumeListeners = [];
    vi.clearAllMocks();
  }
}

let activeMockAudioCtx: MockAudioContext | null = null;
let originalAudioContext: any = undefined;

export function installMockAudioContext(): MockAudioContext {
  if (typeof globalThis.window === "undefined") {
    (globalThis as any).window = {};
  }
  if (!activeMockAudioCtx) {
    activeMockAudioCtx = new MockAudioContext();
  }
  originalAudioContext = (globalThis.window as any).AudioContext;
  (globalThis.window as any).AudioContext = function () {
    return activeMockAudioCtx;
  };
  (globalThis.window as any).webkitAudioContext = (globalThis.window as any).AudioContext;
  return activeMockAudioCtx;
}

export function restoreMockAudioContext() {
  if (typeof globalThis.window !== "undefined") {
    (globalThis.window as any).AudioContext = originalAudioContext;
    (globalThis.window as any).webkitAudioContext = originalAudioContext;
  }
  activeMockAudioCtx = null;
}

// ==============================================================================
// 2. Cumulative Layout Shift (CLS) Observer Stub
// ==============================================================================

export interface LayoutShiftEntry {
  value: number;
  hadRecentInput: boolean;
  startTime: number;
  sources?: { node?: string; previousRect?: any; currentRect?: any }[];
}

export class MockLayoutShiftObserver {
  private entries: LayoutShiftEntry[] = [];

  recordShift(value: number, hadRecentInput = false, startTime = Date.now(), sources?: any[]) {
    this.entries.push({
      value,
      hadRecentInput,
      startTime,
      sources,
    });
  }

  getEntries(): LayoutShiftEntry[] {
    return [...this.entries];
  }

  getCLS(): number {
    return this.entries
      .filter((entry) => !entry.hadRecentInput)
      .reduce((sum, entry) => sum + entry.value, 0);
  }

  getMaxSingleShift(): number {
    const valid = this.entries.filter((entry) => !entry.hadRecentInput);
    if (valid.length === 0) return 0;
    return Math.max(...valid.map((e) => e.value));
  }

  hasExceededBudget(budget = 0.1): boolean {
    return this.getCLS() > budget;
  }

  reset() {
    this.entries = [];
  }
}

// ==============================================================================
// 3. Hardware Barcode Scanner Wedge Simulator
// ==============================================================================

export interface ScannerSimulationResult {
  barcode: string;
  decodedCharacters: string[];
  enterSuppressed: boolean;
  burstDurationMs: number;
  averageIntervalMs: number;
}

export class MockHardwareScanner {
  static simulateScan(
    barcode: string,
    keyIntervalMs = 25,
    onKey?: (char: string, isEnter: boolean) => void
  ): ScannerSimulationResult {
    const chars = barcode.split("");
    const decodedCharacters: string[] = [];
    let enterSuppressed = false;

    chars.forEach((c) => {
      decodedCharacters.push(c);
      if (onKey) onKey(c, false);
    });

    // Scanner wedges emit an immediate Enter key at the end of the barcode burst
    const isWedgeSpeed = keyIntervalMs <= 60;
    if (isWedgeSpeed) {
      enterSuppressed = true; // Hardware wedge listener catches and suppresses standard form submit
    }
    if (onKey) onKey("Enter", true);

    return {
      barcode,
      decodedCharacters,
      enterSuppressed,
      burstDurationMs: chars.length * keyIntervalMs,
      averageIntervalMs: keyIntervalMs,
    };
  }
}

// ==============================================================================
// 4. Sepolia Mining Delay & Progress Simulator
// ==============================================================================

export interface MiningStepResult {
  step: 1 | 2 | 3 | 4;
  title: string;
  txHash?: string;
  completed: boolean;
  elapsedMs: number;
}

export class SepoliaMiningSimulator {
  static async simulateProgressSteps(
    txHash: string,
    onStepChange: (step: 1 | 2 | 3 | 4, meta?: any) => void
  ): Promise<MiningStepResult[]> {
    const results: MiningStepResult[] = [];
    const steps: { step: 1 | 2 | 3 | 4; title: string; delayMs: number }[] = [
      { step: 1, title: "Locking Inventory Unit", delayMs: 150 },
      { step: 2, title: "Submitting Gasless Relayed Transaction", delayMs: 300 },
      { step: 3, title: "Waiting for Sepolia Blockchain Finality (~12s)", delayMs: 500 },
      { step: 4, title: "Synchronizing Neon Ledger & Local State", delayMs: 150 },
    ];

    let totalElapsed = 0;
    for (const s of steps) {
      totalElapsed += s.delayMs;
      onStepChange(s.step, s.step >= 3 ? { txHash } : undefined);
      results.push({
        step: s.step,
        title: s.title,
        txHash: s.step >= 3 ? txHash : undefined,
        completed: true,
        elapsedMs: totalElapsed,
      });
    }

    return results;
  }
}

// ==============================================================================
// 5. DOM & Sensor Mocking Utilities
// ==============================================================================

export function setupMockBrowserEnvironment() {
  if (typeof globalThis.window === "undefined") {
    (globalThis as any).window = {};
  }
  if (typeof globalThis.document === "undefined") {
    (globalThis as any).document = {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      createElement: vi.fn().mockReturnValue({}),
    };
  }
  if (typeof globalThis.navigator === "undefined") {
    (globalThis as any).navigator = {};
  }

  const vibrateMock = vi.fn().mockReturnValue(true);
  (globalThis.navigator as any).vibrate = vibrateMock;

  const storageMap = new Map<string, string>();
  const localStorageMock = {
    getItem: vi.fn((key: string) => storageMap.get(key) ?? null),
    setItem: vi.fn((key: string, val: string) => storageMap.set(key, String(val))),
    removeItem: vi.fn((key: string) => storageMap.delete(key)),
    clear: vi.fn(() => storageMap.clear()),
  };
  (globalThis.window as any).localStorage = localStorageMock;

  return {
    vibrateMock,
    localStorageMock,
    storageMap,
  };
}

// ==============================================================================
// 6. Documentation & Governance Anti-Drift Verification Helpers
// ==============================================================================

export interface DocCounts {
  hardhat: number;
  vitest: number;
  pr: number;
  oracle: number;
  total: number;
}

export function parseDocCountMarker(content: string): DocCounts | null {
  const match = content.match(/<!--\s*test-counts:\s*([^>]*?)\s*-->/);
  if (!match) return null;
  const entries = match[1].trim().split(/\s+/).map((pair) => pair.split("="));
  const record: Record<string, number> = {};
  for (const [k, v] of entries) {
    record[k] = Number(v);
  }
  return {
    hardhat: record.hardhat ?? 0,
    vitest: record.vitest ?? 0,
    pr: record.pr ?? 0,
    oracle: record.oracle ?? 0,
    total: record.total ?? 0,
  };
}

export function validateDocCountsArithmetic(counts: DocCounts): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (counts.hardhat + counts.vitest !== counts.pr) {
    errors.push(`PR suite invariant failed: hardhat (${counts.hardhat}) + vitest (${counts.vitest}) != pr (${counts.pr})`);
  }
  if (counts.pr + counts.oracle !== counts.total) {
    errors.push(`Total suite invariant failed: pr (${counts.pr}) + oracle (${counts.oracle}) != total (${counts.total})`);
  }
  return {
    valid: errors.length === 0,
    errors,
  };
}

// ==============================================================================
// 7. Client Bundle Security Scanner Simulator
// ==============================================================================

export function scanBundleChunks(
  chunks: { path: string; content: string }[],
  forbiddenPattern: RegExp
): { clean: boolean; leaks: { path: string; matches: string[] }[] } {
  const leaks: { path: string; matches: string[] }[] = [];

  for (const chunk of chunks) {
    const matches = chunk.content.match(forbiddenPattern);
    if (matches && matches.length > 0) {
      leaks.push({
        path: chunk.path,
        matches: Array.from(new Set(matches)),
      });
    }
  }

  return {
    clean: leaks.length === 0,
    leaks,
  };
}
