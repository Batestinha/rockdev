import {DiscoverySourceRegistrationSchema,VerifiedRawFileSchema} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction} from './discovery-support.js';
export type IncrementalSourceBinding={x:number;y:number;planId:string;proof:unknown};
type Register=(input:unknown,c:PoolClient,binding:IncrementalSourceBinding)=>Promise<unknown>;
export type PointCell={cell_x:number;cell_y:number;plan_id:string};
/** One active cell and four following cells. Share this frontier between file
 * admission and registration so a large request cannot prefetch its whole area. */
export async function pointCellFrontier(c:Pick<PoolClient,'query'>):Promise<PointCell[]>{
 return (await c.query<PointCell>(`WITH batches AS MATERIALIZED(
   SELECT b.id,b.inputs,s.kind,s.queue_position,s.id selection_id
   FROM rockdev.scanning_manual_batches b
   JOIN rockdev.scanning_selection_batches link ON link.batch_id=b.id
   JOIN rockdev.scanning_selections s ON s.id=link.selection_id
   WHERE rockdev.scanning_manual_ready(b.id)
     AND b.inputs#>>'{configuration,scannerRevision}'=rockdev.discovery_current_scanner_revision()
 ),frontier AS(
   SELECT m.cell_x,m.cell_y,b.inputs->>'acquisitionPlanId' plan_id,
     min(CASE b.kind WHEN 'FRESH' THEN 0 ELSE 1 END) class,min(b.queue_position) position
   FROM batches b JOIN rockdev.scanning_manual_cells m ON m.request_id=b.id
   WHERE m.state IN('PENDING','BLOCKED') AND NOT coalesce((m.mask->>'fullyExcluded')::boolean,false)
   GROUP BY m.cell_x,m.cell_y,b.inputs->>'acquisitionPlanId'
   UNION ALL
   SELECT m.cell_x,m.cell_y,r.inputs->>'acquisitionPlanId',2,0
   FROM rockdev.scanning_control ctl JOIN rockdev.scanning_plan_revisions r ON r.revision=ctl.revision
   JOIN rockdev.scanning_stage_progress stage ON stage.execution_id=ctl.execution_id AND stage.state='ACTIVE'
   JOIN rockdev.scanning_plan_cells m ON m.revision=ctl.revision AND m.stage_id=stage.stage_id
   WHERE rockdev.discovery_automatic_scanning() AND NOT ctl.paused AND rockdev.scanning_stage_allowed(stage.stage_id)
     AND NOT (m.mask->>'fullyExcluded')::boolean
     AND rockdev.scanning_cell_resolution(m.cell_x,m.cell_y,r.inputs,m.mask,ctl.execution_id)->>'state' NOT IN('SCANNED','SKIPPED')
 ) SELECT cell_x,cell_y,plan_id FROM frontier
 WHERE plan_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused)
 GROUP BY cell_x,cell_y,plan_id ORDER BY min(class),min(position),cell_y DESC,cell_x LIMIT 5`)).rows;
}
type NativeDependency={preview_id:string;ordinal:number;job_id:string|null;estimated_bytes:string;
 collection_id:string;item_id:string;asset_key:string;stable_metadata_sha256:string;
 sha256:string|null;present:boolean;record:unknown;receipt_sha256:string|null};
const itemIdentity=(d:NativeDependency)=>[d.collection_id,d.item_id,d.asset_key,d.stable_metadata_sha256].join(':');
/** Frozen searches may meet at an acquisition-area edge. Coverage is proved by
 * their union; an intersecting ready tile by itself never establishes coverage. */
