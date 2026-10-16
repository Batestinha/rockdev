import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdir,open,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {z} from 'zod';
import type pg from 'pg';
import {canonicalJson,DatasetObservationSchema,type DatasetObservation} from '@topomare/rockdev-contracts';
export const fingerprint=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const ALLOWED=new Set(['download.geofabrik.de','build-metadata.protomaps.dev','build.protomaps.com']);
export async function providerResponse(url:string,signal:AbortSignal,method:'GET'|'HEAD'='GET'){
  const u=new URL(url);if(u.protocol!=='https:'||u.username||u.password||u.port&&u.port!=='443'||!ALLOWED.has(u.hostname))throw Error('Unapproved dataset provider URL');
  const r=await fetch(url,{method,redirect:'error',signal,headers:{'user-agent':'Rockdev-dataset-refresh/1','accept-encoding':'identity'}});
  if(!r.ok)throw Error(`${u.hostname} returned HTTP ${r.status}`);return r;
}
export async function boundedResponse(response:Response,maximum:number){
  const length=response.headers.get('content-length');if(length!==null&&(!/^\d+$/u.test(length)||Number(length)>maximum))throw Error('Dataset metadata exceeds size bound');
  const parts:Uint8Array[]=[];let size=0;
  for await(const chunk of response.body!){size+=chunk.byteLength;if(size>maximum)throw Error('Dataset metadata exceeds size bound');parts.push(chunk);}
  if(length!==null&&size!==Number(length))throw Error('Incomplete dataset metadata');
  return Buffer.concat(parts,size);
}
const ProtomapsBuild=z.object({key:z.string().regex(/^\d{8}(?:[.-][A-Za-z0-9.-]+)?\.pmtiles$/u),
  version:z.string().regex(/^v?\d+\.\d+\.\d+$/u),size:z.number().int().positive(),b3sum:z.string().regex(/^[a-f0-9]{64}$/u).optional(),md5sum:z.string().regex(/^(?:[a-f0-9]{32}|[A-Za-z0-9+/]{22}==)$/u).optional()}).passthrough();
