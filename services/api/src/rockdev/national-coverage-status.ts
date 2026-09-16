import type { DatabasePool } from '../database.js';

export type CoverageViewport={west:number;south:number;east:number;north:number};
// This endpoint deliberately avoids candidate evidence, ranking and coverage geometry.
export async function nationalCoverageStatus(pool:DatabasePool,catalogVersion:string,viewport?:CoverageViewport) {
  const [controls,health,territories,acquisition,local]=await Promise.all([
    pool.query('SELECT territory,paused,priority FROM rockdev.national_processing_control ORDER BY territory'),
    pool.query('SELECT source_id,last_success_at,last_failure_at,failure_code,retry_after FROM rockdev.national_provider_health ORDER BY source_id LIMIT 10000'),
    pool.query(`SELECT p.territory,count(j.id)::int total,count(j.id) FILTER(WHERE state='COMPLETED')::int completed,
      count(j.id) FILTER(WHERE lease_until>clock_timestamp())::int active,
      count(j.id) FILTER(WHERE failure_code IS NOT NULL)::int failed,max(completed_at) "lastProgressAt"
      FROM rockdev.national_processing_control p LEFT JOIN rockdev.discovery_jobs j ON j.territory=p.territory AND j.kind='SCAN' AND j.state<>'CANCELLED' GROUP BY p.territory ORDER BY p.territory`),
    pool.query(`SELECT count(*)::int total,count(*) FILTER(WHERE state='COMPLETED' AND EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=c.id))::int completed,
      count(*) FILTER(WHERE state IN ('PREVIEW','DOWNLOAD','REGISTER'))::int active,
      count(*) FILTER(WHERE failure_code IS NOT NULL)::int failed,count(*) FILTER(WHERE state='EMPTY')::int unavailable,
      max(updated_at) FILTER(WHERE state<>'QUEUED') "lastProgressAt" FROM rockdev.national_acquisition_cells c`),
    viewport?pool.query(`WITH bounds AS (SELECT ST_MakeEnvelope($1,$2,$3,$4,4326) geom),
      jobs AS (SELECT j.*,p.paused FROM rockdev.discovery_jobs j JOIN rockdev.national_processing_control p USING(territory),bounds b
        CROSS JOIN LATERAL(SELECT coalesce(j.payload->'terrain',j.payload->'imagery') source) q
        WHERE j.kind='SCAN' AND j.state<>'CANCELLED' AND ST_Intersects(ST_MakeEnvelope(
          (q.source->'cell'->'bounds'->>0)::float,(q.source->'cell'->'bounds'->>1)::float,
          (q.source->'cell'->'bounds'->>2)::float,(q.source->'cell'->'bounds'->>3)::float,
          substring(q.source->'source'->>'nativeCrs' from 6)::int),ST_Transform(b.geom,substring(q.source->'source'->>'nativeCrs' from 6)::int))),
      cells AS (SELECT c.*,p.paused,EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=c.id) registered FROM rockdev.national_acquisition_cells c JOIN rockdev.national_processing_control p ON p.territory='MAINLAND',bounds b
        WHERE ST_Intersects(ST_MakeEnvelope(cell_x*8000,cell_y*8000,(cell_x+1)*8000,(cell_y+1)*8000,3763),ST_Transform(b.geom,3763)))
      SELECT (SELECT count(*)::int FROM jobs) total,(SELECT count(*)::int FROM jobs WHERE state='COMPLETED') completed,
        (SELECT count(*)::int FROM cells) "acquisitionTotal",(SELECT count(*)::int FROM cells WHERE state='EMPTY' OR (state='COMPLETED' AND registered)) "acquisitionCompleted",
        CASE WHEN NOT EXISTS(SELECT 1 FROM jobs) AND NOT EXISTS(SELECT 1 FROM cells) THEN 'UNCONFIGURED'
        WHEN NOT EXISTS(SELECT 1 FROM jobs WHERE NOT paused) AND NOT EXISTS(SELECT 1 FROM cells WHERE NOT paused) THEN 'PAUSED'
        WHEN EXISTS(SELECT 1 FROM jobs WHERE state NOT IN ('COMPLETED','CANCELLED')) THEN 'SCANNING'
        WHEN EXISTS(SELECT 1 FROM cells WHERE state IN ('PREVIEW','DOWNLOAD','REGISTER')) THEN 'ACQUIRING'
        WHEN EXISTS(SELECT 1 FROM cells WHERE state NOT IN ('COMPLETED','EMPTY') OR (state='COMPLETED' AND NOT registered)) THEN 'QUEUED' ELSE 'PROCESSED' END state`,
      [viewport.west,viewport.south,viewport.east,viewport.north]):Promise.resolve(undefined),
  ]);
  return {schemaVersion:4 as const,contract:'topomare.rockdev.coverage-status.v4' as const,catalogVersion,
    controls:controls.rows,health:health.rows,territories:territories.rows,acquisition:acquisition.rows[0],viewport:local?.rows[0]??null};
}
