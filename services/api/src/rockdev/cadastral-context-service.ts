import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import {z} from 'zod';
import {CADASTRAL_SOURCE,CoordinateContextRequestSchema,CadastralContextSchema,CadastralReleaseSchema,
  RockdevGeoJsonAreaSchema,geologyContains,type CadastralRelease} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';

/** Only immutable local data is consulted. No network dependency or fallback. */
export class CadastralContextService {
  private verified=new Map<string,Promise<string>>();
  constructor(private pool:DatabasePool,private store=new DiscoveryArtifactStore(),private now=()=>new Date()){}
  private async path(shard:CadastralRelease['shards'][number]){
    const key=shard.artifact.sha256+':'+shard.artifact.byteSize;
    let pending=this.verified.get(key);
    if(!pending){
      pending=this.store.verify(shard.artifact).catch(error=>{this.verified.delete(key);throw error;});
      this.verified.set(key,pending);
      while(this.verified.size>64)this.verified.delete(this.verified.keys().next().value!);
    }
    await pending;
    // Retain the inexpensive immutable path/size check on every use.
    return this.store.path(shard.artifact);
  }
  async context(raw:unknown,signal:AbortSignal){
    const {coordinate}=CoordinateContextRequestSchema.parse(raw),[x,y]=coordinate;
    let observedAt=this.now().toISOString();
    const common={schemaVersion:1 as const,sourceUrl:CADASTRAL_SOURCE.url,viewerUrl:CADASTRAL_SOURCE.metadataUrl};
    try{
      signal.throwIfAborted();
      const row=(await this.pool.query(`SELECT r.manifest,s.state,s.failure,s.next_refresh_at FROM rockdev.land_data_sources s
        JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.key='dgt-cadastro' AND s.enabled`)).rows[0];
      if(!row)throw Error('No complete cadastral snapshot has been downloaded.');
      const release=CadastralReleaseSchema.parse(row.manifest);observedAt=release.acquiredAt;
      const parcels=new Map<string,{reference:string;properties:Record<string,unknown>}>();let parts=0,bytes=0;
      for(const shard of release.shards){
        const b=shard.bounds;if(x<b[0]||x>b[2]||y<b[1]||y>b[3])continue;
        signal.throwIfAborted();const db=new DatabaseSync(await this.path(shard),{readOnly:true});
        try{
          db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-2048');
          const meta=db.prepare('SELECT value FROM metadata WHERE key=?');
          for(const [key,value] of Object.entries({source_complete:true,id:release.id,source_key:release.sourceKey,
            inventory_sha256:release.inventorySha256,compiler_sha256:release.compilerSha256,feature_count:shard.featureCount,part_count:shard.partCount}))
            if(JSON.parse(String(meta.get(key)?.value))!==value)throw Error('Cadastral shard identity changed');
          const properties=db.prepare('SELECT properties FROM features WHERE feature_id=?');
          const rows=db.prepare(`SELECT p.feature_id,p.geometry FROM part_bounds b JOIN parts p ON p.id=b.id
            WHERE b.west<=? AND b.east>=? AND b.south<=? AND b.north>=? ORDER BY p.id LIMIT ?`).iterate(x,x,y,y,1025-parts);
          for(const r of rows){
            signal.throwIfAborted();if(++parts>1024)throw Error('Cadastral lookup exceeds its spatial bound');
            const packet=gunzipSync(r.geometry as Uint8Array,{maxOutputLength:1024**2});bytes+=packet.length;
            if(bytes>16*1024**2)throw Error('Cadastral lookup exceeds its geometry bound');
            if(!geologyContains(coordinate,RockdevGeoJsonAreaSchema.parse(JSON.parse(packet.toString('utf8')))))continue;
            const reference=String(r.feature_id),value=String(properties.get(reference)?.properties);bytes+=Buffer.byteLength(value);
            if(bytes>16*1024**2||Buffer.byteLength(value)>128*1024)throw Error('Cadastral attributes exceed bound');
            const previous=parcels.get(reference),parsed=z.record(z.unknown()).parse(JSON.parse(value));
            if(previous&&JSON.stringify(previous.properties)!==JSON.stringify(parsed))throw Error('Cadastral duplicate references disagree');
            parcels.set(reference,{reference,properties:parsed});if(parcels.size>100)throw Error('Too many overlapping cadastral records');
          }
        }finally{db.close();}
      }
      const stale=row.state==='FAILED'||Boolean(row.failure)||!row.next_refresh_at||new Date(row.next_refresh_at)<=this.now();
      return CadastralContextSchema.parse({...common,observedAt,status:stale?'STALE':parcels.size?'READY':'NO_MATCH',
        message:stale?'Previous complete cadastral download; refresh overdue or failed.':null,parcels:[...parcels.values()]});
    }catch(error){
      signal.throwIfAborted();
      return CadastralContextSchema.parse({...common,observedAt,status:'UNAVAILABLE',
        message:'No usable complete local cadastral snapshot is available. Open SNIC or retry after acquisition.',parcels:[]});
    }
  }
}
