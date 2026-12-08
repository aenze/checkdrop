import { describe, expect, it, vi } from "vitest";
import { detectFormFieldsInWorker, FormScanError } from "../src/form-scanner.js";

const failure = vi.hoisted(() => ({ code: "ERR_WORKER_OUT_OF_MEMORY" }));
vi.mock("node:worker_threads", async (original) => {
  const { EventEmitter } = await import("node:events");
  return {
    ...(await original<typeof import("node:worker_threads")>()),
    Worker: class extends EventEmitter {
      constructor() {
        super();
        queueMicrotask(() =>
          this.emit("error", Object.assign(new Error("worker failed"), failure)),
        );
      }
      terminate() {
        return Promise.resolve(1);
      }
    },
  };
});

describe("form scanner worker failures", () => {
  it.each([
    ["ERR_WORKER_OUT_OF_MEMORY", "html_too_complex"],
    ["ERR_WORKER_INIT_FAILED", "fetch_failed"],
  ])(
    "translates %s to the scanner's typed %s failure and releases its slot",
    async (code, expected) => {
      failure.code = code;
      for (let index = 0; index < 3; index += 1) {
        const error = await detectFormFieldsInWorker(
          "<input>",
          new URL("https://shop.example/"),
        ).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(FormScanError);
        expect(error).toMatchObject({ code: expected });
      }
    },
  );
});
