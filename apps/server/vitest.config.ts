import { availableParallelism } from "node:os";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Vitest leaves one core free, so the two-core CI machine ran every file one after another.
    // The embed tests mostly wait for timers, so two processes fit there too.
    maxWorkers: Math.max(2, availableParallelism() - 1),
  },
});
