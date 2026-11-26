// frontend/test/dispenseMachine.test.ts
import { describe, it, expect } from "vitest";
import {
  canStart,
  classifyError,
  dispenseReducer,
  initialDispenseState,
  type DispenseEvent,
  type DispenseState,
} from "../src/lib/pos/dispenseMachine";

function run(events: DispenseEvent[], from: DispenseState = initialDispenseState): DispenseState {
  return events.reduce(dispenseReducer, from);
}

const start = (attemptId = 1): DispenseEvent => ({ type: "START", attemptId });
const step = (attemptId = 1): DispenseEvent => ({ type: "STEP", attemptId });

describe("classifyError", () => {
  it("treats network errors and 5xx as unknown (the relayer may have broadcast)", () => {
    expect(classifyError(undefined)).toBe("unknown");
    expect(classifyError(500)).toBe("unknown");
    expect(classifyError(502)).toBe("unknown");
    expect(classifyError(504)).toBe("unknown");
  });
  it("trusts an explicit not_executed hint, even on a 5xx", () => {
    expect(classifyError(503, "not_executed")).toBe("failed");
    expect(classifyError(500, "not_executed")).toBe("failed");
  });
  it("never treats a bare 5xx as safe", () => {
    expect(classifyError(503)).toBe("unknown");
  });
  it("treats 4xx as a definite failure (rejected before execution)", () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      expect(classifyError(status)).toBe("failed");
    }
  });
});

describe("happy path", () => {
  it("only SERVER_OK confirms, and keeps the tx hash", () => {
    const s = run([start(), step(), step(), { type: "SERVER_OK", attemptId: 1, txHash: "0xabc" }]);
    expect(s).toEqual({ kind: "confirmed", attemptId: 1, txHash: "0xabc" });
  });
});

describe("timers never confirm a sale", () => {
  it("50 timer ticks stop at step 3 and stay in flight", () => {
    const s = run([start(), ...Array.from({ length: 50 }, () => step())]);
    expect(s).toEqual({ kind: "in_flight", attemptId: 1, step: 3 });
  });
  it("a late timer after a failure is ignored", () => {
    const failed = run([start(), { type: "SERVER_ERROR", attemptId: 1, status: 401 }]);
    expect(run([step(), step(), step()], failed)).toEqual(failed);
  });
  it("a late timer after confirmation is ignored", () => {
    const done = run([start(), { type: "SERVER_OK", attemptId: 1 }]);
    expect(run([step(), step()], done)).toEqual(done);
  });
  it("a timer for an older attempt does not advance the current one", () => {
    const retrying = run([
      start(1),
      { type: "SERVER_ERROR", attemptId: 1, status: 429 },
      start(2),
    ]);
    expect(run([step(1), step(1)], retrying)).toEqual({ kind: "in_flight", attemptId: 2, step: 1 });
  });
});

describe("error classes", () => {
  for (const status of [400, 401, 403, 404, 409]) {
    it(`HTTP ${status} fails, is not retryable, and blocks a new attempt until RESET`, () => {
      const failed = run([start(), { type: "SERVER_ERROR", attemptId: 1, status }]);
      expect(failed.kind).toBe("failed");
      expect(run([start(2)], failed)).toEqual(failed);
      expect(run([{ type: "RESET" }, start(2)], failed).kind).toBe("in_flight");
    });
  }
  it("HTTP 429 fails but allows a new attempt with a higher id", () => {
    const failed = run([start(), { type: "SERVER_ERROR", attemptId: 1, status: 429 }]);
    expect(failed).toEqual({ kind: "failed", attemptId: 1, code: "HTTP_429", retryable: true });
    expect(run([start(2)], failed)).toEqual({ kind: "in_flight", attemptId: 2, step: 1 });
    expect(run([start(1)], failed)).toEqual(failed); // not a higher id
  });
  for (const status of [500, 502, undefined]) {
    it(`status ${String(status)} leaves the outcome unknown, not failed`, () => {
      const s = run([start(), { type: "SERVER_ERROR", attemptId: 1, status }]);
      expect(s.kind).toBe("unknown");
    });
  }
  it("a 503 flagged not_executed fails, keeps its code, and allows a retry", () => {
    const failed = run([
      start(),
      { type: "SERVER_ERROR", attemptId: 1, status: 503, code: "STORE_UNAVAILABLE", outcome: "not_executed" },
    ]);
    expect(failed).toEqual({ kind: "failed", attemptId: 1, code: "STORE_UNAVAILABLE", retryable: true });
    expect(run([start(2)], failed).kind).toBe("in_flight");
  });
  it("the same 503 code WITHOUT the hint stays unknown (it may have happened after broadcast)", () => {
    const s = run([start(), { type: "SERVER_ERROR", attemptId: 1, status: 503, code: "STORE_UNAVAILABLE" }]);
    expect(s.kind).toBe("unknown");
  });
  it("a gateway timeout (504, no hint) stays unknown", () => {
    expect(run([start(), { type: "SERVER_ERROR", attemptId: 1, status: 504 }]).kind).toBe("unknown");
  });
  it("a client timeout leaves the outcome unknown", () => {
    expect(run([start(), { type: "TIMEOUT", attemptId: 1 }]).kind).toBe("unknown");
  });
});

