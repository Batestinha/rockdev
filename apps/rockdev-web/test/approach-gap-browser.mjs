import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {accessFixtureServer} from './access-fixture-server.mjs';
const output=process.env.APPROACH_EVIDENCE;assert(output&&path.isAbsolute(output));await mkdir(output,{recursive:true});
const server=await accessFixtureServer(),reports=[];let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY,headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 for(const viewport of [{width:1440,height:1000},{width:390,height:844}]){
  const page=await browser.newPage({viewport,serviceWorkers:'block'}),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(30000);
  try{
   await page.goto('http://127.0.0.1:17859/?lang=pt');await page.waitForFunction(()=>window.accessFixture?.map?.loaded());
   await page.getByRole('button',{name:'Draw Telpark route',exact:true}).click();
   const panel=page.locator('.workspace-approach-editor');await panel.getByRole('checkbox',{name:'Ligação direta do estacionamento'}).check();
   const points=[...server.fixture.waypoints.slice(1,4),[-9.0907,38.4402]];
   for(const coordinate of points){
    await page.evaluate(c=>window.accessFixture.map.jumpTo({center:c,zoom:18}),coordinate);
    const point=await page.evaluate(c=>{const p=window.accessFixture.map.project(c);return {x:p.x,y:p.y};},coordinate);
    await page.locator('canvas.maplibregl-canvas').click({position:point});
   }
   // Point 5 is far from the walking network: in Follow paths it starts new trail automatically
   // (no manual 'Draw missing section' repair), keeping the routed prefix and the parking connector.
   await page.waitForFunction(()=>/ [1-9]\d* m novos/u.test(document.querySelector('.workspace-approach-editor')?.innerText??''));
   assert.equal(await panel.getByText(/não há um caminho utilizável/).count(),0);
   const before=await page.evaluate(()=>window.accessFixture.history.present);
   assert.equal(before.anchors.length,4);
   await page.screenshot({path:path.join(output,viewport.width+'-point-5-new-trail.png')});
   await panel.getByText('Destino alcançado',{exact:true}).waitFor();
   await panel.getByRole('button',{name:'Rever percurso',exact:true}).click();
   const connector=await page.evaluate(async()=>{const data=await window.accessFixture.map.getSource('rockdev-approach-draft').getData();return data.features.find(f=>f.properties?.source==='connector');});
   assert(connector&&connector.geometry.coordinates.length===2);
   await page.evaluate(coordinates=>{const bounds=coordinates.reduce((b,p)=>b?[[Math.min(b[0][0],p[0]),Math.min(b[0][1],p[1])],[Math.max(b[1][0],p[0]),Math.max(b[1][1],p[1])]]:[p,p],null);
    window.accessFixture.map.fitBounds(bounds,{padding:70,maxZoom:19,duration:0});},connector.geometry.coordinates);
   await page.waitForFunction(()=>!window.accessFixture.map.isMoving());
   await page.screenshot({path:path.join(output,viewport.width+'-mixed-review.png')});
   await panel.getByRole('button',{name:'Guardar aproximação',exact:true}).click();await panel.waitFor({state:'hidden'});
   const saved=await page.evaluate(()=>window.accessFixture.saved.at(-1));assert.deepEqual(saved.map(s=>s.mode),['FREE','FOLLOW','FREE']);
   assert.equal(saved[0].path.classification,'OFF_PATH');assert.deepEqual(saved[0].coordinates[0],server.fixture.parking);
   assert.equal(saved[2].path.classification,'UNVERIFIED');assert(saved[1].coordinates.length>2);
   const end=saved.at(-1).coordinates.at(-1),target=points.at(-1);assert(Math.hypot(end[0]-target[0],end[1]-target[1])<1e-5,'New trail must end at point 5');
   assert.deepEqual(errors,[]);reports.push({viewport,point:5,parkingConnector:true,preservedRoutedPrefix:true,automaticNewTrail:true,passed:true});
  }catch(error){await page.screenshot({path:path.join(output,viewport.width+'-failure.png')});await writeFile(path.join(output,viewport.width+'-failure.json'),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText()},null,2));throw error;}finally{await page.close();}
 }
}finally{await writeFile(path.join(output,'report.json'),JSON.stringify({reports,reads:server.reads},null,2));await browser?.close();await server.close();}
