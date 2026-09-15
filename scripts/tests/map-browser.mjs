// Bounded, explicit development browser proof. Uses a fresh Chromium profile,
// real public map bytes, and the isolated geographic database; no user session.
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, writeFile, open } from "node:fs/promises";
import { join } from "node:path";
import { once } from "node:events";
import sharp from "sharp";
import { NationalTileService } from "../../packages/map-delivery/src/index.ts";

const artifacts=process.env.ROCKDEV_MAP_BROWSER_ARTIFACTS;
if(!artifacts)throw new Error("Set ROCKDEV_MAP_BROWSER_ARTIFACTS to an isolated artifact directory");
const base=process.env.ROCKDEV_MAP_BROWSER_URL??"http://127.0.0.1:5179";
if(!/^http:\/\/127\.0\.0\.1:\d+$/u.test(base))throw new Error("Browser proof requires an explicit loopback development URL");
const phase=process.env.ROCKDEV_MAP_BROWSER_PHASE??"maps";
const catalog=JSON.parse(await readFile(join(artifacts,process.env.ROCKDEV_MAP_BROWSER_CATALOG??"pilot-map-catalog-v4.json"),"utf8"));
const proofRoot=join(artifacts,"browser-proof");await mkdir(proofRoot,{recursive:true});
const output=join(proofRoot,`${phase}-${Date.now()}`);await mkdir(output);
await writeFile(join(proofRoot,`current-${phase}.json`),JSON.stringify({output,phase})+"\n");
const profile=await mkdtemp(join(output,"chromium-"));
const browser=spawn("/usr/lib64/chromium-browser/chromium-browser",["--headless=new","--no-sandbox","--disable-dev-shm-usage",
  "--enable-unsafe-swiftshader","--enable-webgl","--disable-gpu-sandbox","--use-gl=angle","--use-angle=swiftshader","--disable-background-networking",
  "--renderer-process-limit=1","--num-raster-threads=1","--disable-component-update","--disable-sync","--no-first-run",`--user-data-dir=${profile}`,"--remote-debugging-port=9323","about:blank"],{
    stdio:["ignore","ignore","pipe"],env:{...process.env,DBUS_SESSION_BUS_ADDRESS:"unix:path=/nonexistent-rockdev-browser-bus"}});
