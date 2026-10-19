// Alternating, isolated lab samples. Run after builds and other browser suites finish.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {loadavg} from 'node:os';
import {chromium} from 'playwright-core';
import {productionFixture} from './production-fixture.mjs';
import {waitForConnectedWorkspace} from './connected-header.mjs';
const [beforeArg,afterArg,outputArg]=process.argv.slice(2);assert(beforeArg&&afterArg&&outputArg);
const output=resolve(outputArg);await mkdir(output,{mode:0o700});
const reports=[],environment={boundary:'loopback-synthetic-map-and-API',hardware:'host Chromium, phone viewport emulation',
  serviceWorker:'blocked',serverCompression:false,fieldPercentilesEstablished:false,loadAtStart:loadavg()};
const browser=await chromium.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0)});environment.browser=browser.version();
try{for(const width of [1440,390])for(let iteration=0;iteration<5;iteration++)for(const [version,build] of [['before',beforeArg],['after',afterArg]]){
  const fixture=await productionFixture({build:resolve(build)}),context=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,serviceWorkers:'block'});
  const page=await context.newPage();
  await page.addInitScript(()=>{
    localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'}));
    window.__lab={lcp:null,cls:0,longTasks:[],interactionDurations:[]};
    for(const type of ['largest-contentful-paint','layout-shift','longtask','event'])try{
      new PerformanceObserver(list=>{for(const entry of list.getEntries()){
        if(type==='largest-contentful-paint')window.__lab.lcp=entry.startTime;
        if(type==='layout-shift'&&!entry.hadRecentInput)window.__lab.cls+=entry.value;
        if(type==='longtask')window.__lab.longTasks.push(entry.duration);
        if(type==='event'&&entry.interactionId)window.__lab.interactionDurations.push(entry.duration);
      }}).observe({type,buffered:true,durationThreshold:16});
    }catch{}
  });
  await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===fixture.base)return route.continue();
    if(url.hostname==='browser-fixture.invalid'&&url.pathname.startsWith('/tiles/'))return route.fulfill({contentType:'image/png',body:await readFile('scripts/tests/workspace-grid-background.png'),headers:{'access-control-allow-origin':'*'}});
    return route.abort();});
  try{
    await page.goto(fixture.base);await waitForConnectedWorkspace(page);
    const ready=await page.evaluate(()=>performance.now());await fixture.http.settle(page);
    const navigation=page.locator(width<600?(version==='before'?'.workspace-mobile-view-switch':'.workspace-bottom-navigation'):'.workspace-view-tabs');
    const list=version==='before'&&width<600?navigation.locator('.ant-segmented-item').filter({hasText:/^List$/}):navigation.getByRole('button',{name:'List',exact:true});
    const started=await page.evaluate(()=>performance.now());if(width<600)await list.tap();else await list.click();
    await page.locator('.place-inventory').waitFor({state:'visible'});await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const result=await page.evaluate(()=>({...window.__lab,now:performance.now(),resourceBytes:performance.getEntriesByType('resource').reduce((sum,r)=>sum+r.transferSize,0)}));
    reports.push({version,width,iteration,readyMilliseconds:ready,listVisibleMilliseconds:result.now-started,...result});
  }finally{await context.close();await fixture.close();}
  await writeFile(join(output,'samples.json'),JSON.stringify({environment,reports},null,2)+'\n');
}}finally{await browser.close();}
const summarize=values=>{const sorted=values.toSorted((a,b)=>a-b);return {median:sorted[Math.floor(sorted.length/2)],minimum:sorted[0],maximum:sorted.at(-1)};};
const groups=[];for(const width of [1440,390])for(const version of ['before','after']){
  const samples=reports.filter(r=>r.width===width&&r.version===version);groups.push({version,width,samples:samples.length,
    readyMilliseconds:summarize(samples.map(r=>r.readyMilliseconds)),lcpMilliseconds:summarize(samples.map(r=>r.lcp).filter(v=>v!==null)),
    cls:summarize(samples.map(r=>r.cls)),listVisibleMilliseconds:summarize(samples.map(r=>r.listVisibleMilliseconds)),
    maximumObservedInteractionMilliseconds:Math.max(0,...samples.flatMap(r=>r.interactionDurations))});
}
await writeFile(join(output,'summary.json'),JSON.stringify({environment:{...environment,loadAtEnd:loadavg()},groups},null,2)+'\n');
console.log(JSON.stringify(groups));
