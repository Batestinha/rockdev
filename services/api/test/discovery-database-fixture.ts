import { readFile } from "node:fs/promises";
import pg, { type PoolClient } from "pg";
import type { DatabasePool } from "../src/database.js";

/** All immutable fixtures roll back. Nested service transactions are real SQL
 * savepoints, not mocked successful queries or disabled database guards. */
export async function discoveryDatabaseFixture(file: string, run: (client: PoolClient, pool: DatabasePool) => Promise<void>,
  options: { /** The services' pool works as this database role, as the API does in production; the test's own client stays the owner. */ role?: "rockdev_api" } = {}) {
  const url = new URL((await readFile(file, "utf8")).trim());
  const fixturePort = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT;
  const ports = ["55487", "55488", ...(fixturePort && /^(?:[1-9][0-9]{3,4})$/.test(fixturePort) ? [fixturePort] : [])];
  const dedicatedLocal = url.hostname === "127.0.0.1" && ports.includes(url.port);
  const dedicatedContainer = process.env.ROCKDEV_DISCOVERY_TEST_CONTAINER === "1" && url.hostname === "database-test" && url.port === "5432";
  if ((!dedicatedLocal && !dedicatedContainer) || url.pathname !== "/rockdev")
    throw new Error("dedicated discovery PostgreSQL fixture required");
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  const client = await pool.connect();
  let sequence = 0;
  const savepoints: string[] = [];
  // One connection serves both. The role is set for the length of one statement of the pool and reset whatever happens,
  // so the fixtures the test writes itself are never held to the API's rights and the services always are.
  const asRole = async <T>(work: () => Promise<T>): Promise<T> => {
    if (!options.role) return work();
    await client.query(`SET ROLE ${options.role}`);
    try { return await work(); } finally { await client.query("RESET ROLE").catch(() => undefined); }
  };
  const scoped = {
    query: async (sql: string, values?: unknown[]) => {
      if (/^BEGIN(?:\s|$)/u.test(sql)) {
        const name = `discovery_test_${++sequence}`; savepoints.push(name);
        return client.query(`SAVEPOINT ${name}`);
      }
      if (sql === "COMMIT") {
        await client.query("SET CONSTRAINTS ALL IMMEDIATE");
        await client.query("SET CONSTRAINTS ALL DEFERRED");
        return client.query(`RELEASE SAVEPOINT ${savepoints.pop()!}`);
      }
      if (sql === "ROLLBACK") return client.query(`ROLLBACK TO SAVEPOINT ${savepoints.pop()!}`);
      return asRole(() => client.query(sql, values));
    },
    release: () => undefined,
  } as unknown as PoolClient;
  const db = { query: (sql: string, values?: unknown[]) => asRole(() => client.query(sql, values)), connect: async () => scoped } as unknown as DatabasePool;
  try {
    await client.query("BEGIN");
    if (options.role) {
      const acting = (await db.query("SELECT current_user AS acting")).rows[0] as { acting: string };
      if (acting.acting !== options.role) throw new Error(`the services' pool works as ${acting.acting}, not ${options.role}`);
      const owner = (await client.query("SELECT current_user AS acting")).rows[0] as { acting: string };
      if (owner.acting === options.role) throw new Error("the test's own client was left in the runtime role");
    }
    await run(client, db);
  } finally {
    await client.query("ROLLBACK"); client.release(); await pool.end();
  }
}

/** The same fixture with the services working as the API's own database role. A table the role may not use fails here
 * as it would in production; under the owner it would pass unnoticed. */
export const runtimeDatabaseFixture = (file: string, run: (client: PoolClient, pool: DatabasePool) => Promise<void>) =>
  discoveryDatabaseFixture(file, run, { role: "rockdev_api" });
