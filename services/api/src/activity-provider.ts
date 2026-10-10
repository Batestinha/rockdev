import type { Pool } from "pg";
import type { ActivityQuery } from "./activity-contract.js";
import { readSqlActivity } from "./activity-sql.js";
const RAW_ACTIVITY_SQL = `
 SELECT 'discovery' AS kind,CASE WHEN j.kind='SCAN' THEN 'terrain-analysis' ELSE 'discovery-maintenance' END AS activity,to_jsonb(j)||jsonb_build_object(
 'title',replace(j.kind,'_',' ')||' · '||j.territory||' · '||coalesce(j.payload->>'sourceId',left(j.id::text,8)),
 'state',CASE WHEN p.paused AND j.kind NOT IN('PUBLISH_MAP_LAYERS','REFRESH_PRIORITIES') AND (j.state='QUEUED' OR j.state='RUNNING' AND (j.lease_until IS NULL OR j.lease_until<now())) THEN 'paused' WHEN j.state='RUNNING' AND (j.lease_until IS NULL OR j.lease_until<now()) THEN 'queued' ELSE j.state::text END,
 'service_class',CASE WHEN rockdev.discovery_manual_job(j) THEN 'foreground' ELSE 'background' END,'path','/') AS j
 FROM rockdev.discovery_jobs j LEFT JOIN rockdev.national_processing_control p USING(territory)
 UNION ALL SELECT 'map-pack','map-packs',to_jsonb(w)||jsonb_build_object('id',r.id,'title','Map preparation · '||left(r.id::text,8),'created_at',r.requested_at,'actor_user_id',r.actor_user_id,'path','/')
 FROM rockdev.national_map_pack_requests r JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id
 UNION ALL SELECT 'export','exports',to_jsonb(j)||jsonb_build_object('actor_user_id',j.requested_by,'title','Drawing export · '||left(j.drawing_document_id::text,8),'path','/') FROM rockdev.drawing_export_jobs j
 UNION ALL SELECT 'acquisition','source-updates',to_jsonb(j)||coalesce(to_jsonb(e),'{}'::jsonb)||jsonb_build_object('id',j.id,'created_at',j.queued_at,'updated_at',coalesce(e.occurred_at,j.queued_at),'title','Source acquisition · '||left(j.id::text,8),'path','/')
 FROM rockdev.dgt_acquisition_jobs j LEFT JOIN LATERAL(SELECT state,occurred_at,failure_code FROM rockdev.dgt_acquisition_job_events WHERE job_id=j.id ORDER BY occurred_at DESC,id DESC LIMIT 1) e ON true`;
export const ROCKDEV_ACTIVITY_SQL = `SELECT kind,activity,j||jsonb_strip_nulls(jsonb_build_object('executor',CASE kind WHEN 'discovery' THEN 'rockdev-detector' WHEN 'map-pack' THEN 'rockdev-map-pack' WHEN 'export' THEN 'rockdev-export' WHEN 'acquisition' THEN 'rockdev-acquisition' END)) AS j FROM (${RAW_ACTIVITY_SQL}) native_tasks`;

export const readRockdevActivity = (pool: Pool, query: ActivityQuery) =>
  readSqlActivity(pool, "rockdev", ROCKDEV_ACTIVITY_SQL, query);
