// Sepolia testnet only. Grants DISPENSER_ROLE on PharmaTreeV3 through the Safe.
// Two Safe owners sign (manufacturer/deployer key and handler owner key, threshold 2 of 3).
// Keys are read from the local env file and are never printed.
// Run from backend/: node scripts/sepolia-grant-dispenser.js
const { ethers } = require("ethers");

const RPC = process.env.SEPOLIA_RPC_URL;
const SAFE = "0x0804201DF0d4Be73C24bf2dc1BADed2E14973811";
const V3 = "0xD656ac2d6888fBa8e84b71cDecCE0c72264f5e9B";
const HANDLER = "0xe88a5608B536BCc9d557823234BacA9a00F2540B";

const norm = (k) => {
  const v = (k || "").trim();
  return v.startsWith("0x") ? v : "0x" + v;
};

(async () => {
  const provider = new ethers.JsonRpcProvider(RPC);
  const keyManufacturer = new ethers.Wallet(norm(process.env.SEPOLIA_PRIVATE_KEY_MANUFACTURER), provider);
  const keyHandler = new ethers.Wallet(norm(process.env.SEPOLIA_PRIVATE_KEY_DISTRIBUTOR), provider);
  const owners = [keyManufacturer, keyHandler];

  const safe = new ethers.Contract(
    SAFE,
    [
      "function nonce() view returns (uint256)",
      "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
      "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool success)",
      "function getOwners() view returns (address[])",
    ],
    keyManufacturer
  );
  const v3 = new ethers.Contract(
    V3,
    [
      "function grantRole(bytes32 role,address account)",
      "function hasRole(bytes32 role,address account) view returns (bool)",
    ],
    keyManufacturer
  );

  const safeOwners = (await safe.getOwners()).map((a) => a.toLowerCase());
  for (const w of owners) {
    if (!safeOwners.includes(w.address.toLowerCase())) throw new Error("signing key is not a Safe owner");
  }

  const role = ethers.id("DISPENSER_ROLE");
  if (await v3.hasRole(role, HANDLER)) {
    console.log("DISPENSER_ROLE already granted to handler; nothing to do");
    return;
  }

  const data = v3.interface.encodeFunctionData("grantRole", [role, HANDLER]);
  const nonce = await safe.nonce();
  const hash = await safe.getTransactionHash(V3, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, nonce);

  // Safe requires signatures sorted by signer address ascending.
  const signed = owners
    .map((w) => {
      const sig = w.signingKey.sign(hash);
      return { addr: w.address.toLowerCase(), bytes: ethers.concat([sig.r, sig.s, ethers.toBeHex(sig.v, 1)]) };
    })
    .sort((a, b) => (a.addr < b.addr ? -1 : 1));
  const signatures = ethers.concat(signed.map((s) => s.bytes));

  const tx = await safe.execTransaction(
    V3, 0, data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, signatures,
    { gasLimit: 300000 }
  );
  const receipt = await tx.wait();
  const granted = await v3.hasRole(role, HANDLER);
  console.log("DISPENSER_ROLE safe nonce", nonce.toString(), "tx", tx.hash, "status", receipt.status, "hasRole", granted);
})().catch((e) => {
  console.error("ERR", e.shortMessage || e.message);
  process.exit(1);
});
