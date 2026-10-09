import assert from 'node:assert/strict';
import {cesiumAcceptanceCases} from '../tests/cesium-acceptance-matrix.mjs';
import {acceptanceRenderingProfile} from '../tests/browser-rendering-profile.mjs';
import {assertNavigationBudget} from '../tests/browser-map-pan.mjs';

export const googleAcceptanceCases=()=>cesiumAcceptanceCases().map(item=>({...item,id:'google-'+item.id}));
export const googleRequiredChecks=['fresh-machine-login','public-progress-and-role-boundary','fresh-startup-deadline',
  'exact-native-center-entry','native-photorealistic-oblique-textures','native-provider-credits-unobstructed',
  'single-active-map-renderer','exact-native-center-handoff','2d-raster-preferences-restored',
  'offline-and-network-recovery','retained-paid-map-without-readmission','native-provider-credits-after-recovery'];
export const googleFullChecks=['live-overlay-controls','underlay-fallback-with-retained-native-map','retained-native-after-underlay',
  'context-fallback-keeps-native-map','live-map-navigation'];
export function validateGoogleCase(expected,report,commit,runnerCommit=commit){
  assert(report.accepted&&!report.failed&&!report.diagnosticOnly,'Case is not accepted');
  assert(acceptanceRenderingProfile(report.renderingProfile),'Native hardware proof is required');
  assert.equal(report.provider,'google-maps');
  for(const key of ['browser','role','mobile','suite'])assert.equal(report[key],expected[key]);
  assert.equal(report.sourceCommit,commit);assert.equal(report.runnerCommit,runnerCommit);
  assert.deepEqual(report.camera,expected.camera.split(',').map(Number));
  assert(report.authenticated&&report.fixtureResponses===false&&report.fieldWrites===0);
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.blockedWrites,[]);
  const starts=report.mapRuntimeRequests.filter(request=>request.path.endsWith('/starts'));
  assert.equal(starts.length,1);assert.equal(starts[0].provider,'google-maps');assert.equal(starts[0].path,'/api/v2/rockdev/maps/3d/starts');
  assert(report.sourceProof?.matched&&/^[a-f0-9]{64}$/u.test(report.sourceProof.sha256));
  assert(report.development?.revoked&&report.development.maximumStarts===1);
  assert(report.providerResponses.some(response=>response.status===200&&response.bytes>=16384),'Real binary provider responses required');
  for(const name of [...googleRequiredChecks,...(expected.suite==='full'?googleFullChecks:[])])
    assert(report.checks.some(check=>check.name===name&&check.passed),'Missing check: '+name);
  assert(report.checks.every(check=>check.passed));
  const startup=report.checks.find(check=>check.name==='fresh-startup-deadline').detail;
  assert(startup.native&&startup.connected&&startup.steady&&startup.errorCount===0&&startup.draws>0&&startup.textures>0&&startup.readyMs>=0&&startup.readyMs<=45000);
  for(const name of ['exact-native-center-entry','exact-native-center-handoff']){
    const evidence=report.checks.find(check=>check.name===name).detail;assert(evidence.degreeError<=1e-7);
    if(name.endsWith('handoff'))assert(evidence.pixelError<=1);
  }
  if(expected.suite==='full'){
    const fallback=report.checks.find(check=>check.name==='underlay-fallback-with-retained-native-map').detail;
    assert(fallback.realRasterResponses>0&&fallback.pixels.changedFraction>=.05&&fallback.pixels.meanRgbDifference>=2);
    for(const pitch of [45,15])for(const gesture of ['pan','rotation'])for(let repeat=1;repeat<=3;repeat++){
      const check=report.checks.find(check=>check.name===`navigation-${pitch}-${gesture}-${repeat}`);assert(check?.passed);
      const detail=check.detail;assertNavigationBudget(detail);
      assert.equal(detail.metric,'native-map-webgl-draw-camera-frame-v1');
      assert.equal(detail.inputMetric,'pointermove-event-to-camera-frame-v2');assert.equal(detail.dispatchMetric,'60hz-dispatch-to-camera-frame-v1');
      assert.equal(detail.inputTransport,expected.browser==='firefox'?'firefox-native-60hz-v1':'chromium-native-60hz-v1');
      for(const key of ['moves','dispatchedMoves','inputSamples'])assert.equal(detail[key],135);
      assert.equal(detail.untrustedMoves,0);assert.equal(detail.pendingPointerMoves,0);
      assert(Number.isFinite(detail.p95DispatchToFrameMs)&&detail.p95DispatchToFrameMs<=100);
      assert(detail.frames>=10&&detail.draws>=detail.frames&&detail.cameraMovedMetres>1);
      if(gesture==='rotation')assert(detail.peakHeadingChangedDegrees>.57&&detail.peakTiltChangedDegrees>.57);
    }
  }
  assert.equal(report.runtimeDiagnostics?.errorCount,0);assert(report.runtimeDiagnostics?.sameNative&&report.runtimeDiagnostics?.connected);
}
export function summarizeGoogleMatrix(reports,commit,runnerCommit=commit){
  const cases=googleAcceptanceCases(),failures=[];let admissions=0;
  for(const expected of cases){const report=reports[expected.id];if(report)admissions+=report.mapRuntimeRequests?.filter(item=>item.path.endsWith('/starts')).length??0;
    try{assert(report,'Missing report');validateGoogleCase(expected,report,commit,runnerCommit);}catch(error){failures.push({id:expected.id,reason:error.message});}}
  for(const id of Object.keys(reports))if(!cases.some(item=>item.id===id))failures.push({id,reason:'Unexpected case'});
  if(admissions>24)failures.push({id:'admission-budget',reason:'More than 24 admissions'});
  return {provider:'google-maps',accepted:failures.length===0,sourceCommit:commit,runnerCommit,expected:24,reported:Object.keys(reports).length,admissions,failures};
}
