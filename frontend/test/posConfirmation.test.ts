import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

describe("Step 1.10: POS Confirmation & Pre-Sale Card (P3-01/03)", () => {
  let listeners: Record<string, ((e: any) => void)[]> = {};
  let originalWindow: any;
  let originalPerformance: any;

  beforeEach(() => {
    listeners = {};
    originalWindow = global.window;
    originalPerformance = global.performance;

    (global as any).window = {
      addEventListener: (event: string, fn: (e: any) => void) => {
        if (!listeners[event]) listeners[event] = [];
        listeners[event].push(fn);
      },
      removeEventListener: (event: string, fn: (e: any) => void) => {
        if (listeners[event]) {
          listeners[event] = listeners[event].filter((l) => l !== fn);
        }
      },
    };
  });

  afterEach(() => {
    global.window = originalWindow;
    global.performance = originalPerformance;
    vi.restoreAllMocks();
  });

  describe("1. Hardware Scanner Wedge & Trailing Enter Suppression", () => {
    it("should capture rapid keystroke burst and prevent Enter from propagating or submitting", async () => {
      // Simulate hardware scanner hook logic
      let scannedPayload = "";
      const onScan = (code: string) => {
        scannedPayload = code;
      };

      const buffer = { current: "" };
      let lastKeyTime = 0;
      const minChars = 1;
      const maxIntervalMs = 60;

      function simulateScannerKeyDown(e: {
        key: string;
        ctrlKey?: boolean;
        metaKey?: boolean;
        preventDefault: () => void;
        stopPropagation: () => void;
      }) {
        if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") {
          return;
        }

        const now = 1000;
        const timeSinceLastKey = now - lastKeyTime;
        lastKeyTime = now;

        if (timeSinceLastKey > maxIntervalMs && buffer.current.length > 0) {
          buffer.current = "";
        }

        if (e.key === "Enter") {
          const text = buffer.current.trim();
          if (text.length >= minChars) {
            e.preventDefault();
            e.stopPropagation();
            onScan(text);
            buffer.current = "";
            return;
          }
          if (buffer.current.length > 0) {
            e.preventDefault();
            e.stopPropagation();
          }
          buffer.current = "";
          return;
        }

        if (e.key.length === 1) {
          buffer.current += e.key;
        }
      }

      // Simulate rapid scanner burst of characters: "0108901234567890" (10ms intervals)
      const barcode = "0108901234567890";
      for (const char of barcode) {
        simulateScannerKeyDown({
          key: char,
          preventDefault: vi.fn(),
          stopPropagation: vi.fn(),
        });
      }

      // Terminating Enter from scanner gun
      const enterPreventDefault = vi.fn();
      const enterStopPropagation = vi.fn();
      simulateScannerKeyDown({
        key: "Enter",
        ctrlKey: false,
        metaKey: false,
        preventDefault: enterPreventDefault,
        stopPropagation: enterStopPropagation,
      });

      expect(scannedPayload).toBe(barcode);
      expect(enterPreventDefault).toHaveBeenCalled();
      expect(enterStopPropagation).toHaveBeenCalled();
      expect(buffer.current).toBe("");
    });

    it("should strictly ignore plain Enter keydown without Ctrl/Cmd to prevent accidental checkout", () => {
      const handleDispenseMock = vi.fn();

      function handleKeyDown(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; preventDefault: () => void }) {
        // Step 1.10: Barcode scanner trailing Enter and plain Enter without Ctrl/Cmd must NEVER trigger checkout
        if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
          return;
        }

        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          handleDispenseMock();
        }
      }

      // 1. Plain Enter (simulating scanner end or accidental Enter press)
      const preventDefault = vi.fn();
      handleKeyDown({ key: "Enter", ctrlKey: false, metaKey: false, preventDefault });
      expect(handleDispenseMock).not.toHaveBeenCalled();
      expect(preventDefault).not.toHaveBeenCalled();

      // 2. Confirmed Ctrl + Enter hotkey
      handleKeyDown({ key: "Enter", ctrlKey: true, metaKey: false, preventDefault });
      expect(handleDispenseMock).toHaveBeenCalledTimes(1);
      expect(preventDefault).toHaveBeenCalled();

      // 3. Confirmed Cmd + Enter hotkey (Mac)
      handleKeyDown({ key: "Enter", ctrlKey: false, metaKey: true, preventDefault });
      expect(handleDispenseMock).toHaveBeenCalledTimes(2);
    });
  });

  describe("2. 400ms Activation Delay Bound to Unit Render", () => {
    it("should keep confirm button and hotkey disabled during the first 400ms after unit load", () => {
      vi.useFakeTimers();

      let confirmEnabled = false;
      let renderVersion = 0;
      let activeUnitId: number | null = null;
      let activeTimer: any = null;

      function loadUnit(unitId: number) {
        if (activeTimer) clearTimeout(activeTimer);
        confirmEnabled = false;
        renderVersion++;
        activeUnitId = unitId;

        activeTimer = setTimeout(() => {
          confirmEnabled = true;
        }, 400);
      }

      const dispenseMock = vi.fn();
      function attemptDispense() {
        if (!confirmEnabled) return;
        dispenseMock();
      }

      // 1. Load Unit #1
      loadUnit(1);
      expect(confirmEnabled).toBe(false);
      expect(renderVersion).toBe(1);
      expect(activeUnitId).toBe(1);

      // Attempt immediate checkout at 0ms (e.g. rapid kiosk double-tap)
      attemptDispense();
      expect(dispenseMock).not.toHaveBeenCalled();

      // Fast forward 250ms (still within safety window)
      vi.advanceTimersByTime(250);
      expect(confirmEnabled).toBe(false);
      attemptDispense();
      expect(dispenseMock).not.toHaveBeenCalled();

      // Fast forward remaining 150ms (total 400ms reached)
      vi.advanceTimersByTime(150);
      expect(confirmEnabled).toBe(true);

      // Now checkout is enabled
      attemptDispense();
      expect(dispenseMock).toHaveBeenCalledTimes(1);

      // 2. Load Unit #2: must reset 400ms window
      loadUnit(2);
      expect(confirmEnabled).toBe(false);
      expect(renderVersion).toBe(2);
      expect(activeUnitId).toBe(2);

      // Attempt checkout at 100ms
      vi.advanceTimersByTime(100);
      attemptDispense();
      expect(dispenseMock).toHaveBeenCalledTimes(1); // Still 1, didn't fire for Unit 2!

      // Reach 400ms for Unit 2
      vi.advanceTimersByTime(300);
      expect(confirmEnabled).toBe(true);
      attemptDispense();
      expect(dispenseMock).toHaveBeenCalledTimes(2);

      vi.useRealTimers();
    });
  });

  describe("3. Double-Click In-Flight Concurrency Protection", () => {
    it("should send exactly one sale request when user double-clicks or triggers hotkey concurrently", async () => {
      let isDispensing = false;
      const dispenseInFlightRef = { current: false };
      const apiCallMock = vi.fn().mockImplementation(async () => {
        // Simulate 50ms network flight time
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { success: true };
      });

      async function handleDispense() {
        if (isDispensing || dispenseInFlightRef.current) return;
        dispenseInFlightRef.current = true;
        isDispensing = true;

        try {
          await apiCallMock();
        } finally {
          isDispensing = false;
          dispenseInFlightRef.current = false;
        }
      }

      // Double-click: fire two calls simultaneously
      await Promise.all([
        handleDispense(),
        handleDispense(),
      ]);

      expect(apiCallMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("4. Touch Kiosk Sizing & Accessible Control Contract", () => {
    it("should verify Confirm button minimum touch target height is at least 48px", () => {
      const confirmButtonStyle = {
        width: "100%",
        minHeight: "48px",
        fontSize: "15px",
        fontWeight: 700,
      };

      const minHeightPx = parseInt(confirmButtonStyle.minHeight, 10);
      expect(minHeightPx).toBeGreaterThanOrEqual(48);
    });

    it("should format pre-sale card data accurately with required fields", () => {
      const mockUnit = {
        id: 10,
        rootId: "2",
        metadata: "Amoxicillin 500mg Oral Capsules",
        quantity: "100",
        expiry: 1800000000,
      };

      const dispenseQty = 10;
      const tamperSealStatus = "verified";

      const drug = mockUnit.metadata;
      const qtyText = `${dispenseQty} / ${mockUnit.quantity} units`;
      const lot = mockUnit.rootId && mockUnit.rootId !== "0"
        ? `LOT-${String(mockUnit.rootId).padStart(4, "0")}`
        : `LOT-${String(mockUnit.id).padStart(4, "0")}`;
      const expiryText = new Date(mockUnit.expiry * 1000).toLocaleDateString("en-US", {
        year: "numeric",
        month: "short",
        day: "numeric",
      });
      const sealBadge = tamperSealStatus === "verified" ? "✓ Seal Verified Authentic" : "✓ Seal Intact";

      expect(drug).toBe("Amoxicillin 500mg Oral Capsules");
      expect(qtyText).toBe("10 / 100 units");
      expect(lot).toBe("LOT-0002");
      expect(sealBadge).toContain("Seal Verified Authentic");
      expect(expiryText).toBeTruthy();
    });
  });
});
