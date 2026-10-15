import {describe,it,expect,vi} from 'vitest';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,mkdir,readFile,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import {tmpdir} from 'node:os';
import {gzipSync} from 'node:zlib';
import {CADASTRAL_SOURCE,CadastralReleaseSchema} from '@topomare/rockdev-contracts';
import {CadastralContextService} from '../src/rockdev/cadastral-context-service.js';
import {DiscoveryArtifactStore} from '../src/rockdev/discovery-artifact-store.js';
import type {DatabasePool} from '../src/database.js';
const signal=new AbortController().signal;
const polygon={type:'Polygon',coordinates:[[[0,0],[2,0],[2,2],[0,2],[0,0]],[[.5,.5],[.5,1.5],[1.5,1.5],[1.5,.5],[.5,.5]]]};
async function fixture(run:(f:{service:CadastralContextService;row:Record<string,unknown>;path:string;pool:DatabasePool;store:DiscoveryArtifactStore})=>Promise<void>){
  const root=await mkdtemp(join(tmpdir(),'rockdev-cadastral-local-')),id=randomUUID(),source=join(root,'source.sqlite');
  console.info(JSON.stringify({owner:'cadastral-local-test',root,removalCondition:'fixture finally'}));
  try{
    const db=new DatabaseSync(source);
    db.exec('CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE features(feature_id TEXT PRIMARY KEY,properties TEXT);CREATE TABLE parts(id INTEGER PRIMARY KEY,feature_id TEXT,geometry BLOB);CREATE VIRTUAL TABLE part_bounds USING rtree(id,west,east,south,north);');
    for(const [k,v] of Object.entries({source_complete:true,id,source_key:'dgt-cadastro',inventory_sha256:'a'.repeat(64),compiler_sha256:'b'.repeat(64),feature_count:1,part_count:2}))db.prepare('INSERT INTO metadata VALUES(?,?)').run(k,JSON.stringify(v));
    db.prepare('INSERT INTO features VALUES(?,?)').run('AAA001',JSON.stringify({nationalcadastralreference:'AAA001',label:'Preserved'}));
    for(const part of [1,2]){db.prepare('INSERT INTO parts VALUES(?,?,?)').run(part,'AAA001',gzipSync(JSON.stringify(polygon)));db.prepare('INSERT INTO part_bounds VALUES(?,?,?,?,?)').run(part,0,2,0,2);}
    db.close();const bytes=await readFile(source),sha256=createHash('sha256').update(bytes).digest('hex'),key=`discovery/artifacts/sha256/${sha256.slice(0,2)}/${sha256}`,path=join(root,key);
    await mkdir(dirname(path),{recursive:true});await rename(source,path);
    const artifact={key,sha256,byteSize:bytes.length,mediaType:'application/vnd.sqlite3'};
    const manifest=CadastralReleaseSchema.parse({schemaVersion:2,kind:'CADASTRAL',id,sourceKey:'dgt-cadastro',sourceUrl:CADASTRAL_SOURCE.url,edition:'cadastro',sourceCrs:'EPSG:4326',
      acquiredAt:'2026-10-01T12:00:00Z',acquisitionStartedAt:'2026-10-01T10:00:00Z',acquisitionCompletedAt:'2026-10-01T12:00:00Z',compilerSha256:'b'.repeat(64),inventorySha256:'a'.repeat(64),featureCount:1,partCount:2,
      shards:[{artifact,bounds:[0,0,2,2],featureCount:1,partCount:2}],sourceEvidence:[artifact]});
    const row:Record<string,unknown>={manifest,state:'READY',failure:null,next_refresh_at:new Date('2026-11-01')};
    const pool={query:vi.fn(async()=>({rows:[row]}))} as unknown as DatabasePool,store=new DiscoveryArtifactStore(root);
    await run({service:new CadastralContextService(pool,store,()=>new Date('2026-10-15')),row,path,pool,store});
  }finally{await rm(root,{recursive:true,force:true});}
}
describe('local cadastral lookup',()=>{
  it('preserves holes, boundary matches, reference and attributes without any HTTP',async()=>{
    const network=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No HTTP permitted'));
    try{await fixture(async({service})=>{
      const covered=await service.context({coordinate:[.2,.2]},signal);
      expect(covered.status).toBe('READY');expect(covered.parcels).toEqual([{reference:'AAA001',properties:{nationalcadastralreference:'AAA001',label:'Preserved'}}]);
      expect(covered.observedAt).toBe('2026-10-01T12:00:00Z');
      expect((await service.context({coordinate:[1,1]},signal)).status).toBe('NO_MATCH');
      expect((await service.context({coordinate:[0,1]},signal)).parcels).toHaveLength(1);
      expect((await service.context({coordinate:[.5,1]},signal)).parcels).toHaveLength(1);
      expect((await service.context({coordinate:[20,20]},signal)).status).toBe('NO_MATCH');
    });expect(network).not.toHaveBeenCalled();}finally{network.mockRestore();}
  });
  it('reevaluates stale and failed refresh states after verification is cached',async()=>fixture(async({service,row,store})=>{
    const verify=vi.spyOn(store,'verify');
    expect((await service.context({coordinate:[.2,.2]},signal)).status).toBe('READY');
    row.state='FAILED';expect((await service.context({coordinate:[.2,.2]},signal)).status).toBe('STALE');
    row.state='READY';row.next_refresh_at=new Date('2026-10-10');expect((await service.context({coordinate:[1,1]},signal)).status).toBe('STALE');
    expect(verify).toHaveBeenCalledTimes(1);
  }));
  it('returns unavailable for absent and corrupt snapshots, never partial results',async()=>fixture(async({service,path,pool})=>{
    await writeFile(path,Buffer.alloc(100));expect((await service.context({coordinate:[.2,.2]},signal)).status).toBe('UNAVAILABLE');
    vi.mocked(pool.query).mockResolvedValue({rows:[]} as never);
    expect((await service.context({coordinate:[.2,.2]},signal)).status).toBe('UNAVAILABLE');
  }));
  it('rejects an aborted request',async()=>fixture(async({service})=>{
    const c=new AbortController();c.abort();await expect(service.context({coordinate:[.2,.2]},c.signal)).rejects.toBeDefined();
  }));
});
