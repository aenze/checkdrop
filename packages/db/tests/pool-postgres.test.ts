import { afterEach, describe, expect, it, vi } from "vitest";
import { createPool } from "../src/pool.js";

const connection = process.env.CHECKDROP_WRITES_TEST_DATABASE_URL;

describe.skipIf(!connection)("connection pool when PostgreSQL closes connections", () => {
  const uncaught = vi.fn();
  afterEach(() => {
    process.off("uncaughtException", uncaught);
    vi.restoreAllMocks();
  });

  async function setup() {
    uncaught.mockClear();
    process.on("uncaughtException", uncaught);
    const log = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const pool = createPool({ connectionString: connection, max: 2 });
    const admin = createPool({ connectionString: connection, max: 1 });
    const backend = async (client: { query: typeof pool.query }) =>
      Number((await client.query("SELECT pg_backend_pid() AS pid")).rows[0].pid);
    // Only this test's own connection is closed; other test files share the server.
    const terminate = (pid: number) => admin.query("SELECT pg_terminate_backend($1)", [pid]);
    return { pool, admin, log, backend, terminate };
  }

  it("survives the end of an idle connection, logs it and connects again", async () => {
    const { pool, admin, log, backend, terminate } = await setup();
    const first = await backend(pool);
    await terminate(first);
    await vi.waitFor(() => expect(log).toHaveBeenCalled());
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({
      event: "database_connection_lost",
      code: "57P01",
    });
    expect(await backend(pool)).not.toBe(first);
    expect(uncaught).not.toHaveBeenCalled();
    await Promise.all([pool.end(), admin.end()]);
  });

  it("survives the end of a connection borrowed for a transaction", async () => {
    const { pool, admin, backend, terminate } = await setup();
    const client = await pool.connect();
    await client.query("BEGIN");
    const first = await backend(client as never);
    const ended = new Promise((resolve) => client.once("end", resolve));
    await terminate(first);
    await ended;
    await expect(client.query("SELECT 1")).rejects.toThrow();
    client.release();
    expect(await backend(pool)).not.toBe(first);
    expect(uncaught).not.toHaveBeenCalled();
    await Promise.all([pool.end(), admin.end()]);
  });
});
