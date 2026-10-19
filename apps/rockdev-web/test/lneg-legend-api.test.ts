import {beforeEach,expect,it,vi} from 'vitest';
import {loadLnegLegend} from '../src/lneg-legend-api.js';

const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:request}));
beforeEach(()=>request.mockReset());
it('retains legacy mosaic-response compatibility without qualifying a current HTTP route',async()=>{
  request.mockResolvedValue(new Response(JSON.stringify({source:'LNEG CGP50k sheet mosaic',scale:50000,
    items:[{label:'Sheet',image:'data:image/png;base64,c21hbGw='}],note:'Sheet-specific legend'})));
  expect((await loadLnegLegend()).items[0]?.label).toBe('Sheet');
  expect(request.mock.calls[0]?.[0]).toBe('/v4/rockdev/map-layers/lneg/legend');
});
