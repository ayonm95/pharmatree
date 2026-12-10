import sepoliaDeployments from "../../deployments/sepolia.json";

export type ContractVersion = "v2" | "v3";

interface DeploymentContractEntry {
  address?: string;
  deploymentBlock?: number | string;
  deploymentTx?: string;
}

interface DeploymentManifest {
  network?: string;
  chainId?: number | string;
  contracts?: {
    PharmaTree?: DeploymentContractEntry;
    PharmaTreeV3?: DeploymentContractEntry;
    PharmaTreeForwarder?: DeploymentContractEntry;
  };
  safeAdmin?: string;
  admin?: string;
  manufacturer?: string;
  handler?: string;
  pharmacy?: string;
  qaAuditor?: string;
  relayer?: string;
}

const manifest = (sepoliaDeployments || {}) as DeploymentManifest;

export const DEFAULT_FORWARDER_ADDRESS = "0x2d24b5b481d0981AE7904790e9d8BF4c162b6c8c";
export const DEFAULT_CHAIN_ID = 11155111;

export function getContractVersion(): ContractVersion {
  const raw =
    typeof process !== "undefined"
      ? typeof window === "undefined"
        ? process.env?.CONTRACT_VERSION
        : process.env?.CONTRACT_VERSION ?? process.env?.NEXT_PUBLIC_CONTRACT_VERSION
      : undefined;

  if (typeof raw === "string" && raw.trim().toLowerCase() === "v3") {
    return "v3";
  }
  return "v2";
}

export function isV3Enabled(): boolean {
  return getContractVersion() === "v3";
}

export function getChainId(): number {
  const raw =
    (typeof process !== "undefined"
      ? process.env?.NEXT_PUBLIC_CHAIN_ID || process.env?.SEPOLIA_CHAIN_ID
      : undefined) || manifest.chainId;

  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const parsed = Number.parseInt(String(raw).trim(), 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return DEFAULT_CHAIN_ID;
}

export function getV3ContractAddress(): string {
  const envAddr =
    typeof process !== "undefined"
      ? process.env?.NEXT_PUBLIC_PHARMA_TREE_V3_CONTRACT?.trim() ||
        process.env?.PHARMA_TREE_V3_CONTRACT?.trim() ||
        process.env?.SEPOLIA_V3_CONTRACT_ADDRESS?.trim()
      : undefined;

  if (envAddr) return envAddr;

  const manifestAddr = manifest.contracts?.PharmaTreeV3?.address;
  return typeof manifestAddr === "string" ? manifestAddr.trim() : "";
}

export function getV3DeploymentBlock(): number {
  const raw =
    (typeof process !== "undefined"
      ? process.env?.V3_DEPLOYMENT_BLOCK || process.env?.NEXT_PUBLIC_V3_DEPLOYMENT_BLOCK
      : undefined) ?? manifest.contracts?.PharmaTreeV3?.deploymentBlock;

  if (raw !== undefined && raw !== null && String(raw).trim() !== "") {
    const parsed = Number.parseInt(String(raw).trim(), 10);
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return 0;
}

export function getForwarderAddress(): string {
  const envAddr =
    typeof process !== "undefined"
      ? process.env?.NEXT_PUBLIC_TRUSTED_FORWARDER?.trim() ||
        process.env?.TRUSTED_FORWARDER?.trim()
      : undefined;

  if (envAddr) return envAddr;

  const manifestAddr = manifest.contracts?.PharmaTreeForwarder?.address;
  if (typeof manifestAddr === "string" && manifestAddr.trim()) {
    return manifestAddr.trim();
  }
  return DEFAULT_FORWARDER_ADDRESS;
}

export function getV3SafeAdminAddress(): string {
  const envAddr =
    typeof process !== "undefined"
      ? process.env?.SAFE_ADMIN_ADDRESS?.trim() || process.env?.V3_ADMIN_ADDRESS?.trim()
      : undefined;
  if (envAddr) return envAddr;

  const manifestAddr = manifest.safeAdmin || manifest.admin;
  return typeof manifestAddr === "string" ? manifestAddr.trim() : "";
}

export function getV3RoleActors(): {
  manufacturer: string;
  handler: string;
  dispenser: string;
  qa: string;
} {
  const p = typeof process !== "undefined" ? process.env : undefined;
  return {
    manufacturer: (p?.MANUFACTURER_ADDRESS || manifest.manufacturer || "").trim(),
    handler: (p?.HANDLER_ADDRESS || manifest.handler || manifest.pharmacy || "").trim(),
    dispenser: (p?.DISPENSER_ADDRESS || manifest.pharmacy || "").trim(),
    qa: (p?.QA_ADDRESS || manifest.qaAuditor || "").trim(),
  };
}
