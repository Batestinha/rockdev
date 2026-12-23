import {expectedReloadNetworkDiagnostic} from '../ui-qualification/navigation-diagnostics.mjs';
import {productionFixture} from '../ui-qualification/production-fixture.mjs';
// Production-entry assessment. Mocks establish UI behavior, not backend correctness.
// node --import tsx scripts/tests/ui-qualification-browser.mjs <build> <new-evidence-directory>
// AXE_CORE_PATH must identify the pinned axe-core script used for the assessment.
import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import * as playwright from 'playwright-core';
import {isolatedBrowserHeaders} from './workspace-drawpile-boundary.mjs';
import {phoneSector} from './workspace-phone-fixtures.mjs';
import {waitForConnectedWorkspace,qualifyCompactHeader} from '../ui-qualification/connected-header.mjs';

const [buildArgument,outputArgument]=process.argv.slice(2);
assert(buildArgument&&outputArgument&&process.env.AXE_CORE_PATH,'Build, new evidence directory and AXE_CORE_PATH are required');
const build=resolve(buildArgument),output=resolve(outputArgument);
await mkdir(output,{mode:0o700});
const axe=await readFile(process.env.AXE_CORE_PATH,'utf8');
const reports=[],engines=(process.env.UI_QUAL_ENGINES??'chromium,firefox,webkit').split(',');
const smoke=process.env.UI_QUAL_SMOKE==='1';
const strict=process.env.UI_QUAL_STRICT==='1';
const place='30000000-0000-4000-8000-000000000099';
const surfaces=[['map','/?view=map','.site-map'],['browse','/?view=browse','.rockexplorer-list-surface'],
  ['place',`/?place=${place}&tab=overview`,'#workspace-context'],['access',`/?place=${phoneSector.placeId}&tab=access`,'#workspace-context'],
  ['media',`/?place=${place}&tab=media`,'#workspace-context'],['discovery','/?panel=discovery','#workspace-context'],
  ['administration','/?panel=administration','#workspace-context'],['offline','/?panel=offline','#workspace-context'],
  ['paths','/?view=map','#workspace-context'],['notifications','/?view=map','[data-ui=drawer]']];

