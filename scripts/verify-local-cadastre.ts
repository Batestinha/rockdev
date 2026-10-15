/** Read-only production acceptance of the retained national release. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {gunzipSync} from 'node:zlib';
import http from 'node:http';
import https from 'node:https';
import pg from 'pg';
import {CadastralReleaseSchema} from '@topomare/rockdev-contracts';
import {CadastralContextService} from '../services/api/src/rockdev/cadastral-context-service.js';
import {DiscoveryArtifactStore} from '../services/api/src/rockdev/discovery-artifact-store.js';
const path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(process.argv.length!==2||!path||!isAbsolute(path))throw Error('Private Rockdev owner credential required');
const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);let url:string;
try{const s=await h.stat();if(!s.isFile()||s.size>4096||(s.mode&0o077)!==0)throw Error('Invalid credential boundary');url=(await h.readFile('utf8')).trim();}finally{await h.close();}
const endpoint=new URL(url);
if(endpoint.hostname!=='database'||endpoint.pathname!=='/rockdev'||endpoint.username!=='rockdev_owner')throw Error('Dedicated Rockdev owner boundary required');
if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
let outboundHttpCalls=0;
const blocked=()=>{outboundHttpCalls++;throw Error('Local cadastral acceptance attempted an outbound HTTP request');};
globalThis.fetch=blocked;http.request=blocked;http.get=blocked;https.request=blocked;https.get=blocked;
const pool=new pg.Pool({connectionString:url,max:1,connectionTimeoutMillis:5000,options:'-c default_transaction_read_only=on'});
try{
  const row=(await pool.query(`SELECT r.manifest,s.state,s.failure,s.next_refresh_at FROM rockdev.land_data_sources s
    JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.key='dgt-cadastro' AND s.enabled`)).rows[0];
  if(!row||row.state!=='READY'||row.failure||new Date(row.next_refresh_at)<=new Date())throw Error('A current complete cadastral release is required');
  const release=CadastralReleaseSchema.parse(row.manifest),store=new DiscoveryArtifactStore(),service=new CadastralContextService(pool,store),samples=[];
  const signal=AbortSignal.timeout(15*60_000);
  for(const shard of release.shards){
    signal.throwIfAborted();const db=new DatabaseSync(await store.path(shard.artifact),{readOnly:true});
    let sample:{feature_id:string;geometry:Uint8Array};
    try{db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');sample=db.prepare('SELECT feature_id,geometry FROM parts ORDER BY id LIMIT 1').get() as typeof sample;}finally{db.close();}
    if(!sample)throw Error('Empty cadastral shard');
    const geometry=gunzipSync(sample.geometry,{maxOutputLength:1024**2}).toString('utf8');
    const point=(await pool.query(`SELECT ST_X(p) x,ST_Y(p) y FROM(SELECT ST_PointOnSurface(ST_SetSRID(ST_GeomFromGeoJSON($1),4326)) p) s`,[geometry])).rows[0];
    const result=await service.context({coordinate:[point.x,point.y]},signal);
    if(result.status!=='READY'||result.observedAt!==release.acquiredAt||!result.parcels.some(p=>p.reference===sample.feature_id))throw Error('Retained parcel failed its local containment lookup');
    samples.push({sha256:shard.artifact.sha256,status:result.status,matches:result.parcels.length});
  }
  const outside=await service.context({coordinate:[-16,31]},signal);
  if(outside.status!=='NO_MATCH'||outside.observedAt!==release.acquiredAt||outboundHttpCalls!==0)throw Error('Local no-match or no-network contract failed');
  console.log(JSON.stringify({event:'local-cadastre-accepted',releaseId:release.id,features:release.featureCount,shards:samples,
    acquiredAt:release.acquiredAt,noMatch:outside.status,outboundHttpCalls}));
}finally{await pool.end();}
