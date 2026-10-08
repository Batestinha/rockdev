import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Google3DLoadService } from "../src/rockdev/google-3d-load-service.js";

const file = process.env.ROCKDEV_GOOGLE_3D_TEST_DATABASE_FILE;
describe.skipIf(!file)("shared Google 3D admission accounting in PostgreSQL", () => {
  let owner: pg.Pool, api: pg.Pool;
  beforeAll(async () => {
    const url = new URL((await readFile(file!, "utf8")).trim());
    const runnerPort=process.env.ROCKDEV_GOOGLE_3D_TEST_DATABASE_PORT;
    const dedicated=url.port==="55488"&&url.pathname==="/rockdev_google_3d_test";
    const isolatedRunner=runnerPort&&url.port===runnerPort&&url.pathname==="/rockdev";
    if (url.hostname !== "127.0.0.1" || !(dedicated||isolatedRunner))
      throw new Error("Dedicated Google 3D test database required");
    owner = new pg.Pool({ connectionString: url.toString(), max: 2 });
    api = new pg.Pool({ connectionString: url.toString(), options: "-c role=rockdev_api", max: 20 });
  });
  beforeEach(async () => { await owner.query("TRUNCATE rockdev.google_3d_load_allowances"); });
  afterAll(async () => { await api?.end(); await owner?.end(); });

  it('reports admission status without consuming starts and reads the same boundary as reserve',async()=>{
    const service=new Google3DLoadService(api);
    expect(await service.status()).toEqual({allowed:true});
    expect(await service.status()).toEqual({allowed:true});
    expect((await owner.query('SELECT count(*)::int AS n FROM rockdev.google_3d_load_allowances')).rows[0].n).toBe(0);
    await owner.query(`INSERT INTO rockdev.google_3d_load_allowances(reserved_at,actor_id)
      SELECT clock_timestamp(),$1::uuid FROM generate_series(1,150)`,[randomUUID()]);
    const status=await service.status();expect(status).toMatchObject({allowed:false,period:'DAY'});
    expect(await service.reserve(randomUUID())).toEqual(status);
    expect((await owner.query('SELECT count(*)::int AS n FROM rockdev.google_3d_load_allowances')).rows[0].n).toBe(150);
  });

  it("admits exactly 150 simultaneous starts across independent service instances and users", async () => {
    const a = new Google3DLoadService(api), b = new Google3DLoadService(api);
    const results = await Promise.all(Array.from({ length: 160 }, (_, i) => (i % 2 ? a : b).reserve(randomUUID())));
    expect(results.filter(r => r.allowed)).toHaveLength(150);
    expect(results.filter(r => !r.allowed)).toHaveLength(10);
    expect(results.find(r => !r.allowed)).toMatchObject({ period: "DAY" });
    // A new service object (and new connection pool) does not reset the budget.
    const restarted = new pg.Pool({ connectionString: (await readFile(file!, "utf8")).trim(), options: "-c role=rockdev_api", max: 1 });
    try { expect(await new Google3DLoadService(restarted).reserve(randomUUID())).toMatchObject({ allowed: false, period: "DAY" }); }
    finally { await restarted.end(); }
    const { rows } = await owner.query("SELECT count(*)::int AS n FROM rockdev.google_3d_load_allowances");
    expect(rows[0].n).toBe(150);
  }, 20_000);

  it("refuses further starts after the shared monthly limit", async () => {
    await owner.query(`INSERT INTO rockdev.google_3d_load_allowances (reserved_at, actor_id)
      SELECT date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', $1::uuid FROM generate_series(1, 4500)`, [randomUUID()]);
    expect(await new Google3DLoadService(api).reserve(randomUUID())).toMatchObject({ allowed: false, period: "MONTH" });
  });

  it("previous UTC days/months do not consume a fresh daily/monthly allowance", async () => {
    await owner.query(`INSERT INTO rockdev.google_3d_load_allowances (reserved_at, actor_id)
      SELECT (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 second') AT TIME ZONE 'UTC', $1::uuid
      FROM generate_series(1, 4500)`, [randomUUID()]);
    await owner.query(`INSERT INTO rockdev.google_3d_load_allowances (reserved_at, actor_id)
      SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') - interval '1 second') AT TIME ZONE 'UTC', $1::uuid
      FROM generate_series(1, 150)`, [randomUUID()]);
    expect(await new Google3DLoadService(api).reserve(randomUUID())).toEqual({ allowed: true });
  });

  it("API role cannot refund reservations and a failed insert releases its transaction lock", async () => {
    const service = new Google3DLoadService(api);
    await expect(service.reserve("not-a-uuid")).rejects.toThrow();
    expect(await service.reserve(randomUUID())).toEqual({ allowed: true });
    await expect(api.query("DELETE FROM rockdev.google_3d_load_allowances")).rejects.toThrow(/permission denied/);
    await expect(api.query("UPDATE rockdev.google_3d_load_allowances SET reserved_at = now()")).rejects.toThrow(/permission denied/);
  });
});
