import {DiscoveryScanPayloadSchema} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import {captureScanPolicyInputs,policyMaskForCell,scanningInputs,scanningCellPreparations,scanningLock} from './scanning-plan-service.js';
import {discoveryDigest,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

const pending=`FROM rockdev.discovery_polygon_replacement_requests r JOIN rockdev.discovery_jobs j ON j.id=r.job_id
 WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_polygon_replacements p WHERE p.job_id=r.job_id)
 AND EXISTS(SELECT 1 FROM rockdev.national_processing_control c WHERE c.territory=j.territory AND NOT c.paused)
 AND (j.territory<>'MAINLAND' OR rockdev.scanning_cell_allowed(
   floor((j.payload#>>'{terrain,cell,bounds,0}')::float/512)::int,floor((j.payload#>>'{terrain,cell,bounds,1}')::float/512)::int))`;
export async function pendingPolygonReplacements(db:DiscoveryDatabase){
 return Boolean((await db.query('SELECT 1 '+pending+' LIMIT 1')).rowCount);
}
export async function queuePolygonReplacements(db:PoolClient){
 await scanningLock(db);
 const rows=(await db.query<{id:string;payload:unknown;territory:string;priority:number}>('SELECT j.id,j.payload,j.territory,j.priority '+pending+' ORDER BY r.requested_at,r.job_id LIMIT 16 FOR UPDATE OF r SKIP LOCKED')).rows;
 if(!rows.length)return 0;
 const inputs=await captureScanPolicyInputs(db),frozen=await scanningInputs(db);let queued=0;
 for(const row of rows){
  const previous=DiscoveryScanPayloadSchema.parse(row.payload),terrain=previous.terrain!;
  const planned=row.territory==='MAINLAND'&&frozen?await scanningCellPreparations(db,Math.floor(terrain.cell.bounds[0]/512),Math.floor(terrain.cell.bounds[1]/512),'LIDAR',terrain.sourceManifestSha256):[null];
  if(!planned.length)continue;
  const choice=planned[0],mask=choice?.mask??await policyMaskForCell(db,terrain.cell.bounds,terrain.source.nativeCrs,terrain.cell.haloMetres,inputs);
  const {settlementMask:_settlementMask,settlementSnapshotId:_settlementSnapshotId,...preparation}=terrain;
  const payload=DiscoveryScanPayloadSchema.parse({...previous,terrain:{...preparation,scanPolicyMask:mask},
    ...(choice?{configuration:{...previous.configuration,...choice.inputs.configuration},models:choice.inputs.models.LIDAR}:{})});
  const sha=discoveryDigest({kind:'SCAN',payload}),id=discoveryUuid(sha);
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
   VALUES($1,$2,'SCAN',$3,$2,$4,$5) ON CONFLICT DO NOTHING`,[id,sha,JSON.stringify(payload),row.territory,row.priority]);
  await db.query(`INSERT INTO rockdev.discovery_manual_scan_work(request_id,cell_x,cell_y,job_id)
   SELECT request_id,cell_x,cell_y,$2 FROM rockdev.discovery_manual_scan_work WHERE job_id=$1 ON CONFLICT DO NOTHING`,[row.id,id]);
  await db.query('INSERT INTO rockdev.discovery_polygon_replacements(job_id,replacement_job_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[row.id,id]);queued++;
 }
 return queued;
}

/** Use the same source-qualified, uncertainty-eroded polygons as preparation.
 * A proposal must have no excluded pixels throughout its object/source face. */
export async function polygonCandidateExclusions(db:DiscoveryDatabase,geometry:unknown,crs:string){
 const epsg=Number(crs.slice(5));
 const row=(await db.query<{bounds:[number,number,number,number]}>(`WITH g AS(SELECT ST_Transform(ST_GeomFromGeoJSON($1),$2::int) g)
  SELECT jsonb_build_array(ST_XMin(g),ST_YMin(g),ST_XMax(g),ST_YMax(g)) bounds FROM g`,[JSON.stringify(geometry),epsg])).rows[0]!;
 const inputs=await captureScanPolicyInputs(db),mask=await policyMaskForCell(db,row.bounds,crs,0,{...inputs,mainlandBoundaryId:null});
 const geology=mask.components.find(component=>component.kind==='GEOLOGY')?.geometry;
 if(!geology)return [];
 const intersects=(await db.query<{excluded:boolean}>(`SELECT ST_Area(ST_Intersection(ST_GeomFromGeoJSON($1),ST_GeomFromGeoJSON($2))::geography)>0 excluded`,[JSON.stringify(geometry),JSON.stringify(geology)])).rows[0]!.excluded;
 return intersects?[`SCAN_POLICY_GEOLOGY:${mask.sha256}`]:[];
}
