import {describe,it,expect,vi,beforeEach} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {loadDetectorCandidates} from '../src/detector-review-api.js';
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