async function nativeCellInputs(c:Pick<PoolClient,'query'>,cell:PointCell){
 const bounds=[cell.cell_x*512-256,cell.cell_y*512-256,(cell.cell_x+1)*512+256,(cell.cell_y+1)*512+256];
 const previews=(await c.query<{id:string;inventory_sha256:string;catalog_sha256:string}>(`
  SELECT p.id,p.inventory_sha256,p.catalog_sha256 FROM rockdev.national_acquisition_cells a
  JOIN rockdev.dgt_acquisition_previews p ON p.id=a.preview_id WHERE a.plan_id=$1
  AND p.collection_keys @> '["LIDAR_LAZ"]'::jsonb AND p.inventory_sha256 IS NOT NULL
  AND ST_Intersects(p.geometry,ST_Transform(ST_Segmentize(ST_MakeEnvelope($2,$3,$4,$5,3763),64),4326))
  ORDER BY p.created_at,p.id LIMIT 17`,[cell.plan_id,...bounds])).rows;
 if(!previews.length||previews.length>16)return;
 const ids=previews.map(p=>p.id);
 const coverage=(await c.query<{complete:boolean;geography:unknown}>(`
  SELECT ST_Covers(ST_UnaryUnion(ST_Collect(geometry)),ST_Transform(ST_Segmentize(ST_MakeEnvelope($2,$3,$4,$5,3763),64),4326)) complete,
   ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($2+256,$3+256,$4-256,$5-256,3763),4326))::jsonb geography
  FROM rockdev.dgt_acquisition_previews WHERE id=ANY($1::uuid[])`,[ids,...bounds])).rows[0]!;
 const dependencies=(await c.query<NativeDependency>(`
  SELECT DISTINCT ON(i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256)
    i.preview_id,i.ordinal,a.acquisition_job_id job_id,i.estimated_bytes,
    i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256,
    ready.sha256,coalesce(ready.present,false) present,ready.record,ready.receipt_sha256
  FROM rockdev.dgt_acquisition_inventory i
  JOIN rockdev.national_acquisition_cells a ON a.preview_id=i.preview_id AND a.plan_id=$6
  LEFT JOIN LATERAL(
   SELECT intent.content_sha256 sha256,p.receipt_sha256,raw.present AND raw.eviction_id IS NULL AND raw.reacquisition_id IS NULL present,v.record
   FROM rockdev.dgt_acquisition_publication_intents intent
   LEFT JOIN rockdev.dgt_raw_publications p ON p.publication_intent_id=intent.id
   JOIN rockdev.dgt_acquisition_jobs j ON j.id=intent.job_id
   JOIN rockdev.dgt_acquisition_inventory same ON same.preview_id=j.preview_id AND same.ordinal=intent.item_ordinal
   LEFT JOIN rockdev.national_raw_cache raw ON raw.sha256=intent.content_sha256
   LEFT JOIN LATERAL(SELECT record FROM rockdev.dgt_raw_verifications WHERE sha256=intent.content_sha256 ORDER BY recorded_at DESC LIMIT 1)v ON true
   WHERE same.collection_id=i.collection_id AND same.item_id=i.item_id AND same.asset_key=i.asset_key
    AND same.stable_metadata_sha256=i.stable_metadata_sha256
   ORDER BY raw.present DESC,intent.job_id,intent.item_ordinal LIMIT 1
  )ready ON true
  WHERE i.preview_id=ANY($1::uuid[]) AND ST_Intersects(i.footprint,ST_Transform(ST_Segmentize(ST_MakeEnvelope($2,$3,$4,$5,3763),64),4326))
  ORDER BY i.collection_id,i.item_id,i.asset_key,i.stable_metadata_sha256,(a.acquisition_job_id IS NOT NULL) DESC,i.preview_id,i.ordinal LIMIT 201`,[ids,...bounds,cell.plan_id])).rows;
 return {previews,dependencies,...coverage};
}
/** One global budget, including dependencies shared by neighbouring acquisition
 * areas. Partial area jobs yield so the next needed area can make progress. */
