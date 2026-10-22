import type pg from 'pg';
import {z} from 'zod';
import {RockdevDgtAcquisitionPolygonSchema,RockdevDgtCollectionKeySchema,DiscoverySourceRegistrationSchema} from '@topomare/rockdev-contracts';
import {RockdevDgtAcquisitionService} from '../../services/api/src/rockdev/dgt-acquisition-service.js';
import {discoveryUuid} from '../../services/api/src/rockdev/discovery-support.js';
import {fingerprint} from './dataset-refresh-providers.js';
import type {BuildClaim} from './dataset-refresh-state.js';
import {DiscoveryService} from '../../services/api/src/rockdev/discovery-service.js';
const actor='00000000-0000-5000-8000-000000000317';
export function normalizedDgtItems(items:Record<string,unknown>[]){
  return items.map(({collectionId,itemId,assetKey,stableMetadataSha256})=>({collectionId,itemId,assetKey,stableMetadataSha256}))
    .sort((a,b)=>{const x=[a.collectionId,a.itemId,a.assetKey].join('\0'),y=[b.collectionId,b.itemId,b.assetKey].join('\0');return x<y?-1:x>y?1:0;});
}
const NativeRecord=z.object({sha256:z.string().regex(/^[a-f0-9]{64}$/u),byte_size:z.coerce.number().int().positive().max(64*1024**3),
  native:z.object({profile:z.literal('DGT_LAZ_14_V1'),metadataSha256:z.string().regex(/^[a-f0-9]{64}$/u),pointCount:z.number().int().positive().max(50_000_000),
    metricBounds:z.tuple([z.number().finite(),z.number().finite(),z.number().finite(),z.number().finite()]),nativeCrs:z.literal('EPSG:3763'),
    pointFormat:z.literal(8),lasVersion:z.literal('1.4'),compressed:z.literal(true)}).strict()}).strict();
/** National cells replace their current preview pointer when re-inventoried.
 * Recover an older reviewed cell only when its retained polygon exactly matches
 * the fixed cell and halo; arbitrary coastal polygons keep the strict boundary gate. */
export const DGT_REFRESH_SCOPE_SQL=`WITH retained AS (
  SELECT p.collection_keys,p.geometry,
    floor(ST_X(ST_Centroid(ST_Transform(p.geometry,3763)))/8000)::int x,
    floor(ST_Y(ST_Centroid(ST_Transform(p.geometry,3763)))/8000)::int y
  FROM rockdev.dgt_acquisition_previews p WHERE p.id=$1),
  expected AS (SELECT *,ST_AsGeoJSON(ST_Envelope(ST_Transform(ST_Segmentize(
    ST_MakeEnvelope(x*8000-512,y*8000-512,(x+1)*8000+512,(y+1)*8000+512,3763),1000),4326)))::jsonb native_geometry
    FROM retained), matched AS (
  SELECT *,abs(x)<=100 AND abs(y)<=100 AND ST_Equals(geometry,ST_SetSRID(ST_GeomFromGeoJSON(native_geometry),4326)) national FROM expected)
  SELECT collection_keys,CASE WHEN national THEN native_geometry ELSE ST_AsGeoJSON(geometry,17)::jsonb END geometry,
    CASE WHEN national THEN x END cell_x,CASE WHEN national THEN y END cell_y FROM matched`;
