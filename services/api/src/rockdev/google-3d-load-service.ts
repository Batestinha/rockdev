import { GOOGLE_3D_DAILY_LIMIT, GOOGLE_3D_MONTHLY_LIMIT, type Google3DLoadAllowance } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import type {PoolClient} from 'pg';

/** Admission limits for Rockdev, not a provider billing guarantee. All API
 * instances serialize admissions in PostgreSQL; clients never supply time or counts. */
export class Google3DLoadService {
  constructor(private readonly pool: DatabasePool) {}

  /** Read-only hint for the toggle. reserve() remains the atomic authority. */
  async status(): Promise<Google3DLoadAllowance> {
    const {rows:[usage]}=await this.pool.query<{daily:number;monthly:number;next_day:Date;next_month:Date}>(`
      WITH t AS (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now), p AS (
        SELECT date_trunc('day',now) AS day,date_trunc('month',now) AS month FROM t
      ) SELECT (SELECT count(*)::int FROM rockdev.google_3d_load_allowances
          WHERE reserved_at >= p.day AT TIME ZONE 'UTC') AS daily,
        (SELECT count(*)::int FROM rockdev.google_3d_load_allowances
          WHERE reserved_at >= p.month AT TIME ZONE 'UTC') AS monthly,
        (p.day+interval '1 day') AT TIME ZONE 'UTC' AS next_day,
        (p.month+interval '1 month') AT TIME ZONE 'UTC' AS next_month FROM p
    `);
    if(!usage)throw new Error('Google 3D usage status unavailable');
    if(usage.monthly>=GOOGLE_3D_MONTHLY_LIMIT)
      return {allowed:false,period:'MONTH',resetsAt:usage.next_month.toISOString()};
    if(usage.daily>=GOOGLE_3D_DAILY_LIMIT)
      return {allowed:false,period:'DAY',resetsAt:usage.next_day.toISOString()};
    return {allowed:true};
  }

  async reserve(actorId: string, transaction?:PoolClient): Promise<Google3DLoadAllowance> {
    const client = transaction ?? await this.pool.connect();
    try {
      if(!transaction)await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '5s'");
      await client.query("SET LOCAL statement_timeout = '8s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev.google_3d_load_allowances.v1', 0))");
      // Read time after acquiring the lock, so waiting requests cannot inherit
      // the preceding day/month. UTC periods are independent of browser clocks.
      const { rows: [period] } = await client.query<{ now: Date; day: Date; month: Date; next_day: Date; next_month: Date }>(`
        WITH t AS (SELECT clock_timestamp() AS now), p AS (
          SELECT now, date_trunc('day', now AT TIME ZONE 'UTC') AS day,
            date_trunc('month', now AT TIME ZONE 'UTC') AS month FROM t
        ) SELECT now, day AT TIME ZONE 'UTC' AS day, month AT TIME ZONE 'UTC' AS month,
          (day + interval '1 day') AT TIME ZONE 'UTC' AS next_day,
          (month + interval '1 month') AT TIME ZONE 'UTC' AS next_month FROM p
      `);
      const { rows: [used] } = await client.query<{ daily: number; monthly: number }>(`
        SELECT count(*) FILTER (WHERE reserved_at >= $1)::int AS daily, count(*)::int AS monthly
        FROM rockdev.google_3d_load_allowances WHERE reserved_at >= $2
      `, [period!.day, period!.month]);
      let result: Google3DLoadAllowance;
      if (used!.monthly >= GOOGLE_3D_MONTHLY_LIMIT) {
        result = { allowed: false, period: "MONTH", resetsAt: period!.next_month.toISOString() };
      } else if (used!.daily >= GOOGLE_3D_DAILY_LIMIT) {
        result = { allowed: false, period: "DAY", resetsAt: period!.next_day.toISOString() };
      } else {
        await client.query("INSERT INTO rockdev.google_3d_load_allowances (reserved_at, actor_id) VALUES ($1, $2)", [period!.now, actorId]);
        result = { allowed: true };
      }
      if(!transaction)await client.query("COMMIT");
      return result;
    } catch (error) {
      if(!transaction)await client.query("ROLLBACK");
      throw error;
    } finally { if(!transaction)client.release(); }
  }
}
