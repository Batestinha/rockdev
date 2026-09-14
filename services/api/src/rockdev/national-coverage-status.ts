import type { DatabasePool } from '../database.js';

export type CoverageViewport={west:number;south:number;east:number;north:number};
// This endpoint deliberately avoids candidate evidence, ranking and coverage geometry.
export async function nationalCoverageStatus(pool:DatabasePool,catalogVersion:string,viewport?:CoverageViewport) {
  const [controls,health,territories,acquisition,local]=await Promise.all([
    pool.query('SELECT territory,paused,priority FROM rockdev.national_processing_control ORDER BY territory'),
    pool.query('SELECT source_id,last_success_at,last_failure_at,failure_code,retry_after FROM rockdev.national_provider_health ORDER BY source_id LIMIT 10000'),
    pool.query(`SELECT p.territory,count(j.id)::int total,count(j.id) FILTER(WHERE stage='COMPLETED')::int completed,
      count(j.id) FILTER(WHERE lease_until>clock_timestamp())::int active,
      count(j.id) FILTER(WHERE failure_code IS NOT NULL)::int failed,max(completed_at) "lastProgressAt"
      FROM rockdev.national_processing_control p LEFT JOIN rockdev.national_detector_jobs j USING(territory) GROUP BY p.territory ORDER BY p.territory`),
    pool.query(`SELECT count(*)::int total,count(*) FILTER(WHERE state='COMPLETED')::int completed,
      count(*) FILTER(WHERE state IN ('PREVIEW','DOWNLOAD','REGISTER'))::int active,
      count(*) FILTER(WHERE failure_code IS NOT NULL)::int failed,count(*) FILTER(WHERE state='EMPTY')::int unavailable,
      max(updated_at) FILTER(WHERE state<>'QUEUED') "lastProgressAt" FROM rockdev.national_acquisition_cells`),
    viewport?pool.query(`WITH bounds AS (SELECT ST_MakeEnvelope($1,$2,$3,$4,4326) geom),
      jobs AS (SELECT j.*,p.paused FROM rockdev.national_detector_jobs j JOIN rockdev.national_processing_control p USING(territory),bounds b
        WHERE ST_Intersects(ST_MakeEnvelope(cell_x*2000,cell_y*2000,(cell_x+1)*2000,(cell_y+1)*2000,crs),ST_Transform(b.geom,crs))),
      cells AS (SELECT c.*,p.paused FROM rockdev.national_acquisition_cells c JOIN rockdev.national_processing_control p ON p.territory='MAINLAND',bounds b
        WHERE ST_Intersects(ST_MakeEnvelope(cell_x*8000,cell_y*8000,(cell_x+1)*8000,(cell_y+1)*8000,3763),ST_Transform(b.geom,3763)))
      SELECT (SELECT count(*)::int FROM jobs) total,(SELECT count(*)::int FROM jobs WHERE stage='COMPLETED') completed,
        (SELECT count(*)::int FROM cells) "acquisitionTotal",(SELECT count(*)::int FROM cells WHERE state IN ('COMPLETED','EMPTY')) "acquisitionCompleted",
        CASE WHEN NOT EXISTS(SELECT 1 FROM jobs) AND NOT EXISTS(SELECT 1 FROM cells) THEN 'UNCONFIGURED'
        WHEN NOT EXISTS(SELECT 1 FROM jobs WHERE NOT paused) AND NOT EXISTS(SELECT 1 FROM cells WHERE NOT paused) THEN 'PAUSED'
        WHEN EXISTS(SELECT 1 FROM jobs WHERE stage<>'COMPLETED') THEN 'SCANNING'
        WHEN EXISTS(SELECT 1 FROM cells WHERE state IN ('PREVIEW','DOWNLOAD','REGISTER')) THEN 'ACQUIRING'
        WHEN EXISTS(SELECT 1 FROM cells WHERE state NOT IN ('COMPLETED','EMPTY')) THEN 'QUEUED' ELSE 'PROCESSED' END state`,
      [viewport.west,viewport.south,viewport.east,viewport.north]):Promise.resolve(undefined),
  ]);
  return {schemaVersion:4 as const,contract:'topomare.rockdev.coverage-status.v4' as const,catalogVersion,
    controls:controls.rows,health:health.rows,territories:territories.rows,acquisition:acquisition.rows[0],viewport:local?.rows[0]??null};
}
