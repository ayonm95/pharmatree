// frontend/src/lib/pos/dispenseMachine.ts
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
  | { type: "SERVER_ERROR"; attemptId: number; status?: number; code?: string }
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

export function classifyError(status?: number): "failed" | "unknown" {
  if (status === undefined) return "unknown";
  if (status >= 500) return "unknown";
  return "failed";
}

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
    return s;
  }

  if (e.type === "RESET") {
    return s.kind === "confirmed" || s.kind === "failed" ? { kind: "idle" } : s;
  }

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
      if (classifyError(e.status) === "unknown") {
        return s.kind === "unknown"
          ? s
          : { kind: "unknown", attemptId: s.attemptId, reason: e.code ?? "NETWORK" };
      }
      return {
        kind: "failed",
        attemptId: s.attemptId,
        code: e.code ?? `HTTP_${e.status}`,
        retryable: e.status === 429,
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
            retryable: true,
          };

    default:
      return s;
  }
}