describe("unknown outcome", () => {
  const unknown = run([start(), { type: "TIMEOUT", attemptId: 1 }]);

  it("blocks a new attempt (no double sale) and RESET", () => {
    expect(run([start(2)], unknown)).toEqual(unknown);
    expect(run([{ type: "RESET" }], unknown)).toEqual(unknown);
  });
  it("a late authoritative success confirms", () => {
    expect(run([{ type: "SERVER_OK", attemptId: 1 }], unknown).kind).toBe("confirmed");
  });
  it("a late 4xx fails", () => {
    expect(run([{ type: "SERVER_ERROR", attemptId: 1, status: 409 }], unknown).kind).toBe("failed");
  });
  it("a late 503 flagged not_executed resolves it to failed", () => {
    const s = run([{ type: "SERVER_ERROR", attemptId: 1, status: 503, outcome: "not_executed" }], unknown);
    expect(s.kind).toBe("failed");
  });
  it("a later 5xx keeps it unknown", () => {
    expect(run([{ type: "SERVER_ERROR", attemptId: 1, status: 503 }], unknown)).toEqual(unknown);
  });
  it("status check can resolve to confirmed", () => {
    const s = run([{ type: "STATUS_RESOLVED", attemptId: 1, outcome: "confirmed", txHash: "0x1" }], unknown);
    expect(s).toEqual({ kind: "confirmed", attemptId: 1, txHash: "0x1" });
  });
  it("status check can resolve to failed, which then allows a retry", () => {
    const s = run([{ type: "STATUS_RESOLVED", attemptId: 1, outcome: "failed" }], unknown);
    expect(s).toEqual({ kind: "failed", attemptId: 1, code: "NOT_EXECUTED", retryable: true });
    expect(run([start(2)], s).kind).toBe("in_flight");
  });
  it("STATUS_RESOLVED is ignored unless the outcome is unknown", () => {
    const flying = run([start()]);
    expect(run([{ type: "STATUS_RESOLVED", attemptId: 1, outcome: "confirmed" }], flying)).toEqual(flying);
  });
});

describe("stale responses", () => {
  it("a late success from attempt 1 cannot confirm attempt 2", () => {
    const s = run([
      start(1),
      { type: "SERVER_ERROR", attemptId: 1, status: 429 },
      start(2),
      { type: "SERVER_OK", attemptId: 1 },
    ]);
    expect(s).toEqual({ kind: "in_flight", attemptId: 2, step: 1 });
  });
  it("a success for an attempt that never started is ignored", () => {
    expect(run([{ type: "SERVER_OK", attemptId: 7 }])).toEqual(initialDispenseState);
  });
});

describe("canStart guard", () => {
  const states: DispenseState[] = [
    { kind: "idle" },
    { kind: "in_flight", attemptId: 1, step: 2 },
    { kind: "unknown", attemptId: 1, reason: "TIMEOUT" },
    { kind: "confirmed", attemptId: 1 },
    { kind: "failed", attemptId: 1, code: "HTTP_429", retryable: true },
    { kind: "failed", attemptId: 1, code: "HTTP_409", retryable: false },
  ];
  for (const s of states) {
    it(`agrees with the reducer in state ${s.kind}${"retryable" in s ? ` (retryable=${s.retryable})` : ""}`, () => {
      const started = dispenseReducer(s, { type: "START", attemptId: 99 }).kind === "in_flight";
      expect(canStart(s)).toBe(started && s.kind !== "in_flight");
    });
  }
});

describe("confirmed sales", () => {
  it("cannot be restarted without RESET", () => {
    const done = run([start(), { type: "SERVER_OK", attemptId: 1 }]);
    expect(run([start(2)], done)).toEqual(done);
    expect(run([{ type: "RESET" }, start(2)], done).kind).toBe("in_flight");
  });
});

// ---------------------------------------------------------------------------
// Model checking: every short event sequence is checked against an oracle that
// is written independently of the reducer.
// ---------------------------------------------------------------------------

