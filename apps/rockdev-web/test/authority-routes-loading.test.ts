import {beforeEach,describe,expect,it,vi} from 'vitest';
import type {AuthorityRouteSource} from '@topomare/rockdev-contracts';
import {forgetDecodedRouteTiles,loadAuthorityRoutes,mergeRouteProgress} from '../src/authority-routes.js';

const reads=vi.hoisted(()=>({getZxy:vi.fn(),layerSize:{value:1},parts:{value:1}}));
vi.mock('../src/offline-pmtiles.js',()=>({openPersistentPmtiles:()=>({getZxy:reads.getZxy})}));
vi.mock('pbf',()=>({default:class{}}));
vi.mock('@mapbox/vector-tile',()=>({VectorTile:class{layers={authority_routes:{length:reads.layerSize.value,feature:()=>({
  properties:{authorityRoute:JSON.stringify(ROUTE)},
  toGeoJSON:()=>({geometry:{type:'MultiLineString',coordinates:Array.from({length:reads.parts.value},()=>[[-7,39],[-7.1,39.1]])}}),
})}};}}));
const snapshot={sourceKey:'test',snapshotSha256:'a'.repeat(64),checkedAt:'2026-11-02T00:00:00.000Z',authority:'Authority',evidenceUrl:'https://example.test/e',publishedAt:'2026-01-01',reuseTerms:'Terms'};
const ROUTE=vi.hoisted(()=>({}));
Object.assign(ROUTE,{routeId:'test:1',sourceId:'authority-routes-test',snapshotSha256:snapshot.snapshotSha256,checkedAt:snapshot.checkedAt,authority:snapshot.authority,
  evidenceUrl:snapshot.evidenceUrl,publishedAt:snapshot.publishedAt,reuseTerms:snapshot.reuseTerms,name:'Route'});
vi.mock('@topomare/rockdev-contracts',async original=>({...(await original<typeof import('@topomare/rockdev-contracts')>()),AuthorityRoutePropertiesSchema:{parse:(v:unknown)=>v}}));
const source=(id='test')=>({role:'AUTHORITY_ROUTES',sourceId:'authority-routes-test',sourceVersion:'v1-'+id,archiveUrl:`https://example.test/${id}.pmtiles`,maximumZoom:14,
  coverage:{type:'Polygon',coordinates:[[[-10,36],[-6,36],[-6,43],[-10,43],[-10,36]]]},authorityRouteSnapshot:snapshot}) as unknown as AuthorityRouteSource;
// Spans several z8 tiles.
const view={west:-9.5,south:37,east:-6.5,north:41,zoom:8};
const tile=()=>({data:new ArrayBuffer(4)});
const pause=()=>new Promise(resolve=>setTimeout(resolve,5));

describe('official route loading',()=>{
  beforeEach(()=>{forgetDecodedRouteTiles();reads.getZxy.mockReset();reads.layerSize.value=1;reads.parts.value=1;});

  it('reads tiles in parallel, up to its bound',async()=>{
    let open=0,peak=0;
    reads.getZxy.mockImplementation(async()=>{open++;peak=Math.max(peak,open);await pause();open--;return tile();});
    const features=await loadAuthorityRoutes([source()],view,new AbortController().signal);
    expect(reads.getZxy.mock.calls.length).toBeGreaterThan(6);
    expect(peak).toBe(6);
    expect(features).toHaveLength(reads.getZxy.mock.calls.length);
  });

  it('shows ready tiles before the slowest one arrives',async()=>{
    let release!:()=>void;const slow=new Promise<void>(resolve=>{release=resolve;});
    let call=0;reads.getZxy.mockImplementation(async()=>{if(call++===0)await slow;return tile();});
    const progress=vi.fn(),loading=loadAuthorityRoutes([source()],view,new AbortController().signal,progress);
    await vi.waitFor(()=>expect(progress).toHaveBeenCalled());
    expect(progress.mock.calls[0]![0].length).toBeGreaterThan(0);
    release();await loading;
  });

  it('resumes after a camera change instead of repeating finished tiles',async()=>{
    reads.getZxy.mockImplementation(async()=>tile());
    const controller=new AbortController();let aborted=false;
    await loadAuthorityRoutes([source()],view,controller.signal,()=>{if(!aborted){aborted=true;controller.abort();}}).catch(()=>undefined);
    const firstPass=reads.getZxy.mock.calls.length;expect(firstPass).toBeGreaterThan(0);
    await loadAuthorityRoutes([source()],view,new AbortController().signal);
    const secondPass=reads.getZxy.mock.calls.length-firstPass,tiles=new Set(reads.getZxy.mock.calls.map(c=>c.slice(0,3).join('/'))).size;
    expect(secondPass).toBeLessThan(tiles);
  });

  it('drops to a coarser zoom when the complete view exceeds the budget',async()=>{
    reads.getZxy.mockImplementation(async()=>tile());reads.parts.value=300;
    const features=await loadAuthorityRoutes([source()],view,new AbortController().signal);
    const zooms=new Set(reads.getZxy.mock.calls.map(c=>c[0]));
    expect(zooms.size).toBeGreaterThan(1);
    expect(features.length*300).toBeLessThanOrEqual(2000);
  });

  it('reports a failed tile and stops, without an unhandled rejection',async()=>{
    reads.getZxy.mockRejectedValue(new Error('unavailable'));
    await expect(loadAuthorityRoutes([source()],view,new AbortController().signal)).rejects.toThrow('unavailable');
  });

  it('loads sources together under one shared bound',async()=>{
    let open=0,peak=0;const seen=new Set<number>();
    reads.getZxy.mockImplementation(async()=>{open++;peak=Math.max(peak,open);seen.add(open);await pause();open--;return tile();});
    const features=await loadAuthorityRoutes([source('a'),source('b')],view,new AbortController().signal);
    expect(peak).toBe(6);
    expect(new Set(features.map(f=>f.key.split(':')[1])).size).toBe(2);
  });
});
describe('route progress',()=>{
  const feature=(key:string)=>({key}) as never;
  it('keeps shown routes until replaced and does not duplicate keys',()=>{
    expect(mergeRouteProgress([feature('b')],[feature('a'),feature('b')]).map((f:{key:string})=>f.key)).toEqual(['b','a']);
  });
  it('stays inside the display budget',()=>{
    const shown=Array.from({length:2500},(_,i)=>feature('old'+i)),ready=Array.from({length:1500},(_,i)=>feature('new'+i));
    expect(mergeRouteProgress(ready,shown)).toHaveLength(2000);
  });
});
