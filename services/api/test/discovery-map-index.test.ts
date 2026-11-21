import {describe,expect,it,vi} from 'vitest';
import {DiscoveryMapIndex,IDENTITY_MAX_AGE_MS,IDENTITY_TABLES,IDENTITY_TTL_MS,REFINE_CHUNK,RETRY_BASE_MS,summaryCells,type MapIndexEntry} from '../src/rockdev/discovery-map-index.js';
import {VISIBLE_MAP_CANDIDATES} from '../src/rockdev/discovery-service.js';
import type {DatabasePool} from '../src/database.js';

const raw={west:-10,south:36,east:-6,north:43,zoom:5};
const row=(id:number)=>({id:`00000000-0000-4000-8000-${String(id).padStart(12,'0')}`,object_id:`10000000-0000-4000-8000-${String(id).padStart(12,'0')}`,
  kind:'BOULDER',x:-9+id/100000,y:39,score:.8,excluded:false,payload:{pipeline:'OSM'}});
function fixture(count:number){
  let rows=Array.from({length:count},(_,i)=>row(i)),fail=false,now=100,version=0,tokenReadable=true;
  const fused=vi.fn(async(ids:string[])=>{if(fail){fail=false;throw Error('temporary read failure');}return rows.filter(r=>ids.includes(r.object_id));});
  const client={release:vi.fn(),query:vi.fn(async(sql:string,parameters?:unknown[])=>{
    if(sql.includes('pg_stat_user_tables')){if(!tokenReadable)throw Error('permission denied');return {rows:[{token:`${version}:rev`}]};}
    if(sql.includes('discovery_effective_candidate_read'))return {rows:await fused(parameters![0] as string[])};
    if(sql.includes('FROM rockdev.discovery_candidates WHERE'))return {rows};
    if(sql.includes('discovery_current_scanner_revision'))return {rows:[{revision:null}]};
    return {rows:[]};
  })};
  const pool={connect:async()=>client,query:(sql:string,parameters?:unknown[])=>client.query(sql,parameters)} as unknown as DatabasePool;
  const locate=async(points:ReadonlyMap<string,[number,number]>)=>new Map([...points.keys()].map(id=>[id,{country:'country:PT',region:'region:nuts:PT1A'}]));
  const index=new DiscoveryMapIndex(pool,locate,()=>now,async()=>{});
  return {index,fused,client,advance:(ms:number)=>{now+=ms;},failNext:()=>{fail=true;},setRows:(next:typeof rows)=>{rows=next;version++;now+=IDENTITY_TTL_MS+1;},
    write:()=>{version++;},resetStats:()=>{version=-1;},tokenUnreadable:()=>{tokenReadable=false;},
    identityReads:()=>client.query.mock.calls.filter(([sql])=>String(sql).includes('FROM rockdev.discovery_candidates WHERE')&&!String(sql).includes('discovery_effective_candidate_read')).length};
}

