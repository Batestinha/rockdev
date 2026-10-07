// Explicit development proof of the actual ordinary review React components.
// Retained native/API responses supply read data. Writes are intercepted in this
// process only; backend persistence is covered by separate PostGIS tests.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { DiscoveryCandidateSchema, DiscoveryStatusSchema } from "@topomare/rockdev-contracts";

const base=process.env.ROCKDEV_DISCOVERY_BROWSER_URL??"http://127.0.0.1:5179";
if(!/^http:\/\/127\.0\.0\.1:\d+$/u.test(base))throw new Error("A loopback development URL is required");
const output=process.env.ROCKDEV_DISCOVERY_BROWSER_OUTPUT;
if(!output||!isAbsolute(output))throw new Error("Set an explicit absolute output artifact directory");
await mkdir(output,{recursive:true});
const {reviewCandidate,reviewedPlace,zeroStatus,learningEvidence}=await import('./workspace-discovery-fixtures.mjs');
const lidar={detail:reviewCandidate,status:zeroStatus};
const feedback={revision:1,policy:{manualMatchDistanceMetres:5,rockfallSpacingMetres:50,rockfallDirectExclusionMetres:50,rockfallFeedbackRadiusMetres:50,trainingCooldownMinutes:60},feedback:{APPLIED:2,WAITING_SOURCE:1}};
const failures=[],writes=[],checks=[];
const profile=await mkdtemp(join(output,"chromium-"));
const browser=spawn("/home/sidecar/.local/bin/chromium",["--headless=new","--no-sandbox","--disable-dev-shm-usage",
  "--disable-background-networking","--disable-component-update","--disable-sync","--no-first-run",
  `--user-data-dir=${profile}`,"--remote-debugging-port=9324","about:blank"],{stdio:["ignore","ignore","pipe"]});
