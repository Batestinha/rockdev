// A connected physical Android Chrome; no device/profile reset or emulated viewport.
// Arguments: production build, new evidence directory, adb serial, existing CDP forwarding URL.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium} from 'playwright-core';
import {productionFixture} from './production-fixture.mjs';
import {waitForConnectedWorkspace} from './connected-header.mjs';
const [buildArg,outputArg,serial,endpoint]=process.argv.slice(2);assert(buildArg&&outputArg&&serial&&endpoint&&process.env.AXE_CORE_PATH);
const output=resolve(outputArg);await mkdir(output,{mode:0o700});
const adb=(...args)=>execFileSync('adb',['-s',serial,...args],{encoding:'utf8',timeout:30000}).trim();
const report={boundary:'physical-Android-Chrome-production-App-synthetic-HTTP',serial,model:adb('shell','getprop','ro.product.model'),
  android:adb('shell','getprop','ro.build.version.release'),size:adb('shell','wm','size'),density:adb('shell','wm','density'),
  viewportEmulated:false,checks:[],fixtureErrors:[],errors:[]};
const fixture=await productionFixture({build:resolve(buildArg),report});
const port=new URL(fixture.base).port,reversed=adb('reverse','--list');assert(!reversed.includes('tcp:'+port));
const resources={owner:'rockdev-ui-modernization-android',serial,reverse:'tcp:'+port,origin:fixture.base,targets:[],
  cleanup:'Close exact created tab, clear only its isolated localhost origin, remove exact adb reverse'};