describe('full opportunity map summaries',()=>{
  it('counts the whole filtered set and whole areas without a first-page sample',async()=>{
    const f=fixture(1200),first=await f.index.summary(raw);
    expect(first.total).toBe(1200);expect(first.areas).toContainEqual({id:'country:PT',country:'country:PT',count:1200});
    expect(first.cells?.reduce((sum,c)=>sum+c.count,0)).toBe(1200);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    expect(f.fused.mock.calls.every(([ids])=>ids.length<=REFINE_CHUNK)).toBe(true);
    const restricted=await f.index.summary({...raw,east:-8.995});
    expect(restricted.total).toBeLessThan(1200);
    expect(restricted.areas.find(a=>a.id==='country:PT')?.count).toBe(1200);
    expect((await f.index.summary({...raw,sources:'LIDAR_SCANNER'})).total).toBe(0);
    expect((await f.index.summary({...raw,artworks:'MACHINE_CLIFF'})).total).toBe(0);
  });
  it('retries a failed refinement instead of permanently losing those identities',async()=>{
    const f=fixture(4);f.failNext();await f.index.summary(raw);
    await vi.waitFor(()=>expect(f.fused).toHaveBeenCalledTimes(1));
    for(let i=0;i<10;i++)expect((await f.index.summary(raw)).exact).toBe(false);
    expect(f.fused).toHaveBeenCalledTimes(1);f.advance(RETRY_BASE_MS+1);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    expect(f.fused.mock.calls[1]![0]).toEqual(f.fused.mock.calls[0]![0]);
  });
  it('keeps unmatched filtered counts provisional until all evidence is fused',async()=>{
    const f=fixture(1);let finish!:(rows:ReturnType<typeof row>[])=>void;
    f.fused.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const before=await f.index.summary({...raw,sources:'LIDAR_SCANNER'});
    expect(before.total).toBe(0);expect(before.exact).toBe(false);
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    finish([{...row(0),payload:{pipeline:'LIDAR_SCANNER'}}]);
    await vi.waitFor(async()=>expect((await f.index.summary({...raw,sources:'LIDAR_SCANNER'})).total).toBe(1));
    expect((await f.index.summary(raw)).exact).toBe(true);
  });
  it('omits identities absent from fused evidence even when excluded markers are requested',async()=>{
    const f=fixture(1);f.fused.mockResolvedValue([]);await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    const summary=await f.index.summary({...raw,includeExcluded:'true'});
    expect(summary.total).toBe(0);expect(summary.areas).toEqual([]);
  });
  it('does not mark a snapshot current when a write invalidates its pending identity read',async()=>{
    const f=fixture(1);let finish!:()=>void;
    const read=f.client.query.getMockImplementation()!;
    f.client.query.mockImplementation(async(sql,params)=>{
      const result=await read(sql,params);
      if(sql.includes('FROM rockdev.discovery_candidates WHERE'))await new Promise<void>(resolve=>{finish=resolve;});
      return result;
    });
    const pending=f.index.summary(raw);
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    f.index.invalidate([row(0).object_id]);finish();
    expect((await pending).exact).toBe(false);
    f.client.query.mockImplementation(read);
    expect((await f.index.summary(raw)).total).toBe(1);
  });
  it('retains work appended while a short refinement chunk is in flight',async()=>{
    const f=fixture(1);let finish!:(rows:ReturnType<typeof row>[])=>void;
    f.fused.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    await f.index.summary(raw);
    await vi.waitFor(()=>expect(finish).toBeTypeOf('function'));
    for(let i=0;i<100;i++)f.index.invalidate([row(0).object_id]);
    await f.index.summary(raw);finish([row(0)]);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    expect(f.fused).toHaveBeenCalledTimes(2);
  });
  it('refreshes removals and changed records, even when their immutable IDs do not change',async()=>{
    const f=fixture(3);await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    f.setRows([{...row(0),excluded:true},{...row(1),kind:'POTENTIAL_CLIFF'}]);
    await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).total).toBe(1));
    expect((await f.index.summary({...raw,artworks:'MACHINE_CLIFF'})).total).toBe(1);
  });
  it('hydrates a bounded view by the summary identities and does not read detail for dense views',async()=>{
    const small=fixture(2),details=vi.fn(async(_ids:readonly string[],_includeExcluded:boolean,_footprints:boolean,_signal?:AbortSignal)=>[]);
    const response=await small.index.summary(raw,details);
    // Wide views remain aggregates even when sparse; bounded views hydrate actual selected identities.
    expect(details).not.toHaveBeenCalled();expect(response.cells).not.toBeNull();
    const near=await small.index.summary({...raw,south:38,north:40},details);
    expect(details.mock.calls[0]?.[0]).toEqual([row(0).object_id,row(1).object_id]);
    expect(near.cells).toBeNull();expect(near.candidates).toEqual([]);
    const dense=fixture(1000);await dense.index.summary({...raw,south:38,north:40},details);
    expect(details).toHaveBeenCalledTimes(1);
  });
  it('backs off cold identity failures exponentially and resets after recovery',async()=>{
    const f=fixture(1),read=f.client.query.getMockImplementation()!;let attempts=0,fail=true;
    f.client.query.mockImplementation(async(sql,params)=>{
      if(sql.includes('FROM rockdev.discovery_candidates WHERE')&&!sql.includes('discovery_effective_candidate_read')){attempts++;if(fail)throw Error('database timeout');}
      return read(sql,params);
    });
    await expect(f.index.summary(raw)).rejects.toThrow('database timeout');
    for(let i=0;i<10;i++)await expect(f.index.summary(raw)).rejects.toMatchObject({code:'opportunity_counts_unavailable'});
    expect(attempts).toBe(1);f.advance(RETRY_BASE_MS);
    await expect(f.index.summary(raw)).rejects.toThrow('database timeout');
    f.advance(RETRY_BASE_MS);await expect(f.index.summary(raw)).rejects.toMatchObject({code:'opportunity_counts_unavailable'});
    expect(attempts).toBe(2);f.advance(RETRY_BASE_MS);fail=false;
    expect((await f.index.summary(raw)).total).toBe(1);expect(attempts).toBe(3);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    f.setRows([row(0),row(1)]);await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).total).toBe(2));
  });
  it('preserves cached counts during refresh failure and reuses stable detail reads',async()=>{
    const f=fixture(2);await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
    const detail=vi.fn(async()=>[]),near={...raw,south:38,north:40};
    await f.index.summary(near,detail);await f.index.summary(near,detail);expect(detail).toHaveBeenCalledTimes(1);
    const read=f.client.query.getMockImplementation()!;let attempts=0;
    f.client.query.mockImplementation(async(sql,params)=>{
      if(sql.includes('FROM rockdev.discovery_candidates WHERE')&&!sql.includes('discovery_effective_candidate_read')){attempts++;throw Error('refresh timeout');}
      return read(sql,params);
    });
    // A refresh runs only when what it reads changed (11-21), so a write precedes the failing one.
    f.write();f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);
    await vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(false));
    for(let i=0;i<10;i++)expect((await f.index.summary(raw)).total).toBe(2);
    expect(attempts).toBe(1);
  });
  it('never merges summary cells across a region boundary',()=>{
    const entry={objectId:'a',signature:'a',kind:'BOULDER',areaType:null,point:[-9,39],sources:['OSM'],score:.8,excluded:false,present:true,exact:true,country:'country:PT',region:'region:a'} as MapIndexEntry;
    const cells=summaryCells([entry,{...entry,objectId:'b',region:'region:b'}],5);
    expect(cells).toHaveLength(2);expect(cells.every(c=>c.count===1)).toBe(true);
  });
});

