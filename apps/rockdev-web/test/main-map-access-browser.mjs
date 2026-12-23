import assert from 'node:assert/strict';
import {PREFERRED_APPROACH_COLOR} from '@topomare/rockexplorer/map/access-presentation';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {chromium,firefox,webkit} from 'playwright-core';

const root=path.resolve(import.meta.dirname,'../../..'),origin='http://127.0.0.1:17849';
const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';
assert(['chromium','firefox','webkit'].includes(engine));
const assetsDirectory=process.env.ROCKDEV_ACCESS_FIXTURE_ASSETS;
if(assetsDirectory)assert.equal(path.resolve(assetsDirectory),assetsDirectory);
const assets=assetsDirectory?new Map(await Promise.all(['fixture.js','fixture.css','approach-network-worker.ts'].map(async name=>
  [name,await readFile(path.join(assetsDirectory,name))]))):
  await (await import('./build-access-browser-fixture.mjs')).buildAccessBrowserFixture(root);
const scratch=await mkdtemp(path.join(tmpdir(),'rockdev-main-map-access-')),reports=[];
console.log(JSON.stringify({scratch,owner:'main-map-access-browser',removal:'finally'}));
let browser;
try{
  browser=await ({chromium,firefox,webkit})[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',
    ...(engine==='chromium'?{...(process.env.ROCKDEV_BROWSER_BUNDLED==='1'?{}:
      {executablePath:process.env.CHROMIUM_BINARY??'/usr/bin/chromium-browser'}),args:['--no-sandbox','--disable-dev-shm-usage']}:{} )});
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const context=await browser.newContext({viewport,serviceWorkers:'block'});
    const errors=[],checks=[];
    try{
      const page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));
      await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'})));
      await context.route('**/*',route=>{const u=new URL(route.request().url());
        if(u.origin!==origin)return route.abort();
        if(u.protocol==='blob:')return route.continue(); // Local MapLibre worker in WebKit.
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
      const idleUpdates=await page.evaluate(async()=>{
        const map=window.accessFixture.map,updates=[],originals=[];
        for(const id of ['rockdev-thematic','rockdev-priority-selection','rockdev-priority-rule-preview','rockdev-scanning-plan']){
          const source=map.getSource(id),original=source.setData;originals.push(()=>{source.setData=original;});
          source.setData=function(...args){updates.push(id);return original.apply(this,args);};
        }
        try{
          // The shell may refresh activity or other data without changing any
          // map content. Such renders must not start new worker tile builds.
          for(let i=0;i<5;i++){window.accessFixture.refresh();await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));}
          return updates;
        }finally{originals.forEach(restore=>restore());}
      });
      assert.deepEqual(idleUpdates,[],'Unrelated UI updates must not rebuild unchanged overlay tiles');
      checks.push('Unrelated UI refreshes leave inactive tool sources and thematic tiles untouched');
      assert.equal(await page.getByRole('button',{name:'Add named entry',exact:true}).count(),0);
      assert.equal(await page.locator('.rockexplorer-parking-marker').count(),1);
      assert.equal(await page.locator('.rockexplorer-parking-marker').getAttribute('title'),'North lay-by');
      const colors=await page.evaluate(()=>window.accessFixture.map.getPaintProperty('rockdev-access-paths','line-color'));
      assert.equal(colors[0],'case');
      const preferred=colors.findIndex(condition=>JSON.stringify(condition)===JSON.stringify(['boolean',['get','preferred'],false]));
      assert(preferred>0,'Expected a preferred approach color condition');
      assert.equal(colors[preferred+1],PREFERRED_APPROACH_COLOR);
      await page.locator('.rockexplorer-parking-marker').click();await page.waitForFunction(()=>window.accessFixture.parkingClicks.length===1);
      assert.deepEqual((await state()).parkingClicks,['parking-a']);
      const clickCoordinate=async coordinate=>{const point=await page.evaluate(value=>window.accessFixture.map.project(value),coordinate);
        await page.locator('canvas.maplibregl-canvas').click({position:{x:point.x,y:point.y}});};
      await clickCoordinate([-9.0895,38.44061]);await page.waitForFunction(()=>window.accessFixture.pathClicks.length===1);
      assert.deepEqual((await state()).pathClicks,[['path-a','path-b']]);checks.push('Saved parking and preferred shared paths render and open the exact alternatives');
      const beforeFit=await page.evaluate(()=>window.accessFixture.map.getZoom());await page.getByRole('button',{name:'Show all access',exact:true}).click();
      await page.waitForFunction(value=>window.accessFixture.map.getZoom()<value,beforeFit);checks.push('Show all access fits parking and complete path geometry only on request');
      // This fixture inserts visible-place labels as fitBounds changes zoom.
      // Wait for that camera move to finish before targeting the moving controls.
      await page.waitForFunction(()=>!window.accessFixture.map.isMoving()&&window.accessFixture.map.loaded());
      await page.getByRole('button',{name:'Open Sector B',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.overlaySector==='sector-b');
      await page.waitForFunction(()=>document.querySelector('.rockexplorer-parking-marker')?.getAttribute('title')==='South lay-by');
      assert.equal(await page.locator('.rockexplorer-parking-marker').count(),3);
      assert.equal(await page.locator('.rockexplorer-parking-marker[title="North lay-by"]').count(),0);checks.push('Rapid Sector switching replaces markers without retaining the previous Sector');
      const markerDrift=()=>page.evaluate(()=>{const map=window.accessFixture.map,coordinates={'South lay-by':[-9.0802,38.432],'East lay-by':[-9.0751,38.4335],'Quarry lay-by':[-9.0846,38.4291]};
        const canvas=map.getCanvas().getBoundingClientRect();
        return [...document.querySelectorAll('.rockexplorer-parking-marker')].map(marker=>{const box=marker.getBoundingClientRect(),point=map.project(coordinates[marker.title]);
          return Math.hypot(box.x+box.width/2-canvas.x-point.x,box.bottom-canvas.y-point.y);});});
      for(const zoomChange of [0,-2]){
        if(zoomChange){await page.evaluate(change=>window.accessFixture.map.jumpTo({zoom:window.accessFixture.map.getZoom()+change}),zoomChange);
          await page.waitForFunction(()=>!window.accessFixture.map.isMoving());}
        for(const drift of await markerDrift())assert(drift<2,`parking marker is ${drift.toFixed(1)}px from its coordinate`);
      }
      checks.push('Every parking marker stays on its coordinate at different zoom levels');
      await page.getByRole('button',{name:'Close selection',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.overlaySector==='sector-none');
      await page.waitForFunction(()=>document.querySelectorAll('.rockexplorer-parking-marker').length===0);
      await page.waitForFunction(()=>window.accessFixture.map.querySourceFeatures('rockdev-access-overlay').length===0);
      checks.push('Closing selection clears saved access overlays');
      await page.reload();await page.waitForFunction(()=>window.accessFixture?.map?.loaded());await page.waitForFunction(()=>window.accessFixture.map.getLayer('rockdev-access-paths'));
      await page.getByRole('button',{name:'Add parking',exact:true}).click();const parkingPanel=page.getByRole('region',{name:'Place parking',exact:true});
      await parkingPanel.waitFor();await page.waitForFunction(()=>window.accessFixture.editing);await singleMap();assert(await parkingPanel.getByRole('button',{name:'Save',exact:true}).isDisabled());
      const expected=await click(30,-20);await page.waitForFunction(()=>window.accessFixture.point);
      const actual=(await state()).point;assert(Math.abs(actual[0]-expected[0])<1e-8&&Math.abs(actual[1]-expected[1])<1e-8);
      assert(await parkingPanel.getByRole('button',{name:'Save',exact:true}).isEnabled());
      await parkingPanel.getByRole('button',{name:'Cancel',exact:true}).click();await page.waitForFunction(()=>!window.accessFixture.editing);
      assert.equal(await page.locator('[data-approach-vertex]').count(),0);checks.push('Parking placement uses the existing map and cancel removes its handles');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();const panel=page.getByRole('region',{name:'Draw a complete Sector approach',exact:true});
      await panel.waitFor();await singleMap();await panel.getByText('Draw points',{exact:true}).click();
      const initialArrival=await click(30,30);await page.getByRole('button',{name:'Path point 2',exact:true}).waitFor();
      const drawingBeforeZoom=await page.evaluate(()=>window.accessFixture.history);
      for(const zoom of [18,16,17]){
        await page.evaluate(zoom=>window.accessFixture.map.jumpTo({zoom}),zoom);
        await page.waitForFunction(zoom=>window.accessFixture.visibleChildren===Math.floor(zoom)%3,zoom);
        assert.deepEqual(await page.evaluate(()=>window.accessFixture.history),drawingBeforeZoom);
        assert(await panel.isVisible());assert((await state()).editing);
      }
      checks.push('Zoom and changing visible child places preserve the drawing and undo history');
      await panel.getByRole('button',{name:'Undo',exact:true}).click();await page.getByRole('button',{name:'Path point 2',exact:true}).waitFor({state:'hidden'});
      await panel.getByRole('button',{name:'Redo',exact:true}).click();await page.getByRole('button',{name:'Path point 2',exact:true}).press('ArrowRight');
      await panel.getByText('Path sections and details',{exact:true}).click();await panel.getByRole('button',{name:'Start another section',exact:true}).click();
      const vertex=page.getByRole('button',{name:'Path point 2: drag or use arrow keys',exact:true});await vertex.waitFor();
      const b=await vertex.boundingBox();assert(b);await page.mouse.move(b.x+b.width/2,b.y+b.height/2);await page.mouse.down();
      await page.mouse.move(b.x+b.width/2+15,b.y+b.height/2+10,{steps:8});await page.mouse.up();
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.saved.length===1);
      const saved=(await state()).saved[0];assert.deepEqual(saved[0].coordinates[0],[-9.09,38.44]);
      assert.notDeepEqual(saved[0].coordinates.at(-1),initialArrival);assert.equal(saved[0].coordinates.length,2);
      checks.push('Free drawing, undo/redo, keyboard and pointer editing retain the parking start and arbitrary final endpoint');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();await vertex.waitFor();await singleMap();
      await vertex.press('ArrowLeft');await panel.getByRole('button',{name:'Undo',exact:true}).click();
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();await page.waitForFunction(()=>window.accessFixture.saved.length===2);
      assert.deepEqual((await state()).saved[1],saved);checks.push('Existing path reopens and vertex-edit undo preserves saved geometry and facts');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();await click(110,80);
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();
      await page.waitForFunction(()=>window.accessFixture.saved.length===3);
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();
      const join=page.getByRole('button',{name:'Path point 2: drag or use arrow keys',exact:true});await join.waitFor();
      const beforeJoin=await page.evaluate(()=>window.accessFixture.history.present.sections);
      const joinBox=await join.boundingBox();await page.mouse.move(joinBox.x+joinBox.width/2,joinBox.y+joinBox.height/2);await page.mouse.down();
      await page.mouse.move(joinBox.x+joinBox.width/2+12,joinBox.y+joinBox.height/2-8,{steps:8});await page.mouse.up();
      await page.waitForFunction(before=>JSON.stringify(window.accessFixture.history.present.sections)!==JSON.stringify(before),beforeJoin);
      await panel.getByText('Edit numbered points',{exact:true}).click();
      await panel.getByRole('combobox',{name:'Selected path point',exact:true}).click();
      await page.getByRole('option',{name:'Point 2',exact:true}).waitFor();
      assert.equal(await page.locator('[data-ui=select-option]').count(),3,'All saved points must be selectable, including the join');await page.keyboard.press('Escape');
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();
      await page.waitForFunction(()=>window.accessFixture.saved.length===4);
      await page.waitForFunction(()=>document.querySelectorAll('[data-approach-vertex]').length===0);
      const movedJoin=(await state()).saved[3];assert.deepEqual(movedJoin[0].coordinates.at(-1),movedJoin[1].coordinates[0]);
      assert.notDeepEqual(movedJoin[0].coordinates.at(-1),beforeJoin[0].coordinates.at(-1));assert.deepEqual(movedJoin[0].coordinates[0],[-9.09,38.44]);
      checks.push('Saved section joins can be dragged, selected and saved without disconnecting the route');
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();await join.waitFor();
      await panel.getByText('Edit numbered points',{exact:true}).click();
      const pointSelect=panel.getByRole('combobox',{name:'Selected path point',exact:true});
      await pointSelect.click();await page.getByRole('option',{name:'Point 2',exact:true}).click();
      await panel.getByRole('button',{name:'Remove point',exact:true}).click();
      await page.waitForFunction(()=>document.querySelectorAll('[data-approach-vertex]').length===2);
      assert.deepEqual(await page.locator('[data-approach-vertex]').allTextContents(),['1','2']);
      await panel.getByRole('button',{name:'Undo',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('[data-approach-vertex]').length===3);
      assert.deepEqual(await page.evaluate(()=>window.accessFixture.history.present.sections),movedJoin);
      await panel.getByRole('button',{name:'Redo',exact:true}).click();
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();
      await page.waitForFunction(()=>window.accessFixture.saved.length===5);
      await page.getByRole('button',{name:'Draw approach',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('[data-approach-vertex]').length===2);
      assert.deepEqual(await page.locator('[data-approach-vertex]').allTextContents(),['1','2']);
      assert.deepEqual((await state()).saved[4][0].coordinates[0],[-9.09,38.44]);
      await panel.getByRole('button',{name:'Review path',exact:true}).click();await panel.getByRole('button',{name:'Save approach',exact:true}).click();
      await page.waitForFunction(()=>window.accessFixture.saved.length===6);
      await page.waitForFunction(()=>document.querySelectorAll('[data-approach-vertex]').length===0);
      checks.push('Delete a saved join, undo/redo, save and reopen keep consecutive numbered handles and the exact parking start; saving removes all handles');

      await singleMap();assert.deepEqual(errors,[]);assert.deepEqual((await state()).errors,[]);
      await page.evaluate(()=>{const f=window.accessFixture;f.retired=f.map;f.retiredGl=f.map.painter.context.gl;f.activate(false);});
      await page.waitForFunction(()=>document.querySelectorAll('canvas.maplibregl-canvas').length===0&&window.accessFixture.retired._removed);
      assert(await page.evaluate(()=>window.accessFixture.retiredGl.isContextLost()),'Hidden renderer must release its GPU context');
      const handoff={center:[-9.08,38.432],zoom:16,bearing:17};
      await page.evaluate(camera=>{window.accessFixture.handoff(camera);window.accessFixture.activate(true);},handoff);
      await page.waitForFunction(()=>window.accessFixture.maps===2&&window.accessFixture.map.loaded());
      const readCamera=()=>page.evaluate(()=>{const m=window.accessFixture.map;return {center:m.getCenter().toArray(),zoom:m.getZoom(),bearing:m.getBearing()};});
      const assertCamera=actual=>{assert(Math.abs(actual.center[0]-handoff.center[0])<1e-7&&Math.abs(actual.center[1]-handoff.center[1])<1e-7);
        assert(Math.abs(actual.zoom-handoff.zoom)<1e-7&&Math.abs(actual.bearing-handoff.bearing)<1e-7);};
      assertCamera(await readCamera());assert.deepEqual((await state()).saved[1],saved);
      await page.evaluate(()=>window.accessFixture.activate(false));
      await page.waitForFunction(()=>document.querySelectorAll('canvas.maplibregl-canvas').length===0);
      await page.evaluate(()=>window.accessFixture.activate(true));
      await page.waitForFunction(()=>window.accessFixture.maps===3&&window.accessFixture.map.loaded());
      assertCamera(await readCamera());assert.equal(await page.locator('canvas.maplibregl-canvas').count(),1);
      assert.deepEqual(errors,[]);assert.deepEqual((await state()).errors,[]);
      checks.push('Inactive 2D renderer releases its GPU context, then restores the handoff camera and saved edits exactly once');
      reports.push({viewport,checks});
    }catch(error){
      const page=context.pages()[0];console.error(JSON.stringify({failure:String(error),errors,body:await page.locator('body').innerText(),
        state:await page.evaluate(()=>({maps:window.accessFixture?.maps,errors:window.accessFixture?.errors,editing:window.accessFixture?.editing,
          point:window.accessFixture?.point,loaded:window.accessFixture?.map?.loaded(),style:window.accessFixture?.map?.isStyleLoaded(),
          canvas:window.accessFixture?.map?.getCanvas()?.getBoundingClientRect().toJSON()}))}));throw error;
    }finally{await context.close();}
  }
  console.log(JSON.stringify({passed:true,engine,reports}));
}finally{await browser?.close();await rm(scratch,{recursive:true,force:true});}
