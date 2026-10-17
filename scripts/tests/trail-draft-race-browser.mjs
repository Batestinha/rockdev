// Exercise the actual hook against a delayed offline-store read in a browser.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFileSync} from 'node:child_process';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {resolve,dirname,join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {browserLaunchOptions} from './browser-rendering-profile.mjs';
const root=resolve('.'),hook=resolve('apps/rockdev-web/src/use-authored-trails.ts'),output=resolve(process.argv[2]);
await mkdir(output,{recursive:false});
const baseline=process.env.ROCKDEV_TRAIL_RACE_BASELINE_COMMIT,versions=baseline?['baseline','fixed']:['fixed'];
const old=baseline?execFileSync('git',['show',baseline+':apps/rockdev-web/src/use-authored-trails.ts'],{encoding:'utf8'}):undefined;
const entry=`import React,{useState,useEffect} from 'react';import{createRoot}from'react-dom/client';import{useAuthoredTrails}from${JSON.stringify(hook)};
const f=window.__fixture={stored:undefined,block:false,readCalls:0,pending:undefined};
window.__offlineFixture={actorId:crypto.randomUUID(),unlocked:false,online:false,queue:[],snapshot:undefined,
readTrailDraft:async()=>{f.readCalls++;const value=structuredClone(f.stored);if(f.block){f.block=false;return new Promise(resolve=>{f.pending=()=>resolve(value)})}return value},
saveTrailDraft:async value=>{if(value===undefined&&f.blockClear){f.blockClear=false;await new Promise(resolve=>{f.completeClear=resolve})}f.stored=structuredClone(value)},canCaptureTrail:()=>true};
function Harness(){const[,render]=useState(0);window.__rerender=()=>render(n=>n+1);const model=useAuthoredTrails(false,undefined);window.__model=model;useEffect(()=>{window.__ready=true},[]);return <div>{model.draft?'Drawing':'No drawing'}</div>}
createRoot(document.getElementById('root')).render(<Harness/>);`;
const bundles={};
for(const version of versions){
 const result=await build({stdin:{contents:entry,loader:'tsx',resolveDir:root},bundle:true,write:false,format:'iife',platform:'browser',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'owned-offline-fixture',setup(b){
  b.onResolve({filter:/RockdevOfflineContext\.js$/},()=>({path:'offline',namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export function useRockdevOffline(){return window.__offlineFixture}',loader:'js'}));
  b.onLoad({filter:/use-authored-trails\.ts$/},async()=>({contents:version==='baseline'?old:await readFile(hook,'utf8'),loader:'ts',resolveDir:dirname(hook)}));
 }}]});bundles['/'+version+'.js']=result.outputFiles[0].contents;
}
const server=createServer((request,response)=>{const path=new URL(request.url,'http://localhost').pathname;if(bundles[path]){response.setHeader('content-type','text/javascript');response.end(bundles[path]);}else if(path==='/'){const version=new URL(request.url,'http://localhost').searchParams.get('version');if(!['baseline','fixed'].includes(version)){response.writeHead(400);response.end();return;}response.setHeader('content-type','text/html');response.end('<div id="root"></div><script src="/'+version+'.js"></script>')}else{response.writeHead(404);response.end()}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));let browser;const report={cases:[]};
try{
 browser=await chromium.launchPersistentContext(join(output,'profile'),browserLaunchOptions('chromium',{headed:false,software:true}));
 for(const version of versions){
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port+'/?version='+version);await page.waitForFunction(()=>window.__ready);
  await page.evaluate(()=>window.__model.begin());await page.waitForFunction(()=>window.__model.draft);
  await page.evaluate(()=>{const m=window.__model;m.changeDraft({...m.draft,history:{past:[],future:[],present:{coordinates:[[-9,38],[-8.99,38.01]],closed:false}}})});await page.waitForFunction(()=>window.__model.draft.history.present.coordinates.length===2);
  await page.evaluate(()=>{window.__fixture.original=structuredClone(window.__model.draft);window.__fixture.stored=structuredClone(window.__fixture.original);window.__fixture.block=true;window.__offlineFixture.unlocked=true;window.__rerender()});await page.waitForFunction(()=>typeof window.__fixture.pending==='function');
  await page.evaluate(()=>window.__model.discard());await page.waitForFunction(()=>!window.__model.draft);
  await page.evaluate(()=>window.__fixture.pending());await page.waitForTimeout(700);
  const result=await page.evaluate(()=>({draftRestored:!!window.__model.draft,storageRestored:!!window.__fixture.stored}));
  report.cases.push({version,...result});if(version==='fixed'){assert(!result.draftRestored);assert(!result.storageRestored);}
  if(version==='fixed'){
   await page.evaluate(()=>{window.__offlineFixture.unlocked=false;window.__rerender()});await page.waitForTimeout(50);
   await page.evaluate(()=>{window.__fixture.stored=structuredClone(window.__fixture.original);window.__offlineFixture.unlocked=true;window.__rerender()});await page.waitForFunction(()=>window.__model.draft?.trailId===window.__fixture.original.trailId);report.cases.push({version,normalUnlockRestores:true});
  }
  // A navigation immediately after the editor clears can cancel an unfinished
  // IndexedDB tombstone. The editor must acknowledge deletion after persistence.
  await page.evaluate(()=>{window.__fixture.stored=structuredClone(window.__fixture.original);window.__offlineFixture.unlocked=false;window.__rerender()});await page.waitForTimeout(50);
  await page.evaluate(()=>{window.__offlineFixture.unlocked=true;window.__rerender()});await page.waitForFunction(()=>window.__model.draft);await page.waitForTimeout(350);
  await page.evaluate(()=>{window.__fixture.blockClear=true;window.__discard=window.__model.discard()});await page.waitForFunction(()=>typeof window.__fixture.completeClear==='function');await page.waitForTimeout(50);
  const clearing=await page.evaluate(()=>({hiddenBeforeDeletionCommitted:!window.__model.draft,storedBeforeCommit:!!window.__fixture.stored}));report.cases.push({version,...clearing});assert(clearing.storedBeforeCommit);assert.equal(clearing.hiddenBeforeDeletionCommitted,version==='baseline');
  await page.evaluate(()=>window.__fixture.completeClear());await page.evaluate(()=>window.__discard);await page.waitForFunction(()=>!window.__model.draft&&!window.__fixture.stored);
  await page.close();
 }
 report.passed=true;console.log(JSON.stringify(report));
}catch(error){report.passed=false;report.error=error.message;process.exitCode=1;}
finally{await browser?.close();await rm(join(output,'profile'),{recursive:true,force:true});report.profileRemoved=true;await new Promise(resolve=>server.close(resolve));await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n')}