describe('opportunity counts while the index cannot load (11-20: HTTP 500 after a restart under load)',()=>{
  it('answers a cold-start statement timeout and the retry backoff as retryable unavailability, never a raw error',async()=>{
    const {DiscoveryError}=await import('../src/rockdev/discovery-support.js');
    const timeout=Object.assign(new Error('canceling statement due to statement timeout'),{code:'57014'});
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{if(sql.includes('FROM rockdev.discovery_candidates WHERE'))throw timeout;
      if(sql.includes('discovery_current_scanner_revision'))return {rows:[{revision:null}]};return {rows:[]};})};
    const pool={connect:async()=>client,query:(sql:string)=>client.query(sql)} as unknown as DatabasePool;
    const index=new DiscoveryMapIndex(pool,async()=>new Map(),()=>100,async()=>{});
    const first=await index.summary(raw).catch(e=>e);
    expect(first).toBeInstanceOf(DiscoveryError);expect(first.code).toBe('opportunity_counts_unavailable');
    // Within the retry backoff the index refuses without querying: the same retryable error, not a plain 500.
    const second=await index.summary(raw).catch(e=>e);
    expect(second).toBeInstanceOf(DiscoveryError);expect(second.code).toBe('opportunity_counts_unavailable');
  });
  it('still surfaces a genuine bug as an error',async()=>{
    const client={release:vi.fn(),query:vi.fn(async(sql:string)=>{if(sql.includes('FROM rockdev.discovery_candidates WHERE'))throw new TypeError('bug');
      if(sql.includes('discovery_current_scanner_revision'))return {rows:[{revision:null}]};return {rows:[]};})};
    const pool={connect:async()=>client,query:(sql:string)=>client.query(sql)} as unknown as DatabasePool;
    const index=new DiscoveryMapIndex(pool,async()=>new Map(),()=>100,async()=>{});
    await expect(index.summary(raw)).rejects.toBeInstanceOf(TypeError);
  });
});

// 11-21: the identity read scanned ~236 MB (the whole candidate table) every two minutes while the map was open, changed or not.
// A background read is not admitted while the first refinement holds the map read slot, so each case waits for it first;
// settle() lets a finished read store its token before the clock moves on.
const settle=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
const refined=(f:ReturnType<typeof fixture>)=>vi.waitFor(async()=>expect((await f.index.summary(raw)).exact).toBe(true));
describe('the identity read runs only when what it reads changed',()=>{
  it('skips the periodic read while the change token holds, reads on a write and at the max age',async()=>{
    const f=fixture(20);await f.index.summary(raw);expect(f.identityReads()).toBe(1);await refined(f);
    f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);expect(f.identityReads()).toBe(1);
    f.write();f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);
    await vi.waitFor(()=>expect(f.identityReads()).toBe(2));await settle();
    for(let at=0;at<IDENTITY_MAX_AGE_MS;at+=IDENTITY_TTL_MS+1){f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);}
    await vi.waitFor(()=>expect(f.identityReads()).toBe(3));
  });
  it('reads after a stats reset, when the counters drop',async()=>{
    const f=fixture(5);await f.index.summary(raw);await refined(f);
    f.write();f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);
    await vi.waitFor(()=>expect(f.identityReads()).toBe(2));await settle();
    f.resetStats();f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);
    await vi.waitFor(()=>expect(f.identityReads()).toBe(3));
  });
  it('reads as before when the token cannot be read',async()=>{
    const f=fixture(5);f.tokenUnreadable();await f.index.summary(raw);await refined(f);
    f.advance(IDENTITY_TTL_MS+1);await f.index.summary(raw);
    await vi.waitFor(()=>expect(f.identityReads()).toBe(2));
  });
  it('counts every table VISIBLE_MAP_CANDIDATES reads (the reviewed-objects view by its own tables)',()=>{
    const named=new Set([...VISIBLE_MAP_CANDIDATES.matchAll(/rockdev\.([a-z_]+)/gu)].map(m=>m[1]!));
    named.delete('discovery_visible_scanner_revision');// a function of the scanner revision, which is in the token
    expect(named.delete('discovery_reviewed_objects')).toBe(true);
    for(const table of ['cliff_candidate_reviews','discovery_place_match_retirements','discovery_place_matches','discovery_place_reviews'])
      expect(IDENTITY_TABLES).toContain(table);
    expect([...named].filter(table=>!(IDENTITY_TABLES as readonly string[]).includes(table))).toEqual([]);
    expect(IDENTITY_TABLES).toContain('discovery_candidates');
  });
});
