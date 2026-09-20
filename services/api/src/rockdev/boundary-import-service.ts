import {z} from 'zod';
import {Sha256Schema,UuidSchema,canonicalJson} from '@topomare/rockdev-contracts';
import {createHash} from 'node:crypto';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';

const sha=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const SourceUrl=z.string().url().max(4000).refine(s=>new URL(s).protocol==='https:');
export const BoundaryDiagnosticSchema=z.object({schemaVersion:z.literal(1),id:UuidSchema,
  dataset:z.enum(['SNAC','REN','REFLOA-RF','REFLOA-AICNF']),sourceUrl:SourceUrl,
  status:z.enum(['PENDING','FAILED','UNAVAILABLE']),reason:z.string().min(10).max(2000),
  alternatives:z.array(z.object({url:SourceUrl,checkedAt:z.string().datetime({offset:true}),
    outcome:z.enum(['TIMEOUT','NETWORK_ERROR','HTTP_ERROR','NO_GEOMETRY','RETIRED','NO_DATA']),
    detail:z.string().min(5).max(2000),receiptSha256:Sha256Schema.nullable()}).strict()).min(1).max(20),
}).strict().superRefine((v,c)=>{
  if(v.status==='UNAVAILABLE'&&(v.alternatives.length<2||v.alternatives.some(a=>!['NO_GEOMETRY','RETIRED','NO_DATA'].includes(a.outcome))))
    c.addIssue({code:'custom',message:'Transient failures cannot omit a required source; retain definitive results from official alternatives'});
});
export async function recordBoundaryDiagnostic(db:DiscoveryDatabase,raw:unknown){
  const input=BoundaryDiagnosticSchema.parse(raw),digest=sha(canonicalJson(input));
  const prior=(await db.query('SELECT sha256 FROM rockdev.discovery_boundary_imports WHERE id=$1',[input.id])).rows[0];
  if(prior&&prior.sha256!==digest)throw Error('Diagnostic ID already binds another source result');
  await db.query(`INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,required,status,reason,diagnostics,sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT DO NOTHING`,[input.id,input.dataset,input.sourceUrl,input.status!=='UNAVAILABLE',
    input.status,input.reason,JSON.stringify(input.alternatives),digest]);
  return {id:input.id,status:input.status,required:input.status!=='UNAVAILABLE'};
}
export const BoundaryManifestSchema=z.object({schemaVersion:z.literal(1),id:UuidSchema,sha256:Sha256Schema,
  dataset:z.enum(['SNAC','REN','REFLOA-RF','REFLOA-AICNF','ARRABIDA']),name:z.string().min(1).max(200),
  sourceUrl:SourceUrl,required:z.boolean(),expectedFeatures:z.number().int().min(1).max(100000),acquiredAt:z.string().datetime({offset:true}),
  pages:z.array(z.object({pageKey:z.string().min(1).max(100),file:z.string().regex(/^normalized-[a-zA-Z0-9-]+\.json$/u),
    url:SourceUrl,sha256:Sha256Schema,normalizedSha256:Sha256Schema,byteSize:z.number().int().positive().max(64*1024**2),
    identifiers:z.array(z.string().min(1).max(200)).min(1).max(10000),featureCount:z.number().int().min(1).max(10000),
    acquiredAt:z.string().datetime({offset:true})}).strict()).min(1).max(100000),
}).strict().superRefine((m,c)=>{
  const ids=m.pages.flatMap(p=>p.identifiers);
  if(new Set(m.pages.map(p=>p.pageKey)).size!==m.pages.length||new Set(ids).size!==ids.length||ids.length!==m.expectedFeatures||
    m.pages.some(p=>p.identifiers.length!==p.featureCount))c.addIssue({code:'custom',message:'Manifest must cover each expected identifier exactly once'});
});
const Position=z.tuple([z.number().min(-32).max(-5),z.number().min(29).max(43)]);
const Geometry=z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(z.array(Position).min(4).max(1000000)).min(1).max(10000)).min(1).max(100000)}).strict();
const Feature=z.object({id:z.string().min(1).max(200),properties:z.record(z.unknown()),geometry:Geometry}).strict();

