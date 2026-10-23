import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';import path from 'node:path';
import {accessFixtureServer} from './access-fixture-server.mjs';
const output=process.env.APPROACH_EVIDENCE;assert(output&&path.isAbsolute(output));await mkdir(output,{recursive:true});
const server=await accessFixtureServer();let session;
async function command(route,body,method=body===undefined?'GET':'POST'){
 const response=await fetch('http://127.0.0.1:4447'+route,{method,...(body===undefined?{}:{headers:{'content-type':'application/json'},body:JSON.stringify(body)}),signal:AbortSignal.timeout(60000)});
 const value=await response.json();if(!response.ok)throw Error(JSON.stringify(value.value));return value.value;
}
async function until(test,message){const end=Date.now()+30000;do{if(await test())return;await new Promise(resolve=>setTimeout(resolve,100));}while(Date.now()<end);throw Error(message);}
try{
 const started=await command('/session',{capabilities:{alwaysMatch:{browserName:'firefox',pageLoadStrategy:'eager','moz:firefoxOptions':{androidPackage:'org.mozilla.firefox',androidDeviceSerial:'192.168.240.112:5555',androidIntentArguments:['-a','android.intent.action.VIEW','-d','about:blank','--ez','automationtest','true']}}}});
 session=started.sessionId;const base='/session/'+session,execute=(fn,args=[])=>command(base+'/execute/sync',{script:'return ('+fn.toString()+')(...arguments)',args});
 const tap=async point=>command(base+'/actions',{actions:[{type:'pointer',id:'finger',parameters:{pointerType:'touch'},actions:[{type:'pointerMove',duration:0,x:Math.round(point.x),y:Math.round(point.y)},{type:'pointerDown',button:0},{type:'pointerUp',button:0}]}]});
 const button=async text=>{let position;await until(async()=>{position=await execute(text=>{const e=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()===text&&!e.disabled&&e.getBoundingClientRect().width);if(!e)return null;e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};},[text]);return position;},'Button unavailable: '+text);await tap(position);};
 await command(base+'/url',{url:'http://127.0.0.1:17859'});await until(()=>execute(()=>window.accessFixture?.map?.loaded()),'Fixture map missing');
 const reports=[];
 for(const rough of [false,true]){
  await button('Draw Telpark route');await execute(()=>{const f=window.accessFixture,b=f.telpark.waypoints.reduce((b,p)=>b?[[Math.min(b[0][0],p[0]),Math.min(b[0][1],p[1])],[Math.max(b[1][0],p[0]),Math.max(b[1][1],p[1])]]:[p,p],null);f.map.fitBounds(b,{padding:40,duration:0});});
  await until(()=>execute(()=>!window.accessFixture.map.isMoving()),'Camera moving');
  const toggle=await execute(()=>{const e=[...document.querySelectorAll('label')].find(e=>e.textContent.trim()==='Straight connection from parking');e.scrollIntoView({block:'center'});const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};});await tap(toggle);
  const anchors=server.fixture.waypoints.map((p,i)=>i===0||!rough?p:[p[0]+.000035,p[1]+.000025]);
  for(const coordinate of anchors.slice(1)){
   // At the whole-route phone scale the final two waypoints are closer than a
   // touch handle. Zoom before placing them; tapping a handle selects it.
   await execute(c=>{window.accessFixture.map.jumpTo({center:c,zoom:18});},[coordinate]);
   const point=await execute(c=>{const m=window.accessFixture.map,p=m.project(c),r=m.getCanvas().getBoundingClientRect();return {x:r.x+p.x,y:r.y+p.y};},[coordinate]);await tap(point);
  }
  await until(()=>execute(n=>window.accessFixture.history.present.anchors.length===n,[anchors.length-1]),'Waypoints missing');
  const actual=await execute(()=>window.accessFixture.history.present.anchors);for(let i=0;i<actual.length;i++)assert(Math.hypot(actual[i][0]-anchors[i+1][0],actual[i][1]-anchors[i+1][1])<.00004,'Touch point order differs');
  await button('Undo');await until(()=>execute(n=>window.accessFixture.history.present.anchors.length===n,[anchors.length-2]),'Undo lost');
  await button('Redo');await until(()=>execute(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Review path'&&!b.disabled)),'Path match failed');
  const connect=await execute(()=>[...document.querySelectorAll('button')].find(e=>e.textContent.trim().startsWith('Connect to sector boundary'))?.textContent.trim());if(connect)await button(connect);
  await button('Review path');const layout=await execute(()=>{const p=document.querySelector('.workspace-approach-editor');return {width:p.clientWidth,scroll:p.scrollWidth,viewport:innerWidth,document:document.documentElement.scrollWidth};});assert(layout.scroll<=layout.width+2&&layout.document<=layout.viewport+2,'Android layout overflow');
  const parking=await execute(()=>window.accessFixture.history.present.sections[0]);assert(parking.mode==='FREE'&&parking.path.classification==='OFF_PATH');
  await writeFile(path.join(output,'android-'+(rough?'rough':'precise')+'-review.png'),Buffer.from(await command(base+'/screenshot'),'base64'));
  await button('Save approach');const sections=await execute(()=>window.accessFixture.saved.at(-1)),followed=sections.find(s=>s.mode==='FOLLOW');assert(followed?.steps.length>20);reports.push({rough,points:actual.length,steps:followed.steps.length,directParking:true,layout,passed:true});
 }
 await writeFile(path.join(output,'android-report.json'),JSON.stringify({browser:started.capabilities.browserVersion,reports,reads:server.reads},null,2));console.log(JSON.stringify({passed:true,reports}));
}catch(error){if(session){await writeFile(path.join(output,'android-failure.png'),Buffer.from(await command('/session/'+session+'/screenshot'),'base64'));await writeFile(path.join(output,'android-failure.json'),JSON.stringify({error:String(error)},null,2));}throw error;
}finally{if(session)await command('/session/'+session,undefined,'DELETE');await server.close();}
