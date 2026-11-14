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
    const cliff=page.locator('[data-legend-kind="CLIFF"]');
    await cliff.waitFor();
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
    if(process.env.LEGEND_SCREENSHOTS)await page.locator('#root').screenshot({path:`${process.env.LEGEND_SCREENSHOTS}/legend-${language}-${width}-${theme}.png`});
    assert.deepEqual(errors,[]);await page.close();
  }
  console.log('Complete Rockdev legend passed in English and Portuguese, light and dark themes, at desktop and phone widths: cliff, Sport, Traditional/Clássica, LiDAR label and working cliff toggle.');
}finally{await browser?.close();await server.close();}
