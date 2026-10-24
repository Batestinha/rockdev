import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
const repository=path.resolve(import.meta.dirname,'../../..'),directory=await mkdtemp(path.join(tmpdir(),'rockdev-reference-ui-'));
console.log(JSON.stringify({ownedDirectory:directory,removalCondition:'runner finally'}));
let browser,server;
try{
 await build({absWorkingDir:repository,entryPoints:['apps/rockdev-web/test/browser-problem-references.tsx'],bundle:true,external:['/map-assets/*'],format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outfile:path.join(directory,'bundle.js'),define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'}});
 server=createServer(async(req,res)=>{if(req.url?.startsWith('/map-assets/fonts/')){res.setHeader('content-type','font/woff2');res.end(await readFile(path.join(repository,'apps/rockdev-web/public',req.url)));return;}if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('content-type',req.url.endsWith('css')?'text/css':'text/javascript');res.end(await readFile(path.join(directory,req.url)));return;}res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>');});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_BINARY,args:['--no-sandbox']});
 for(const mobile of [false,true]){
  const page=await browser.newPage({viewport:mobile?{width:360,height:780}:{width:1280,height:800},isMobile:mobile,hasTouch:mobile}),errors=[];
  page.on('pageerror',error=>{errors.push(String(error));console.error(error);});await page.goto('http://127.0.0.1:'+server.address().port);
  const input=page.getByLabel('Description');await input.fill('Start as @');
  await page.getByRole('listbox',{name:'Problems on this boulder'}).waitFor();
  if(mobile)await page.getByRole('option',{name:'1. Problem 1',exact:true}).tap();else await input.press('Enter');
  await page.waitForFunction(()=>document.querySelector('[data-canonical]').textContent==='Start as [[problem:10000000-0000-4000-8000-000000000001]] ');
  assert.equal(await input.inputValue(),'Start as @Problem 1 ');
  await page.getByRole('button',{name:'Move line across its neighbour'}).click();
  assert.equal(await input.inputValue(),'Start as @Problem 2 ');assert.equal(await page.locator('[data-rendered]').innerText(),'Start as @Problem 2');
  await input.press('End');await input.pressSequentially('then @North');
  await page.getByRole('option',{name:'1. North arête',exact:true}).waitFor();
  const layout=await page.getByRole('listbox').evaluate(e=>{const a=e.getBoundingClientRect(),b=document.querySelector('textarea').getBoundingClientRect();return {below:a.top>=b.bottom,scroll:document.documentElement.scrollWidth,width:innerWidth};});
  assert(layout.below&&layout.scroll<=layout.width,JSON.stringify(layout));
  await input.press('Enter');assert((await page.locator('[data-canonical]').innerText()).includes('[[problem:10000000-0000-4000-8000-000000000002]]'));
  await input.pressSequentially(' @');await page.getByRole('listbox').waitFor();await input.press('Escape');await page.getByRole('listbox').waitFor({state:'hidden'});
  if(process.env.APPROACH_EVIDENCE){await mkdir(process.env.APPROACH_EVIDENCE,{recursive:true});await page.screenshot({path:path.join(process.env.APPROACH_EVIDENCE,mobile?'phone.png':'desktop.png')});}
  assert.deepEqual(errors,[]);await page.close();
 }
 console.log('Description references passed keyboard/touch insertion, stable renumbering, dismissal and narrow-panel layout.');
}finally{await browser?.close();if(server)await new Promise(r=>server.close(r));await rm(directory,{recursive:true,force:true});}