export function latestCompatibleProtomaps(raw:unknown){
  const builds=z.array(ProtomapsBuild).min(1).max(10000).parse(raw).filter(b=>/^v?4\./u.test(b.version)).sort((a,b)=>b.key.localeCompare(a.key));
  const b=builds[0];if(!b||!b.b3sum&&!b.md5sum)throw Error('No digest-bound Protomaps build compatible with schema 4');
  return {key:b.key,version:b.version,size:b.size,b3sum:b.b3sum??null,md5sum:b.md5sum??null};
}
export async function runDatasetCommand(command:string,args:string[],signal:AbortSignal,log:string){
  const fd=await open(log,'a',0o600);
  try{await new Promise<void>((resolve,reject)=>{
    const child=spawn(command,args,{signal,stdio:['ignore',fd.fd,fd.fd],env:{...process.env,PYTHONDONTWRITEBYTECODE:'1',OMP_NUM_THREADS:'1',TIPPECANOE_MAX_THREADS:'1',PROJ_NETWORK:'OFF'}});
    let timer:ReturnType<typeof setTimeout>|undefined;
    const stop=()=>{child.kill('SIGTERM');timer=setTimeout(()=>child.kill('SIGKILL'),15000);};signal.addEventListener('abort',stop,{once:true});
    child.once('error',reject);child.once('close',code=>{signal.removeEventListener('abort',stop);if(timer)clearTimeout(timer);code===0?resolve():reject(Error(`Dataset stage failed (${command.split('/').at(-1)}, exit ${code})`));});
  });}finally{await fd.close();}
}
export async function boundedJson(path:string,maximum=1024**2){
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{const before=await fd.stat();if(!before.isFile()||before.size>maximum)throw Error('Dataset receipt exceeds bound');
    const bytes=await fd.readFile('utf8'),after=await fd.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('Dataset receipt changed while reading');
    return JSON.parse(bytes) as unknown;}finally{await fd.close();}
}
export async function observeDataset(key:string,root:string,token:string,pool:pg.Pool,signal:AbortSignal):Promise<DatasetObservation>{
  const checkRoot=join(root,'checks',token),scriptRoot=resolve(new URL('..',import.meta.url).pathname);
  if(key==='osm-portugal'){
    const url='https://download.geofabrik.de/europe/portugal-latest.osm.pbf';
    const md5=(await boundedResponse(await providerResponse(url+'.md5',signal),1024)).toString().trim().match(/^([a-f0-9]{32})\s+\*?portugal-latest\.osm\.pbf$/u)?.[1];
    if(!md5)throw Error('Geofabrik checksum response is not a Portugal PBF receipt');
    const head=await providerResponse(url,signal,'HEAD'),byteSize=Number(head.headers.get('content-length'));
    if(!Number.isSafeInteger(byteSize)||byteSize<1024**2||byteSize>1024**3)throw Error('Geofabrik PBF size is outside its bound');
    return {fingerprint:fingerprint({url,md5}),sourcePublishedAt:null,evidence:{url,md5,byteSize,etag:head.headers.get('etag'),lastModified:head.headers.get('last-modified')}};
  }
  if(key==='protomaps'){
    const builds=JSON.parse((await boundedResponse(await providerResponse('https://build-metadata.protomaps.dev/builds.json',signal),4*1024**2)).toString());
    const build=latestCompatibleProtomaps(builds),date=build.key.slice(0,8);
    return {fingerprint:fingerprint(build),sourcePublishedAt:`${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}`,evidence:{...build,url:`https://build.protomaps.com/${build.key}`}};
  }
  if(key.startsWith('routes-')||key==='geology'){
    await mkdir(join(root,'checks'),{recursive:true,mode:0o700});
    const python=process.env.ROCKDEV_REFRESH_PYTHON??'/opt/geospatial/bin/python',log=join(root,'checks',token+'.log');
    // These importers validate complete inventories and retain original bytes.
    // Their normalized fingerprints omit request timestamps and row ordering.
    if(key==='geology')await runDatasetCommand(python,[join(scriptRoot,'build-lneg-geology-source.py'),checkRoot,'--check'],signal,log);
    else await runDatasetCommand(python,[join(scriptRoot,'import-authority-routes.py'),'--source',key.slice(7),'--output',checkRoot,
      '--public-origin',process.env.ROCKDEV_PUBLIC_MAP_ORIGIN??'https://rockdev.topomare.de','--check-only'],signal,log);
    const result=DatasetObservationSchema.parse(await boundedJson(join(checkRoot,'check.json')));
    return {...result,evidence:{...result.evidence,checkDirectory:checkRoot}};
  }
  if(key==='orthophotos'||key==='lidar'){
    const row=(await pool.query(`SELECT id,observed_at,normalized_catalog FROM rockdev.dgt_catalog_snapshots ORDER BY observed_at DESC LIMIT 1`)).rows[0];
    if(!row||Date.now()-new Date(row.observed_at).getTime()>3*86400000)throw Error('The daily DGT catalog is missing or stale');
    const collections=z.array(z.object({providerCollectionId:z.string(),title:z.string(),normalizedCollectionSha256:z.string(),extent:z.unknown().optional()}).passthrough())
      .parse(row.normalized_catalog.collections).filter(c=>(key==='orthophotos'?/orto|orthophoto/iu:/lidar|mdt|mds|laz/iu).test(c.providerCollectionId+' '+c.title))
      .map(({providerCollectionId,title,normalizedCollectionSha256,extent})=>({providerCollectionId,title,normalizedCollectionSha256,...(extent?{extent}:{})}));
    if(!collections.length)throw Error('DGT catalog has no matching source collections');
    // Also re-inventory the already authorized acquisition scope each month:
    // per-item changes need not change a collection-level catalog digest.
    const scope=(await pool.query(`SELECT id FROM (SELECT DISTINCT ON (ST_AsEWKB(p.geometry),p.collection_keys::text) p.id
      FROM rockdev.dgt_acquisition_previews p JOIN rockdev.dgt_acquisition_jobs j ON j.preview_id=p.id
      WHERE p.actor_user_id<>'00000000-0000-5000-8000-000000000317' AND EXISTS(
        SELECT 1 FROM rockdev.dgt_acquisition_inventory i WHERE i.preview_id=p.id AND i.collection_id=ANY($1::text[]))
      ORDER BY ST_AsEWKB(p.geometry),p.collection_keys::text,p.created_at DESC,p.id) scope
      ORDER BY id LIMIT 10001`,[collections.map(c=>c.providerCollectionId)])).rows.map(r=>r.id as string);
    if(scope.length>10000)throw Error('DGT refresh scope exceeds 10000 reviewed previews');
    return {fingerprint:fingerprint({collections,scope,checkPeriod:new Date().toISOString().slice(0,10)}),sourcePublishedAt:null,evidence:{catalogSnapshotId:row.id,collections,scope}};
  }
  throw Error('No registered dataset refresh provider');
}
export async function discardUnchangedCheck(root:string,token:string){
  // Exact token is issued by the database claim; never scan by age/pattern.
  if(!/^[a-f0-9-]{36}$/u.test(token))throw Error('Invalid check ownership token');
  await rm(join(root,'checks',token),{recursive:true,force:true});await rm(join(root,'checks',token+'.log'),{force:true});
}
