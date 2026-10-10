import {afterEach,expect,it,vi} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {loadCesium3DConfiguration,startCesium3D} from '../src/cesium-3d-runtime-api.js';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
const request=vi.mocked(apiRequest),secret='synthetic-delegated-secret';
afterEach(()=>vi.resetAllMocks());
it.each([`https://tile.googleapis.com/?key=${secret}`,JSON.stringify({endpoint:{url:secret}}),' '.repeat(131073)])(
  'sanitizes malformed, schema-invalid and oversized responses',async body=>{
    request.mockResolvedValue(new Response(body));
    await expect(startCesium3D({requestId:crypto.randomUUID(),sessionId:crypto.randomUUID(),selectionRevision:1}))
      .rejects.toThrow(/^Cesium 3D configuration is unavailable\. Continue in 2D\.$/);
  });
it('never exposes an underlying fetch error',async()=>{
  request.mockRejectedValue(Error('Failed to fetch '+secret));
  await expect(loadCesium3DConfiguration()).rejects.toThrow(/^Cesium 3D configuration is unavailable\. Continue in 2D\.$/);
});
it('retains the deliberate account-configuration recovery instruction',async()=>{
  request.mockResolvedValue(Response.json({error:'cesium_3d_configuration_changed'},{status:409}));
  await expect(loadCesium3DConfiguration()).rejects.toThrow('Wait for it to refresh');
});
