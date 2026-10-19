import {afterEach,describe,expect,it,vi} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {loadMapCatalog} from '../src/map-catalog-api.js';
import {loadOverlayCatalog} from '../src/overlay-api.js';
import {inspectMapLayer} from '../src/useMapLayers.js';

vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));

function failedResponse(status:number,onCancel=vi.fn()){
  const response=new Response(new ReadableStream<Uint8Array>({
    start(controller){controller.enqueue(new TextEncoder().encode('{"error":"provider_unavailable"}'));},
    cancel:onCancel,
  }),{status,headers:{'content-type':'application/json'}});
  return {response,onCancel};
}

describe('discarded API response resources',()=>{
  afterEach(()=>vi.mocked(apiRequest).mockReset());

  it('releases a failed map provider response while preserving its status error',async()=>{
    const failed=failedResponse(502);vi.mocked(apiRequest).mockResolvedValue(failed.response);
    await expect(loadMapCatalog()).rejects.toThrow('map data request failed (502)');
    expect(failed.onCancel).toHaveBeenCalledOnce();
  });

  it('releases each missing catalog version before requesting the next fallback',async()=>{
    const responses=[failedResponse(404),failedResponse(404),failedResponse(502)];let next=0;
    vi.mocked(apiRequest).mockImplementation(async()=>{
      if(next>0)expect(responses[next-1]!.onCancel).toHaveBeenCalledOnce();
      return responses[next++]!.response;
    });
    await expect(loadMapCatalog()).rejects.toThrow('map data request failed (502)');
    expect(vi.mocked(apiRequest).mock.calls.map(call=>call[0])).toEqual([
      '/v6/rockdev/map-catalog','/v5/rockdev/map-catalog','/v4/rockdev/map-catalog',
    ]);
    expect(responses[2]!.onCancel).toHaveBeenCalledOnce();
  });

  it('releases a failed overlay catalog response',async()=>{
    const failed=failedResponse(503);vi.mocked(apiRequest).mockResolvedValue(failed.response);
    await expect(loadOverlayCatalog()).rejects.toThrow('Map overlays unavailable');
    expect(failed.onCancel).toHaveBeenCalledOnce();
  });

  it('releases a failed layer inspection response',async()=>{
    const failed=failedResponse(503);vi.mocked(apiRequest).mockResolvedValue(failed.response);
    await expect(inspectMapLayer('test-layer','1',[[0,0]])).rejects.toThrow('Layer inspection unavailable (503)');
    expect(failed.onCancel).toHaveBeenCalledOnce();
  });

  it('keeps the useful provider error if cancelling an already failing stream rejects',async()=>{
    const failed=failedResponse(502,vi.fn(()=>Promise.reject(new Error('stream already aborted'))));
    vi.mocked(apiRequest).mockResolvedValue(failed.response);
    await expect(loadMapCatalog()).rejects.toThrow('map data request failed (502)');
  });
});
