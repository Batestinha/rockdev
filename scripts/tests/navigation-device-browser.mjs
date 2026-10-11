// Runs the real browser worker and OPFS storage against the isolated device app.
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import {browserLaunchOptions} from './browser-rendering-profile.mjs';

const [name='chromium',output]=process.argv.slice(2);
assert(['chromium','firefox'].includes(name));
assert(output&&output===resolve(output),'Pass an absolute evidence output file');
const profile=await mkdtemp(join(tmpdir(),'rockdev-navigation-'+name+'-'));
console.log(JSON.stringify({ownedProfile:profile,removalCondition:'runner finally'}));
const base=process.env.ROCKDEV_NAVIGATION_TEST_URL??'http://127.0.0.1:5177';
const options=browserLaunchOptions(name,{software:true});
const results=[],errors=[];let context;
try{
  for(const mode of ['offline-install','offline-restart']){
    context=await {chromium,firefox}[name].launchPersistentContext(profile,options);
    if(mode==='offline-restart')await context.setOffline(true);
    const page=await context.newPage();
    page.on('pageerror',error=>errors.push(String(error)));
    page.on('console',message=>{if(['error','info'].includes(message.type()))console.log('browser:',message.text());});
    await page.goto(base+'/?device=desktop-'+name+'&mode='+mode,{waitUntil:'domcontentloaded',timeout:300000});
    await page.waitForFunction(()=>/^(PASSED|FAILED)/.test(document.title),undefined,{timeout:900000}).catch(async error=>{
      await writeFile(output,JSON.stringify({results,errors,partial:await page.locator('#result').innerText()},null,2)+'\n');throw error;
    });
    const result=JSON.parse(await page.locator('#result').innerText());
    results.push({...result,networkDisabled:mode==='offline-restart',coldBrowser:true});
    await writeFile(output,JSON.stringify({results,errors},null,2)+'\n');
    console.log(JSON.stringify(results.at(-1)));assert.equal(result.passed,true);
    await context.close();context=undefined;
  }
  assert.deepEqual(errors,[]);
}finally{await context?.close();await rm(profile,{recursive:true,force:true});}
