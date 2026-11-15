import { ethers } from "ethers";
import fs from "fs";
import path from "path";
import { evaluateTiers } from "../../frontend/src/lib/tierEvaluator";
import { computeSerialHash, normalizeSerial } from "../../frontend/src/lib/serial";
import { parseGs1DigitalLink, parseGs1ElementString, formatGtin14 } from "../../frontend/src/lib/gs1";

interface SepoliaFixture {
  unitId: number;
  verifier: string;
  scheme: number;
  state: string;
  failedAttempts: number;
  serial: string;
  serialHash: string;
}

async function main() {
  console.log("================================================================================");
  console.log("CHALLENGER 2: LIVE SEPOLIA HASH ORACLE & GS1 DATAMATRIX EMPIRICAL VERIFIER");
  console.log("================================================================================\n");

  const fixturesPath = path.resolve(__dirname, "../../frontend/test/fixtures/sepolia-units.json");
  const fixtures: SepoliaFixture[] = JSON.parse(fs.readFileSync(fixturesPath, "utf8"));

  const contractAddress = process.env.SEPOLIA_CONTRACT_ADDRESS || "0x3f8E34B3D371253B47704bf1e1938a8dc01007Cc";
  const rpcUrl = process.env.SEPOLIA_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com";

  console.log(`Contract: ${contractAddress}`);
  console.log(`RPC URL:  ${rpcUrl}`);
  console.log(`Units:    ${fixtures.length} seeded genesis units\n`);

  const provider = new ethers.JsonRpcProvider(rpcUrl);
  const abi = [
    "function unitCounter() view returns (uint256)",
    "function unitBySerialHash(bytes32) view returns (uint256)",
    "function recalledRoots(uint256) view returns (bool)",
    "function getUnitDetails(uint256) view returns (tuple(uint256 parentId, uint256 rootId, uint8 level, address manufacturer, address currentOwner, address pendingReceiver, uint8 status, uint256 quantity, string metadata, bytes32 serialHash, uint256 expiry))"
  ];
  const contract = new ethers.Contract(contractAddress, abi, provider);

  const totalUnits = await contract.unitCounter();
  console.log(`[PASS] On-chain unitCounter = ${totalUnits.toString()}`);

  let passedTests = 0;
  let totalTests = 0;

  function assert(condition: boolean, msg: string) {
    totalTests++;
    if (condition) {
      passedTests++;
      console.log(`  [PASS] ${msg}`);
    } else {
      console.error(`  [FAIL] ${msg}`);
      throw new Error(`Verification failed: ${msg}`);
    }
  }

  // --------------------------------------------------------------------------
  // Phase 1: All 10 Seeded Genesis Units On-Chain & Evaluator Resolution
  // --------------------------------------------------------------------------
  console.log("\n--- Phase 1: On-Chain Resolution of All 10 Seeded Units ---");
  for (const item of fixtures) {
    console.log(`\nTesting Unit #${item.unitId} (Serial: ${item.serial}):`);
    const details = await contract.getUnitDetails(item.unitId);
    
    // 1. Verify on-chain serialHash matches computed bare keccak256
    const bareHash = ethers.keccak256(ethers.toUtf8Bytes(item.serial));
    assert(
      bareHash.toLowerCase() === details.serialHash.toLowerCase(),
      `Unit #${item.unitId} bare keccak256 matches on-chain serialHash (${bareHash})`
    );

    // 2. Verify on-chain unitBySerialHash returns correct unitId
    const onChainId = await contract.unitBySerialHash(bareHash);
    assert(
      Number(onChainId) === item.unitId,
      `Unit #${item.unitId} unitBySerialHash returns exact on-chain unit ID (${onChainId})`
    );

    // Map on-chain details to evaluator unit format
    const unitObj = {
      parentId: details.parentId.toString(),
      rootId: details.rootId.toString(),
      level: Number(details.level),
      manufacturer: details.manufacturer,
      currentOwner: details.currentOwner,
      pendingReceiver: details.pendingReceiver,
      status: Number(details.status),
      quantity: details.quantity.toString(),
      metadata: details.metadata,
      serialHash: details.serialHash,
      expiry: Number(details.expiry),
      isRecalled: false,
    };

    // 3. Test Modality A: Bare serial lookup in tierEvaluator (audience: pos)
    const bareEval = evaluateTiers({
      unitId: item.unitId,
      totalUnitsOnChain: totalUnits,
      unit: unitObj,
      serial: item.serial,
      audience: "pos",
    });
    // For sold units (unit 2) status=2, rejected (unit 10) status=3, pending transfer (unit 9) status=1
    if (unitObj.status === 0) {
      assert(
        bareEval.authentic === true && bareEval.tierFailed === null,
        `Unit #${item.unitId} resolves authentic: true under bare serial lookup`
      );
    } else {
      assert(
        bareEval.reason !== "UNIT_NOT_FOUND",
        `Unit #${item.unitId} (status ${unitObj.status}) avoids UNIT_NOT_FOUND under bare serial lookup`
      );
    }

    // 4. Test Modality B: GS1 DataMatrix scan with dummy GTIN & LOT (fallback to bare hash)
    const gs1DummyEval = evaluateTiers({
      unitId: item.unitId,
      totalUnitsOnChain: totalUnits,
      unit: unitObj,
      gtin: "00300123456785",
      lot: "BATCH-89A",
      serial: item.serial,
      audience: "pos",
    });
    assert(
      gs1DummyEval.reason !== "UNIT_NOT_FOUND",
      `Unit #${item.unitId} correctly falls back to bare hash and avoids UNIT_NOT_FOUND when scanned with dummy GS1 GTIN/LOT`
    );

    // 5. Test Modality C: Digital Link parsing & verification
    const digitalLink = `https://pharmatree.io/01/00300123456785/10/LOT-${item.unitId}/21/${item.serial}?17=261231`;
    const parsed = parseGs1DigitalLink(digitalLink);
    assert(
      parsed !== null && parsed.serial === item.serial,
      `Unit #${item.unitId} Digital Link parsed successfully (extracted serial: ${parsed?.serial})`
    );
    const digitalLinkEval = evaluateTiers({
      unitId: item.unitId,
      totalUnitsOnChain: totalUnits,
      unit: unitObj,
      gtin: parsed!.gtin,
      lot: parsed!.lot,
      serial: parsed!.serial,
      audience: "pos",
    });
    assert(
      digitalLinkEval.reason !== "UNIT_NOT_FOUND",
      `Unit #${item.unitId} successfully verified from parsed GS1 Digital Link`
    );

    // 6. Test Modality D: Consumer inspection without serial
    const consumerInspection = evaluateTiers({
      unitId: item.unitId,
      totalUnitsOnChain: totalUnits,
      unit: unitObj,
      serial: undefined,
      audience: "consumer",
    });
    if (unitObj.status === 0) {
      assert(
        consumerInspection.authentic === true &&
        consumerInspection.dispensable === false &&
        consumerInspection.packagingSerialVerified === false,
        `Unit #${item.unitId} consumer inspection succeeds with packagingSerialVerified: false`
      );
    }
  }

  // --------------------------------------------------------------------------
  // Phase 2: Forged Packaging Serials 100% Rejection Matrix
  // --------------------------------------------------------------------------
  console.log("\n--- Phase 2: Adversarial Forged Serials Rejection Test ---");
  for (const item of fixtures) {
    const details = await contract.getUnitDetails(item.unitId);
    const unitObj = {
      parentId: details.parentId.toString(),
      rootId: details.rootId.toString(),
      level: Number(details.level),
      manufacturer: details.manufacturer,
      currentOwner: details.currentOwner,
      pendingReceiver: details.pendingReceiver,
      status: Number(details.status),
      quantity: details.quantity.toString(),
      metadata: details.metadata,
      serialHash: details.serialHash,
      expiry: Number(details.expiry),
      isRecalled: false,
    };

    const forgedSerials = [
      `FORGED_${item.serial}`,
      item.serial.slice(0, -1) + (item.serial.endsWith("A") ? "B" : "A"),
      "0123456789ABCDEFGHJK",
      item.serial.startsWith("X") ? `Z${item.serial.slice(1)}` : `X${item.serial.slice(1)}`,
      "' OR '1'='1",
      `{"$ne": null}`,
    ];

    for (const forged of forgedSerials) {
      // Test POS audience
      const resPos = evaluateTiers({
        unitId: item.unitId,
        totalUnitsOnChain: totalUnits,
        unit: unitObj,
        serial: forged,
        audience: "pos",
      });
      assert(
        resPos.authentic === false && resPos.tierFailed === 1 && resPos.reason === "UNIT_NOT_FOUND",
        `Unit #${item.unitId} POS strictly rejected forged serial "${forged}" with UNIT_NOT_FOUND`
      );

      // Test Consumer audience
      const resConsumer = evaluateTiers({
        unitId: item.unitId,
        totalUnitsOnChain: totalUnits,
        unit: unitObj,
        serial: forged,
        audience: "consumer",
      });
      assert(
        resConsumer.authentic === false && resConsumer.tierFailed === 1 && resConsumer.reason === "UNIT_NOT_FOUND",
        `Unit #${item.unitId} Consumer strictly rejected forged serial "${forged}" with UNIT_NOT_FOUND`
      );
    }
  }

  // --------------------------------------------------------------------------
  // Phase 3: Modern Domain-Separated Units & Combinatorial Tampering
  // --------------------------------------------------------------------------
  console.log("\n--- Phase 3: Modern Domain-Separated Units & Combinatorial Tampering ---");
  const testGtin = "00300123456785";
  const testLot = "BATCH-2026-X";
  const testSerial = "MODERN99SERIAL88TEST";
  const domainHash = computeSerialHash(testGtin, testLot, testSerial);

  const modernUnitObj = {
    parentId: "0",
    rootId: "99",
    level: 4,
    manufacturer: "0x1589df48e9F04926E260Bf813c42dFb4a71893A3",
    currentOwner: "0x1589df48e9F04926E260Bf813c42dFb4a71893A3",
    pendingReceiver: ethers.ZeroAddress,
    status: 0,
    quantity: "1",
    metadata: "Modern Domain Hashed Medication",
    serialHash: domainHash,
    expiry: Math.floor(Date.now() / 1000) + 86400 * 365,
    isRecalled: false,
  };

  // 1. Exact match
  const exactRes = evaluateTiers({
    unitId: 99,
    totalUnitsOnChain: BigInt(100),
    unit: modernUnitObj,
    gtin: testGtin,
    lot: testLot,
    serial: testSerial,
    audience: "pos",
  });
  assert(
    exactRes.authentic === true && exactRes.tierFailed === null,
    "Modern domain-separated unit resolves authentic: true when GTIN, LOT, Serial match exactly"
  );

  // 2. Tampered GTIN
  const badGtinRes = evaluateTiers({
    unitId: 99,
    totalUnitsOnChain: BigInt(100),
    unit: modernUnitObj,
    gtin: "00300123456799",
    lot: testLot,
    serial: testSerial,
    audience: "pos",
  });
  assert(
    badGtinRes.authentic === false && badGtinRes.reason === "UNIT_NOT_FOUND",
    "Modern domain-separated unit strictly rejected when GTIN is tampered"
  );

  // 3. Tampered LOT
  const badLotRes = evaluateTiers({
    unitId: 99,
    totalUnitsOnChain: BigInt(100),
    unit: modernUnitObj,
    gtin: testGtin,
    lot: "TAMPERED-BATCH",
    serial: testSerial,
    audience: "pos",
  });
  assert(
    badLotRes.authentic === false && badLotRes.reason === "UNIT_NOT_FOUND",
    "Modern domain-separated unit strictly rejected when LOT is tampered"
  );

  // 4. Tampered Serial
  const badSerialRes = evaluateTiers({
    unitId: 99,
    totalUnitsOnChain: BigInt(100),
    unit: modernUnitObj,
    gtin: testGtin,
    lot: testLot,
    serial: "MODERN99SERIAL88BAD",
    audience: "pos",
  });
  assert(
    badSerialRes.authentic === false && badSerialRes.reason === "UNIT_NOT_FOUND",
    "Modern domain-separated unit strictly rejected when Serial is tampered"
  );

  // 5. Missing GTIN or LOT (bare serial fallback attempt on domain-hashed unit)
  const missingGtinRes = evaluateTiers({
    unitId: 99,
    totalUnitsOnChain: BigInt(100),
    unit: modernUnitObj,
    serial: testSerial,
    audience: "pos",
  });
  assert(
    missingGtinRes.authentic === false && missingGtinRes.reason === "UNIT_NOT_FOUND",
    "Modern domain-separated unit strictly rejected when GTIN/LOT omitted (bare hash cannot bypass domain separation)"
  );

  // --------------------------------------------------------------------------
  // Phase 4: Mathematical Collision Resilience & Delimiter Invariance
  // --------------------------------------------------------------------------
  console.log("\n--- Phase 4: Mathematical Collision Resilience & Delimiter Invariance ---");

  // Delimiter injection test: verify ABI encoder prevents parameter boundary sliding
  const hashTuple1 = computeSerialHash("123", "456", "789");
  const hashTuple2 = computeSerialHash("12", "3456", "789");
  assert(
    hashTuple1 !== hashTuple2,
    `ABI parameter boundaries are cryptographically distinct: ("123", "456") !== ("12", "3456")`
  );

  const hashTuple3 = computeSerialHash("A", "B", "C");
  const hashTuple4 = computeSerialHash("AB", "", "C");
  assert(
    hashTuple3 !== hashTuple4,
    `Boundary sliding with empty lot is distinct: ("A", "B") !== ("AB", "")`
  );

  // Case normalization & whitespace invariance
  const norm1 = computeSerialHash("00300123456785", "LOT1", "serial-123-abc");
  const norm2 = computeSerialHash("00300123456785", "LOT1", "SERIAL123ABC");
  const norm3 = computeSerialHash("00300123456785", "LOT1", " SERIAL  123  ABC ");
  assert(
    norm1 === norm2 && norm2 === norm3,
    "normalizeSerial enforces robust normalization across case, hyphens, and whitespace"
  );

  console.log("\n================================================================================");
  console.log(`ALL EMPIRICAL TESTS PASSED! (${passedTests} / ${totalTests} assertions passed)`);
  console.log("================================================================================\n");
}

main().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
