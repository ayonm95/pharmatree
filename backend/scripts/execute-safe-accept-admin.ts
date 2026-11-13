import { ethers } from "ethers";
import * as dotenv from "dotenv";

dotenv.config();

const SAFE_ADDRESS = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
const PHARMA_TREE_CONTRACT = "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";

const SAFE_ABI = [
  "function nonce() view returns (uint256)",
  "function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool success)",
  "function getOwners() view returns (address[])",
  "function getThreshold() view returns (uint256)"
];

const PHARMA_TREE_ABI = [
  "function admin() view returns (address)",
  "function pendingAdmin() view returns (address)",
  "function acceptAdmin() external",
  "function hasRole(bytes32 role, address account) view returns (bool)"
];

async function main() {
  console.log("====================================================");
  console.log("  PharmaTree: Safe 2-of-3 Multisig Admin Acceptance ");
  console.log("====================================================");

  const rpcUrl = process.env.SEPOLIA_RPC_URL;
  if (!rpcUrl) throw new Error("SEPOLIA_RPC_URL not configured");

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const signer1Key = process.env.SEPOLIA_PRIVATE_KEY_MANUFACTURER;
  const signer2Key = process.env.SEPOLIA_PRIVATE_KEY_DISTRIBUTOR;

  if (!signer1Key || !signer2Key) {
    throw new Error("Both SEPOLIA_PRIVATE_KEY_MANUFACTURER and SEPOLIA_PRIVATE_KEY_DISTRIBUTOR are required for 2-of-3 quorum");
  }

  const signer1 = new ethers.Wallet(signer1Key, provider);
  const signer2 = new ethers.Wallet(signer2Key, provider);

  const safe = new ethers.Contract(SAFE_ADDRESS, SAFE_ABI, signer1);
  const pharmaTree = new ethers.Contract(PHARMA_TREE_CONTRACT, PHARMA_TREE_ABI, provider);

  const currentAdmin = await pharmaTree.admin();
  const pendingAdmin = await pharmaTree.pendingAdmin();

  console.log(`Current Admin: ${currentAdmin}`);
  console.log(`Pending Admin: ${pendingAdmin}`);
  console.log(`Target Safe  : ${SAFE_ADDRESS}`);

  if (currentAdmin.toLowerCase() === SAFE_ADDRESS.toLowerCase()) {
    console.log("✅ Safe is ALREADY the admin on PharmaTree. Nothing to do.");
    return;
  }

  if (pendingAdmin.toLowerCase() !== SAFE_ADDRESS.toLowerCase()) {
    throw new Error(`Safe ${SAFE_ADDRESS} is not the pending admin on PharmaTree (${pendingAdmin})`);
  }

  const nonce = await safe.nonce();
  console.log(`Safe Nonce: ${nonce}`);

  const pharmaIface = new ethers.Interface(PHARMA_TREE_ABI);
  const data = pharmaIface.encodeFunctionData("acceptAdmin", []);

  const domain = {
    chainId: 11155111,
    verifyingContract: SAFE_ADDRESS,
  };

  const types = {
    SafeTx: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
      { name: "operation", type: "uint8" },
      { name: "safeTxGas", type: "uint256" },
      { name: "baseGas", type: "uint256" },
      { name: "gasPrice", type: "uint256" },
      { name: "gasToken", type: "address" },
      { name: "refundReceiver", type: "address" },
      { name: "nonce", type: "uint256" },
    ],
  };

  const message = {
    to: PHARMA_TREE_CONTRACT,
    value: 0,
    data,
    operation: 0,
    safeTxGas: 0,
    baseGas: 0,
    gasPrice: 0,
    gasToken: ethers.ZeroAddress,
    refundReceiver: ethers.ZeroAddress,
    nonce: Number(nonce),
  };

  // Sign EIP-712 payload with both signers
  const sig1 = await signer1.signTypedData(domain, types, message);
  const sig2 = await signer2.signTypedData(domain, types, message);

  // Gnosis Safe requires signatures ordered by ascending signer address
  const sortedSigners = [
    { addr: signer1.address.toLowerCase(), sig: sig1 },
    { addr: signer2.address.toLowerCase(), sig: sig2 },
  ].sort((a, b) => (a.addr < b.addr ? -1 : 1));

  const packedSignatures = sortedSigners[0].sig + sortedSigners[1].sig.slice(2);

  console.log("Executing acceptAdmin via Safe.execTransaction...");
  const tx = await safe.execTransaction(
    PHARMA_TREE_CONTRACT,
    0,
    data,
    0,
    0,
    0,
    0,
    ethers.ZeroAddress,
    ethers.ZeroAddress,
    packedSignatures
  );
  console.log(`Tx submitted: ${tx.hash}`);
  const receipt = await tx.wait(1);
  console.log(`✅ Tx mined in block ${receipt?.blockNumber}!`);

  const finalizedAdmin = await pharmaTree.admin();
  const finalizedPending = await pharmaTree.pendingAdmin();
  const isAdmin = await pharmaTree.hasRole(ethers.ZeroHash, SAFE_ADDRESS);

  console.log("\nFinalized On-Chain Status:");
  console.log(`  Admin       : ${finalizedAdmin}`);
  console.log(`  Pending     : ${finalizedPending}`);
  console.log(`  Is Safe Admin: ${isAdmin}`);
}

main().catch((err) => {
  console.error("Execution error:", err);
  process.exit(1);
});
