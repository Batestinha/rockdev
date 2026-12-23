import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {chromium} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'../../..'),output=process.env.APPROACH_EVIDENCE;
assert(output&&path.isAbsolute(output));await mkdir(output,{recursive:true});
const {productionFixture}=await import(pathToFileURL(root+'/scripts/ui-qualification/production-fixture.mjs'));
const {phoneSector}=await import(pathToFileURL(root+'/scripts/tests/workspace-phone-fixtures.mjs'));
const report={fixtureErrors:[],cases:[]},server=await productionFixture({build:process.env.APPROACH_BUILD??root+'/apps/rockdev-web/dist',report});
let browser;
try{
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY,headless:true,args:['--no-sandbox','--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-dev-shm-usage']});
  for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
    const name=viewport.width<500?'phone':'desktop',context=await browser.newContext({viewport,serviceWorkers:'block'}),page=await context.newPage();
    await context.route('https://browser-fixture.invalid/tiles/**',async route=>route.fulfill({contentType:'image/png',body:await readFile(root+'/scripts/tests/workspace-grid-background.png')}));
    page.setDefaultTimeout(30000);const errors=[];page.on('pageerror',e=>errors.push(e.message));
    const startupReads=[],startupAborts=[];page.on('requestfailed',request=>{const pathname=new URL(request.url()).pathname;
      if(pathname.endsWith('/map-catalog')||pathname.endsWith('/workspace-bootstrap'))startupAborts.push(pathname);});
    page.on('request',request=>{const pathname=new URL(request.url()).pathname;
      if(pathname.endsWith('/map-catalog')||pathname.endsWith('/workspace-bootstrap'))startupReads.push(pathname);});
    await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'pt',theme:'dark'})));
    try{
      await page.goto(server.base+'/?view=map&place='+phoneSector.placeId+'&tab=access&map=-9.09,38.44,14,0',{waitUntil:'networkidle'});
      await page.locator('.rockexplorer-sections button').filter({hasText:/Estacionamento e Aproximação/i}).click();
      const authoring=page.locator('#workspace-context .rockdev-record-authoring');
      if(!await authoring.evaluate(element=>element.open))await authoring.locator(':scope > summary').click();
      await page.getByRole('button',{name:'Abrir aproximações em Percursos',exact:true}).waitFor();
      assert.deepEqual(startupAborts,[],'Startup must not cancel and repeat its catalog or permissions requests');
      await page.getByRole('button',{name:'Abrir aproximações em Percursos',exact:true}).click();
      await page.locator('.shared-approach-panel').waitFor();
      const heading=await page.locator('.explorer-detail-panel:visible .explorer-panel-heading').evaluate(e=>{
        const host=e.getBoundingClientRect(),title=e.querySelector('.explorer-panel-title').getBoundingClientRect(),actions=e.querySelector('.explorer-panel-heading-actions').getBoundingClientRect(),back=e.querySelector('.explorer-panel-back').getBoundingClientRect();
        return {fits:[title,actions,back].every(r=>r.left>=host.left-1&&r.right<=host.right+1),titleWidth:title.width,backBelow:back.top>=Math.max(title.bottom,actions.bottom),overflow:e.scrollWidth>e.clientWidth+2};
      });
      assert(heading.fits&&heading.titleWidth>140&&heading.backBelow&&!heading.overflow,'Panel navigation must fit without covering its title: '+JSON.stringify(heading));
      const panel=page.locator('.shared-approach-panel:visible');
      // A linked parking location appears inside its route, with its own actions.
      await panel.locator('.rockexplorer-access-card--approach .approach-route-parking').first().waitFor();
      const filterToggle=panel.locator('details:has(.approach-filter-grid) > summary');if(await filterToggle.count())await filterToggle.first().click();
      const dimensions=await panel.evaluate(element=>({width:element.clientWidth,scroll:element.scrollWidth,headers:[...element.querySelectorAll('.rockexplorer-access-card--approach > header, .approach-route-parking')].map(head=>{
        const parking=head.matches('.approach-route-parking'),title=parking?head.querySelector(':scope > span'):head.firstElementChild,extra=head.querySelector('[aria-haspopup=menu]'),a=title.getBoundingClientRect(),b=extra?.getBoundingClientRect();
        return {parking,title:title.textContent,width:title.clientWidth,scroll:title.scrollWidth,height:title.clientHeight,scrollHeight:title.scrollHeight,
          overlap:!!b&&a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top};
      }),filters:[...element.querySelectorAll('.approach-filter-grid label')].map(label=>{const a=label.querySelector('span').getBoundingClientRect(),b=label.querySelector('[data-ui=select]').getBoundingClientRect();return {labelAbove:a.bottom<=b.top,width:b.width};})}));
      await writeFile(path.join(output,name+'-layout.json'),JSON.stringify(dimensions,null,2));
      assert(dimensions.headers.some(h=>h.parking&&h.title)&&dimensions.headers.some(h=>!h.parking&&h.title),'Parking and approach titles must both be present');
      assert(dimensions.headers.every(h=>!h.overlap&&h.scroll<=h.width+2&&h.scrollHeight<=h.height+2),'Card titles and actions must not overlap or truncate: '+JSON.stringify(dimensions));
      // Filters exist only when a sector offers more than one approach.
      assert([0,3].includes(dimensions.filters.length));assert(dimensions.filters.every(f=>f.labelAbove&&f.width>100));
      assert(dimensions.scroll<=dimensions.width+2,'Approach panel must fit its host');
      await panel.locator('[id^="access-parking-"]').first().scrollIntoViewIfNeeded();await page.screenshot({path:path.join(output,name+'-parking.png')});
      await panel.getByRole('button',{name:/^(Add|Adicionar)$/}).click();await page.getByRole('menuitem',{name:/^(Draw approach|Desenhar aproximação)$/}).click();
      const editor=page.locator('.workspace-approach-editor:visible');await editor.waitFor();await editor.scrollIntoViewIfNeeded();
      const overflow=await editor.evaluate(e=>[...e.querySelectorAll('[data-ui=card-title],[data-ui=button],[role=radio],*')].filter(n=>n.clientWidth&&n.scrollWidth>n.clientWidth+2&&getComputedStyle(n).clip==="auto"&&getComputedStyle(n).clipPath==="none").map(n=>({tag:n.tagName,ui:n.dataset.ui,text:n.textContent,width:n.clientWidth,scroll:n.scrollWidth})));
      assert.deepEqual(overflow,[],'The real Portuguese drawing controls must fit the side panel');
      await page.screenshot({path:path.join(output,name+'-drawing.png')});assert.deepEqual(errors,[]);report.cases.push({name,passed:true,dimensions,startupReads,startupAborts});
    }catch(error){await page.screenshot({path:path.join(output,name+'-failure.png')});report.cases.push({name,passed:false,error:error.stack,errors});throw error;}
    finally{await context.close();}
  }
}finally{await writeFile(path.join(output,'report.json'),JSON.stringify(report,null,2));await browser?.close();await server.close();}
