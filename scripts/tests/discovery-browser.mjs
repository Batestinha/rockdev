// Explicit development proof of the actual review/annotation React components.
// Retained native/API responses supply read data. Writes are intercepted in this
// process only; backend persistence is covered by separate PostGIS tests.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { DiscoveryCandidateSchema, DiscoverySceneRegistrationSchema, DiscoveryStatusSchema } from "@topomare/rockdev-contracts";

const base=process.env.ROCKDEV_DISCOVERY_BROWSER_URL??"http://127.0.0.1:5179";
if(!/^http:\/\/127\.0\.0\.1:\d+$/u.test(base))throw new Error("A loopback development URL is required");
const roots=[process.env.ROCKDEV_DISCOVERY_BROWSER_LIDAR,process.env.ROCKDEV_DISCOVERY_BROWSER_VISUAL];
const output=process.env.ROCKDEV_DISCOVERY_BROWSER_OUTPUT;
if(!output||!isAbsolute(output)||roots.some(root=>!root||!isAbsolute(root)))throw new Error("Set explicit absolute LiDAR, visual and output artifact directories");
await mkdir(output,{recursive:true});
const proofs=[],scenes=new Map();
for(const root of roots) {
  let evidenceRoot=root;
  try {
    const attempt=JSON.parse(await readFile(join(root,"current-attempt.json"),"utf8"));
    assert(typeof attempt.evidenceRoot==="string"&&resolve(attempt.evidenceRoot).startsWith(`${resolve(root)}/attempts/`),"Native evidence must stay in its declared proof directory");
    evidenceRoot=attempt.evidenceRoot;
  }catch(error){if(error.code!=="ENOENT")throw error;}
  const proof=JSON.parse(await readFile(join(evidenceRoot,"api-responses.json"),"utf8"));
  DiscoveryCandidateSchema.parse(proof.detail);DiscoveryStatusSchema.parse(proof.status);
  for(const name of (await readdir(evidenceRoot)).filter(name=>/^publication-\d+\.json$/u.test(name)).sort()) {
    const publication=JSON.parse(await readFile(join(evidenceRoot,name),"utf8"));
    if(publication.status!==200)continue;
    for(const registration of publication.request.receipt.scenes??[]) {
      DiscoverySceneRegistrationSchema.parse(registration);
      if(!proof.scenes.scenes.some(scene=>scene.sceneId===registration.scene.sceneId))continue;
      scenes.set(registration.scene.sceneId,{root,registration:structuredClone({...registration,revision:0})});
    }
  }
  proofs.push(proof);
}
assert(scenes.size>1,"Both modalities must retain genuine source previews");
const [lidar,visual]=proofs;
assert.equal(lidar.scene.scene.modality,"LIDAR");assert.equal(visual.scene.scene.modality,"VISUAL");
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
    if(path==="/api/v5/rockdev/detector/scenes")return await fulfill(requestId,{scenes:[...scenes.values()]
      .filter(({registration:r})=>r.scene.modality===url.searchParams.get("modality"))
      .map(({registration:r})=>({sceneId:r.scene.sceneId,modality:r.scene.modality,sourceId:r.scene.sourceId,bounds:r.bounds,
        preview:r.preview??null,partition:r.scene.partition,revision:r.revision,fullyReviewed:r.scene.fullyReviewed}))});
    const match=/^\/api\/v5\/rockdev\/detector\/scenes\/([^/]+)(?:\/(preview|mark|annotations))?$/u.exec(path);
    if(match) {
      const entry=scenes.get(decodeURIComponent(match[1]));assert(entry,"Unknown source scene");const r=entry.registration;
      if(match[2]==="preview") {
        const bytes=await readFile(join(entry.root,r.preview.key));
        assert.equal(bytes.length,r.preview.byteSize);assert.equal(createHash("sha256").update(bytes).digest("hex"),r.preview.sha256);
        return await fulfill(requestId,bytes,200,"image/png");
      }
      if(!match[2])return await fulfill(requestId,r);
      assert.equal(request.method,"POST");const body=JSON.parse(request.postData);writes.push({path,body});
      if(match[2]==="mark") {
        assert.equal(body.expectedSceneRevision,r.revision);assert.equal(typeof body.presence,"boolean");
        assert(body.box[2]>body.box[0]&&body.box[3]>body.box[1]);
        r.scene.annotations.push({objectId:body.objectId??randomUUID(),observationId:randomUUID(),revision:1,box:body.box,kind:body.kind,presence:body.presence});
        r.revision++;return await fulfill(requestId,{revision:r.revision});
      }
      assert.equal(body.expectedRevision,r.revision);r.scene.fullyReviewed=body.fullyReviewed;r.revision++;
      return await fulfill(requestId,{revision:r.revision});
    }
    if(path==="/api/v5/rockdev/detector/observations") {
      const body=JSON.parse(request.postData);assert.equal(body.method,"REVIEW");assert.equal(body.presence,"UNCERTAIN");
      writes.push({path,body});return await fulfill(requestId,{objectId:body.objectId,observationId:randomUUID(),revision:1,replayed:false});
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
  assert(await evaluate("document.body.textContent.includes('Ranking score 0.80')&&document.body.textContent.includes('uncertainty unverified')"));
  await clickButton("Locate on map");assert.deepEqual(await evaluate("window.discoveryFixture.located"),lidar.detail.location.coordinates);checks.push("Locate retains the selected physical coordinate");
  await clickButton("Object is present");await eventually(()=>evaluate("document.body.textContent.includes('Add a current field photo and capture GPS')"));
  assert.equal(writes.length,0);checks.push("Presence cannot be confirmed without a current photo and GPS");
  await snapshot("review-desktop");
  await clickButton("Mark uncertain");await eventually(()=>Promise.resolve(writes.some(w=>w.body.method==="REVIEW")));
  checks.push("Uncertain review emits no presence truth or geological assertion");
  for(const [modality,label] of [["VISUAL","Orthophoto"],["LIDAR","LiDAR terrain"]]) {
    if(modality==="LIDAR")await select("Annotation modality",label);
    await eventually(()=>evaluate(`!!document.querySelector('svg[data-modality="${modality}"] image')`));
    const bound=await evaluate("(()=>{const s=document.querySelector('svg[aria-label=\"Source image with human object annotations\"]');s.scrollIntoView({block:'center'});const r=s.getBoundingClientRect();return{x:r.x,y:r.y,w:r.width,h:r.height}})()");
    await cdp("Input.dispatchMouseEvent",{type:"mousePressed",x:bound.x+bound.w*.25,y:bound.y+bound.h*.25,button:"left",clickCount:1});
    await cdp("Input.dispatchMouseEvent",{type:"mouseMoved",x:bound.x+bound.w*.45,y:bound.y+bound.h*.45,button:"left",buttons:1});
    await cdp("Input.dispatchMouseEvent",{type:"mouseReleased",x:bound.x+bound.w*.45,y:bound.y+bound.h*.45,button:"left",clickCount:1});
    await eventually(()=>evaluate(`!${button("Save object annotation")}.disabled`));
    await snapshot(`annotation-${modality.toLowerCase()}`,"svg[aria-label='Source image with human object annotations']");
    await action("const l=[...document.querySelectorAll('label')].find(e=>e.textContent.includes('This box marks'));if(l?.querySelector('input')?.checked)l.click()");
    const prior=writes.length;await clickButton("Save object annotation");await eventually(()=>Promise.resolve(writes.length>prior));
    const savedScene=scenes.get(decodeURIComponent(writes.at(-1).path.split("/").at(-2))).registration.scene;
    assert.equal(savedScene.modality,modality,"Annotation must use the source modality currently displayed");
    assert(!writes.at(-1).body.objectId,"A separately marked object must not bind the selected candidate");
    await eventually(()=>evaluate("document.body.textContent.includes('1 marked objects')"));
    const completed=await evaluate("[...document.querySelectorAll('label')].find(e=>e.textContent.includes('Every visible target')).querySelector('input').checked");
    assert.equal(completed,false,"An object annotation must not imply the whole window was reviewed");
    checks.push(`${modality}: native source preview, pointer box and independent object annotation; unmarked background stays unknown`);
  }
  await action("[...document.querySelectorAll('label')].find(e=>e.textContent.includes('Every visible target')).click()");
  await clickButton("Save window review");await eventually(()=>Promise.resolve(writes.some(w=>w.path.endsWith("/annotations")&&w.body.fullyReviewed===true)));
  checks.push("Background review requires an explicit whole-window action");
  await cdp("Emulation.setDeviceMetricsOverride",{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await snapshot("review-mobile");
  const layout=await evaluate("({width:innerWidth,scrollWidth:document.documentElement.scrollWidth})");
  assert(layout.scrollWidth<=layout.width+1,`Review overflows its mobile viewport: ${JSON.stringify(layout)}`);checks.push("390px mobile review has no horizontal document overflow");
  await action("window.discoveryFixture.setOnline(false)");
  await eventually(()=>evaluate(`${button("Object is present")}.disabled&&[...document.querySelectorAll('button')].filter(b=>['Save object annotation','Save window review'].includes(b.textContent.trim())).every(b=>b.disabled)`));
  checks.push("Offline state disables observations and removes or disables source annotation writes");
  assert.equal(failures.length,0,JSON.stringify(failures));
  completed=true;
  console.log(JSON.stringify({completed:true,checks,output}));
} catch(error) {
  terminalError=String(error);throw error;
} finally {
  await writeFile(join(output,"report.json"),JSON.stringify({completed,terminalError,checks,writes,failures,scope:"UI component behavior only; native API read fixtures, intercepted browser-only writes"},null,2)+"\n");
  await writeFile(join(output,"chromium.log"),browserLog);socket?.close();browser.kill("SIGTERM");
}
