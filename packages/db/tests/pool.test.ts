import { readdirSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPool } from "../src/pool.js";

afterEach(() => vi.restoreAllMocks());

describe("connection pool", () => {
  it("logs a lost connection instead of ending the process", async () => {
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const pool = createPool({ connectionString: "postgresql://user:TEST-secret@127.0.0.1:1/test" });
    const lost = Object.assign(new Error("terminating connection"), { code: "57P01" });
    expect(() => pool.emit("error", lost, undefined as never)).not.toThrow();
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toEqual({
      event: "database_connection_lost",
      code: "57P01",
      message: "terminating connection",
    });
    await pool.end();
  });

  it("is the only place that creates a pool", () => {
    const source = new URL("../src/", import.meta.url);
    const direct = readdirSync(source).filter(
      (name) =>
        name !== "pool.ts" && /new (pg\.)?Pool\(/.test(readFileSync(new URL(name, source), "utf8")),
    );
    expect(direct).toEqual([]);
  });
});
