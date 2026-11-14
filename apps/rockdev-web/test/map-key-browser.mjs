import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createServer} from 'vite';
import {chromium} from 'playwright-core';
const root=fileURLToPath(new URL('./fixtures/legend/',import.meta.url));
const server=await createServer({root,configFile:false,...(process.env.VITE_CACHE_DIR?{cacheDir:process.env.VITE_CACHE_DIR}:{}),esbuild:{jsx:'automatic'},server:{host:'127.0.0.1',port:0,fs:{allow:[fileURLToPath(new URL('../../../..',import.meta.url))]}}});
let browser;
try{
  await server.listen();browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  if(process.env.LEGEND_SCREENSHOTS)await mkdir(process.env.LEGEND_SCREENSHOTS,{recursive:true});
  for(const language of ['en','pt'])for(const width of [1440,390])for(const theme of ['light','dark']){
    const page=await browser.newPage({viewport:{width,height:1000}}),errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    await page.goto(`${server.resolvedUrls.local[0]}?language=${language}&theme=${theme}`);
    await page.evaluate(()=>{const button=document.createElement('button');button.textContent='Outside legend';button.id='fixture-outside';Object.assign(button.style,{position:'fixed',bottom:'0',left:'0',zIndex:'3000'});document.body.append(button);});
    const cliff=page.locator('[data-legend-kind="CLIFF"]');
    await cliff.waitFor();
    assert.equal(await page.getByText('Potential',{exact:true}).count(),0);
    assert.equal(await page.locator('[data-lifecycle="POTENTIAL_UNVISITED"]').count(),0);
    for(const artwork of ['CLIFF','SPORT_ROUTE','TRAD_ROUTE','MIXED_ROUTE'])assert(await cliff.locator(`[data-artwork="${artwork}"]`).isVisible(),`${language}/${width}: ${artwork} must be visible in the actual legend`);
    for(const label of language==='pt'?['Falésia','Escalada desportiva','Clássica','Misto']:['Cliff','Sport climbing','Traditional','Mixed'])assert(await cliff.getByText(label,{exact:true}).isVisible(),`${language}/${width}: ${label}`);
    await page.getByText(language==='pt'?'Falésia · LiDAR':'Cliff · LiDAR',{exact:true}).waitFor();
    if(language==='pt')assert(!(await page.locator('body').innerText()).includes('Cliff'));
    const toggle=cliff.getByRole('switch');await toggle.click();assert.equal(await toggle.getAttribute('aria-checked'),'false');
    assert(await cliff.locator('[data-artwork="SPORT_ROUTE"]').isVisible());assert(await cliff.locator('[data-artwork="TRAD_ROUTE"]').isVisible());
    await toggle.click();
    assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${language}/${width}: legend must fit the viewport`);
    for(const family of ['search-areas','opportunities']){
      const section=page.locator(`[data-legend-section="${family}"]`),row=section.locator('.map-tool-toggle').filter({has:page.locator('[data-busted="true"]')});
      assert.equal(await row.locator('[data-busted-strike]').count(),2);
      const bustedToggle=row.getByRole('switch');await bustedToggle.click();assert.equal(await bustedToggle.getAttribute('aria-checked'),'true');
      assert(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+2),'Busted controls must fit the legend');
    }
    // Help is portaled, dismissible and does not change section or filter state.
    const places=page.locator('[data-legend-section="places"]'),help=places.locator(':scope > summary .legend-help');
    assert.equal(await page.getByRole('tooltip').count(),0);
    const switches=await places.getByRole('switch').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-checked')));
    await help.focus();await page.getByRole('tooltip').waitFor({state:'visible'});
    assert(await page.getByRole('tooltip').innerText());
    await page.keyboard.press('Escape');await page.getByRole('tooltip').waitFor({state:'hidden'});
    await help.click();await page.getByRole('tooltip').waitFor({state:'visible'});
    assert.equal(await places.getAttribute('open'),'');
    assert.deepEqual(await places.getByRole('switch').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('aria-checked'))),switches);
    const box=await page.getByRole('tooltip').boundingBox();assert(box&&box.x>=0&&box.x+box.width<=width+1,'Help must fit the viewport');
    await page.locator('#fixture-outside').click();await page.getByRole('tooltip').waitFor({state:'hidden'});
    const search=page.locator('[data-legend-section="search-areas"] > summary .legend-help');
    await search.click();const explanation=await page.getByRole('tooltip').innerText();
    assert(explanation.includes(language==='pt'?'proveniência':'provenance'));assert(!explanation.includes('ranking'));
    await page.keyboard.press('Escape');await page.mouse.move(1,1);
    assert(!(await page.locator('#root').innerText()).includes('Climbing gyms, natural climbing'));
    if(process.env.LEGEND_SCREENSHOTS)await page.locator('#root').screenshot({path:`${process.env.LEGEND_SCREENSHOTS}/legend-${language}-${width}-${theme}.png`});
    assert.deepEqual(errors,[]);await page.close();
  }
  // Real touch input must open and dismiss help without toggling the section.
  const touch=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await touch.goto(server.resolvedUrls.local[0]);await touch.evaluate(()=>{const button=document.createElement('button');button.textContent='Outside legend';button.id='fixture-outside';Object.assign(button.style,{position:'fixed',bottom:'0',left:'0',zIndex:'3000'});document.body.append(button);});const help=touch.locator('[data-legend-section="places"] > summary .legend-help');
  await help.tap();await touch.getByRole('tooltip').waitFor({state:'visible'});
  await touch.locator('#fixture-outside').tap();await touch.getByRole('tooltip').waitFor({state:'hidden'});
  await help.tap();await touch.getByRole('tooltip').waitFor({state:'visible'});await help.tap();await touch.getByRole('tooltip').waitFor({state:'hidden'});
  await touch.close();
  console.log('Complete Rockdev legend passed in English and Portuguese, light and dark themes, at desktop and phone widths: cliff, Sport, Traditional/Clássica, LiDAR label and working cliff toggle.');
}finally{await browser?.close();await server.close();}
