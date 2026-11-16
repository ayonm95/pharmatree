import path from "node:path";
import fs from "node:fs";
import { ethers } from "ethers";

export interface LocalDeploymentResult {
  pharmaTreeAddress: string;
  forwarderAddress: string;
  adminAddress: string;
  manufacturerAddress: string;
}

const HARDHAT_ACCOUNT_0_PK =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const HARDHAT_ACCOUNT_1_ADDR =
  "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

function loadArtifact(contractName: string) {
  const artifactPath = path.resolve(
    __dirname,
    `../artifacts/contracts/${contractName}.sol/${contractName}.json`
  );
  if (!fs.existsSync(artifactPath)) {
    throw new Error(`Artifact not found at ${artifactPath}. Run 'npm --prefix backend run compile' first.`);
  }
  return JSON.parse(fs.readFileSync(artifactPath, "utf8"));
}

export async function deployLocal(
  rpcUrl = "http://127.0.0.1:8545",
  adminPrivateKey = HARDHAT_ACCOUNT_0_PK,
  manufacturerAddress = HARDHAT_ACCOUNT_1_ADDR
): Promise<LocalDeploymentResult> {
  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const adminWallet = new ethers.Wallet(adminPrivateKey, provider);
  const adminAddress = await adminWallet.getAddress();

  const forwarderArtifact = loadArtifact("PharmaTreeForwarder");
  const pharmaTreeArtifact = loadArtifact("PharmaTree");

  let currentNonce = await provider.getTransactionCount(adminAddress, "latest");

  // 1. Deploy Trusted ERC2771 Forwarder
  const forwarderFactory = new ethers.ContractFactory(
    forwarderArtifact.abi,
    forwarderArtifact.bytecode,
    adminWallet
  );
  const forwarder = (await forwarderFactory.deploy("PharmaTreeForwarder", {
    nonce: currentNonce++,
  })) as ethers.BaseContract;
  await forwarder.waitForDeployment();
  const forwarderAddress = await forwarder.getAddress();

  // 2. Deploy PharmaTree with trusted forwarder
  const pharmaTreeFactory = new ethers.ContractFactory(
    pharmaTreeArtifact.abi,
    pharmaTreeArtifact.bytecode,
    adminWallet
  );
  const pharmaTree = (await pharmaTreeFactory.deploy(forwarderAddress, {
    nonce: currentNonce++,
  })) as ethers.BaseContract;
  await pharmaTree.waitForDeployment();
  const pharmaTreeAddress = await pharmaTree.getAddress();

  // 3. Grant MANUFACTURER_ROLE to Hardhat Account #1
  const contract = new ethers.Contract(pharmaTreeAddress, pharmaTreeArtifact.abi, adminWallet);
  const isMfr = await contract.isManufacturer(manufacturerAddress);
  if (!isMfr) {
    const tx = await contract.addManufacturer(manufacturerAddress, {
      nonce: currentNonce++,
    });
    await tx.wait();
  }

  return {
    pharmaTreeAddress,
    forwarderAddress,
    adminAddress,
    manufacturerAddress,
  };
}

if (require.main === module) {
  deployLocal()
    .then((result) => {
      console.log("Local deployment complete:");
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error("Local deployment failed:", err);
      process.exit(1);
    });
}
