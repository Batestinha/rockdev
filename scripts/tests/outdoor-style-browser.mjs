import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {browserLaunchOptions} from './browser-rendering-profile.mjs';
const [name='chromium',output]=process.argv.slice(2);
assert(['chromium','firefox'].includes(name));assert(output&&resolve(output)===output);
await mkdir(output,{recursive:false,mode:0o700});
const browser=await {chromium,firefox}[name].launch(browserLaunchOptions(name,{software:true}));
const results=[],errors=[];
try{
  const context=await browser.newContext({viewport:{width:1365,height:900},serviceWorkers:'block'}),page=await context.newPage();
  page.on('pageerror',error=>errors.push(String(error)));
  await page.goto('http://127.0.0.1:5188',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>document.title.startsWith('READY'),undefined,{timeout:120000});
  await page.addStyleTag({content:'#result{display:none}'});
  const regions=[['arrabida',[-9.04,38.47]],['sintra',[-9.39,38.78]],['lisbon',[-9.14,38.715]],['estrela',[-7.612,40.322]],
    ['madeira',[-16.909,32.650]],['azores',[-25.67,37.742]]];
  for(const [region,center] of regions)for(const zoom of [11,15])for(const aerial of [false,true]){
    const result=await page.evaluate(({center,zoom,aerial})=>window.outdoor.pose(center,zoom,aerial),{center,zoom,aerial});
    results.push({region,...result});
    await page.screenshot({path:join(output,`${region}-${zoom}-${aerial?'aerial':'vector'}.png`)});
    await writeFile(join(output,'results.json'),JSON.stringify({browser:name,results,errors},null,2)+'\n');
    assert.deepEqual(result.errors,[],region+' tile/style errors');
    assert(Object.entries(result.counts).some(([layer,count])=>layer.startsWith('rockdev-outdoor:')&&count>0),region+' must render outdoor detail');
    assert(Math.abs(result.camera.zoom-zoom)<.01);
  }
  const plain=await page.evaluate(()=>window.outdoor.pose([-9.04,38.47],15,false,true,[]));
  assert(!Object.keys(plain.counts).some(layer=>layer.includes(':contours')||layer.includes(':texture-')||layer.includes('hillshade')||layer.endsWith(':pois')));
  assert.deepEqual(errors,[]);results.push({plainAndEmptyCategories:plain});
  await writeFile(join(output,'results.json'),JSON.stringify({browser:name,passed:true,results,errors},null,2)+'\n');
  console.log(JSON.stringify({browser:name,passed:true,views:results.length,output}));
}finally{await browser.close();}
