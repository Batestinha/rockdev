import assert from 'node:assert/strict';
import test from 'node:test';
import {handoffSequence,validateLiveMapHandoff} from '../lib/live-map-handoff-contract.mjs';
const commit='a'.repeat(40),runner='b'.repeat(40);
function good(){let from='maplibre';return {accepted:true,failed:false,diagnosticOnly:false,
  renderingProfile:{requested:'hardware',headed:true,compositor:'hardware',webgl:'hardware'},
  sourceCommit:commit,runnerCommit:runner,sourceProof:{matched:true},authenticated:true,fixtureResponses:false,fieldWrites:0,
  errors:[],blockedWrites:[],starts:[{provider:'cesium-ion'},{provider:'google-maps'}],
  development:[{revoked:true,maximumStarts:1},{revoked:true,maximumStarts:1}],offlineRetained:true,providerPixels:true,longSessionRetained:true,
  handoffs:handoffSequence.map(to=>{const row={from,to,passed:true,sameNative:true,googleContractMock:false,degreeError:1e-9,pixelError:.01};from=to;return row;})};}
test('requires all six live directions, retained native instances, two bounded starts and exact centers',()=>{
  assert.doesNotThrow(()=>validateLiveMapHandoff(good(),commit,runner));
  for(const mutate of [r=>r.handoffs.pop(),r=>r.handoffs[0].degreeError=.01,r=>r.handoffs[1].googleContractMock=true,
    r=>r.handoffs[3].sameNative=false,r=>r.handoffs[2].pixelError=2,r=>r.starts.push({provider:'cesium-ion'}),
    r=>r.development[1].revoked=false,r=>r.renderingProfile.webgl='software',r=>r.longSessionRetained=false,
    r=>r.sourceCommit=runner,r=>r.errors.push('render failure')]){
    const report=good();mutate(report);assert.throws(()=>validateLiveMapHandoff(report,commit,runner));
  }
});
