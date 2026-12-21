// Rendered layout qualification through the production App entry and isolated HTTP contracts.
// Automated accessibility and overflow checks passed while controls were drawn over each other,
// a tab bar used an off-palette background and one map button was styled unlike its neighbours.
// This runner measures those rendered relationships in both themes and across layout widths.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import * as playwright from 'playwright-core';
import {productionFixture} from './production-fixture.mjs';
import {waitForConnectedWorkspace} from './connected-header.mjs';

const [buildArg,outputArg]=process.argv.slice(2);assert(buildArg&&outputArg,'usage: visual-layout.mjs <build> <new output directory>');
const build=resolve(buildArg),output=resolve(outputArg);await mkdir(output,{mode:0o700});
const viewports=(process.env.UI_QUAL_VIEWPORTS??'1440x900,1000x700,1200x480,390x844,900x400,320x640').split(',').map(value=>value.split('x').map(Number));
const themes=(process.env.UI_QUAL_THEMES??'dark,light').split(',');
const tile=await readFile('scripts/tests/workspace-grid-background.png');
const browser=await playwright.chromium.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',
  ...(process.env.CHROMIUM_BINARY?{executablePath:process.env.CHROMIUM_BINARY}:{})});
const reports=[];
const boxes=(page,selector)=>page.evaluate(value=>[...document.querySelectorAll(value)].filter(element=>{const r=element.getBoundingClientRect();
  return r.width>0&&r.height>0&&getComputedStyle(element).visibility!=='hidden';}).map(element=>{const r=element.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};}),selector);
