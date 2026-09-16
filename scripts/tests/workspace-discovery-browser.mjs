// Development only. Build and browser phases run sequentially in bounded scopes.
// Example (from repository root):
// node --import tsx scripts/tests/workspace-discovery-browser.mjs build /absolute/proof
// node --import tsx scripts/tests/workspace-discovery-browser.mjs run /absolute/proof
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, writeFile, stat } from "node:fs/promises";
import { isAbsolute, join, resolve, extname } from "node:path";
import { candidatePage, zeroStatus, bootstrap as baseBootstrap, catalog, places, coverage, coverageStatus } from "./workspace-discovery-fixtures.mjs";

const bootstrap={...baseBootstrap,capabilities:{...baseBootstrap.capabilities,canAdmin:true}};
const [mode, output] = process.argv.slice(2);
assert(["build", "run"].includes(mode) && output && isAbsolute(output), "Explicit mode and absolute isolated output are required");
const repository = resolve(import.meta.dirname, "../..");
const staticRoot = join(output, "static");
const entry = "test/browser-workspace-discovery.html";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
await mkdir(output, { recursive: true, mode: 0o700 });
if (mode === "build") {
  const { build } = await import("esbuild");
  assert(!(await stat(staticRoot).catch(() => undefined)), "Keep every earlier build attempt");
  const sourceFiles = ["apps/rockdev-web/src/RockdevWorkspace.tsx", "apps/rockdev-web/src/MapLayerControl.tsx",
    "apps/rockdev-web/src/RockdevOfflineContext.tsx", "apps/rockdev-web/src/server-contract.ts",
    "apps/rockdev-web/test/browser-workspace-discovery.tsx", "scripts/tests/workspace-discovery-fixtures.mjs",
    "scripts/tests/workspace-discovery-browser.mjs"];
  const sources = await Promise.all(sourceFiles.map(async path => ({ path, sha256: hash(await readFile(join(repository, path))) })));
  await build({ absWorkingDir: repository, entryPoints: [join(repository, "apps/rockdev-web/test/browser-workspace-discovery.tsx")],
    bundle: true, format: "esm", platform: "browser", jsx: "automatic", target: "es2022", minify: false,
    outdir: join(staticRoot, "test"), define: { "process.env.NODE_ENV": '"production"', "import.meta.env": '{}' },
    alias: { "@topomare/rockdev-contracts": join(repository, "packages/contracts/src/index.ts") },
  });
  const html = (await readFile(join(repository, "apps/rockdev-web", entry), "utf8"))
    .replace('/test/browser-workspace-discovery.tsx', '/test/browser-workspace-discovery.js')
    .replace('</head>', '<link rel="stylesheet" href="/test/browser-workspace-discovery.css"></head>');
  await writeFile(join(staticRoot, entry), html);
  for (const source of sources) assert.equal(hash(await readFile(join(repository, source.path))), source.sha256, "Source changed during build");
  await writeFile(join(output, "build.json"), JSON.stringify({ mode: "production", bundler: "esbuild", entry, sources,
    serviceWorker: false, unusedTrailAndPortableArchiveWorkers: true }, null, 2) + "\n");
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
const browser = spawn("/usr/lib64/chromium-browser/chromium-browser", ["--headless=new", "--no-sandbox",
  "--disable-dev-shm-usage", "--enable-unsafe-swiftshader", "--enable-webgl", "--disable-gpu-sandbox",
  "--use-gl=angle", "--use-angle=swiftshader", "--disable-background-networking", "--renderer-process-limit=1",
  "--num-raster-threads=1", "--disable-component-update", "--disable-sync", "--no-first-run",
  `--user-data-dir=${profile}`, "--remote-debugging-port=0", "about:blank"],
  { stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent-rockdev-test-bus" } });
let browserLog = "", socket, sequence = 0, online = true, summary = "503", mismatch, succeeded = false, terminalError;
const requests = [], errors = [], checks = [], pending = new Map();
let automaticScanning=true, paused=false, manualCells=[];
const workCounts={total:2,queued:1,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const discoveryProgress=()=>({schemaVersion:5,contract:'topomare.rockdev.discovery-progress.v5',generatedAt:new Date().toISOString(),
  paused,automaticScanning,manualCells,priority:0,scans:workCounts,lidar:workCounts,imagery:{...workCounts,total:0,queued:0,completed:0},
  acquisition:{total:1,awaiting:0,downloading:0,preparing:0,registered:1,unavailable:0,retrying:0,needsAttention:0},
  lastProgressAt:null,resultsRevision:'fixture-1',active:[],recent:[],problems:[],plans:[]});
const scanProperties={id:'512:-144:-260',stage:'PARTIAL',paused:false,retrying:0,needsAttention:0,updating:false,areas:1,
  scans:workCounts,lidar:workCounts,imagery:{...workCounts,total:0,queued:0,completed:0},lastCompletedAt:null,retryAt:null,failureCode:null,candidateCount:3,center:[-9.0908,38.4405]};
const discoveryCoverage=()=>({schemaVersion:5,contract:'topomare.rockdev.discovery-coverage.v5',generatedAt:new Date().toISOString(),
  cellSizeMetres:512,aggregated:false,summary:{...scanProperties,id:'view'},features:[{type:'Feature',id:scanProperties.id,properties:scanProperties,
    geometry:{type:'Polygon',coordinates:[[[-9.092,38.4395],[-9.0895,38.4395],[-9.0895,38.4415],[-9.092,38.4415],[-9.092,38.4395]]]}}]});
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
    if (!path.startsWith("/api/")) return await cdp("Fetch.continueRequest", { requestId });
    if(request.method==='POST') {
      const body=JSON.parse(request.postData);
      if(path==='/api/v5/rockdev/detector/scanning/control') {
        if(body.automaticScanning!==undefined)automaticScanning=body.automaticScanning;
        if(body.paused!==undefined)paused=body.paused;
        requests.push({path,body});return await fulfill(requestId,{recorded:true});
      }
      if(path==='/api/v5/rockdev/detector/scanning/cells') {
        assert.deepEqual(body.cells,[{x:-144,y:-260}]);
        requests.push({path,body});manualCells=[{x:-144,y:-260,state:'QUEUED',reason:null,center:scanProperties.center}];
        return await fulfill(requestId,{requestId:body.requestId,requested:1,skipped:0});
      }
      throw Error('Unexpected fixture mutation: '+path);
    }
    assert.equal(request.method, "GET", "Only fixture scan-control writes are permitted");
    requests.push({ path, query: url.search, online, summary, mismatch: mismatch ?? null });
    if (!online) return await cdp("Fetch.failRequest", { requestId, errorReason: "InternetDisconnected" });
    if(path==='/api/v5/rockdev/detector/progress')return await fulfill(requestId,discoveryProgress());
    if(path==='/api/v5/rockdev/detector/coverage'){await delay(700);return await fulfill(requestId,discoveryCoverage());}
    if (path === "/api/v5/rockdev/detector/status") return await fulfill(requestId,
      summary === "503" ? { error: "Fixture summary unavailable" } : zeroStatus, summary === "503" ? 503 : 200);
    if (path === "/api/v5/rockdev/detector/candidates/map") {
      assert(Number(url.searchParams.get("east")) - Number(url.searchParams.get("west")) < 5);
      return await fulfill(requestId, candidatePage);
    }
    if (path === "/api/v4/rockdev/map-catalog") return await fulfill(requestId,
      mismatch === "catalog" ? { ...catalog, schemaVersion: 3, contract: "topomare.rockdev.map-catalog.v3" } : catalog);
    if (path === "/api/v4/rockdev/workspace-bootstrap") return await fulfill(requestId,
      mismatch === "bootstrap" ? { ...bootstrap, schemaVersion: 3, contract: "topomare.rockdev.bootstrap.v3" } : bootstrap);
    if (path === "/api/v3/rockdev/places/viewport") return await fulfill(requestId, places);
    if (path === "/api/v4/rockdev/coverage") return await fulfill(requestId, coverage);
    if (path === "/api/v4/rockdev/coverage/status") return await fulfill(requestId, coverageStatus);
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
      mapErrors: window.workspaceDiscoveryFixture?.mapErrors ?? [] }; })()`);
}
async function click(selector) {
  const point = await evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e || e.disabled) throw Error('Control absent or disabled');
    e.scrollIntoView({block:'center'}); const r=e.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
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
  await cdp("Emulation.setDeviceMetricsOverride", { width: 1400, height: 950, deviceScaleFactor: 1, mobile: false });
  await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  await cdp("Page.navigate", { url: `${base}/${entry}` });
  await settle(true, 3);
  assert.match((await facts()).message, /summary is unavailable/);
  await record("status-503-keeps-three-visible-candidates", true);
  await eventually(()=>evaluate("(async()=>{const s=window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage');return s&&(await s.getData()).features.length===1;})()"));
  await evaluate(`(() => {const m=window.workspaceDiscoveryFixture.map;window.coverageClears=0;window.originalMap=m;
    const source=m.getSource('rockdev-scan-coverage'),set=source.setData.bind(source);
    source.setData=data=>{if(data.features?.length===0)window.coverageClears++;return set(data);};m.jumpTo({zoom:16.5});})()`);
  await delay(300);
  assert.equal(await evaluate("(async()=>(await window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage').getData()).features.length)()"),1,'Coverage disappeared while zoom response was pending');
  await delay(850);
  assert.equal(await evaluate("window.coverageClears"),0,'Zoom cleared the coverage source');
  assert(await evaluate("window.originalMap===window.workspaceDiscoveryFixture.map"),'Zoom rebuilt the basemap');
  assert(await evaluate("!!document.querySelector('.legend-scan-stages svg rect')"),'Legend does not show area swatches');
  await record('zoom-retains-coverage-and-map',true);
  async function button(text){const selector=await evaluate(`(() => {const b=[...document.querySelectorAll('button')].find(b=>b.textContent===${JSON.stringify(text)});if(!b)throw Error('Missing button');b.dataset.fixtureControl='target';return '[data-fixture-control=target]';})()`);await click(selector);await evaluate("document.querySelector('[data-fixture-control=target]')?.removeAttribute('data-fixture-control')");}
  await click('[aria-label="Automatic scanning"]');
  await eventually(()=>evaluate("document.querySelector('[aria-label=\"Automatic scanning\"]').getAttribute('aria-checked')==='false'"));
  await button('Pause scanning');await eventually(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Resume scanning')"));
  await button('Resume scanning');await eventually(()=>evaluate("[...document.querySelectorAll('button')].some(b=>b.textContent==='Pause scanning')"));
  await button('Select scan cells');
  await evaluate(`(() => {const m=window.workspaceDiscoveryFixture.map,p=m.project({lng:-9.0913,lat:38.4405});m.fire('click',{point:p,lngLat:{lng:-9.0913,lat:38.4405},originalEvent:{}});})()`);
  await eventually(()=>evaluate("(async()=>(await window.workspaceDiscoveryFixture.map.getSource('rockdev-scan-coverage').getData()).features[0].properties.selected===true)()"));
  await record('selected-cell-visible',true);
  await button('Scan 1 selected cell next');
  await eventually(()=>requests.some(r=>r.path.endsWith('/scanning/cells')));
  await eventually(()=>evaluate("document.body.innerText.includes('Selection submitted.')"));
  assert(!automaticScanning,'Manual selection unexpectedly enabled automatic scanning');
  await click('[aria-label="Automatic scanning"]');await eventually(()=>automaticScanning);
  await record('manual-selection-and-independent-controls',true);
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
  await click(switchSelector); await settle(true, 3); await record("user-can-enable-again-after-reconnect");
  for (const resource of ["bootstrap", "catalog"]) {
    mismatch = resource;
    await click('[aria-label="Refresh locations"]');
    await eventually(() => evaluate(`!![...document.querySelectorAll('.ant-alert')].find(a => a.querySelector('.ant-alert-message')?.textContent === 'Update Rockdev')`));
    const banner = await evaluate(`(() => { const a=[...document.querySelectorAll('.ant-alert')].find(a=>a.querySelector('.ant-alert-message')?.textContent==='Update Rockdev');
      return {text:a.innerText,button:[...a.querySelectorAll('button')].some(b=>b.textContent==='Update Rockdev'&&!b.disabled),body:document.body.innerText}; })()`);
    assert(banner.button); assert.match(banner.text, /Saved offline work will be kept/);
    assert(!/ZodError|invalid_literal|invalid_type|expected.*received/iu.test(banner.body), "Schema internals leaked into UI");
    await record(`${resource}-contract-mismatch-offers-friendly-update`, true);
    mismatch = undefined;
    await click('[aria-label="Refresh locations"]');
    await eventually(() => evaluate(`![...document.querySelectorAll('.ant-alert-message')].some(a=>a.textContent==='Update Rockdev')`));
    await settle(true, 3);
  }
  assert.equal(errors.length, 0, JSON.stringify(errors));
  assert.equal((await facts()).mapErrors.length, 0, JSON.stringify((await facts()).mapErrors));
  succeeded = true;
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
