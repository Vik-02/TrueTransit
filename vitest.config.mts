import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    // Node by default; component tests opt into jsdom with a `@vitest-environment jsdom` docblock.
    include: ["tests/**/*.test.{ts,tsx}"],
    environment: "node",
    setupFiles: ["tests/setup.ts"],
    testTimeout: 30000,
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "html"],
      reportsDirectory: "coverage",
      // Alpha release scope: the three modules delivered under Issues #1-#3.
      include: ["src/services/translocPoller.ts", "src/ai/etaEngine.ts", "src/components/StopDetailsView.tsx", "src/lib/gameDay.ts", "src/ai/eta/gameDay*.ts", "src/services/gameDay.ts"],
    },
  },
});
