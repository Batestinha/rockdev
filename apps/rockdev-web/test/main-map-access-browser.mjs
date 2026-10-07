import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,firefox} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'../../..'),origin='http://127.0.0.1:17849';
const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';
assert(['chromium','firefox'].includes(engine));
const built=await build({absWorkingDir:root,entryPoints:['apps/rockdev-web/test/browser-main-map-access.tsx'],bundle:true,write:false,
  format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outfile:'fixture.js',
  plugins:[{name:'unused-fixture-workers',setup(builder){builder.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-worker'}));
    builder.onLoad({filter:/.*/,namespace:'unused-worker'},()=>({contents:'export default class UnusedWorker {}',loader:'js'}));}}],
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'}});
const assets=new Map(built.outputFiles.map(file=>[path.basename(file.path),file.contents]));
const scratch=await mkdtemp(path.join(tmpdir(),'rockdev-main-map-access-')),reports=[];
console.log(JSON.stringify({scratch,owner:'main-map-access-browser',removal:'finally'}));
try{
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const context=await ({chromium,firefox})[engine].launchPersistentContext(path.join(scratch,String(viewport.width)),{headless:true,viewport,serviceWorkers:'block',
      ...(engine==='chromium'?{executablePath:process.env.CHROMIUM_BINARY??'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{} )});
    try{
      const page=context.pages()[0],errors=[],checks=[];page.on('pageerror',e=>errors.push(e.message));
      await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'})));
      await context.route('**/*',route=>{const u=new URL(route.request().url());
        if(u.origin!==origin)return route.abort();
        if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>'});
        if(assets.has(u.pathname.slice(1)))return route.fulfill({contentType:u.pathname.endsWith('.css')?'text/css':'text/javascript',body:Buffer.from(assets.get(u.pathname.slice(1)))});
        return route.fulfill({status:404,body:'Unmocked request'});
      });
      await page.goto(origin);await page.waitForFunction(()=>window.accessFixture?.map?.loaded());
      const state=()=>page.evaluate(()=>({maps:window.accessFixture.maps,errors:window.accessFixture.errors,point:window.accessFixture.point,
        saved:window.accessFixture.saved,editing:window.accessFixture.editing,parkingClicks:window.accessFixture.parkingClicks,
        pathClicks:window.accessFixture.pathClicks,overlaySector:window.accessFixture.overlaySector}));
      const singleMap=async()=>{assert.equal(await page.locator('canvas.maplibregl-canvas').count(),1);assert.equal(await page.getByRole('dialog').count(),0);
        assert.equal(await page.locator('.approach-map').count(),0);assert.equal((await state()).maps,1);};
      const click=async(dx,dy)=>{const b=await page.locator('canvas.maplibregl-canvas').boundingBox();assert(b);const point={x:b.width/2+dx,y:b.height/2+dy};
        const expected=await page.evaluate(({x,y})=>window.accessFixture.map.unproject([x,y]).toArray(),point);
        await page.locator('canvas.maplibregl-canvas').click({position:point});return expected;};
      await page.waitForFunction(()=>window.accessFixture.map.getLayer('rockdev-access-paths'));
      assert.equal(await page.getByRole('button',{name:'Add named entry',exact:true}).count(),0);
      assert.equal(await page.locator('.approach-parking-marker').count(),1);
      assert.equal(await page.locator('.approach-parking-marker').getAttribute('title'),'North lay-by');
      assert.equal(await page.evaluate(()=>window.accessFixture.map.getPaintProperty('rockdev-access-paths','line-color')[2]),'#f59e0b');
      await page.locator('.approach-parking-marker').click();await page.waitForFunction(()=>window.accessFixture.parkingClicks.length===1);
      assert.deepEqual((await state()).parkingClicks,['parking-a']);
      const clickCoordinate=async coordinate=>{const point=await page.evaluate(value=>window.accessFixture.map.project(value),coordinate);
        await page.locator('canvas.maplibregl-canvas').click({position:{x:point.x,y:point.y}});};
      await clickCoordinate([-9.0895,38.44061]);await page.waitForFunction(()=>window.accessFixture.pathClicks.length===1);
      assert.deepEqual((await state()).pathClicks,[['path-a','path-b']]);checks.push('Saved parking and preferred shared paths render and open the exact alternatives');
      const beforeFit=await page.evaluate(()=>window.accessFixture.map.getZoom());await page.getByRole('button',{name:'Show all access',exact:true}).click();
      await page.waitForFunction(value=>window.accessFixture.map.getZoom()<value,beforeFit);checks.push('Show all access fits parking and complete path geometry only on request');
      await page.getByRole('button',{name:'Open Sector B',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.overlaySector==='sector-b');
      await page.waitForFunction(()=>document.querySelector('.approach-parking-marker')?.getAttribute('title')==='South lay-by');
      assert.equal(await page.locator('.approach-parking-marker').count(),1);checks.push('Rapid Sector switching replaces markers without retaining the previous Sector');
      await page.getByRole('button',{name:'Close selection',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.overlaySector==='sector-none');
      await page.waitForFunction(()=>document.querySelectorAll('.approach-parking-marker').length===0);
      assert.equal(await page.evaluate(()=>window.accessFixture.map.querySourceFeatures('rockdev-access-overlay').length),0);checks.push('Closing selection clears saved access overlays');
      await page.reload();await page.waitForFunction(()=>window.accessFixture?.map?.loaded());await page.waitForFunction(()=>window.accessFixture.map.getLayer('rockdev-access-paths'));
      await page.getByRole('button',{name:'Add parking',exact:true}).click();const parkingPanel=page.getByRole('region',{name:'Place parking',exact:true});
      await parkingPanel.waitFor();await page.waitForFunction(()=>window.accessFixture.editing);await singleMap();assert(await parkingPanel.getByRole('button',{name:'Save',exact:true}).isDisabled());
      const expected=await click(30,-20);await page.waitForFunction(()=>window.accessFixture.point);
      const actual=(await state()).point;assert(Math.abs(actual[0]-expected[0])<1e-8&&Math.abs(actual[1]-expected[1])<1e-8);
      assert(await parkingPanel.getByRole('button',{name:'Save',exact:true}).isEnabled());
      await parkingPanel.getByRole('button',{name:'Cancel',exact:true}).click();await page.waitForFunction(()=>!window.accessFixture.editing);
      assert.equal(await page.locator('[data-approach-vertex]').count(),0);checks.push('Parking placement uses the existing map and cancel removes its handles');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();const panel=page.getByRole('region',{name:'Draw a complete Sector approach',exact:true});
      await panel.waitFor();await singleMap();const initialArrival=await click(30,30);await page.getByRole('button',{name:'Path anchor 2',exact:true}).waitFor();
      await panel.getByRole('button',{name:'Undo',exact:true}).click();assert.equal(await page.getByRole('button',{name:'Path anchor 2',exact:true}).count(),0);
      await panel.getByRole('button',{name:'Redo',exact:true}).click();await page.getByRole('button',{name:'Path anchor 2',exact:true}).press('ArrowRight');
      await panel.getByRole('button',{name:'Commit section',exact:true}).click();
      const vertex=page.getByRole('button',{name:'Free vertex 2: drag or use arrow keys',exact:true});await vertex.waitFor();
      const b=await vertex.boundingBox();assert(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
      await page.mouse.move(b.x+b.width/2+15,b.y+b.height/2+10,{steps:8});await page.mouse.up();
      await panel.getByRole('button',{name:'Save complete path',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.saved.length===1);
      const saved=(await state()).saved[0];assert.deepEqual(saved[0].coordinates[0],[-9.09,38.44]);
      assert.notDeepEqual(saved[0].coordinates.at(-1),initialArrival);assert.equal(saved[0].coordinates.length,2);
      checks.push('Free drawing, undo/redo, keyboard and pointer editing retain the parking start and arbitrary final endpoint');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();await vertex.waitFor();await singleMap();
      await panel.getByRole('button',{name:'Redraw this segment',exact:true}).click();await panel.getByRole('button',{name:'Undo',exact:true}).click();
      await panel.getByRole('button',{name:'Save complete path',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.saved.length===2);
      assert.deepEqual((await state()).saved[1],saved);checks.push('Existing path reopens and redraw/undo preserves saved geometry');
      await singleMap();assert.deepEqual(errors,[]);assert.deepEqual((await state()).errors,[]);
      reports.push({viewport,checks});
    }catch(error){
      const page=context.pages()[0];console.error(JSON.stringify({failure:String(error),body:await page.locator('body').innerText(),
        state:await page.evaluate(()=>({maps:window.accessFixture?.maps,errors:window.accessFixture?.errors,editing:window.accessFixture?.editing,
          point:window.accessFixture?.point,loaded:window.accessFixture?.map?.loaded(),style:window.accessFixture?.map?.isStyleLoaded(),
          canvas:window.accessFixture?.map?.getCanvas()?.getBoundingClientRect().toJSON()}))}));throw error;
    }finally{await context.close();}
  }
  console.log(JSON.stringify({passed:true,engine,reports}));
}finally{await rm(scratch,{recursive:true,force:true});}