/** Each retained page commits independently. Only verified complete inventories
 * create selectable snapshots; retrying an interrupted import reuses its pages. */
export async function importBoundarySnapshot(pool:DatabasePool,raw:unknown,readPage:(file:string)=>Promise<Buffer>){
  const manifest=BoundaryManifestSchema.parse(raw),{id,sha256,...content}=manifest;
  if(sha(canonicalJson(content))!==sha256)throw Error('Boundary manifest checksum differs from its retained content');
  await discoveryTransaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`boundary:${id}`]);
    const old=(await db.query('SELECT sha256 FROM rockdev.discovery_boundary_imports WHERE id=$1',[id])).rows[0];
    if(old&&old.sha256!==sha256)throw Error('Boundary import ID already binds another source');
    await db.query(`INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,required,status,expected_features,sha256)
      VALUES($1,$2,$3,$4,'IMPORTING',$5,$6) ON CONFLICT DO NOTHING`,[id,manifest.dataset,manifest.sourceUrl,manifest.required,manifest.expectedFeatures,sha256]);
  });
  try{
    for(const page of manifest.pages){
      const prior=(await pool.query('SELECT sha256 FROM rockdev.discovery_boundary_pages WHERE import_id=$1 AND page_key=$2',[id,page.pageKey])).rows[0];
      if(prior){if(prior.sha256!==page.sha256)throw Error('Boundary page binding changed');continue;}
      const bytes=await readPage(page.file);
      if(bytes.length>64*1024**2||sha(bytes)!==page.normalizedSha256)throw Error('Normalized boundary page differs from its retained checksum');
      const features=z.array(Feature).max(10000).parse(JSON.parse(bytes.toString('utf8')));
      if(features.length!==page.featureCount||new Set(features.map(f=>f.id)).size!==features.length||features.some(f=>!page.identifiers.includes(f.id)))
        throw Error('Normalized boundary identifiers differ from the acquired page');
      await discoveryTransaction(pool,async db=>{
        await db.query("SET LOCAL statement_timeout='120s'");
        await db.query('SELECT id FROM rockdev.discovery_boundary_imports WHERE id=$1 FOR UPDATE',[id]);
        if((await db.query('SELECT 1 FROM rockdev.discovery_boundary_pages WHERE import_id=$1 AND page_key=$2',[id,page.pageKey])).rowCount)return;
        for(const feature of features)await db.query(`INSERT INTO rockdev.discovery_boundary_features(import_id,feature_id,properties,geometry)
          VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4),4326))`,[id,feature.id,JSON.stringify(feature.properties),JSON.stringify(feature.geometry)]);
        await db.query(`INSERT INTO rockdev.discovery_boundary_pages(import_id,page_key,source_url,sha256,identifiers,feature_count,acquired_at)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,page.pageKey,page.url,page.sha256,JSON.stringify(page.identifiers),page.featureCount,page.acquiredAt]);
        await db.query(`UPDATE rockdev.discovery_boundary_imports SET status='IMPORTING',reason=NULL,
          imported_features=imported_features+$2,updated_at=clock_timestamp() WHERE id=$1`,[id,features.length]);
      });
    }
    await discoveryTransaction(pool,async db=>{
      await db.query("SET LOCAL statement_timeout='600s'");
      await db.query('SELECT id FROM rockdev.discovery_boundary_imports WHERE id=$1 FOR UPDATE',[id]);
      const count=(await db.query(`SELECT count(*)::int n FROM rockdev.discovery_boundary_features WHERE import_id=$1`,[id])).rows[0]!.n;
      if(count!==manifest.expectedFeatures)throw Error('Boundary import is incomplete');
      await db.query(`UPDATE rockdev.discovery_boundary_imports SET status='COMPLETE',reason=NULL,updated_at=clock_timestamp() WHERE id=$1`,[id]);
      await db.query(`INSERT INTO rockdev.discovery_boundary_snapshots(id,dataset,name,sha256,feature_count,metadata,geometry)
        SELECT $1,$2,$3,$4,$5,$6,ST_Multi(ST_CollectionExtract(ST_UnaryUnion(ST_Collect(geometry)),3))
        FROM rockdev.discovery_boundary_features WHERE import_id=$1 ON CONFLICT DO NOTHING`,
        [id,manifest.dataset,manifest.name,sha256,manifest.expectedFeatures,JSON.stringify(manifest)]);
      if(manifest.dataset==='SNAC')await deriveArrabidaBoundary(db,id,manifest.sourceUrl,sha256);
    });
    return {id,dataset:manifest.dataset,status:'COMPLETE',features:manifest.expectedFeatures};
  }catch(error){
    await pool.query(`UPDATE rockdev.discovery_boundary_imports SET status='FAILED',reason=$2,updated_at=clock_timestamp()
      WHERE id=$1 AND status<>'COMPLETE'`,[id,String(error).slice(0,2000)]);throw error;
  }
}

async function deriveArrabidaBoundary(db:DiscoveryDatabase,parent:string,url:string,parentSha:string){
  // Native projected union and centroid are calculated from this official park,
  // never a municipality rectangle or a hand-picked location.
  const id=(await db.query<{id:string}>("SELECT md5($1)::uuid id",[`ARRABIDA:${parent}`])).rows[0]!.id;
  if((await db.query('SELECT 1 FROM rockdev.discovery_boundary_snapshots WHERE id=$1',[id])).rowCount)return;
  const selected=(await db.query<{id:string}>(`SELECT feature_id id FROM rockdev.discovery_boundary_features WHERE import_id=$1
    AND properties->>'codigo_ac'='PNA' AND properties->>'tipo'='RNAP' ORDER BY feature_id`,[parent])).rows;
  if(!selected.length)throw Error('Complete SNAC snapshot has no official Parque Natural da Arrábida feature');
  const digest=sha(canonicalJson({parentSha,features:selected.map(f=>f.id),selection:{codigo_ac:'PNA',tipo:'RNAP'}}));
  await db.query(`INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,status,expected_features,imported_features,sha256)
    VALUES($1,'ARRABIDA',$2,'IMPORTING',$3,$3,$4)`,[id,url,selected.length,digest]);
  await db.query(`INSERT INTO rockdev.discovery_boundary_features SELECT $1,feature_id,properties,geometry
    FROM rockdev.discovery_boundary_features WHERE import_id=$2 AND feature_id=ANY($3)`,[id,parent,selected.map(f=>f.id)]);
  await db.query(`INSERT INTO rockdev.discovery_boundary_pages VALUES($1,'official-park',$2,$3,$4,$5,clock_timestamp())`,
    [id,url,digest,JSON.stringify(selected.map(f=>f.id)),selected.length]);
  await db.query("UPDATE rockdev.discovery_boundary_imports SET status='COMPLETE' WHERE id=$1",[id]);
  await db.query(`INSERT INTO rockdev.discovery_boundary_snapshots(id,dataset,name,sha256,feature_count,metadata,geometry)
    SELECT $1,'ARRABIDA','Parque Natural da Arrábida',$2,$3,$4,
      ST_Multi(ST_Transform(ST_UnaryUnion(ST_Collect(ST_Transform(geometry,3763))),4326))
    FROM rockdev.discovery_boundary_features WHERE import_id=$1`,[id,digest,selected.length,JSON.stringify({parentSnapshotId:parent,parentSha256:parentSha,sourceUrl:url,selection:{codigo_ac:'PNA',tipo:'RNAP'},nativeCrs:'EPSG:3763'})]);
}
