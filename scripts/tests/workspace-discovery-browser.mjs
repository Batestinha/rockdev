import {coordinateRequestFixture,coordinateOverlayCatalog} from './workspace-coordinate-fixture.mjs';
// Development only. Build and browser phases run sequentially in bounded scopes.
// Example (from repository root):
// node --import tsx scripts/tests/workspace-discovery-browser.mjs build /absolute/proof
// node --import tsx scripts/tests/workspace-discovery-browser.mjs run /absolute/proof
import { photoTopoFixture, fixtureSession } from "./photo-topo-browser-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile, stat, rm } from "node:fs/promises";
import { isAbsolute, join, resolve, extname } from "node:path";
import {workspaceReadFixture,reviewCandidate,reviewedPlace,candidatePage,zeroStatus,learningEvidence,bootstrap as baseBootstrap,catalog,places,coverage,coverageStatus} from "./workspace-discovery-fixtures.mjs";
import {rasterMapLayers} from './map-layer-fixture.ts';
import {phoneRequestFixture,phoneSector} from './workspace-phone-fixtures.mjs';
import {isolatedBrowserHeaders,workspaceDrawpileBoundary} from './workspace-drawpile-boundary.mjs';
import {geographyFixture} from './geography-fixture.mjs';
import {currentScannerDetectorStatus} from './workspace-current-scanning-fixture.mjs';
import {RockdevMapCatalogV6Schema,RockdevBrowsePageV2Schema,RockdevPlaceDetailV6Schema,RockdevAccessPlaceResponseV3Schema,ScanningPlanSchema,ScanningPlanStatusSchema,rockdevPlacePageScope,contractMapNodeV1,buildMapNodesV1,
  Map3DConfigurationSchema,ScanningSelectionListSchema,ScanningSourceListSchema,RockdevGroupingPolicyPreviewRequestV1Schema,
  DEFAULT_CONTAINER_BOUNDARY_COLORS,RockdevMapAppearanceUpdateV1Schema,
  RockdevGroupingPolicyPreviewV1Schema,RockdevGroupingPolicyApplyRequestV1Schema,RockdevGroupingPolicyApplyResponseV1Schema} from '@topomare/rockdev-contracts';

const fixtureRole=process.env.ROCKDEV_FIXTURE_ROLE??"full";
assert(["full","viewer","operator","admin"].includes(fixtureRole),"Synthetic role is invalid");
const capabilities=fixtureRole==="viewer"?baseBootstrap.capabilities:{...baseBootstrap.capabilities,
  canCreate:true,canAddBoulder:true,canTransition:true,canAddPhoto:true,canDrawTopo:true,
  ...(fixtureRole==="admin"?{canAdmin:true,canCurate:true,canEditAccess:true}:{}),
  ...(fixtureRole==="full"?{canAdmin:true}:{})};
const bootstrap={...baseBootstrap,capabilities};
const fixtureBoulderId='30000000-0000-4000-8000-000000000099';
const fixtureBoulder={...reviewedPlace({name:'Fixture boulder',lifecycle:'DEVELOPMENT_STARTED'}),placeId:fixtureBoulderId};
const scanningSeed=ScanningPlanSchema.parse({schemaVersion:1,name:'Fixture scanning plan',origin:[-9.04,38.47],manual:{},
  requiredModalities:['LIDAR'],stages:[{id:'10000000-0000-4000-8000-000000000001',parentId:null,name:'Fixture coverage',
    kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}]});
const scanningStatus=()=>ScanningPlanStatusSchema.parse({schemaVersion:1,executionId:null,revision:0,paused:false,pauseGeneration:0,
  preview:null,stages:[],diagnostics:[],manualBatches:[]});
const [mode, output] = process.argv.slice(2);
assert(["build", "run", "smoke", "role", "coverage", "layout", "phone", "regressions", "navigation", "presentation", "creation", "coordinates", "journey"].includes(mode) && output && isAbsolute(output), "Explicit mode and absolute isolated output are required");
const exploration=mode==='journey'?(await import('./workspace-exploration-fixture.mjs')).createExplorationFixture(fixtureRole):undefined;
const navigationFixtures=mode==='navigation'?await import('./workspace-map-navigation-fixtures.mjs'):undefined;
const regressionFixtures=['regressions','phone','presentation'].includes(mode)?await import('./workspace-ui-regression-fixtures.mjs'):undefined;
const repository = resolve(import.meta.dirname, "../..");
const staticRoot = join(output, "static");
const entry = "test/browser-workspace-discovery.html";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const sourceDirectories=['apps/rockdev-web/src','packages/contracts/src','packages/web-ui/src','packages/ui/src','scripts/tests'];
async function currentSourcePaths(){
  const paths=[];
  for(const directory of sourceDirectories)for(const relative of await readdir(join(repository,directory),{recursive:true}))
    if(/\.(?:ts|tsx|mjs|css|json)$/u.test(relative))paths.push(directory+'/'+relative);
  return paths.sort();
}
await mkdir(output, { recursive: true, mode: 0o700 });
if (mode === "build") {
  const { build } = await import("vite");
  const {default:react}=await import('@vitejs/plugin-react');
  const {default:tailwindcss}=await import('@tailwindcss/vite');
  const nestedUpdateDiagnostics=process.env.ROCKDEV_TEST_REACT_LOOP_DIAGNOSTICS==='1';
  const {instrumentReactNestedUpdates}=await import('./workspace-react-diagnostics.mjs');
  const nestedDiagnosticPlugin={name:'fixture-only-nested-update-diagnostic',enforce:'pre',transform(code,id){
    if(id.endsWith('/react-dom-client.production.js'))return instrumentReactNestedUpdates(code);
  }};
  assert(!(await stat(staticRoot).catch(() => undefined)), "Keep every earlier build attempt");
  const sourceFiles = ["package.json", "package-lock.json", "apps/rockdev-web/package.json", "packages/web-ui/package.json", "scripts/tests/photo-topo-browser-fixture.mjs", "apps/rockdev-web/src/PhotoUploads.tsx", "apps/rockdev-web/src/photo-upload-queue.ts", "apps/rockdev-web/src/BoulderPhotoUploads.tsx", "apps/rockdev-web/src/RockdevMediaPanel.tsx", "apps/rockdev-web/src/media-api.ts", "apps/rockdev-web/src/config.ts","apps/rockdev-web/src/RockdevWorkspace.tsx", "apps/rockdev-web/src/CandidatePlaceReview.tsx", "apps/rockdev-web/src/PlaceDiscoverySource.tsx", "apps/rockdev-web/src/DetectorReviewPanel.tsx", "apps/rockdev-web/src/detector-review-api.ts", "apps/rockdev-web/src/presentation-registry.ts", "packages/contracts/src/rockdev-discovery.ts", "packages/contracts/src/rockdev-places.ts", "apps/rockdev-web/src/MapContextMenu.tsx",
    "apps/rockdev-web/src/workspace-map-layers.ts", "apps/rockdev-web/src/useMapLayers.ts", "apps/rockdev-web/src/map-raster-layers.ts", "apps/rockdev-web/src/PlaceMap.tsx", "apps/rockdev-web/src/RasterLayerPanel.tsx", "packages/web-ui/src/shell.tsx", "apps/rockdev-web/src/MapLayerControl.tsx",
    "apps/rockdev-web/src/LnegSheetLegendDrawer.tsx", "apps/rockdev-web/src/geology-context-api.ts", "apps/rockdev-web/src/actor-labels-api.ts", "apps/rockdev-web/src/PlaceInventory.tsx", "apps/rockdev-web/src/inventory-row-model.ts", "apps/rockdev-web/src/workspace-location.ts",
    "apps/rockdev-web/src/OsmLayerControls.tsx", "apps/rockdev-web/src/osm-overlay-features.ts", "apps/rockdev-web/test/osm-fixture.ts", "apps/rockdev-web/src/RockdevOfflineContext.tsx", "apps/rockdev-web/src/connected-draft-store.ts", "apps/rockdev-web/src/server-contract.ts",
    "apps/rockdev-web/test/browser-workspace-discovery.tsx", "apps/rockdev-web/test/label-browser-proof.ts", "scripts/tests/workspace-discovery-fixtures.mjs",
    "scripts/tests/workspace-discovery-browser.mjs", "scripts/tests/workspace-scan-grid-fixtures.json", "scripts/tests/workspace-grid-background.png",
    "apps/rockdev-web/src/discovery-coverage-layer.ts", "apps/rockdev-web/src/useDiscoveryProgress.ts",
    "apps/rockdev-web/src/priority-selection.ts", "apps/rockdev-web/src/use-priority-selection.ts", "apps/rockdev-web/src/DiscoveryScanControls.tsx", "apps/rockdev-web/src/PriorityRulesPanel.tsx",
    "apps/rockdev-web/src/LiveDetectionActivity.tsx", "apps/rockdev-web/src/DiscoveryProgressPanel.tsx", "apps/rockdev-web/src/DownloadLifecycle.tsx", "apps/rockdev-web/src/MapLegend.tsx", "apps/rockdev-web/src/map-vector-filter.ts", "apps/rockdev-web/src/styles.css"];
  const sources = await Promise.all(sourceFiles.map(async path => ({ path, sha256: hash(await readFile(join(repository, path))) })));
  for(const path of ['scripts/tests/workspace-phone-checks.mjs','scripts/tests/workspace-phone-fixtures.mjs',
    'apps/rockdev-web/src/MobilePanelResizeHandle.tsx','apps/rockdev-web/src/CharacteristicFilterControl.tsx',
    'apps/rockdev-web/src/SharedApproachPanel.tsx','apps/rockdev-web/src/ApproachMap.tsx','apps/rockdev-web/src/ApproachDrawingEditor.tsx',
    'apps/rockdev-web/src/RockdevOfflinePanel.tsx','apps/rockdev-web/src/NationalMapPackPanel.tsx','apps/rockdev-web/src/language.tsx',
    'scripts/tests/workspace-ui-regression-fixtures.mjs','scripts/tests/workspace-ui-regression-checks.mjs',
    'scripts/tests/workspace-map-navigation-fixtures.mjs','scripts/tests/workspace-map-navigation-checks.mjs',
    'apps/rockdev-web/src/map-selection-history.ts','apps/rockdev-web/src/map-place-priority.ts','apps/rockdev-web/src/WorkspacePanel.tsx'])
    sources.push({path,sha256:hash(await readFile(join(repository,path)))});
  // Freeze all application-owned inputs, including newly introduced shared
  // presentation/hierarchy/hit modules, not just the historical handpicked list.
  const recorded=new Set(sources.map(source=>source.path));
    for(const path of await currentSourcePaths()){
      if(recorded.has(path))continue;
      sources.push({path,sha256:hash(await readFile(join(repository,path)))});recorded.add(path);
    }
  // Use the application bundler so inline workers have the real browser entry.
  await build({root:join(repository,'apps/rockdev-web'),configFile:false,publicDir:false,worker:{format:'es'},plugins:[...(nestedUpdateDiagnostics?[nestedDiagnosticPlugin]:[]),tailwindcss(),react()],
    resolve:{alias:{'@topomare/rockdev-contracts':join(repository,'packages/contracts/src/index.ts')}},
    build:{outDir:staticRoot,emptyOutDir:false,target:'es2022',sourcemap:process.env.ROCKDEV_TEST_SOURCE_MAP==='1',rollupOptions:{input:join(repository,'apps/rockdev-web',entry)}}});
  await writeFile(join(staticRoot, 'drawpile.html'), '<!doctype html><title>Synthetic editor boundary</title><p>Editor launch reached the loopback fixture.</p>');
  for (const source of sources) assert.equal(hash(await readFile(join(repository, source.path))), source.sha256, "Source changed during build");
  assert((await currentSourcePaths()).every(path=>recorded.has(path)), 'Source files were added during the fixture build');
  await writeFile(join(output, "build.json"), JSON.stringify({ mode: "production", bundler: "vite", entry, sources,
    serviceWorker: false, inlineWorkersBundled: true,nestedUpdateDiagnostics,offlineFieldEnabled:process.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED==='true',
    sharedApproachesEnabled:process.env.VITE_ROCKDEV_SHARED_APPROACHES_ENABLED==='true',drawpileModalEnabled:process.env.VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED==='true' }, null, 2) + "\n");
  process.exit(0);
}

const build = JSON.parse(await readFile(join(output, "build.json"), "utf8"));
async function sourceChanges(){
  const changed=[],recorded=new Set(build.sources.map(source=>source.path));
  for(const source of build.sources){
    const bytes=await readFile(join(repository,source.path)).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
    if(!bytes||hash(bytes)!==source.sha256)changed.push(source.path);
  }
  for(const path of await currentSourcePaths())if(!recorded.has(path))changed.push(path);
  return changed;
}
const changedBefore=await sourceChanges(),requireFrozen=process.env.ROCKDEV_TEST_REQUIRE_FROZEN==='1';
assert(!requireFrozen||changedBefore.length===0,'Source changed since the fixture build: '+changedBefore.join(', '));
const runtime = await mkdtemp(join(output, "browser-"));
const profile = join(runtime, "profile");
await writeFile(join(runtime,"resources.json"),JSON.stringify({owner:"workspace-discovery-browser",transient:[profile]},null,2)+"\n");
await mkdir(profile, { mode: 0o700 });
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
  ".png": "image/png", ".pbf": "application/octet-stream", ".woff2": "font/woff2" };
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    if(/^\/api\/v11\/rockdev\/places\/[0-9a-f-]+\/events$/u.test(url.pathname)){
      response.writeHead(200,{...isolatedBrowserHeaders,'content-type':'text/event-stream','cache-control':'no-cache'});
      response.write(': local exploration stream\n\n');return;
    }
    const path = resolve(staticRoot, "." + decodeURIComponent(url.pathname));
    assert(path.startsWith(staticRoot + "/"), "Static path escaped the fixture");
    const bytes = await readFile(path).catch(async error => {
      if (!url.pathname.startsWith('/map-assets/fonts/')) throw error;
      return readFile(resolve(repository, "apps/rockdev-web/public", "." + url.pathname));
    });
    response.writeHead(200, { ...isolatedBrowserHeaders,"content-type": types[extname(path)] ?? "application/octet-stream", "cache-control": "no-store" });
    response.end(bytes);
  } catch { response.writeHead(404); response.end("Local fixture file absent"); }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const base = `http://127.0.0.1:${server.address().port}`;
