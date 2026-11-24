import { defineConfig } from "vitest/config";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const isOracle = process.env.RUN_ORACLE_TESTS === "true";
const isStepper = process.env.RUN_STEPPER_TESTS === "true";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      ...(!isStepper ? ["**/dispenseMachine.test.ts"] : []),
      ...(!isOracle ? ["**/adversarialSepoliaOracleChallenger2.test.ts"] : []),
    ],
  },
});
