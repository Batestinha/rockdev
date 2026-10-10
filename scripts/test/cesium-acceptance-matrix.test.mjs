import assert from 'node:assert/strict';
import {test} from 'node:test';
import {cesiumAcceptanceCases,summarizeCesiumMatrix} from '../tests/cesium-acceptance-matrix.mjs';
import {ACCEPTED_PERFORMANCE_POLICY,navigationPerformanceFinding} from '../lib/live-performance-policy.mjs';
const commit='a'.repeat(40);
function complete(){return Object.fromEntries(cesiumAcceptanceCases().map(item=>{
  const names=['fresh-machine-login','public-progress-and-role-boundary','fresh-startup-deadline','single-active-map-renderer',
    'native-photorealistic-oblique-textures-and-readable-logos','compact-credits-clear-of-expanded-controls',
    'cesium-3d-and-return','2d-raster-preferences-restored','offline-and-network-recovery',
    'exact-native-center-handoff','retained-paid-map-without-readmission',
    'live-draft-context-keyboard-and-drag','live-dgt-raster-render','raster-credits-clear-of-expanded-controls',
    'native-raster-baseline-stable','native-raster-pixel-restoration','bounded-live-height-callbacks','live-map-navigation'];
  for(const pitch of [45,15])for(const gesture of ['pan','rotation'])for(let repeat=1;repeat<=3;repeat++)names.push(`navigation-${pitch}-${gesture}-${repeat}`);
  const checks=names.map(name=>({name,passed:true,detail:{medianFrameMs:16,p95FrameMs:32,longestFrameMs:100,p95InputToFrameMs:40,
    inputMetric:'pointermove-event-to-camera-frame-v2',inputSamples:135,moves:135,pendingPointerMoves:0,
    dispatchedMoves:135,untrustedMoves:0,dispatchMetric:'60hz-dispatch-to-camera-frame-v1',p95DispatchToFrameMs:45,
    inputTransport:item.browser==='firefox'?'firefox-native-60hz-v1':'chromium-native-60hz-v1',
    restoredResolutionScale:1,minimumResolutionScale:item.mobile?.75:.35,dragPickCalls:0,minimumUploadBudgetMs:6,restoredUploadBudgetMs:12,
    frames:45,cameraMovedMetres:100,peakHeadingChangedRadians:.2,peakPitchChangedRadians:.1}}));
  const state={width:800,height:600,position:[1,2,3],direction:[0,0,-1],up:[0,1,0],tilesLoaded:true,
    pending:0,processing:0,resolutionScale:1,moving:false,imageryLayers:0},stability={quietMs:500,samples:6};
  checks.find(c=>c.name==='native-raster-baseline-stable').detail={state,stability};
  checks.find(c=>c.name==='native-raster-pixel-restoration').detail={before:state,after:state,
    afterStability:stability,sameView:true,meanRgbDifference:0};
  return [item.id,{...item,camera:item.camera.split(',').map(Number),sourceCommit:commit,runnerCommit:commit,accepted:true,failed:false,diagnosticOnly:false,
    renderingProfile:{requested:'hardware',headed:true,compositor:'hardware',webgl:'hardware'},authenticated:true,fixtureResponses:false,fieldWrites:0,
    sourceProof:{matched:true,sha256:'a'.repeat(64)},development:{maximumStarts:1,revoked:true},
    errors:[],blockedWrites:[],mapRuntimeRequests:[{path:'/api/v2/rockdev/maps/3d/starts',provider:'cesium-ion'}],tileResults:{'tile:200':1},checks}];
}));}
test('requires all 24 cases, five independent desktop starts per browser/location and native hardware',()=>{
  const cases=cesiumAcceptanceCases();assert.equal(cases.length,24);
  for(const browser of ['chromium','firefox'])for(const location of ['lisbon','sesimbra'])
    assert.equal(cases.filter(c=>c.browser===browser&&c.location===location&&!c.mobile).length,5);
  assert(summarizeCesiumMatrix(complete(),commit).accepted);
  for(const mutate of [r=>delete r[Object.keys(r)[0]],r=>{r[Object.keys(r)[0]].renderingProfile.compositor='software';},
    r=>{r[Object.keys(r)[0]].sourceCommit='b'.repeat(40);},r=>{r[Object.keys(r)[0]].checks=r[Object.keys(r)[0]].checks.filter(c=>c.name!=='live-dgt-raster-render');},
    r=>{r[Object.keys(r)[0]].runnerCommit='b'.repeat(40);},
    r=>{r[Object.keys(r)[0]].development.revoked=false;},
    r=>{r[Object.keys(r)[0]].development.maximumStarts=2;},
    r=>{r[Object.keys(r)[0]].sourceProof.matched=false;},
    r=>{r[Object.keys(r)[0]].mapRuntimeRequests[0].path='/api/v1/rockdev/maps/cesium-3d/starts';},
    r=>{r[Object.keys(r)[0]].mapRuntimeRequests[0].provider='google-maps';},
    r=>{r[Object.keys(r)[0]].checks=r[Object.keys(r)[0]].checks.filter(c=>c.name!=='retained-paid-map-without-readmission');},
    r=>{r[Object.keys(r)[0]].checks=r[Object.keys(r)[0]].checks.filter(c=>c.name!=='single-active-map-renderer');},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.minimumResolutionScale=.25;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.p95FrameMs=67;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.p95DispatchToFrameMs=101;},
    r=>{delete r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.p95DispatchToFrameMs;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.inputTransport='playwright';},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='native-raster-pixel-restoration').detail.meanRgbDifference=5;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='native-raster-baseline-stable').detail.state.pending=1;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='native-raster-pixel-restoration').detail.afterStability.quietMs=100;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.untrustedMoves=1;},
    r=>{r[Object.keys(r)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail.inputSamples=134;}]){
    const reports=complete();mutate(reports);assert.equal(summarizeCesiumMatrix(reports,commit).accepted,false);
  }
});
test('application and test-only runner revisions are independently pinned across every case',()=>{
  const reports=complete(),runner='b'.repeat(40);for(const report of Object.values(reports))report.runnerCommit=runner;
  assert(summarizeCesiumMatrix(reports,commit,runner).accepted);
  assert.equal(summarizeCesiumMatrix(reports,commit,commit).accepted,false);
});
test('explicit user performance acceptance keeps failed numeric evidence but never waives lost input, rotation, imagery or startup',()=>{
  const reports=complete();
  for(const report of Object.values(reports)){
    report.performancePolicy=ACCEPTED_PERFORMANCE_POLICY;
    for(const check of report.checks.filter(c=>c.name.startsWith('navigation-'))){
      check.detail.p95FrameMs=95;check.detail.p95DispatchToFrameMs=148;
      check.detail.performanceFinding=navigationPerformanceFinding(check.detail,report.performancePolicy);
      assert.equal(check.detail.performanceFinding.numericLimitsPassed,false);
    }
  }
  assert(summarizeCesiumMatrix(reports,commit).accepted);
  for(const change of [r=>{r.checks.find(c=>c.name==='navigation-15-rotation-3').detail.inputSamples=134;},
    r=>{r.checks.find(c=>c.name==='navigation-15-rotation-3').detail.cameraMovedMetres=0;},
    r=>{r.checks.find(c=>c.name==='navigation-15-rotation-3').detail.peakPitchChangedRadians=0;},
    r=>{r.checks.find(c=>c.name==='navigation-15-rotation-3').detail.performanceFinding.numericLimitsPassed=true;},
    r=>{r.checks.find(c=>c.name==='live-dgt-raster-render').passed=false;},r=>{r.checks.find(c=>c.name==='fresh-startup-deadline').passed=false;}]){
    const changed=structuredClone(reports);change(changed[Object.keys(changed)[0]]);assert(!summarizeCesiumMatrix(changed,commit).accepted);
  }
});
