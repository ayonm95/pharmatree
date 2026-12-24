import fs from "fs";
import path from "path";
import { execSync } from "child_process";

interface MutationSpec {
  id: string;
  description: string;
  apply: (src: string) => string;
}

function replaceExact(src: string, target: string, replacement: string, label: string): string {
  if (!src.includes(target)) {
    throw new Error(`Mutation target not found for ${label}: ${target}`);
  }
  return src.replace(target, replacement);
}

function replaceAllExact(src: string, target: string, replacement: string, label: string): string {
  if (!src.includes(target)) {
    throw new Error(`Mutation target not found for ${label}: ${target}`);
  }
  return src.split(target).join(replacement);
}

const MUTATIONS: MutationSpec[] = [
  {
    id: "M1",
    description: "Skip the owner check on sell",
    apply: (src) => {
      let s = replaceExact(
        src,
        `            if (box.owner != caller) {\n                revert NotEffectiveOwner(unitHash, box.owner, caller);\n            }`,
        `            // MUTATED: owner check skipped on boxed sell`,
        "M1a"
      );
      s = replaceExact(
        s,
        `            if (owner != caller) {\n                revert NotEffectiveOwner(unitHash, owner, caller);\n            }`,
        `            // MUTATED: owner check skipped on loose sell`,
        "M1b"
      );
      return s;
    },
  },
  {
    id: "M2",
    description: "Allow add to a non-Open box",
    apply: (src) =>
      replaceExact(
        src,
        `        if (box.status != BoxStatus.Open) revert InvalidBoxState(boxId, BoxStatus.Open, box.status);`,
        `        // MUTATED: allow add to non-Open box`,
        "M2"
      ),
  },
  {
    id: "M3",
    description: "Allow sell while Shipped",
    apply: (src) =>
      replaceExact(
        src,
        `            if (box.status != BoxStatus.Received) {\n                revert InvalidBoxState(fromBoxId, BoxStatus.Received, box.status);\n            }`,
        `            if (box.status != BoxStatus.Received && box.status != BoxStatus.Shipped) {\n                revert InvalidBoxState(fromBoxId, BoxStatus.Received, box.status);\n            }`,
        "M3"
      ),
  },
  {
    id: "M4",
    description: "Skip the count decrement",
    apply: (src) =>
      replaceExact(
        src,
        `            box.memberCount -= 1;`,
        `            // MUTATED: skip memberCount decrement`,
        "M4"
      ),
  },
  {
    id: "M5",
    description: "Allow a second receive",
    apply: (src) =>
      replaceExact(
        src,
        `if (box.status != BoxStatus.Shipped) revert InvalidBoxState(boxId, BoxStatus.Shipped, box.status);\n\n        receiver = box.intendedReceiver;`,
        `if (box.status != BoxStatus.Shipped && box.status != BoxStatus.Received) revert InvalidBoxState(boxId, BoxStatus.Shipped, box.status);\n\n        receiver = box.intendedReceiver;`,
        "M5"
      ),
  },
  {
    id: "M6",
    description: "Skip the receiver signature check",
    apply: (src) =>
      replaceExact(
        src,
        `            if (errArg != bytes32(0) || err != ECDSA.RecoverError.NoError || recovered != receiver) {\n                revert InvalidReceiverSignature();\n            }`,
        `            // MUTATED: skip receiver signature verification (use variables)\n            if (errArg == bytes32(uint256(1)) && err == ECDSA.RecoverError.InvalidSignature && recovered == address(0) && receiver == address(0)) {}`,
        "M6"
      ),
  },
  {
    id: "M7",
    description: "Allow Sold to Active transition via releaseQuarantine",
    apply: (src) =>
      replaceExact(
        src,
        `            if (u.status != UnitStatus.Quarantined) revert UnitNotQuarantined(h);`,
        `            if (u.status != UnitStatus.Quarantined && u.status != UnitStatus.Sold) revert UnitNotQuarantined(h);`,
        "M7"
      ),
  },
  {
    id: "M8",
    description: "Allow a Quarantined unit to be boxed and shipped",
    apply: (src) =>
      replaceExact(
        src,
        `            if (u.status != UnitStatus.Active) revert UnitNotActive(h, u.status);`,
        `            // MUTATED: allow Quarantined unit in addUnits`,
        "M8"
      ),
  },
  {
    id: "M9",
    description: "Skip the recall check",
    apply: (src) => {
      let s = replaceAllExact(
        src,
        `if (b.recalled) revert BatchIsRecalled(u.batchId);`,
        `// MUTATED: skip unit recall check`,
        "M9a"
      );
      s = replaceAllExact(
        s,
        `if (b.recalled) revert BatchIsRecalled(box.batchId);`,
        `// MUTATED: skip box recall check`,
        "M9b"
      );
      s = replaceExact(
        s,
        `if (_batches[box.batchId].recalled) revert BatchIsRecalled(box.batchId);`,
        `// MUTATED: skip receipt recall check`,
        "M9c"
      );
      return s;
    },
  },
  {
    id: "M10",
    description: "Allow adding an already-boxed unit",
    apply: (src) =>
      replaceExact(
        src,
        `            if (u.boxId != 0) revert UnitAlreadyBoxed(h, u.boxId);`,
        `            // MUTATED: allow adding already-boxed unit`,
        "M10"
      ),
  },
];