export async function refreshDgtScope(pool:pg.Pool,claim:BuildClaim){
  const scope=z.array(z.string().uuid()).max(10000).parse(claim.evidence.scope),state={...claim.checkpoint};
  const index=z.number().int().min(0).max(scope.length).parse(state.index??0),jobs=z.array(z.string().uuid()).parse(state.jobs??[]);
  const service=new RockdevDgtAcquisitionService(pool);
  if(index===scope.length)return {next:'publish',checkpoint:{...state,jobs,imported:jobs.length>0},ready:true};
  const before=(await pool.query(DGT_REFRESH_SCOPE_SQL,[scope[index]])).rows[0];
  if(!before)throw Error('Reviewed DGT refresh scope is unavailable');
  const collections=z.array(RockdevDgtCollectionKeySchema).parse(before.collection_keys).filter(k=>claim.key==='orthophotos'?k==='ORTOS_2025':k!=='ORTOS_2025');
  if(!collections.length)throw Error('DGT refresh would leave its existing acquisition scope');
  const mutation=(phase:string)=>discoveryUuid(`dataset-refresh:${claim.versionId}:${index}:${state.previewAttempt??0}:${phase}`);
  if(claim.stage==='acquire'){
    const preview=await service.requestPreview(actor,{mutationId:mutation('preview'),geometry:RockdevDgtAcquisitionPolygonSchema.parse(before.geometry),collections},
      before.cell_x===null||before.cell_x===undefined?undefined:{x:before.cell_x,y:before.cell_y});
    return {next:'inventory',checkpoint:{...state,index,jobs,previewId:preview.previewId},ready:false,wait:true};
  }
  const previewId=z.string().uuid().parse(state.previewId);
  if(claim.stage==='inventory'){
    const preview=await service.preview(actor,previewId);
    if(preview.state==='BUILDING')return {next:'inventory',checkpoint:state,ready:false,wait:true};
    if(preview.state==='EXPIRED')return {next:'acquire',checkpoint:{...state,previewAttempt:Number(state.previewAttempt??0)+1},ready:false};
    if(preview.state==='FAILED')throw Error('DGT source inventory failed; previous coverage retained');
    if(!('inventory' in preview))throw Error('DGT inventory is incomplete');
    const previous=(await pool.query(`SELECT collection_id "collectionId",item_id "itemId",asset_key "assetKey",stable_metadata_sha256 "stableMetadataSha256"
      FROM rockdev.dgt_acquisition_inventory WHERE preview_id=coalesce((SELECT d.preview_id
        FROM rockdev.dataset_refresh_dgt_scopes d JOIN rockdev.dataset_refresh_versions v ON v.id=d.version_id
        WHERE d.original_preview_id=$1 AND v.key=$2 ORDER BY d.completed_at DESC LIMIT 1),$1)
      AND collection_id=ANY($3::text[])`,[scope[index],claim.key,[...new Set(preview.inventory.map(i=>i.collectionId))]])).rows;
    const items=normalizedDgtItems(preview.inventory);
    // Missing newer coverage leaves older acquired data usable. Never delete or
    // repin a reviewed scan, source receipt, offline pack or user selection.
    if(!items.length||fingerprint(normalizedDgtItems(previous))===fingerprint(items)){
      await pool.query(`INSERT INTO rockdev.dataset_refresh_dgt_scopes(version_id,original_preview_id,preview_id)
        VALUES($1,$2,$3) ON CONFLICT DO NOTHING`,[claim.versionId,scope[index],previewId]);
      return {next:'acquire',checkpoint:{...state,index:index+1,jobs,previewAttempt:0},ready:false};
    }
    const result=await service.confirm(actor,previewId,{mutationId:mutation('confirm'),inventorySha256:preview.inventorySha256});
    return {next:'await-acquisition',checkpoint:{...state,jobId:result.job.jobId,jobs:[...new Set([...jobs,result.job.jobId])]},ready:false,wait:true};
  }
  if(claim.stage==='await-acquisition'){
    const jobId=z.string().uuid().parse(state.jobId);
    const receipt=(await pool.query('SELECT receipt_sha256 FROM rockdev.dgt_acquisition_receipts WHERE job_id=$1',[jobId])).rows[0];
    if(!receipt){
      const event=(await pool.query('SELECT state FROM rockdev.dgt_acquisition_job_events WHERE job_id=$1 ORDER BY occurred_at DESC,id DESC LIMIT 1',[jobId])).rows[0];
      if(event&&['FAILED','CANCELLED','QUARANTINED'].includes(event.state))throw Error('DGT acquisition failed; previous coverage retained');
      return {next:'await-acquisition',checkpoint:state,ready:false,wait:true};
    }
    // Native LAZ file metadata is already verified by the acquisition worker.
    // Register a new immutable source; existing manual scans keep their frozen
    // inputs, while new compatible scan work derives from the new source.
    let sourceSha:string|null=null;
    if(claim.key==='lidar'&&collections.includes('LIDAR_LAZ')){
      const raw=z.array(NativeRecord).min(1).max(200).parse((await pool.query(`SELECT DISTINCT ON(sha256) sha256,byte_size,native FROM rockdev.dgt_raw_publications WHERE job_id=$1 ORDER BY sha256 LIMIT 201`,[jobId])).rows);
      const records=[...new Map(raw.map(r=>[r.sha256,r])).values()];
      if(!records.length||records.length>200)throw Error('Refreshed native source exceeds its supported asset bound');
      const assets=[...new Map(records.map(r=>[r.sha256,{fileName:r.sha256+'.laz',sha256:r.sha256,byteSize:Number(r.byte_size),
        metricBounds:r.native.metricBounds,acquisitionObjectKey:`sha256/${r.sha256.slice(0,2)}/${r.sha256}`}])).values()];
      const count=records.reduce((n,r)=>n+Number(r.native.pointCount),0),area=assets.reduce((n,a)=>n+(a.metricBounds[2]-a.metricBounds[0])*(a.metricBounds[3]-a.metricBounds[1]),0);
      const registration=DiscoverySourceRegistrationSchema.parse({modality:'LIDAR',territory:'MAINLAND',geography:before.geometry,priority:0,
        source:{sourceId:'dgt-refresh-'+scope[index],sourceVersion:'receipt-'+receipt.receipt_sha256.slice(0,32),nativeCrs:'EPSG:3763',
          resolutionMetres:Math.sqrt(area/count),acquiredAt:null,license:'CC BY 4.0',attribution:'© Direção-Geral do Território',analysisAllowed:true,
          format:'LAS_LAZ',verticalDatum:'Cascais height datum',pointCloud:{pointCount:count,pointFormat:8,lasVersion:'1.4',compressed:true},assets}});
      sourceSha=(await new DiscoveryService(pool).register(registration,null)).sourceManifestSha256;
    }
    await pool.query(`INSERT INTO rockdev.dataset_refresh_dgt_scopes(version_id,original_preview_id,preview_id,job_id,source_manifest_sha256)
      VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[claim.versionId,scope[index],previewId,jobId,sourceSha]);
    return {next:'acquire',checkpoint:{...state,index:index+1,jobs,previewAttempt:0},ready:false};
  }
  throw Error('Unknown DGT refresh stage');
}