await writeFile(join(output,'resources.json'),JSON.stringify(resources,null,2)+'\n');
let browser,page,cdp;
try{
  adb('reverse','tcp:'+port,'tcp:'+port);
  browser=await chromium.connectOverCDP(endpoint);report.browser=browser.version();
  page=await browser.contexts()[0].newPage();await page.bringToFront();page.setDefaultTimeout(25000);
  cdp=await page.context().newCDPSession(page);const target=await cdp.send('Target.getTargetInfo');resources.targets.push(target.targetInfo.targetId);
  await writeFile(join(output,'resources.json'),JSON.stringify(resources,null,2)+'\n');
  await cdp.send('Network.enable');await cdp.send('Network.setBypassServiceWorker',{bypass:true});
  await page.route('**/*',async route=>{const url=new URL(route.request().url());if(url.origin===fixture.base)return route.continue();
    if(url.hostname==='browser-fixture.invalid'&&url.pathname.startsWith('/tiles/'))return route.fulfill({contentType:'image/png',body:await readFile('scripts/tests/workspace-grid-background.png'),headers:{'access-control-allow-origin':'*'}});
    return route.abort();});
  page.on('pageerror',error=>report.errors.push(error.message));
  const tap=async locator=>{
    await locator.waitFor({state:'visible'});await locator.scrollIntoViewIfNeeded();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    const rect=await locator.boundingBox();assert(rect);const x=rect.x+rect.width/2,y=rect.y+rect.height/2;
    assert(await locator.evaluate((element,{x,y})=>element.contains(document.elementFromPoint(x,y)),{x,y}),'Target is covered');
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y,id:1}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  const step=async(name,run)=>{await run();report.checks.push(name);await writeFile(join(output,'progress.json'),JSON.stringify(report,null,2)+'\n');};
  await page.goto(fixture.base);await page.evaluate(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'})));
  await page.reload();await waitForConnectedWorkspace(page);
  report.viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio,screen:[screen.width,screen.height],secure:isSecureContext}));
  await step('native-viewport-map-and-navigation-targets',async()=>{
    assert(report.viewport.width<=600);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await tap(page.locator('.workspace-mobile-menu-toggle'));await page.locator('#workspace-menu[data-open="true"]').waitFor();await page.waitForTimeout(300);
    const targets=await page.locator('.workspace-mobile-menu-toggle,#workspace-menu [data-ui=button]').evaluateAll(elements=>elements.map(e=>{const r=e.getBoundingClientRect();return {label:e.getAttribute('aria-label')??e.textContent.trim(),width:r.width,height:r.height,hit:e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))};}));
    assert(targets.every(t=>t.width>=44&&t.height>=44&&t.hit));report.navigationTargets=targets;
    await page.screenshot({path:join(output,'menu-light-en.png')});
    await tap(page.getByRole('button',{name:'Close menu',exact:true}));await page.locator('#workspace-menu[data-open="false"]').waitFor();
    await page.screenshot({path:join(output,'map-light-en.png')});
  });
  await step('trusted-touch-map-list-map',async()=>{
    await tap(page.locator('.workspace-mobile-view-switch').getByText('List',{exact:true}));await page.locator('.place-inventory').waitFor();
    await page.screenshot({path:join(output,'list-light-en.png')});
    await tap(page.locator('.workspace-mobile-view-switch').getByText('Map',{exact:true}));await page.locator('.site-map').waitFor();
  });
  await step('onscreen-keyboard-search-and-dismiss',async()=>{
    await tap(page.getByRole('button',{name:'Open search',exact:true}));
    const input=page.getByRole('textbox',{name:'Search Rockdev places, towns, beaches and points of interest',exact:true});await tap(input);
    await page.bringToFront();await page.keyboard.type('Qualification');await page.waitForFunction(()=>document.querySelector('.rockdev-command-bar input')?.value==='Qualification');
    report.keyboard=await page.evaluate(()=>({layoutHeight:innerHeight,visualHeight:visualViewport.height,visualTop:visualViewport.offsetTop,input:document.querySelector('.rockdev-command-bar input').getBoundingClientRect().toJSON()}));
    const inputMethod=adb('shell',"dumpsys input_method | grep -E 'mInputShown=|isInputViewShown='");report.keyboard.nativeShown=/mInputShown=true|isInputViewShown=true/u.test(inputMethod);
    assert(report.keyboard.nativeShown,'Native Android keyboard must actually be shown');
    assert(report.keyboard.input.bottom<=report.keyboard.visualHeight+report.keyboard.visualTop,'Focused field must remain visible');
    await page.screenshot({path:join(output,'keyboard-search.png')});
    adb('shell','input','keyevent','4');await input.fill('');await tap(page.getByRole('button',{name:'Close search',exact:true}).first());
  });
  await step('paths-deep-link-and-browser-back',async()=>{
    const destination=async name=>{await tap(page.locator('.workspace-mobile-menu-toggle'));await page.waitForTimeout(300);
      await tap(page.locator('#workspace-menu').getByRole('button',{name,exact:true}));};
    await destination('Paths');await page.waitForURL('**panel=paths*');
    await page.getByRole('searchbox',{name:'Search trails',exact:true}).waitFor();
    const panel=await page.locator('#workspace-context').boundingBox();assert(panel.y+panel.height<=report.viewport.height+1);
    await page.screenshot({path:join(output,'paths.png')});
    await destination('Offline');await page.waitForURL('**panel=offline*');
    await page.goBack();await page.waitForURL('**panel=paths*');await page.getByRole('searchbox',{name:'Search trails',exact:true}).waitFor();
  });
  await step('dark-portuguese-accessibility-and-reflow',async()=>{
    await page.evaluate(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'pt'})));
    await page.goto(fixture.base+'/?place=30000000-0000-4000-8000-000000000099');await waitForConnectedWorkspace(page);await fixture.http.settle(page);
    assert.equal(await page.locator('html').getAttribute('lang'),'pt-PT');assert.equal(await page.locator('html').getAttribute('data-theme'),'dark');
    await page.addScriptTag({content:await readFile(process.env.AXE_CORE_PATH,'utf8')});
    report.accessibility=await page.evaluate(async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}});return {version:r.testEngine.version,violations:r.violations};});
    assert.deepEqual(report.accessibility.violations,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.screenshot({path:join(output,'place-dark-pt.png')});
  });
  assert.deepEqual(report.errors,[]);assert.deepEqual(fixture.fixture.errors,[]);assert.deepEqual(report.fixtureErrors,[]);report.passed=true;
}catch(error){report.passed=false;report.error=String(error);await page?.screenshot({path:join(output,'failure.png')}).catch(()=>{});}
finally{
  if(cdp)await cdp.send('Storage.clearDataForOrigin',{origin:fixture.base,storageTypes:'all'}).catch(()=>{});
  await page?.close();await browser?.close();adb('reverse','--remove','tcp:'+port);await fixture.close();
  resources.cleaned=true;await writeFile(join(output,'resources.json'),JSON.stringify(resources,null,2)+'\n');await writeFile(join(output,'summary.json'),JSON.stringify(report,null,2)+'\n');
}
console.log(JSON.stringify({passed:report.passed,model:report.model,checks:report.checks,error:report.error}));assert(report.passed,'Physical Android browser qualification failed');
