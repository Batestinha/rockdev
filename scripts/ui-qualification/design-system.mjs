import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import * as playwright from 'playwright-core';
import {buildAccessBrowserFixture} from '../../apps/rockdev-web/test/build-access-browser-fixture.mjs';
const output=resolve(process.argv[2]??'');assert(process.argv[2]);await mkdir(output,{recursive:true});
const assets=await buildAccessBrowserFixture(process.cwd(),'apps/rockdev-web/test/browser-design-system.tsx');
for(const name of ['NotoSans-UI-Regular.woff2','NotoSans-UI-Italic.woff2'])assets.set('map-assets/fonts/'+name,await readFile('apps/rockdev-web/public/map-assets/fonts/'+name));
const axe=await readFile(process.env.AXE_CORE_PATH,'utf8'),reports=[];
for(const engine of (process.env.UI_QUAL_ENGINES??'chromium,firefox,webkit').split(',')){
  const browser=await playwright[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0)});
  try{for(const width of [1440,390,320])for(const theme of ['light','dark']){
    const context=await browser.newContext({viewport:{width,height:900},hasTouch:width<600});
    const page=await context.newPage(),errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.route('**/*',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="en"><head><title>RockDev design system</title><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'});
      const bytes=assets.get(path.slice(1));return bytes?route.fulfill({contentType:path.endsWith('.css')?'text/css':path.endsWith('.woff2')?'font/woff2':'text/javascript',body:Buffer.from(bytes)}):route.abort();
    });
    try{
      await page.goto('https://rockdev-design-system.test/?theme='+theme);await page.getByRole('textbox',{name:'Name',exact:true}).fill('Retained gallery draft');
      await page.getByRole('button',{name:'Technical details',exact:true}).click();await page.getByRole('button',{name:'Edit',exact:true}).click();
      assert.equal(await page.getByRole('textbox',{name:'Name',exact:true}).inputValue(),'Retained gallery draft','Section navigation must retain the mounted editor');
      await page.getByRole('button',{name:'Save',exact:true}).click();assert.equal(await page.getByText('Saved on this device',{exact:true}).count(),2);
      await page.addScriptTag({content:axe});const violations=await page.evaluate(async()=> (await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa','wcag22aa']}})).violations);
      assert.deepEqual(violations,[]);assert.deepEqual(errors,[]);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
      await page.screenshot({path:join(output,`${engine}-${width}-${theme}.png`),fullPage:true});
      reports.push({engine,width,theme,passed:true,checks:['draft-retained','save-feedback','accessibility','reflow','page-errors']});
    }catch(error){reports.push({engine,width,theme,passed:false,error:String(error)});await page.screenshot({path:join(output,`${engine}-${width}-${theme}-failure.png`)});}
    finally{await context.close();}
  }}finally{await browser.close();}
}
await writeFile(join(output,'summary.json'),JSON.stringify({passed:reports.every(report=>report.passed),reports},null,2)+'\n');
assert(reports.every(report=>report.passed),'Design system qualification failed');
