// The browser wallet (MetaMask or any EIP-1193 provider).
import { ethers } from "ethers";
import { CHAIN_ID, CHAIN_NAME } from "./config";

export function getEthereum(): any {
  if (typeof window === "undefined") return null;
  const eth = (window as any).ethereum;
  if (!eth) return null;
  if (Array.isArray(eth.providers)) {
    return (
      eth.providers.find((p: any) => p.isMetaMask && !p.isPhantom && !p.isCoinbaseWallet && !p.isBraveWallet) ??
      eth.providers[0]
    );
  }
  return eth;
}

export async function ensureChain(eth: any): Promise<void> {
  const target = `0x${CHAIN_ID.toString(16)}`;
  if (BigInt(await eth.request({ method: "eth_chainId" })) === CHAIN_ID) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: target }] });
  } catch (error: any) {
    if (error?.code !== 4902 && !String(error?.message).toLowerCase().includes("unrecognized chain")) throw error;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [
        {
          chainId: target,
          chainName: CHAIN_NAME,
          nativeCurrency: { name: "SepoliaETH", symbol: "ETH", decimals: 18 },
          rpcUrls: ["https://ethereum-sepolia-rpc.publicnode.com"],
          blockExplorerUrls: ["https://sepolia.etherscan.io"],
        },
      ],
    });
  }
  if (BigInt(await eth.request({ method: "eth_chainId" })) !== CHAIN_ID) {
    throw new Error(`Switch your wallet to ${CHAIN_NAME}.`);
  }
}

export async function getSigner(address: string): Promise<ethers.Signer> {
  const eth = getEthereum();
  if (!eth) throw new Error("No wallet found. Install MetaMask and refresh.");
  await ensureChain(eth);
  return new ethers.BrowserProvider(eth, "any").getSigner(address);
}
