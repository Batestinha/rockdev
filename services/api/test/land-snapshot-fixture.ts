import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rename,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync} from 'node:zlib';
import {LandReleaseSchema,type LandRelease} from '@topomare/rockdev-contracts';
import type {DiscoveryDatabase} from '../src/rockdev/discovery-support.js';
export const rectangle=(w:number,s:number,e:number,n:number)=>({type:'Polygon' as const,coordinates:[[[w,s],[e,s],[e,n],[w,n],[w,s]]]});
export async function landSnapshotFixture(db:DiscoveryDatabase,sourceKey:LandRelease['sourceKey']='cos2025',
  records=[{geometry:rectangle(-9.04,38.4,-9.03,38.415),properties:{cos25v1_n1_c:'9'}},
    {geometry:rectangle(-9.085,38.455,-9.075,38.465),properties:{cos25v1_n1_c:'8'}}]){
  const root=await mkdtemp(join(tmpdir(),'rockdev-land-overlay-test-')),path=join(root,'source.sqlite'),id=randomUUID();
  const previous=process.env.ROCKDEV_DISCOVERY_DATA_ROOT;process.env.ROCKDEV_DISCOVERY_DATA_ROOT=root;
  const cleanup=async()=>{if(previous===undefined)delete process.env.ROCKDEV_DISCOVERY_DATA_ROOT;else process.env.ROCKDEV_DISCOVERY_DATA_ROOT=previous;await rm(root,{recursive:true,force:true});};
  console.info(JSON.stringify({owner:'rockdev-land-overlay-test',root,removalCondition:'fixture finally'}));
  try{
    const sqlite=new DatabaseSync(path);
    sqlite.exec('CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE features(feature_id TEXT PRIMARY KEY,properties TEXT);CREATE TABLE parts(id INTEGER PRIMARY KEY,feature_id TEXT,geometry BLOB);CREATE VIRTUAL TABLE part_bounds USING rtree(id,west,east,south,north);');
    for(const [key,value] of Object.entries({source_complete:true,id,source_key:sourceKey,source_sha256:'a'.repeat(64),feature_count:records.length,part_count:records.length,compiler_sha256:'b'.repeat(64)}))sqlite.prepare('INSERT INTO metadata VALUES(?,?)').run(key,JSON.stringify(value));
    for(const [i,record] of records.entries()){
      sqlite.prepare('INSERT INTO features VALUES(?,?)').run(String(i),JSON.stringify(record.properties));
      sqlite.prepare('INSERT INTO parts VALUES(?,?,?)').run(i,String(i),gzipSync(JSON.stringify(record.geometry)));
      const coordinates=record.geometry.coordinates.flat();
      sqlite.prepare('INSERT INTO part_bounds VALUES(?,?,?,?,?)').run(i,Math.min(...coordinates.map(c=>c[0]!)),Math.max(...coordinates.map(c=>c[0]!)),Math.min(...coordinates.map(c=>c[1]!)),Math.max(...coordinates.map(c=>c[1]!)));
    }sqlite.close();
    const bytes=await readFile(path),sha256=createHash('sha256').update(bytes).digest('hex'),key=`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`;
    await mkdir(dirname(join(root,key)),{recursive:true});await rename(path,join(root,key));
    const artifact={key,sha256,byteSize:bytes.length,mediaType:'application/vnd.sqlite3'};
    const release=LandReleaseSchema.parse({schemaVersion:1,id,sourceKey,edition:'SYNTHETIC',sourceUrl:'https://fixture.invalid/land',sourceCrs:'EPSG:4326',acquiredAt:new Date().toISOString(),compilerSha256:'b'.repeat(64),featureCount:records.length,partCount:records.length,artifact,
      sourceEvidence:{...artifact,sha256:'a'.repeat(64),key:'discovery/artifacts/sha256/aa/'+'a'.repeat(64)}});
    await db.query('INSERT INTO rockdev.land_data_releases(id,source_key,manifest) VALUES($1,$2,$3)',[id,sourceKey,JSON.stringify(release)]);
    await db.query("INSERT INTO rockdev.land_data_sources(key,active_release_id,state,requested_by,next_refresh_at) VALUES($1,$2,'READY',$2,clock_timestamp()+interval '30 days')",[sourceKey,id]);
    return {root,release,cleanup};
  }catch(error){await cleanup();throw error;}
}
