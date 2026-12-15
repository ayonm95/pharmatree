import { ethers } from "ethers";

const DEFAULT_SEPOLIA_CHAIN_ID = 11155111;

function getConfiguredChainId(): number {
  const raw =
    process.env.NEXT_PUBLIC_CHAIN_ID ||
    process.env.SEPOLIA_CHAIN_ID ||
    String(DEFAULT_SEPOLIA_CHAIN_ID);
  const parsed = parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) ? parsed : DEFAULT_SEPOLIA_CHAIN_ID;
}

function getNetworkConfig(): { chainId: number; name: string } {
  const chainId = getConfiguredChainId();
  const name =
    chainId === 31337
      ? "hardhat"
      : chainId === 1337
      ? "localhost"
      : chainId === 11155111
      ? "sepolia"
      : "custom";
  return { chainId, name };
}

const PUBLIC_SEPOLIA_RPCS = [
  "https://ethereum-sepolia-rpc.publicnode.com",
  "https://sepolia.gateway.tenderly.co",
  "https://gateway.tenderly.co/public/sepolia",
];

function isLocalRpc(url: string): boolean {
  return (
    url.includes("127.0.0.1") ||
    url.includes("localhost") ||
    url.includes("0.0.0.0")
  );
}

function getRpcEndpoints(): string[] {
  const serverRpc = typeof window === "undefined"
    ? (process.env.SEPOLIA_RPC_URL?.trim() || process.env.RPC_URL?.trim())
    : undefined;
  const envUrl = process.env.NEXT_PUBLIC_RPC_URL?.trim();

  // If local RPC is specified, do not append public Sepolia fallbacks
  const isLocal = Boolean(
    (serverRpc && isLocalRpc(serverRpc)) || (envUrl && isLocalRpc(envUrl))
  );

  const rawList = [
    serverRpc,
    envUrl,
    ...(isLocal ? [] : PUBLIC_SEPOLIA_RPCS),
  ].filter((url): url is string => Boolean(url && url.startsWith("http")));

  return Array.from(new Set(rawList));
}

let cachedProvider: ethers.FallbackProvider | null = null;

export function resetFallbackProvider(): void {
  cachedProvider = null;
}

export const resetReadonlyProvider = resetFallbackProvider;

export function getFallbackProvider(): ethers.FallbackProvider {
  if (cachedProvider) return cachedProvider;

  const network = getNetworkConfig();
  const endpoints = getRpcEndpoints();
  const isLocal = endpoints.some(isLocalRpc);

  const customTimeout = process.env.RPC_STALL_TIMEOUT_MS
    ? parseInt(process.env.RPC_STALL_TIMEOUT_MS, 10)
    : NaN;

  const stallTimeout =
    Number.isFinite(customTimeout) && customTimeout > 0
      ? customTimeout
      : isLocal || process.env.NODE_ENV === "test"
      ? 5000
      : 750;

  const configs = endpoints.map((url, index) => {
    const jsonProvider = new ethers.JsonRpcProvider(
      url,
      network,
      {
        staticNetwork: true,
        batchMaxCount: 1, // Prevent large JSON-RPC array batches that trigger -32005 rate limits on free tiers
      }
    );

    return {
      provider: jsonProvider,
      priority: index + 1,
      weight: 1,
      stallTimeout,
    };
  });

  cachedProvider = new ethers.FallbackProvider(configs, network, {
    quorum: 1,
  });

  return cachedProvider;
}

export const getReadonlyProvider = getFallbackProvider;

let cachedLogProviders: ethers.JsonRpcProvider[] | null = null;

/**
 * One plain provider per endpoint, tried in order for event reads.
 * FallbackProvider returns the first endpoint's error for eth_getLogs (for example a
 * public node that has pruned old logs), so log reads walk the list themselves.
 */
export function getLogProviders(): ethers.JsonRpcProvider[] {
  if (cachedLogProviders) return cachedLogProviders;
  const network = getNetworkConfig();
  cachedLogProviders = getRpcEndpoints().map(
    (url) => new ethers.JsonRpcProvider(url, network, { staticNetwork: true, batchMaxCount: 1 })
  );
  return cachedLogProviders;
}

export const readonlyProvider = getFallbackProvider();

