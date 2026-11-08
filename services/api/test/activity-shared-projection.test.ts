import { afterEach, expect, it } from "vitest";
import type { Pool } from "pg";
import { ActivityQuerySchema } from "../src/activity-contract.js";
import {
  readRockdevActivity, resetSharedActivity, SHARED_ACTIVITY_SQL, SHARED_PROJECTION_MS,
} from "../src/activity-provider.js";

function fakePool() {
  const calls = { projection: 0, shared: 0, live: 0, horizons: [] as string[] };
  const client = {
    async query(sql: string, params?: unknown[]) {
      if (sql.startsWith("SELECT coalesce(jsonb_agg(jsonb_build_object('kind'")) {
        calls.projection += 1;
        calls.horizons.push(String(params?.[0]));
        return { rows: [{ rows: [] }] };
      }
      if (sql.startsWith("WITH raw AS MATERIALIZED")) {
        if (sql.includes(SHARED_ACTIVITY_SQL)) calls.shared += 1;
        else calls.live += 1;
        return { rows: [{ tasks: [], counts: { total: 0, running: 0, waiting: 0, attention: 0 } }] };
      }
      return { rows: [] };
    },
    release() {},
  };
  return { pool: { connect: async () => client } as unknown as Pool, calls };
}

afterEach(() => resetSharedActivity());

it("shares one projection run between Hub views and reads exact tasks live", async () => {
  const { pool, calls } = fakePool();
  const now = Date.parse("2026-11-08T23:00:00Z");
  const since = new Date(now - 86_400_000).toISOString();
  await Promise.all(["active", "attention", "waiting"].map((view) =>
    readRockdevActivity(pool, ActivityQuerySchema.parse({ view, since }), now)));
  expect(calls.projection).toBe(1);
  expect(calls.shared).toBe(3);
  await readRockdevActivity(pool, ActivityQuerySchema.parse({ view: "all", since }), now + SHARED_PROJECTION_MS - 1);
  expect(calls.projection).toBe(1);
  await readRockdevActivity(pool, ActivityQuerySchema.parse({ id: "rockdev:discovery:x" }), now);
  expect(calls.live).toBe(1);
  expect(calls.projection).toBe(1);
  // A longer history than the shared run holds is projected again with that horizon.
  const week = new Date(now - 7 * 86_400_000).toISOString();
  await readRockdevActivity(pool, ActivityQuerySchema.parse({ view: "history", since: week }), now);
  expect(calls.projection).toBe(2);
  expect(calls.horizons.at(-1)).toBe(week);
  // A run older than the sharing window is not reused.
  await readRockdevActivity(pool, ActivityQuerySchema.parse({ view: "active", since }), now + SHARED_PROJECTION_MS + 1);
  expect(calls.projection).toBe(3);
});
