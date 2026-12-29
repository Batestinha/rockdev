import { it, expect } from "vitest";
import pg from "pg";
import { ActivityQuerySchema, activityKey } from "../src/activity-contract.js";
import { readRockdevActivity, resetSharedActivity, ROCKDEV_ACTIVITY_SQL } from "../src/activity-provider.js";
import { readSqlActivity } from "../src/activity-sql.js";

const url = process.env.ROCKDEV_TEST_DATABASE_URL;
const at = new Date().toISOString();
const projection = `SELECT 'test' AS kind,'guide-processing' AS activity,jsonb_build_object(
 'id',id,'title','Guide '||id,'state',CASE WHEN id%2=0 THEN 'queued' ELSE 'running' END,
 'executor',CASE WHEN id%4=0 THEN 'worker-one' ELSE 'worker-two' END,
 'created_at','${at}','updated_at','${at}') AS j FROM generate_series(1,72) id`;
it.skipIf(!url)(
  "projects native schema, paginates exact counts, and applies blockers before filtering",
  async () => {
    expect(new URL(url!).pathname).toBe("/rockdev");
    expect(new URL(url!).hostname).toBe("127.0.0.1");
    expect(process.env.ROCKDEV_INTEGRATION_ISOLATED).toBe("1");
    const pool = new pg.Pool({ connectionString: url });
    try {
      await readRockdevActivity(
        pool,
        ActivityQuerySchema.parse({ view: "all" }),
      );
      const first = await readSqlActivity(
        pool,
        "rockdev",
        projection,
        ActivityQuerySchema.parse({ limit: 50 }),
      );
      expect(first.counts).toEqual({
        total: 72,
        running: 36,
        waiting: 36,
        attention: 0,
      });
      expect(first.tasks).toHaveLength(50);
      const last = await readSqlActivity(
        pool,
        "rockdev",
        projection,
        ActivityQuerySchema.parse({
          after: activityKey(first.tasks.at(-1)!, "active"),
        }),
      );
      expect(last.tasks).toHaveLength(22);
      expect(
        new Set([...first.tasks, ...last.tasks].map((t) => t.id)).size,
      ).toBe(72);
      const attention = await readSqlActivity(
        pool,
        "rockdev",
        projection,
        ActivityQuerySchema.parse({
          view: "attention",
          admissionBlocks: [
            {
              source: "rockdev",
              activity: "guide-processing",
              code: "runtime_configuration_unavailable",
            },
          ],
        }),
      );
      expect(attention.tasks).toHaveLength(36);
      expect(attention.counts.running).toBe(36);
      expect(attention.counts.attention).toBe(36);
      const exactWorker = await readSqlActivity(
        pool,
        "rockdev",
        projection,
        ActivityQuerySchema.parse({
          view: "attention",
          admissionBlocks: [
            {
              source: "rockdev",
              activity: "guide-processing",
              executor: "worker-one",
              code: "runtime_configuration_unavailable",
            },
          ],
        }),
      );
      expect(exactWorker.counts).toEqual({
        total: 72,
        running: 36,
        waiting: 18,
        attention: 18,
      });
      expect(
        exactWorker.tasks.every((task) => task.executor === "worker-one"),
      ).toBe(true);
      const leased = `SELECT 'test' AS kind,'guide-processing' AS activity,jsonb_build_object('id','expired','executor','worker-one','state','running','lease_expires_at',now()-interval '1 minute','created_at',now(),'updated_at',now()) AS j`;
      expect(
        (
          await readSqlActivity(
            pool,
            "rockdev",
            leased,
            ActivityQuerySchema.parse({}),
          )
        ).tasks[0]?.state,
      ).toBe("waiting");
    } finally {
      await pool.end();
    }
  },
);

it.skipIf(!url)("reads every activity queue as the API's own database role, not the owner", async () => {
  // The API connects as rockdev_api. A queue it may not read fails the whole UNION; the owner can read everything,
  // so a test as the owner never sees a missing grant (service_projection_dirty_v6, 11-09).
  const pool = new pg.Pool({ connectionString: url, options: "-c role=rockdev_api" });
  try {
    expect((await pool.query("SELECT current_user")).rows[0].current_user).toBe("rockdev_api");
    resetSharedActivity(); // the projection is shared for 10 s; an earlier read as another role must not answer this one
    await expect(readRockdevActivity(pool, ActivityQuerySchema.parse({ view: "all" }))).resolves.toBeDefined();
  } finally {
    await pool.end();
  }
});

it.skipIf(!url)("keeps unrelated historical jobs out of the raw detail projection", async () => {
  const pool = new pg.Pool({ connectionString: url, options: "-c role=rockdev_api" });
  try {
    // Exercise the inner projection. The outer ID filter masks unbounded work.
    const sql = ROCKDEV_ACTIVITY_SQL.replaceAll("$6", "$1");
    const result = await pool.query(
      `SELECT kind FROM (${sql}) detail WHERE kind IN ('discovery','acquisition') LIMIT 1`,
      [new Date(0).toISOString(), "rockdev:queue:mergin-publication"],
    );
    expect(result.rows).toEqual([]);
  } finally {
    await pool.end();
  }
});
