import pg from "pg";

const { Pool } = pg;

export type DatabasePool = InstanceType<typeof Pool>;

export function createDatabasePool(databaseUrl: string): DatabasePool {
  const pool=new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
  // A database restart invalidates idle clients. pg removes them from the pool;
  // observing this event keeps an unrelated background disconnect from exiting the API.
  pool.on('error',error=>console.error(JSON.stringify({event:'rockdev-database-connection-dropped',message:error.message})));
  return pool;
}

