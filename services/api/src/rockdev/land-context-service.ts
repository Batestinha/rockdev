import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {legacyLandRelease,ALL_LAND_SOURCES,LAND_SOURCES,LandVectorReleaseSchema,LandDatasetStatusV2Schema,LandSourceKeyV2Schema,LandContextRequestSchema,LandContextResponseSchema,LandDatasetStatusSchema,
  LandSourceKeySchema,RockdevGeoJsonAreaSchema,geologyContains,type LandRecord,type OwnershipCategory,type LandVectorRelease} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';

const normalize=(s:string)=>s.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().trim().replace(/\s+/g,' ');
export const OWNERSHIP_SOURCE_VALUES:Record<string,OwnershipCategory>={
  'terrenos baldios':'COMMUNAL','comunidade local':'COMMUNAL','dominio privado do estado':'STATE',
  'dominio privado das autarquias locais':'MUNICIPAL',
  'dominio privado das pessoas coletivas de utilidade publica administrativa':'OTHER_INSTITUTIONAL',
};
export function ownershipCategory(raw:unknown):OwnershipCategory {
  if(typeof raw!=='string')return 'UNKNOWN';
  return OWNERSHIP_SOURCE_VALUES[normalize(raw)]??'UNKNOWN';
}
export function incultoEstimate(records:readonly LandRecord[]):'LIKELY'|'NOT_INDICATED'|'UNCERTAIN'{
  const codes=new Set(records.map(r=>r.properties.rockdev_cos_n4_c??r.properties.cos25v1_n4_c));
  if(codes.size!==1)return 'UNCERTAIN';
  const code=[...codes][0];
  if(code==='6.1.1.1')return 'LIKELY';
  if(['3.1.2.1','7.1.2.1','7.1.3.1'].includes(String(code)))return 'UNCERTAIN';
  // The importer validates official codes and all four labels. Unknown records
  // never receive a negative inference merely because their code looks numeric.
  return records.every(r=>r.properties.rockdev_cos_code_verified===true)?'NOT_INDICATED':'UNCERTAIN';
}
export function combinedOwnership(values:readonly OwnershipCategory[]):OwnershipCategory {
  const known=new Set(values.filter(v=>v!=='UNKNOWN'));
  return known.size>1?'CONFLICTING':[...known][0]??'UNKNOWN';
}
const Geometry=RockdevGeoJsonAreaSchema;
export class LandSnapshot {
  readonly db:DatabaseSync;
  constructor(path:string,readonly release:LandVectorRelease){
    this.db=new DatabaseSync(path,{readOnly:true});
    try{
      this.db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048');
      const meta=this.db.prepare('SELECT value FROM metadata WHERE key=?');
      for(const [key,value] of Object.entries({source_complete:true,id:release.id,source_key:release.sourceKey,
        source_sha256:release.sourceEvidence.sha256,feature_count:release.featureCount,part_count:release.partCount,compiler_sha256:release.compilerSha256})){
        if(JSON.parse(String(meta.get(key)?.value))!==value)throw Error('Land snapshot identity or completeness changed');
      }
    }catch(error){this.db.close();throw error;}
  }
  close(){this.db.close();}
  forBounds(bounds:[number,number,number,number]){
    const [west,south,east,north]=bounds;
    const rows=this.db.prepare(`SELECT p.feature_id,p.geometry FROM part_bounds b JOIN parts p ON p.id=b.id
      WHERE b.west<=? AND b.east>=? AND b.south<=? AND b.north>=? LIMIT 6001`).iterate(east,west,north,south);
    const result:{geometry:unknown;category:string}[]=[],properties=new Map<string,string>();let bytes=0;
    const metadata=this.db.prepare('SELECT properties FROM features WHERE feature_id=?');
    for(const row of rows){
      if(result.length>=6000)throw new LandOverlayDetailError();
      const packet=gunzipSync(row.geometry as Uint8Array,{maxOutputLength:1024**2});bytes+=packet.length;
      if(bytes>12*1024**2)throw new LandOverlayDetailError();
      const id=String(row.feature_id);
      if(!properties.has(id)){const value=JSON.parse(String(metadata.get(id)?.properties));
        properties.set(id,this.release.sourceKey==='ifap-baldios2025'?'COMMUNAL':String(value.rockdev_cos_n1_c??value.cos25v1_n1_c??'UNKNOWN'));}
      result.push({geometry:JSON.parse(packet.toString('utf8')),category:properties.get(id)!});
    }
    return result;
  }
  forPoint(coordinate:[number,number]):LandRecord[]{
    const [x,y]=coordinate;
    const rows=this.db.prepare(`SELECT p.id,p.feature_id,p.geometry FROM part_bounds b JOIN parts p ON p.id=b.id
      WHERE b.west<=? AND b.east>=? AND b.south<=? AND b.north>=? ORDER BY p.id LIMIT 1025`).iterate(x,x,y,y);
    let visited=0;let bytes=0;const ids=new Set<string>();
    for(const row of rows){
      if(++visited>1024)throw Error('Land context exceeds its spatial query bound');
      const data=gunzipSync(row.geometry as Uint8Array,{maxOutputLength:1024**2});bytes+=data.length;
      if(bytes>16*1024**2)throw Error('Land context exceeds its geometry bound');
      if(geologyContains(coordinate,Geometry.parse(JSON.parse(data.toString('utf8')))))ids.add(String(row.feature_id));
    }
    if(ids.size>100)throw Error('Land context has too many overlapping records');
    const query=this.db.prepare('SELECT properties FROM features WHERE feature_id=?');
    return [...ids].map(featureId=>({source:this.release.sourceKey,featureId,releaseId:this.release.id,acquiredAt:this.release.acquiredAt,
      sourceUrl:this.release.sourceUrl,properties:z.record(z.unknown()).parse(JSON.parse(String(query.get(featureId)?.properties)))}));
  }
}
export class LandContextService {
  private verified=new Set<string>();
  private verifying=new Map<string,Promise<void>>();
  constructor(private pool:DatabasePool,private store=new DiscoveryArtifactStore()){}
  async snapshot(release:LandVectorRelease){
    const digest=release.artifact.sha256;
    if(!this.verified.has(digest)){
      let pending=this.verifying.get(digest);
      if(!pending){pending=this.store.verify(release.artifact).then(()=>{this.verified.add(digest);
        while(this.verified.size>2)this.verified.delete(this.verified.values().next().value!);
      }).finally(()=>this.verifying.delete(digest));this.verifying.set(digest,pending);}
      await pending;
    }
    return new LandSnapshot(await this.store.path(release.artifact),release);
  }
  async local(key:string,coordinate:[number,number]){
    const row=(await this.pool.query(`SELECT r.manifest,s.state,s.next_refresh_at FROM rockdev.land_data_sources s
      JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.key=$1 AND s.enabled`,[key])).rows[0];
    if(!row)return {status:'UNAVAILABLE' as const,records:[],message:'Dataset has not been acquired.'};
    try{
      const release=LandVectorReleaseSchema.parse(row.manifest);
      const snapshot=await this.snapshot(release);
      try{const records=snapshot.forPoint(coordinate),stale=row.state!=='READY'||row.next_refresh_at<=new Date();
        return {status:stale?'STALE' as const:records.length?'READY' as const:'NO_MATCH' as const,records,
          message:stale?'Previous complete source release; refresh pending or failed.':null};
      }finally{snapshot.close();}
    }catch{return {status:'UNAVAILABLE' as const,records:[],message:'The retained dataset could not be read.'};}
  }
  async context(raw:unknown){
    const q=LandContextRequestSchema.parse(raw),empty={status:'UNAVAILABLE' as const,records:[],message:null};
    const cos=q.section==='ownership'?empty:await this.local('cos2025',q.coordinate);
    const ifap=q.section==='classification'?empty:await this.local('ifap-baldios2025',q.coordinate);
    const refloa=q.section==='classification'?[]:(await this.pool.query(`SELECT p.key,s.id,s.acquired_at,p.adapter_config->>'url' url,f.feature_key,f.properties
      FROM rockdev.scanning_source_packages p JOIN rockdev.overlay_sources o ON o.source_id=p.id
      JOIN rockdev.scanning_source_snapshots s ON s.id=p.active_snapshot_id JOIN rockdev.scanning_source_features f ON f.snapshot_id=s.id
      WHERE p.key=ANY($1) AND p.enabled AND o.publication_allowed AND s.state='COMPLETE'
      AND ST_Covers(f.geometry,ST_SetSRID(ST_MakePoint($2,$3),4326)) ORDER BY p.key,f.feature_key LIMIT 51`,
      [['icnf.refloa-rf','icnf.refloa-aicnf'],...q.coordinate])).rows;
    if(refloa.length>50)throw Error('Too many REFLOA matches');
    const health=q.section==='classification'?[]:(await this.pool.query(`SELECT p.key,p.enabled,o.publication_allowed,p.next_refresh_at,s.state FROM rockdev.scanning_source_packages p JOIN rockdev.overlay_sources o ON o.source_id=p.id LEFT JOIN rockdev.scanning_source_snapshots s ON s.id=p.active_snapshot_id WHERE p.key=ANY($1)`,[['icnf.refloa-rf','icnf.refloa-aicnf']])).rows;
    const incomplete=health.length!==2||health.some(s=>!s.enabled||!s.publication_allowed||s.state!=='COMPLETE'||s.next_refresh_at<=new Date());
    const evidence=refloa.map(r=>{const rawValue=r.properties.PROPRIEDA??r.properties.FIRST_PROPRIEDA??null;
      return {source:r.key,featureId:r.feature_key,releaseId:r.id,acquiredAt:r.acquired_at.toISOString(),sourceUrl:r.url,properties:r.properties,
        rawValue:rawValue===null?null:String(rawValue),category:ownershipCategory(rawValue)};});
    evidence.push(...ifap.records.map(r=>({...r,rawValue:'IFAP Baldios',category:'COMMUNAL' as const})));
    return LandContextResponseSchema.parse({schemaVersion:1,classification:{...cos,estimate:incultoEstimate(cos.records),ruleVersion:1},
      ownership:{status:evidence.length?(incomplete||ifap.status!=='READY'&&ifap.status!=='NO_MATCH'?'STALE':'READY'):incomplete?'UNAVAILABLE':ifap.status,
        category:combinedOwnership(evidence.map(r=>r.category)),evidence,message:[ifap.message,incomplete?'Some REFLOA ownership coverage is unavailable or stale.':null].filter(Boolean).join(' ')||null}});
  }
}
export class LandOverlayDetailError extends Error {
  constructor(){super('Zoom in to see all land polygons.');}
}
export async function landDatasetStatus(pool:Pick<DatabasePool,'query'>,version:1|2=1){
  const rows=(await pool.query('SELECT s.*,r.manifest FROM rockdev.land_data_sources s LEFT JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.key=ANY($1)',[version===1?LAND_SOURCES.map(s=>s.key):ALL_LAND_SOURCES.map(s=>s.key)])).rows;
  return (version===1?LandDatasetStatusSchema:LandDatasetStatusV2Schema).parse({schemaVersion:version,sources:(version===1?LAND_SOURCES:ALL_LAND_SOURCES).map(s=>{
    const r=rows.find(r=>r.key===s.key);return {key:s.key,title:s.title,edition:r?.manifest?.edition??s.edition,enabled:r?.enabled??false,
      state:!r?'UNCONFIGURED':r.state==='READY'&&r.next_refresh_at<=new Date()?'STALE':r.state,
      failure:r?.failure??null,release:r?.manifest?.schemaVersion===3?legacyLandRelease(LandVectorReleaseSchema.parse(r.manifest)):r?.manifest??null,nextRefreshAt:r?.next_refresh_at?.toISOString()??null};})});
}
export async function requestLandRefresh(pool:Pick<DatabasePool,'query'>,raw:unknown,actor:string,version:1|2=1){
  const {key}=z.object({key:version===1?LandSourceKeySchema:LandSourceKeyV2Schema}).strict().parse(raw);
  await pool.query(`INSERT INTO rockdev.land_data_sources(key,state,requested_by) VALUES($1,'PENDING',$2)
    ON CONFLICT(key) DO UPDATE SET state=CASE WHEN rockdev.land_data_sources.state='BUILDING' THEN 'BUILDING' ELSE 'PENDING' END,
      enabled=true,requested_at=clock_timestamp(),requested_by=$2,failure=NULL,
      refresh_deferred_reason=NULL,refresh_deferred_until=NULL`,[key,actor]);
  return landDatasetStatus(pool,version);
}
