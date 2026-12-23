import { Pool, type PoolConfig } from "pg";

/**
 * Every connection pool is created here. PostgreSQL closes connections on its own, for example when
 * it restarts, and pg reports that as an "error" event. Without a listener Node ends the whole
 * process, so a short database restart would take the server down with it. The failed query still
 * rejects, and the pool opens a new connection for the next one.
 */
export function createPool(config: PoolConfig): Pool {
  const pool = new Pool(config);
  // A connection borrowed for a transaction reports to itself, not to the pool.
  pool.on("connect", (client) => {
    client.on("error", () => {});
  });
  pool.on("error", (error: Error & { code?: string }) => {
    // The code and message name the cause; pg never puts the password or query values in them.
    process.stderr.write(
      `${JSON.stringify({ event: "database_connection_lost", code: error.code ?? null, message: error.message })}\n`,
    );
  });
  return pool;
}
