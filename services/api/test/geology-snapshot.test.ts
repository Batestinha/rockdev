import {afterEach,describe,it,expect,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import sharp from 'sharp';
import {canonicalJson,GeologyDataReleaseSchema,ROCK_TYPE_TAXONOMY_VERSION} from '@topomare/rockdev-contracts';
import {GeologySnapshot} from '../src/rockdev/geology-snapshot.js';
import {RockTypeService} from '../src/rockdev/rock-type-service.js';
import {PublishedGeologyService} from '../src/rockdev/published-geology-service.js';
import {DiscoveryArtifactStore} from '../src/rockdev/discovery-artifact-store.js';
import {freezeOfflineLneg} from '../src/rockdev/geology-offline-service.js';
import {LnegLocationService} from '../src/rockdev/lneg-location-service.js';

const directories:string[]=[];
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.unstubAllEnvs();for(const directory of directories.splice(0))await rm(directory,{recursive:true,force:true});});
const sha=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
async function fixture(){
  const root=await mkdtemp(join(tmpdir(),'rockdev-geology-data-'));directories.push(root);
  const path=join(root,'staging.sqlite'),db=new DatabaseSync(path),observedAt='2026-09-29T00:00:00Z';
  db.exec(`CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE units(id INTEGER PRIMARY KEY,collection_id TEXT,feature_id TEXT,scale INTEGER,west REAL,south REAL,east REAL,north REAL,packet BLOB);
    CREATE VIRTUAL TABLE unit_bounds USING rtree(id,west,east,south,north);CREATE TABLE source_coverage(x INTEGER,y INTEGER,PRIMARY KEY(x,y));
    CREATE TABLE tiles(z INTEGER,x INTEGER,y INTEGER,packet BLOB,PRIMARY KEY(z,x,y));`);
  const cells=[[970,784]],bounds=[-9.424,38.774,-9.42,38.778],collections=[
    {collectionId:'cgp50k-prt-lneg-en-50k-lithology',scale:50000,name:'Calcários',lithology:'limestone',west:-9.424,east:-9.422},
    {collectionId:'cgp200k-prt-lneg-en-200k-lithology',scale:200000,name:'Quartzito',lithology:'quartzite',west:-9.422,east:-9.421},
    {collectionId:'cgp1m-prt-lneg-en-1m-lithology',scale:1000000,name:'Granito',lithology:'granite',west:-9.424,east:-9.42},
  ];
  const inventory=collections.map(({collectionId,scale})=>({collectionId,scale,unitCount:1,metadataSha256:'a'.repeat(64)}));
  const metadata={id:'00000000-0000-4000-8000-000000000001',source_complete:true,coverage_complete:true,
    observed_at:observedAt,bounds,collections:inventory,source_digest:'b'.repeat(64),taxonomy_version:ROCK_TYPE_TAXONOMY_VERSION,coverage_digest:sha(JSON.stringify(cells)),compiler_sha256:'d'.repeat(64)};
  for(const [key,value] of Object.entries(metadata))db.prepare('INSERT INTO metadata VALUES(?,?)').run(key,JSON.stringify(value));
  db.prepare('INSERT INTO source_coverage VALUES(?,?)').run(970,784);
  for(const [i,unit] of collections.entries()){
    const geometry={type:'Polygon',coordinates:[[[unit.west,bounds[1]],[unit.east,bounds[1]],[unit.east,bounds[3]],[unit.west,bounds[3]],[unit.west,bounds[1]]]]};
    const feature={unit:{collectionId:unit.collectionId,featureId:String(i),scale:unit.scale,name:unit.name,lithology:unit.lithology,age:null},geometry,bounds:[unit.west,bounds[1],unit.east,bounds[3]]};
    db.prepare('INSERT INTO units VALUES(?,?,?,?,?,?,?,?,?)').run(i+1,unit.collectionId,String(i),unit.scale,unit.west,bounds[1]!,unit.east,bounds[3]!,gzipSync(JSON.stringify(feature)));
    db.prepare('INSERT INTO unit_bounds VALUES(?,?,?,?,?)').run(i+1,unit.west,unit.east,bounds[1]!,bounds[3]!);
  }
  const source=new GeologySnapshot(path),renderer=new RockTypeService(source),focused=await renderer.tile({z:15,x:15526,y:12549});source.close();
  const emptyIndex=(await sharp(Buffer.alloc(65536*4),{raw:{width:256,height:256,channels:4}}).png().toBuffer()).toString('base64');
  let tileCount=0;db.exec('BEGIN');
  for(let z=8;z<=15;z++){
    const factor=2**Math.abs(11-z),west=z<=11?Math.floor(970/factor):970*factor,north=z<=11?Math.floor(784/factor):784*factor,width=z<=11?1:factor;
    for(let x=west;x<west+width;x++)for(let y=north;y<north+width;y++){
      const packet=z===15&&x===15526&&y===12549?focused:{...focused,z,x,y,indexPng:emptyIndex,dictionary:[]};
      db.prepare('INSERT INTO tiles VALUES(?,?,?,?)').run(z,x,y,gzipSync(JSON.stringify(packet)));tileCount++;
    }
  }
  db.exec('COMMIT');db.close();
  const bytes=await import('node:fs/promises').then(fs=>fs.readFile(path)),digest=sha(bytes),key=`discovery/artifacts/sha256/${digest.slice(0,2)}/${digest}`;
  await mkdir(dirname(join(root,key)),{recursive:true});await writeFile(join(root,key),bytes);
  const evidence=gzipSync('Synthetic source evidence'),evidenceSha=sha(evidence),evidenceKey=`discovery/artifacts/sha256/${evidenceSha.slice(0,2)}/${evidenceSha}`;
  await mkdir(dirname(join(root,evidenceKey)),{recursive:true});await writeFile(join(root,evidenceKey),evidence);
  const content={schemaVersion:1,contract:'topomare.rockdev.geology-data-release.v1',createdAt:observedAt,observedAt,sourceDigest:metadata.source_digest,
    taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,minimumZoom:8,maximumZoom:15,bounds,collections:inventory,unitCount:3,tileCount,
    coverageCellCount:1,coverageDigest:metadata.coverage_digest,artifact:{key,sha256:digest,byteSize:(await stat(join(root,key))).size,mediaType:'application/vnd.sqlite3'},
    compilerSha256:metadata.compiler_sha256,
    sourceEvidence:{key:evidenceKey,sha256:evidenceSha,byteSize:evidence.length,mediaType:'application/gzip'}};
  const release=GeologyDataReleaseSchema.parse({id:metadata.id,manifestSha256:sha(canonicalJson(content)),...content});
  return {root,path:join(root,key),release,focused};
}
describe('immutable geology data serving',()=>{
  it('serves indexed tiles, point context and outlines with the network unavailable',async()=>{
    const {root,path,release,focused}=await fixture(),fetcher=vi.fn(()=>{throw Error('Network must not be used');});vi.stubGlobal('fetch',fetcher);
    const snapshot=new GeologySnapshot(path);snapshot.verify(release);snapshot.close();
    const query=vi.fn(async(sql:string)=>({rows:sql.includes('geology_data_')?[{revision:'7',manifest:release}]:[]}));
    const geology=new PublishedGeologyService({query} as never,new DiscoveryArtifactStore(root));
    expect(await geology.tile({z:15,x:15526,y:12549},'7')).toEqual(focused);
    expect((await geology.forPoint([-9.423,38.776])).scale).toBe(50000);
    expect((await geology.forPoint([-9.4215,38.776])).scale).toBe(200000);
    expect((await geology.forPoint([-9.4205,38.776])).scale).toBe(1000000);
    expect((await geology.forPoint([-9.3,38.8])).scale).toBeNull();
    const context=await new LnegLocationService({query} as never,geology).context({coordinates:[[-9.423,38.776]]},'7');
    expect(context.samples[0]).toMatchObject({status:'MAPPED',selectedScale:50000,units:[{lithology:'limestone'}]});
    expect((await geology.outline(release.collections[0]!.collectionId,'0','7')).name).toBe('Calcários');
    vi.stubEnv('ROCKDEV_DISCOVERY_DATA_ROOT',root);
    const frozen=await freezeOfflineLneg({query} as never,{west:-9.424,south:38.774,east:-9.42,north:38.778});
    expect(frozen.packet).toMatchObject({releaseId:release.id,revision:'7',manifestSha256:release.manifestSha256});
    expect(frozen.packet.features.map(feature=>feature.unit.lithology)).toEqual(['limestone','quartzite','granite']);
    expect(frozen.binding.contextSha256).toBe(sha(canonicalJson(frozen.packet)));expect(fetcher).not.toHaveBeenCalled();geology.close();
  });
  it('rejects an incomplete build instead of silently showing a geology gap',async()=>{
    const {path,release}=await fixture(),db=new DatabaseSync(path);
    db.prepare('DELETE FROM tiles WHERE z=15 AND x=15526 AND y=12549').run();db.close();
    const snapshot=new GeologySnapshot(path);
    expect(()=>snapshot.verify(release)).toThrow(/coverage is incomplete/);
    await expect(snapshot.tile({z:15,x:15526,y:12549})).rejects.toThrow(/missing a required tile/);
    expect((await snapshot.tile({z:15,x:15000,y:12549})).dictionary).toEqual([]);snapshot.close();
  });
  it('bounds concurrent tile decoding, coalesces duplicates and reuses retained packets',async()=>{
    const {root,release,focused}=await fixture();let active=0,maximum=0;
    const decode=vi.spyOn(GeologySnapshot.prototype,'tile').mockImplementation(async raw=>{
      active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,3));active--;
      return {...focused,...raw as {z:number;x:number;y:number}};
    });
    const query=vi.fn(async()=>({rows:[{revision:'7',manifest:release}]}));
    const geology=new PublishedGeologyService({query} as never,new DiscoveryArtifactStore(root));
    const coordinate={z:15,x:15526,y:12549};
    await Promise.all([geology.tile(coordinate,'7'),geology.tile(coordinate,'7')]);
    expect(decode).toHaveBeenCalledTimes(1);await geology.tile(coordinate,'7');expect(decode).toHaveBeenCalledTimes(1);
    await Promise.all(Array.from({length:24},(_,i)=>geology.tile({...coordinate,x:15527+i},'7')));
    expect(maximum).toBe(4);geology.close();
  });
  it('serializes point reads and keeps geometry out of aggregate context results',async()=>{
    const {root,release}=await fixture();let active=0,maximum=0;
    const original=GeologySnapshot.prototype.forPoint;
    vi.spyOn(GeologySnapshot.prototype,'forPoint').mockImplementation(async function(coordinate){
      active++;maximum=Math.max(maximum,active);await new Promise(resolve=>setTimeout(resolve,3));
      try{return await original.call(this,coordinate);}finally{active--;}
    });
    const query=vi.fn(async()=>({rows:[{revision:'7',manifest:release}]}));
    const geology=new PublishedGeologyService({query} as never,new DiscoveryArtifactStore(root));
    const results=await Promise.all(Array.from({length:32},()=>geology.forPoint([-9.423,38.776],'7')));
    expect(maximum).toBe(1);expect(results[0]!.features[0]).toEqual({unit:expect.objectContaining({lithology:'limestone'})});geology.close();
  });
  it('rejects a changed source inventory or spatial coverage proof',async()=>{
    const {path,release}=await fixture(),snapshot=new GeologySnapshot(path);
    expect(()=>snapshot.verify({...release,coverageDigest:'c'.repeat(64)})).toThrow(/coverage proof/);
    expect(()=>snapshot.verify({...release,collections:release.collections.map(c=>({...c,unitCount:2}))})).toThrow(/source inventory/);
    snapshot.close();
  });
});
