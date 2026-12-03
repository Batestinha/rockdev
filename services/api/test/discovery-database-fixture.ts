import { readFile } from "node:fs/promises";
import pg, { type PoolClient } from "pg";
import type { DatabasePool } from "../src/database.js";

export async function discoveryTestDatabaseUrl(file: string) {
  const url = new URL((await readFile(file, "utf8")).trim());
  const fixturePort = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT;
  const ports = ["55487", "55488", ...(fixturePort && /^(?:[1-9][0-9]{3,4})$/.test(fixturePort) ? [fixturePort] : [])];
  const dedicatedLocal = url.hostname === "127.0.0.1" && ports.includes(url.port);
  const dedicatedContainer = process.env.ROCKDEV_DISCOVERY_TEST_CONTAINER === "1" && url.hostname === "database-test" && url.port === "5432";
  if ((!dedicatedLocal && !dedicatedContainer) || url.pathname !== "/rockdev")
    throw new Error("dedicated discovery PostgreSQL fixture required");
  return url;
}

/** All immutable fixtures roll back. Nested service transactions are real SQL
 * savepoints, not mocked successful queries or disabled database guards. */
export async function discoveryDatabaseFixture(file: string, run: (client: PoolClient, pool: DatabasePool) => Promise<void>) {
  const url = await discoveryTestDatabaseUrl(file);
  const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
  const client = await pool.connect();
  let sequence = 0;
  const savepoints: string[] = [];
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
      return client.query(sql, values);
    },
    release: () => undefined,
  } as unknown as PoolClient;
  const db = { query: client.query.bind(client), connect: async () => scoped } as unknown as DatabasePool;
  try {
    await client.query("BEGIN");
    await run(client, db);
  } finally {
    await client.query("ROLLBACK"); client.release(); await pool.end();
  }
}
