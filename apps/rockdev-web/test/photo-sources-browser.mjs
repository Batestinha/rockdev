import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';

const repository=path.resolve(import.meta.dirname,'../../..');
const directory=await mkdtemp(path.join(tmpdir(),'rockdev-photo-sources-'));
console.log(JSON.stringify({ownedDirectory:directory,removalCondition:'runner finally'}));
let browser,server;
try{
  await build({absWorkingDir:repository,entryPoints:['apps/rockdev-web/test/browser-photo-sources.tsx'],
    bundle:true,format:'esm',platform:'browser',jsx:'automatic',target:'es2022',
    outfile:path.join(directory,'bundle.js'),define:{'process.env.NODE_ENV':'"production"'}});
  server=createServer(async(req,res)=>{
    if(req.url==='/bundle.js'||req.url==='/bundle.css'){
      res.writeHead(200,{'content-type':req.url.endsWith('.css')?'text/css':'text/javascript'});
      res.end(await readFile(path.join(directory,req.url)));return;
    }
    res.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>');
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  browser=await chromium.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),...(process.env.CHROMIUM_BINARY?{executablePath:process.env.CHROMIUM_BINARY}:{}),args:['--no-sandbox']});
  for(const mobile of [false,true]){
    const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1280,height:800},isMobile:mobile,hasTouch:mobile});
    const page=await context.newPage(),errors=[];
    page.on('pageerror',error=>errors.push(String(error)));
    await page.goto('http://127.0.0.1:'+server.address().port);
    const activate=locator=>mobile?locator.tap():locator.click();
    const propose=page.getByRole('button',{name:'Add',exact:true});
    const coordinates=page.getByRole('menuitem',{name:'Add boulder',exact:true});
    const photo=page.getByRole('menuitem',{name:'Mark scouting area',exact:true});
    const methods=()=>page.evaluate(()=>window.photoSources.methods);
    await activate(propose);await coordinates.waitFor();
    assert.deepEqual(await methods(),[],'Opening the menu must not start a task');
    const menu=await page.locator('.proposal-method-menu:visible').boundingBox(),viewport=page.viewportSize();
    assert.ok(menu.x>=0&&menu.y>=0&&menu.x+menu.width<=viewport.width&&menu.y+menu.height<=viewport.height);
    if(mobile){
      assert.ok(menu.y+menu.height<=(await propose.boundingBox()).y+1,'Mobile menu opens above its floating button');
      for(const item of [coordinates,photo])assert.ok((await item.boundingBox()).height>=48);
    }
    await page.keyboard.press('Escape');await coordinates.waitFor({state:'hidden'});
    assert.equal(await propose.evaluate(element=>element===document.activeElement),true);
    await activate(propose);await activate(propose);await coordinates.waitFor({state:'hidden'});
    await activate(propose);await activate(page.getByLabel('Hold selection'));await coordinates.waitFor({state:'hidden'});
    await page.getByLabel('Hold selection').uncheck();
    assert.deepEqual(await methods(),[],'Dismissing the menu must not start a task');
    await activate(propose);await activate(coordinates);await coordinates.waitFor({state:'hidden'});
    await activate(propose);await activate(photo);await photo.waitFor({state:'hidden'});
    assert.deepEqual(await methods(),['BOULDER','SEARCH_AREA']);
    await page.getByLabel('Disable selection').check();
    await activate(page.getByRole('button',{name:'Add boulder',exact:true}));assert.deepEqual(await methods(),['BOULDER','SEARCH_AREA','BOULDER'],'A single permitted intent starts directly');
    await page.getByLabel('Disable selection').uncheck();
    const multiple=page.getByRole('region',{name:'Attach photos',exact:true});
    const single=page.getByRole('region',{name:'Replacement photo selection',exact:true});
    await multiple.waitFor();
    const bytes=[255,216,69,120,105,102,0,0,42,255,217]; // Acquisition must preserve even opaque EXIF bytes.
    const file={name:'original.jpg',mimeType:'image/jpeg',buffer:Buffer.from(bytes)};
    const records=()=>page.evaluate(()=>window.photoSources.received);
    const drop=async(target,names)=>target.evaluate((element,{names,bytes})=>{
      const dataTransfer=new DataTransfer();
      for(const name of names)dataTransfer.items.add(new File([new Uint8Array(bytes)],name,{type:'image/jpeg'}));
      element.dispatchEvent(new DragEvent('dragenter',{bubbles:true,cancelable:true,dataTransfer}));
      element.dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer}));
    },{names,bytes});
    const choose=multiple.getByRole('button',{name:mobile?'Choose photos':'Browse photos',exact:true});
    assert.equal(await multiple.getByRole('button',{name:'Take photo',exact:true}).isVisible(),mobile);
    const library=multiple.locator('input[type=file]:not([capture])'),camera=multiple.locator('input[capture]');
    assert.equal(await library.getAttribute('capture'),null);
    assert.equal(await library.getAttribute('multiple'),'');
    assert.equal(await camera.getAttribute('capture'),'environment');
    assert.equal(await camera.getAttribute('multiple'),null);
    for(let i=0;i<2;i++){
      const chooser=page.waitForEvent('filechooser');await activate(choose);await(await chooser).setFiles(file);
      await page.waitForFunction(n=>window.photoSources.received.length===n,i+1);
      assert.equal(await library.inputValue(),'','Reset allows selecting the same file again');
    }
    await library.setInputFiles([]);assert.equal((await records()).length,2,'Cancel does not mutate the draft');
    if(mobile){
      const chooser=page.waitForEvent('filechooser');await activate(multiple.getByRole('button',{name:'Take photo',exact:true}));
      assert.equal(await(await chooser).element().getAttribute('capture'),'environment');
      await(await chooser).setFiles(file);await page.waitForFunction(()=>window.photoSources.received.length===3);
      const bounds=await choose.boundingBox();assert.ok(bounds.height>=48);
    }
    let count=(await records()).length;
    await drop(multiple,['one.jpg','two.jpg']);await page.waitForFunction(n=>window.photoSources.received.length===n,++count);
    assert.deepEqual((await records()).at(-1).map(f=>f.name),['one.jpg','two.jpg']);
    await drop(single,['one.jpg','two.jpg']);await single.getByText('Choose only one photo for this action.').waitFor();
    assert.equal((await records()).length,count,'A replacement must reject a multi-file drop');
    await drop(single,['replacement.jpg']);await page.waitForFunction(n=>window.photoSources.received.length===n,++count);
    await page.getByLabel('Disable selection').check();await drop(multiple,['blocked.jpg']);
    assert.equal((await records()).length,count);assert.equal(await choose.isDisabled(),true);
    await page.getByLabel('Disable selection').uncheck();await page.getByLabel('Hold selection').check();
    await drop(single,['in-progress.jpg']);await page.waitForFunction(n=>window.photoSources.received.length===n,++count);
    assert.equal(await single.getAttribute('aria-disabled'),'true');await drop(single,['blocked-during-save.jpg']);
    assert.equal((await records()).length,count);await page.evaluate(()=>window.photoSources.release());
    await page.waitForFunction(()=>document.querySelector('[aria-label="Replacement photo selection"]').getAttribute('aria-disabled')==='false');
    for(const batch of await records())for(const original of batch)assert.deepEqual(original.bytes,bytes);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.evaluate(()=>window.photoSources.language('pt'));
    await page.getByRole('button',{name:mobile?'Escolher fotografias':'Procurar fotografias',exact:true}).first().waitFor();
    if(mobile)await page.getByRole('button',{name:'Tirar fotografia',exact:true}).first().waitFor();
    await activate(page.getByRole('button',{name:'Propor',exact:true}));
    await page.getByRole('menuitem',{name:'A partir de coordenadas',exact:true}).waitFor();
    await page.keyboard.press('Escape');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({mobile,proposalMenuSelectionAndDismissal:true,libraryAndCaptureInputs:true,multipleAndSingleDrops:true,disabledAndBusy:true,originalBytes:true,portuguese:true}));
    await context.close();
  }
}finally{await browser?.close();if(server)await new Promise(resolve=>server.close(resolve));await rm(directory,{recursive:true,force:true});}