function runTestSuite(backendDir: string): { passed: boolean; output: string } {
  try {
    const out = execSync("npx hardhat test test/PharmaTreeV3.test.ts test/PharmaTreeV3Attacks.test.ts test/PharmaTreeV3OneClick.test.ts", {
      cwd: backendDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { passed: true, output: out };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string };
    return { passed: false, output: `${e.stdout || ""}\n${e.stderr || ""}` };
  }
}

function main() {
  const backendDir = path.resolve(__dirname, "..");
  const contractPath = path.join(backendDir, "contracts", "PharmaTreeV3.sol");
  const originalSource = fs.readFileSync(contractPath, "utf8");

  let caught = 0;
  let survived = 0;

  console.log(`PharmaTreeV3 Mutation Proof (10 Required Mutations)`);
  console.log(`===================================================`);

  try {
    for (const mut of MUTATIONS) {
      const mutated = mut.apply(originalSource);
      if (mutated === originalSource) {
        throw new Error(`Mutation ${mut.id} produced identical source!`);
      }
      fs.writeFileSync(contractPath, mutated, "utf8");
      const res = runTestSuite(backendDir);
      if (!res.passed) {
        caught++;
        const failMatch = res.output.match(/^\s{2}\d+\)\s+[^\n]+/m);
        const summary = failMatch ? failMatch[0].trim() : "Tests failed as expected";
        console.log(`[CAUGHT]   ${mut.id}: ${mut.description} -> ${summary}`);
      } else {
        survived++;
        console.error(`[SURVIVED] ${mut.id}: ${mut.description} -> TESTS PASSED (FAILURE!)`);
      }
    }
  } finally {
    fs.writeFileSync(contractPath, originalSource, "utf8");
    execSync("npx hardhat compile", { cwd: backendDir, stdio: "inherit" });
  }

  console.log(`\nRestored PharmaTreeV3.sol and verifying clean baseline tests...`);
  const baseline = runTestSuite(backendDir);
  if (!baseline.passed) {
    console.error("Baseline tests failed after restore!");
    process.exit(1);
  }

  console.log(`\nSummary: ${caught}/${MUTATIONS.length} mutations caught, ${survived} survived.`);
  if (survived > 0 || caught !== MUTATIONS.length) {
    process.exit(1);
  }
  console.log(`PASS: All ${MUTATIONS.length}/${MUTATIONS.length} mutations caught!`);
}

main();