let browserLog="",browserCgroup;browser.stderr.on("data",chunk=>{if(browserLog.length<65536)browserLog+=chunk.toString();});
let socket,sequence=0;const pending=new Map(),events=new Map(),failures=[],consoleEvents=[];
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function eventually(fn,timeout=30000){const end=Date.now()+timeout;let error;while(Date.now()<end){try{const result=await fn();if(result)return result;}catch(reason){error=reason;}await delay(200);}throw error??new Error("Browser condition timed out");}
function cdp(method,params={}){return new Promise((resolve,reject)=>{const id=++sequence;
  const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP ${method} timed out`));},120000);
  pending.set(id,{resolve:value=>{clearTimeout(timer);resolve(value);},reject:error=>{clearTimeout(timer);reject(error);}});
  socket.send(JSON.stringify({id,method,params}));});}
function on(method,handler){events.set(method,handler);}
async function evaluate(expression){const result=await cdp("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw new Error(JSON.stringify(result.exceptionDetails));return result.result.value;}
async function action(expression){return evaluate(`(()=>{${expression};return true})()`);}
async function fulfill(id,bytes,status=200,type="application/json",extra=[]){await cdp("Fetch.fulfillRequest",{requestId:id,responseCode:status,
  responseHeaders:[{name:"Content-Type",value:type},{name:"Access-Control-Allow-Origin",value:"*"},{name:"Content-Length",value:String(bytes.length)},...extra],body:Buffer.from(bytes).toString("base64")});}
let rangeBytes=0,requests=0,offlineNetwork=false;const MAX_BYTES=256*1024**2,offlineRequests=[],searchResponses=[],cancelledRequests=[],transportRetries=[],offlineFontResponses=[];
const tileCache=new Map();let tileCacheBytes=0;
const imagery=new NationalTileService(catalog,{get:async key=>tileCache.get(key),put:async(key,data)=>{
  while(tileCacheBytes+data.length>64*1024**2&&tileCache.size){const oldest=tileCache.keys().next().value;tileCacheBytes-=tileCache.get(oldest).length;tileCache.delete(oldest);}
  if(!tileCache.has(key)){tileCache.set(key,data);tileCacheBytes+=data.length;}
}},{archiveRoot:artifacts});
async function intercept(event){
  const {requestId,request}=event,url=new URL(request.url);
  try{
    if(offlineNetwork&&(url.origin==="https://rockdev.topomare.de"||url.pathname.startsWith("/api/"))){
      offlineRequests.push(url.pathname);return await cdp("Fetch.failRequest",{requestId,errorReason:"InternetDisconnected"});
    }
    if(url.pathname==="/__map_test__/catalog")return await fulfill(requestId,Buffer.from(JSON.stringify(catalog)));
    if(url.pathname==="/__map_test__/baseline"){
      const prior=JSON.parse(await readFile(process.env.ROCKDEV_MAP_BROWSER_BASELINE_MANIFEST,"utf8"));
      return await fulfill(requestId,Buffer.from(JSON.stringify({terrain:prior.catalog.sources.find(source=>source.sourceId==="arrabida-terrain-render"),
        imagery:prior.catalog.sources.find(source=>source.sourceId==="arrabida-ortofotos-2025")})));
    }
    if(url.pathname==="/__map_test__/pack")return await fulfill(requestId,await readFile(join(artifacts,"browser-current-pack.rockdev-map-pack")),200,"application/octet-stream");
    if(url.pathname.startsWith("/api/v5/rockdev/search")){
      const { GeographicSearchService }=await import("../../services/api/src/rockdev/geographic-search-service.ts");
      const {default:pg}=await import("pg");
      const connectionString=(await readFile(process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,"utf8")).trim();
      const pool=new pg.Pool({connectionString,max:2});
      try{
        const service=new GeographicSearchService(pool,{browse:async()=>({places:[{placeId:"10000000-0000-4000-8000-000000000001",name:"Califórnia · development fixture",kind:"BOULDER",source:"DIRECT",lifecycle:"SCOUTED",parentPlaceId:null,depth:0,
          location:{type:"Point",coordinates:[-9.09066,38.44043]},hasChildren:false,breadcrumbs:[]}],nextCursor:null})});
        const result=await service.search("10000000-0000-4000-8000-000000000002",Object.fromEntries(url.searchParams));
        searchResponses.push(result);return await fulfill(requestId,Buffer.from(JSON.stringify(result)));
      }finally{await pool.end();}
    }
    if(url.origin!=="https://rockdev.topomare.de")return await cdp("Fetch.continueRequest",{requestId});
    if(++requests>2000)throw new Error("Browser map request count exceeded its bound");
    const tile=/^\/api\/v4\/rockdev\/map-tiles\/ortofotos\/[^/]+\/(\d+)\/(\d+)\/(\d+)\.png$/u.exec(url.pathname);
    if(tile){const item=await imagery.browserTile("ortofotos",catalog.catalogVersion,Number(tile[1]),Number(tile[2]),Number(tile[3]));
      return await fulfill(requestId,item.bytes,200,"image/png");}
    if(!/^\/maps\/[A-Za-z0-9._-]+\.pmtiles$/u.test(url.pathname))throw new Error("Browser attempted a non-map production URL");
    const range=request.headers.Range??request.headers.range;
    const match=/^bytes=(\d+)-(\d+)$/u.exec(range??"");if(!match)throw new Error("PMTiles request lacks a bounded byte range");
    const start=Number(match[1]),length=Number(match[2])-start+1;if(length<1||length>32*1024**2)throw new Error("PMTiles range exceeds its bound");
    rangeBytes+=length;if(rangeBytes>MAX_BYTES)throw new Error("Browser map transfer exceeded256MiB");
    if(url.pathname.endsWith("/california-terrain-render-v2.pmtiles")||url.pathname.endsWith("/arrabida-terrain-render-v2.pmtiles")){
      const file=await open(join(artifacts,url.pathname.split("/").at(-1)),"r");
      try{const bytes=Buffer.alloc(length);const {bytesRead}=await file.read(bytes,0,length,start);if(bytesRead!==length)throw new Error("Pilot range truncated");
        return await fulfill(requestId,bytes,206,"application/octet-stream",[{name:"Content-Range",value:`bytes ${start}-${start+length-1}/${(await file.stat()).size}`}]);}finally{await file.close();}
    }
    let response;
    for(let attempt=0;attempt<3;attempt++){
      try{
        response=await fetch(url,{headers:{range},redirect:"error",signal:AbortSignal.timeout(15000)});
        if(response.status===206)break;
        await response.body?.cancel();
        if(![408,429,500,502,503,504].includes(response.status))throw Object.assign(new Error(`Map archive returned${response.status}`),{permanent:true});
        throw new Error(`Transient map archive status${response.status}`);
      }catch(error){
        if(error?.permanent||attempt===2)throw error;
        transportRetries.push({url:url.pathname,start,length,attempt:attempt+1,message:String(error),recovered:false});
        rangeBytes+=length;if(rangeBytes>MAX_BYTES)throw new Error("Retried browser map transfer exceeded256MiB");
        await delay(250*2**attempt);
      }
    }
    const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length!==length)throw new Error("Map range length differs");
    for(const retry of transportRetries)if(retry.url===url.pathname&&retry.start===start&&retry.length===length)retry.recovered=true;
    return await fulfill(requestId,bytes,206,"application/octet-stream",[{name:"Content-Range",value:response.headers.get("content-range")??`bytes ${start}-${start+length-1}/*`}]);
  }catch(error){
    // A camera/style change can cancel a request after its real bytes arrive.
    // Preserve that cancellation separately; every other source/CDP error fails.
    if(String(error).includes('"code":-32602,"message":"Invalid InterceptionId."')){
      cancelledRequests.push(url.pathname);return;
    }
    failures.push({url:request.url,message:String(error)});await fulfill(requestId,Buffer.from("Development map proof failed"),502,"text/plain").catch(()=>{});
  }
}
async function state(){return evaluate(`(()=>{const m=window.mapFixture.map,features=m.queryRenderedFeatures().filter(f=>f.layer.id.includes('annotations')),counts={};return{center:m.getCenter().toArray(),zoom:m.getZoom(),pitch:m.getPitch(),bearing:m.getBearing(),terrain:m.getTerrain(),bounds:m.getBounds().toArray(),layers:m.getStyle().layers.filter(l=>l.id.includes('annotations')||l.id.includes('hillshade')).map(l=>({id:l.id,type:l.type,visibility:l.layout?.visibility,paint:l.paint})),renderedAnnotationCounts:features.reduce((out,f)=>{out[f.layer.id]=(out[f.layer.id]??0)+1;return out},{}),features:features.filter(f=>{counts[f.layer.id]=(counts[f.layer.id]??0)+1;return counts[f.layer.id]<=40}).map(f=>({layer:f.layer.id,name:f.properties?.name,kind:f.properties?.kind,height:f.properties?.height,min_height:f.properties?.min_height}))}})()`);}
async function ready(){try{
  // React state changes must reach MapLibre before querying its readiness.
  await delay(150);
  await eventually(()=>evaluate("!!window.mapFixture?.map?.isStyleLoaded()"),150000);
  await eventually(()=>evaluate("window.mapFixture.map.areTilesLoaded()"),90000);
  // Tiles loaded is insufficient: symbol placement and software-GPU rendering
  // may still be pending. These proof cameras have actual named features;
  // require them to be placed, then require completed render events. Global
  // idle is unsuitable here because terrain fades can keep rendering active.
  for(let frame=0;frame<2;frame++)await evaluate(`new Promise((resolve,reject)=>{const m=window.mapFixture.map;
    const timer=setTimeout(()=>{m.off('render',done);reject(Error('Map did not complete a render'))},30000);
    function done(){clearTimeout(timer);resolve(true)}m.once('render',done);m.triggerRepaint()})`);
  await eventually(()=>evaluate(`(()=>{const m=window.mapFixture.map;
    const layers=m.getStyle().layers.filter(l=>l.type==='symbol'&&l.id.includes('annotations')&&l.layout?.visibility!=='none').map(l=>l.id);
    return m.isStyleLoaded()&&m.areTilesLoaded()&&(layers.length===0||m.queryRenderedFeatures({layers}).some(f=>f.properties?.name))})()`),90000);
}catch(error){
  const diagnostic=await evaluate(`(()=>{const m=window.mapFixture?.map;return{body:document.body.innerText.slice(0,2000),errors:window.mapFixture?.mapErrors,center:m?.getCenter().toArray(),style:m?.isStyleLoaded(),tiles:m?.areTilesLoaded(),sources:m?Object.fromEntries(Object.keys(m.getStyle()?.sources??{}).map(id=>[id,m.isSourceLoaded(id)])):null}})()`);
  await writeFile(join(output,`${phase}-not-ready.json`),JSON.stringify({diagnostic,consoleEvents},null,2)+"\n");throw error;
}}
async function capture(name){
  await ready();let screenshot,statistics,facts;
  await eventually(async()=>{
    screenshot=await cdp("Page.captureScreenshot",{format:"png",captureBeyondViewport:false});
    // stats() describes its input before transformations. Materialize the crop
    // first so sidebar text cannot make an empty map canvas pass this check.
    const crop=await sharp(Buffer.from(screenshot.data,"base64")).extract({left:110,top:110,width:850,height:620}).png().toBuffer();
    statistics=await sharp(crop).stats();facts=await state();
    const labels=facts.layers.filter(layer=>layer.type==='symbol'&&layer.visibility!=='none');
    return Math.max(...statistics.channels.slice(0,3).map(channel=>channel.stdev))>12&&
      (labels.length===0||facts.features.some(feature=>feature.name));
  },90000);
  await writeFile(join(output,`${name}.png`),Buffer.from(screenshot.data,"base64"));facts={...facts,mapPixelStandardDeviations:statistics.channels.map(channel=>channel.stdev)};
  await writeFile(join(output,`${name}.json`),JSON.stringify(facts,null,2)+"\n");console.log(JSON.stringify({captured:name}));return facts;
}
async function search(q){
  await action(`window.mapFixture.setSearchVisible(true);window.mapFixture.setQ(${JSON.stringify(q)})`);
  await delay(250);
  await eventually(()=>evaluate(`(()=>{const section=document.querySelector('[aria-label="Place search results"]');return section?.getAttribute('aria-busy')==='false'&&!!section.querySelector('.ant-list-item')})()`),45000);
  return evaluate(`(()=>{const section=document.querySelector('[aria-label="Place search results"]');return{query:document.querySelector('[aria-label="Place search"]').value,text:section.innerText,groups:[...section.querySelectorAll('section[aria-labelledby]')].map(group=>({title:group.querySelector('h5')?.innerText,names:[...group.querySelectorAll('.ant-list-item .ant-btn')].map(button=>button.innerText)}))}})()`);
}
async function selectFirstGeographic(){
  await action(`(()=>{const group=[...document.querySelectorAll('section[aria-labelledby]')].find(section=>section.querySelector('h5')?.innerText==='Places & POIs');const button=group?.querySelector('.ant-list-item .ant-btn');if(!button)throw Error('No geographic selection button');button.click()})()`);
  await eventually(()=>evaluate("!!window.mapFixture.geographicSelection"));await delay(650);await ready();
  const located=await evaluate(`(()=>{const entry=window.mapFixture.geographicSelection,m=window.mapFixture.map;return{entry,center:m.getCenter().toArray(),contains:m.getBounds().contains(entry.location.coordinates),marker:!!document.querySelector('[aria-label="Map place: '+CSS.escape(entry.name)+'"]')}})()`);
  if(!located.contains||!located.marker)throw new Error("Selected geographic result was not located with its distinct marker");return located;
}
try{
  const target=await eventually(async()=>{const list=await fetch("http://127.0.0.1:9323/json/list").then(r=>r.json());return list.find(t=>t.type==="page");});
  const ownerCgroup=await readFile(`/proc/${process.pid}/cgroup`,"utf8");browserCgroup=await readFile(`/proc/${browser.pid}/cgroup`,"utf8");
  if(ownerCgroup!==browserCgroup)throw new Error("Browser escaped the bounded development process cgroup");
  socket=new WebSocket(target.webSocketDebuggerUrl);await once(socket,"open");
  socket.addEventListener("close",()=>{for(const waiter of pending.values())waiter.reject(new Error("Browser connection closed"));pending.clear();});
  socket.onmessage=event=>{const value=JSON.parse(event.data);if(value.id){const waiter=pending.get(value.id);pending.delete(value.id);if(value.error)waiter?.reject(new Error(JSON.stringify(value.error)));else waiter?.resolve(value.result);}else{const handler=events.get(value.method);if(handler)void handler(value.params);}};
  on("Fetch.requestPaused",intercept);on("Runtime.exceptionThrown",event=>failures.push({runtime:event.exceptionDetails}));
  on("Runtime.consoleAPICalled",event=>{if(consoleEvents.length<200)consoleEvents.push({type:event.type,args:event.args.map(arg=>arg.value??arg.description)});});
  on("Network.responseReceived",event=>{if(offlineNetwork&&new URL(event.response.url).pathname.startsWith("/map-assets/fonts/"))
    offlineFontResponses.push({path:new URL(event.response.url).pathname,fromServiceWorker:event.response.fromServiceWorker===true,fromDiskCache:event.response.fromDiskCache===true});});
  await cdp("Runtime.enable");await cdp("Page.enable");await cdp("Network.enable");
  await cdp("Emulation.setDeviceMetricsOverride",{width:1600,height:940,deviceScaleFactor:1,mobile:false});
  await cdp("Fetch.enable",{patterns:[{urlPattern:"*__map_test__*"},{urlPattern:"https://rockdev.topomare.de/*"},{urlPattern:`${base}/api/v5/rockdev/search*`}]});
  await cdp("Page.navigate",{url:`${base}/test/browser-map.html`});console.log(JSON.stringify({phase,stage:"page-loading",browserPid:browser.pid}));
  // The production activation helper reloads its controlled window once. Let
  // that real lifecycle finish before capturing any map or clearing HTTP cache.
  await eventually(()=>evaluate("!!navigator.serviceWorker?.controller&&!!window.mapFixture?.map"),120000);
  await delay(1000);await ready();
  if(phase==="maps"){
    const beachCamera={center:[-9.09066,38.44043],zoom:17.6,pitch:55,bearing:340},townCamera={center:[-9.1025,38.4436],zoom:17.6,pitch:55,bearing:340};
    if(process.env.ROCKDEV_MAP_BROWSER_BASELINE_MANIFEST){
      for(const [name,camera] of [["beach",beachCamera],["town",townCamera]]){
        await action(`window.mapFixture.setBaseline(${JSON.stringify(camera)})`);await delay(500);await capture(`${name}-before`);
      }
      await action("window.mapFixture.setBaseline(undefined)");await delay(500);await ready();
    }
    await action(`window.mapFixture.map.jumpTo(${JSON.stringify(beachCamera)})`);
    const beach=await capture("beach-current");if(beach.terrain?.exaggeration!==1||!beach.terrain?.source.includes("terrain-render"))throw new Error("Beach did not use native-derived1x display terrain");
    await action(`window.mapFixture.map.jumpTo(${JSON.stringify(townCamera)})`);
    const town=await capture("town-current");if(!town.features.some(f=>f.layer.endsWith("buildings-3d")))throw new Error("Town has no rendered3D buildings");
    await action("window.mapFixture.setHillshade(true)");await capture("town-hillshade-enabled");
    await action("window.mapFixture.setTerrain(false)");const flat=await capture("town-flat-hillshade");
    if(flat.terrain||!flat.layers.some(layer=>layer.type==="hillshade"&&layer.visibility==="visible"))throw new Error("Hillshade is not independent of3D terrain");
    await action("window.mapFixture.setTerrain(true)");
    await action("window.mapFixture.setBase('portugal-vector');window.mapFixture.setHillshade(false)");
    const vector=await capture("town-vector");if(!vector.features.some(f=>f.layer.endsWith("street-names")||f.layer.endsWith("poi-labels")))throw new Error("Vector map lacks labels");
    await action("window.mapFixture.setNames(false)");const toggled=await capture("town-names-disabled");
    if(toggled.layers.some(l=>l.id.endsWith("street-names")&&l.visibility!=="none"))throw new Error("Names control did not hide street names");
    if(!toggled.layers.some(l=>l.id.endsWith("poi-labels")&&l.visibility==="visible"))throw new Error("Names control incorrectly hid POIs");
    for(const [name,lng,lat] of [["funchal",-16.91,32.651],["ponta-delgada",-25.667,37.741]]){
      await action(`window.mapFixture.setNames(true);window.mapFixture.setTerrain(false);window.mapFixture.map.jumpTo({center:[${lng},${lat}],zoom:15,pitch:0,bearing:0})`);
      const island=await capture(name);if(!island.features.some(f=>f.name))throw new Error(`${name} has no actual named map features`);
    }
  }
  if(phase==="search"){
    const results=[];
    for(const q of ["Califórnia","Funchal","Ponta Delgada"]){
      const visible=await search(q),actual=searchResponses.findLast(result=>result.query.q===q);
      if(!actual||actual.geographic.state!=="READY"||!actual.geographic.entries.length)throw new Error(`Actual geographic search is unavailable for ${q}`);
      if(visible.groups.length!==2||visible.groups[0].title!=="Rockdev places"||visible.groups[1].title!=="Places & POIs")throw new Error("Search result types are not visibly distinguished");
      const located=await selectFirstGeographic();results.push({q,visible,located,snapshot:actual.geographic.snapshot});await capture(`search-${q.replaceAll(' ','-')}`);
    }
    await action(`(()=>{const scope=[...document.querySelectorAll('.ant-segmented-item')].find(item=>item.innerText==='Places & POIs');if(!scope)throw Error('Missing geographic search scope');scope.click()})()`);
    const scoped=await search("Funchal");if(scoped.groups.length!==1||scoped.groups[0].title!=="Places & POIs")throw new Error("Geographic scope retains Rockdev results");
    await writeFile(join(output,"search-results.json"),JSON.stringify({results,scoped},null,2)+"\n");
  }
  if(phase==="offline"){
    const receipt=JSON.parse(await readFile(join(artifacts,"browser-current-pack.receipt.json"),"utf8"));
    await action("window.mapFixture.map.jumpTo({center:[-9.09066,38.44043],zoom:17,pitch:45,bearing:340})");await ready();
    const doc=await cdp("DOM.getDocument"),input=await cdp("DOM.querySelector",{nodeId:doc.root.nodeId,selector:'input[type="file"]'});
    await cdp("DOM.setFileInputFiles",{nodeId:input.nodeId,files:[receipt.output]});
    await eventually(()=>evaluate("!!window.mapFixture.mountedPack"),60000);await delay(600);await ready();
    const mounted=await evaluate("({schemaVersion:window.mapFixture.mountedPack.schemaVersion,sha256:window.mapFixture.mountedPack.outerSha256,files:window.mapFixture.mountedPack.manifest.files})");
    if(mounted.schemaVersion!==4||mounted.sha256!==receipt.status.sha256||!mounted.files.some(file=>file.kind==='GEOGRAPHIC_SEARCH'))throw new Error("Mounted bundle does not match its actual v4 publication");
    await evaluate("caches.delete('topomare-rockdev-pmtiles-ranges-v1')");
    await eventually(()=>evaluate("!!navigator.serviceWorker?.controller"),60000);
    const fontCache=await evaluate(`(async()=>{const found=[];for(const name of await caches.keys()){
      const cache=await caches.open(name);for(const request of await cache.keys())if(new URL(request.url).pathname.startsWith('/map-assets/fonts/')&&new URL(request.url).pathname.endsWith('.pbf'))found.push(new URL(request.url).pathname)}return found})()`);
    if(new Set(fontCache).size!==256)throw new Error("The actual offline asset cache lacks its complete glyph set");
    await cdp("Network.clearBrowserCache");await cdp("Network.setCacheDisabled",{cacheDisabled:true});
    offlineNetwork=true;await cdp("Network.emulateNetworkConditions",{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await action("window.mapFixture.setOnline(false)");await delay(600);const offline=await capture("offline-current-pack");
    if(!offline.terrain||!offline.features.some(feature=>feature.name))throw new Error("Offline bundle lacks rendered terrain and labels");
    const found=await search("Califórnia");if(!found.text.includes("downloaded map region")||!found.groups.some(group=>group.title==='Places & POIs'&&group.names.length))throw new Error("Downloaded geographic search did not produce a visible result");
    const located=await selectFirstGeographic();await capture("offline-geographic-locate");
    if(offlineRequests.length)throw new Error("Offline map attempted to fetch an unmounted map or search source");
    if(!offlineFontResponses.length||offlineFontResponses.some(response=>!response.fromServiceWorker||response.fromDiskCache))throw new Error("Cold offline font requests were not served by the actual service worker");
    const icons=await evaluate("['OUTDOORS','TRANSPORT','FACILITIES','FOOD','STAY','OTHER'].every(kind=>window.mapFixture.map.hasImage('rockdev-poi-'+kind))");
    if(!icons)throw new Error("The cold offline map lacks its locally generated POI icons");
    await writeFile(join(output,"offline-results.json"),JSON.stringify({mounted,offline,found,located,ordinaryPmtilesCacheCleared:true,httpCacheClearedAndDisabled:true,
      precachedGlyphFiles:fontCache.length,offlineFontResponses,localPoiIconsInstalled:icons,appInitiallyLoaded:true,offlineRequests},null,2)+"\n");
  }
  await writeFile(join(output,`${phase}-report.json`),JSON.stringify({phase,rangeBytes,requests,failures,offlineRequests,cancelledRequests,transportRetries,browserCgroup},null,2)+"\n");
  if(failures.length)throw new Error(`Browser proof recorded${failures.length} failures`);
  console.log(JSON.stringify({phase,rangeBytes,requests,output}));
}catch(error){
  await writeFile(join(output,`${phase}-report.json`),JSON.stringify({phase,rangeBytes,requests,failures,cancelledRequests,transportRetries,browserCgroup,error:String(error)},null,2)+"\n");throw error;
}finally{
  await writeFile(join(output,`${phase}-chromium.log`),browserLog);socket?.close();browser.kill("SIGTERM");
}