for(const engine of engines){
  let browser;
  try{browser=await playwright[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),timeout:20000,
    ...(engine==='chromium'?{args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{}),
    ...(engine==='firefox'?{firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.software':true}}:{})});
  }catch(error){reports.push({engine,status:'environment-blocked',error:String(error)});continue;}
  try{
    const combinations=process.env.UI_QUAL_MATRIX?JSON.parse(process.env.UI_QUAL_MATRIX):smoke?[{width:1440,height:900,role:'admin',theme:'light',language:'en'}]:[
      {width:1440,height:900,role:'admin',theme:'light',language:'en'},
      {width:390,height:844,role:'admin',theme:'dark',language:'pt'},
      ...(engine==='chromium'?[
        {width:320,height:740,role:'admin',theme:'light',language:'pt'},
        {width:1024,height:768,role:'admin',theme:'light',language:'en'},
        {width:820,height:1180,role:'admin',theme:'dark',language:'pt'},
        {width:844,height:390,role:'admin',theme:'dark',language:'en'},
      ]:[]),
      ...(engine==='chromium'?['viewer','operator'].flatMap(role=>[
        {width:1440,height:900,role,theme:'dark',language:'pt'},{width:390,height:844,role,theme:'light',language:'en'}]):[])];
    for(const options of combinations){
      const id=[engine,options.role,options.width,options.theme,options.language].join('-');
      const directory=join(output,id);await mkdir(directory);
      const report={id,engine,browserVersion:browser.version(),...options,boundary:'mocked-api-production-App-entry',
        serviceWorker:'blocked; assessed separately',steps:[],requests:[],pageErrors:[],fixtureErrors:[],blockedDestinations:[]};
      reports.push(report);
      const {base,fixture,http,server}=await productionFixture({build,role:options.role,report});
      const context=await browser.newContext({viewport:{width:options.width,height:options.height},hasTouch:options.width<600,
        colorScheme:options.theme,locale:options.language==='pt'?'pt-PT':'en-US',serviceWorkers:'block'});
      await context.addInitScript(({theme,language})=>{
        if(location.protocol==='http:'||location.protocol==='https:')
          localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme,language}));
        window.__qualificationMetrics={lcp:null,cls:0,longTasks:[],events:[]};
        for(const type of ['largest-contentful-paint','layout-shift','longtask','event'])try{
          const observer=new PerformanceObserver(list=>{for(const e of list.getEntries()){
            const m=window.__qualificationMetrics;
            if(type==='largest-contentful-paint')m.lcp=e.startTime;
            if(type==='layout-shift'&&!e.hadRecentInput)m.cls+=e.value;
            if(type==='longtask')m.longTasks.push({start:e.startTime,duration:e.duration});
            if(type==='event'&&e.interactionId)m.events.push({name:e.name,duration:e.duration});
          }});observer.observe({type,buffered:true,durationThreshold:16});
        }catch{}
      },options);
      await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());if(url.origin===base)return route.continue();
        if(url.hostname==='browser-fixture.invalid'&&/^\/tiles\//u.test(url.pathname)){
          return route.fulfill({body:await readFile(resolve('scripts/tests/workspace-grid-background.png')),contentType:'image/png',headers:isolatedBrowserHeaders});
        }
        report.blockedDestinations.push(url.origin+url.pathname);return route.abort();
      });
      const page=await context.newPage();page.setDefaultTimeout(30000);
      let navigation;report.navigationDiagnostics=[];
      page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&navigation)navigation.committed=true;});
      page.on('pageerror',error=>{if(expectedReloadNetworkDiagnostic({engine,stack:error.stack,navigation,base,mapResources:true}))report.navigationDiagnostics.push(error.stack);else report.pageErrors.push(error.message);});
      const navigate=async url=>{navigation={kind:'navigate',outgoingUrl:page.url(),committed:false};try{await page.goto(url,{waitUntil:'domcontentloaded'});}finally{navigation=undefined;}};
      page.on('response',response=>{const url=new URL(response.url());if(url.pathname.startsWith('/api/')||url.pathname.startsWith('/platform-api/'))
        report.requests.push({method:response.request().method(),path:url.pathname,query:url.search,status:response.status()});});
      await context.tracing.start({screenshots:true,snapshots:true,sources:false});
      // Inspect the settled surface, including portal drawers and the application's
      // loading-mask/theme transitions. A fixed sleep sampled intermediate
      // colors and controls still moving outside the viewport on CI.
      const settle=async()=>{
        await http.settle(page);
        await page.evaluate(async()=>{
            await document.fonts.ready;
            for(let pass=0;pass<8;pass++){
              await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
              const finite=document.getAnimations().filter(a=>a.playState==='running'&&Number.isFinite(a.effect?.getComputedTiming().endTime));
              if(!finite.length)return;
              await Promise.all(finite.map(a=>a.finished.catch(()=>undefined)));
            }
          });
      };
      async function inspect(name){
        await settle();
        const data=await page.evaluate(()=>{
          const visible=e=>e.getClientRects().length&&getComputedStyle(e).visibility!=='hidden';
          const controls=[...document.querySelectorAll('button,a,input,select,textarea,[role="button"],[role="tab"]')].filter(visible).map(e=>{
            const r=e.getBoundingClientRect();return {tag:e.tagName,label:e.getAttribute('aria-label')??e.textContent?.trim().slice(0,90),
              width:r.width,height:r.height,x:r.x,y:r.y,disabled:e.disabled??false};});
          return {title:document.title,language:document.documentElement.lang,theme:document.documentElement.dataset.theme,
            viewport:[innerWidth,innerHeight],scroll:[scrollX,scrollY],scrollWidth:document.documentElement.scrollWidth,body:document.body.innerText,
            controls,metrics:window.__qualificationMetrics,resources:performance.getEntriesByType('resource').map(r=>({
              name:new URL(r.name).pathname,duration:r.duration,transferSize:r.transferSize})),
            offlineCapabilities:{secure:isSecureContext,serviceWorker:'serviceWorker' in navigator,cacheStorage:'caches' in window,
              indexedDB:'indexedDB' in window,webCrypto:!!crypto.subtle,opfs:!!navigator.storage?.getDirectory},
            mapCanvas:!!document.querySelector('canvas.maplibregl-canvas'),
            inspectorHidden:document.querySelector('#workspace-context')?.hidden,
            overlayErrors:[...document.querySelectorAll('.thematic-layer-panel [data-ui=alert][data-type=error]')].map(element=>element.textContent),
            smallTargets:controls.filter(c=>!c.disabled&&(c.width<44||c.height<44))};
        });
        if(name==='map')assert.equal(data.inspectorHidden,true,'A fresh map must keep its empty inspector closed');
        assert.deepEqual(data.overlayErrors,[],'Healthy overlay fixtures must not leave a hidden catalog error');
        // Late-loading panels fade in after the first pass; let them finish before measuring contrast.
        await settle();
        await page.addScriptTag({content:axe});
        const accessibility=await page.evaluate(async()=>{
          const result=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});
          const compact=list=>list.map(v=>({id:v.id,impact:v.impact,help:v.help,helpUrl:v.helpUrl,tags:v.tags,
            nodes:v.nodes.map(n=>({target:n.target,html:n.html,failureSummary:n.failureSummary}))}));
          return {version:result.testEngine.version,violations:compact(result.violations),incomplete:compact(result.incomplete),passedRules:result.passes.length};
        });
        await page.screenshot({path:join(directory,name+'.png'),fullPage:false});
        await writeFile(join(directory,name+'.json'),JSON.stringify({...data,accessibility},null,2)+'\n');
        console.log(JSON.stringify({id,surface:name,rules:accessibility.violations.map(v=>v.id)}));
        return {name,status:'observed',screenshot:name+'.png',accessibilityRules:accessibility.violations.map(v=>v.id),
          horizontalOverflow:data.scrollWidth>options.width,smallTargets:data.smallTargets.length};
      }
      try{
        const selected=process.env.UI_QUAL_SURFACES?surfaces.filter(s=>process.env.UI_QUAL_SURFACES.split(',').includes(s[0])):smoke?surfaces.slice(0,2):surfaces;
        for(const [name,path,selector] of selected){
          if(name==='administration'&&options.role!=='admin')continue;
          try{await http.settle(page);await navigate(base+path);await page.locator('.rockdev-map-workspace').waitFor({state:'visible'});
            await waitForConnectedWorkspace(page);
            if(name==='map')report.header=await qualifyCompactHeader(page,options);
            if(name==='notifications'&&await page.locator('.app-shell-account-trigger').isVisible())await page.locator('.app-shell-account-trigger').click();
            if(name==='paths'){
              await page.locator('.workspace-menu-toggle:visible,.workspace-mobile-menu-toggle:visible').first().click();
              await page.locator('.workspace-task-rail').getByRole('button',{name:/^(Paths|Percursos)$/}).click();
            }
            if(name==='access'){
              await page.locator('#workspace-context .rockdev-record-authoring > summary:visible').first().click();
              await page.getByRole('button',{name:/Open approaches in Paths|Abrir aproximações em Percursos/}).click();
            }
            if(name==='notifications')await page.getByRole('button',{name:/^(Activity|Atividade):/}).click();
            await page.locator(selector).first().waitFor({state:'visible'});report.steps.push(await inspect(name));
          }catch(error){report.steps.push({name,status:'failed',error:String(error)});await page.screenshot({path:join(directory,name+'-failure.png')}).catch(()=>{});}
        }
        if(!smoke){
          await http.settle(page);await navigate(base+'/?view=map');await page.locator('.rockdev-map-workspace').waitFor();
          const focus=[];for(let i=0;i<24;i++){await page.keyboard.press('Tab');focus.push(await page.evaluate(()=>({
            tag:document.activeElement.tagName,label:document.activeElement.getAttribute('aria-label')??document.activeElement.textContent?.trim().slice(0,80)})));}
          report.keyboardTabOrder=focus;
          if(await page.locator('.app-shell-account-trigger').isVisible()){await page.locator('.app-shell-account-trigger').click();await page.keyboard.press('Escape');
            report.accountEscapeCloses=await page.locator('.app-shell-account-trigger').getAttribute('aria-expanded')==='false';}
        }
      }finally{
        report.fixtureErrors.push(...fixture.errors);report.fixtureWrites=fixture.requests.filter(r=>r.body);
        await context.tracing.stop({path:join(directory,'trace.zip')});await context.close();
        server.closeAllConnections();await new Promise(r=>server.close(r));
        await writeFile(join(directory,'report.json'),JSON.stringify(report,null,2)+'\n');
        console.log(JSON.stringify({id,steps:report.steps.map(s=>({name:s.name,status:s.status,rules:s.accessibilityRules})),fixtureErrors:report.fixtureErrors.length}));
      }
    }
  }finally{await browser.close();}
}
const failed=reports.some(r=>r.status==='environment-blocked'||r.steps?.some(s=>s.status==='failed')||strict&&(
  r.fixtureErrors?.length||r.pageErrors?.length||r.accountEscapeCloses===false||
  r.steps?.some(s=>s.horizontalOverflow||s.accessibilityRules?.length)));
await writeFile(join(output,'summary.json'),JSON.stringify({schemaVersion:1,assessment:!strict,strict,passed:!failed,smoke,
  source:'production App entry',reports},null,2)+'\n');
if(failed)process.exitCode=1;