const drawpileBoundary=workspaceDrawpileBoundary(base);
const browser = spawn(process.env.ROCKDEV_TEST_CHROMIUM ?? "/usr/lib64/chromium-browser/chromium-browser", [...(process.env.ROCKDEV_BROWSER_HEADED==='1'?[]:["--headless=new"]), "--no-sandbox",
  ...(process.env.ROCKDEV_BROWSER_HEADED==='1'?['--window-size=1440,1000','--window-position=460,20']:[]),
  "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--enable-webgl", "--disable-gpu-sandbox",
  "--use-gl=angle", "--use-angle=swiftshader", "--disable-background-networking", "--renderer-process-limit=1",
  "--num-raster-threads=1", "--disable-component-update", "--disable-sync", "--no-first-run",
  `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent-rockdev-test-bus" } });
let browserLog = "", socket, sequence = 0, online = true, summary = "503", mismatch, succeeded = false, terminalError,phoneAutomation,phonePage,mainFrameId,mainContextId;
const requests = [], errors = [], checks = [], pending = new Map();
let automaticScanning=true, paused=false, manualCells=[], gridScenario=false, downloadScenario=false;
let linkedPlace,manualPlace,reviewAttempts=0;
let groupingRevision=1,groupingDistances={sectorMetres:50,areaMetres:500,regionMetres:5000};
let mapAppearance={schemaVersion:1,revision:1,containerColors:{...DEFAULT_CONTAINER_BOUNDARY_COLORS},updatedAt:'2026-10-10T12:00:00.000Z',updatedBy:null};
const groupingChanges=Object.fromEntries(['SECTOR','AREA','REGION'].map(kind=>[kind,{created:1,retired:0,movedMembers:2}]));
let rulesRevision=0,previewRules=[],selectionOversized=false;
// Native PT-TM06 square vertices generated by isolated PostGIS, without live data.
const scanGrid=JSON.parse(await readFile(join(repository,'scripts/tests/workspace-scan-grid-fixtures.json'),'utf8'));
const nativeCells=scanGrid.filter(c=>c.size===512);
function selectionFixture(body){
  const coords=body.point?[body.point]:body.geometry.coordinates[0],xs=coords.map(p=>p[0]),ys=coords.map(p=>p[1]);
  const cells=nativeCells.filter(c=>{const xy=c.geometry.coordinates[0];return Math.min(...xy.map(p=>p[0]))<=Math.max(...xs)&&Math.max(...xy.map(p=>p[0]))>=Math.min(...xs)&&Math.min(...xy.map(p=>p[1]))<=Math.max(...ys)&&Math.max(...xy.map(p=>p[1]))>=Math.min(...ys);}).map(c=>({x:c.i,y:c.j,id:`512:${c.i}:${c.j}`,geometry:c.geometry}));
  return {count:selectionOversized?101:cells.length,limit:100,oversized:selectionOversized,cells:selectionOversized?[]:cells};
}
function ruleStatus(){return {currentRevision:rulesRevision,effectiveRevision:rulesRevision,revision:previewRules.length?1:0,rules:previewRules,
  evaluation:{total:10,evaluated:10,affected:previewRules.length?3:0,unknown:0,complete:true,job:null},
  examples:previewRules.length?[{x:-164,y:-266,geometry:nativeCells.find(c=>c.i===-164&&c.j===-266).geometry,center:scanProperties.center,score:30,reasons:['Rule 1 +30'],unknownRules:[]}]:[],
  matches:previewRules.map(r=>({id:r.id,matched:3,unknown:0}))};}
function gridCoverage(q) {
  const zoom=Number(q.get('zoom')),size=zoom>=14?512:zoom>=11?2048:zoom>=8?8192:32768;
  const cells=scanGrid.filter(c=>c.size===size),minJ=Math.min(...cells.map(c=>c.j)),maxJ=Math.max(...cells.map(c=>c.j));
  const features=cells.filter(c=>{const xy=c.geometry.coordinates[0];return Math.min(...xy.map(p=>p[0]))<=Number(q.get('east'))&&Math.max(...xy.map(p=>p[0]))>=Number(q.get('west'))&&Math.min(...xy.map(p=>p[1]))<=Number(q.get('north'))&&Math.max(...xy.map(p=>p[1]))>=Number(q.get('south'));}).map(c=>{
    const fraction=size===512?(c.center[1]-38.434)/0.016:(c.j-minJ)/(maxJ-minJ),stage=fraction<0.35?'READY':fraction<0.65?'QUEUED':'AWAITING_DATA';
    const counts={total:stage==='AWAITING_DATA'?0:1,queued:stage==='QUEUED'?1:0,running:0,completed:stage==='READY'?1:0,retrying:0,skipped:0,unavailable:0};
    const id=`${size}:${c.i}:${c.j}`;
    return {type:'Feature',id,geometry:c.geometry,properties:{...scanProperties,id,stage,center:c.center,scans:counts,lidar:counts,imagery:counts,cellAreaSquareMetres:size**2,sourceCoverage:Object.fromEntries(['lidar','imagery'].map(key=>[key,{measuredAreaSquareMetres:stage==='READY'?size**2:0,validAreaSquareMetres:stage==='READY'?size**2:null,processedAreaSquareMetres:stage==='READY'?size**2:null,sourceRevisions:[],sourcesTruncated:false}]))}};
  });
  const queued=features.find(f=>f.properties.stage==='QUEUED');
  if(queued){queued.properties.stage='SCANNING';queued.properties.scans={...queued.properties.scans,queued:0,running:1};queued.properties.lidar=queued.properties.scans;}
  return {...discoveryCoverage(),cellSizeMetres:size,aggregated:size>512,features};
}
let scanScenario=false;
const workCounts={total:2,queued:1,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const discoveryProgress=()=>({schemaVersion:5,contract:'topomare.rockdev.discovery-progress.v5',generatedAt:new Date().toISOString(),
  paused,automaticScanning,manualCells,priority:0,scans:scanScenario?{...workCounts,queued:0,running:1}:workCounts,lidar:scanScenario?{...workCounts,queued:0,running:1}:workCounts,imagery:{...workCounts,total:0,queued:0,completed:0},
  acquisition:{total:1,awaiting:0,downloading:downloadScenario?1:0,validating:0,preparing:0,registered:downloadScenario?0:1,unavailable:0,retrying:0,needsAttention:0},
  lastProgressAt:null,resultsRevision:'fixture-1',active:scanScenario?[{id:'30000000-0000-4000-8000-000000000002',kind:'SCAN',modality:'LIDAR',stage:'SCANNING',center:[-9.0908,38.4405],completedAt:null,retryAt:null,failureCode:null,attempts:1,checkpointAt:null,paused:false,activity:{progress:{stage:'GEOMETRY',completedSteps:1,totalSteps:4},reportedAt:new Date().toISOString(),sourceId:'DGT MDT 50 cm',files:['MDT_50cm_1234.tif'],filesTruncated:false}}]:downloadScenario?[{id:'30000000-0000-4000-8000-000000000001',kind:'DOWNLOAD',modality:null,stage:'DOWNLOADING',center:[-9.0908,38.4405],completedAt:null,retryAt:null,failureCode:null,attempts:1,checkpointAt:null,paused:false}]:[],recent:[],problems:[],plans:[],
  downloads:{status:downloadScenario?'DOWNLOADING':'WAITING_FOR_PROCESSING',queuedAreas:1532,processingBacklog:312,backlogLimit:25,lastActivityAt:new Date().toISOString(),
    recent:downloadScenario?[{cellId:'30000000-0000-4000-8000-000000000001',jobId:'40000000-0000-4000-8000-000000000001',phase:'DOWNLOADING',center:[-9.0908,38.4405],
      totalFiles:42,validatedFiles:12,publishedFiles:11,totalBytes:3087551786,validatedBytes:456000000,startedAt:new Date().toISOString(),lastActivityAt:new Date().toISOString(),completedAt:null,heartbeatAt:new Date().toISOString(),workerAlive:true,failureCode:null,retryAt:null,currentFile:{ordinal:12,collection:'MDT-50cm',name:'MDT_50cm_5678.tif',expectedBytes:16012379,state:'DOWNLOADING'}}]:[]}});
const scanProperties={id:'512:-164:-266',stage:'PARTIAL',paused:false,retrying:0,needsAttention:0,updating:false,areas:1,
  scans:workCounts,lidar:workCounts,imagery:{...workCounts,total:0,queued:0,completed:0},lastCompletedAt:null,retryAt:null,failureCode:null,cellAreaSquareMetres:512**2,sourceCoverage:{lidar:{measuredAreaSquareMetres:0,validAreaSquareMetres:null,processedAreaSquareMetres:null,sourceRevisions:[],sourcesTruncated:false},imagery:{measuredAreaSquareMetres:0,validAreaSquareMetres:null,processedAreaSquareMetres:null,sourceRevisions:[],sourcesTruncated:false}},center:[-9.0908,38.4405]};
const discoveryCoverage=()=>({schemaVersion:7,contract:'topomare.rockdev.discovery-coverage.v7',summaryScope:'VISIBLE_CELLS',generatedAt:new Date().toISOString(),
  cellSizeMetres:512,aggregated:false,summary:{...scanProperties,id:'view'},features:[{type:'Feature',id:scanProperties.id,properties:{...scanProperties,...(downloadScenario?{stage:'DOWNLOADING'}:{})},
    geometry:{type:'Polygon',coordinates:[[[-9.092,38.4395],[-9.0895,38.4395],[-9.0895,38.4415],[-9.092,38.4415],[-9.092,38.4395]]]}}]});
browser.stderr.on("data", bytes => { if (browserLog.length < 65536) browserLog += bytes.toString(); });
const delay = ms => new Promise(done => setTimeout(done, ms));
async function eventually(fn, timeout = 20000) {
  const end = Date.now() + timeout; let cause;
  while (Date.now() < end) { try { const value = await fn(); if (value) return value; } catch (error) { cause = error; } await delay(100); }
  throw cause ?? new Error("Browser assertion timed out");
}
function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 30000);
    pending.set(id, { method,sessionId,resolve: value => { clearTimeout(timer); resolve(value); }, reject: error => { clearTimeout(timer); reject(error); } });
    socket.send(JSON.stringify({ id, method, params,...(sessionId?{sessionId}:{}) }));
  });
}
async function evaluate(expression) {
  const contextId=mainContextId;
  let result;
  try{
    result=await cdp("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true,...(contextId?{contextId}:{})});
  }catch(error){
    // Switching mobile emulation can replace the document before the context
    // destruction event arrives. This protocol rejection means no expression
    // ran; resolve the target's current main world and try once there.
    if(!contextId||!String(error).includes('Cannot find context with specified id'))throw error;
    if(mainContextId===contextId)mainContextId=undefined;
    result=await cdp("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
  }
  if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function fulfill(requestId, value, status = 200, type = "application/json", sessionId) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value));
  await cdp("Fetch.fulfillRequest", { requestId, responseCode: status, responseHeaders: [
    { name: "Content-Type", value: type }, { name: "Cache-Control", value: "no-store" },
    ...Object.entries(isolatedBrowserHeaders).map(([name,value])=>({name,value})),
  ], body: bytes.toString("base64") },sessionId);
}
// A textured synthetic landscape exercises scan contrast over light roofs,
// dark vegetation and roads without relying on any external imagery provider.
const raster = await readFile(join(repository,'scripts/tests/workspace-grid-background.png'));
const photoFixture = photoTopoFixture(fulfill,base,raster,{workflowEntry:drawpileBoundary.entry});
photoFixture.places.set(fixtureBoulderId,fixtureBoulder);
async function intercept({ requestId, request }) {
  try {
    const url = new URL(request.url), path = url.pathname;
    if(/^\/api\/v11\/rockdev\/places\/[0-9a-f-]+\/events$/u.test(path))return await cdp('Fetch.continueRequest',{requestId});
    if(exploration&&await exploration.handle(requestId,request,fulfill))return;
    if(await coordinateRequestFixture(requestId,request,fulfill))return;
    const editor=drawpileBoundary.respond(request.url);
    if(editor)return await fulfill(requestId,editor.body,200,editor.type);
    if(navigationFixtures&&await navigationFixtures.navigationRequestFixture(requestId,request,fulfill))return;
    if(mode==='phone'&&await phoneRequestFixture(requestId,request,fulfill))return;
    if (url.origin === "https://browser-fixture.invalid" && /^\/tiles\/\d+\/\d+\/\d+\.png$/u.test(path)) {
      return await fulfill(requestId, raster, 200, "image/png");
    }
    if (url.origin === "https://drawpile.browser-fixture.invalid" && await photoFixture.handle(requestId,request)) return;
    if(url.origin==='https://geoportal.lneg.pt'&&/^\/download\/maps\/50k\/sheets\/[0-9A-D_-]+\.pdf$/u.test(path))
      return await fulfill(requestId,Buffer.from('%PDF-1.4\n%%EOF\n'),200,'application/pdf');
    assert.equal(url.origin, base, "The browser attempted a non-fixture destination");
    if (await photoFixture.handle(requestId,request)) return;
    if(await workspaceReadFixture(requestId,request,url,fulfill,linkedPlace,[photoFixture.problemPlace(path.includes("/records/")?path.split("/").at(-1):url.searchParams.get("id")),fixtureBoulder,phoneSector,linkedPlace,manualPlace,exploration?.target])){
      if(path.endsWith('/candidates/map'))requests.push({path,query:url.search,online,summary});
      return;
    }
    if(path==='/platform-api/v1/auth/session')return await fulfill(requestId,{authenticated:true,
      user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Synthetic test actor'}});
    if (!path.startsWith("/api/")) return await cdp("Fetch.continueRequest", { requestId });
    if(request.method==='POST') {
      const body=JSON.parse(request.postData);
      if(path==='/api/v1/rockdev/map-appearance'){
        assert(['admin','full'].includes(fixtureRole));const input=RockdevMapAppearanceUpdateV1Schema.parse(body);requests.push({path,body});
        if(input.expectedRevision!==mapAppearance.revision)return await fulfill(requestId,{error:'revision_conflict',message:'Container colors changed; reload before saving'},409);
        mapAppearance={...mapAppearance,revision:mapAppearance.revision+1,containerColors:input.containerColors};return await fulfill(requestId,mapAppearance);
      }
      if(path==='/api/v1/rockdev/grouping-policy/preview'){
        assert.equal(fixtureRole,'admin');const request=RockdevGroupingPolicyPreviewRequestV1Schema.parse(body);
        assert.equal(request.expectedRevision,groupingRevision);requests.push({path,body});
        return await fulfill(requestId,RockdevGroupingPolicyPreviewV1Schema.parse({...request,schemaVersion:1,stateSha256:'a'.repeat(64),changes:groupingChanges}));
      }
      if(path==='/api/v1/rockdev/grouping-policy'){
        assert.equal(fixtureRole,'admin');const request=RockdevGroupingPolicyApplyRequestV1Schema.parse(body);
        assert.equal(request.expectedRevision,groupingRevision);assert.equal(request.stateSha256,'a'.repeat(64));requests.push({path,body});
        groupingDistances=request.distances;groupingRevision++;
        return await fulfill(requestId,RockdevGroupingPolicyApplyResponseV1Schema.parse({schemaVersion:1,mutationId:request.mutationId,
          policy:{schemaVersion:1,revision:groupingRevision,distances:groupingDistances,updatedAt:'2026-10-09T10:00:00.000Z',updatedBy:null},changes:groupingChanges}));
      }
      if(regressionFixtures&&['/api/v2/rockdev/scanning/selections','/api/v2/rockdev/scanning/selections/order','/api/v2/rockdev/scanning/selections/control'].includes(path)){
        requests.push({path,body});const result=regressionFixtures.currentScanningMutation(path,body);return await fulfill(requestId,result,result.error?503:200);
      }
      if(regressionFixtures&&path==='/api/v1/rockdev/scanning-plan/manual'){
        requests.push({path,body});const result=regressionFixtures.regressionManualRequest(body);return await fulfill(requestId,result,result.error?409:200);
      }
      if(path==='/api/v4/rockdev/actors/labels')return await fulfill(requestId,{labels:body.ids.map(id=>({id,displayName:'Fixture editor'}))});
      if(path==='/api/v5/rockdev/geology/context')return await fulfill(requestId,{schemaVersion:5,
        contract:'topomare.rockdev.geology-context.v5',observedAt:new Date().toISOString(),source:'LNEG OGC API',
        samples:body.coordinates.map(coordinate=>({coordinate,status:'MAPPED',selectedScale:1000000,maps:[],
          units:[{collectionId:'CGP1M',featureId:'42',scale:1000000,name:'Granito de teste',lithology:'Granite',age:'Paleozoic'}]}))});
      if(path===`/api/v7/rockdev/detector/candidates/${reviewCandidate.candidateId}/review`){
        requests.push({path,body});reviewAttempts++;
        if(reviewAttempts===1)return await fulfill(requestId,{message:'Fixture retry: connection interrupted'},503);
        linkedPlace=reviewedPlace(body);photoFixture.places.set(linkedPlace.placeId,linkedPlace);return await fulfill(requestId,{place:linkedPlace,replayed:false});
      }
      if(path==='/api/v4/rockdev/places/point-proposals'){
        manualPlace={...reviewedPlace({...body,lifecycle:'DEVELOPMENT_STARTED'}),placeId:'30000000-0000-4000-8000-000000000002',location:body.location};
        requests.push({path,body});photoFixture.places.set(manualPlace.placeId,manualPlace);return await fulfill(requestId,{place:manualPlace,replayed:false});
      }
      if(path==='/api/v5/rockdev/detector/scanning/selection'){
        requests.push({path,body});
        if(regressionFixtures&&body.manualRequestId){const cells=regressionFixtures.regressionBatchCells(body.manualRequestId).map(({x,y})=>({x,y,id:`512:${x}:${y}`,geometry:nativeCells.find(c=>c.i===x&&c.j===y).geometry}));
          return await fulfill(requestId,{count:cells.length,limit:100,oversized:false,cells});}
        return await fulfill(requestId,selectionFixture(body));
      }
      if(path==='/api/v5/rockdev/detector/scanning/preview'){
        const cells=Array.isArray(body)?body:body.cells;
        return await fulfill(requestId,{pending:0,additional:cells.length,limit:100,canSubmit:cells.length<=100,
          cells:cells.map(c=>({...c,status:{state:'QUEUED',reason:null,retryAt:null,published:0,publicationTotal:0},needs:'SCAN'}))});
      }
      if(path==='/api/v5/rockdev/detector/priorities/preview'){previewRules=body.rules;requests.push({path,body});return await fulfill(requestId,{revision:1});}
      if(path==='/api/v5/rockdev/detector/priorities/apply'){rulesRevision=body.revision;requests.push({path,body});return await fulfill(requestId,{recorded:true,revision:rulesRevision});}
      if(path==='/api/v4/rockdev/map-layers/lneg-geological-sheets/7/inspect')return await fulfill(requestId,{layerId:'lneg-geological-sheets',revision:'7',samples:[{
        coordinate:body.coordinates[0],status:'COMPLETE',value:null,sheets:[{code:'38-B',title:'Setúbal',year:1994,edition:'2',published:true,hasExplanatoryNotes:true,
          url:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/38-B'}],note:'Synthetic sheet metadata; online service.'}]});
      if(path==='/api/v4/rockdev/map-layers/discovery-elevation/7/inspect')return await fulfill(requestId,{layerId:'discovery-elevation',revision:'7',samples:body.coordinates.map(coordinate=>({
        coordinate,status:'COMPLETE',value:0,units:'m',source:rasterMapLayers.layers[0].sources[0],samplingResolutionMetres:2}))});
      if(path==='/api/v5/rockdev/detector/scanning/control') {
        if(body.automaticScanning!==undefined)automaticScanning=body.automaticScanning;
        if(body.paused!==undefined)paused=body.paused;
        requests.push({path,body});return await fulfill(requestId,{recorded:true});
      }
      if(path==='/api/v5/rockdev/detector/scanning/cells') {
        assert.deepEqual(body.cells,[{x:-164,y:-266}]);
        requests.push({path,body});manualCells=[{x:-164,y:-266,state:'QUEUED',reason:null,center:scanProperties.center}];
        return await fulfill(requestId,{requestId:body.requestId,requested:1,skipped:0});
      }
      throw Error('Unexpected fixture mutation: '+path);
    }
    assert.equal(request.method, "GET", "Only fixture scan-control writes are permitted");
    requests.push({ path, query: url.search, online, summary, mismatch: mismatch ?? null });
    if (!online) return await cdp("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
    if(path==='/api/health/live')return await fulfill(requestId,{ok:true});
    if(path==='/api/v2/rockdev/maps/3d/configuration')return await fulfill(requestId,Map3DConfigurationSchema.parse({schemaVersion:2,
      providers:['cesium-ion','google-maps'].map(provider=>({provider,selectionRevision:1,available:false,accounts:[],budget:{provider,
        verified:false,allowed:false,reason:'UNVERIFIED',monthlyLimit:0,monthlyUsed:0,monthlyRemaining:0,todayRelease:0,carriedBalance:0,availableToday:0,developmentUsed:0}}))}));
    if(path==='/api/v1/rockdev/notifications')return await fulfill(requestId,{items:[],unread:0,highWater:0,nextBefore:null});
    if(path==='/api/v1/rockdev/dgt-acquisition/configuration')return await fulfill(requestId,{enabled:false,refreshIntervalSeconds:900,supportedCollections:['MDT_50CM','ORTOS_2025'],policies:[],mainlandBoundaries:[],collections:[]});
    if(path==='/api/v1/rockdev/dgt-acquisition/history')return await fulfill(requestId,{jobs:[],limit:50,offset:0});
    if(path==='/api/v1/rockdev/discovery/sources')return await fulfill(requestId,{schemaVersion:1,sources:[]});
    if(path==='/api/v1/rockdev/work-feed')return await fulfill(requestId,{contract:'rockdev.work-feed.v1',generatedAt:new Date().toISOString(),items:[],limited:false});
    {const publication=path.match(/^\/api\/v1\/rockdev\/places\/([0-9a-f-]{36})\/publication$/u);
      if(publication)return await fulfill(requestId,{contract:'rockdev.place-publication.v1',placeId:publication[1],policy:'STAGE_ADVANCED',
        readiness:{state:'NOT_ENABLED',revision:0,approvalId:null,approvedRevision:null,approvedBy:null,approvedAt:null,withdrawnBy:null,withdrawnAt:null,origin:null},
        delivery:'NOT_ENABLED',contextFor:[],eligible:true,ineligibleReason:null,lastConfirmedAt:null,lastError:null,pendingMedia:0,rockdbItemId:null,canChange:false});}
    if(path==='/api/v1/rockdev/scanner-detectors')return await fulfill(requestId,currentScannerDetectorStatus());
    if(path==='/api/v2/rockdev/scanning/selections')return await fulfill(requestId,regressionFixtures?regressionFixtures.currentScanningStatus():ScanningSelectionListSchema.parse({schemaVersion:2,
      queueGeneration:0,queuePaused:false,items:[],nextCursor:null}));
    if(regressionFixtures&&path==='/api/v2/rockdev/scanning/selection-cells')return await fulfill(requestId,regressionFixtures.currentSelectionCells(url.searchParams,nativeCells));
    if(path==='/api/v2/rockdev/overlays')return await fulfill(requestId,mode==='coordinates'?coordinateOverlayCatalog:regressionFixtures?.currentRockOverlayCatalog??{schemaVersion:2,layers:[]});
    if(regressionFixtures&&path.startsWith('/api/v2/rockdev/overlays/')&&path.endsWith('.mvt'))return await fulfill(requestId,regressionFixtures.currentRockVectorTile,200,'application/vnd.mapbox-vector-tile');
    if(path==='/api/v1/rockdev/overlays'||path==='/api/v2/rockdev/scanning/datasets')return await fulfill(requestId,{schemaVersion:1,layers:[]});
    if(path==='/api/v2/rockdev/scanning/sources')return await fulfill(requestId,ScanningSourceListSchema.parse({schemaVersion:1,sources:[],adapters:[]}));
    if(path==='/api/v1/rockdev/maps/google-3d/configuration')return await fulfill(requestId,{selectionRevision:1,available:false,allowance:{allowed:true}});
    if(path==='/api/v4/rockdev/map-preferences')return await fulfill(requestId,{schemaVersion:1,actorId:'10000000-0000-4000-8000-000000000099',categories:['OUTDOORS']});
    if(path==='/api/v1/rockdev/map-appearance')return await fulfill(requestId,mapAppearance);
    if(path==='/api/v1/rockdev/grouping-policy')return await fulfill(requestId,{schemaVersion:1,revision:groupingRevision,
      distances:groupingDistances,updatedAt:'2026-09-28T00:00:00.000Z',updatedBy:null});
    if(path==='/api/v5/rockdev/detector/priorities')return await fulfill(requestId,ruleStatus());
    if(path.startsWith('/api/v1/rockdev/scanning-plan'))return await fulfill(requestId,{error:'scanning_plan_retired',message:'Use persistent manual selections'},409);
    if(path==='/api/v1/rockdev/scanning-plan/seed')return await fulfill(requestId,scanningSeed);
    if(/^\/api\/v11\/rockdev\/places\/[0-9a-f-]+\/collaboration$/u.test(path))
      return await fulfill(requestId,{sequence:0,leases:[],presence:[],activity:[]});
    if(/^\/api\/v11\/rockdev\/places\/[0-9a-f-]+\/events$/u.test(path))
      return await fulfill(requestId,'',200,'text/event-stream');
    if(path==='/api/v5/rockdev/detector/priorities/regions')return await fulfill(requestId,[]);
    if(path==='/api/v5/rockdev/geology/legends')return await fulfill(requestId,{schemaVersion:5,
      contract:'topomare.rockdev.geology-legends.v5',observedAt:new Date().toISOString(),page:Number(url.searchParams.get('page')??1),
      pageSize:20,total:0,maps:[]});
    if(mode==='regressions'&&path==='/api/v4/rockdev/map-layers'){
      const layers=rasterMapLayers.layers.map(layer=>layer.id==='lneg-geological-sheets'?
        {...layer,minimumZoom:0,vectorSourceLayer:'units',tiles:layer.tiles.replace('.png','.mvt')}:layer);
      return await fulfill(requestId,{...rasterMapLayers,layers});
    }
    if(mode==='regressions'&&path.startsWith('/api/v4/rockdev/map-layer-tiles/lneg-geological-sheets/')&&path.endsWith('.mvt'))
      return await fulfill(requestId,regressionFixtures.geologyUnitsTile,200,'application/vnd.mapbox-vector-tile');
    if(path==='/api/v4/rockdev/map-layers')return await fulfill(requestId,regressionFixtures?{...rasterMapLayers,layers:[...rasterMapLayers.layers,regressionFixtures.rockTypeLayer]}:rasterMapLayers);
    if(regressionFixtures&&path.startsWith('/api/v1/rockdev/geology/rock-types/tiles/'))return await fulfill(requestId,
      regressionFixtures.rockTypePacket(...path.split('/').slice(-3).map(Number)));
    if(path==='/api/v4/rockdev/map-layers/lneg/legend'||path.startsWith('/api/v4/rockdev/geology/sheets/')||
      path.startsWith('/api/v1/rockdev/geology/local-sheets/')||path.startsWith('/api/v1/rockdev/geology/releases/')){
      errors.push(`Retired geology HTTP route requested: ${path}`);
      return await fulfill(requestId,{error:'retired_geology_fixture_route'},410);
    }
    if(path==='/api/v7/rockdev/browse'||path==='/api/v7/rockdev/search'){
      const editedAt='2026-09-18T12:00:00.000Z';
      const placeNode=place=>({nodeId:`place:${place.placeId}`,parentNodeId:'branch:ungrouped',kind:place.kind,name:place.name,
        path:[{nodeId:'branch:ungrouped',name:'Ungrouped',kind:'BRANCH'},
          {nodeId:`place:${place.placeId}`,name:place.name,kind:place.kind}],
        placeId:place.placeId,candidateId:null,photoId:null,problemId:null,mapPlaceId:place.placeId,
        stage:place.lifecycle,archiveState:'ACTIVE',lastEditedAt:editedAt,grade:null,description:null,
        characteristics:place.characteristics??[],matched:true,hasChildren:false});
      const nodes=[placeNode(fixtureBoulder),...[linkedPlace,manualPlace,...(mode==='phone'?[phoneSector]:[])].filter(Boolean).map(placeNode),
        ...(!linkedPlace?[{nodeId:`candidate:${reviewCandidate.candidateId}`,parentNodeId:null,kind:'CANDIDATE',
          name:'Potential boulder',path:[{nodeId:`candidate:${reviewCandidate.candidateId}`,name:'Potential boulder',kind:'CANDIDATE'}],
          placeId:null,candidateId:reviewCandidate.candidateId,photoId:null,problemId:null,mapPlaceId:null,
          stage:'UNREVIEWED',archiveState:'ACTIVE',lastEditedAt:editedAt,grade:null,description:null,
          characteristics:[],matched:true,hasChildren:false}]:[])];
      const q=url.searchParams.get('q')?.toLowerCase()??'',kind=url.searchParams.get('kind'),stage=url.searchParams.get('stage');
      return await fulfill(requestId,RockdevBrowsePageV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',
        mode:url.searchParams.get('mode')??'TREE',filterCatalogVersion:1,nextCursor:null,
        nodes:nodes.filter(n=>(!q||n.name.toLowerCase().includes(q))&&(!kind||n.kind===kind)&&(!stage||n.stage===stage))}));
    }
    if(path==='/api/v4/rockdev/places/inventory')return await fulfill(requestId,{schemaVersion:2,contract:'topomare.rockdev.rockexplorer-list-surface.v2',
      entries:[{recordType:'PLACE',placeId:'30000000-0000-4000-8000-000000000099',name:'Fixture boulder',kind:'BOULDER',
        source:'DIRECT',featureKind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',parentPlaceId:null,
        location:{type:'Point',coordinates:[-9.09066,38.44043]},breadcrumbs:[],createdAt:'2026-09-17T12:00:00.000Z',
        createdById:'30000000-0000-4000-8000-000000000098',lastHumanEditAt:'2026-09-18T12:00:00.000Z',
        lastHumanEditorId:'30000000-0000-4000-8000-000000000098'},
      {recordType:'CANDIDATE',candidateId:reviewCandidate.candidateId,objectId:reviewCandidate.objectId,name:'Potential boulder',
        kind:'BOULDER',lifecycle:'UNREVIEWED',score:.8,parentPlaceId:null,location:reviewCandidate.location,breadcrumbs:[],
        generatedAt:'2026-09-17T12:00:00.000Z',jobId:'30000000-0000-4000-8000-000000000097',detectorSourceId:'fixture-detector'}],
      truncated:false,nextCursor:null});
    if(path.startsWith('/api/v4/rockdev/map-layer-tiles/')){
      assert.match(path,/\/\d{1,2}\/\d+\/\d+\.png$/u,'MapLibre must expand every tile coordinate');
      return await fulfill(requestId,raster,200,'image/png');
    }
    if(path==='/api/v5/rockdev/detector/progress')return await fulfill(requestId,discoveryProgress());
    if(path==='/api/v5/rockdev/detector/acquisition')return await fulfill(requestId,{plans:[]});
    if(path==='/api/v5/rockdev/detector/learning/history')return await fulfill(requestId,{evaluations:[],activations:[]});
    if(path==='/api/v5/rockdev/detector/feedback')return await fulfill(requestId,{revision:1,
      policy:{manualMatchDistanceMetres:5,rockfallSpacingMetres:50,rockfallDirectExclusionMetres:50,
        rockfallFeedbackRadiusMetres:50,trainingCooldownMinutes:60},
      feedback:{APPLIED:2,WAITING_SOURCE:1,NEAR_CANDIDATE:0,HELD_OUT:2,UNUSABLE:1}});
    if(path==='/api/v7/rockdev/detector/coverage'){await delay(gridScenario?180:700);return await fulfill(requestId,gridScenario?gridCoverage(url.searchParams):discoveryCoverage());}
    if(path==='/api/v5/rockdev/detector/status'&&url.searchParams.get('detail')==='learning-evidence')return await fulfill(requestId,learningEvidence);
    if (path === "/api/v5/rockdev/detector/status") return await fulfill(requestId,
      summary === "503" ? { error: "Fixture summary unavailable" } : zeroStatus, summary === "503" ? 503 : 200);
    if(path==="/api/v1/rockdev/detector/learning-evidence")return await fulfill(requestId,learningEvidence);
    if (path === "/api/v6/rockdev/detector/candidates/map") {
      assert(Number(url.searchParams.get("east")) - Number(url.searchParams.get("west")) < 5);
      return await fulfill(requestId, {...candidatePage,candidates:candidatePage.candidates.filter(c=>!linkedPlace||c.objectId!==reviewCandidate.objectId)});
    }
    if(path===`/api/v6/rockdev/detector/candidates/${reviewCandidate.candidateId}`)return await fulfill(requestId,
      {...reviewCandidate,...(linkedPlace?{status:linkedPlace.lifecycle,reviewedPlaceId:linkedPlace.placeId}:{})});
    if(path==='/api/v5/rockdev/detector/scenes')return await fulfill(requestId,{scenes:[]});
    if(path===`/api/v5/rockdev/places/${fixtureBoulderId}`||
      (linkedPlace&&path===`/api/v5/rockdev/places/${linkedPlace.placeId}`)||
      (manualPlace&&path===`/api/v5/rockdev/places/${manualPlace.placeId}`)){
      assert.equal(url.searchParams.get('detailContract'),'6');
      return await fulfill(requestId,RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',ancestorChain:[],
        place:path.endsWith(fixtureBoulderId)?fixtureBoulder:path.endsWith(linkedPlace?.placeId)?linkedPlace:manualPlace,
        capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(k=>[k,{transport:'DIRECT'}]))}));
    }
    if(/^\/api\/v5\/rockdev\/places\/[0-9a-f-]+\/access$/u.test(path)){
      const place=[fixtureBoulder,linkedPlace,manualPlace].find(place=>place&&path.split('/').at(-2)===place.placeId);
      assert(place,'Only explicitly known places have an access fixture');
      return await fulfill(requestId,RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',
        placeId:place.placeId,placeKind:place.kind,parkings:[],approaches:[],ownerContext:[],network:null,snapRadiusMetres:25,preferenceRevision:null}));
    }
    if(linkedPlace&&path===`/api/v6/rockdev/detector/places/${linkedPlace.placeId}/source`)return await fulfill(requestId,{candidateId:reviewCandidate.candidateId,objectId:reviewCandidate.objectId});
    if(path===`/api/v6/rockdev/detector/places/${fixtureBoulderId}/source`||
      (manualPlace&&path===`/api/v6/rockdev/detector/places/${manualPlace.placeId}/source`))
      return await fulfill(requestId,null);
    if(path==='/api/v3/rockdev/trails')return await fulfill(requestId,{records:[],nextCursor:null});
    if(path==='/api/v6/rockdev/map-catalog')return await fulfill(requestId,mismatch==='catalog'?{schemaVersion:3,contract:'topomare.rockdev.map-catalog.v3'}:RockdevMapCatalogV6Schema.parse({...catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',navigationEnabled:false,navigationDatasets:[]}));
    if (path === "/api/v4/rockdev/map-catalog" || path === "/api/v5/rockdev/map-catalog") return await fulfill(requestId,
      mismatch === "catalog" ? { ...catalog, schemaVersion: 3, contract: "topomare.rockdev.map-catalog.v3" } : catalog);
    if (path === "/api/v5/rockdev/workspace-bootstrap") return await fulfill(requestId,
      mismatch === "bootstrap" ? { ...bootstrap, schemaVersion: 3, contract: "topomare.rockdev.bootstrap.v3" } : bootstrap);
    if(path==='/api/v4/rockdev/places/parent-candidates')return await fulfill(requestId,{schemaVersion:2,contract:'topomare.rockdev.parent-candidates.v2',childKind:url.searchParams.get('kind')??'BOULDER',location:{type:'Point',coordinates:[Number(url.searchParams.get('longitude')),Number(url.searchParams.get('latitude'))]},candidates:[]});
    if(path==='/api/v1/rockdev/map-nodes/viewport'){const eligible=[fixtureBoulder,linkedPlace,manualPlace,...(mode==='phone'?[phoneSector]:[])].filter(Boolean);return await fulfill(requestId,{schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',places:eligible,nodes:buildMapNodesV1(eligible,Number(url.searchParams.get('zoom'))).map(contractMapNodeV1),truncated:false});}
    if(path==='/api/v6/rockdev/places/children')return await fulfill(requestId,{schemaVersion:1,contract:'topomare.rockdev.map-children.v1',
      parentPlaceId:url.searchParams.get('parentPlaceId'),places:[fixtureBoulder,linkedPlace,manualPlace,...(mode==='phone'?[phoneSector]:[])].filter(place=>place&&place.parentPlaceId===url.searchParams.get('parentPlaceId')),nextCursor:null});
    if (path === "/api/v7/rockdev/places/viewport") return await fulfill(requestId, {...places,places:[fixtureBoulder,linkedPlace,manualPlace,...(mode==='phone'?[phoneSector]:[])].filter(Boolean)});
    if(path==='/api/v4/rockdev/places/children')return await fulfill(requestId,{schemaVersion:2,contract:'topomare.rockdev.place-page.v2',
      scope:rockdevPlacePageScope('CHILDREN',Object.fromEntries(url.searchParams)),places:[],nextCursor:null});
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
// Candidate visibility is now a stage filter, never an independent master gate.
const switchSelector = '[aria-label="Show Opportunities"]';
async function facts() {
  return evaluate(`(() => { const s = document.querySelector(${JSON.stringify(switchSelector)}), m = window.workspaceDiscoveryFixture?.map;
    return { checked: String(s?.checked), disabled: s?.disabled,
      message: document.querySelector('[aria-label="Refresh discovery candidates"]')?.closest('[role="status"]')?.textContent ?? '', online: navigator.onLine,
      rendered: m?.style&&m.getLayer('rockdev-detector-candidates') ? m.queryRenderedFeatures({layers:['rockdev-detector-candidates']}).map(f => f.properties) : [],
      mapErrors: window.workspaceDiscoveryFixture?.mapErrors ?? [] }; })()`);
}
async function click(selector) {
  const point = await eventually(()=>evaluate(`(async () => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) throw Error('Control absent or disabled');
    // A dialog can briefly have its final geometry before rc-motion starts its
    // entrance animation. Wait for that lifecycle and its focus handoff too.
    const dialog=e.closest('[data-ui=modal]');
    if(dialog&&(!dialog.contains(document.activeElement)||[...dialog.classList].some(name=>/-(?:appear|enter|leave)(?:-|$)/.test(name))||
      dialog.getAnimations().some(animation=>animation.pending||animation.playState==='running')))return false;
    e.scrollIntoView({block:'center',behavior:'instant'});
    let last,stable=performance.now();const deadline=stable+3000;
    while(performance.now()<deadline){await new Promise(requestAnimationFrame);const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;
      if(!e.isConnected||e.disabled||!r.width||!r.height)return false;
      if(!last||Math.hypot(x-last.x,y-last.y)>.25||!e.contains(document.elementFromPoint(x,y)))stable=performance.now();
      if(performance.now()-stable>=150){window.workspaceClickDelivered=false;e.addEventListener('click',()=>window.workspaceClickDelivered=true,{once:true});return{x,y};}
      last={x,y};
    }throw Error('Control is covered: '+e.outerHTML.slice(0,300)+' by '+document.elementFromPoint(last?.x??0,last?.y??0)?.outerHTML.slice(0,300)); })()`));
  await cdp("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
  await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  await eventually(()=>evaluate('window.workspaceClickDelivered===true'));
}
const candidateRequests = () => requests.filter(r => r.path.endsWith("/candidates/map")).length;
const statusRequests = () => requests.filter(r => r.path.endsWith("/detector/status")).length;
async function settle(expected, count) {
  return eventually(async () => { const value = await facts();
    return value.checked === String(expected) && value.disabled === false && value.rendered.length === count && value; });
}
async function record(name, screenshot = false, detail) {
  const value = await facts(); checks.push({ name, facts: value, candidateRequests: candidateRequests(), statusRequests: statusRequests(),...(detail?{detail}:{}) });
  if (screenshot) {
    const image = await cdp("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
    await writeFile(join(runtime, `${name}.png`), Buffer.from(image.data, "base64"));
  }
  console.log(JSON.stringify({ check: name, passed: true }));
  if(process.env.ROCKDEV_BROWSER_HEADED==='1')await delay(Number(process.env.ROCKDEV_BROWSER_STEP_PAUSE??700));
}
async function savedWorkspaceState(){
  return evaluate(`(()=>{
    const panel=document.querySelector('.explorer-detail-panel:not([hidden])');
    return {saved:!!panel?.innerText.includes('Boulder saved')&&panel.innerText.includes('Manual photo boulder'),photos:panel?.querySelectorAll('.rockexplorer-topo-card').length??0,
      errors:window.workspaceDiscoveryFixture?.reactErrors??[]};
  })()`);
}
async function assertSavedWorkspaceStable(){
  // Photo completion can precede the debounced viewport/selection refresh.
  // Keep the real workspace alive through one progress-poll interval: an
  // assertion on the first painted photo alone misses a later React185 crash.
  const end=Date.now()+5500;
  while(Date.now()<end){
    const state=await savedWorkspaceState();
    assert.deepEqual(state.errors,[],'Saved workspace crashed during background reconciliation');
    assert(state.saved,'Saved workspace disappeared during background reconciliation');
    assert.equal(state.photos,2,'Saved photos disappeared during background reconciliation');
    await delay(100);
  }
}
async function reconnect() {
  online = true;
  await cdp("Network.emulateNetworkConditions", { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await eventually(() => evaluate("navigator.onLine"));
}
async function disconnect() {
  online = false;
  await cdp("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await eventually(async () => { const value = await facts(); return !value.online && value.disabled === false && value.rendered.length === 0; });
}
try {
  const debugPort = await eventually(async () => Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]));
  let phoneTarget;
  if(mode==='phone'||mode==='navigation'||mode==='journey'){
    const {chromium}=await import('playwright-core');
    phoneAutomation=await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
    const context=await phoneAutomation.newContext({hasTouch:true,isMobile:mode==='phone',viewport:mode==='phone'?{width:390,height:844}:{width:1400,height:950}});
    const page=await context.newPage(),session=await context.newCDPSession(page);phonePage=page;
    phoneTarget=(await session.send('Target.getTargetInfo')).targetInfo.targetId;
  }
  const target = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(r => r.json()).then(targets => targets.find(t => t.type === "page"&&(!phoneTarget||t.id===phoneTarget)));
  assert.equal(await readFile(`/proc/${browser.pid}/cgroup`, "utf8"), await readFile(`/proc/${process.pid}/cgroup`, "utf8"), "Browser escaped runner resource scope");
  socket = new WebSocket(target.webSocketDebuggerUrl); await once(socket, "open");
  socket.onmessage = event => {
    const message = JSON.parse(event.data);
    if (message.id) { const waiter = pending.get(message.id); pending.delete(message.id); message.error ? waiter?.reject(new Error(JSON.stringify(message.error))) : waiter?.resolve(message.result); }
    else if(message.method==='Runtime.executionContextCreated'&&!message.sessionId){
      const context=message.params.context;if(context.auxData?.isDefault&&context.auxData.frameId===mainFrameId)mainContextId=context.id;
    }
    else if(message.method==='Runtime.executionContextsCleared'&&!message.sessionId)mainContextId=undefined;
    else if(message.method==='Runtime.executionContextDestroyed'&&!message.sessionId&&message.params.executionContextId===mainContextId)mainContextId=undefined;
    else if(message.method==='Target.detachedFromTarget'){
      // A transient frame can disappear before acknowledging its debugger resume.
      // Keep errors for active frames and for all network interception commands.
      for(const [id,waiter] of pending)if(waiter.sessionId===message.params.sessionId&&waiter.method==='Runtime.runIfWaitingForDebugger'){
        pending.delete(id);waiter.resolve();
      }
    }
    else if(message.method==='Target.attachedToTarget')void (async()=>{
      const sessionId=message.params.sessionId;
      if(message.params.targetInfo.type==='iframe')await cdp('Fetch.enable',{patterns:[{urlPattern:'*'}]},sessionId);
      if(message.params.waitingForDebugger)await cdp('Runtime.runIfWaitingForDebugger',{},sessionId);
    })().catch(error=>errors.push(error.message));
    else if(message.method==='Fetch.requestPaused'&&message.sessionId)void (async()=>{
      const {requestId,request}=message.params,editor=drawpileBoundary.respond(request.url);
      if(!editor){errors.push('Unexpected isolated editor network request');return cdp('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'},message.sessionId);}
      await fulfill(requestId,editor.body,200,editor.type,message.sessionId);
    })().catch(error=>errors.push(error.message));
    else if (message.method === "Fetch.requestPaused") void intercept(message.params);
    else if (message.method === "Runtime.exceptionThrown") errors.push(JSON.stringify(message.params.exceptionDetails));
  };
  await cdp("Runtime.enable"); await cdp("Page.enable"); await cdp("Network.enable");
  if(process.env.ROCKDEV_BROWSER_HEADED==='1')await cdp('Page.bringToFront');
  mainFrameId=(await cdp('Page.getFrameTree')).frameTree.frame.id;
  if(process.env.ROCKDEV_TEST_REACT_DIAGNOSTICS==='1'){
    const {installWorkspaceReactDiagnostics}=await import('./workspace-react-diagnostics.mjs');
    await cdp('Page.addScriptToEvaluateOnNewDocument',{source:`(${installWorkspaceReactDiagnostics.toString()})()`});
  }
  if(mode!=="phone")await cdp("Page.addScriptToEvaluateOnNewDocument",{source:`localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'en'}));`});
  if((mode==='phone'||mode==='navigation')&&process.env.ROCKDEV_UI_AUDIT==='1')await cdp("Page.addScriptToEvaluateOnNewDocument",{source:`localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'dark',language:'pt'}));`});
  await cdp("Emulation.setDeviceMetricsOverride", mode==='phone'?{width:390,height:844,deviceScaleFactor:1,mobile:true}:
    { width: 1400, height: 950, deviceScaleFactor: 1, mobile: false });
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  // Resume worker targets as well as isolated frames. Leaving a GeoJSON worker
  // debugger-paused would falsely look like a map-rendering regression.
  await cdp('Target.setAutoAttach',{autoAttach:true,waitForDebuggerOnStart:true,flatten:true});
  await cdp("Page.navigate", { url: `${base}/${entry}${mode==='phone'?'?phone&map=-9.09066,38.44043,17,0':mode==='layout'?'?map=-9.09066,38.44043,17,0':mode==='coverage'?'?map=-9.09066,38.44043,15,0':mode==='run'?'?workspace=discovery&map=-9.09066,38.44043,17,0':mode==='navigation'?'?navigation&workspace=discovery':['smoke','role'].includes(mode)?'':'?workspace=discovery'}` });
  await eventually(()=>evaluate("!!document.querySelector('.rockdev-map-legend > summary')"));
  if(mode==='journey'){
    const {runExplorationChecks}=await import('./workspace-exploration-checks.mjs');
    await runExplorationChecks({cdp,evaluate,click,record,eventually,delay,fixtureRole,exploration,base,entry,tapSelector:selector=>phonePage.locator(selector).tap({timeout:20000})});
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);succeeded=true;
  }else if((mode==='phone'||mode==='navigation')&&process.env.ROCKDEV_UI_AUDIT==='1'){
    const {runWorkspaceUiAudit}=await import('./workspace-ui-audit.mjs');
    await runWorkspaceUiAudit({cdp,evaluate,eventually,delay,runtime,query:mode==='navigation'?'?navigation&':'?phone&',tapPoint:point=>phonePage.touchscreen.tap(point.x,point.y)});
    succeeded=true;
  }else if(mode==='creation'){
    await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
    await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture?.map?.loaded()"));
    await evaluate("window.workspaceDiscoveryFixture.map.fire('contextmenu',{lngLat:{lng:-9.091002,lat:38.441001},point:window.workspaceDiscoveryFixture.map.project([-9.091002,38.441001]),preventDefault(){},originalEvent:{preventDefault(){}}});undefined");
    await eventually(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Add climbing place here')"));
    await evaluate("[...document.querySelectorAll('button')].find(b=>b.textContent==='Add climbing place here').click()");
    await eventually(()=>evaluate("!!document.querySelector('.create-location-card input[id$=name]')"));
    await evaluate(`(async()=>{
      const input=document.querySelector('.create-location-card input[id$=name]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Manual photo boulder');input.dispatchEvent(new Event('input',{bubbles:true}));
      const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;canvas.getContext('2d').fillRect(0,0,32,32);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png')),files=new DataTransfer();
      for(const name of ['manual-one.png','manual-two.png'])files.items.add(new File([blob],name,{type:'image/png'}));
      const picker=document.querySelector('.create-location-card input[aria-label="Choose boulder photos"]');
      picker.files=files.files;picker.dispatchEvent(new Event('change',{bubbles:true}));
    })()`);
    await eventually(()=>evaluate("document.querySelectorAll('.create-location-card .photo-upload-item').length===2"));
    await evaluate("[...document.querySelectorAll('.create-location-card button')].find(b=>b.textContent.startsWith('Create')).click()");
    await eventually(()=>evaluate("!!document.querySelector('.rockexplorer-media-groups button[aria-expanded]')"));
    await evaluate("document.querySelector('.rockexplorer-media-groups button[aria-expanded=false]')?.click()");
    await eventually(async()=>{const state=await savedWorkspaceState();return state.saved&&state.photos===2;});
    await assertSavedWorkspaceStable();
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);
    await record('mobile-manual-create-with-photos-remains-mounted',true);succeeded=true;
  }else if(mode==='coordinates'){
    const {runCoordinateChecks}=await import('./workspace-coordinate-checks.mjs');
    await runCoordinateChecks({cdp,evaluate,click,record,eventually});
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);succeeded=true;
  }else if(mode==='navigation'){
    const {runMapNavigationChecks}=await import('./workspace-map-navigation-checks.mjs');
    await runMapNavigationChecks({cdp,evaluate,click,record,eventually,delay,tapPoint:point=>phonePage.touchscreen.tap(point.x,point.y)});
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);succeeded=true;
  }else if(mode==='presentation'){
    const {runMapPresentationChecks}=await import('./workspace-map-presentation-checks.mjs');
    await runMapPresentationChecks({cdp,evaluate,click,record,eventually});
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);succeeded=true;
  }else if(mode==='regressions'){
    const {runWorkspaceUiRegressionChecks}=await import('./workspace-ui-regression-checks.mjs');
    await runWorkspaceUiRegressionChecks({cdp,evaluate,click,record,eventually,delay,requests,offlineFieldEnabled:build.offlineFieldEnabled,runtime});
    assert.deepEqual(errors,[]);assert.deepEqual((await facts()).mapErrors,[]);succeeded=true;
  }else if(mode==='phone'){
    const {runPhoneWorkspaceChecks}=await import('./workspace-phone-checks.mjs');
    assert(build.sharedApproachesEnabled&&build.drawpileModalEnabled,'Phone acceptance must use the deployed access/editor feature flags');
    await runPhoneWorkspaceChecks({cdp,evaluate,click,record,eventually,delay,fixtureRole,phoneSector,offlineFieldEnabled:build.offlineFieldEnabled,
      tapPoint:point=>phonePage.touchscreen.tap(point.x,point.y)});
    assert.equal(errors.length,0,JSON.stringify(errors));succeeded=true;
  }else if(mode==='role'){
    await eventually(()=>evaluate("performance.getEntriesByType('resource').some(entry=>new URL(entry.name).pathname.endsWith('/workspace-bootstrap')&&entry.decodedBodySize>0)&&!document.querySelector('button[aria-label=\"Refresh locations\"]')?.matches('[aria-busy=true]')"));
    await evaluate("document.querySelector('.workspace-menu-toggle').click()");
    await eventually(()=>evaluate("!!document.querySelector('.workspace-task-rail')"));
    const visible=await evaluate(`(()=>({
      admin:[...document.querySelectorAll('.workspace-account-actions button')].some(b=>b.textContent==='Administration'),
      add:[...document.querySelectorAll('button')].some(b=>['Add','Add boulder'].includes(b.textContent?.trim())&&!b.disabled),
      views:[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].map(t=>t.textContent)
    }))()`);
    assert.equal(visible.admin,fixtureRole==="admin");
    assert.equal(visible.add,fixtureRole!=="viewer");
    assert(visible.views.includes('List')&&visible.views.includes('Map'));
    checks.push({name:`${fixtureRole}-visible-capabilities`,passed:true});
    await evaluate("[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(t=>t.textContent==='List').click()");
    await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Fixture boulder')"));
    checks.push({name:`${fixtureRole}-browse-read`,passed:true});
    if(fixtureRole==="admin"){
      await evaluate("[...document.querySelectorAll('.workspace-account-actions button')].find(b=>b.textContent==='Administration').click()");
      await eventually(()=>evaluate("document.body.innerText.includes('Datasets and acquisition')"));
      checks.push({name:'admin-source-controls-visible',passed:true});
      await evaluate("[...document.querySelectorAll('.workflow-admin-navigation button')].find(e=>e.textContent.includes('Shared appearance')).click()");
      await eventually(()=>evaluate("document.body.textContent.includes('Opportunity types')&&document.body.textContent.includes('Container marker behavior')"));
      assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').textContent.includes('Opportunity types')"),false);
      await evaluate("[...document.querySelectorAll('.workflow-admin-navigation button')].find(e=>e.textContent.includes('Geographic grouping')).click()");
      await eventually(()=>evaluate("document.querySelectorAll('.grouping-distances input').length===3"));
      assert.equal(await evaluate("[...document.querySelectorAll('.grouping-distances button')].some(e=>e.textContent==='Apply grouping distances')"),false);
      await evaluate("[...document.querySelectorAll('.grouping-distances button')].find(e=>e.textContent==='Preview grouping changes').click()");
      await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Grouping change preview\"]')"));
      await evaluate("[...document.querySelectorAll('.grouping-distances button')].find(e=>e.textContent==='Apply grouping distances').click()");
      await eventually(()=>evaluate("document.querySelector('.grouping-distances').textContent.includes('Grouping distances saved.')"));
      const preview=requests.find(request=>request.path.endsWith('/grouping-policy/preview')).body;
      const applied=requests.find(request=>request.path.endsWith('/grouping-policy')&&request.body).body;
      assert.deepEqual(applied.distances,preview.distances);assert.equal(applied.expectedRevision,preview.expectedRevision);
      checks.push({name:'admin-map-behavior-relocation-preserves-preview-before-apply',passed:true});
      const {runContainerColorChecks}=await import('./workspace-container-color-checks.mjs');
      await runContainerColorChecks({cdp,evaluate,click,record,eventually,requests,
        externalUpdate:containerColors=>{mapAppearance={...mapAppearance,revision:mapAppearance.revision+1,containerColors};}});
    }else{
      assert.equal(await evaluate("document.querySelectorAll('.grouping-distances').length"),0);
      assert.equal(await evaluate("document.querySelectorAll('.container-colors').length"),0);
      checks.push({name:fixtureRole+'-cannot-open-administrator-map-behavior',passed:true});
    }
    assert.equal(requests.filter(r=>r.path==='/api/v4/rockdev/places/point-proposals').length,0);
    assert.equal(errors.length,0,JSON.stringify(errors));
    succeeded=true;
  }else if(mode==='smoke'){
    assert.equal(await evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]')?.textContent"),'Map');
    assert.equal(await evaluate("document.querySelector('#workspace-context')?.hidden"),true,'A fresh desktop map must not open an empty inspector');
    await record('fresh-map-keeps-empty-inspector-closed',true);
    await evaluate("[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(t=>t.textContent==='List').click()");
    await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Fixture boulder')"));
    await evaluate("[...document.querySelectorAll('.rockexplorer-list-surface [role=radio]')].find(e=>e.textContent==='Flat').click()");
    await eventually(()=>evaluate("!![...document.querySelectorAll('.rockexplorer-list-surface tr')].find(r=>r.textContent.includes('Fixture boulder'))"));
    await evaluate("[...document.querySelectorAll('.rockexplorer-list-surface tr')].find(r=>r.textContent.includes('Fixture boulder')).querySelectorAll('button')[1].click()");
    await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Granito de teste')"));
    await evaluate("[...document.querySelectorAll('.rockexplorer-list-surface tr')].find(r=>r.textContent.includes('Fixture boulder')).querySelector('button').click()");
    await eventually(()=>evaluate("!!document.querySelector('.explorer-detail-panel:not([hidden])')"));
    await evaluate(`document.querySelector('.explorer-detail-panel:not([hidden]) [aria-label="Close selection"]').click()`);
    await eventually(()=>evaluate("!document.querySelector('.explorer-detail-panel:not([hidden])')"));
    await writeFile(join(runtime,'browse.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));
    for(const section of ['Discovery','Administration']){
      await evaluate(`[...document.querySelectorAll('.workspace-panel-launcher button[data-destination],.workspace-account-actions button')].find(b=>b.textContent===${JSON.stringify(section)}).click()`);
      assert.equal(await evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]')?.textContent"),'List');
    }
    await evaluate("[...document.querySelectorAll('.rockexplorer-list-surface tr')].find(r=>r.textContent.includes('Potential boulder')).querySelector('button').click()");
    await eventually(()=>evaluate("!!document.querySelector('.explorer-detail-panel:not([hidden])')"));
    assert.equal(await evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]')?.textContent"),'List');
    await eventually(()=>evaluate("[...document.querySelectorAll('.explorer-detail-panel:not([hidden]) button')].some(b=>b.textContent==='Locate on map'&&!b.disabled)"));
    await evaluate("[...document.querySelectorAll('.explorer-detail-panel:not([hidden]) button')].find(b=>b.textContent==='Locate on map').click()");
    await eventually(()=>evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]')?.textContent==='Map'"));
    await eventually(()=>evaluate("!!document.querySelector('.site-map canvas')"));
    await eventually(()=>evaluate("!window.workspaceDiscoveryFixture.map.isMoving()"));
    await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
    const position=await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project([-9.09066,38.44043]),r=m.getCanvas().getBoundingClientRect(),x=r.left+p.x,y=r.top+p.y;if(document.elementFromPoint(x,y)!==m.getCanvas())throw Error('Context menu map target is covered');return{x,y};})()");
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...position,button:'right',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...position,button:'right',clickCount:1});
    await eventually(()=>evaluate("(()=>{const button=[...document.querySelectorAll('.map-context-menu button')].find(e=>e.textContent==='Open details');if(!button)return false;button.click();return true;})()"));
    await eventually(()=>evaluate("document.querySelector('.map-context-geology')?.innerText.includes('Granito de teste')"));
    await eventually(()=>evaluate("document.querySelector('#workspace-context')?.innerText.includes('No local map at the selected scale here.')"));
    await writeFile(join(runtime,'geology-context.png'),Buffer.from((await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false})).data,'base64'));
    checks.push({name:'map-browse-panel-and-in-app-geology',passed:true});
    assert.equal(errors.length,0,JSON.stringify(errors));
    succeeded=true;
  }else if(mode==='layout'){
    await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.getLayer('rockdev-places')"));
    const initial=await evaluate("window.workspaceDiscoveryFixture.initialViews");
    assert(initial.length>0);for(const camera of initial)assert.deepEqual(camera,[-9.09066,38.44043,17],"Saved map URL must be the first constructed camera");
    await record('saved-map-url-is-first-camera',true);
    const geometry=()=>evaluate("(()=>{const r=document.querySelector('.rockdev-map-frame').getBoundingClientRect(),m=document.querySelector('.site-map').getBoundingClientRect();return {x:r.x,y:r.y,width:m.width,height:m.height,scrollY:window.scrollY};})()");
    const before=await geometry();
    await evaluate("window.workspaceDiscoveryFixture.map.jumpTo({zoom:6});undefined");
    await eventually(()=>evaluate("document.querySelector('.workspace-map-notices')?.textContent.includes('Regions are visible')"));
    assert.deepEqual(await geometry(),before,"Zoom notice moved or resized the map frame");
    await evaluate("window.workspaceDiscoveryFixture.map.jumpTo({zoom:17});undefined");
    await eventually(()=>evaluate("!document.querySelector('.workspace-map-notices')?.textContent.includes('Regions are visible')"));
    assert.deepEqual(await geometry(),before,"Removing a zoom notice moved or resized the map frame");
    await record('zoom-notices-preserve-map-frame',true);
    // The desktop map is full-bleed: even a short window never scrolls the page,
    // and the map fills everything below the app header.
    await cdp('Emulation.setDeviceMetricsOverride',{width:1400,height:300,deviceScaleFactor:1,mobile:false});await delay(900);
    const short=await geometry();await evaluate("window.scrollTo(0,120)");await delay(200);
    assert(await evaluate('window.scrollY===0&&document.documentElement.scrollHeight<=innerHeight+1'),'Short desktop viewport must not scroll the page');
    assert(await evaluate("Math.abs(document.querySelector('.site-map').getBoundingClientRect().bottom-innerHeight)<=1&&Math.abs(document.querySelector('.site-map').getBoundingClientRect().top-document.querySelector('.app-shell-header').getBoundingClientRect().bottom)<=1"),
      'Full-bleed map must fill the viewport below the header');
    if(!await evaluate("document.querySelector('.rockdev-map-legend').open"))await click('.rockdev-map-legend > summary');await delay(700);
    assert.equal((await geometry()).height,short.height,"Page scrolling changed the map height during a control update");
    const pinned=await evaluate(`(()=>{const legend=document.querySelector('.rockdev-map-legend'),summary=legend.querySelector(':scope > summary');
      legend.scrollTop=legend.scrollHeight;const outer=legend.getBoundingClientRect(),heading=summary.getBoundingClientRect();
      return {top:heading.top-outer.top,visible:heading.bottom>outer.top&&heading.top<outer.bottom};})()`);
    assert(pinned.visible&&Math.abs(pinned.top)<=2,'Map & layers summary did not remain pinned at the top of its scroll container');
    await evaluate("document.querySelector('.rockdev-map-legend > summary').click()");await delay(400);
    assert.equal(await evaluate("document.querySelector('.rockdev-map-legend').open"),false,'Pinned Map & layers summary did not collapse the legend');
    assert.equal((await geometry()).height,short.height,"Closing controls resized a scrolled map");
    await record('short-viewport-full-bleed-map-keeps-height',true);
    assert.equal(errors.length,0,JSON.stringify(errors));succeeded=true;
  }else if(mode==='coverage'){
    const coverageReads=()=>requests.filter(r=>r.path.endsWith('/detector/coverage')).length;
    const progressReads=()=>requests.filter(r=>r.path.endsWith('/detector/progress')).length;
    const painted=()=>evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map;return m?.getLayer('rockdev-scan-coverage-fill')&&m.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length>0;})()");
    const launch=async label=>{
      await evaluate(`(()=>{const b=[...document.querySelectorAll('.workspace-panel-launcher button[data-destination],.workspace-account-actions button')].find(b=>b.textContent===${JSON.stringify(label)});if(!b)throw Error('Missing workspace');b.dataset.coverageControl='launcher';})()`);
      await click('[data-coverage-control=launcher]');await evaluate("document.querySelector('[data-coverage-control=launcher]')?.removeAttribute('data-coverage-control')");
    };
    await delay(1300);assert.equal(coverageReads(),0);assert.equal(progressReads(),0);
    if(!await evaluate("document.querySelector('.rockdev-map-legend').open"))await click('.rockdev-map-legend > summary');
    await eventually(()=>evaluate("!!document.querySelector('[data-map-control-section=analysis]')"));
    if(!await evaluate("document.querySelector('[data-map-control-section=\"analysis\"]').open"))await click('[data-map-control-section="analysis"] > summary');
    await click('[aria-label="Show scan coverage"]');
    await eventually(painted);assert(coverageReads()>0);assert.equal(progressReads(),0);
    await record('coverage-loads-and-paints-in-places',true);
    await launch('Administration');
    const before=coverageReads();await evaluate("window.workspaceDiscoveryFixture.map.jumpTo({zoom:16.5});undefined");
    await eventually(()=>coverageReads()>before);await eventually(painted);assert.equal(progressReads(),0);
    await record('coverage-refreshes-in-administration',true);
    await click('.rockdev-map-legend > summary');
    // Keep the cell in the exposed map beside the wide Administration panel.
    await evaluate("window.workspaceDiscoveryFixture.map.panBy([240,0],{duration:0});undefined");await delay(300);
    const camera=await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map;return [m.getCenter().lng,m.getCenter().lat,m.getZoom()];})()");
    const point=await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project([-9.0914,38.441]),r=m.getCanvas().getBoundingClientRect();return {x:r.x+p.x,y:r.y+p.y};})()");
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    await eventually(()=>evaluate("!![...document.querySelectorAll('.explorer-panel-heading')].find(e=>e.textContent.includes('LiDAR in selected area'))"));
    assert.deepEqual(await evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map;return [m.getCenter().lng,m.getCenter().lat,m.getZoom()];})()"),camera);
    await eventually(()=>progressReads()>0);await record('cell-tap-opens-inspection-without-camera-action',true);
    await click('.rockdev-map-legend > summary');await click('[aria-label="Show scan coverage"]');
    await eventually(async()=>!await painted());
    // Activity has a visible textual coverage summary even with the map layer
    // hidden. Leave Activity before asserting that no consumer requests it.
    await launch('Administration');await delay(1000);const disabled=coverageReads();
    await evaluate("window.workspaceDiscoveryFixture.map.jumpTo({zoom:16});undefined");await delay(1300);
    assert.equal(coverageReads(),disabled);await record('coverage-off-stops-paint-and-viewport-requests',true);
    await click('[aria-label="Show scan coverage"]');await eventually(painted);await delay(1000);
    await evaluate("[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(t=>t.textContent==='List').click()");await delay(1300);
    const browsing=coverageReads();assert.equal(await evaluate("!!document.querySelector('.site-map canvas')"),false);await delay(1300);
    assert.equal(coverageReads(),browsing);
    await evaluate("[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(t=>t.textContent==='Map').click()");
    await eventually(()=>coverageReads()>browsing);await eventually(painted);await record('browse-pauses-coverage-and-map-resumes',true);
    assert.equal(errors.length,0,JSON.stringify(errors));assert.equal((await facts()).mapErrors.length,0);
    succeeded=true;
  }else{
  await setLegend(true);
  await settle(true, 3);
  assert.match((await facts()).message, /summary is unavailable/);
  await record("status-503-keeps-three-visible-candidates", true);
  const legendBounds=await evaluate("(()=>{const box=document.querySelector('.rockdev-map-legend').getBoundingClientRect(),map=document.querySelector('.site-map').getBoundingClientRect();return{width:box.width,height:box.height,mapHeight:map.height};})()");
  // The open Layers panel spans the map-control column it shares with the Legend pill.
  assert(legendBounds.width>=236&&legendBounds.width<=340&&legendBounds.height<=legendBounds.mapHeight-12,'Expanded desktop controls must stay 236-340px wide and within their viewport');
  await setFilters(true);
  await click('[data-ui=checkbox]:has([aria-label="Show Rock cluster objects"])');
  await settle(true,2);assert((await facts()).rendered.every(item=>['BOULDER','CLIMBING_FEATURE'].includes(item.candidateKind)));
  await click('[data-ui=checkbox]:has([aria-label="Show Opportunities"])');await settle(false,0);
  await click('[data-ui=checkbox]:has([aria-label="Show Opportunities"])');await click('[data-ui=checkbox]:has([aria-label="Show Rock cluster objects"])');
  await setFilters(false);await settle(true,3);await record('vector-kind-and-stage-controls-compose',true);
  await eventually(()=>evaluate("(async()=>{const s=window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage');return s&&(await s.getData()).features.length===1;})()"));
  await evaluate(`(() => {const m=window.workspaceDiscoveryFixture.map;window.coverageClears=0;window.originalMap=m;
    const source=m.getSource('rockdev-scan-coverage'),set=source.setData.bind(source);
    source.setData=data=>{if(data.features?.length===0)window.coverageClears++;return set(data);};m.jumpTo({zoom:16.5});})()`);
  await delay(300);
  assert.equal(await evaluate("(async()=>(await window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage').getData()).features.length)()"),1,'Coverage disappeared while zoom response was pending');
  await delay(850);
  assert.equal(await evaluate("window.coverageClears"),0,'Zoom cleared the coverage source');
  assert(await evaluate("window.originalMap===window.workspaceDiscoveryFixture.map"),'Zoom rebuilt the basemap');
  await click('.rockdev-map-key > summary');
  await eventually(()=>evaluate("!!document.querySelector('[data-legend-section=scan]')"));
  assert(await evaluate("!!document.querySelector('.map-key-section[aria-label=\"Scan coverage\"] svg rect')"),'Legend does not show area swatches');
  await record('zoom-retains-coverage-and-map',true);
  await click('.rockdev-map-key > summary');
  async function button(text){
    if(text==='Open topo editor'){
      const selector=await evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)}&&b.getClientRects().length>0&&!b.disabled);if(!b)throw Error('Missing enabled button: '+${JSON.stringify(text)});b.dataset.fixtureControl='trusted-click';return '[data-fixture-control=trusted-click]';})()`);
      try{await click(selector);}finally{await evaluate("document.querySelector('[data-fixture-control=trusted-click]')?.removeAttribute('data-fixture-control')");}
      return;
    }
    await eventually(()=>evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(b=>(b.textContent===${JSON.stringify(text)}||b.getAttribute('aria-label')===${JSON.stringify(text)}||${JSON.stringify(text)}==='Back'&&(['Back to map','Back to list','Previous object'].includes(b.textContent)||b.textContent.startsWith('Back to ')))&&b.getClientRects().length>0&&!b.disabled);if(!b)return false;b.click();return true;})()`));
  }
  async function setLegend(open){const current=await evaluate("document.querySelector('.rockdev-map-legend')?.open===true");if(current!==open)await evaluate("document.querySelector('.rockdev-map-legend > summary').click()");await eventually(()=>evaluate(`document.querySelector('.rockdev-map-legend')?.open===${open}&&!!document.querySelector('[data-map-control-section=analysis]')===${open}`));}
  // Stage visibility lives in the Filters drawer; open it around each change and close it again.
  async function setFilters(open){const current=await evaluate("!!document.querySelector('[data-ui=drawer][data-open] #workspace-filters, #workspace-filters[data-ui=drawer][data-open], [data-ui=drawer][data-open] .results-filters')");
    if(current!==open)await evaluate(open?"[...document.querySelectorAll('.rockexplorer-toolbar button')].find(b=>b.textContent==='Filters').click()":"document.querySelector('[data-ui=drawer][data-open] [data-ui=drawer-close] button').click()");
    await eventually(()=>evaluate(`${open?'!!':'!'}document.querySelector('[data-ui=drawer][data-open] .results-filters')`));await delay(350);}
  async function toggleStage(){await setFilters(true);await click(`[data-ui=checkbox]:has(${switchSelector})`);await setFilters(false);}
  async function openLegendGroup(label){await evaluate(`(()=>{const summary=[...document.querySelectorAll('.rockdev-map-legend details > summary')].find(item=>item.textContent.startsWith(${JSON.stringify(label)}));if(!summary)throw Error('Missing legend group');if(!summary.parentElement.open)summary.click();})()`);}
  // After a viewport change the toolbar re-renders; retry until its Map/List tabs exist.
  async function switchWorkspace(label){await eventually(async()=>{await evaluate(`(()=>{const label=${JSON.stringify(label)};
    const tab=[...document.querySelectorAll('[data-explorer-toolbar] .rockexplorer-views-nav button')].find(t=>t.textContent===(label==='Places'?'List':'Map'));
    if(!tab)throw Error('Workspace absent');tab.click();
    if(label!=='Places'&&label!=='Map'){
      const launcher=[...document.querySelectorAll('.workspace-panel-launcher button[data-destination],.workspace-account-actions button')].find(b=>b.textContent===label);
      if(!launcher)throw Error('Workspace panel absent');launcher.click();
    }})()`);return true;});}
  async function reloadPage(){const before=await evaluate('performance.timeOrigin');await cdp('Page.reload',{ignoreCache:true});
    await eventually(()=>evaluate(`performance.timeOrigin!==${before}&&document.readyState==='complete'&&!!window.workspaceDiscoveryFixture?.map`));}
  async function toggleCoverage(){
    const wasOpen=await evaluate("document.querySelector('.rockdev-map-legend')?.open===true");
    if(!wasOpen)await setLegend(true);
    await openLegendGroup('Analysis');await click('[aria-label="Show scan coverage"]');
    if(!wasOpen)await setLegend(false);
  }
  async function coverageOff(){
    const wasOpen=await evaluate("document.querySelector('.rockdev-map-legend').open");
    if(!wasOpen)await setLegend(true);
    await eventually(()=>evaluate("(()=>{const m=window.workspaceDiscoveryFixture.map,s=m?.getStyle()?.sources['rockdev-scan-coverage'];return document.querySelector('[aria-label=\"Show scan coverage\"]')?.getAttribute('aria-checked')==='false'&&s?.data?.features.length===0&&m.getLayer('rockdev-scan-coverage-fill')&&m.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length===0;})()"));
    if(!wasOpen)await setLegend(false);
  }
  await setLegend(true);await openLegendGroup('Paths & access');await openLegendGroup('Environment');
  const trails="rockdev-overlay:portugal-trails:trails",pois="rockdev-annotations:portugal-vector:poi-labels";
  await eventually(()=>evaluate(`window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['${trails}']}).length>0`));
  await eventually(()=>evaluate(`window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['${pois}']}).length>0`));
  await record('osm-trails-and-pois-render-over-orthophotos',true);
  await click('[aria-label="Show OSM trails"]');
  await eventually(()=>evaluate(`window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['${trails}']}).length===0`));
  assert(await evaluate(`window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['${pois}']}).length>0`));
  await click('[aria-label="Show OSM points of interest"]');
  await eventually(()=>evaluate(`window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['${pois}']}).length===0`));
  assert(await evaluate("!document.querySelector('[aria-label=\"OSM trails key\"]')&&!document.querySelector('[aria-label=\"OSM points of interest key\"]')"));
  await reloadPage();await settle(true,3);await evaluate('window.originalMap=window.workspaceDiscoveryFixture.map;undefined');await setLegend(true);
  assert(await evaluate("['Show OSM trails','Show OSM points of interest'].every(label=>document.querySelector('[aria-label=\"'+label+'\"]').getAttribute('aria-checked')==='false')"));
  await click('[aria-label="Show OSM trails"]');await click('[aria-label="Show OSM points of interest"]');
  assert(await evaluate("document.querySelector('.map-data-credits').textContent.includes('OpenStreetMap contributors')"));
  await record('independent-osm-switches-persist-with-dynamic-legend',true);
  await openLegendGroup('Environment');
  await click('[aria-label="Show LNEG · Cartas geológicas 1:50 000"]');
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.getLayoutProperty('rockdev-raster-lneg-geological-sheets','visibility')==='visible'"));
  await evaluate("[...document.querySelectorAll('.raster-layer-row')].find(r=>r.textContent.includes('LNEG · Cartas geológicas')).querySelector('[data-ui=collapse-header]').click()");
  await eventually(()=>evaluate("document.querySelector('.raster-layer-row .lneg-map-list')!==null"));
  await record('lneg-layer-and-local-map-list',true);
  await click('[aria-label="Show LNEG · Cartas geológicas 1:50 000"]');

  assert.equal(await evaluate("document.querySelectorAll('[aria-label=\"Show development places\"],[aria-label=\"Show discovery candidates\"]').length"),0);
  await setLegend(false);
  await switchWorkspace('Discovery');await button('LiDAR scanning');await button('Activity');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Download lifecycle\"]')?.innerText.includes('Currently 312 processing jobs are pending.')"));
  await toggleCoverage();
  await eventually(()=>evaluate("(async()=>(await window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage').getData()).features.length===0)()"));
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length===0"));
  await click('.rockdev-map-key > summary');
  await eventually(()=>evaluate("!!document.querySelector('.map-key-section')"));
  assert(await evaluate("!document.querySelector('.map-key-section[aria-label=\"Scan coverage\"]')"));
  await record('coverage-toggle-clears-2d-map-and-legend',true);
  await click('.rockdev-map-key > summary');
  await switchWorkspace('Places');await switchWorkspace('Discovery');await coverageOff();
  await record('coverage-off-survives-workspace-navigation',true);
  await button('LiDAR scanning');await button('New scan');await button('Select cells on map');await coverageOff();await button('Done');await coverageOff();await button('Activity');
  await record('priority-selection-preserves-coverage-off');
  await button('Refresh');
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({zoom:16,center:[-9.091,38.441]})");
  await delay(1000);await coverageOff();
  online=false;await cdp('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:-1,uploadThroughput:-1});
  await eventually(()=>evaluate('!navigator.onLine'));await coverageOff();
  await reconnect();await delay(500);await coverageOff();
  await record('coverage-off-survives-refresh-pan-and-reconnect',true);
  downloadScenario=true;
  await toggleCoverage();await button('Refresh');
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).some(f=>f.properties.stage==='DOWNLOADING')"));
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Download lifecycle\"]')?.innerText.includes('12 / 42 files verified')"));
  await evaluate("document.querySelector('.download-lifecycle details').open=true");
  assert(await evaluate("document.querySelector('.download-lifecycle').innerText.includes('11 stored')"));
  await click('.rockdev-map-key > summary');
  await eventually(()=>evaluate("!!document.querySelector('[data-legend-section=scan]')"));
  assert(await evaluate("document.querySelector('.map-key-section[aria-label=\"Scan coverage\"]').textContent.includes('Last reported: downloading')"));
  await click('.rockdev-map-key > summary');
  assert(await evaluate("document.querySelector('.download-lifecycle').innerText.includes('MDT_50cm_5678.tif')"));
  assert(await evaluate("Boolean(document.querySelector('[aria-label=\"Download verified file progress\"]'))"));
  await record('downloading-cell-and-lifecycle-visible',true);
  await evaluate("document.querySelector('.download-lifecycle details').open=false");
  downloadScenario=false;await button('Refresh');
  await eventually(()=>evaluate("document.querySelector('.download-lifecycle').innerText.includes('Waiting for processing capacity')"));
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).some(f=>f.properties.stage==='PARTIAL')"));
  await record('download-finished-no-longer-live');
  scanScenario=true;await button('Refresh');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Live detection activity\"]')?.innerText.includes('Detecting terrain geometry')"));
  assert(await evaluate("document.querySelector('[aria-label=\"Live detection activity\"]').innerText.includes('MDT_50cm_1234.tif')"));
  assert(await evaluate("document.querySelector('[aria-label=\"Live detection activity\"]').innerText.includes('1 / 4 stages complete')"));
  assert(await evaluate("Boolean(document.querySelector('[aria-label=\"Completed processing stages\"]'))"));
  await record('live-scan-stage-files-and-progress',true);
  scanScenario=false;await button('Refresh');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Live detection activity\"]')?.innerText.includes('No detection worker is running')"));
  // Current manual selection save/retry/reorder/pause/resume are exercised by
  // mode=regressions. Keep native map interaction here without testing retired
  // automatic-plan controls or its removed write endpoints.
  await button('LiDAR scanning');await button('Select cells on map');
  const cell=nativeCells.find(c=>c.i===-164&&c.j===-266),neighbor=nativeCells.find(c=>c.i===-165&&c.j===-266);
  await evaluate(`void window.workspaceDiscoveryFixture.map.jumpTo({zoom:15,center:${JSON.stringify(cell.center)}})`);
  const selected=()=>evaluate("(async()=>((await window.workspaceDiscoveryFixture.map.getSource('rockdev-priority-selection')?.getData())?.features??[]).map(f=>f.id))()");
  const cellId=c=>`512:${c.i}:${c.j}`;
  const waitSelected=async cells=>{
    const expected=cells.map(cellId).sort();
    // The GeoJSON source also paints the temporary drag preview. A source-only
    // count can observe that preview, then capture the old committed selection
    // while the mouse-up request resolves. Require the actual committed UI
    // state (with no pending request) and exact rendered-source IDs together.
    await eventually(async()=>await evaluate(`document.querySelector('.manual-scanning-selections [role=status]')?.textContent.trim()===${JSON.stringify(`${cells.length} cells selected`)}`)
      &&JSON.stringify((await selected()).sort())===JSON.stringify(expected));
    return expected;
  };
  const screen=coordinate=>evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project(${JSON.stringify(coordinate)}),r=m.getCanvas().getBoundingClientRect();return {x:r.x+p.x,y:r.y+p.y};})()`);
  async function mapClick(coordinate,modifiers=0){const p=await screen(coordinate);await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...p,button:'left',clickCount:1,modifiers});await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...p,button:'left',clickCount:1,modifiers});}
  await mapClick(cell.center);await waitSelected([cell]);
  await mapClick(neighbor.center,2);await waitSelected([cell,neighbor]);
  await mapClick(cell.center,1);await waitSelected([neighbor]);
  await mapClick(cell.center,8);await waitSelected([cell,neighbor]);
  await button('Undo');await waitSelected([neighbor]);
  await record('current-selection-click-modifiers-and-undo',true);
  const from=await screen(cell.center),to=await screen(neighbor.center);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...to,button:'left',buttons:1});
  await delay(200);
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1});
  await waitSelected([cell]);
  await record('current-selection-rectangle-toggles-existing-cells',true);
  await button('Undo');await waitSelected([neighbor]);
  await evaluate("[...document.querySelectorAll('.scan-cell-selection-tools button')].find(b=>b.textContent.trim()==='Add').click()");
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...to,button:'left',buttons:1});
  await delay(200);
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...to,button:'left',clickCount:1});
  const dragSelection=await waitSelected([cell,neighbor]);
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:to.x+40,y:to.y+40,button:'left',buttons:1});
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:to.x+40,y:to.y+40,button:'left',clickCount:1});
  await waitSelected([cell,neighbor]);
  const centerBefore=await evaluate('JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())');
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...from,button:'left',clickCount:1});
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:from.x+80,y:from.y+60,button:'left',buttons:1});await delay(100);
  await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',x:from.x+80,y:from.y+60,button:'left',clickCount:1});
  await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await eventually(()=>evaluate(`JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())!==${JSON.stringify(centerBefore)}`));
  assert.deepEqual((await selected()).sort(),dragSelection,'Panning changed the selection');
  await record('current-selection-rectangle-escape-and-space-pan',true);
  await button('Clear');await waitSelected([]);
  assert(await evaluate("[...document.querySelectorAll('.manual-selection-editor button')].some(button=>button.textContent==='Done')"),
    'Dataset-picker cleanup after Clear must preserve manual cell-selection mode');
  await record('clearing-cells-keeps-manual-map-selection-active',true);
  await button('Done');await button('Discard draft');await button('Activity');
  gridScenario=true;
  await evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map;
    m.addSource('grid-contrast-fixture',{type:'raster',tiles:['https://browser-fixture.invalid/tiles/{z}/{x}/{y}.png'],tileSize:256,maxzoom:22});
    m.addLayer({id:'grid-contrast-fixture',type:'raster',source:'grid-contrast-fixture',paint:{'raster-fade-duration':0}},'rockdev-scan-coverage-fill');
  })()`);
  const gridChecks=[];
  for(const [zoom,center,size] of [[15,[-9.09066,38.44043],512],[12,[-9.08,38.46],2048],[9,[-9.0,38.55],8192],[7,[-8.0,39.55],32768],[4,[-8.0,39.55],32768]]) {
    const began=Date.now();
    await evaluate(`void window.workspaceDiscoveryFixture.map.jumpTo({zoom:${zoom},center:${JSON.stringify(center)}})`);
    await eventually(()=>evaluate(`(async()=>{const d=await window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage').getData();return d.features.length>3&&d.features.every(f=>f.id.startsWith('${size}:'));})()`));
    await eventually(()=>evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map,f=m.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']});return f.some(x=>x.properties.stage==='AWAITING_DATA')&&f.some(x=>x.properties.stage==='READY');})()`));
    const detail=await eventually(async()=>{const detail=await evaluate(`(async()=>{const m=window.workspaceDiscoveryFixture.map,d=await m.getSource('rockdev-scan-coverage').getData();return {
      features:d.features.length,stages:[...new Set(d.features.map(f=>f.properties.stage))],
      outlines:m.queryRenderedFeatures({layers:['rockdev-scan-coverage-line']}).length,
      fills:m.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).map(f=>f.properties),
      textLayers:m.getStyle().layers.filter(l=>l.source==='rockdev-scan-coverage'&&l.type==='symbol').length,
      overview:document.querySelector('.discovery-scan-overview')?.innerText};})()`);return detail.fills.some(f=>f.stage==='AWAITING_DATA')&&detail.fills.some(f=>f.stage==='READY')&&detail.outlines>0&&detail;});
    assert.equal(detail.textLayers,0,'Coverage states must use visual styling, not cell labels');
    assert(detail.features<=500);assert(detail.outlines>0,'Grid outlines absent at zoom '+zoom);
    assert(detail.fills.some(f=>f.stage==='AWAITING_DATA'),'Northern awaiting-data grid disappeared');
    assert(detail.fills.some(f=>f.stage==='READY'),'Completed grid disappeared');
    assert.match(detail.overview,/Scanned/);assert.match(detail.overview,/Scanning now/);assert.match(detail.overview,/Queued/);
    // Software-rendered raster uploads share this test's single CPU. Record
    // end-to-end timings; live SQL measurements verify the server speedup.
    const milliseconds=Date.now()-began;
    gridChecks.push({zoom,milliseconds,...detail});
    await evaluate("document.querySelector('.maplibregl-map').scrollIntoView({block:'center'})");
    await record('fixed-grid-zoom-'+zoom,true);
  }
  await writeFile(join(runtime,'grid-checks.json'),JSON.stringify(gridChecks,null,2)+'\n');
  gridScenario=false;
  await evaluate("void window.workspaceDiscoveryFixture.map.jumpTo({zoom:16.5,center:[-9.09066,38.44043]})");
  await settle(true,3);
  await setLegend(true);await openLegendGroup('Analysis');
  await toggleStage(); await settle(false, 0);
  assert(await evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length>0"),'Candidate visibility disabled scan coverage');
  await record('coverage-remains-with-candidates-off',true);
  const offRequests = candidateRequests(), beforeRefresh = statusRequests();
  await click('[aria-label="Refresh discovery candidates"]');
  await eventually(() => statusRequests() > beforeRefresh); await delay(500); await settle(false, 0);
  assert((await facts()).checked==='false', "Summary refresh must preserve the chosen stage filter");
  await record("user-off-survives-503-refresh");
  const beforeZeroSummary = statusRequests();
  summary = "zero";
  await click('[aria-label="Refresh discovery candidates"]');
  await eventually(async () => statusRequests() > beforeZeroSummary && (await facts()).message === "");
  await settle(false, 0);
  await toggleStage(); await settle(true, 3);
  await eventually(()=>candidateRequests()>offRequests);
  assert(!(await facts()).message.includes("No candidates yet"), "Visible viewport candidates must not be described as absent by a stale zero summary");
  await record("zero-summary-still-allows-three-candidates", true);
  const offlineSamples=await evaluate('window.workspaceDiscoveryFixture.offlineSamples()');
  assert.equal(offlineSamples[0].samples[0].value,0);assert.equal(offlineSamples[0].samples[0].status,'COMPLETE');
  assert.equal(offlineSamples[0].samples[0].source.sourceSha256,'a'.repeat(64));
  assert.equal(offlineSamples[1].samples[0].value,null);assert.equal(offlineSamples[1].samples[0].status,'COMPLETE');
  assert.equal(offlineSamples[2].samples[0].value,null);assert.equal(offlineSamples[2].samples[0].status,'UNAVAILABLE');
  await record('offline-png-values-display-provenance-and-no-data');
  await disconnect(); await record("offline-keeps-filters-usable-and-hides-online-candidates");
  await reconnect(); await settle(true, 3); await record("reconnect-restores-user-on");
  await toggleStage(); await settle(false, 0);
  await disconnect(); await reconnect(); await settle(false, 0); await delay(600);
  assert.equal((await facts()).checked, "false", "Reconnect must preserve the chosen stage filter");
  await record("reconnect-preserves-user-off", true);
  await toggleStage(); await settle(true, 3); await record("user-can-enable-again-after-reconnect");
  await setLegend(false);
  const camera=await evaluate("JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())");
  await switchWorkspace('Administration');
  await eventually(()=>evaluate("new URLSearchParams(location.search).get('panel')==='administration'"));
  await eventually(()=>evaluate("(()=>{const header=[...document.querySelectorAll('.workflow-admin-navigation button')].find(item=>item.textContent.includes('Discovery configuration'));if(!header)return false;header.click();return true;})()"));
  await eventually(()=>evaluate("(()=>{const summary=[...document.querySelectorAll('details > summary')].find(item=>item.textContent==='Earlier scanner learning and feedback');if(!summary)return false;if(!summary.parentElement.open)summary.click();return true;})()"));
  await eventually(()=>evaluate(`(()=>{
    const panel=document.querySelector('.workflow-admin-section[aria-label="Discovery configuration"] > [data-ui=card]');
    if(!panel)return false;
    const status=[...panel.querySelectorAll('details > summary')].find(item=>item.textContent==='Earlier scanner ranking status');
    if(status&&!status.parentElement.open)status.click();
    const text=panel.innerText;
    return text.includes('2 held-out labels validate or test the model; they do not advance TRAIN activation limits.')&&
      text.includes('APPLIED counts feedback workflow events. Model evidence counts are deduplicated usable examples.')&&
      text.includes('Delivery: 2 applied · 1 waiting for source · 0 near candidate · 2 held out · 1 unusable');
  })()`));
  await record('learning-delivery-and-held-out-evidence-are-distinguished',true);
  assert.equal(await evaluate("JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())"),camera);
  await evaluate('history.go(-2)');
  await eventually(()=>evaluate("new URLSearchParams(location.search).get('panel')==='discovery'&&document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]').textContent==='Map'"));
  assert.equal(await evaluate("JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())"),camera);
  await switchWorkspace('Places');
  await eventually(()=>evaluate("document.querySelector('.rockexplorer-list-surface')?.innerText.includes('Fixture boulder')"));
  await record('workspace-navigation-back-and-persistent-map',true);
  await switchWorkspace('Discovery');
  await eventually(()=>evaluate("!!window.workspaceDiscoveryFixture.map?.style"));
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await delay(300);
  assert(await evaluate("(()=>{const panel=document.querySelector('#workspace-context'),r=panel.getBoundingClientRect();return panel.dataset.sheetDetent==='near-full'&&r.top>=76&&Math.abs(r.bottom-innerHeight)<=2&&r.height>=innerHeight-77&&document.documentElement.scrollWidth<=innerWidth;})()"),'The near-full scanning panel must preserve the phone header and fit the viewport');
  await record('mobile-workspace-bottom-panel',true);
  // Closing Discovery hides the sheet and returns to place browsing; the desktop step below reopens it.
  await click('#workspace-context .workspace-mode-close');await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await eventually(()=>evaluate("document.querySelector('.site-map').getBoundingClientRect().height>innerHeight*.6"));
  await record('mobile-expanded-map',true);
  await cdp('Emulation.setDeviceMetricsOverride',{width:1400,height:950,deviceScaleFactor:1,mobile:false});
  await switchWorkspace('Discovery');await toggleCoverage();await coverageOff();
  await reloadPage();await coverageOff();
  await record('coverage-off-survives-page-reload',true);
  await toggleCoverage();
  await eventually(()=>evaluate("window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length>0"));
  await reloadPage();await setLegend(true);await openLegendGroup("Analysis");
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Show scan coverage\"]')?.getAttribute('aria-checked')==='true'&&window.workspaceDiscoveryFixture.map?.getLayer('rockdev-scan-coverage-fill')&&window.workspaceDiscoveryFixture.map.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).length>0"));
  await record('explicit-coverage-on-survives-page-reload',true);
  await setLegend(true);await settle(true,3);
  await record('unified-layer-controls',true);
  await setLegend(false);
  // Closing Discovery hides the panel and returns to place browsing; Discovery is reopened below before its next checks.
  await click('#workspace-context .workspace-mode-close');await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden"));
  await eventually(()=>evaluate("document.querySelector('.site-map').getBoundingClientRect().width>document.querySelector('.rockdev-map-workspace').getBoundingClientRect().width*.95"));
  assert(await evaluate("document.querySelector('.site-map').getBoundingClientRect().height>innerHeight*.75"));
  const contextAt=async(coordinate=[-9.091,38.441])=>{
    await delay(300);
    const point=await evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map,p=m.project(${JSON.stringify(coordinate)}),r=m.getCanvas().getBoundingClientRect();return {x:r.left+p.x,y:r.top+p.y};})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'right',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'right',clickCount:1});
    await eventually(()=>evaluate("!!document.querySelector('[role=menu][aria-label=\"Actions at map coordinates\"]')"));};
  const markerCount=await evaluate("document.querySelectorAll('.maplibregl-marker').length");
  await contextAt();
  assert.equal(await evaluate("document.querySelectorAll('.maplibregl-marker').length"),markerCount,'Right click created an immediate draft pin');
  assert.equal(await evaluate("!!document.querySelector('.draft-marker-sheet')"),false);
  await record('expanded-map-coordinate-context-menu',true);
  await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await eventually(()=>evaluate("!document.querySelector('[aria-label=\"Actions at map coordinates\"]')"));
  await contextAt();await button('Add climbing place here');
  await eventually(()=>evaluate("document.querySelector('#workspace-context').hidden===false&&!!document.querySelector('.explorer-detail-panel:not([hidden]) input[id$=longitude]')"));
  assert(Math.abs(await evaluate("Number(document.querySelector('input[id$=longitude]').value)")+9.091)<0.00001);
  assert(Math.abs(await evaluate("Number(document.querySelector('input[id$=latitude]').value)")-38.441)<0.00001);
  await record('context-proposal-opens-form-at-clicked-coordinates',true);
  // The context menu now opens a proposal directly. Closing its visualization
  // retains the draft and its marker; only Discard draft removes that draft.
  await click('.explorer-detail-panel:not([hidden]) [aria-label="Close selection"]');
  await eventually(()=>evaluate("!document.querySelector('.explorer-detail-panel:not([hidden]) .create-location-card')"));
  await eventually(()=>evaluate("document.querySelector('.workspace-map-notices .draft-marker-sheet')?.innerText.includes('Draft marker')&&document.querySelector('.rockdev-map-legend')?.open===false"));
  assert(await evaluate("(()=>{const e=document.querySelector('.workspace-map-notices .draft-marker-sheet'),r=e.getBoundingClientRect(),background=getComputedStyle(e).backgroundColor;return r.width>0&&r.height>0&&background!=='rgba(0, 0, 0, 0)'&&background!=='transparent';})()"));
  assert.equal(await evaluate("document.querySelectorAll('.rockdev-map-legend .draft-marker-sheet,[data-map-control-section=tools]').length"),0);
  await record('closed-proposal-keeps-marker-notice-visible-with-map-controls-closed',true);
  await button('Remove');
  await contextAt();await button('Add climbing place here');await button('Discard draft');await setLegend(false);
  assert(await evaluate("[...document.querySelectorAll('.workspace-panel-launcher button')].some(button=>button.textContent==='Offline')"));
  assert(await evaluate("!document.body.innerText.includes('Enable offline access')&&!document.body.innerText.includes('Open Mergin field project')"));
  await record('connected-release-keeps-sync-navigation-and-hides-retired-mergin-launcher');
  await switchWorkspace('Discovery');await setLegend(true);
  for (const resource of ["bootstrap", "catalog"]) {
    mismatch = resource;
    await eventually(()=>evaluate("!document.querySelector('[aria-label=\"Refresh locations\"]').matches('[aria-busy=true]')"));
    await evaluate("document.querySelector('[aria-label=\"Refresh locations\"]').click()");
    await eventually(() => evaluate(`!![...document.querySelectorAll('[data-ui=alert]')].find(a => a.querySelector('[data-ui=alert] > div:first-of-type > div:first-child')?.textContent === 'Update Rockdev')`));
    const banner = await evaluate(`(() => { const a=[...document.querySelectorAll('[data-ui=alert]')].find(a=>a.querySelector('[data-ui=alert] > div:first-of-type > div:first-child')?.textContent==='Update Rockdev');
      return {text:a.innerText,button:[...a.querySelectorAll('button')].some(b=>b.textContent==='Update Rockdev'&&!b.disabled),body:document.body.innerText}; })()`);
    assert(banner.button); assert.match(banner.text, /Protected field drafts will be kept/);
    assert(!/ZodError|invalid_literal|invalid_type|expected.*received/iu.test(banner.body), "Schema internals leaked into UI");
    await record(`${resource}-contract-mismatch-offers-friendly-update`, true);
    mismatch = undefined;
    await eventually(()=>evaluate("!document.querySelector('[aria-label=\"Refresh locations\"]').matches('[aria-busy=true]')"));
    await evaluate("document.querySelector('[aria-label=\"Refresh locations\"]').click()");
    await eventually(() => evaluate(`![...document.querySelectorAll('[data-ui=alert] > div:first-of-type > div:first-child')].some(a=>a.textContent==='Update Rockdev')`));
    await settle(true, 3);
  }
  await setLegend(false);
  await evaluate(`void window.workspaceDiscoveryFixture.map.jumpTo({center:${JSON.stringify(reviewCandidate.location.coordinates)},zoom:18})`);
  await eventually(()=>evaluate(`(()=>{const m=window.workspaceDiscoveryFixture.map;
    return !m.isMoving()&&m.areTilesLoaded()&&m.queryRenderedFeatures(m.project(${JSON.stringify(reviewCandidate.location.coordinates)}),
      {layers:['rockdev-detector-candidates']}).some(f=>f.properties.id===${JSON.stringify(reviewCandidate.candidateId)});})()`));
  await evaluate('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  const beforeCandidateChoice=await evaluate('JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())');
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...await screen(reviewCandidate.location.coordinates),button:'none'});
  await mapClick(reviewCandidate.location.coordinates);
  // The tapped place and candidate markers win over the scan cell beneath them; the cell stays reachable off the markers.
  await eventually(()=>evaluate("document.querySelector('.map-hit-chooser')?.textContent.includes('2 objects at this location')"));
  assert.equal(await evaluate("document.querySelectorAll('.map-hit-choice').length"),1,'Only Rockdev places expand by default');
  assert.equal(await evaluate("document.querySelectorAll('[data-map-hit-category=\"SCAN_CELL\"]').length"),0,'An area beneath tapped markers is not offered');
  await click(`[data-ui=collapse-item]:has([data-map-hit-category="CANDIDATE"]) [data-ui=collapse-header]`);
  await eventually(()=>evaluate("document.querySelectorAll('.map-hit-choice').length===2"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('.map-hit-choice strong')].map(e=>e.textContent).sort()"),
    ['Boulder','Fixture boulder']);
  assert.equal(await evaluate('JSON.stringify(window.workspaceDiscoveryFixture.map.getCenter())'),beforeCandidateChoice);
  await evaluate("[...document.querySelectorAll('.map-hit-choice')].find(e=>e.querySelector('strong').textContent==='Boulder').dataset.reviewChoice='true'");
  await click('[data-review-choice]');
  await record('candidate-place-and-scan-cell-overlap-uses-stationary-shared-chooser',true);
  await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Review candidate into place\"]')"));
  await click('[aria-label="Reviewed place stage"]');
  await eventually(()=>evaluate("document.querySelectorAll('[data-ui=select-menu]:not([hidden]) [data-ui=select-option]').length===1"));
  assert.deepEqual(await evaluate("[...document.querySelectorAll('[data-ui=select-menu]:not([hidden]) [data-ui=select-option]')].map(e=>e.textContent)"),
    ['Early']);
  await evaluate("[...document.querySelectorAll('[data-ui=select-option]')].find(e=>e.textContent==='Early').click()");
  assert(await evaluate("!document.querySelector('[aria-label=\"Place review reason\"]')"));
  await click('[aria-label="Review candidate into place"] button[data-variant=primary]');
  await eventually(()=>evaluate("document.body.innerText.includes('Fixture retry: connection interrupted')"));
  await click('[aria-label="Review candidate into place"] button[data-variant=primary]');
  async function expandPhotos(){
    await eventually(()=>evaluate("!!document.querySelector('.explorer-detail-panel:not([hidden]) .rockexplorer-media-groups [data-ui=collapse-header]')"));
    await evaluate("document.querySelector('.explorer-detail-panel:not([hidden]) .rockexplorer-media-groups [data-ui=collapse-header][aria-expanded=false]')?.click()");
  }
  await expandPhotos();
  await eventually(()=>evaluate("!!document.querySelector('[aria-label=\"Saved development place\"]')&&document.body.innerText.includes('No photos yet.')"));
  assert.equal(await evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]').textContent"),'Map');
  assert.equal(photoFixture.writes.length,0,'Saving without photos must not start media work');
  await record('candidate-saved-inline-without-photos',true);
  const reviews=requests.filter(r=>r.path.endsWith('/review'));
  assert.equal(reviews.length,2);assert.deepEqual(reviews[0].body,reviews[1].body,'A retry changed its review identity');
  assert.equal(reviews[1].body.lifecycle,'DEVELOPMENT_STARTED');
  assert(!('reason' in reviews[1].body));
  assert(await evaluate("document.querySelector('.explorer-detail-panel:not([hidden])').innerText.includes('Early')"));
  await button('Open place');
  // The accepted candidate can stay visible while its evidence is selected.
  // Opening the saved place removes that temporary context marker.
  await eventually(()=>evaluate("(async()=>{const data=await window.workspaceDiscoveryFixture.map.getSource('rockdev-detector-candidates').getData();return data.features.length===2;})()"));
  async function openAuthoring(){
    await eventually(()=>evaluate("!!document.querySelector('#workspace-context .rockdev-record-authoring > summary')"));
    await evaluate("document.querySelector('#workspace-context .rockdev-record-authoring:not([open]) > summary')?.click()");
  }
  await eventually(()=>evaluate("(()=>{const tab=[...document.querySelectorAll('.rockexplorer-sections button')].find(e=>e.textContent==='Sources');if(!tab)return false;tab.click();return true;})()"));
  await openAuthoring();
  await eventually(()=>evaluate("!![...document.querySelectorAll('button')].find(e=>e.textContent==='Open discovery evidence')"));
  assert.equal(await evaluate("document.querySelector('.explorer-detail-panel:not([hidden]) .workspace-management').open"),false);
  await click('.explorer-detail-panel:not([hidden]) .workspace-management > summary');
  assert(await evaluate("document.querySelector('.explorer-detail-panel:not([hidden])').innerText.includes('Deletion is blocked')"));
  assert(await evaluate("![...document.querySelectorAll('.explorer-detail-panel:not([hidden]) button')].some(e=>e.textContent==='Delete mistaken place'&&!e.disabled)"));
  await record('candidate-review-retries-once-and-becomes-shared-place',true);
  await button('Open discovery evidence');
  await eventually(()=>evaluate("document.body.innerText.includes('Place stage: Early')"));
  assert(await evaluate("!document.querySelector('[aria-label=\"Review candidate into place\"]')"));
  await button('Open place');
  await eventually(()=>evaluate("document.querySelector('[data-explorer-toolbar] .rockexplorer-views-nav [aria-current=page]').textContent==='Map'"));
  await button('Topos');await openAuthoring();await expandPhotos();
  // The full-bleed desktop map reaches the bottom edge of the window.
  await eventually(()=>evaluate("Math.abs(document.querySelector('.site-map').getBoundingClientRect().bottom-innerHeight)<2"));
  await record('reviewed-evidence-links-back-to-single-place-lifecycle',true);
  // Add photos later through the same saved-place workspace, then retry a lost completion.
  const choosePhotos = async names => evaluate(`(async()=>{const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#938470';ctx.fillRect(0,0,32,32);
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const transfer=new DataTransfer();
    for(const name of ${JSON.stringify(names)})transfer.items.add(new File([blob],name,{type:'image/png'}));
    const input=[...document.querySelectorAll('input[aria-label="Choose boulder photos"]')].find(e=>!e.disabled&&e.closest('.explorer-detail-panel')?.hidden===false);
    if(!input)throw Error('Missing enabled photo picker');input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  const fill = async (selector,value) => evaluate(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(value)});input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await eventually(()=>evaluate("!!document.querySelector('input[aria-label=\"Choose boulder photos\"]:not(:disabled)')"));
  await choosePhotos(['first.png','second.png']);
  await eventually(()=>evaluate("document.body.innerText.includes('Fixture completion response lost')&&document.querySelectorAll('.rockexplorer-topo-card').length===2"));
  assert.equal(photoFixture.writes.filter(w=>w.path.endsWith('/photo-uploads')).length,2);
  assert.equal(photoFixture.writes.filter(w=>w.path.includes('/__photo_fixture__/upload/')).length,2);
  await button('Retry');
  await eventually(()=>evaluate("!document.querySelector('.photo-upload-item')"));
  assert.equal(photoFixture.writes.filter(w=>w.path.endsWith('/photo-uploads')).length,2);
  assert.equal(photoFixture.writes.filter(w=>w.path.includes('/__photo_fixture__/upload/')).length,2);
  await record('later-multi-photo-upload-and-completion-retry',true);
  // Add problem creates a draft and goes straight to drawing, with the photo's problems beside the canvas.
  await button('Add problem');
  await eventually(()=>photoFixture.writes.some(write=>write.path.endsWith('/problems')));
  await eventually(()=>evaluate("window.crossOriginIsolated&&!!document.querySelector('.drawpile-workflow-canvas.ready')"));
  assert((await evaluate("document.querySelector('.drawpile-workflow-canvas.ready').src")).startsWith(drawpileBoundary.entry+'?workflow='));
  assert.equal(photoFixture.writes.filter(write=>write.path.endsWith('/editor-launches')).length,1);
  await eventually(()=>evaluate("!!document.querySelector('.drawpile-workflow-modal .topo-workspace-sidebar')?.innerText.includes('Climbs on this photo')"));
  await record('add-problem-opens-drawing-with-problem-list',true);
  await record('problem-editor-negotiates-isolated-scoped-bridge',true,{nativeDrawpileRendering:false,syntheticBoundary:true});
  await click('.drawpile-workflow-modal [data-ui=modal-close] button');
  await eventually(()=>photoFixture.writes.some(write=>write.path.endsWith('/editor-done')));
  await eventually(()=>evaluate("!document.querySelector('.drawpile-workflow-canvas.ready')"));
  await eventually(()=>evaluate("document.querySelectorAll('.rockexplorer-problem').length===1"));
  await record('problem-created-on-protected-photo',true);
  // Manual creation carries selected photos into the identical inline workspace.
  await click('.explorer-detail-panel:not([hidden]) .explorer-panel-heading-actions [aria-label="Close selection"]');await contextAt();await button('Add climbing place here');
  await eventually(()=>evaluate("!!document.querySelector('.create-location-card')"));
  await fill('.create-location-card input[id$=name]','Manual photo boulder');
  await choosePhotos(['manual-one.png','manual-two.png']);
  assert.equal(await evaluate("document.querySelectorAll('.create-location-card .photo-upload-item').length"),2);
  await cdp('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});await delay(200);
  assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"));await record('mobile-manual-multi-photo-selection',true);
  await button('Create boulder');await expandPhotos();
  await eventually(async()=>{const state=await savedWorkspaceState();return state.saved&&state.photos===2;});
  await assertSavedWorkspaceStable();
  assert.equal(requests.filter(r=>r.path==='/api/v4/rockdev/places/point-proposals').length,1);
  assert(await evaluate("document.documentElement.scrollWidth<=innerWidth"));await record('manual-create-saves-photos-inline-on-mobile',true);
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal((await facts()).mapErrors.length, 0, JSON.stringify((await facts()).mapErrors));
  succeeded = true;
  }
} catch (error) {
  await writeFile(join(runtime,'failure-context.json'),JSON.stringify({mainFrameId,mainContextId,
    facts:await facts().catch(caught=>({error:caught.message})),body:await evaluate('document.body.innerText').catch(caught=>caught.message),
    reactErrors:await evaluate('window.workspaceDiscoveryFixture?.reactErrors').catch(()=>undefined),
    navigationTouch:await evaluate('window.workspaceNavigationTouchDiagnostics').catch(()=>undefined),
    navigationClicks:await evaluate('window.workspaceNavigationClicks').catch(()=>undefined),
    phoneSheet:await evaluate("(()=>{const p=document.querySelector('#workspace-context');return p?{detent:p.dataset.sheetDetent,dragging:p.dataset.dragging,hidden:p.hidden,rect:p.getBoundingClientRect().toJSON(),viewport:[innerWidth,innerHeight]}:null;})()").catch(()=>undefined),
    reactCommits:await evaluate('window.workspaceReactCommits').catch(()=>undefined),
    reactComponentCommits:await evaluate('window.workspaceReactComponentCommits').catch(()=>undefined),
    nestedReactUpdates:await evaluate('window.workspaceNestedReactUpdates').catch(()=>undefined),
    map:await evaluate("(()=>{const m=window.workspaceDiscoveryFixture?.map;return {exists:!!m,loaded:m?.loaded(),center:m?.getCenter(),layers:m?.getStyle().layers.map(l=>l.id),candidates:m?.getSource('rockdev-detector-candidates')?._data};})()").catch(caught=>caught.message)},null,2)+'\n');
  if(mode==='phone')await writeFile(join(runtime,'phone-input.json'),JSON.stringify(await evaluate('window.phoneInput').catch(()=>null),null,2)+'\n');
  try {const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});await writeFile(join(runtime,'failure.png'),Buffer.from(shot.data,'base64'));} catch {}
  terminalError = error instanceof Error?error.stack:String(error);
  try { await writeFile(join(runtime, "failure-state.json"), JSON.stringify({ facts: await facts(), body: await evaluate("document.body.innerText"), legend:await evaluate("(()=>{const e=document.querySelector('.rockdev-map-legend'),r=e.getBoundingClientRect(),s=getComputedStyle(e);return{x:r.x,width:r.width,declaredWidth:s.width,display:s.display,overflow:s.overflow,classes:e.className,expanded:e.open};})()"), grid: await evaluate("(async()=>{const m=window.workspaceDiscoveryFixture.map;return {data:await m.getSource('rockdev-scan-coverage').getData(),rendered:m.queryRenderedFeatures({layers:['rockdev-scan-coverage-fill']}).map(f=>f.properties),center:m.getCenter(),zoom:m.getZoom()};})()") }, null, 2)); } catch {}
} finally {
  if(build.nestedUpdateDiagnostics)await writeFile(join(runtime,'nested-react-updates.json'),JSON.stringify(
    await evaluate('window.workspaceNestedReactUpdates??[]').catch(()=>[]),null,2)+'\n');
  socket?.close(); for (const waiter of pending.values()) waiter.reject(new Error("Browser regression ended")); pending.clear();
  await phoneAutomation?.close();
  browser.kill("SIGTERM"); await Promise.race([once(browser, "exit"), delay(3000)]);
  if (browser.exitCode === null && browser.signalCode === null) { browser.kill("SIGKILL"); await once(browser, "exit"); }
  // Chromium subprocesses can finish writing their final preferences just after
  // the browser process exits. Retry only this runner's recorded profile.
  await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  await new Promise(done => server.close(done));
  await writeFile(join(runtime, "chromium.log"), browserLog);
  const changedAfter=await sourceChanges(),frozenSources=changedBefore.length===0&&changedAfter.length===0;
  if(requireFrozen&&!frozenSources){succeeded=false;terminalError='Source changed during the browser run';}
  const report = { mode,passed: succeeded, diagnosticOnly:!frozenSources||build.nestedUpdateDiagnostics===true||process.env.ROCKDEV_TEST_REACT_DIAGNOSTICS==='1',frozenSources,changedBefore,changedAfter,terminalError, checks, requests, errors, build, runtime,
    fixtureRole,...(exploration?{explorationRequests:exploration.requests}:{}),
    syntheticActorOnly: true, externalNetworkAllowed: false, fieldWrites: 0, syntheticMediaWrites: photoFixture.writes, browserCleanedUp: true,
    scope: "Real connected Workspace controls and MapLibre candidate rendering; mocked API and synthetic raster. Browser draft durability and backend persistence are separately verified." };
  await writeFile(join(runtime, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(JSON.stringify({ passed: succeeded, report: join(runtime, "report.json"), terminalError }));
}
if (!succeeded) process.exitCode = 1;
