import { ethers } from "hardhat";
import type { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import type { PharmaTreeForwarder, PharmaTreeV3 } from "../../typechain-types";

export enum UnitStatus {
  None = 0,
  Active = 1,
  Sold = 2,
  Quarantined = 3,
}

export enum BatchStatus {
  Open = 0,
  Closed = 1,
}

export enum BoxStatus {
  None = 0,
  Open = 1,
  Sealed = 2,
  Shipped = 3,
  Received = 4,
  Closed = 5,
}

export const RECEIVE_BOX_TYPES = {
  ReceiveBox: [
    { name: "boxId", type: "uint128" },
    { name: "exceptionUnitsHash", type: "bytes32" },
    { name: "reasonHash", type: "bytes32" },
    { name: "nonce", type: "uint64" },
    { name: "deadline", type: "uint256" },
  ],
};

export const FORWARD_REQUEST_TYPES = {
  ForwardRequest: [
    { name: "from", type: "address" },
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "gas", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint48" },
    { name: "data", type: "bytes" },
  ],
};

export async function signReceiveBox(
  signer: HardhatEthersSigner,
  verifyingContract: string,
  chainId: bigint,
  params: {
    boxId: bigint;
    exceptionUnits: string[];
    reason: string;
    nonce: bigint;
    deadline: bigint;
  }
): Promise<string> {
  const domain = {
    name: "PharmaTreeV3",
    version: "3",
    chainId,
    verifyingContract,
  };
  const exceptionUnitsHash =
    params.exceptionUnits.length === 0
      ? ethers.keccak256("0x")
      : ethers.solidityPackedKeccak256(
          params.exceptionUnits.map(() => "bytes32"),
          params.exceptionUnits
        );
  const reasonHash = ethers.keccak256(ethers.toUtf8Bytes(params.reason));

  return signer.signTypedData(domain, RECEIVE_BOX_TYPES, {
    boxId: params.boxId,
    exceptionUnitsHash,
    reasonHash,
    nonce: params.nonce,
    deadline: params.deadline,
  });
}

export async function buildForwardRequest(
  signer: HardhatEthersSigner,
  forwarder: PharmaTreeForwarder,
  targetAddress: string,
  data: string,
  opts?: { gas?: bigint; deadline?: number; value?: bigint }
) {
  const network = await ethers.provider.getNetwork();
  const forwarderAddress = await forwarder.getAddress();
  const nonce = await forwarder.nonces(signer.address);
  const latestBlock = await ethers.provider.getBlock("latest");
  const deadline = opts?.deadline ?? (latestBlock ? latestBlock.timestamp + 3600 : Math.floor(Date.now() / 1000) + 3600);
  const gas = opts?.gas ?? 1_500_000n;
  const value = opts?.value ?? 0n;

  const domain = {
    name: "PharmaTreeForwarder",
    version: "1",
    chainId: network.chainId,
    verifyingContract: forwarderAddress,
  };

  const requestForSign = {
    from: signer.address,
    to: targetAddress,
    value,
    gas,
    nonce,
    deadline,
    data,
  };

  const signature = await signer.signTypedData(domain, FORWARD_REQUEST_TYPES, requestForSign);

  return {
    from: signer.address,
    to: targetAddress,
    value,
    gas,
    deadline,
    data,
    signature,
  };
}

export async function deployPharmaTreeV3Fixture() {
  const [deployer, safeAdmin, manufacturer, handler1, handler2, qa, relayer, unauthorized, extraAccount] =
    await ethers.getSigners();

  const ForwarderFactory = await ethers.getContractFactory("PharmaTreeForwarder", deployer);
  const forwarder = (await ForwarderFactory.deploy("PharmaTreeForwarder")) as unknown as PharmaTreeForwarder;
  await forwarder.waitForDeployment();
  const forwarderAddress = await forwarder.getAddress();

  const V3Factory = await ethers.getContractFactory("PharmaTreeV3", deployer);
  const pharmaTreeV3 = (await V3Factory.deploy(forwarderAddress, safeAdmin.address)) as unknown as PharmaTreeV3;
  await pharmaTreeV3.waitForDeployment();
  const v3Address = await pharmaTreeV3.getAddress();

  const MANUFACTURER_ROLE = await pharmaTreeV3.MANUFACTURER_ROLE();
  const HANDLER_ROLE = await pharmaTreeV3.HANDLER_ROLE();
  const DISPENSER_ROLE = await pharmaTreeV3.DISPENSER_ROLE();
  const QA_ROLE = await pharmaTreeV3.QA_ROLE();

  await pharmaTreeV3.connect(safeAdmin).grantRole(MANUFACTURER_ROLE, manufacturer.address);
  await pharmaTreeV3.connect(safeAdmin).grantRole(HANDLER_ROLE, handler1.address);
  await pharmaTreeV3.connect(safeAdmin).grantRole(HANDLER_ROLE, handler2.address);
  await pharmaTreeV3.connect(safeAdmin).grantRole(DISPENSER_ROLE, handler2.address);
  await pharmaTreeV3.connect(safeAdmin).grantRole(QA_ROLE, qa.address);

  const network = await ethers.provider.getNetwork();

  return {
    pharmaTreeV3,
    v3Address,
    forwarder,
    forwarderAddress,
    chainId: network.chainId,
    deployer,
    safeAdmin,
    manufacturer,
    handler1,
    handler2,
    qa,
    relayer,
    unauthorized,
    extraAccount,
    roles: {
      DEFAULT_ADMIN_ROLE: await pharmaTreeV3.DEFAULT_ADMIN_ROLE(),
      MANUFACTURER_ROLE,
      HANDLER_ROLE,
      DISPENSER_ROLE,
      QA_ROLE,
    },
  };
}
