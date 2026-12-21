// Development only. Build and browser phases run sequentially in bounded scopes.
// Example (from repository root):
// node --import tsx apps/rockdev-web/test/discovery-visuals-browser.mjs build /absolute/proof
import {geographyFixture} from '../../../scripts/tests/geography-fixture.mjs';
// node --import tsx apps/rockdev-web/test/discovery-visuals-browser.mjs run /absolute/proof
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, extname } from "node:path";
import { DiscoveryCandidateSchema,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema } from "@topomare/rockdev-contracts";
import {candidatePage as initialCandidatePage,zeroStatus,learningEvidence,bootstrap,catalog,places,coverage,coverageStatus as initialCoverageStatus} from "../../../scripts/tests/workspace-discovery-fixtures.mjs";
import { emptyMapLayers, emptyScanCoverage } from "../../../scripts/tests/map-layer-fixture.ts";
let candidatePage = structuredClone(initialCandidatePage);
const coverageStatus = { ...initialCoverageStatus,
  controls:[{territory:"MAINLAND",paused:false,priority:0}],
  territories:[{territory:"MAINLAND",total:2,completed:2,active:0,failed:0,lastProgressAt:null}],
  viewport: { state: "PROCESSED", total: 2, completed: 2, acquisitionTotal: 0, acquisitionCompleted: 0 } };
const emptyCounts = {total:0,queued:0,running:0,completed:0,retrying:0,skipped:0,unavailable:0};
const progress = () => ({schemaVersion:5,contract:"topomare.rockdev.discovery-progress.v5",generatedAt:new Date().toISOString(),
  paused:false,automaticScanning:true,manualCells:[],priority:0,scans:emptyCounts,lidar:emptyCounts,imagery:emptyCounts,
  acquisition:{total:0,awaiting:0,downloading:0,validating:0,preparing:0,registered:0,unavailable:0,retrying:0,needsAttention:0},
  lastProgressAt:null,resultsRevision:"fixture-1",active:[],recent:[],problems:[],plans:[]});
const searchSnapshot={snapshotId:'workspace-search-fixture-v1',sourceUrl:'https://example.test/osm',
  sourceSha256:'a'.repeat(64),snapshotAt:'2026-09-20T00:00:00.000Z',license:'ODbL 1.0',
  attribution:'OpenStreetMap contributors',territories:['MAINLAND']};
const searchBeach={origin:'GEOGRAPHIC',featureId:'osm:beach:workspace-fixture',name:'Fixture beach',aliases:[],
  category:'BEACH',locality:'Fixture town',localityRelation:'NEAR',territory:'MAINLAND',
  location:{type:'Point',coordinates:[-9.08,38.45]},bounds:null,
  sourceSnapshotId:searchSnapshot.snapshotId,importance:.8};
function bootstrapLead(candidate = candidatePage.candidates[0]) {
  return DiscoveryCandidateSchema.parse({ ...candidate,reviewedPlaceId:null,modalities:["VISUAL"],
    footprint:{type:"Polygon",coordinates:[[[-9.09068,38.44041],[-9.09064,38.44041],[-9.09064,38.44045],[-9.09068,38.44045],[-9.09068,38.44041]]]},
    base:null,sourceFace:null,metrics:{heightMetres:null,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,
      baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:16},reasonCodes:[],reviewFlags:[],
    geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
    geologicalGate:{decision:"NO_VETO",reasonCodes:[],evidenceIds:[],scoreContribution:0},excluded:true,
    exclusionReasons:["BOOTSTRAP_VISUAL_REVIEW_REQUIRED"],evidence:[],observationRevision:0,createdAt:"2026-09-15T00:00:00.000Z"});
}

