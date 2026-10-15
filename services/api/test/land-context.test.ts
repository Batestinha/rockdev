import {describe,it,expect,vi} from 'vitest';
import {ownershipCategory,combinedOwnership,incultoEstimate} from '../src/rockdev/land-context-service.js';
import {LegacyCadastralContextService as CadastralContextService} from '../src/rockdev/legacy-cadastral-context-service.js';
import type {LandRecord} from '@topomare/rockdev-contracts';
const record=(code:string,verified=true)=>({properties:{cos25v1_n4_c:code,rockdev_cos_code_verified:verified}} as unknown as LandRecord);
const geometry={type:'Polygon',coordinates:[[[0,0],[4,0],[4,4],[0,4],[0,0]],[[1,1],[3,1],[3,3],[1,3],[1,1]]]};
const parcel={type:'Feature',id:'parcel-a',properties:{reference:'source value'},geometry};
const doc=(value:unknown)=>({value,sha256:'a'.repeat(64),byteSize:500});
describe('explicit ownership evidence and conservative COS estimates',()=>{
  it('does not confuse State private domain with individual private property or use a manager as evidence',()=>{
    expect(ownershipCategory('Domínio privado do Estado')).toBe('STATE');
    expect(ownershipCategory('Terrenos Baldios')).toBe('COMMUNAL');
    expect(ownershipCategory('Comunidade local')).toBe('COMMUNAL');
    expect(ownershipCategory('Domínio privado das autarquias locais')).toBe('MUNICIPAL');
    expect(ownershipCategory('Domínio privado das pessoas coletivas de utilidade pública administrativa')).toBe('OTHER_INSTITUTIONAL');
    for(const value of ['Sim','Terrenos privados ou domínio hídrico em A. P.','ICNF',null,''])expect(ownershipCategory(value)).toBe('UNKNOWN');
    expect(combinedOwnership([])).toBe('UNKNOWN');expect(combinedOwnership(['STATE','COMMUNAL'])).toBe('CONFLICTING');
    expect(combinedOwnership(['STATE','UNKNOWN','STATE'])).toBe('STATE');
  });
  it('keeps boundary disagreements and unknown codes uncertain',()=>{
    expect(incultoEstimate([record('6.1.1.1')])).toBe('LIKELY');
    for(const code of ['3.1.2.1','7.1.2.1','7.1.3.1'])expect(incultoEstimate([record(code)])).toBe('UNCERTAIN');
    expect(incultoEstimate([record('2.1.1.1')])).toBe('NOT_INDICATED');
    expect(incultoEstimate([record('unknown',false)])).toBe('UNCERTAIN');
    expect(incultoEstimate([record('6.1.1.1'),record('2.1.1.1')])).toBe('UNCERTAIN');expect(incultoEstimate([])).toBe('UNCERTAIN');
  });
});
describe('bounded parcel context',()=>{
  it('uses exact point containment including holes, caches successful answers and keeps stable provider references',async()=>{
    const read=vi.fn(async()=>doc({type:'FeatureCollection',features:[parcel],numberMatched:1})),service=new CadastralContextService(read);
    const signal=new AbortController().signal;
    expect((await service.context({coordinate:[.5,.5]},signal)).parcels[0]?.reference).toBe('parcel-a');
    await service.context({coordinate:[.5,.5]},signal);expect(read).toHaveBeenCalledTimes(1);
    expect((await service.context({coordinate:[2,2]},signal)).status).toBe('NO_MATCH');
    expect((await service.context({coordinate:[1,2]},signal)).status).toBe('READY');
  });
  it('never caches a timeout or truncated collection as no parcel',async()=>{
    const read=vi.fn(async()=>doc({type:'FeatureCollection',features:[],links:[{rel:'next',href:'https://example.org/next'}]}));
    const service=new CadastralContextService(read),signal=new AbortController().signal;
    expect((await service.context({coordinate:[0,0]},signal)).status).toBe('UNAVAILABLE');
    await service.context({coordinate:[0,0]},signal);expect(read).toHaveBeenCalledTimes(2);
    read.mockRejectedValueOnce(new Error('Timeout'));expect((await service.context({coordinate:[0,0]},signal)).status).toBe('UNAVAILABLE');
  });
});

it('reads immutable SQLite parts with exact containment and keeps one record for multiple parts',async()=>{
  const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
  const {DatabaseSync}=await import('node:sqlite'),{gzipSync}=await import('node:zlib'),{LandSnapshot}=await import('../src/rockdev/land-context-service.js');
  const root=await mkdtemp(join(tmpdir(),'rockdev-land-snapshot-test-'));
  try{
    const path=join(root,'land.sqlite'),db=new DatabaseSync(path),release={id:'10000000-0000-5000-8000-000000000001',sourceKey:'cos2025',featureCount:1,partCount:2,
      compilerSha256:'b'.repeat(64),sourceEvidence:{sha256:'a'.repeat(64)},acquiredAt:'2026-10-12T12:00:00Z',sourceUrl:'https://example.org/cos'};
    db.exec('CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE features(feature_id TEXT PRIMARY KEY,properties TEXT);CREATE TABLE parts(id INTEGER PRIMARY KEY,feature_id TEXT,geometry BLOB);CREATE VIRTUAL TABLE part_bounds USING rtree(id,west,east,south,north);');
    for(const [key,value] of Object.entries({source_complete:true,id:release.id,source_key:release.sourceKey,source_sha256:'a'.repeat(64),feature_count:1,part_count:2,compiler_sha256:'b'.repeat(64)}))db.prepare('INSERT INTO metadata VALUES(?,?)').run(key,JSON.stringify(value));
    db.prepare('INSERT INTO features VALUES(?,?)').run('1',JSON.stringify({cos25v1_n4_c:'6.1.1.1',cos25v1_n1_c:'6'}));
    for(let id=1;id<=2;id++){db.prepare('INSERT INTO parts VALUES(?,?,?)').run(id,'1',gzipSync(JSON.stringify(geometry)));db.prepare('INSERT INTO part_bounds VALUES(?,?,?,?,?)').run(id,0,4,0,4);}db.close();
    const {LandContextService}=await import('../src/rockdev/land-context-service.js');
    const verify=vi.fn(async()=>{await new Promise(resolve=>setTimeout(resolve,5));return path;});
    const service=new LandContextService({} as never,{verify,path:async()=>path} as never);
    const edition={...release,artifact:{sha256:'c'.repeat(64)}} as never;
    const concurrent=await Promise.all([service.snapshot(edition),service.snapshot(edition),service.snapshot(edition)]);
    for(const reader of concurrent)reader.close();expect(verify).toHaveBeenCalledTimes(1);
    const snapshot=new LandSnapshot(path,release as never);
    try{expect(snapshot.forBounds([0,0,4,4]).map(p=>p.category)).toEqual(['6','6']);expect(snapshot.forBounds([5,5,6,6])).toEqual([]);expect(snapshot.forPoint([.5,.5])).toHaveLength(1);expect(snapshot.forPoint([2,2])).toHaveLength(0);expect(snapshot.forPoint([1,2])).toHaveLength(1);}finally{snapshot.close();}
  }finally{await rm(root,{recursive:true,force:true});}
});
