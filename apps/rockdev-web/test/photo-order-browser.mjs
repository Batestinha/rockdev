import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const repository=path.resolve(import.meta.dirname,'../../..'),directory=await mkdtemp(path.join(tmpdir(),'rockdev-photo-order-ui-'));
console.log(JSON.stringify({ownedDirectory:directory,removalCondition:'runner finally'}));
let browser,server;
try{
 await build({absWorkingDir:repository,entryPoints:['apps/rockdev-web/test/browser-photo-order.tsx'],bundle:true,external:['/map-assets/*'],format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outfile:path.join(directory,'bundle.js'),define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'}});
 server=createServer(async(req,res)=>{if(req.url?.startsWith('/map-assets/fonts/')){res.setHeader('content-type','font/woff2');res.end(await readFile(path.join(repository,'apps/rockdev-web/public',req.url)));return;}if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('content-type',req.url.endsWith('css')?'text/css':'text/javascript');res.end(await readFile(path.join(directory,req.url)));return;}res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>');});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BINARY,args:['--no-sandbox']});
 for(const mobile of [false,true]){
  const page=await browser.newPage({viewport:mobile?{width:360,height:780}:{width:1280,height:800},isMobile:mobile,hasTouch:mobile}),errors=[];
  page.on('pageerror',error=>{errors.push(String(error));console.error(error);});await page.goto('http://127.0.0.1:'+server.address().port);
  await page.getByRole('button',{name:'Reorder photos',exact:true}).click();
  await page.getByRole('button',{name:'Move photo 3 earlier'}).click();
  await page.getByRole('button',{name:'Save order',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-order]').textContent==='1,3,2');
  await page.getByRole('button',{name:'Reorder photos',exact:true}).click();
  if(!mobile){const rows=page.getByRole('list',{name:'Boulder photos'}).getByRole('listitem');await rows.nth(2).dragTo(rows.nth(0));}
  else await page.getByRole('button',{name:'Move photo 2 earlier'}).tap();
  await page.getByRole('button',{name:'Save order',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-changes]').textContent==='2');
  await page.getByRole('button',{name:'Simulate concurrent change'}).click();
  await page.getByRole('button',{name:'Reorder photos',exact:true}).click();
  await page.getByRole('button',{name:'Move photo 2 earlier'}).click();
  await page.getByRole('button',{name:'Save order',exact:true}).click();
  await page.getByRole('alert').waitFor();await page.getByRole('button',{name:'Reload order'}).click();
  await page.getByRole('button',{name:'Move photo 2 earlier'}).click();
  await page.getByRole('button',{name:'Save order',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('[data-changes]').textContent==='3');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  assert.deepEqual(errors,[]);await page.close();
 }
 console.log('Photo reorder passed mouse dragging, touch arrows, saving, reload and conflict recovery.');
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});}
