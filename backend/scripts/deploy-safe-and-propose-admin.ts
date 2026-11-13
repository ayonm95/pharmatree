import { ethers } from "hardhat";
import * as dotenv from "dotenv";

dotenv.config();

const SAFE_PROXY_FACTORY_V130 = "0xa6B71E26C5e0845f74c812102Ca7114b6a896AB2";
const SAFE_MASTER_COPY_V130 = "0xd9Db270c1B5E3Bd161E8c8503c55cEABeE709552";
const COMPATIBILITY_FALLBACK_HANDLER = "0xf48f2B2d2a534e402487b3ee7C18c33Aec0Fe5e4";
const KNOWN_SAFE_ADDRESS = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";

const SAFE_FACTORY_ABI = [
  "function createProxyWithNonce(address _singleton, bytes memory initializer, uint256 saltNonce) public returns (address proxy)",
  "event ProxyCreation(address proxy, address singleton)"
];

const SAFE_ABI = [
  "function setup(address[] calldata _owners, uint256 _threshold, address to, bytes calldata data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver) external",
  "function getOwners() public view returns (address[])",
  "function getThreshold() public view returns (uint256)",
  "function isOwner(address owner) public view returns (bool)"
];

const PHARMA_TREE_ABI = [
  "function admin() view returns (address)",
  "function pendingAdmin() view returns (address)",
  "function proposeNewAdmin(address _newAdmin) external",
  "function acceptAdmin() external",
  "function hasRole(bytes32 role, address account) view returns (bool)"
];

async function main() {
  console.log("====================================================");
  console.log("  PharmaTree: Safe 2-of-3 Multisig Admin Handover   ");
  console.log("====================================================");

  const [signer] = await ethers.getSigners();
  console.log(`Executing from Wallet: ${signer.address}`);

  const contractAddress = process.env.SEPOLIA_CONTRACT_ADDRESS || "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
  console.log(`PharmaTree Contract: ${contractAddress}`);

  let safeAddress = process.env.SAFE_ADDRESS || KNOWN_SAFE_ADDRESS;
  const existingCode = await ethers.provider.getCode(safeAddress);

  const owners = [
    ethers.getAddress("0x65371f0ddFa0AD6e7655243cD2A2567328EA1537"),
    ethers.getAddress("0xe88a5608B536BCc9d557823234BacA9a00F2540B"),
    ethers.getAddress("0x1589df48e9F04926E260Bf813c42dFb4a71893A3"),
  ];
  const threshold = 2;

  if (existingCode && existingCode.length > 2) {
    console.log(`\nExisting Safe detected on Sepolia at ${safeAddress}.`);
  } else {
    console.log("\nConfiguring Gnosis Safe 2-of-3 with Signers:");
    owners.forEach((owner, idx) => console.log(`  [${idx + 1}] ${owner}`));
    console.log(`  Threshold: ${threshold} of ${owners.length}`);

    const safeIface = new ethers.Interface(SAFE_ABI);
    const initializer = safeIface.encodeFunctionData("setup", [
      owners,
      threshold,
      ethers.ZeroAddress,
      "0x",
      COMPATIBILITY_FALLBACK_HANDLER,
      ethers.ZeroAddress,
      0,
      ethers.ZeroAddress,
    ]);

    const factory = new ethers.Contract(SAFE_PROXY_FACTORY_V130, SAFE_FACTORY_ABI, signer);
    const saltNonce = Date.now();

    console.log("\nSimulating Safe deployment via CREATE2...");
    safeAddress = await factory.createProxyWithNonce.staticCall(
      SAFE_MASTER_COPY_V130,
      initializer,
      saltNonce
    );
    console.log(`Predicted Safe Address: ${safeAddress}`);

    console.log("\nSubmitting Safe deployment transaction on Sepolia...");
    const deployTx = await factory.createProxyWithNonce(
      SAFE_MASTER_COPY_V130,
      initializer,
      saltNonce
    );
    console.log(`Deployment Tx: ${deployTx.hash}`);
    const receipt = await deployTx.wait(1);
    console.log(`✅ Safe deployed in block ${receipt?.blockNumber}!`);
  }

  // Verify Safe on-chain state
  const safe = new ethers.Contract(safeAddress, SAFE_ABI, signer);
  const onChainOwners = await safe.getOwners();
  const onChainThreshold = await safe.getThreshold();
  console.log(`\nVerified On-Chain Safe State:`);
  console.log(`  Safe Address: ${safeAddress}`);
  console.log(`  Owners: ${onChainOwners.join(", ")}`);
  console.log(`  Threshold: ${onChainThreshold.toString()}`);

  // Inspect and manage PharmaTree admin state
  const pharmaTree = new ethers.Contract(contractAddress, PHARMA_TREE_ABI, signer);
  const currentAdmin = await pharmaTree.admin();
  const pendingAdmin = await pharmaTree.pendingAdmin();

  console.log(`\nCurrent PharmaTree Admin: ${currentAdmin}`);
  console.log(`Current PharmaTree Pending Admin: ${pendingAdmin}`);

  if (currentAdmin.toLowerCase() === safeAddress.toLowerCase()) {
    console.log(`\n🎉 Safe (${safeAddress}) is already the active admin on PharmaTree!`);
    return { safeAddress, status: "already_admin" };
  }

  if (pendingAdmin.toLowerCase() === safeAddress.toLowerCase()) {
    console.log(`\n🎉 Safe (${safeAddress}) is already the pending admin on PharmaTree! Awaiting acceptAdmin.`);
    return { safeAddress, status: "pending_acceptance" };
  }

  if (currentAdmin.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(`Signer ${signer.address} is not the current admin (${currentAdmin})`);
  }

  console.log(`\nProposing Safe (${safeAddress}) as new admin...`);
  const proposeTx = await pharmaTree.proposeNewAdmin(safeAddress);
  console.log(`Propose Tx: ${proposeTx.hash}`);
  const proposeReceipt = await proposeTx.wait(1);
  console.log(`✅ Admin transfer proposed in block ${proposeReceipt?.blockNumber}!`);

  const updatedPending = await pharmaTree.pendingAdmin();
  console.log(`\nPharmaTree On-Chain Status:`);
  console.log(`  Current Admin: ${currentAdmin}`);
  console.log(`  Pending Admin: ${updatedPending}`);
  console.log(`  Safe Address : ${safeAddress}`);

  return { safeAddress, status: "proposed" };
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Execution failed:", err);
    process.exit(1);
  });
