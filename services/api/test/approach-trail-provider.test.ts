import {createHash} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import {PathNetworkService} from '../src/rockdev/path-network-service.js';
import {canonicalJson} from '@topomare/rockdev-contracts';

const request={requestId:'22222222-2222-4222-8222-222222222222',point:[-9.090968,38.440282]};
describe('authored approach trail selection',()=>{
  it('binds the bounded current network read to the exact request and a fresh integrity proof',async()=>{
    const service=new PathNetworkService({} as never,{} as never),read=vi.spyOn(service,'list').mockResolvedValue({sections:[],owners:{},nextCursor:null});
    const result=await service.approachTrails(request),{proofSha256,...proof}=result;
    expect(result.request).toEqual(request);expect(result.sections).toEqual([]);
    expect(proofSha256).toBe(createHash('sha256').update(canonicalJson(proof)).digest('hex'));
    const selection=read.mock.calls[0]![0] as {bbox:number[];limit:number};
    expect(selection.limit).toBe(128);expect(selection.bbox[2]!-selection.bbox[0]!).toBeLessThan(.008);
    expect(selection.bbox[3]!-selection.bbox[1]!).toBeLessThan(.006);
  });
  it('rejects incomplete or unavailable selections so the owner never mistakes them for absent paths',async()=>{
    const service=new PathNetworkService({} as never,{} as never),read=vi.spyOn(service,'list').mockResolvedValue({sections:[],owners:{},nextCursor:request.requestId});
    await expect(service.approachTrails(request)).rejects.toMatchObject({statusCode:413});
    read.mockRejectedValueOnce(Error('unavailable'));await expect(service.approachTrails(request)).rejects.toThrow('unavailable');
    read.mockClear();await expect(service.approachTrails({...request,point:[NaN,38]})).rejects.toThrow();expect(read).not.toHaveBeenCalled();
  });
});