const [mode, output] = process.argv.slice(2);
assert(["build", "run", "run-route"].includes(mode) && output && isAbsolute(output), "Explicit mode and absolute isolated output are required");
const repository = resolve(import.meta.dirname, "../../..");
const staticRoot = join(output, "static");
const entry = "test/browser-workspace-discovery.html";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
await mkdir(output, { recursive: true, mode: 0o700 });
if (mode === "build") {
  const { build } = await import("esbuild");
  assert(!(await stat(staticRoot).catch(() => undefined)), "Keep every earlier build attempt");
  const sourceFiles = ["apps/rockdev-web/src/RockdevWorkspace.tsx", "apps/rockdev-web/src/MapLayerControl.tsx",
    "apps/rockdev-web/src/PlaceMap.tsx", "apps/rockdev-web/src/MapLegend.tsx", "apps/rockdev-web/src/styles.css",
    "apps/rockdev-web/src/DiscoveryCandidateSymbol.tsx", "apps/rockdev-web/src/discovery-marker.ts", "apps/rockdev-web/src/detector-map-policy.ts",
    "apps/rockdev-web/src/NationalCoveragePanel.tsx", "apps/rockdev-web/src/discovery-coverage-presentation.ts", "apps/rockdev-web/src/presentation-registry.ts",
    "apps/rockdev-web/src/DetectorReviewPanel.tsx", "apps/rockdev-web/src/discovery-review-presentation.ts",
    "apps/rockdev-web/src/WorkspaceMap.tsx", "apps/rockdev-web/src/GooglePlaceMap.tsx", "apps/rockdev-web/src/map-view-policy.ts",
    "apps/rockdev-web/src/google-map-session.ts", "apps/rockdev-web/src/google-maps-loader.ts",
    "apps/rockdev-web/src/RockdevOfflineContext.tsx", "apps/rockdev-web/src/server-contract.ts",
    "apps/rockdev-web/test/browser-workspace-discovery.tsx", "scripts/tests/workspace-discovery-fixtures.mjs",
    "apps/rockdev-web/test/discovery-visuals-browser.mjs"];
  const sources = await Promise.all(sourceFiles.map(async path => ({ path, sha256: hash(await readFile(join(repository, path))) })));
  await build({ absWorkingDir: repository, entryPoints: [join(repository, "apps/rockdev-web/test/browser-workspace-discovery.tsx")],
    bundle: true, format: "esm", platform: "browser", jsx: "automatic", target: "es2022", minify: false,
    outdir: join(staticRoot, "test"), define: { "process.env.NODE_ENV": '"production"', "import.meta.env": "{}" },
    alias: { "@topomare/rockdev-contracts": join(repository, "packages/contracts/src/index.ts") },
    plugins:[{name:'unused-vite-inline-workers',setup(bundler){
      bundler.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-worker'}));
      bundler.onLoad({filter:/.*/,namespace:'unused-worker'},()=>({contents:'export default class UnusedWorker { constructor(){throw Error("Worker is outside this browser proof")} }',loader:'js'}));
    }}],
  });
  const html = (await readFile(join(repository, "apps/rockdev-web", entry), "utf8"))
    .replace('/test/browser-workspace-discovery.tsx', '/test/browser-workspace-discovery.js')
    .replace('</head>', '<link rel="stylesheet" href="/test/browser-workspace-discovery.css"></head>');
  await writeFile(join(staticRoot, entry), html);
  for (const source of sources) assert.equal(hash(await readFile(join(repository, source.path))), source.sha256, "Source changed during build");
  await writeFile(join(output, "build.json"), JSON.stringify({ mode: "production", bundler: "esbuild", entry, sources,
    serviceWorker: false, unusedAuxiliaryWorkers: true }, null, 2) + "\n");
  process.exit(0);
}