function violation(s: DispenseState, e: DispenseEvent, n: DispenseState): string | null {
  const sameAttempt = e.type !== "RESET" && s.kind !== "idle" && e.attemptId === s.attemptId;

  // 1. confirmed only via an authoritative success for the current attempt
  if (n.kind === "confirmed" && s.kind !== "confirmed") {
    const ok =
      sameAttempt &&
      ((e.type === "SERVER_OK" && (s.kind === "in_flight" || s.kind === "unknown")) ||
        (e.type === "STATUS_RESOLVED" && e.outcome === "confirmed" && s.kind === "unknown"));
    if (!ok) return "confirmed without authoritative success";
  }
  // 2. the cosmetic timer never changes the kind and never moves backwards
  if (e.type === "STEP") {
    if (n.kind !== s.kind) return "timer changed the kind of state";
    if (n.kind === "in_flight" && s.kind === "in_flight" && n.step < s.step) return "step went backwards";
  }
  // 3. events for another attempt never change state
  if (e.type !== "START" && e.type !== "RESET" && s.kind !== "idle" && !sameAttempt && n !== s) {
    return "stale event changed state";
  }
  // 4. no second attempt while in flight or while the outcome is unknown
  if (e.type === "START" && (s.kind === "in_flight" || s.kind === "unknown") && n !== s) {
    return "START allowed while a sale may be executing";
  }
  // 5. a finished sale only leaves via RESET (or a retryable failure via START)
  if (s.kind === "confirmed" && n.kind !== "confirmed" && e.type !== "RESET") {
    return "left confirmed without RESET";
  }
  // 6. classification policy
  if (e.type === "TIMEOUT" && sameAttempt && s.kind === "in_flight" && n.kind !== "unknown") {
    return "timeout did not become unknown";
  }
  if (e.type === "SERVER_ERROR" && sameAttempt && s.kind === "in_flight") {
    const wantUnknown = (e.status === undefined || e.status >= 500) && e.outcome !== "not_executed";
    if (wantUnknown && n.kind !== "unknown") return "5xx/network error did not become unknown";
    if (!wantUnknown && n.kind !== "failed") return "4xx did not become failed";
  }
  // 7. canStart must predict whether a START with a higher id is accepted
  if (e.type === "START") {
    const higher = s.kind === "idle" || e.attemptId > s.attemptId;
    if (higher && canStart(s) !== (n !== s)) return "canStart disagrees with the reducer";
  }
  // 8. step range
  if (n.kind === "in_flight" && (n.step < 1 || n.step > 3)) return "step out of range";
  return null;
}

const ATTEMPTS = [1, 2];
const ALPHABET: DispenseEvent[] = [
  { type: "RESET" },
  ...ATTEMPTS.flatMap((a): DispenseEvent[] => [
    { type: "START", attemptId: a },
    { type: "STEP", attemptId: a },
    { type: "TIMEOUT", attemptId: a },
    { type: "SERVER_OK", attemptId: a },
    { type: "SERVER_ERROR", attemptId: a, status: 429 },
    { type: "SERVER_ERROR", attemptId: a, status: 409 },
    { type: "SERVER_ERROR", attemptId: a, status: 500 },
    { type: "SERVER_ERROR", attemptId: a, status: 503, outcome: "not_executed" },
    { type: "SERVER_ERROR", attemptId: a },
    { type: "STATUS_RESOLVED", attemptId: a, outcome: "confirmed" },
    { type: "STATUS_RESOLVED", attemptId: a, outcome: "failed" },
  ]),
];

describe("model checking", () => {
  it("holds for every event sequence up to length 4", () => {
    let transitions = 0;
    const explore = (s: DispenseState, depth: number, trace: DispenseEvent[]): void => {
      for (const e of ALPHABET) {
        const n = dispenseReducer(s, e);
        transitions++;
        const v = violation(s, e, n);
        if (v) throw new Error(`${v}: ${JSON.stringify([...trace, e])}`);
        if (depth > 1) explore(n, depth - 1, [...trace, e]);
      }
    };
    explore(initialDispenseState, 4, []);
    expect(transitions > 100000).toBe(true); // sanity: the search really ran
  }, 30_000);

  it("holds for 50,000 seeded random sequences of length 15", () => {
    let seed = 20261124;
    const rand = () => {
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    for (let i = 0; i < 50000; i++) {
      let s: DispenseState = initialDispenseState;
      const trace: DispenseEvent[] = [];
      for (let j = 0; j < 15; j++) {
        const e = ALPHABET[Math.floor(rand() * ALPHABET.length)];
        const n = dispenseReducer(s, e);
        trace.push(e);
        const v = violation(s, e, n);
        if (v) throw new Error(`${v}: ${JSON.stringify(trace)}`);
        s = n;
      }
    }
    expect(true).toBe(true);
  }, 30_000);
});
