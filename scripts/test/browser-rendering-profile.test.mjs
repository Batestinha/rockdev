import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptanceRenderingProfile,browserLaunchOptions} from '../tests/browser-rendering-profile.mjs';
test('software, headless and unverified profiles cannot qualify as native acceptance',()=>{
  const native={requested:'hardware',headed:true,compositor:'hardware',webgl:'hardware'};
  assert(acceptanceRenderingProfile(native));
  for(const change of [{requested:'software'},{headed:false},{compositor:'software'},{webgl:'software'},{webgl:'unverified'}])
    assert.equal(acceptanceRenderingProfile({...native,...change}),false);
  assert.deepEqual(browserLaunchOptions('firefox').firefoxUserPrefs,{});
  assert.equal(browserLaunchOptions('firefox',{software:true}).firefoxUserPrefs['gfx.webrender.software'],true);
});
