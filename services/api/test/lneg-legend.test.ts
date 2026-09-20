import {describe,expect,it,vi} from 'vitest';
import {LnegMapService,lnegLayer} from '../src/rockdev/lneg-map-service.js';
describe('local LNEG release',()=>{
  it('uses an independent immutable release revision and bounds its display zoom',()=>{
    expect(lnegLayer('123',true)).toMatchObject({revision:'123',maximumZoom:15,delivery:'IMMUTABLE',offlineAllowed:true,availability:'READY'});
    expect(lnegLayer('0').availability).toBe('UNAVAILABLE');
  });
  it('reports a missing local release without fetching the public map API',async()=>{
    const fetch=vi.spyOn(globalThis,'fetch').mockRejectedValue(Error('No network allowed'));
    try{const service=new LnegMapService({query:vi.fn().mockResolvedValue({rows:[]})} as never);
      expect((await service.legend()).items).toEqual([]);expect((await service.layer()).availability).toBe('UNAVAILABLE');
      expect(fetch).not.toHaveBeenCalled();
    }finally{fetch.mockRestore();}
  });
});
