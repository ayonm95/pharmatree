// frontend/src/lib/pos/dispenseMachine.ts
//
// Pure state machine for the POS sell/dispense flow. The modal becomes a dumb
// view of this state, and handleDispense only dispatches events.
//
// Safety rules (enforced by the reducer, checked by dispenseMachine.test.ts):
//   1. "confirmed" is reachable ONLY from an authoritative success for the
//      current attempt: SERVER_OK, or STATUS_RESOLVED(confirmed) after unknown.
//      A timer can never confirm a sale.
//   2. STEP is cosmetic progress. It never changes the kind of state.
//   3. A client timeout or a network/5xx error is NOT a failure. The relayer may
//      already have broadcast the transaction, so the outcome is "unknown", and a
//      new attempt is blocked until the status is resolved (no double sale).
//      The one exception: the server says so explicitly. A response that carries
//      outcome "not_executed" (a fail-closed 503 raised BEFORE anything was
//      broadcast) is a definite failure and may be retried. The machine trusts
//      only that explicit flag, never a bare error code, because the same code
//      (for example STORE_UNAVAILABLE) can also occur AFTER a broadcast.
//   4. Events carry an attemptId. Late responses from an older attempt are ignored.
//   5. A confirmed or failed sale is cleared only by RESET.

export type DispenseState =
  | { kind: "idle" }
  | { kind: "in_flight"; attemptId: number; step: 1 | 2 | 3 }
  | { kind: "unknown"; attemptId: number; reason: string }
  | { kind: "confirmed"; attemptId: number; txHash?: string }
  | { kind: "failed"; attemptId: number; code: string; retryable: boolean };

export type DispenseEvent =
  | { type: "START"; attemptId: number }
  | { type: "STEP"; attemptId: number } // cosmetic timer tick
  | { type: "SERVER_OK"; attemptId: number; txHash?: string }
  // status undefined means a network error with no HTTP response.
  // outcome "not_executed" must be sent by the server only on failures raised
  // before any broadcast (see rule 3).
  | {
      type: "SERVER_ERROR";
      attemptId: number;
      status?: number;
      code?: string;
      outcome?: "not_executed";
    }
  | { type: "TIMEOUT"; attemptId: number }
  | {
      type: "STATUS_RESOLVED";
      attemptId: number;
      outcome: "confirmed" | "failed";
      txHash?: string;
      code?: string;
    }
  | { type: "RESET" };

export const initialDispenseState: DispenseState = { kind: "idle" };

// ADAPT: align with the real API contract. 4xx responses are assumed to be
// rejections BEFORE anything was broadcast (401/403/404/409/429). If any 4xx can
// be returned after broadcast, add it to the unknown branch here.
export function classifyError(
  status?: number,
  outcome?: "not_executed",
): "failed" | "unknown" {
  if (outcome === "not_executed") return "failed"; // server guarantees no broadcast
  if (status === undefined) return "unknown";
  if (status >= 500) return "unknown";
  return "failed";
}

/**
 * True when handleDispense may send a new request. Guard the fetch with this:
 * the reducer can refuse a START, but it cannot stop a request already sent.
 */
export function canStart(s: DispenseState): boolean {
  return s.kind === "idle" || (s.kind === "failed" && s.retryable);
}

function begin(attemptId: number): DispenseState {
  return { kind: "in_flight", attemptId, step: 1 };
}

export function dispenseReducer(s: DispenseState, e: DispenseEvent): DispenseState {
  if (e.type === "START") {
    if (s.kind === "idle") return begin(e.attemptId);
    if (canStart(s) && s.kind === "failed" && e.attemptId > s.attemptId) {
      return begin(e.attemptId);
    }
    return s; // blocked: in flight, outcome unknown, confirmed, or non-retryable failure
  }

  if (e.type === "RESET") {
    return s.kind === "confirmed" || s.kind === "failed" ? { kind: "idle" } : s;
  }

  // Every remaining event belongs to one attempt and must match the current one.
  if (s.kind === "idle" || e.attemptId !== s.attemptId) return s;

  switch (e.type) {
    case "STEP":
      return s.kind === "in_flight" && s.step < 3
        ? { ...s, step: (s.step + 1) as 2 | 3 }
        : s;

    case "TIMEOUT":
      return s.kind === "in_flight"
        ? { kind: "unknown", attemptId: s.attemptId, reason: "TIMEOUT" }
        : s;

    case "SERVER_OK":
      return s.kind === "in_flight" || s.kind === "unknown"
        ? { kind: "confirmed", attemptId: s.attemptId, txHash: e.txHash }
        : s;

    case "SERVER_ERROR": {
      if (s.kind !== "in_flight" && s.kind !== "unknown") return s;
      if (classifyError(e.status, e.outcome) === "unknown") {
        return s.kind === "unknown"
          ? s
          : { kind: "unknown", attemptId: s.attemptId, reason: e.code ?? "NETWORK" };
      }
      return {
        kind: "failed",
        attemptId: s.attemptId,
        code: e.code ?? (e.status === undefined ? "NOT_EXECUTED" : `HTTP_${e.status}`),
        retryable: e.status === 429 || (e.outcome === "not_executed" && (e.status ?? 0) >= 500),
      };
    }

    case "STATUS_RESOLVED":
      if (s.kind !== "unknown") return s;
      return e.outcome === "confirmed"
        ? { kind: "confirmed", attemptId: s.attemptId, txHash: e.txHash }
        : {
            kind: "failed",
            attemptId: s.attemptId,
            code: e.code ?? "NOT_EXECUTED",
            retryable: true, // status check proved nothing was executed
          };

    default:
      return s;
  }
}
