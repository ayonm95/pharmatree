import fs from "fs";
import path from "path";

const MAX_EIP170_BYTES = 24576;

function main() {
  const artifactPath = path.join(
    __dirname,
    "..",
    "artifacts",
    "contracts",
    "PharmaTreeV3.sol",
    "PharmaTreeV3.json"
  );

  if (!fs.existsSync(artifactPath)) {
    console.error(`Artifact not found: ${artifactPath}. Run 'npm --prefix backend run compile' first.`);
    process.exit(1);
  }

  const artifact = JSON.parse(fs.readFileSync(artifactPath, "utf8"));
  const deployedBytecode: string = artifact.deployedBytecode || "";
  const creationBytecode: string = artifact.bytecode || "";

  const deployedBytes = deployedBytecode.startsWith("0x")
    ? (deployedBytecode.length - 2) / 2
    : deployedBytecode.length / 2;
  const creationBytes = creationBytecode.startsWith("0x")
    ? (creationBytecode.length - 2) / 2
    : creationBytecode.length / 2;

  const remaining = MAX_EIP170_BYTES - deployedBytes;
  const pct = ((deployedBytes / MAX_EIP170_BYTES) * 100).toFixed(2);

  console.log(`PharmaTreeV3 Bytecode Size Report`);
  console.log(`=================================`);
  console.log(`Creation bytecode size : ${creationBytes} bytes`);
  console.log(`Runtime bytecode size  : ${deployedBytes} bytes`);
  console.log(`EIP-170 limit          : ${MAX_EIP170_BYTES} bytes`);
  console.log(`Headroom remaining     : ${remaining} bytes (${pct}% used)`);

  if (deployedBytes === 0) {
    console.error("FAIL: Runtime bytecode is empty.");
    process.exit(1);
  }
  if (deployedBytes > MAX_EIP170_BYTES) {
    console.error(`FAIL: Runtime bytecode (${deployedBytes}) exceeds EIP-170 limit (${MAX_EIP170_BYTES}).`);
    process.exit(1);
  }
  console.log(`PASS: Runtime bytecode is within EIP-170 limit.`);
}

main();
