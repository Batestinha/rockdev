import {beforeEach,describe,expect,it,vi} from 'vitest';
import {createTrailRecord,TrailQuerySchema} from '@topomare/rockdev-contracts';
import {loadTrailViewport} from '../src/trail-api.js';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:request}));
const trail=createTrailRecord(crypto.randomUUID(),crypto.randomUUID(),{name:'Coastal trail',notes:'',difficulty:null,
  geometry:{type:'LineString',coordinates:[[179,30],[179.1,30.1]]}},'2026-10-31T00:00:00.000Z');
const response=(records:unknown[]=[],nextCursor:string|null=null)=>new Response(JSON.stringify({records,nextCursor}));
const queries=()=>request.mock.calls.map(([path])=>TrailQuerySchema.parse(Object.fromEntries(new URL(path,'https://example.test').searchParams)));
beforeEach(()=>request.mockReset());
describe('authored trails on wrapped map cameras',()=>{
  it('normalizes world copies and clamps polar bounds to the trail contract',async()=>{
    request.mockImplementation(()=>response());
    await loadTrailViewport([300,-90,410,90]);await loadTrailViewport([-224,-88,216,88]);
    expect(queries().map(q=>q.bbox)).toEqual([[-60,-85,50,85],[-180,-85,180,85]]);
  });
  it('queries both sides of the dateline and keeps one newest copy of each trail',async()=>{
    request.mockImplementationOnce(()=>response([trail])).mockImplementationOnce(()=>response([{...trail,revision:2}]));
    const result=await loadTrailViewport([170,20,190,40]);
    expect(queries().map(q=>q.bbox)).toEqual([[170,20,180,40],[-180,20,-170,40]]);
    expect(result.records).toEqual([{...trail,revision:2}]);expect(result.limited).toBe(false);
  });
  it('shares the five-page budget across split bounds and reports truncation',async()=>{
    request.mockImplementation(()=>response([],crypto.randomUUID()));
    expect((await loadTrailViewport([170,20,190,40])).limited).toBe(true);
    expect(request).toHaveBeenCalledTimes(5);
  });
  it('stops before fetching a stale viewport',async()=>{
    const abort=new AbortController();abort.abort();
    await expect(loadTrailViewport([-10,30,0,40],abort.signal)).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
});
