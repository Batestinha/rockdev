import assert from 'node:assert/strict';
import {mkdtemp,rm,access,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {buildAccessBrowserFixture} from './build-access-browser-fixture.mjs';
import {approachTerrainFixture} from './approach-terrain-fixture.mjs';
const root=path.resolve(import.meta.dirname,'../../..'),origin='https://rockdev-approach-fixture.test';
const originalCatalog=JSON.parse(await readFile(path.join(root,'scripts/tests/discovery-geospatial-fixture.json'),'utf8')).catalog;
const terrain=new Map(['hill','gap'].map(name=>[name,approachTerrainFixture(name==='gap')]));
const assets=await buildAccessBrowserFixture(root,'apps/rockdev-web/test/browser-approach-metrics.tsx');
const profile=await mkdtemp(path.join(tmpdir(),'rockdev-approach-metrics-browser-'));
console.info(JSON.stringify({owner:'approach-metrics-browser',profile,removalCondition:'finally'}));
let browser;const errors=[];
try{
  let executablePath=process.env.CHROMIUM_BINARY;
  if(!executablePath)for(const candidate of ['/usr/bin/chromium-browser','/usr/bin/chromium','/usr/bin/google-chrome']){
    try{await access(candidate);executablePath=candidate;break;}catch{}
  }
  assert(executablePath,'Set CHROMIUM_BINARY to a local Chromium executable');
  browser=await chromium.launchPersistentContext(profile,{executablePath,headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),args:['--no-sandbox','--disable-dev-shm-usage'],serviceWorkers:'block'});
  browser.on('page',page=>page.on('pageerror',error=>{errors.push(error.message);console.error('Browser page error:',error.message);}));
  await browser.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==origin)return route.abort();
    if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'});
    const fixture=terrain.get(url.pathname.includes('gap')?'gap':'hill'),variant=url.pathname.includes('gap')?'gap':'hill';
    if(url.pathname.endsWith('-catalog.json'))return route.fulfill({json:{...originalCatalog,catalogVersion:`fixture-${variant}`,sources:[{
      ...originalCatalog.sources.find(source=>source.kind==='RASTER_DEM_PMTILES'),sourceId:'fixture-terrain',sourceVersion:`fixture-${variant}`,title:'Owned hill fixture',
      minimumZoom:14,maximumZoom:14,coverage:fixture.coverage,archiveUrl:`${origin}/${variant}.pmtiles`,archiveSha256:fixture.sha256,archiveByteSize:fixture.bytes.length}]}});
    if(url.pathname.endsWith('.pmtiles')){
      const range=/^bytes=(\d+)-(\d+)$/.exec(route.request().headers().range??'');assert(range,'Terrain must use bounded HTTP ranges');
      const start=Number(range[1]),end=Math.min(Number(range[2]),fixture.bytes.length-1);assert(start<=end);
      return route.fulfill({status:206,headers:{'content-type':'application/octet-stream','content-length':String(end-start+1),
        'content-range':`bytes ${start}-${end}/${fixture.bytes.length}`,etag:`"${fixture.sha256}"`},body:fixture.bytes.subarray(start,end+1)});
    }
    const bytes=assets.get(url.pathname.slice(1));return bytes?route.fulfill({contentType:url.pathname.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(bytes)}):route.abort();
  });
  for(const theme of ['light','dark'])for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const page=await browser.newPage();await page.setViewportSize(viewport);await page.goto(`${origin}/?theme=${theme}`);
    await page.getByText('Ascent/descent unknown',{exact:true}).waitFor();
    await page.getByText('Highest known SAC: T4',{exact:true}).waitFor();
    assert.match(await page.getByLabel('Approach effort and exposure').innerText(),/Human confirmed/);
    await page.getByRole('button',{name:'Load hill terrain'}).click();
    const effort=page.getByLabel('Approach effort and exposure');await effort.getByText(/↑\d+ m · ↓\d+ m/).waitFor();
    const measured=/↑(\d+) m · ↓(\d+) m/.exec(await effort.innerText());assert(measured);
    assert(Number(measured[1])>50&&Number(measured[1])<65);assert(Number(measured[2])>50&&Number(measured[2])<65);
    const details=page.getByText('Terrain and difficulty details',{exact:true});await details.focus();await details.press('Enter');
    assert.match(await page.getByLabel('Approach effort and exposure').innerText(),/m T1.*m T4/);
    await page.getByRole('button',{name:'Change path revision'}).click();await page.getByText('The path has changed since this observation.').waitFor();
    await page.getByRole('button',{name:'Remove grade evidence'}).click();await page.getByText('100% ungraded',{exact:true}).waitFor();
    assert.equal(await page.getByText('Highest known SAC: T4',{exact:true}).count(),0);
    await page.getByRole('button',{name:'Load terrain with a gap'}).click();await page.getByText('Ascent/descent unknown',{exact:true}).waitFor();
    assert.deepEqual(await page.evaluate(()=>window.rockdevSymbolRegression()),{artworkLoaded:true,directCandidatesAreBoulders:true,retainedRockfall:true,
      savedBoulder:true,savedArea:true,manualArea:true,distinctConcepts:true});
    const symbols=page.getByLabel('Current map symbols');
    const markup=selector=>symbols.locator(`[data-symbol="${selector}"] svg`).evaluate(svg=>svg.innerHTML.replace(/_r_[0-9a-z]+_|[:«]r[0-9a-z]+[:»]/gu,'id'));
    assert.equal(await markup('LOW_CLIFF'),await markup('CLIMBING_FEATURE'));
    assert.equal(await markup('CLIFF_TO_APRON'),await markup('ROCKFALL_RECEIVING'));
    assert.notEqual(await markup('COMPLEX_CLUSTER'),await markup('EXPOSED_BEDROCK'));
    assert.equal(await symbols.locator('[data-symbol] image').evaluateAll(images=>images.every(image=>image.getBBox().width>0)),true);
    await symbols.getByText('Map & layers',{exact:true}).click();
    for(const label of [/Boulders\n/,/Rock clusters/,/Rockfall receiving areas/,/Exposed bedrock/,/Search areas · created by hand/])assert.match(await symbols.innerText(),label);
    assert.doesNotMatch(await symbols.innerText(),/short cliff|earlier scanner/i);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    if(process.env.ROCKDEV_FRONTEND_SCREENSHOT_DIRECTORY)await page.screenshot({path:path.join(process.env.ROCKDEV_FRONTEND_SCREENSHOT_DIRECTORY,`approaches-${theme}-${viewport.width}.png`),fullPage:true});
    await page.close();console.info(JSON.stringify({viewport,theme,passed:true}));
  }
  assert.deepEqual(errors,[]);
}catch(error){
  for(const page of browser?.pages()??[])console.error('Browser failure:',JSON.stringify({url:page.url(),body:await page.evaluate(()=>document.body?.innerText).catch(()=>''),errors}));
  throw error;
}finally{try{await browser?.close();}finally{await rm(profile,{recursive:true,force:true});}}