const overlap=(a,b)=>Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
try{
  for(const [width,height] of viewports)for(const theme of themes){
    const report={width,height,theme,failures:[],errors:[],fixtureErrors:[],screenshots:[]};reports.push(report);
    const fixture=await productionFixture({build,report});
    const context=await browser.newContext({viewport:{width,height},hasTouch:width<600,serviceWorkers:'block'});
    try{
      await context.addInitScript(value=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:value,language:'pt'})),theme);
      await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin===fixture.base)return route.continue();
        if(url.hostname==='browser-fixture.invalid'&&url.pathname.startsWith('/tiles/'))return route.fulfill({contentType:'image/png',body:tile,headers:{'access-control-allow-origin':'*'}});
        return route.abort();});
      const page=await context.newPage();page.setDefaultTimeout(20000);page.on('pageerror',error=>report.errors.push(error.message));
      const fail=message=>report.failures.push(message);
      const shot=async name=>{const path=join(output,`${width}x${height}-${theme}-${name}.png`);await page.screenshot({path});report.screenshots.push(path);};
      const open=async url=>{await fixture.http.settle(page);await page.goto(fixture.base+url);await waitForConnectedWorkspace(page);
        await page.waitForFunction(()=>document.fonts.status==='loaded');await page.waitForTimeout(500);};
      const checkMapChrome=async state=>{
        const location=(await boxes(page,'.workspace-location-button'))[0];
        if(location){
          for(const [name,selector] of Object.entries({toolbar:'.map-toolbar',panel:'.map-panel-switches > details',sheet:'.explorer-panel-host',
            notices:'.workspace-global-notices:not(:empty)','map notices':'.workspace-map-notices:not(:empty)'}))
            for(const box of await boxes(page,selector))if(overlap(location,box)>4)fail(`${state}: location button overlaps ${name}`);
          if(location.y+location.h>height)fail(`${state}: location button is below the viewport`);
        }
        for(const panel of await boxes(page,'.map-panel-switches > details[open]')){
          if(panel.y+panel.h>height+1)fail(`${state}: open map panel runs below the viewport`);
          for(const sheet of await boxes(page,'.explorer-panel-host'))if(overlap(panel,sheet)>4)fail(`${state}: open map panel runs under the sheet`);
        }
      };
      await open('/?view=map');await shot('map');await checkMapChrome('map');
      const style=await page.evaluate(()=>{const read=selector=>{const element=document.querySelector(selector);if(!element)return null;const cs=getComputedStyle(element);
        return {background:cs.backgroundColor,radius:cs.borderTopLeftRadius,border:cs.borderTopColor};};
        return {location:read('.workspace-location-button'),tool:read('.map-toolbar [data-ui=button]:not([data-variant=primary])')};});
      if(style.location&&style.tool)for(const key of ['background','radius','border'])
        if(style.location[key]!==style.tool[key])fail(`location button ${key} ${style.location[key]} differs from map tools ${style.tool[key]}`);
      const summaries=page.locator('.map-panel-switches > details > summary');
      for(let index=0;index<await summaries.count();index++){
        await summaries.nth(index).click();await page.waitForTimeout(300);await shot(`panel-${index}`);await checkMapChrome(`panel ${index} open`);
        await page.locator('.map-panel-switches > details[open] > summary').first().click();await page.waitForTimeout(200);
      }
      // Phones reach the destinations through the app bar's drawer: it must open on the surface palette, fit the viewport and take focus.
      if(await page.locator('.workspace-mobile-menu-toggle').count()){
        await page.locator('.workspace-mobile-menu-toggle').click();await page.waitForTimeout(400);await shot('menu');
        const drawer=await page.evaluate(()=>{const nav=document.querySelector('#workspace-menu'),r=nav.getBoundingClientRect(),surface=getComputedStyle(document.documentElement).getPropertyValue('--rd-surface').trim();
          const probe=document.createElement('div');probe.style.color=surface;document.body.append(probe);const expected=getComputedStyle(probe).color;probe.remove();
          return {open:nav.dataset.open,left:r.left,right:r.right,background:getComputedStyle(nav).backgroundColor,expected,focused:nav.contains(document.activeElement),
            clipped:[...nav.querySelectorAll('[data-ui=button]')].filter(b=>b.scrollWidth>b.clientWidth+1).map(b=>b.textContent.trim()),
            small:[...nav.querySelectorAll('[data-ui=button]')].filter(b=>{const q=b.getBoundingClientRect();return q.height<44||q.width<44;}).map(b=>b.textContent.trim()||b.getAttribute('aria-label'))};});
        if(drawer.open!=='true')fail('menu drawer did not open');
        if(drawer.left<-1||drawer.right>width+1)fail('menu drawer runs outside the viewport');
        if(drawer.background!==drawer.expected)fail(`menu drawer background ${drawer.background} differs from the surface ${drawer.expected}`);
        if(!drawer.focused)fail('menu drawer did not take focus');
        for(const label of drawer.clipped)fail(`menu item label overflows: ${label}`);
        for(const label of drawer.small)fail(`menu item is smaller than 44px: ${label}`);
        await page.keyboard.press('Escape');await page.waitForTimeout(300);
        if(await page.locator('#workspace-menu[data-open="true"]').count())fail('Escape did not close the menu drawer');
      }
      await open('/?view=map&panel=discovery');await shot('discovery');
      // With the side panel open, the Inspect hint must stay clear of the tool row and the zoom control.
      const inspect=page.locator('.map-toolbar [data-ui=button][aria-label="Inspecionar um ponto"]');
      const compact=await page.evaluate(()=>matchMedia('(max-width: 800px), (max-width: 1000px) and (max-height: 500px)').matches);
      if(!compact&&await inspect.count()){ // Phones cover the tool row with the Discovery sheet.
        await inspect.click();await page.mouse.move(Math.round(width/3),Math.round(height*.7));await page.waitForTimeout(300);await shot('inspect-hint');
        for(const hint of await boxes(page,'.map-tool-hint'))for(const [name,selector] of Object.entries({toolbar:'.map-toolbar',zoom:'.maplibregl-ctrl-group'}))
          for(const box of await boxes(page,selector))if(overlap(hint,box)>4)fail(`Inspect hint overlaps the ${name}`);
        await inspect.click();}
      const discovery=await page.evaluate(()=>{const nav=document.querySelector('.discovery-navigation');if(!nav)return null;
        const surface=nav.closest('.explorer-panel-host');
        return {background:getComputedStyle(nav).backgroundColor,surface:surface?getComputedStyle(surface).backgroundColor:null,
          overflowing:[...nav.querySelectorAll('[data-ui=button]')].filter(button=>button.scrollWidth>button.clientWidth+1).map(button=>button.textContent)};});
      if(!discovery)fail('Discovery navigation did not render');
      else{if(discovery.background!==discovery.surface)fail(`Discovery tabs background ${discovery.background} differs from their panel ${discovery.surface}`);
        for(const label of discovery.overflowing)fail(`Discovery tab label overflows: ${label}`);}
      await open('/?view=browse');await shot('list');
      const switches=await page.evaluate(()=>[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav,.explorer-mobile-navigation .rockexplorer-views-nav')].some(element=>{
        const r=element.getBoundingClientRect();return r.width>0&&r.height>0&&getComputedStyle(element).visibility!=='hidden';}));
      if(!switches)fail('no Map/List switch is visible');
      const topBar=await page.evaluate(()=>{const bar=document.querySelector('[data-explorer-toolbar]');if(!bar||getComputedStyle(bar).display==='contents')return [];
        const b=bar.getBoundingClientRect();return [...bar.querySelectorAll('button,input')].filter(element=>{const r=element.getBoundingClientRect();
          return r.width&&(r.right>b.right+1||r.bottom>b.bottom+1);}).map(element=>element.getAttribute('aria-label')||element.textContent.trim().slice(0,40));});
      for(const label of topBar)fail(`top bar control overflows: ${label}`);
    }catch(error){report.failures.push('driver: '+error.message);}
    finally{await context.close();await fixture.close();}
    console.log(JSON.stringify({width,height,theme,failures:report.failures,errors:report.errors,fixtureErrors:report.fixtureErrors}));
  }
}finally{await browser.close();}
await writeFile(join(output,'summary.json'),JSON.stringify(reports,null,1));
const failed=reports.filter(report=>report.failures.length||report.errors.length||report.fixtureErrors.length);
assert.equal(failed.length,0,`${failed.length} visual layout contexts failed; see ${join(output,'summary.json')}`);
