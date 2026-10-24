import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {accessFixtureServer} from './access-fixture-server.mjs';
const server=await accessFixtureServer({promenade:true}),output=process.env.APPROACH_EVIDENCE;assert(output&&path.isAbsolute(output));await mkdir(output,{recursive:true});
let browser;const reports=[];
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 for(const viewport of [{width:1440,height:1000},{width:390,height:844}])for(const rough of [false,true]){
  const page=await browser.newPage({viewport}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);
  try{
   await page.goto('http://127.0.0.1:17859/?promenade=1');await page.waitForFunction(()=>window.accessFixture?.map?.loaded());
   await page.getByRole('button',{name:'Draw Telpark route',exact:true}).click();
   const panel=page.locator('.workspace-approach-editor');await panel.getByRole('checkbox',{name:'Straight connection from parking'}).check();
   const anchors=server.fixture.waypoints.slice(1).map(p=>rough?[p[0]+.000035,p[1]+.000025]:p);
   for(const coordinate of anchors){await page.evaluate(c=>window.accessFixture.map.jumpTo({center:c,zoom:18}),coordinate);
    const point=await page.evaluate(c=>{const p=window.accessFixture.map.project(c);return {x:p.x,y:p.y};},coordinate);
    await page.locator('canvas.maplibregl-canvas').click({position:point});}
   await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Review path'&&!b.disabled));
   assert.equal(await panel.locator('.approach-drawing-error').count(),0);
   const history=await page.evaluate(()=>window.accessFixture.history.present);
   assert.equal(history.anchors.length,4);assert.equal(history.sections.length,1);assert.equal(history.sections[0].path.classification,'OFF_PATH');
   for(let i=0;i<4;i++)assert(Math.hypot(history.anchors[i][0]-anchors[i][0],history.anchors[i][1]-anchors[i][1])<.00002);
   assert.deepEqual(history.sections[0].coordinates[0],server.fixture.parking);
   const features=await page.evaluate(async()=> (await window.accessFixture.map.getSource('rockdev-approach-draft').getData()).features);
   assert(features.some(f=>f.properties.kind==='candidate'&&f.geometry.coordinates.length>20),'The mapped western route must be visible');
   assert(features.some(f=>f.properties.source==='connector'&&f.geometry.coordinates.length===2));
   assert.deepEqual(await page.locator('[data-approach-vertex]').allTextContents(),['1','2','3','4','5']);
   await page.screenshot({path:path.join(output,`${viewport.width}-${rough?'rough':'precise'}.png`)});
   assert.deepEqual(errors,[]);reports.push({viewport,rough,point5Matched:true,orderedPoints:true,directParking:true});
  }catch(error){await page.screenshot({path:path.join(output,'failure.png')});await writeFile(path.join(output,'failure.json'),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText()},null,2));throw error;}finally{await page.close();}
 }
}finally{await writeFile(path.join(output,'report.json'),JSON.stringify({reports,reads:server.reads},null,2));await browser?.close();await server.close();}
