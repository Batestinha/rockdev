import {describe,it,expect,vi} from 'vitest';
import {LnegLegendsRequestSchema} from '@topomare/rockdev-contracts';
import {canListLnegMaps,loadLnegMaps} from '../src/lneg-map-api.js';
const {request}=vi.hoisted(()=>({request:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:request}));
describe('bounded geology legend queries',()=>{
  it('keeps explorer hierarchy metadata out of the strict geology API request',async()=>{
    request.mockResolvedValue(new Response(JSON.stringify({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
      observedAt:'2026-10-24T14:00:00Z',page:1,pageSize:20,total:0,maps:[]})));
    const viewport={west:-9.2,south:38.2,east:-8.9,north:38.8,zoom:14,sectorOpeningZooms:{sector:16.4}};
    await loadLnegMaps(viewport,1);
    const query=new URL(request.mock.calls[0]![0],'https://example.test').searchParams;
    expect(query.has('sectorOpeningZooms')).toBe(false);
    expect(LnegLegendsRequestSchema.parse(Object.fromEntries(query))).toEqual({west:-9.2,south:38.2,east:-8.9,north:38.8,zoom:14,page:1});
  });
  it('accepts regional views including fractional Google zoom metadata',()=>{
    const viewport={west:-9.2,south:38.2,east:-8.9,north:38.8,zoom:14.3};
    expect(canListLnegMaps(viewport)).toBe(true);
  });
  it('does not send an over-wide Google or world viewport to the bounded API',()=>{
    expect(canListLnegMaps({west:-40,south:15,east:15,north:65})).toBe(false);
    expect(canListLnegMaps({west:-180,south:-85,east:180,north:85})).toBe(false);
    expect(canListLnegMaps({west:NaN,south:38,east:-8,north:39})).toBe(false);
  });
});
