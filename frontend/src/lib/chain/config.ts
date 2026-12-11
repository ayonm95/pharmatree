// Where the app reads and writes. The contract address comes from the deployment manifest,
// so there is nothing to configure. A local Hardhat chain is used only for testing.
import manifest from "@/deployments/sepolia.json";
import abi from "./abi.json";
import { ethers } from "ethers";

const isLocal = process.env.NEXT_PUBLIC_CHAIN_ID === "31337";

export const CHAIN_ID = BigInt(isLocal ? 31337 : manifest.chainId);
export const CHAIN_NAME = isLocal ? "Local Hardhat" : "Sepolia";
export const CONTRACT_ADDRESS: string = isLocal
  ? (process.env.NEXT_PUBLIC_LOCAL_CONTRACT || "")
  : manifest.contracts.PharmaTreeV3.address;
export const DEPLOYMENT_BLOCK: number = isLocal ? 0 : manifest.contracts.PharmaTreeV3.deploymentBlock;

export const ABI = abi as ethers.InterfaceAbi;
export const iface = new ethers.Interface(ABI);

export const ROLES = {
  manufacturer: ethers.id("MANUFACTURER_ROLE"),
  handler: ethers.id("HANDLER_ROLE"),
  dispenser: ethers.id("DISPENSER_ROLE"),
  qa: ethers.id("QA_ROLE"),
} as const;

export type RoleName = keyof typeof ROLES;

export const ROLE_LABELS: Record<RoleName, string> = {
  manufacturer: "Manufacturer",
  handler: "Handler",
  dispenser: "Pharmacy (can sell)",
  qa: "Quality (QA)",
};

/** Most packs one batch or one transaction may carry (contract MAX_CHUNK_SIZE). */
export const MAX_PACKS = 100;
