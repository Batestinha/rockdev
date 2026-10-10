import assert from 'node:assert/strict';
import {acceptanceRenderingProfile} from './browser-rendering-profile.mjs';
import {validatePerformanceFinding} from '../lib/live-performance-policy.mjs';
import {assertNativeRestoration,samePixelView} from './browser-map-pixels.mjs';

export function cesiumAcceptanceCases(){
  const cases=[],locations={lisbon:'-9.1427,38.7369,17,0',sesimbra:'-9.0957,38.4424,17,0'};
  for(let repeat=1;repeat<=5;repeat++)for(const browser of ['chromium','firefox'])for(const [location,camera] of Object.entries(locations)){
    cases.push({id:`${browser}-${location}-desktop-${repeat}`,browser,location,camera,mobile:false,
      role:['contributor_a','contributor_b','viewer','admin','contributor_a'][repeat-1],suite:repeat===1?'full':'startup'});
  }
  for(const browser of ['chromium','firefox'])for(const [location,camera] of Object.entries(locations))
    cases.push({id:`${browser}-${location}-mobile`,browser,location,camera,mobile:true,role:'contributor_a',suite:'full'});
  return cases;
}
export function validateCesiumCase(expected,report,commit,runnerCommit=commit){
  assert(report.accepted&&!report.failed&&!report.diagnosticOnly,'Case is not accepted');
  assert(acceptanceRenderingProfile(report.renderingProfile),'Native hardware proof is required');
  for(const key of ['browser','role','mobile','suite'])assert.equal(report[key],expected[key]);
  assert.equal(report.sourceCommit,commit,'Mixed build evidence is not acceptance');
  assert.equal(report.runnerCommit,runnerCommit,'Mixed test-runner evidence is not acceptance');
  assert.deepEqual(report.camera,expected.camera.split(',').map(Number));
  assert(report.authenticated&&report.fixtureResponses===false&&report.fieldWrites===0);
  assert.deepEqual(report.errors,[]);assert.deepEqual(report.blockedWrites,[]);
  const starts=report.mapRuntimeRequests.filter(r=>r.path.endsWith('/starts'));
  assert.equal(starts.length,1);assert.equal(starts[0].path,'/api/v2/rockdev/maps/3d/starts');
  assert.equal(starts[0].provider,'cesium-ion');
  assert(report.sourceProof?.matched&&/^[a-f0-9]{64}$/u.test(report.sourceProof.sha256),'The served build hash must be verified');
  assert(report.development?.revoked&&report.development.maximumStarts===1,'An exact one-start grant must be revoked after each case');
  assert(report.tileResults['tile:200']>0,'A canvas without actual live tiles is not a pass');
  const required=['fresh-machine-login','public-progress-and-role-boundary','fresh-startup-deadline','single-active-map-renderer',
    'native-photorealistic-oblique-textures-and-readable-logos','compact-credits-clear-of-expanded-controls',
    'cesium-3d-and-return','2d-raster-preferences-restored','offline-and-network-recovery',
    'exact-native-center-handoff','retained-paid-map-without-readmission'];
  if(expected.suite==='full')required.push('live-draft-context-keyboard-and-drag','live-dgt-raster-render',
    'raster-credits-clear-of-expanded-controls','native-raster-baseline-stable','native-raster-pixel-restoration','bounded-live-height-callbacks','live-map-navigation');
  for(const name of required)assert(report.checks.some(check=>check.name===name&&check.passed),`Missing required check: ${name}`);
  assert(report.checks.every(check=>check.passed),'A retained failed check cannot be waived');
  if(expected.suite==='full'){
    const baseline=report.checks.find(check=>check.name==='native-raster-baseline-stable').detail;
    const restored=report.checks.find(check=>check.name==='native-raster-pixel-restoration').detail;
    for(const [state,stability] of [[baseline.state,baseline.stability],[restored.after,restored.afterStability]]){
      assert(state.tilesLoaded&&state.pending===0&&state.processing===0&&state.resolutionScale===1&&!state.moving,
        'Pixel restoration requires settled native refinement');
      assert(stability.quietMs>=500&&stability.samples>=2,'Stable before/after pixel evidence is required');
    }
    assert(samePixelView(baseline.state,restored.before)&&samePixelView(restored.before,restored.after));
    assertNativeRestoration(restored);
  }
  if(expected.suite==='full')for(const pitch of [45,15])for(const gesture of ['pan','rotation'])for(let repeat=1;repeat<=3;repeat++){
    const name=`navigation-${pitch}-${gesture}-${repeat}`,check=report.checks.find(check=>check.name===name);
    assert(check?.passed,`Missing required navigation: ${name}`);validatePerformanceFinding(check.detail,report.performancePolicy);
    assert.equal(check.detail.restoredResolutionScale,1);assert.equal(check.detail.dragPickCalls,0);
    assert.equal(check.detail.minimumResolutionScale,expected.mobile?.75:.35,'Only the fixed motion quality profile is admissible');
    assert.equal(check.detail.inputMetric,'pointermove-event-to-camera-frame-v2');
    assert.equal(check.detail.pendingPointerMoves,0);assert.equal(check.detail.inputSamples,check.detail.moves);
    assert(check.detail.inputSamples>=130,'All delivered movements must be measured');
    assert.equal(check.detail.untrustedMoves,0);assert.equal(check.detail.dispatchedMoves,135);
    assert.equal(check.detail.dispatchedMoves,check.detail.moves);
    assert.equal(check.detail.dispatchMetric,'60hz-dispatch-to-camera-frame-v1');
    assert.equal(check.detail.inputTransport,expected.browser==='firefox'?'firefox-native-60hz-v1':'chromium-native-60hz-v1');
    assert(Number.isFinite(check.detail.p95DispatchToFrameMs),'Native injection/driver queuing must still be measured');
    assert.equal(check.detail.minimumUploadBudgetMs,6);assert.equal(check.detail.restoredUploadBudgetMs,12);
    assert(check.detail.frames>=10&&check.detail.cameraMovedMetres>1,'Navigation must render actual camera movement');
    if(gesture==='rotation')assert(check.detail.peakHeadingChangedRadians>.01&&check.detail.peakPitchChangedRadians>.01);
  }
  assert(!report.runtimeDiagnostics?.events.some(event=>['AUTH','QUOTA'].includes(event.failure)));
}
export function summarizeCesiumMatrix(reports,commit,runnerCommit=commit){
  const cases=cesiumAcceptanceCases(),failures=[];let admissions=0;
  for(const expected of cases){const report=reports[expected.id];
    if(report)admissions+=report.mapRuntimeRequests?.filter(r=>r.path.endsWith('/starts')).length??0;
    try{assert(report,'Missing report');validateCesiumCase(expected,report,commit,runnerCommit);}catch(error){failures.push({id:expected.id,reason:error.message});}
  }
  for(const id of Object.keys(reports))if(!cases.some(item=>item.id===id))failures.push({id,reason:'Unexpected case'});
  if(admissions>24)failures.push({id:'admission-budget',reason:'More than 24 admissions'});
  return {accepted:failures.length===0,sourceCommit:commit,runnerCommit,expected:cases.length,reported:Object.keys(reports).length,admissions,failures};
}