let browserLog="",socket,sequence=0;
browser.stderr.on("data",chunk=>{if(browserLog.length<65536)browserLog+=chunk.toString();});
const pending=new Map(),events=new Map();
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(fn,timeout=30000){const end=Date.now()+timeout;let error;while(Date.now()<end){try{const value=await fn();if(value)return value;}catch(reason){error=reason;}await delay(100);}throw error??new Error("Browser condition timed out");}
function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});socket.send(JSON.stringify({id,method,params}));});}
async function evaluate(expression){const result=await cdp("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;}
async function action(code){return evaluate(`(()=>{${code};return true})()`);}
async function fulfill(id,value,status=200,type="application/json"){
  const bytes=Buffer.isBuffer(value)?value:Buffer.from(JSON.stringify(value));
  await cdp("Fetch.fulfillRequest",{requestId:id,responseCode:status,responseHeaders:[{name:"Content-Type",value:type},{name:"Cache-Control",value:"no-store"}],body:bytes.toString("base64")});
}
async function intercept({requestId,request}) {
  const url=new URL(request.url),path=url.pathname;
  try {
    if(url.origin!==base)throw new Error("Development proof attempted external network access");
    if(path==="/__discovery_test__/fixture")return await fulfill(requestId,{detail:lidar.detail,status:lidar.status});
    if(!path.startsWith("/api/"))return await cdp("Fetch.continueRequest",{requestId});
    if(path==="/api/v5/rockdev/detector/learning/history")return await fulfill(requestId,{evaluations:[],activations:[]});
    if(path==='/api/v5/rockdev/detector/feedback'){
      if(request.method==='POST'){const body=JSON.parse(request.postData);assert.equal(body.expectedRevision,feedback.revision);writes.push({path,body});feedback.policy=body.policy;feedback.revision++;}
      return await fulfill(requestId,feedback);
    }
    if(path==='/api/v1/rockdev/detector/learning-evidence'||
      path==='/api/v5/rockdev/detector/status'&&url.searchParams.get('detail')==='learning-evidence')return await fulfill(requestId,learningEvidence);
    if(path===`/api/v7/rockdev/detector/candidates/${reviewCandidate.candidateId}/review`&&request.method==='POST') {
      const body=JSON.parse(request.postData),place=reviewedPlace(body);writes.push({path,body});
      return await fulfill(requestId,{place,replayed:false});
    }
    if(path==="/api/v4/rockdev/places/30000000-0000-4000-8000-000000000001/media") {
      return await fulfill(requestId,{schemaVersion:2,contract:'topomare.rockdev.place-media.v2',
        placeId:'30000000-0000-4000-8000-000000000001',scopeKind:'BOULDER',acceptsNewBoulderMedia:true,
        capabilities:{canAddBoulder:false,canAddPhoto:true,canDrawTopo:false,isAdmin:false},
        boulders:[{id:'30000000-0000-4000-8000-000000000001',parentPlaceId:null,name:'Fixture boulder',source:'DIRECT',createdAt:'2026-09-18T12:00:00.000Z',photos:[]}]});
    }
    throw new Error(`Unrecognized API boundary: ${path}`);
  }catch(error){failures.push({url:request.url,error:String(error)});await fulfill(requestId,{message:"Development proof boundary rejected"},502).catch(()=>{});}
}
const button=text=>`[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)})`;
async function clickButton(text){await action(`const b=${button(text)};if(!b)throw new Error('Button missing');b.scrollIntoView({block:'center'});b.click()`);}
async function select(label,text) {
  const selector=`[aria-label=${JSON.stringify(label)}]`;
  await action(`const e=document.querySelector(${JSON.stringify(selector)});if(!e)throw new Error('Select missing');e.scrollIntoView({block:'center'});e.closest('.ant-select').querySelector('.ant-select-selector').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
  await eventually(()=>evaluate(`[...document.querySelectorAll('.ant-select-item-option')].some(e=>e.textContent.trim()===${JSON.stringify(text)})`));
  await action(`[...document.querySelectorAll('.ant-select-item-option')].find(e=>e.textContent.trim()===${JSON.stringify(text)}).click()`);
}
async function snapshot(name,selector="article") {
  await action(`document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:'start'})`);await delay(150);
  const screenshot=await cdp("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
  await writeFile(join(output,`${name}.png`),Buffer.from(screenshot.data,"base64"));
}
let completed=false,terminalError;
try {
  const target=await eventually(async()=>{const targets=await fetch("http://127.0.0.1:9324/json/list").then(r=>r.json());return targets.find(t=>t.type==="page");});
  socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,"open");
  socket.onmessage=event=>{const value=JSON.parse(event.data);if(value.id){const item=pending.get(value.id);pending.delete(value.id);if(value.error)item?.reject(new Error(JSON.stringify(value.error)));else item?.resolve(value.result);}else{const handler=events.get(value.method);if(handler)void handler(value.params);}};
  events.set("Fetch.requestPaused",intercept);events.set("Runtime.exceptionThrown",event=>failures.push({runtime:event.exceptionDetails}));
  await cdp("Runtime.enable");await cdp("Page.enable");await cdp("Network.enable");
  await cdp("Emulation.setDeviceMetricsOverride",{width:1200,height:980,deviceScaleFactor:1,mobile:false});
  await cdp("Fetch.enable",{patterns:[{urlPattern:"*"}]});
  await cdp("Page.navigate",{url:`${base}/test/browser-discovery.html`});
  await eventually(()=>evaluate("!!window.discoveryFixture&&document.body.textContent.includes('No held-out evaluations yet')"));
  assert(await evaluate(`document.body.textContent.includes('2 held-out labels validate or test the model; they do not advance TRAIN activation limits.')`));
  assert(await evaluate(`document.body.textContent.includes('APPLIED counts feedback workflow events. Model evidence counts are deduplicated usable examples.')`));
  assert(await evaluate(`document.body.textContent.includes('Delivery: 2 applied · 1 waiting for source · 0 near candidate · 2 held out · 1 unusable')`));
  checks.push('Delivered feedback is distinguished from zero TRAIN evidence and held-out labels');
  assert(await evaluate("document.body.textContent.includes('Ranking score 0.80')&&document.body.textContent.includes('uncertainty unverified')"));
  await clickButton("Locate on map");assert.deepEqual(await evaluate("window.discoveryFixture.located"),lidar.detail.location.coordinates);checks.push("Locate retains the selected physical coordinate");
  assert(await evaluate("document.body.textContent.includes('Review into a development place')&&!document.body.textContent.includes('Field observation')"));
  assert(await evaluate("!!document.querySelector('input[aria-label=\"Choose boulder photos\"]:not(:disabled)')"));
  checks.push("Candidate review offers optional place photos without the retired field-observation form");
  await snapshot("review-desktop");
  await action("window.discoveryFixture.setOnline(false)");
  await eventually(()=>evaluate(`${button("Save as development place")}.disabled`));
  checks.push("Offline state prevents an immediate candidate review write");
  await action("window.discoveryFixture.setOnline(true)");
  await eventually(()=>evaluate(`!${button("Save as development place")}.disabled`));
  await select('Reviewed place stage','In development · early');
  await clickButton("Save as development place");
  await eventually(()=>Promise.resolve(writes.some(w=>w.path.endsWith('/review'))));
  await eventually(()=>evaluate("document.body.textContent.includes('No photos yet. Add them now or return later.')"));
  const review=writes.find(w=>w.path.endsWith('/review'));assert.equal(review.body.lifecycle,'DEVELOPMENT_STARTED');
  checks.push("Candidate saves as an early development place without requiring a photo");
  assert(await evaluate("!document.body.textContent.includes('Teach discovery from source evidence')&&!document.body.textContent.includes('Save object annotation')"));
  checks.push("The manual source-teaching workflow is absent");
  await eventually(()=>evaluate("Number(document.querySelector('input[aria-label=\"Manual boulder matching distance (m)\"]')?.value)===5"));
  await action("const input=document.querySelector('input[aria-label=\"Manual boulder matching distance (m)\"]');input.scrollIntoView({block:'center'});input.focus();input.select()");
  await cdp('Input.insertText',{text:'8'});await clickButton('Save feedback settings');
  await eventually(()=>Promise.resolve(writes.some(w=>w.path.endsWith('/feedback')&&w.body.policy.manualMatchDistanceMetres===8)));
  checks.push('Matching distance defaults to 5 m and can be changed through the administration form');
  await cdp("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await snapshot("review-mobile");
  const layout=await evaluate("({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})");
  assert(layout.scrollWidth<=layout.width+1,`Review overflows its mobile viewport: ${JSON.stringify(layout)}`);checks.push("390px mobile review has no horizontal document overflow");
  assert.equal(failures.length,0,JSON.stringify(failures));
  completed=true;
  console.log(JSON.stringify({completed:true,checks,output}));
} catch(error) {
  terminalError=String(error);throw error;
} finally {
  await writeFile(join(output,"report.json"),JSON.stringify({completed,terminalError,checks,writes,failures,scope:"UI behavior only; retained candidate fixture and intercepted browser-only review writes"},null,2)+"\n");
  await writeFile(join(output,"chromium.log"),browserLog);socket?.close();browser.kill("SIGTERM");
}
