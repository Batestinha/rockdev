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
   await panel.getByText(/Ponto 5: não há um caminho utilizável a menos de 25 m/).waitFor();
   const before=await page.evaluate(()=>window.accessFixture.history.present);
   assert.equal(before.sections.length,1);assert.equal(before.sections[0].path.classification,'OFF_PATH');
   assert.deepEqual(before.sections[0].coordinates[0],server.fixture.parking);assert.equal(before.anchors.length,4);
   const alert=panel.locator('.ant-alert');await alert.scrollIntoViewIfNeeded();
   const layout=await alert.evaluate(e=>{const content=e.querySelector('.ant-alert-content').getBoundingClientRect(),actions=e.querySelector('.ant-alert-action').getBoundingClientRect();return {width:e.clientWidth,scroll:e.scrollWidth,contentWidth:content.width,actionsBelow:actions.top>=content.bottom-1,height:e.getBoundingClientRect().height};});
   assert(layout.contentWidth>180&&layout.actionsBelow&&layout.scroll<=layout.width+2&&layout.height<300,JSON.stringify(layout));
   await page.screenshot({path:path.join(output,viewport.width+'-point-5-warning.png')});
   await panel.getByRole('button',{name:'Desenhar troço em falta',exact:true}).click();
   await page.waitForFunction(()=>window.accessFixture.history.present.mode==='FREE'&&window.accessFixture.history.present.sections.length===2);
   const tail=await page.evaluate(()=>window.accessFixture.history.present);
   assert.equal(tail.sections[1].mode,'FOLLOW');assert(tail.sections[1].steps.length>0);
   assert.deepEqual(tail.sections[1].anchors,before.anchors.slice(0,3));assert.deepEqual(tail.anchors,before.anchors.slice(2));
   await panel.getByText('Destino alcançado',{exact:true}).waitFor();
   await panel.getByRole('button',{name:'Rever percurso',exact:true}).click();
   const connector=await page.evaluate(async()=>{const data=await window.accessFixture.map.getSource('rockdev-approach-draft').getData();return data.features.find(f=>f.properties?.source==='connector');});
   assert(connector&&connector.geometry.coordinates.length===2);
   await page.evaluate(coordinates=>{const bounds=coordinates.reduce((b,p)=>b?[[Math.min(b[0][0],p[0]),Math.min(b[0][1],p[1])],[Math.max(b[1][0],p[0]),Math.max(b[1][1],p[1])]]:[p,p],null);
    window.accessFixture.map.fitBounds(bounds,{padding:70,maxZoom:19,duration:0});},[...connector.geometry.coordinates,...tail.sections[1].coordinates.slice(0,2)]);
   await page.waitForFunction(()=>!window.accessFixture.map.isMoving());
   await page.screenshot({path:path.join(output,viewport.width+'-mixed-review.png')});
   await panel.getByRole('button',{name:'Guardar aproximação',exact:true}).click();await panel.waitFor({state:'hidden'});
   const saved=await page.evaluate(()=>window.accessFixture.saved.at(-1));assert.deepEqual(saved.map(s=>s.mode),['FREE','FOLLOW','FREE']);
   assert.equal(saved[0].path.classification,'OFF_PATH');assert.deepEqual(saved.at(-1).coordinates.at(-1),before.anchors.at(-1));
   assert.deepEqual(errors,[]);reports.push({viewport,layout,point:5,parkingConnector:true,preservedRoutedPrefix:true,interiorArrival:true,passed:true});
  }catch(error){await page.screenshot({path:path.join(output,viewport.width+'-failure.png')});await writeFile(path.join(output,viewport.width+'-failure.json'),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText()},null,2));throw error;}finally{await page.close();}
 }
}finally{await writeFile(path.join(output,'report.json'),JSON.stringify({reports,reads:server.reads},null,2));await browser?.close();await server.close();}
