// frontend/src/lib/v3/operationMachine.ts
//
// Generalized dispense-style client state machine for PharmaTree v3 operations
// (ship, receive, sell, seal, cancel_shipment, add_units, remove_units, etc.).
//
// Preserved safety invariants (matching dispenseMachine.ts):
//   1. "confirmed" is reachable ONLY from an authoritative success for the
//      current attempt: SERVER_OK, or STATUS_RESOLVED("confirmed") after unknown.
//      A timer tick (STEP) can NEVER confirm an operation.
//   2. STEP is cosmetic progress (1 -> 2 -> 3) and never changes state kind.
//   3. A client timeout, network error (status undefined), or 5xx error enters
//      "unknown", blocking retries until resolved via operation status check.
//      Only an explicit `outcome === "not_executed"` from the server indicates
//      pre-broadcast failure (safe to retry when 5xx or 429).
//   4. Late responses for an older attemptId are ignored.
//   5. Confirmed or failed operations clear only via RESET (never from unknown/in_flight).

export type OperationKind =
  | "ship"
  | "receive"
  | "sell"
  | "seal"
  | "cancel_shipment"
  | "create_batch"
  | "register_units"
  | "create_box"
  | "add_units"
  | "remove_units"
  | "quarantine"
  | "release_quarantine"
  | "recall"
  | (string & {});

export type OperationState =
  | { kind: "idle"; op?: OperationKind }
  | {
      kind: "in_flight";
      op?: OperationKind;
      attemptId: number;
      step: 1 | 2 | 3;
      idempotencyKey?: string;
    }
  | {
      kind: "unknown";
      op?: OperationKind;
      attemptId: number;
      reason: string;
      idempotencyKey?: string;
      txHash?: string;
    }
  | {
      kind: "confirmed";
      op?: OperationKind;
      attemptId: number;
      txHash?: string;
      payload?: Record<string, unknown>;
    }
  | {
      kind: "failed";
      op?: OperationKind;
      attemptId: number;
      code: string;
      retryable: boolean;
      message?: string;
    };

export type OperationAction =
  | {
      type: "START";
      attemptId: number;
      op?: OperationKind;
      idempotencyKey?: string;
    }
  | { type: "STEP"; attemptId: number }
  | {
      type: "SERVER_OK";
      attemptId: number;
      txHash?: string;
      payload?: Record<string, unknown>;
    }
  | {
      type: "SERVER_ERROR";
      attemptId: number;
      status?: number;
      code?: string;
      outcome?: "not_executed";
      message?: string;
    }
  | { type: "TIMEOUT"; attemptId: number }
  | {
      type: "STATUS_RESOLVED";
      attemptId: number;
      outcome: "confirmed" | "failed";
      txHash?: string;
      code?: string;
      message?: string;
      payload?: Record<string, unknown>;
    }
  | { type: "RESET"; op?: OperationKind };

export function createInitialOperationState(op?: OperationKind): OperationState {
  return op !== undefined ? { kind: "idle", op } : { kind: "idle" };
}

export function classifyOperationError(
  status?: number,
  outcome?: "not_executed"
): "failed" | "unknown" {
  if (outcome === "not_executed") return "failed";
  if (status === undefined) return "unknown";
  if (status >= 500) return "unknown";
  return "failed";
}

export function canStartOperation(s: OperationState): boolean {
  return s.kind === "idle" || (s.kind === "failed" && s.retryable);
}

function beginAttempt(
  attemptId: number,
  op?: OperationKind,
  idempotencyKey?: string
): OperationState {
  return {
    kind: "in_flight",
    ...(op !== undefined ? { op } : {}),
    attemptId,
    step: 1,
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
  };
}

export function operationReducer(
  s: OperationState,
  a: OperationAction
): OperationState {
  if (a.type === "START") {
    const nextOp = a.op ?? s.op;
    if (s.kind === "idle") {
      return beginAttempt(a.attemptId, nextOp, a.idempotencyKey);
    }
    if (canStartOperation(s) && s.kind === "failed" && a.attemptId > s.attemptId) {
      return beginAttempt(a.attemptId, nextOp, a.idempotencyKey);
    }
    return s;
  }

  if (a.type === "RESET") {
    return s.kind === "confirmed" || s.kind === "failed"
      ? createInitialOperationState(a.op ?? s.op)
      : s;
  }

  if (s.kind === "idle" || a.attemptId !== s.attemptId) {
    return s;
  }

  switch (a.type) {
    case "STEP":
      return s.kind === "in_flight" && s.step < 3
        ? { ...s, step: (s.step + 1) as 2 | 3 }
        : s;

    case "TIMEOUT":
      return s.kind === "in_flight"
        ? {
            kind: "unknown",
            ...(s.op !== undefined ? { op: s.op } : {}),
            attemptId: s.attemptId,
            reason: "TIMEOUT",
            ...(s.idempotencyKey !== undefined ? { idempotencyKey: s.idempotencyKey } : {}),
          }
        : s;

    case "SERVER_OK":
      return s.kind === "in_flight" || s.kind === "unknown"
        ? {
            kind: "confirmed",
            ...(s.op !== undefined ? { op: s.op } : {}),
            attemptId: s.attemptId,
            ...(a.txHash !== undefined ? { txHash: a.txHash } : {}),
            ...(a.payload !== undefined ? { payload: a.payload } : {}),
          }
        : s;

    case "SERVER_ERROR": {
      if (s.kind !== "in_flight" && s.kind !== "unknown") return s;
      if (classifyOperationError(a.status, a.outcome) === "unknown") {
        return s.kind === "unknown"
          ? s
          : {
              kind: "unknown",
              ...(s.op !== undefined ? { op: s.op } : {}),
              attemptId: s.attemptId,
              reason: a.code ?? "NETWORK",
              ...(s.idempotencyKey !== undefined ? { idempotencyKey: s.idempotencyKey } : {}),
            };
      }
      return {
        kind: "failed",
        ...(s.op !== undefined ? { op: s.op } : {}),
        attemptId: s.attemptId,
        code: a.code ?? (a.status === undefined ? "NOT_EXECUTED" : `HTTP_${a.status}`),
        retryable: a.status === 429 || (a.outcome === "not_executed" && (a.status ?? 0) >= 500),
        ...(a.message !== undefined ? { message: a.message } : {}),
      };
    }

    case "STATUS_RESOLVED": {
      if (s.kind !== "unknown") return s;
      if (a.outcome === "confirmed") {
        return {
          kind: "confirmed",
          ...(s.op !== undefined ? { op: s.op } : {}),
          attemptId: s.attemptId,
          ...(a.txHash !== undefined ? { txHash: a.txHash } : s.txHash !== undefined ? { txHash: s.txHash } : {}),
          ...(a.payload !== undefined ? { payload: a.payload } : {}),
        };
      }
      return {
        kind: "failed",
        ...(s.op !== undefined ? { op: s.op } : {}),
        attemptId: s.attemptId,
        code: a.code ?? "NOT_EXECUTED",
        retryable: true,
        ...(a.message !== undefined ? { message: a.message } : {}),
      };
    }

    default:
      return s;
  }
}
