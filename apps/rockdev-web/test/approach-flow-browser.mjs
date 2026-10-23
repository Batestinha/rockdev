import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {chromium} from 'playwright-core';
import {accessFixtureServer} from './access-fixture-server.mjs';
const server=await accessFixtureServer(),output=process.env.APPROACH_EVIDENCE;assert(output&&path.isAbsolute(output));await mkdir(output,{recursive:true});
let browser;const reports=[];
try{
 browser=await chromium.launch({executablePath:process.env.CHROMIUM_BINARY??'/ms-playwright/chromium-1243/chrome-linux64/chrome',headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
  const context=await browser.newContext({viewport,serviceWorkers:'block'}),page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(20000);
  try{
   await page.goto('http://127.0.0.1:17859');await page.waitForFunction(()=>window.accessFixture?.map?.loaded());
   for(const rough of [false,true]){
    await page.getByRole('button',{name:'Draw Telpark route',exact:true}).click();
    const panel=page.getByRole('region',{name:'Telpark to Praia da Califórnia',exact:true});await panel.waitFor();
    assert(await panel.getByText('Follow paths',{exact:true}).isVisible());
    await page.evaluate(()=>{const f=window.accessFixture,b=f.telpark.waypoints.reduce((b,p)=>b?[[Math.min(b[0][0],p[0]),Math.min(b[0][1],p[1])],[Math.max(b[1][0],p[0]),Math.max(b[1][1],p[1])]]:[p,p],null);f.map.fitBounds(b,{padding:50,duration:0});});
    await page.waitForFunction(()=>!window.accessFixture.map.isMoving());
    const anchors=server.fixture.waypoints.map((p,i)=>i===0||!rough?p:[p[0]+.000035,p[1]+.000025]);
    const selected=[];
    for(const coordinate of anchors.slice(1)){
     const point=await page.evaluate(c=>{const p=window.accessFixture.map.project(c);return [p.x,p.y];},coordinate);
     const actual=await page.evaluate(p=>window.accessFixture.map.unproject(p).toArray(),point);selected.push(actual);
     await page.locator('canvas.maplibregl-canvas').click({position:{x:point[0],y:point[1]}});
    }
    await page.waitForFunction(n=>window.accessFixture.history.present.anchors.length===n,anchors.length);
    const clicked=await page.evaluate(()=>window.accessFixture.history.present.anchors);
    for(let i=1;i<clicked.length;i++)assert(Math.hypot(clicked[i][0]-selected[i-1][0],clicked[i][1]-selected[i-1][1])<.00002,'Waypoints changed click order');
    // Cancel a queued preview with Undo; its response must not put the point back.
    await panel.getByRole('button',{name:'Undo',exact:true}).click();
    await page.waitForTimeout(450);assert.equal(await page.evaluate(()=>window.accessFixture.history.present.anchors.length),anchors.length-1);
    await panel.getByRole('button',{name:'Redo',exact:true}).click();
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Review path'&&!b.disabled));
    if(!rough&&viewport.width===1280){
     // This real sector-boundary point is 59 m from the walking network.
     // A failed match must explain the gap and preserve the user's click.
     await page.evaluate(()=>window.accessFixture.map.jumpTo({center:[-9.090908793066546,38.4403602456028],zoom:18}));
     const point=await page.evaluate(()=>{const m=window.accessFixture.map,p=m.project(m.getCenter());return {x:p.x,y:p.y};});
     await page.locator('canvas.maplibregl-canvas').click({position:point});
     await panel.getByText('A waypoint is too far from a mapped path. Move it closer or increase the matching distance.',{exact:true}).waitFor();
     assert.equal(await page.evaluate(()=>window.accessFixture.history.present.anchors.length),anchors.length+1);
     assert(await panel.getByRole('button',{name:'Review path',exact:true}).isDisabled());
     await panel.getByRole('button',{name:'Undo',exact:true}).click();
     await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Review path'&&!b.disabled));
     await panel.getByRole('button',{name:'Locate path',exact:true}).click();await page.waitForFunction(()=>!window.accessFixture.map.isMoving());
    }
    const connect=panel.getByRole('button',{name:/Connect to sector boundary/});await connect.waitFor();await connect.click();
    await page.waitForFunction(()=>window.accessFixture.history.present.sections.some(s=>s.mode==='FOLLOW'));
    const drawing=await page.evaluate(()=>window.accessFixture.history.present);assert(drawing.sections[0].coordinates.length>20);assert(drawing.sections[0].steps.length>20);
    const labels=await page.locator('[data-approach-vertex]').allTextContents();assert.equal(new Set(labels).size,labels.length,'Repeated waypoint numbers');
    await panel.getByRole('button',{name:'Review path',exact:true}).click();
    assert(await panel.getByRole('button',{name:'Save approach',exact:true}).isVisible());
    await page.getByRole('button',{name:'Destination',exact:true}).waitFor();
    assert.deepEqual(await page.locator('[data-approach-vertex]').allTextContents(),['A','B']);
    const before=await page.evaluate(()=>JSON.stringify(window.accessFixture.history.present));await page.locator('canvas.maplibregl-canvas').click({position:{x:150,y:130}});
    assert.equal(await page.evaluate(()=>JSON.stringify(window.accessFixture.history.present)),before,'Review mode accepted extra points');
    const fit=await panel.evaluate(e=>({width:e.clientWidth,scroll:e.scrollWidth}));assert(fit.scroll<=fit.width+2,'Side panel overflow');
    await page.screenshot({path:path.join(output,`${viewport.width}-${rough?'rough':'precise'}-review.png`)});
    await panel.getByRole('button',{name:'Save approach',exact:true}).click();await panel.waitFor({state:'hidden'});
    reports.push({viewport,rough,points:clicked.length,routedSteps:drawing.sections[0].steps.length,continuousNumbers:true,reviewLocked:true,passed:true});
   }
   assert.deepEqual(errors,[]);
  }catch(error){await page.screenshot({path:path.join(output,`${viewport.width}-failure.png`)});await writeFile(path.join(output,`${viewport.width}-failure.json`),JSON.stringify({error:String(error),errors,body:await page.locator('body').innerText(),history:await page.evaluate(()=>window.accessFixture.history)},null,2));throw error;}finally{await context.close();}
 }
 await writeFile(path.join(output,'report.json'),JSON.stringify({reports,reads:server.reads},null,2));console.log(JSON.stringify({passed:true,reports,reads:server.reads}));
}finally{await browser?.close();await server.close();}
