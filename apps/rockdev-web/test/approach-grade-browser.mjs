import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {buildAccessBrowserFixture} from './build-access-browser-fixture.mjs';
import {authoringNetworkFixture} from './approach-network-fixture.ts';
import {canonicalJson} from '@topomare/rockdev-contracts';
const root=path.resolve(import.meta.dirname,'../../..'),origin='https://grade-reader.test';
const assets=await buildAccessBrowserFixture(root,'apps/rockdev-web/test/browser-approach-grades.ts');
const fixture=authoringNetworkFixture(),edge=fixture.shard.edges[0];
fixture.shard.edges.push(...Array.from({length:30000},(_,i)=>({...edge,edgeId:`extra-${i}`})));
const text=canonicalJson(fixture.shard),descriptor=fixture.manifest.shards[0];
descriptor.byteSize=Buffer.byteLength(text);descriptor.sha256=createHash('sha256').update(text).digest('hex');
const browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY??'/home/sidecar/.local/bin/chromium',headless:true,args:['--no-sandbox']});
try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<script type="module" src="/fixture.js"></script>'});
    const bytes=assets.get(url.pathname.slice(1));return bytes?route.fulfill({contentType:'text/javascript',body:Buffer.from(bytes)}):route.abort();
  });
  await page.goto(origin);await page.waitForFunction(()=>typeof window.readGrades==='function');
  const result=await page.evaluate(async({manifest,text})=>{
    const gaps=[];let last=performance.now();const timer=setInterval(()=>{const now=performance.now();gaps.push(now-last);last=now;},16);
    try{return {...await window.readGrades(manifest,text),gaps};}finally{clearInterval(timer);}
  },{manifest:fixture.manifest,text});
  assert.equal(result.edges.length,1);assert.equal(result.edges[0].edgeId,edge.edgeId);
  assert(result.gaps.length>0,'The UI must continue running while verifying a large shard');
  assert(Math.max(...result.gaps)<250,'Shard verification blocked the UI thread');
  const corrupt=await page.evaluate(({manifest,text})=>window.readGrades(manifest,text),{manifest:fixture.manifest,text:text.replace('asphalt','aspholt')});
  assert.match(corrupt.error,/checksum/);
  const cancelled=await page.evaluate(({manifest,text})=>window.readGrades(manifest,text,true),{manifest:fixture.manifest,text});
  assert.match(cancelled.error,/AbortError/);assert.deepEqual(errors,[]);
  console.log(JSON.stringify({verifiedBytes:descriptor.byteSize,edges:30001,maximumUiGapMs:Math.max(...result.gaps),corruptionRejected:true,cancellationPassed:true}));
}finally{await browser.close();}