const build = JSON.parse(await readFile(join(output, "build.json"), "utf8"));
const runtime = await mkdtemp(join(output, "browser-"));
const profile = join(runtime, "profile");
await mkdir(profile, { mode: 0o700 });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".pbf": "application/octet-stream", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const path = resolve(staticRoot, "." + decodeURIComponent(url.pathname));
    assert(path.startsWith(staticRoot + "/"), "Static path escaped the fixture");
    const bytes = await readFile(path).catch(async error => {
      if (!url.pathname.startsWith('/map-assets/fonts/')) throw error;
      return readFile(resolve(repository, "apps/rockdev-web/public", "." + url.pathname));
    });
    response.writeHead(200, { "content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(bytes);
  } catch { response.writeHead(404); response.end("Local fixture file absent"); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;
const browser = spawn("/usr/lib64/chromium-browser/chromium-browser", [...(process.env.ROCKDEV_BROWSER_HEADED==='1'?[]:["--headless=new"]), "--no-sandbox",
  "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--enable-webgl", "--disable-gpu-sandbox",
  "--use-gl=angle", "--use-angle=swiftshader", "--disable-background-networking", "--renderer-process-limit=1",
  "--num-raster-threads=1", "--disable-component-update", "--disable-sync", "--no-first-run",
  `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent-rockdev-test-bus" } });
let browserLog = "", socket, sequence = 0, online = true, summary = "503", mismatch, succeeded = false, terminalError;
const requests = [], errors = [], checks = [], pending = new Map();
browser.stderr.on("data", bytes => { if (browserLog.length < 65536) browserLog += bytes.toString(); });
const delay = ms => new Promise(done => setTimeout(done, ms));
async function eventually(fn, timeout = 20000) {
  const end = Date.now() + timeout; let cause;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { cause = error; } await delay(100); }
  throw cause ?? new Error("Browser assertion timed out");
}
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function fulfill(requestId, value, status = 200, type = "application/json") {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  await cdp("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: [
    { name: "Content-Type", value: type }, { name: "Cache-Control", value: "no-store" },
    { name: "Access-Control-Allow-Origin", value: "*" },
  ], body: bytes.toString("base64") });
}
// A tiny synthetic raster is sufficient: this tests real marker rendering and
// visibility state, not the imagery/terrain quality covered by other proofs.
const raster = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
async function intercept({ requestId, request }) {
  try {
    const url = new URL(request.url), path = url.pathname;
    if (url.origin === "https://browser-fixture.invalid" && /^\/tiles\/\d+\/\d+\/\d+\.png$/u.test(path)) {
      return await fulfill(requestId, raster, 200, "image/png");
    }
    assert.equal(url.origin, base, "The browser attempted a non-fixture destination");
    if(path==='/platform-api/v1/auth/session')return await fulfill(requestId,{user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Local browser regression actor'}});
    if (!path.startsWith("/api/")) return await cdp("Fetch.continueRequest", { requestId });
    assert.equal(request.method, "GET", "This regression never writes field or account data");
    requests.push({ path, query: url.search, online, summary, mismatch: mismatch ?? null });
    if (!online) return await cdp("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
    if(path==='/api/v1/rockdev/grouping-policy')return await fulfill(requestId,{schemaVersion:1,revision:1,
      distances:{sectorMetres:100,areaMetres:1000,regionMetres:10000},updatedAt:'2026-09-15T00:00:00.000Z',updatedBy:null});
    if(path==='/api/health/live')return await fulfill(requestId,{status:'ok'});
    if(path==='/api/v6/rockdev/search'){
      const query=RockdevSearchQueryV6Schema.parse(Object.fromEntries(url.searchParams));
      return await fulfill(requestId,RockdevSearchResponseV6Schema.parse({schemaVersion:6,
        contract:'topomare.rockdev.search.v6',query,
        rockdev:{state:query.scope==='GEOGRAPHIC'?'NOT_REQUESTED':'READY',entries:[],nextCursor:null,message:null},
        geographic:{state:query.scope==='ROCKDEV'?'NOT_REQUESTED':'READY',entries:query.scope!=='ROCKDEV'&&query.q.toLowerCase().includes('fixture')?
          [searchBeach]:[],nextCursor:null,message:null,snapshot:searchSnapshot,coverage:'PORTUGAL'}}));
    }
    if(path==='/api/v7/rockdev/browse')return await fulfill(requestId,{schemaVersion:2,
      contract:'topomare.rockdev.browse-page.v2',mode:url.searchParams.get('mode')??'TREE',
      nodes:[],nextCursor:null,filterCatalogVersion:1});
    if (path === "/api/v5/rockdev/detector/status") return await fulfill(requestId,
      summary === "503" ? { error: "Fixture summary unavailable" } : zeroStatus, summary === "503" ? 503 : 200);
    if(path==="/api/v1/rockdev/detector/learning-evidence")return await fulfill(requestId,learningEvidence);
    if (path === "/api/v6/rockdev/detector/candidates/map") {
      assert(Number(url.searchParams.get("east")) - Number(url.searchParams.get("west")) < 5);
      return await fulfill(requestId, { ...candidatePage, candidates: candidatePage.candidates.filter(c => !url.searchParams.get("kind") || c.candidateKind === url.searchParams.get("kind")) });
    }
    if (/^\/api\/v6\/rockdev\/detector\/candidates\/[a-f0-9-]+$/.test(path)) {
      const candidate = candidatePage.candidates.find(c => path.endsWith(`/${c.candidateId}`));
      return await fulfill(requestId, candidate ? bootstrapLead(candidate) : {error:"Unknown candidate"}, candidate ? 200 : 404);
    }
    if (path === "/api/v5/rockdev/detector/scenes") return await fulfill(requestId, {scenes:[]});
    if (path === "/api/v1/rockdev/scanning-plan") return await fulfill(requestId,
      {schemaVersion:1,executionId:null,revision:0,paused:false,pauseGeneration:0,manualPauseAfterCompletion:true,
        preview:null,stages:[],diagnostics:[],manualBatches:[]});
    if (path === "/api/v5/rockdev/detector/progress") return await fulfill(requestId, progress());
    if (path === "/api/v7/rockdev/detector/coverage") return await fulfill(requestId, emptyScanCoverage);
    if (path === "/api/v4/rockdev/map-layers") return await fulfill(requestId, emptyMapLayers);
    if (path === "/api/v4/rockdev/map-catalog") return await fulfill(requestId,
      mismatch === "catalog" ? { ...catalog, schemaVersion: 3, contract: "topomare.rockdev.map-catalog.v3" } : catalog);
    if (path === "/api/v5/rockdev/workspace-bootstrap") return await fulfill(requestId,
      mismatch === "bootstrap" ? { ...bootstrap, schemaVersion: 3, contract: "topomare.rockdev.bootstrap.v3" } : bootstrap);
    if (path === "/api/v7/rockdev/places/viewport") return await fulfill(requestId, places);
    if (path === "/api/v1/rockdev/map-nodes/viewport") return await fulfill(requestId,{schemaVersion:1,
      contract:'topomare.rockdev.map-nodes.v1',nodes:[],places:places.places,truncated:places.truncated});
    if (path === "/api/v4/rockdev/coverage") return await fulfill(requestId, coverage);
    if (path === "/api/v4/rockdev/coverage/status") return await fulfill(requestId, coverageStatus);
    if (path === "/api/v1/rockdev/geography") return await fulfill(requestId, await geographyFixture());
    throw new Error(`Unrecognized API fixture: ${path}`);
  } catch (error) {
    if (String(error).includes("Invalid InterceptionId")) return;
    errors.push(String(error));
    await cdp("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" }).catch(() => undefined);
  }
}
const switchSelector = '[aria-label="Show discovery candidates"]';
async function facts() {
  return evaluate(`(() => { const s = document.querySelector(${JSON.stringify(switchSelector)}), m = window.workspaceDiscoveryFixture?.map;
    return { checked: s?.getAttribute('aria-checked'), disabled: s?.disabled,
      message: document.querySelector('#detector-layer-message')?.textContent ?? '', online: navigator.onLine,
      rendered: m?.getLayer('rockdev-detector-candidates') ? m.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).map(f => f.properties) : [],
      clusters: m?.getLayer('rockdev-detector-clusters') ? m.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).map(f=>f.properties) : [],
      mapErrors: window.workspaceDiscoveryFixture?.mapErrors ?? [] }; })()`);
}
async function click(selector) {
  await evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({block:'center'})`);
  await delay(150);
  const point = await eventually(() => evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) return false;
    const r=e.getBoundingClientRect(), x=r.x+r.width/2, y=r.y+r.height/2, top=document.elementFromPoint(x,y);
    return top && (top===e || e.contains(top)) ? {x,y} : false; })()`));
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
}
const candidateRequests = () => requests.filter(r => r.path.endsWith("/candidates/map")).length;
const statusRequests = () => requests.filter(r => r.path.endsWith("/detector/status")).length;
async function settle(expected, count) {
  return eventually(async () => { const value = await facts();
    return value.checked === String(expected) && value.disabled === false && value.rendered.length === count && value; });
}
async function record(name, screenshot = false) {
  const value = await facts(); checks.push({ name, facts: value, candidateRequests: candidateRequests(), statusRequests: statusRequests() });
  if (screenshot) {
    const image = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(join(runtime, `${name}.png`), Buffer.from(image.data, "base64"));
  }
  console.log(JSON.stringify({ check: name, passed: true }));
}
async function reconnect() {
  online = true;
  await cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await eventually(() => evaluate("navigator.onLine"));
}
async function disconnect() {
  online = false;
  await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await eventually(async () => { const value = await facts(); return !value.online && value.disabled && value.rendered.length === 0; });
}
try {
  const debugPort = await eventually(async () => Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]));
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json()).then(targets => targets.find(t => t.type === "page"));
  assert.equal(await readFile(`/proc/${browser.pid}/cgroup`, "utf8"), await readFile(`/proc/${process.pid}/cgroup`, "utf8"), "Browser escaped runner resource scope");
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, "open");
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) { const waiter = pending.get(message.id); pending.delete(message.id); message.error ? waiter?.reject(new Error(JSON.stringify(message.error))) : waiter?.resolve(message.result); }
    else if (message.method === "Fetch.requestPaused") void intercept(message.params);
    else if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails));
  };
  await cdp("Runtime.enable"); await cdp("Page.enable"); await cdp("Network.enable");
  await cdp("Page.addScriptToEvaluateOnNewDocument",{source:`localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'en'}));`});
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1400, height: 950, deviceScaleFactor: 1, mobile: false });
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await cdp("Page.navigate", { url: `${base}/${entry}` });
  await settle(true, 3);
  const routeFreeView=async()=>evaluate(`(() => {const map=window.workspaceDiscoveryFixture?.map;
    const body=document.body.innerText;
    return {routeSource:!!map?.getSource('rockdev-navigation'),trailSource:!!map&&Object.keys(map.getStyle()?.sources??{}).some(id=>id.includes('portugal-trails')),
      zoomControls:!!document.querySelector('.maplibregl-ctrl-zoom-in'),search:!!document.querySelector('input[aria-label="Search Rockdev places, towns, beaches and points of interest"]'),
      routeActions:/\\bNavigate\\b|Set navigation start|Routing unavailable|Navigation route|Stop navigation/.test(body)};})()`);
  const desktop=await eventually(async()=>{const value=await routeFreeView();return value.trailSource?value:false;});
  assert.deepEqual(desktop,{routeSource:false,trailSource:true,zoomControls:true,search:true,routeActions:false});
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:2,mobile:true});
  await delay(300);
  const mobile=await routeFreeView();
  assert.deepEqual(mobile,{routeSource:false,trailSource:true,zoomControls:true,search:true,routeActions:false});
  await cdp('Emulation.setDeviceMetricsOverride',{width:1400,height:950,deviceScaleFactor:1,mobile:false});
  assert(requests.every(request=>!/national-routing|trail-routing|\\.pbf$/u.test(request.path)),
    'Map browsing must not request a routing graph');
  await record('desktop-and-mobile-map-retain-trails-controls-search-without-navigation',true);
  if(mode==='run-route'){
    assert.equal(errors.length,0,JSON.stringify(errors));
    assert.equal((await facts()).mapErrors.length,0,JSON.stringify((await facts()).mapErrors));
    succeeded=true;
  }else{
  assert(candidateRequests()>0,"Candidates must load by default on each page load");
  await click('.rockdev-map-legend > summary');
  await eventually(() => evaluate("document.querySelector('.rockdev-map-legend')?.open"));
  await click('.rockdev-map-legend > summary');
  assert.match((await facts()).message, /summary is unavailable/);
  await record("status-503-keeps-three-visible-candidates", true);
  await click('.rockdev-map-legend > summary');
  await eventually(() => evaluate("document.querySelector('.rockdev-map-legend')?.open"));
  await click(switchSelector); await settle(false, 0);
  const offRequests = candidateRequests(), beforeRefresh = statusRequests();
  await click('[aria-label="Refresh discovery candidates"]');
  await eventually(() => statusRequests() > beforeRefresh); await delay(500); await settle(false, 0);
  assert.equal(candidateRequests(), offRequests, "Summary refresh must not fetch disabled candidates");
  await record("user-off-survives-503-refresh");
  const beforeZeroSummary = statusRequests();
  summary = "zero";
  await click('[aria-label="Refresh discovery candidates"]');
  await eventually(async () => statusRequests() > beforeZeroSummary && (await facts()).message === "");
  await settle(false, 0); assert.equal(candidateRequests(), offRequests);
  await click(switchSelector); await settle(true, 3);
  assert(candidateRequests() > offRequests, "Switch-on must load candidates despite zero summary");
  assert(!(await facts()).message.includes("No candidates yet"), "Visible viewport candidates must not be described as absent by a stale zero summary");
  await record("zero-summary-still-allows-three-candidates", true);
  await disconnect(); await record("offline-disables-switch-and-hides-candidates");
  await reconnect(); await settle(true, 3); await record("reconnect-restores-user-on");
  await click(switchSelector); await settle(false, 0); const offBeforeReconnect = candidateRequests();
  await disconnect(); await reconnect(); await settle(false, 0); await delay(600);
  assert.equal(candidateRequests(), offBeforeReconnect, "Reconnect must preserve off and avoid candidate requests");
  await record("reconnect-preserves-user-off", true);
  await cdp("Page.reload",{ignoreCache:true});await settle(true,3);await record("page-reload-restores-default-on");
  for (const resource of ["bootstrap", "catalog"]) {
    mismatch = resource;
    if (resource === "catalog") await cdp("Page.reload", {ignoreCache:true});
    else await click('[aria-label="Refresh locations"]');
    await eventually(() => evaluate(`!![...document.querySelectorAll('[data-ui=alert]')].find(a => a.querySelector('[data-ui=alert] > div:first-of-type > div:first-child')?.textContent === 'Update Rockdev')`));
    const banner = await evaluate(`(() => { const a=[...document.querySelectorAll('[data-ui=alert]')].find(a=>a.querySelector('[data-ui=alert] > div:first-of-type > div:first-child')?.textContent==='Update Rockdev');
      return {text:a.innerText,button:[...a.querySelectorAll('button')].some(b=>b.textContent==='Update Rockdev'&&!b.disabled),body:document.body.innerText}; })()`);
    assert(banner.button); assert.match(banner.text, /Protected field drafts will be kept/);
    assert(!/ZodError|invalid_literal|invalid_type|expected.*received/iu.test(banner.body), "Schema internals leaked into UI");
    await record(`${resource}-contract-mismatch-offers-friendly-update`, true);
    mismatch = undefined;
    if (resource === "catalog") await cdp("Page.reload", {ignoreCache:true});
    else await click('[aria-label="Refresh locations"]');
    await eventually(() => evaluate(`![...document.querySelectorAll('[data-ui=alert] > div:first-of-type > div:first-child')].some(a=>a.textContent==='Update Rockdev')`));
    if(resource==='catalog'){
      await settle(true,3);
    }
    await settle(true, 3);
    assert(await evaluate("![...document.querySelectorAll('[data-ui=alert] > div:first-of-type > div:first-child')].some(a=>['Workspace unavailable','Rockdev request failed'].includes(a.textContent))"), "A recovered bootstrap must not leave a stale error alert");
  }
  if (!(await evaluate("document.querySelector('.rockdev-map-legend')?.open")))
    await click('.rockdev-map-legend > summary');
  const symbols = await facts();
  // Both direct kinds share the boulder artwork; the scouting area has its own.
  assert.equal(new Set(symbols.rendered.map(f => f.iconId)).size, 2);
  assert.equal(new Set(symbols.rendered.map(f => f.color)).size, 2);
  assert.equal(new Set(symbols.rendered.map(f => f.reviewColor)).size, 1);
  await click('.rockdev-map-legend details > summary');
  const legendGroups=await evaluate(`(() => {const root=document.querySelector('.rockdev-map-legend');
    return [...root.querySelectorAll('[role="group"]')].map(e=>({label:e.getAttribute('aria-label'),text:e.textContent}));})()`);
  assert.equal(legendGroups.length,2);
  assert.equal(legendGroups[0].label,'Boulder candidates');
  assert(legendGroups[0].text.includes('Boulder')&&!legendGroups[0].text.includes('Rock cluster'));
  assert.equal(legendGroups[1].label,'Search-area candidates');
  assert(['Rock cluster','Rockfall receiving area','Exposed bedrock'].every(label=>legendGroups[1].text.includes(label)));
  await click('nav[aria-label="Side panel sections"] button:first-child');
  await eventually(() => evaluate("[...document.querySelectorAll('[data-ui=collapse-header]')].some(e=>e.textContent.includes('Map sources & provider health'))"));
  await evaluate("[...document.querySelectorAll('[data-ui=collapse-header]')].find(e=>e.textContent.includes('Map sources & provider health')).click()");
  await eventually(() => evaluate("document.querySelector('[aria-label=\"Map sources\"]')?.textContent.includes('2 of 2 registered scan jobs completed')"));
  await record("distinct-kind-silhouettes-and-separate-review-badges", true);
  candidatePage.candidates.forEach(c => { c.location.coordinates = [-9.09066, 38.44043]; });
  await click('[aria-label="Refresh locations"]');
  await evaluate("window.clusterPointerClicks=0;window.workspaceDiscoveryFixture.map.on('click',()=>window.clusterPointerClicks++)");
  let lastGroup;
  for(let attempt=0;attempt<3;attempt++){
    const group = await eventually(() => evaluate(`(() => { const m=window.workspaceDiscoveryFixture.map;
      const f=m.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).find(f=>f.properties.point_count===3);
      if(!f)return false;const p=m.project(f.geometry.coordinates),r=m.getCanvas().getBoundingClientRect();return{x:r.x+p.x,y:r.y+p.y}; })()`));
    lastGroup=group;
    await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...group, button: "left", clickCount: 1 });
    await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...group, button: "left", clickCount: 1 });
    if(await evaluate("document.querySelectorAll('[aria-label=\"Nearby discovery candidates\"] li').length===3"))break;
    await delay(250);
  }
  if(!(await evaluate("document.querySelectorAll('[aria-label=\"Nearby discovery candidates\"] li').length===3")))
    throw new Error(`Cluster pointer missed: ${JSON.stringify({group:lastGroup,diagnostic:await evaluate(`(() => ({clicks:window.clusterPointerClicks,zoom:window.workspaceDiscoveryFixture.map.getZoom(),top:document.elementFromPoint(${lastGroup.x},${lastGroup.y})?.outerHTML.slice(0,200)}))()` )})}`);
  await eventually(() => evaluate("document.querySelectorAll('[aria-label=\"Nearby discovery candidates\"] li').length===3"));
  const chooser = await evaluate("document.querySelector('[aria-label=\"Nearby discovery candidates\"]').textContent");
  for(const label of ['Boulder candidate','Rockfall from adjacent cliff','Short cliff · gentle base','Direct boulder detection','Plausible location to find boulders'])assert(chooser.includes(label));
  await record("overlapping-three-kinds-remain-individually-selectable", true);
  const shortCliffDetailPath='/candidates/'+initialCandidatePage.candidates[2].candidateId;
  for(let attempt=0;attempt<3&&!requests.some(r=>r.path.endsWith(shortCliffDetailPath));attempt++){
    if(!(await evaluate("!!document.querySelector('[aria-label=\"Nearby discovery candidates\"]')"))){
      await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...lastGroup, button: "left", clickCount: 1 });
      await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...lastGroup, button: "left", clickCount: 1 });
      await eventually(() => evaluate("document.querySelectorAll('[aria-label=\"Nearby discovery candidates\"] li').length===3"));
    }
    await click('button[aria-label^="Inspect Short cliff · gentle base "]');
    await delay(350);
  }
  await eventually(() => requests.some(r=>r.path.endsWith(shortCliffDetailPath)));
  await eventually(() => evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).some(f=>f.properties.selectedCount===1)"));
  await record("chooser-selects-exact-short-cliff-id-and-highlights-group");
  await click('.workspace-detail-panel:not([hidden]) .workspace-panel-heading button');
  await eventually(() => evaluate("!document.querySelector('.workspace-detail-panel:not([hidden])')"));
  if (!(await evaluate("document.querySelector('.rockdev-map-legend')?.open")))
    await click('.rockdev-map-legend > summary');
  if (!(await evaluate("document.querySelector('.legend-feature-filters')?.open")))
    await click('.legend-feature-filters > summary');
  await click('[aria-label="Show Short cliff objects"]');
  await click('[aria-label="Show Rockfall area objects"]');
  await settle(true, 1);
  assert.equal((await facts()).rendered[0].candidateKind, 'BOULDER');
  await record("visible-kind-filter-isolates-boulder-without-deleting-neighbors", true);
  const lead = await eventually(() => evaluate(`(() => {const m=window.workspaceDiscoveryFixture.map;
    const f=m.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).find(f=>f.properties.candidateKind==='BOULDER');
    if(!f)return false;const p=m.project(f.geometry.coordinates),r=m.getCanvas().getBoundingClientRect();return{x:r.x+p.x,y:r.y+p.y};})()`));
  await cdp("Input.dispatchMouseEvent",{type:"mousePressed",...lead,button:"left",clickCount:1});
  await cdp("Input.dispatchMouseEvent",{type:"mouseReleased",...lead,button:"left",clickCount:1});
  await eventually(()=>evaluate("[...document.querySelectorAll('.workspace-detail-panel:not([hidden]) [data-ui=alert] > div:first-of-type > div:first-child')].some(e=>e.textContent==='Unverified imagery lead')"));
  assert(await evaluate("document.querySelector('.workspace-detail-panel:not([hidden])').textContent.includes('has not established that this object is rock')"));
  await record("bootstrap-image-lead-is-explicitly-unverified",true);
  await click('.workspace-detail-panel:not([hidden]) .workspace-panel-heading button');
  await eventually(()=>evaluate("!document.querySelector('.workspace-detail-panel:not([hidden])')"));
  if (!(await evaluate("document.querySelector('.rockdev-map-legend')?.open")))
    await click('.rockdev-map-legend > summary');
  if (!(await evaluate("document.querySelector('.legend-feature-filters')?.open")))
    await click('.legend-feature-filters > summary');
  await click('[aria-label="Show Short cliff objects"]');
  await click('[aria-label="Show Rockfall area objects"]');
  await eventually(() => evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-detector-clusters']}).some(f=>f.properties.point_count===3)"));
  await record("clearing-kind-filter-restores-all-three-overlapping-candidates");
  coverageStatus.viewport = { state: "PROCESSED", total: 0, completed: 0, acquisitionTotal: 1, acquisitionCompleted: 1 };
  await click('[aria-label="Show discovery candidates"]');
  await disconnect(); await reconnect();
  await eventually(() => evaluate("document.querySelector('.discovery-view-status')?.textContent.includes('No discovery survey is registered in this view.')"));
  await eventually(() => evaluate("document.querySelector('[aria-label=\"Map sources\"]')?.textContent.includes('0 registered discovery sources · 0 discovery jobs queued.')"));
  await eventually(() => evaluate("!document.body.innerText.includes('Map catalog is unavailable')"));
  await record("completed-acquisition-is-not-misreported-as-scanned-coverage", true);
  await eventually(()=>evaluate("[...document.querySelectorAll('[data-ui=checkbox]')].some(e=>e.textContent==='Show candidates needing review / exclusions')"));
  await evaluate("[...document.querySelectorAll('[data-ui=checkbox]')].find(e=>e.textContent==='Show candidates needing review / exclusions').querySelector('input').click()");
  const reviewStart=requests.length;
  await click(switchSelector);
  await eventually(()=>requests.slice(reviewStart).some(r=>r.path.endsWith('/candidates/map')&&new URLSearchParams(r.query).get('includeExcluded')==='true'));
  await record("review-exclusions-toggle-requests-review-leads",true);
  await evaluate("[...document.querySelectorAll('nav[aria-label=\"Views\"] button')].find(tab=>tab.textContent.trim()==='List')?.click()");
  await eventually(()=>evaluate("!!document.querySelector('.place-inventory-mode')"));
  await evaluate(`(() => {const input=document.querySelector('input[aria-label="Search Rockdev places, towns, beaches and points of interest"]');
    if(!input)throw Error('Global place search is missing');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Fixture');
    input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await eventually(()=>evaluate("!document.querySelector('.place-inventory-mode')"));
  await eventually(()=>evaluate("[...document.querySelectorAll('button')].some(button=>button.textContent.trim()==='Fixture beach')"));
  await click('section[aria-label="Place search results"] button[data-variant=link]');
  await eventually(()=>evaluate(`(() => {const m=window.workspaceDiscoveryFixture.map,c=m?.getCenter();
    return c&&Math.abs(c.lng+9.08)<.001&&Math.abs(c.lat-38.45)<.001&&
      !!document.querySelector('.maplibregl-marker[aria-label="Map place: Fixture beach"]');})()`));
  await record('global-beach-search-result-moves-the-real-workspace-map',true);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal((await facts()).mapErrors.length, 0, JSON.stringify((await facts()).mapErrors));
  succeeded = true;
  }
} catch (error) {
  terminalError = String(error);
  try { await writeFile(join(runtime, "failure-state.json"), JSON.stringify({ facts: await facts(), body: await evaluate("document.body.innerText") }, null, 2)); } catch {}
} finally {
  socket?.close(); for (const waiter of pending.values()) waiter.reject(new Error("Browser regression ended")); pending.clear();
  browser.kill("SIGTERM"); await Promise.race([once(browser, "exit"), delay(3000)]);
  if (browser.exitCode === null && browser.signalCode === null) { browser.kill("SIGKILL"); await once(browser, "exit"); }
  await new Promise(done => server.close(done));
  await writeFile(join(runtime, "chromium.log"), browserLog);
  const report = { passed: succeeded, terminalError, checks, requests, errors, build, runtime,
    syntheticActorOnly: true, externalNetworkAllowed: false, fieldWrites: 0, browserCleanedUp: true,
    scope: "Real Workspace, offline provider, controls and MapLibre candidate rendering; mocked API and synthetic raster. PWA lifecycle and backend persistence are separately verified." };
  await writeFile(join(runtime, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ passed: succeeded, report: join(runtime, "report.json"), terminalError }));
}
if (!succeeded) process.exitCode = 1;
