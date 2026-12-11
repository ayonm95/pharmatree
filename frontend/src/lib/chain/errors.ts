// Plain-language messages for wallet and contract errors.
import { CHAIN_NAME, iface } from "./config";

const MESSAGES: Record<string, string> = {
  AccessControlUnauthorizedAccount: "This wallet does not have the role needed for this action.",
  UnauthorizedCaller: "This wallet is not allowed to do this.",
  InvalidReceiver: "That address cannot receive: it needs the Manufacturer or Handler role and must not be your own.",
  NotEffectiveOwner: "This wallet does not hold that pack.",
  NotBoxOwner: "This wallet does not hold that shipment.",
  UnitNotActive: "That pack is already sold or on hold.",
  UnitNotFound: "That pack code is not registered.",
  UnitNotQuarantined: "That pack is not on hold.",
  UnitExpired: "This batch has expired.",
  BatchIsRecalled: "This batch has been recalled.",
  BatchNotRecalled: "This batch is not recalled.",
  InvalidBoxState: "That shipment has already changed. Refresh and try again.",
  StaleShipment: "The sender changed this shipment. Refresh and check it again.",
  InvalidExpiry: "The expiry date must be in the future.",
  RecallClearDelayNotElapsed: "The 24 hour wait before clearing this recall has not finished.",
};

export function errorData(error: any): string | null {
  const data = error?.data ?? error?.info?.error?.data ?? error?.error?.data;
  return typeof data === "string" && data.length >= 10 ? data : (data?.data ?? null);
}

export function describeError(error: any): string {
  const code = error?.code ?? error?.info?.error?.code;
  if (code === "ACTION_REJECTED" || code === 4001) return "You rejected the request in your wallet.";
  if (code === "INSUFFICIENT_FUNDS") return `Not enough ${CHAIN_NAME} ETH to pay gas.`;

  const data = errorData(error);
  if (data) {
    try {
      const parsed = iface.parseError(data);
      if (parsed) return MESSAGES[parsed.name] ?? `The contract refused this: ${parsed.name}.`;
    } catch {
      // not one of ours
    }
  }
  return error?.shortMessage || error?.message || "The transaction failed.";
}