export async function pointDownloadPlan(c:Pick<PoolClient,'query'>){
 const orders=new Map<string,number[]>(),pins=new Set<string>(),missing=new Set<string>(),seen=new Set<string>();
 const cells=await pointCellFrontier(c);let additional=0;
 for(let index=0;index<cells.length;index++){
  const inputs=await nativeCellInputs(c,cells[index]!);
  if(!inputs||inputs.dependencies.length>200)continue;
  const incoming=inputs.dependencies.filter(d=>!seen.has(itemIdentity(d)));
  const bytes=incoming.reduce((n,d)=>n+Number(d.estimated_bytes),0);
  if(index>0&&additional+bytes>8*1024**3)break;
  if(index>0)additional+=bytes;
  for(const d of incoming){
   seen.add(itemIdentity(d));
   if(d.sha256){pins.add(d.sha256);if(!d.present||!d.record||!d.receipt_sha256)missing.add(d.sha256);}
   else if(d.job_id){const items=orders.get(d.job_id)??[];items.push(d.ordinal);orders.set(d.job_id,items);}
  }
 }
 return {orders,missing:[...missing],pins:[...pins]};
}
/** Claim-side protection is separate from the pure admission/activity plan. */
// A pin keeps the files of the current plan from the raw scrubber for at least 20 minutes after the last claim that
// planned them. Refreshing every pin on every claim locked and rewrote each one each time (11-10), so a pin is
// refreshed only once less than 20 minutes remain, and then to 30: never shorter-lived than before.
export const FRONTIER_PIN_MINIMUM_MINUTES=20,FRONTIER_PIN_MINUTES=30;
export async function pinPointDownloadPlan(c:PoolClient,plan:Awaited<ReturnType<typeof pointDownloadPlan>>){
 await c.query(`INSERT INTO rockdev.dgt_frontier_pins(sha256,expires_at)
  SELECT pin,clock_timestamp()+make_interval(mins=>$3) FROM unnest($1::text[]) pin
  WHERE NOT EXISTS(SELECT 1 FROM rockdev.dgt_frontier_pins held WHERE held.sha256=pin
    AND held.expires_at>=clock_timestamp()+make_interval(mins=>$2))
  ON CONFLICT(sha256) DO UPDATE SET expires_at=excluded.expires_at`,[plan.pins,FRONTIER_PIN_MINIMUM_MINUTES,FRONTIER_PIN_MINUTES]);
}
export async function registerReadyPointCells(pool:DatabasePool,register:Register){
 return discoveryTransaction(pool,async c=>{
  if(!(await c.query<{locked:boolean}>(`SELECT pg_try_advisory_xact_lock(hashtextextended('rockdev:incremental-sources',0)) locked`)).rows[0]!.locked)return 0;
  const cells=await pointCellFrontier(c);let admitted=0;
  for(const cell of cells){
   const inputs=await nativeCellInputs(c,cell);
   if(!inputs?.complete||!inputs.dependencies.length||inputs.dependencies.length>200||
    inputs.dependencies.some(d=>!d.present||!d.record||!d.receipt_sha256))continue;
   const {dependencies}=inputs;
   // Conflicting frozen versions of the same provider item require a new
   // provider inventory, rather than combining two temporal observations.
   if(new Set(dependencies.map(d=>[d.collection_id,d.item_id,d.asset_key].join(':'))).size!==dependencies.length)continue;
   const records=[...new Map(dependencies.map(d=>{const r=VerifiedRawFileSchema.parse(d.record);return [r.sha256,r] as const;})).values()].sort((a,b)=>a.sha256.localeCompare(b.sha256));
   if(records.some(r=>!r.native))continue;
   const area=records.reduce((n,r)=>{const b=r.native!.metricBounds;return n+(b[2]-b[0])*(b[3]-b[1]);},0);
   const pointCount=records.reduce((n,r)=>n+r.native!.pointCount,0);
   const assets=records.map(r=>({fileName:r.sha256+'.laz',sha256:r.sha256,byteSize:r.byteSize,metricBounds:r.native!.metricBounds,
    acquisitionObjectKey:`sha256/${r.sha256.slice(0,2)}/${r.sha256}`}));
   const identity=discoveryDigest({assets,pointCount});
   const registration=DiscoverySourceRegistrationSchema.parse({modality:'LIDAR',territory:'MAINLAND',geography:inputs.geography,priority:0,
    source:{sourceId:`dgt-native-cell-${cell.cell_x}-${cell.cell_y}`,sourceVersion:'files-'+identity.slice(0,32),nativeCrs:'EPSG:3763',
      resolutionMetres:Math.sqrt(area/pointCount),acquiredAt:null,license:'CC BY 4.0',attribution:'© Direção-Geral do Território',
      analysisAllowed:true,assets,format:'LAS_LAZ',verticalDatum:'Cascais height datum',
      pointCloud:{pointCount,pointFormat:8,lasVersion:'1.4',compressed:true}}});
   const result=await register(registration,c,{x:cell.cell_x,y:cell.cell_y,planId:cell.plan_id,proof:{
     contract:'topomare.rockdev.cell-source-set.v1',cell:[cell.cell_x,cell.cell_y],haloMetres:256,
     previews:inputs.previews.map(p=>({previewId:p.id,inventorySha256:p.inventory_sha256,catalogSha256:p.catalog_sha256})),
     dependencies:dependencies.map(d=>({previewId:d.preview_id,ordinal:d.ordinal,metadataSha256:d.stable_metadata_sha256,publicationReceiptSha256:d.receipt_sha256}))}});
   admitted+=Number((result as {queued?:number})?.queued??0);
  }
  return admitted;
 });
}
