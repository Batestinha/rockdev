// Modernization behavior through the production App entry and isolated HTTP contracts.
import assert from 'node:assert/strict';
import {mkdir,writeFile,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import * as playwright from 'playwright-core';
import {productionFixture} from './production-fixture.mjs';
import {expectedReloadNetworkDiagnostic} from './navigation-diagnostics.mjs';
import {waitForConnectedWorkspace} from './connected-header.mjs';
import {isolatedBrowserHeaders} from '../tests/workspace-drawpile-boundary.mjs';
const [buildArg,outputArg]=process.argv.slice(2);assert(buildArg&&outputArg);
const build=resolve(buildArg),output=resolve(outputArg);await mkdir(output,{mode:0o700});
const reports=[];
for(const engine of (process.env.UI_QUAL_ENGINES??'chromium,firefox,webkit').split(',')){
  const browser=await playwright[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0)});
  try{for(const width of (process.env.UI_QUAL_WIDTHS??'1440,390').split(',').map(Number)){
    const report={engine,width,checks:[],errors:[],fixtureErrors:[]};reports.push(report);
    const fixture=await productionFixture({build,report});
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width<600,serviceWorkers:'block'});
    await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'})));
    await context.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===fixture.base)return route.continue();
      if(url.hostname==='browser-fixture.invalid'&&url.pathname.startsWith('/tiles/'))return route.fulfill({contentType:'image/png',body:await readFile('scripts/tests/workspace-grid-background.png'),headers:isolatedBrowserHeaders});return route.abort();});
    const page=await context.newPage();page.setDefaultTimeout(20000);let navigation;report.navigationDiagnostics=[];
    page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&navigation)navigation.committed=true;});
    page.on('pageerror',error=>{const detail={message:error.message,stack:error.stack,navigation:navigation?{...navigation}:null};
      if(expectedReloadNetworkDiagnostic({engine,stack:error.stack,navigation,base:fixture.base,mapResources:true}))report.navigationDiagnostics.push(detail);else report.errors.push(detail);});
    const activate=async locator=>{
      if(width>=600)return locator.click();
      await locator.waitFor({state:'visible'});await locator.scrollIntoViewIfNeeded();
      const point=await locator.evaluate(async element=>{
        let last,stable=performance.now();const deadline=stable+5000;
        while(performance.now()<deadline){await new Promise(requestAnimationFrame);const r=element.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
          if(!last||Math.hypot(x-last.x,y-last.y)>.25||!element.contains(document.elementFromPoint(x,y)))stable=performance.now();
          if(performance.now()-stable>=150){window.__modernizationTargetClicked=false;element.addEventListener('click',()=>window.__modernizationTargetClicked=true,{once:true});return {x,y};}last={x,y};
        }throw Error('Touch target did not settle uncovered');
      });
      await page.touchscreen.tap(point.x,point.y);await page.waitForFunction(()=>window.__modernizationTargetClicked===true);
    };
    const task=async name=>{
      if(name==='Administration'){if(width<600)await activate(page.locator('.app-shell-account-trigger'));
        return activate(page.locator('.workspace-account-actions').getByRole('button',{name,exact:true}));}
      if(!await page.locator('#workspace-menu[data-open="true"]').count()){
        await activate(page.locator(width<600?'.workspace-mobile-menu-toggle':'.workspace-menu-toggle'));
        await page.locator('#workspace-menu[data-open="true"]').waitFor();
      }
      return activate(page.locator('.workspace-task-rail').getByRole('button',{name,exact:true}));
    };
    const explore=async name=>width<600?activate(page.locator('.explorer-mobile-navigation .rockexplorer-views-nav').getByText(name,{exact:true})):activate(page.locator('[data-explorer-toolbar] .rockexplorer-views-nav').getByRole('button',{name,exact:true}));
    const navigate=async url=>{await fixture.http.settle(page);navigation={kind:'navigate',outgoingUrl:page.url(),committed:false};try{await page.goto(url);}finally{navigation=undefined;}await waitForConnectedWorkspace(page);};
    const reload=async()=>{await fixture.http.settle(page);navigation={kind:'reload',outgoingUrl:page.url(),committed:false};try{await page.reload();}finally{navigation=undefined;}await waitForConnectedWorkspace(page);};
    const step=async(name,run)=>{await run();report.checks.push(name);console.log(JSON.stringify({engine,width,check:name}));};
    try{
      await navigate(fixture.base);
      await step('initial-load-defers-administration-and-media',async()=>assert.deepEqual(await page.evaluate(()=>performance.getEntriesByType('resource')
        .map(entry=>new URL(entry.name).pathname).filter(path=>/\/(ProviderAccountsPanel|ScanningDatasetsAdminPanel|RockdevMediaPanel)-/u.test(path))),[]));
      await step('lazy-workspace-network-retry-without-page-reload',async()=>{
        let refused=false;const pattern='**/RockdevMediaPanel-*.js';
        await page.route(pattern,route=>{refused=true;return route.abort('failed');},{times:1});
        await navigate(fixture.base+'/?place=30000000-0000-4000-8000-000000000099&tab=media');
        await activate(page.locator('#workspace-context .rockdev-record-authoring > summary:visible').first());
        await page.getByText('This workspace could not load.',{exact:true}).waitFor();assert(refused);
        const timeOrigin=await page.evaluate(()=>performance.timeOrigin);
        await activate(page.locator('[data-ui=alert]').filter({hasText:'This workspace could not load.'}).getByRole('button',{name:'Retry',exact:true}));
        await page.getByText('This workspace could not load.',{exact:true}).waitFor({state:'hidden'});
        const mediaGroup=page.locator('.rockexplorer-media-groups [data-ui=collapse-header]').first();
        await mediaGroup.waitFor();
        if(await mediaGroup.getAttribute('aria-expanded')==='false')await activate(mediaGroup);
        await page.locator('.photo-picker').first().waitFor({state:'visible'});
        assert.equal(await page.evaluate(()=>performance.timeOrigin),timeOrigin);
        await navigate(fixture.base);
      });
      await step('keyboard-skip-link',async()=>{await page.keyboard.press('Tab');await page.getByRole('link',{name:'Skip to workspace'}).focus();await page.keyboard.press('Enter');
        await page.waitForFunction(()=>document.activeElement.id==='rockdev-workspace-main');});
      await task('Paths');await page.getByRole('button',{name:'Draw trail',exact:true}).waitFor();
      await step('task-navigation-retains-trail-draft',async()=>{
        await activate(page.getByRole('button',{name:'Draw trail',exact:true}));
        await page.getByRole('textbox',{name:'Trail name (optional)',exact:true}).fill('Modernization retained trail');
        for(const view of ['Map','List']){
          await explore(view);await page.waitForFunction(()=>document.querySelector('#workspace-context').hidden);
          await task('Paths');
          if(await page.getByRole('button',{name:'Resume drawing',exact:true}).isVisible())await activate(page.getByRole('button',{name:'Resume drawing',exact:true}));
          assert.equal(await page.getByRole('textbox',{name:'Trail name (optional)',exact:true}).inputValue(),'Modernization retained trail');
        }
        await task('Offline');await page.locator('.offline-panel').waitFor();await task('Paths');
        if(await page.getByRole('button',{name:'Resume drawing',exact:true}).isVisible())await activate(page.getByRole('button',{name:'Resume drawing',exact:true}));
        assert.equal(await page.getByRole('textbox',{name:'Trail name (optional)',exact:true}).inputValue(),'Modernization retained trail');
        await activate(page.getByRole('button',{name:'Discard drawing',exact:true}));
        const confirm=page.getByRole('alertdialog').getByRole('button',{name:'Discard drawing',exact:true});
        await confirm.focus();await confirm.press('Enter');await page.getByRole('dialog').waitFor({state:'hidden'});
        await page.getByRole('button',{name:'Draw trail',exact:true}).waitFor();
      });
      await step('path-deep-link-reload-and-browser-back',async()=>{
        await activate(page.locator('[aria-label="Path workspace view"] [role=radio]').filter({hasText:/^Approaches$/}));
        await page.waitForURL('**pathView=approaches*');await reload();
        await page.getByText('Select a sector to browse or draw its approach paths.',{exact:true}).waitFor();
        await task('Offline');await page.waitForURL('**panel=offline*');await page.goBack();
        await page.waitForURL('**panel=paths*');assert.equal(new URL(page.url()).searchParams.get('pathView'),'approaches');
        await page.getByText('Select a sector to browse or draw its approach paths.',{exact:true}).waitFor();
      });
      await step('admin-section-history-and-mount-retention',async()=>{
        await task('Administration');await page.locator('.workflow-admin-section[aria-label="Providers and diagnostics"]').waitFor();
        const providers=page.locator('.workflow-admin-section[aria-label="Providers and diagnostics"]');
        const surface=await page.locator('#workspace-context').evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth}));
        assert(surface.width>=(width>800?width*.4:300)&&surface.scroll<=surface.width+2,'Administration must fit its editing surface without horizontal overflow: '+JSON.stringify(surface));
        await providers.evaluate(element=>element.dataset.qualificationIdentity='retained');
        const [responses]=await Promise.all([
          Promise.all(['/api/v1/rockdev/dataset-refresh','/api/v2/rockdev/land-datasets'].map(path=>page.waitForResponse(response=>new URL(response.url()).pathname===path))),
          activate(page.locator('.workflow-admin-navigation').getByRole('button',{name:'Datasets and acquisition',exact:true})),
        ]);
        for(const response of responses)assert.equal(response.status(),200);
        await page.getByRole('textbox',{name:'Source label',exact:true}).fill('Retained dataset draft');
        await page.waitForURL('**adminView=datasets*');await page.goBack();
        await providers.waitFor({state:'visible'});assert.equal(await providers.getAttribute('data-qualification-identity'),'retained');
        await page.goForward();await page.getByRole('textbox',{name:'Source label',exact:true}).waitFor();
        assert.equal(await page.getByRole('textbox',{name:'Source label',exact:true}).inputValue(),'Retained dataset draft');
        await page.goBack();await providers.waitFor({state:'visible'});
      });
      await step('return-to-exploration-closes-empty-panels-and-restores-selected-record',async()=>{
        for(const view of ['Map','List']){
          await task('Administration');await page.locator('.workspace-administration').waitFor({state:'visible'});
          await explore(view);await page.waitForFunction(()=>document.querySelector('#workspace-context').hidden);
        }
        await task('Offline');
        await activate(page.getByRole('button',{name:'Close selection',exact:true}));
        await page.waitForFunction(()=>document.querySelector('#workspace-context').hidden);
        const place='30000000-0000-4000-8000-000000000099';
        await navigate(fixture.base+'/?place='+place);
        await page.getByRole('button',{name:'Close selection',exact:true}).waitFor();
        await task('Administration');await page.locator('.workspace-administration').waitFor({state:'visible'});
        await activate(page.locator('.workspace-panel-back'));
        await page.getByRole('button',{name:'Close selection',exact:true}).waitFor();
        await page.waitForURL(url=>url.searchParams.get('place')===place&&!url.searchParams.has('panel'));
      });
      await step('inspector-resize-and-phone-navigation-clearance',async()=>{
        for(const view of ['map','browse']){
        await navigate(fixture.base+'/?view='+view+'&panel=administration&place=30000000-0000-4000-8000-000000000099');
        const panel=page.locator('#workspace-context'),expand=page.getByRole('button',{name:'Expand workspace',exact:true});
        await page.getByRole('button',{name:'Close selection',exact:true}).waitFor();
        if(width>800){const original=await panel.boundingBox();assert(original.width<width*.4,'Opening a record over Administration must use the normal inspector width');await activate(expand);
          await page.waitForFunction(w=>document.querySelector('#workspace-context').getBoundingClientRect().width>w+100,original.width);
          await activate(page.getByRole('button',{name:'Reduce workspace',exact:true}));}
        else {const rect=await panel.boundingBox();assert(rect.y+rect.height<=page.viewportSize().height+1,'Inspector must stay inside the viewport');}
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
        }
      });
      await page.screenshot({path:join(output,`${engine}-${width}.png`)});assert.deepEqual(report.errors,[]);assert.deepEqual(fixture.fixture.errors,[]);assert.deepEqual(report.fixtureErrors,[]);report.passed=true;
    }catch(error){report.passed=false;report.error=String(error);await page.screenshot({path:join(output,`${engine}-${width}-failure.png`)}).catch(()=>{});}
    finally{await context.close();await fixture.close();await writeFile(join(output,'summary.json'),JSON.stringify({passed:reports.every(r=>r.passed),reports},null,2)+'\n');console.log(JSON.stringify(report));}
  }}finally{await browser.close();}
}
assert(reports.every(r=>r.passed),'Modernization behavior qualification failed');
