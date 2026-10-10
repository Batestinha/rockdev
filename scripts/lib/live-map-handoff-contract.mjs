import assert from 'node:assert/strict';
import {acceptanceRenderingProfile} from '../tests/browser-rendering-profile.mjs';

export const handoffSequence=['cesium-ion','google-maps','maplibre','google-maps','cesium-ion','maplibre'];
export function validateLiveMapHandoff(report,sourceCommit,runnerCommit){
  assert(report.accepted&&!report.failed&&!report.diagnosticOnly&&acceptanceRenderingProfile(report.renderingProfile));
  assert.equal(report.sourceCommit,sourceCommit);assert.equal(report.runnerCommit,runnerCommit);
  assert(report.sourceProof?.matched&&report.authenticated&&report.fixtureResponses===false&&report.fieldWrites===0);
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.blockedWrites,[]);
  assert.deepEqual(report.starts.map(row=>row.provider),['cesium-ion','google-maps']);
  assert.equal(report.development.length,2);
  for(const grant of report.development)assert(grant.revoked&&grant.maximumStarts===1);
  assert.equal(report.handoffs.length,6);let from='maplibre';
  for(const [index,to] of handoffSequence.entries()){
    const transition=report.handoffs[index];assert.equal(transition.from,from);assert.equal(transition.to,to);
    assert(transition.passed&&!transition.googleContractMock);
    if(to!=='maplibre')assert(transition.sameNative,'Paid native maps must be retained');
    assert(Number.isFinite(transition.degreeError)&&transition.degreeError<=1e-7);
    if(to!=='google-maps')assert(Number.isFinite(transition.pixelError)&&transition.pixelError<=1);
    from=to;
  }
  assert(report.offlineRetained&&report.providerPixels&&report.longSessionRetained);
}
