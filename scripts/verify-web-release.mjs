// Verify compiled release bytes, where a development NODE_ENV can silently
// remove automatic service-worker installation despite a production Vite mode.
import assert from 'node:assert/strict';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {DRAWPILE_MODAL_BUILD_KEY,requireProductionDrawpileModal} from './production-drawpile-policy.mjs';

async function boundedText(path,maximumBytes){
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const info=await file.stat();assert.ok(info.isFile()&&info.size<=maximumBytes,'Invalid web release asset');
    return await file.readFile('utf8');
  }finally{await file.close();}
}
export async function verifyWebRelease(directory,environment=process.env){
  requireProductionDrawpileModal(environment[DRAWPILE_MODAL_BUILD_KEY]);
  const root=resolve(directory),html=await boundedText(resolve(root,'index.html'),1_048_576);
  const entries=[...html.matchAll(/<script\b[^>]*\bsrc="(\/assets\/[A-Za-z0-9_.-]+\.js)"/gu)];
  assert.equal(entries.length,1,'Release must contain one compiled application entry');
  const entry=entries[0][1],javascript=await boundedText(resolve(root,'.'+entry),33_554_432);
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
  return {production:true,entry,nativeServiceWorker:true,drawpileModal:true};
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
  assert.equal(process.argv.length,3,'Pass the compiled web directory');
  console.log(JSON.stringify(await verifyWebRelease(process.argv[2])));
}
