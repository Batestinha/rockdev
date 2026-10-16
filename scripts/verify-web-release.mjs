// Verify compiled release bytes, where a development NODE_ENV can silently
// remove automatic service-worker installation despite a production Vite mode.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DRAWPILE_MODAL_BUILD_KEY,requireProductionDrawpileModal} from './production-drawpile-policy.mjs';
import {SHARED_APPROACHES_BUILD_KEY,requireProductionSharedApproaches} from './production-access-policy.mjs';

async function boundedText(path,maximumBytes){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const info=await file.stat();assert.ok(info.isFile()&&info.size<=maximumBytes,'Invalid web release asset');
    return await file.readFile('utf8');
  }finally{await file.close();}
}
export async function verifyWebRelease(directory,environment=process.env){
  requireProductionDrawpileModal(environment[DRAWPILE_MODAL_BUILD_KEY]);
  requireProductionSharedApproaches(environment[SHARED_APPROACHES_BUILD_KEY]);
  const root=resolve(directory),html=await boundedText(resolve(root,'index.html'),1_048_576);
  const entries=[...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[A-Za-z0-9_.-]+\.js)"/gu)];
  assert.equal(entries.length,1,'Release must contain one compiled application entry');
  const entry=entries[0][1],javascript=await boundedText(resolve(root,'.'+entry),33_554_432);
  const capabilities=JSON.parse(await boundedText(resolve(root,'rockdev-build.json'),4096));
  assert.equal(capabilities.sharedApproaches,true,'Compiled frontend disabled shared approaches');
  assert.equal(capabilities.authoredTrails,true,'Compiled frontend omitted authored trails');

  assert.ok(!javascript.includes('jsxDEV')&&!javascript.includes('/src/apps/rockdev-web/src/'),
    'Web release was compiled in development mode; offline application setup may be missing');
  assert.match(javascript,/serviceWorker\.register\(["']\/sw\.js["']/u,
    'Web release must retain native application-shell registration');
  assert.ok(javascript.includes('drawpile-workflow-modal')&&javascript.includes('drawpile-workflow-canvas'),
    'Web release must retain the embedded Drawpile editor');
  assert.doesNotMatch(javascript,/window\s*\.\s*open\(\s*["']about:blank["']\s*,\s*["']_blank["']/u,
    'Web release must not open Drawpile in a new browser tab');
  const worker=await boundedText(resolve(root,'sw.js'),33_554_432);
  assert.ok(worker.includes('index.html'),'Web release must retain its offline navigation shell');
  for(const marker of ['/v2/rockdev/maps/3d/','budget_unverified','budget_limit',
    'rockdev-map-3d-budget-changed','cesium-ion','google-maps','CESIUM_3D','GOOGLE_3D','DGT_2D'])
    assert.ok(javascript.includes(marker),
      'Web release must retain budget-gated combined 3D configuration: '+marker);
  assert.doesNotMatch(javascript,/AIza[\w-]{35}/u,
    'Web release must not embed a Google API key');
  assert.ok(javascript.includes('/v2/rockdev/overlays')&&javascript.includes('efc0df03-936b-5a52-9b8b-61c983706de3')&&javascript.includes('rock-type-layer-status'),
    'Web release must retain the vector rock-type overlay and its layer control');
  assert.ok(javascript.includes('/v3/rockdev/access')&&/case["']APPROACH_CREATE["']:\s*return\s*\{/u.test(javascript),'Compiled frontend must retain approach mutation dispatch');
  assert.ok(javascript.includes('/v3/rockdev/access')&&javascript.includes('Draw approach'),
    'Web release must retain the entry-free v3 Sector approach editor');
  assert.ok(javascript.includes('/v2/rockdev/scanning/selections')&&
    javascript.includes('/v2/rockdev/scanning/sources')&&javascript.includes('Manual scanning selections'),
    'Web release must retain persistent manual selections and modular source packages');
  const drawpileHandoff={};
  for(const name of ['index.html','handoff.js','style.css']){
    const bytes=await boundedText(resolve(root,'drawpile-auth',name),262144).catch(()=>{throw Error(`Web release is missing Drawpile login handoff asset: ${name}`);});
    const expected=await boundedText(new URL(`../vendor/drawpile/release/drawpile-auth/${name}`,import.meta.url),262144);
    assert.equal(bytes,expected,`Drawpile login handoff asset differs from reviewed source: ${name}`);
    drawpileHandoff[name]=createHash('sha256').update(bytes).digest('hex');
  }
  assert.doesNotMatch(worker,/url:["']drawpile-auth\//u,'Drawpile login handoff must never be precached');
  return {production:true,entry,nativeServiceWorker:true,drawpileModal:true,drawpileHandoff,sharedApproaches:true,
    accessContractVersion:3,manualSelections:true,google3D:'runtime',map3DContractVersion:2,rockTypeVector:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  assert.equal(process.argv.length,3,'Pass the compiled web directory');
  console.log(JSON.stringify(await verifyWebRelease(process.argv[2])));
}
