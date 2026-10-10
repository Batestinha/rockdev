import assert from 'node:assert/strict';
import {test} from 'node:test';
import {googleAcceptanceCases,googleRequiredChecks,googleFullChecks,summarizeGoogleMatrix} from '../lib/google-acceptance-matrix.mjs';
import {ACCEPTED_PERFORMANCE_POLICY,navigationPerformanceFinding} from '../lib/live-performance-policy.mjs';
const commit='a'.repeat(40),runner='b'.repeat(40);
function reports(){return Object.fromEntries(googleAcceptanceCases().map(item=>{
  const checks=[...googleRequiredChecks,...googleFullChecks].map(name=>({name,passed:true}));
  const detail=(name,value)=>{checks.find(check=>check.name===name).detail=value;};
  detail('fresh-startup-deadline',{native:true,connected:true,steady:true,errorCount:0,draws:20,textures:3,readyMs:10000});
  detail('exact-native-center-entry',{degreeError:0});detail('exact-native-center-handoff',{degreeError:0,pixelError:0});
  detail('underlay-fallback-with-retained-native-map',{realRasterResponses:5,pixels:{changedFraction:.2,meanRgbDifference:20}});
  for(const pitch of [45,15])for(const gesture of ['pan','rotation'])for(let repeat=1;repeat<=3;repeat++)checks.push({
    name:`navigation-${pitch}-${gesture}-${repeat}`,passed:true,detail:{metric:'native-map-webgl-draw-camera-frame-v1',
      inputMetric:'pointermove-event-to-camera-frame-v2',dispatchMetric:'60hz-dispatch-to-camera-frame-v1',
      inputTransport:item.browser==='firefox'?'firefox-native-60hz-v1':'chromium-native-60hz-v1',
      moves:135,dispatchedMoves:135,inputSamples:135,untrustedMoves:0,pendingPointerMoves:0,
      frames:45,draws:150,cameraMovedMetres:100,peakHeadingChangedDegrees:10,peakTiltChangedDegrees:5,
      medianFrameMs:16,p95FrameMs:32,longestFrameMs:100,p95InputToFrameMs:40,p95DispatchToFrameMs:45}});
  return [item.id,{...item,provider:'google-maps',camera:item.camera.split(',').map(Number),sourceCommit:commit,runnerCommit:runner,
    accepted:true,failed:false,diagnosticOnly:false,renderingProfile:{requested:'hardware',headed:true,compositor:'hardware',webgl:'hardware'},
    authenticated:true,fixtureResponses:false,fieldWrites:0,errors:[],blockedWrites:[],sourceProof:{matched:true,sha256:'a'.repeat(64)},
    development:{maximumStarts:1,revoked:true},mapRuntimeRequests:[{path:'/api/v2/rockdev/maps/3d/starts',provider:'google-maps'}],
    providerResponses:[{status:200,bytes:32768}],runtimeDiagnostics:{errorCount:0,sameNative:true,connected:true},checks}];
}));}
test('requires a complete independent 24-case hardware Google matrix',()=>{
  const cases=googleAcceptanceCases();assert.equal(cases.length,24);assert.equal(new Set(cases.map(item=>item.id)).size,24);
  for(const browser of ['firefox','chromium'])for(const location of ['lisbon','sesimbra'])
    assert.equal(cases.filter(item=>item.browser===browser&&item.location===location&&!item.mobile).length,5);
  assert(summarizeGoogleMatrix(reports(),commit,runner).accepted);
  const missing=reports();delete missing[cases[0].id];assert(!summarizeGoogleMatrix(missing,commit,runner).accepted);
  assert(!summarizeGoogleMatrix(reports(),commit,commit).accepted);
});
test('fails closed on missing rendering, handoff, quotas, source binding and failed functional checks',()=>{
  for(const mutate of [
    report=>{report.provider='cesium-ion';},report=>{report.sourceProof.matched=false;},
    report=>{report.development.revoked=false;},report=>{report.development.maximumStarts=2;},
    report=>{report.mapRuntimeRequests.push(report.mapRuntimeRequests[0]);},
    report=>{report.mapRuntimeRequests[0].provider='cesium-ion';},
    report=>{report.fixtureResponses=true;},report=>{report.fieldWrites=1;},
    report=>{report.renderingProfile.webgl='software';},report=>{report.providerResponses=[];},
    report=>{report.runtimeDiagnostics.sameNative=false;},report=>{report.runtimeDiagnostics.errorCount=1;},
    report=>{report.checks[0].passed=false;},report=>{report.checks.shift();},
    ...['native','connected','steady'].map(key=>report=>{report.checks.find(item=>item.name==='fresh-startup-deadline').detail[key]=false;}),
    report=>{report.checks.find(item=>item.name==='fresh-startup-deadline').detail.draws=0;},
    report=>{report.checks.find(item=>item.name==='fresh-startup-deadline').detail.readyMs=45001;},
    report=>{report.checks.find(item=>item.name==='exact-native-center-entry').detail.degreeError=.0001;},
    report=>{report.checks.find(item=>item.name==='exact-native-center-handoff').detail.pixelError=2;},
    report=>{report.checks.find(item=>item.name==='underlay-fallback-with-retained-native-map').detail.pixels.meanRgbDifference=0;},
  ]){const value=reports();mutate(value[Object.keys(value)[0]]);assert(!summarizeGoogleMatrix(value,commit,runner).accepted);}
});
test('camera events, RAF, missing input, stutter and pan-only motion cannot pass navigation',()=>{
  for(const [key,value] of Object.entries({metric:'requestAnimationFrame',frames:0,draws:0,cameraMovedMetres:0,
    inputSamples:134,moves:134,dispatchedMoves:134,untrustedMoves:1,pendingPointerMoves:1,inputTransport:'playwright',
    p95DispatchToFrameMs:101,p95InputToFrameMs:101,p95FrameMs:67,longestFrameMs:251,medianFrameMs:34,
    peakHeadingChangedDegrees:0,peakTiltChangedDegrees:0})){
    const result=reports(),first=result[Object.keys(result)[0]];
    first.checks.find(check=>check.name==='navigation-15-rotation-3').detail[key]=value;
    assert.equal(summarizeGoogleMatrix(result,commit,runner).accepted,false,key);
  }
});
test('accepted performance is explicit and cannot conceal missing functional motion or altered metrics',()=>{
  const values=reports();
  for(const report of Object.values(values)){
    report.performancePolicy=ACCEPTED_PERFORMANCE_POLICY;
    for(const check of report.checks.filter(c=>c.name.startsWith('navigation-'))){check.detail.p95FrameMs=90;
      check.detail.performanceFinding=navigationPerformanceFinding(check.detail,report.performancePolicy);}
  }
  assert(summarizeGoogleMatrix(values,commit,runner).accepted);
  for(const key of ['inputSamples','cameraMovedMetres','peakHeadingChangedDegrees','peakTiltChangedDegrees']){
    const changed=structuredClone(values);changed[Object.keys(changed)[0]].checks.find(c=>c.name==='navigation-15-rotation-3').detail[key]=0;
    assert(!summarizeGoogleMatrix(changed,commit,runner).accepted,key);
  }
});
