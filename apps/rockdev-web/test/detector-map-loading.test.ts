import {describe,it,expect,vi,beforeEach} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {loadDetectorCandidates,loadDetectorCandidateSnapshot,loadDetectorMapSnapshot} from '../src/detector-review-api.js';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
const request=vi.mocked(apiRequest),view={west:-9.3,south:38.4,east:-8.8,north:38.6};
const id=(i:number)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
const marker=(i:number)=>({candidateId:id(i),objectId:id(i),candidateKind:'CLIFF_TO_APRON',status:'UNREVIEWED',score:0.7,
  modalities:['LIDAR'],geologicalDecision:'NO_VETO',location:{type:'Point',coordinates:[-9,38.5]}});
const page=(items:number[],nextCursor?:string)=>new Response(JSON.stringify({schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',
  candidates:items.map(marker),nextCursor:nextCursor??null}));
describe('progressive candidate map loading',()=>{
  beforeEach(()=>request.mockReset());
  it('renders the first page before the second resolves and deduplicates IDs',async()=>{
    let release!:(r:Response)=>void;const pending=new Promise<Response>(r=>{release=r;});
    request.mockResolvedValueOnce(page([1,2],id(2))).mockReturnValueOnce(pending);
    const updates=vi.fn(),loaded=loadDetectorCandidates(view,undefined,updates);
    await vi.waitFor(()=>expect(updates).toHaveBeenCalledTimes(1));
    expect(updates.mock.calls[0]![0].candidates).toHaveLength(2);
    expect(String(request.mock.calls[0]![0])).toContain('/candidates/map?');
    expect(String(request.mock.calls[0]![0])).toContain('limit=500');
    release(page([2,3]));expect((await loaded).candidates).toHaveLength(3);
  });
  it('leaves the delivered page available when a later page fails',async()=>{
    request.mockResolvedValueOnce(page([1],id(1))).mockResolvedValueOnce(new Response(JSON.stringify({error:'unavailable'}),{status:503}));
    const updates=vi.fn();await expect(loadDetectorCandidates(view,undefined,updates)).rejects.toThrow();
    expect(updates).toHaveBeenCalledTimes(1);expect(updates.mock.calls[0]![0].candidates).toHaveLength(1);
  });
  it('stops aborted viewports before publishing or requesting another page',async()=>{
    const controller=new AbortController(),updates=vi.fn(()=>controller.abort());
    request.mockResolvedValueOnce(page([1],id(1)));
    await expect(loadDetectorCandidates(view,controller.signal,updates)).rejects.toMatchObject({name:'AbortError'});
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('bounds paging at 5000 and explicitly reports more candidates',async()=>{
    request.mockImplementation(async url=>{
      const q=new URL(String(url),'https://example.test').searchParams,offset=q.has('cursor')?Number(q.get('cursor')!.slice(-12))+1:0,limit=Number(q.get('limit'));
      return page(Array.from({length:limit},(_,i)=>offset+i),id(offset+limit-1));
    });
    const loaded=await loadDetectorCandidates(view);
    expect(loaded.candidates).toHaveLength(5000);expect(loaded.truncated).toBe(true);expect(request).toHaveBeenCalledTimes(6);
  });
  it('rejects a repeated page cursor instead of requesting indefinitely',async()=>{
    request.mockResolvedValueOnce(page([1],id(1))).mockResolvedValueOnce(page([1],id(1)));
    await expect(loadDetectorCandidates(view)).rejects.toThrow('pagination did not advance');
    expect(request).toHaveBeenCalledTimes(2);
  });
});
describe('rendered candidate snapshots do not flash while paging',()=>{
  beforeEach(()=>request.mockReset());
  const empty={candidates:[],truncated:false};
  const signal=()=>new AbortController().signal;
  it('shows a fast initial page, skips intermediate snapshots, then publishes all candidates',async()=>{
    request.mockResolvedValueOnce(page([1],id(1))).mockResolvedValueOnce(page([2],id(2))).mockResolvedValueOnce(page([3]));
    const updates=vi.fn();await loadDetectorCandidateSnapshot(view,empty,signal(),updates);
    expect(updates.mock.calls.map(([s])=>s.candidates.length)).toEqual([1,3]);
  });
  it('holds the complete old map until every new page has arrived',async()=>{
    const previous={...empty,candidates:JSON.parse(await page([1,2,3,4]).text()).candidates};
    let release!:(r:Response)=>void;const pending=new Promise<Response>(r=>{release=r;});
    request.mockResolvedValueOnce(page([2],id(2))).mockReturnValueOnce(pending);
    const updates=vi.fn(),loaded=loadDetectorCandidateSnapshot(view,previous,signal(),updates);
    await vi.waitFor(()=>expect(request).toHaveBeenCalledTimes(2));expect(updates).not.toHaveBeenCalled();
    release(page([3,5]));await loaded;expect(updates).toHaveBeenCalledTimes(1);
    expect(updates.mock.calls[0]![0].candidates.map((c:{candidateId:string})=>c.candidateId)).toEqual([id(2),id(3),id(5)]);
  });
  it('does not invalidate the rendered array for an identical poll',async()=>{
    request.mockResolvedValueOnce(page([1,2]));const previous=await loadDetectorCandidates(view);
    request.mockResolvedValueOnce(page([1],id(1))).mockResolvedValueOnce(page([2]));
    const updates=vi.fn();await loadDetectorCandidateSnapshot(view,previous,signal(),updates);
    expect(updates).not.toHaveBeenCalled();
  });
  it('keeps the previous complete snapshot on refresh failure',async()=>{
    request.mockResolvedValueOnce(page([1,2]));const previous=await loadDetectorCandidates(view);
    request.mockResolvedValueOnce(page([1],id(1))).mockRejectedValueOnce(new Error('offline'));
    const updates=vi.fn();await expect(loadDetectorCandidateSnapshot(view,previous,signal(),updates)).rejects.toThrow('offline');
    expect(updates).not.toHaveBeenCalled();
  });
  it('retains all successfully loaded initial pages if the last one fails',async()=>{
    request.mockResolvedValueOnce(page([1],id(1))).mockResolvedValueOnce(page([2],id(2))).mockRejectedValueOnce(new Error('offline'));
    const updates=vi.fn();await expect(loadDetectorCandidateSnapshot(view,empty,signal(),updates)).rejects.toThrow('offline');
    expect(updates.mock.calls.map(([s])=>s.candidates.length)).toEqual([1,2]);
  });
  it('keeps boulder leads that the shared area page never reaches',async()=>{
    const boulder={...marker(9),candidateKind:'BOULDER'};
    request.mockImplementation(async url=>{
      const kind=new URL(String(url),'https://example.test').searchParams.get('kind');
      const body={schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',candidates:kind==='BOULDER'?[boulder]:[marker(1)],nextCursor:null};
      return new Response(JSON.stringify(body));
    });
    const updates=vi.fn();
    await loadDetectorMapSnapshot(view,empty,signal(),updates);
    const urls=request.mock.calls.map(call=>String(call[0]));
    expect(urls.some(url=>url.includes('kind=BOULDER'))).toBe(true);
    expect(urls.some(url=>!url.includes('kind='))).toBe(true);
    const shown=updates.mock.calls.at(-1)![0].candidates.map((candidate:{candidateId:string})=>candidate.candidateId);
    expect(shown).toEqual(expect.arrayContaining([id(1),id(9)]));
  });
  it('never commits a superseded viewport',async()=>{
    const controller=new AbortController(),updates=vi.fn(()=>controller.abort());
    request.mockResolvedValueOnce(page([1],id(1)));
    await expect(loadDetectorCandidateSnapshot(view,empty,controller.signal,updates)).rejects.toMatchObject({name:'AbortError'});
    expect(updates).toHaveBeenCalledTimes(1);
  });
});
