// Run with Node 22+: real browser interactions, no live Google project or tiles.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import {checkGoogleRenderingRegressions} from './google-rendering-regression-checks.mjs';

const profile = await mkdtemp(join(tmpdir(), "rockdev-map-views-"));
console.log(JSON.stringify({ownedBrowserProfile:profile,removalCondition:'runner finally'}));
const server = await createServer({ root: resolve("apps/rockdev-web"), configFile: false, plugins: [react()], cacheDir:join(profile,'vite-cache'),
  server: { host: "127.0.0.1", port: 0 }, resolve: { alias: { "@topomare/rockdev-contracts": resolve("packages/contracts/src/index.ts") } } });
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = spawn(process.env.ROCKDEV_TEST_CHROMIUM ?? "/usr/lib64/chromium-browser/chromium-browser", [
  "--headless=new", "--no-sandbox", "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--enable-webgl",
  "--disable-gpu-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--disable-background-networking",
  "--no-first-run", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank",
], { stdio: "ignore" });
let socket, sequence = 0, allowances = 0, denyAllowance = false, runtimeAttempt = 0;
let configurationAllowance={allowed:true},configurationRevision=1,configurationStatus=200,holdConfiguration=false;
const heldConfigurations=[];
let holdStarts=false;
const heldStarts=[],startSessions=[];
const pending = new Map(), errors = [], googleRequests = [], diagnostics = [];
const delay = ms => new Promise(done => setTimeout(done, ms));
async function eventually(check, timeout = 30_000) {
  const deadline = Date.now() + timeout; let last;
  while (Date.now() < deadline) { try { const value = await check(); if (value) return value; } catch (error) { last = error; } await delay(100); }
  throw last ?? new Error("Browser condition timed out");
}
function cdp(method, params = {}) {
  return new Promise((resolveCall, reject) => {
    const id = ++sequence, timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30_000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolveCall(value); }, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
try {
  const port = await eventually(async () => (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]);
  const tab = (await fetch(`http://127.0.0.1:${port}/json`).then(response => response.json())).find(target => target.type === "page");
  socket = new WebSocket(tab.webSocketDebuggerUrl); await once(socket, "open");
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.id) { const waiter = pending.get(message.id); pending.delete(message.id);
      if (message.error) waiter?.reject(new Error(JSON.stringify(message.error))); else waiter?.resolve(message.result); }
    if (message.method === "Log.entryAdded") diagnostics.push(message.params.entry);
    if (message.method === "Network.responseReceived" && message.params.response.status >= 400) diagnostics.push(message.params.response);
    if (message.method === "Runtime.exceptionThrown") errors.push(message.params.exceptionDetails);
    if (message.method === "Fetch.requestPaused") {
      const { requestId, request } = message.params;
      if(new URL(request.url).pathname==='/api/v1/rockdev/maps/google-3d/configuration'){
        const response={requestId,responseCode:configurationStatus,
          responseHeaders:[{name:'content-type',value:'application/json'}],
          body:Buffer.from(JSON.stringify({selectionRevision:configurationRevision,available:true,allowance:configurationAllowance})).toString('base64')};
        if(holdConfiguration)heldConfigurations.push(response);else void cdp('Fetch.fulfillRequest',response);
        return;
      }
      if (request.url.endsWith("/api/v1/rockdev/maps/google-3d/starts")) {
        const denied=denyAllowance;denyAllowance=false;
        allowances++;
        const attemptId=`00000000-0000-4000-8000-${String(++runtimeAttempt).padStart(12,'0')}`;
        startSessions.push(JSON.parse(request.postData).sessionId);
        const response={ requestId, responseCode: denied ? 429 : 200,
          responseHeaders: [{ name: "content-type", value: "application/json" }],
          body: Buffer.from(JSON.stringify(denied ? {error:'google_3d_limit_reached',allowance:{allowed:false,period:'DAY',resetsAt:'2030-01-01T00:00:00.000Z'}}:
            {attemptId,accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,selectionRevision:1,
              label:'Fixture Google account',apiKey:'fake-browser-key-for-runtime-map',expiresAt:new Date(Date.now()+300000).toISOString()})).toString("base64") };
        if(holdStarts)heldStarts.push(response);else void cdp('Fetch.fulfillRequest',response);
        return;
      }
      if(request.url.endsWith('/api/v1/rockdev/maps/google-3d/observations')){
        void cdp('Fetch.fulfillRequest',{requestId,responseCode:204});
        return;
      }
      if (/googleapis|gstatic|google\.com/u.test(request.url)) googleRequests.push(request.url);
      void cdp(request.url.startsWith(base) ? "Fetch.continueRequest" : "Fetch.failRequest",
        request.url.startsWith(base) ? { requestId } : { requestId, errorReason: "BlockedByClient" });
    }
  });
  await cdp("Log.enable"); await cdp("Network.enable"); await cdp("Runtime.enable"); await cdp("Page.enable"); await cdp("Fetch.enable", { patterns: [{ urlPattern: "http*" }] });
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await delay(400);
  assert.deepEqual(await evaluate("[viewFixture.sdkLoads,viewFixture.creations,viewFixture.flat.getPitch(),viewFixture.flat.getMaxPitch(),viewFixture.flat.getTerrain()]"), [0, 0, 0, 0, null]);
  const mainlandVisible = "[[-9.56,36.95],[-6.18,42.16]].every(point=>viewFixture.flat.getBounds().contains(point))";
  assert.equal(await evaluate(mainlandVisible), true, "Initial view must include the whole mainland despite existing local places");
  await evaluate("viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:17});viewFixture.flat.fitBounds([[-9.56,36.83],[-6.18,42.16]],{padding:36,duration:0});undefined");
  await eventually(() => evaluate(mainlandVisible));
  for (const width of [390, 1600]) {
    await cdp("Emulation.setDeviceMetricsOverride", { width, height: 940, deviceScaleFactor: 1, mobile: width === 390 });
    await delay(200);
    await evaluate("viewFixture.flat.fitBounds([[-9.56,36.83],[-6.18,42.16]],{padding:36,duration:0});undefined");
    await eventually(() => evaluate(mainlandVisible));
  }
  await evaluate("viewFixture.flat.jumpTo({center:[-9.0905,38.4405],zoom:17,bearing:30}); undefined");
  await eventually(()=>evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length>0"));
  assert.deepEqual(await evaluate("[!!viewFixture.flat.getLayer('rockdev-scan-coverage-status'),!!viewFixture.flat.getLayer('rockdev-scan-coverage-pattern'),!!viewFixture.flat.getLayer('rockdev-scan-coverage-dash')]"),[true,false,false],
    '2D coverage must use the shared solid fill and outline language');
  await evaluate("viewFixture.setCoverageVisible(false)");
  await eventually(()=>evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length===0"));
  await evaluate("viewFixture.setCoverageVisible(true)");
  await evaluate("viewFixture.setMode('GOOGLE_3D')");
  await eventually(() => evaluate("viewFixture.sdkLoads === 1"));
  assert.equal(new URL(await evaluate("viewFixture.scriptUrl")).searchParams.get("v"), "quarterly");
  await evaluate("viewFixture.setMode('DGT_2D')"); await delay(100);
  await evaluate("viewFixture.resolveSdk()"); await delay(200);
  assert.equal(await evaluate("viewFixture.creations"), 0);
  await evaluate("viewFixture.setMode('GOOGLE_3D')");
  await eventually(() => evaluate("viewFixture.creations === 1 && !viewFixture.loading"));
  assert.deepEqual(await evaluate("[viewFixture.maps[0].center.lng,viewFixture.maps[0].center.lat,viewFixture.maps[0].tilt]"), [-9.0905, 38.4405, 55]);
  assert.equal(await evaluate("viewFixture.flights ?? 0"),0,"The initial view must use the requested camera without an extra flight");
  assert.deepEqual(await evaluate("[viewFixture.maps[0].defaultUIHidden,viewFixture.maps[0].gestureHandling]"), [true, "GREEDY"]);
  await delay(250);
  await evaluate("viewFixture.beforeGroundRetargetReports=viewFixture.reports.length;viewFixture.maps[0].center={...viewFixture.maps[0].center,lat:viewFixture.maps[0].center.lat+.0002,altitude:20};viewFixture.maps[0].dispatchEvent(new Event('gmp-centerchange'))");
  await delay(250);
  assert.equal(await evaluate("viewFixture.reports.length===viewFixture.beforeGroundRetargetReports"),true,
    "A new terrain target with the same camera must not change the logical map location or grouping zoom");
  const rangeBeforeZoom=await evaluate("viewFixture.maps[0].range");
  await evaluate("viewFixture.maps[0].center.altitude=123;viewFixture.beforeZoomFlights=viewFixture.flights");
  await evaluate("document.querySelector('.google-map-navigation [aria-label=\"Zoom in\"]').click()");
  assert.equal(await evaluate("viewFixture.maps[0].range < "+rangeBeforeZoom),true,"Shared zoom-in control must move the Google camera closer");
  assert.deepEqual(await evaluate("[viewFixture.maps[0].center.lng,viewFixture.maps[0].center.lat,viewFixture.maps[0].center.altitude]"),
    [-9.0905,38.4407,123],"Manual zoom must retain the terrain-resolved target");
  await eventually(()=>evaluate("Number(new URL(location.href).searchParams.get('map').split(',')[2])>17.9"));
  assert.deepEqual(await evaluate("new URL(location.href).searchParams.get('map').split(',').slice(0,2).map(Number)"),[-9.0905,38.4405],
    "Manual zoom after terrain retargeting must preserve the logical map center");
  assert.equal(await evaluate("viewFixture.flights===viewFixture.beforeZoomFlights"),true,
    "Manual zoom must not resolve a new ground target through a camera flight");
  await evaluate("viewFixture.maps[0].center={lng:-9.0905,lat:38.4405,altitude:123};viewFixture.maps[0].changed()");
  await delay(250);
  await evaluate("viewFixture.maps[0].heading=30;document.querySelector('.google-map-navigation [aria-label=\"Reset bearing to north\"]').click()");
  assert.equal(await evaluate("viewFixture.maps[0].heading"),0);
  await evaluate("document.querySelector('.google-place-map').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:500,clientY:400,button:2}));undefined");
  await eventually(()=>evaluate("Array.isArray(viewFixture.contextPoints?.at(-1)?.coordinate)"));
  assert.equal(await evaluate("viewFixture.contextPoints.at(-1).coordinate.every(Number.isFinite)"),true,"Google secondary click must resolve a ground coordinate");
  for(let index=0;index<3;index++)await evaluate("document.querySelector('.google-map-navigation [aria-label=\"Zoom out\"]').click()");
  await eventually(() => evaluate("document.querySelectorAll('test-google-3d-marker').length === 2 && !![...document.querySelectorAll('test-google-3d-marker')].find(marker=>marker.title==='3 discovery candidates')"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('test-google-3d-marker')].map(marker=>[marker.title,marker.sizePreserved,marker.drawsWhenOccluded,marker.collisionBehavior])"),[
    ["Test boulder · Potential · Human",true,true,"REQUIRED_AND_HIDES_OPTIONAL"],
    ["3 discovery candidates",true,true,"REQUIRED_AND_HIDES_OPTIONAL"],
  ]);
  const zoomedOutMarkers=await evaluate("Promise.all([...document.querySelectorAll('test-google-3d-marker')].map(marker=>new Promise(resolve=>{const image=new Image();image.onload=()=>resolve([image.naturalWidth,image.naturalHeight]);image.src=marker.firstElementChild.content.firstElementChild.src;})))");
  assert.deepEqual(zoomedOutMarkers[1],[32,32],'Candidate clusters keep a fixed screen size');
  assert.ok(zoomedOutMarkers[0][0]>=70&&zoomedOutMarkers[0][0]===zoomedOutMarkers[0][1],`Place markers must stay readable when zoomed out, got ${zoomedOutMarkers[0][0]}px`);
  await evaluate("[...document.querySelectorAll('test-google-3d-marker')].find(marker=>marker.title==='3 discovery candidates').dispatchEvent(new Event('gmp-click'))");
  await eventually(()=>evaluate("document.querySelector('.discovery-map-choices')?.innerText.includes('3 nearby candidates')"));
  assert.equal(await evaluate("!!document.querySelector('#workspace-context .discovery-map-choices')"),true,'Cluster summaries belong in the shared side panel');
  assert.equal(await evaluate("!!document.querySelector('.google-place-map .discovery-map-choices')"),false,'Google must not create a floating summary');
  assert.equal(await evaluate("document.querySelector('test-google-3d-marker[title^=\"Test boulder\"]').zIndex>document.querySelector('test-google-3d-marker[title=\"3 discovery candidates\"]').zIndex"),true,'Human places must draw above candidate clusters');
  await evaluate("document.querySelector('.discovery-map-choices li button').click()");
  await eventually(()=>evaluate("viewFixture.selectedCandidate==='candidate-one'"));
  await eventually(()=>evaluate("document.querySelectorAll('test-google-polygon').length===1"));
  assert.deepEqual(await evaluate("[document.querySelector('test-google-polygon').fillColor,document.querySelector('test-google-polygon').strokeColor,document.querySelector('test-google-polygon').strokeWidth,document.querySelector('test-google-polygon').drawsOccludedSegments]"),
    ['#15803d61','#334155',1.5,true],'3D coverage must use the shared solid stage style');
  await evaluate("window.retainedScanPolygon=document.querySelector('test-google-polygon'); retainedScanPolygon.dispatchEvent(new Event('gmp-click'))");
  await eventually(()=>evaluate("viewFixture.selectedScan==='scan-one'"));
  const completedColor=await evaluate("document.querySelector('test-google-polygon').strokeColor");
  await evaluate("viewFixture.setCoverageStale(true)");
  await delay(200);
  assert.equal(await evaluate("document.querySelector('test-google-polygon').strokeColor"),completedColor,'Staleness must preserve completed coverage');
  await evaluate("viewFixture.setCoverageStale(false)");
  await evaluate("viewFixture.setCoverageVisible(false)");
  await eventually(()=>evaluate("document.querySelectorAll('test-google-polygon').length===0"));
  await evaluate("viewFixture.setCoverageVisible(true)");
  await eventually(()=>evaluate("document.querySelectorAll('test-google-polygon').length===1"));
  assert.equal(await evaluate("viewFixture.creations"),1);
  for(let index=0;index<5;index++)await evaluate("document.querySelector('.google-map-navigation [aria-label=\"Zoom in\"]').click()");
  await eventually(()=>evaluate("document.querySelectorAll('test-google-3d-marker').length===4"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('test-google-3d-marker')].slice(1).map(marker=>marker.title)"), [
    "Boulder candidate · Direct boulder detection · Potential · Machine",
    "Short cliff · gentle base · Direct boulder detection · Potential · Machine",
    "Rockfall from adjacent cliff · Plausible location to find boulders · Potential · Machine",
  ]);
  const closeMarkers=await evaluate("[...document.querySelectorAll('test-google-3d-marker')].slice(1).map(marker=>{const image=marker.firstElementChild.content.firstElementChild;return [image.tagName,image.width,image.height];})");
  assert.deepEqual(closeMarkers.map(marker=>marker[0]),['IMG','IMG','IMG']);
  assert.ok(closeMarkers[0][1]>closeMarkers[1][1]&&closeMarkers[1][1]===closeMarkers[2][1], 'The selected candidate is larger than the others');
  assert.ok(closeMarkers[1][1]>zoomedOutMarkers[0][0], `Zooming in must enlarge markers (${zoomedOutMarkers[0][0]}px -> ${closeMarkers[1][1]}px)`);
  assert.deepEqual(await evaluate("[...document.querySelectorAll('test-google-3d-marker')].slice(1).map(marker=>[marker.sizePreserved,marker.drawsWhenOccluded,marker.collisionBehavior])"),[
    [true,true,'REQUIRED_AND_HIDES_OPTIONAL'],[true,true,'REQUIRED_AND_HIDES_OPTIONAL'],[true,true,'REQUIRED_AND_HIDES_OPTIONAL'],
  ],'Individual custom candidates must retain their fixed-size visible screen-space artwork');
  assert.equal(await evaluate("new Set([...document.querySelectorAll('test-google-3d-marker')].slice(1).map(marker=>marker.firstElementChild.content.firstElementChild.src)).size"), 3);
  await evaluate("viewFixture.setTrails(true);viewFixture.setPois(true)");
  await eventually(()=>evaluate("document.querySelectorAll('test-google-polyline').length>0&&!!document.querySelector('[aria-label=\"OSM point of interest: Fixture viewpoint\"]')"));
  assert.equal(await evaluate("document.querySelector('test-google-polyline').drawsOccludedSegments"),true,
    'Trails must not vanish behind Google terrain during zoom or tilt changes');
  assert.deepEqual(await evaluate("(() => {const poi=document.querySelector('[aria-label=\"OSM point of interest: Fixture viewpoint\"]');return [poi.sizePreserved,poi.drawsWhenOccluded,poi.zIndex];})()"),[true,true,0],
    'OSM points must retain their size and visibility, using an SDK-supported drawing order');
  await evaluate("window.retainedTrail=document.querySelector('test-google-polyline');viewFixture.maps[0].center={lng:-9.0904,lat:38.4404};viewFixture.maps[0].changed()");
  await delay(500);
  assert.equal(await evaluate("retainedTrail===document.querySelector('test-google-polyline')&&retainedTrail.isConnected"),true,"OSM paths must remain mounted across viewport refreshes");
  await evaluate("viewFixture.setTrails(false)");
  await eventually(()=>evaluate("document.querySelectorAll('test-google-polyline').length===0"));
  assert(await evaluate("!!document.querySelector('[aria-label=\"OSM point of interest: Fixture viewpoint\"]')"));
  await evaluate("viewFixture.setPois(false)");
  await eventually(()=>evaluate("!document.querySelector('[aria-label=\"OSM point of interest: Fixture viewpoint\"]')"));
  assert.equal(await evaluate("viewFixture.creations"),1,'OSM switches must retain the Google map instance');
  await evaluate("window.retainedPlaceMarker = document.querySelector('test-google-3d-marker'); retainedPlaceMarker.dispatchEvent(new Event('gmp-click'))");
  await eventually(() => evaluate("viewFixture.selected === 'place-one'"));
  await evaluate("viewFixture.setPlaces([{...viewFixture.place,name:'Updated boulder',lifecycle:'BUSTED'}])");
  await eventually(() => evaluate("retainedPlaceMarker.title.includes('Updated boulder')"));
  assert.equal(await evaluate("retainedPlaceMarker === document.querySelector('test-google-3d-marker')"), true);
  await evaluate("document.querySelectorAll('test-google-3d-marker')[1].dispatchEvent(new Event('gmp-click'))");
  await eventually(() => evaluate("viewFixture.selectedCandidate === 'candidate-one'"));
  await evaluate("document.querySelectorAll('test-google-3d-marker')[2].dispatchEvent(new Event('gmp-click'))");
  await eventually(() => evaluate("viewFixture.selectedCandidate === 'candidate-two'"));
  await evaluate("document.querySelectorAll('test-google-3d-marker')[3].dispatchEvent(new Event('gmp-click'))");
  await eventually(() => evaluate("viewFixture.selectedCandidate === 'candidate-three'"));
  await evaluate("viewFixture.setCandidateKind('CLIFF_TO_APRON')");
  await eventually(() => evaluate("document.querySelectorAll('test-google-3d-marker').length === 2"));
  assert.equal(await evaluate("document.querySelectorAll('test-google-3d-marker')[1].title"), "Rockfall from adjacent cliff · Plausible location to find boulders · Potential · Machine");
  await evaluate("viewFixture.setCandidateKind(undefined);viewFixture.maps[0].center={lng:-9.0905,lat:38.4405};viewFixture.maps[0].changed()");
  await eventually(() => evaluate("document.querySelectorAll('test-google-3d-marker').length === 4"));
  await evaluate("viewFixture.setCandidates(false); viewFixture.setLabels(false)");
  await eventually(() => evaluate("document.querySelectorAll('test-google-3d-marker').length === 1 && viewFixture.maps[0].mode === 'SATELLITE'"));
  await evaluate("viewFixture.maps[0].center={lng:-9.094,lat:38.443};viewFixture.maps[0].changed()");
  await delay(300);
  await evaluate("viewFixture.setMode('DGT_2D')"); await delay(400);
  assert.deepEqual(await evaluate("viewFixture.flat.getCenter().toArray()"), [-9.094, 38.443]);
  assert.equal(await evaluate("viewFixture.flat.getPitch()"), 0);
  for (let index = 0; index < 3; index++) {
    await evaluate("viewFixture.setMode('GOOGLE_3D')"); await delay(50);
    await evaluate("viewFixture.setActive(false)"); await delay(50);
    await evaluate("viewFixture.setActive(true)"); await delay(50);
    await evaluate("viewFixture.setMode('DGT_2D')"); await delay(50);
  }
  assert.deepEqual(await evaluate("[viewFixture.sdkLoads,viewFixture.creations]"), [1, 1]);
  assert.equal(allowances, 1);
  await evaluate("viewFixture.setMode('GOOGLE_3D')"); await delay(100);
  await evaluate("viewFixture.setEditing(true)"); await eventually(() => evaluate("viewFixture.mode === 'DGT_2D'"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')"); await delay(100);
  assert.equal(await evaluate("viewFixture.mode"), "DGT_2D");
  await evaluate("viewFixture.setEditing(false)"); await delay(100);
  await evaluate("viewFixture.maps[0].dispatchEvent(new Event('gmp-error'))");
  await eventually(() => evaluate("viewFixture.mode === 'DGT_2D' && !!viewFixture.failure"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')");
  await eventually(()=>evaluate("viewFixture.sdkLoads>=2"));await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.creations===2&&viewFixture.mode==='GOOGLE_3D'&&!viewFixture.failure"));
  await evaluate("viewFixture.setMounted(false)"); await delay(200);
  assert.equal(await evaluate("viewFixture.maps.at(-1).isConnected"), false);
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html?unconfigured` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')"); await delay(200);
  assert.deepEqual(await evaluate("[viewFixture.mode,viewFixture.sdkLoads,viewFixture.creations]"), ["DGT_2D", 0, 0]);
  assert.equal(allowances, 2);
  denyAllowance = true;
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html?denied` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')");
  await eventually(() => evaluate("viewFixture.mode === 'DGT_2D' && viewFixture.failure?.includes('usage limit')"));
  assert.deepEqual(await evaluate("[viewFixture.sdkLoads,viewFixture.creations]"), [0,0],
    'A denied allowance must not expose a key or load the Google SDK');
  denyAllowance = false;
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html?overlay-failure` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')");
  await eventually(() => evaluate("viewFixture.sdkLoads === 1"));
  await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.sdkLoads>=2"));await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.mode==='GOOGLE_3D'&&viewFixture.creations===2&&!viewFixture.failure"));
  assert.equal(await evaluate("document.querySelector('#root').childElementCount > 0 && !!document.querySelector('.site-map')"), true,
    "A Google overlay exception must retain the RockDev workspace while another account starts");
  assert.equal(await evaluate("document.querySelectorAll('test-google-3d-marker').length"),2,
    "A retry must replace the failed 3D session and restore its overlays");
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html?coverage-interactive-failure` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')");await eventually(()=>evaluate("viewFixture.sdkLoads===1"));await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.mode==='GOOGLE_3D'&&!viewFixture.failure&&document.querySelectorAll('test-google-polygon-fallback').length===1"));
  assert.equal(await evaluate("document.querySelector('.google-map-error')?.innerText.includes('cell selection is unavailable')"),true,
    'A noninteractive polygon must preserve visible coverage and the 3D map');
  await cdp("Page.navigate", { url: `${base}/test/browser-map-views.html?coverage-failure` });
  await eventually(() => evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setMode('GOOGLE_3D')");await eventually(()=>evaluate("viewFixture.sdkLoads===1"));await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.mode==='GOOGLE_3D'&&!viewFixture.failure&&document.querySelector('.google-map-error')?.innerText.includes('could not render in 3D')"));
  assert.equal(await evaluate("document.querySelectorAll('test-google-polygon,test-google-polygon-fallback').length"),0,
    'A coverage-only failure must remove partial coverage without abandoning 3D');
  await cdp("Page.navigate",{url:`${base}/test/browser-map-views.html?coalescence`});
  await eventually(()=>evaluate("!!window.viewFixture?.flat?.isStyleLoaded()"));
  await evaluate("viewFixture.setPlaces([viewFixture.sector,...viewFixture.sectorBoulders]);viewFixture.flat.jumpTo({center:[-9.09,38.44],zoom:16});undefined");
  await eventually(()=>evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-places']}).some(feature=>feature.properties.id==='test-sector')"));
  assert.equal(await evaluate("!!viewFixture.flat.getLayer('rockdev-place-clusters')"),false,
    'Places must have no numbered cluster layer');
  const tapFeature=async(id)=>{
    const target=await eventually(()=>evaluate(`(() => {const map=viewFixture.flat;
      const feature=map.queryRenderedFeatures({layers:['rockdev-places']}).find(item=>item.properties.id===${JSON.stringify(id)});
      if(!feature)return false;const point=map.project(feature.geometry.coordinates),rect=map.getCanvas().getBoundingClientRect();
      return {x:rect.left+point.x,y:rect.top+point.y};})()`));
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...target,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...target,button:'left',clickCount:1});
  };
  await tapFeature('test-sector');await eventually(()=>evaluate("viewFixture.selected==='test-sector'"));
  await eventually(()=>evaluate("viewFixture.flat.getZoom()>=16.99&&viewFixture.flat.queryRenderedFeatures({layers:['rockdev-places']}).some(feature=>feature.properties.id==='sector-boulder-one')"));
  assert(await evaluate("viewFixture.flat.project([-9.09,38.44]).x < viewFixture.flat.getCanvas().clientWidth/2"),
    'Explore must leave horizontal space for the open details panel');
  const beforeOverlap=await evaluate("({zoom:viewFixture.flat.getZoom(),center:viewFixture.flat.getCenter().toArray()})");
  await tapFeature('sector-boulder-one');
  await eventually(()=>evaluate("viewFixture.selectedNode?.key.startsWith('overlap:')&&viewFixture.selectedNode.immediateMemberCount===2"));
  assert.deepEqual(await evaluate("({zoom:viewFixture.flat.getZoom(),center:viewFixture.flat.getCenter().toArray()})"),beforeOverlap,
    'Overlapping named places must open a chooser without moving the camera');
  await eventually(()=>evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-overlap-markers']}).length===2"));
  await evaluate("viewFixture.setSelected('test-sector');viewFixture.setSelectedFootprint(viewFixture.sector);undefined");
  await delay(500);
  assert(await evaluate("viewFixture.flat.getZoom()>=16.99"),'Selecting a parent must retain the explored zoom');
  await evaluate("viewFixture.flat.jumpTo({zoom:16.85221});undefined");
  await eventually(()=>evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-places']}).some(feature=>feature.properties.id==='test-sector'&&feature.properties.selected===true)"));
  assert.equal(await evaluate("viewFixture.flat.queryRenderedFeatures({layers:['rockdev-places']}).some(feature=>feature.properties.id==='sector-boulder-one')"),false,
    'Manual zoom out must restore the named container while its parent remains selected');
  await evaluate("viewFixture.setSelectedNode(undefined);viewFixture.setPlaces(viewFixture.namedHierarchy);viewFixture.setMode('GOOGLE_3D')");
  await eventually(()=>evaluate("viewFixture.sdkLoads===1"));await evaluate("viewFixture.resolveSdk()");
  await eventually(()=>evaluate("viewFixture.creations===1&&!viewFixture.loading"));
  for(const [zoom,name] of [[12,'Test region'],[13,'Test area'],[15,'Test sector'],[17,'Test boulder'],[15,'Test sector'],[13,'Test area'],[12,'Test region']]){
    await evaluate(`viewFixture.setGoogleZoom(${zoom})`);
    await eventually(()=>evaluate(`!![...document.querySelectorAll('test-google-3d-marker')].find(marker=>marker.title.startsWith(${JSON.stringify(name+' · ')}))`));
    assert.equal(await evaluate("[...document.querySelectorAll('test-google-3d-marker')].some(marker=>marker.title.includes('grouped places'))"),false,
      'Google must render named hierarchy markers without count groups');
  }
  const renderingChecks=await checkGoogleRenderingRegressions({evaluate,eventually,delay});
  console.log(JSON.stringify({googleRenderingRegressions:renderingChecks}));
  assert.equal(allowances, 8);
  const clickGoogleToggle=async()=>{
    const point=await evaluate(`(()=>{const r=document.querySelector('[aria-label="Enable Google 3D view"]').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    for(const type of ['mousePressed','mouseReleased'])await cdp('Input.dispatchMouseEvent',{type,...point,button:'left',clickCount:1});
  };
  const toggleDisabled=()=>evaluate(`document.querySelector('[aria-label="Enable Google 3D view"]').disabled`);
  const openAdmissionCase=async name=>{
    await cdp('Page.navigate',{url:`${base}/test/browser-map-views.html?admission=${name}`});
    await eventually(()=>evaluate('!!window.viewFixture?.flat?.isStyleLoaded()'));
    await eventually(()=>evaluate(`!viewFixture.unavailableReason?.startsWith('Checking')`));
  };
  const admissionChecks=[];
  for(const period of ['DAY','MONTH']){
    configurationAllowance={allowed:false,period,resetsAt:'2030-01-01T00:00:00.000Z'};
    const before=allowances;await openAdmissionCase(period);
    assert.equal(await toggleDisabled(),true);
    assert.match(await evaluate('viewFixture.unavailableReason'),period==='DAY'?/daily/:/monthly/);
    for(let click=0;click<5;click++)await clickGoogleToggle();
    await delay(200);assert.equal(allowances,before);
    assert.deepEqual(await evaluate('[viewFixture.mode,viewFixture.sdkLoads,viewFixture.creations]'),['DGT_2D',0,0]);
    await openAdmissionCase(period+'-reload');assert.equal(await toggleDisabled(),true);
    assert.equal(allowances,before);admissionChecks.push(period+' blocks repeated clicks and reload without starts or SDK loads');
  }
  configurationAllowance={allowed:true};
  await evaluate('window.dispatchEvent(new Event("focus"))');
  await eventually(async()=>!await toggleDisabled());
  assert.deepEqual(await evaluate('[viewFixture.mode,viewFixture.sdkLoads]'),['DGT_2D',0]);
  admissionChecks.push('server-confirmed reset re-enables the toggle without automatic loading');
  // Another user consumes the final slot after this tab read availability.
  holdConfiguration=true;
  await evaluate('window.dispatchEvent(new Event("focus"))');await eventually(()=>heldConfigurations.length===1);
  denyAllowance=true;const beforeRace=allowances;await clickGoogleToggle();
  await eventually(()=>toggleDisabled());
  holdConfiguration=false;await cdp('Fetch.fulfillRequest',heldConfigurations.shift());await delay(200);
  assert.equal(await toggleDisabled(),true,'A pre-denial GET must not overwrite the authoritative POST denial');
  for(let click=0;click<5;click++)await clickGoogleToggle();await delay(200);
  assert.equal(allowances,beforeRace+1);
  assert.deepEqual(await evaluate('[viewFixture.mode,viewFixture.sdkLoads,viewFixture.creations]'),['DGT_2D',0,0]);
  admissionChecks.push('last-slot race blocks before SDK load and ignores stale availability');
  await openAdmissionCase('retained-last-start');const beforeRetained=allowances;
  await clickGoogleToggle();await eventually(()=>evaluate('viewFixture.sdkLoads===1'));await evaluate('viewFixture.resolveSdk()');
  await eventually(()=>evaluate('viewFixture.creations===1&&!viewFixture.loading'));
  configurationAllowance={allowed:false,period:'DAY',resetsAt:'2030-01-01T00:00:00.000Z'};
  await evaluate('window.dispatchEvent(new Event("focus"))');await delay(300);
  assert.equal(await toggleDisabled(),false,'The last admitted map remains usable');
  for(let click=0;click<6;click++){await clickGoogleToggle();await delay(50);}
  assert.equal(allowances,beforeRetained+1);assert.equal(await evaluate('viewFixture.creations'),1);
  assert.equal(await evaluate('viewFixture.mode'),'GOOGLE_3D');
  configurationRevision++;
  await evaluate('window.dispatchEvent(new Event("focus"))');await eventually(()=>toggleDisabled());
  assert.equal(await evaluate('viewFixture.mode'),'DGT_2D');
  assert.equal(allowances,beforeRetained+1,'An old admission must not authorize a replacement account/frame');
  admissionChecks.push('retained map survives quota exhaustion; credential changes require new admission');
  configurationStatus=503;configurationAllowance={allowed:true};
  await openAdmissionCase('unavailable-status');assert.equal(await toggleDisabled(),true);
  await clickGoogleToggle();await delay(100);
  assert.deepEqual(await evaluate('[viewFixture.sdkLoads,viewFixture.creations]'),[0,0]);
  admissionChecks.push('unavailable usage check fails closed');
  configurationStatus=200;configurationRevision=1;
  await openAdmissionCase('abandoned-start');holdStarts=true;
  await clickGoogleToggle();await eventually(()=>heldStarts.length===1);await clickGoogleToggle();
  holdStarts=false;await cdp('Fetch.fulfillRequest',heldStarts.shift());await delay(200);
  assert.deepEqual(await evaluate('[viewFixture.mode,viewFixture.sdkLoads,viewFixture.creations]'),['DGT_2D',0,0]);
  await clickGoogleToggle();await eventually(()=>evaluate('viewFixture.sdkLoads===1'));await evaluate('viewFixture.resolveSdk()');
  await eventually(()=>evaluate('viewFixture.creations===1&&!viewFixture.loading'));
  assert.notEqual(startSessions.at(-1),startSessions.at(-2),'An abandoned admission cannot leave a new click trapped in an unfinished fallback chain');
  admissionChecks.push('abandoned pending start makes no Google request; explicit retry has fresh admission');
  console.log(JSON.stringify({googleAdmissionRegressions:admissionChecks}));
  assert.deepEqual(googleRequests, []); assert.deepEqual(errors, []);
  console.log(JSON.stringify({ passed: true, googleNetworkRequests: 0, retainedGoogleMapLoads: 1,
    checks: ["independent retained OSM trails and POIs in Google 3D", "shared marker artwork at intended dimensions", "3D candidate clustering", "close-range candidate expansion", "stable visible marker sizing", "shared side-panel candidate chooser", "human places above scan clusters", "shared zoom and north controls", "secondary-click ground coordinate", "whole mainland default", "mainland overview on mobile and desktop", "container tap reveals children; overlapping places have a chooser; zoom out restores containers", "shared solid scan coverage in 2D and 3D", "scan selection and stale state", "coverage fallback containment", "flat default", "unconfigured", "late script", "quarterly", "camera handoff", "marker reuse", "three discovery categories and glyphs", "selection of each candidate kind", "kind filtering", "filters", "hidden tabs", "editing", "failure containment", "logout"] }));
} catch (error) {
  console.error(JSON.stringify({ failure: String(error.stack), errors, diagnostics, page: socket ? await evaluate("({url:location.href,html:document.body.innerHTML.slice(0,2000),text:document.body.innerText, fixture:!!window.viewFixture, flat:!!window.viewFixture?.flat, sdkLoads:window.viewFixture?.sdkLoads, creations:window.viewFixture?.creations, mode:window.viewFixture?.mode, failure:window.viewFixture?.failure, loading:window.viewFixture?.loading})").catch(() => null) : null }));
  throw error;
} finally {
  socket?.close(); browser.kill("SIGTERM"); await server.close();
  await Promise.race([once(browser, "exit"), delay(2000)]);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
  console.log(JSON.stringify({removedBrowserProfile:profile}));
}
