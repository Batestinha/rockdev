import {accessStyles} from './build-access-browser-fixture.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';
import { firefox } from 'playwright-core';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorBrowseIndex} from '@topomare/rockexplorer/climbing/editor-browse';
import {emptyRatingAuthority,resolveRatings} from '@topomare/rockexplorer/climbing/ratings';
import { RockdevBrowsePageV2Schema, RockdevPlaceMediaResponseV5Schema, RockdevArchiveRequestSchema } from '@topomare/rockdev-contracts';
import {isolatedBrowserHeaders,workspaceDrawpileBoundary} from '../../../scripts/tests/workspace-drawpile-boundary.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const mobile = process.env.ROCKDEV_MOBILE_LAYOUT === '1';
const browserEngine = process.env.ROCKDEV_BROWSER_ENGINE ?? 'chromium';
const output = path.resolve(process.argv[2] ?? '/tmp/rockdev-browse-recovery');
await mkdir(output, { recursive: true });
const run = await mkdtemp(path.join(output, 'run-'));
console.log(JSON.stringify({owner:'browse-recovery-browser',transientBuild:run,removalCondition:'finally; reports and screenshots retained'}));
await build({ absWorkingDir: root, entryPoints: ['apps/rockdev-web/test/browser-browse-recovery.tsx'],
  bundle: true, format: 'esm', platform: 'browser', jsx: 'automatic', target: 'es2022', outdir: run,
  loader: {'.ttf':'dataurl','.woff2':'dataurl'},
  plugins:[accessStyles(root),{name:'fixture-public-fonts',setup(builder){
    builder.onResolve({filter:/^\/map-assets\/fonts\/[^/]+\.(?:ttf|woff2)$/},args=>({path:path.join(root,'apps/rockdev-web/public',args.path)}));
  }}],
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  alias: { '@topomare/rockdev-contracts': path.join(root, 'packages/contracts/src/index.ts') } });
const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
const time = '2026-09-22T00:00:00.000Z', counts = {}, requests = [], errors = [];
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const drawingId='33333333-3333-4333-8333-333333333333',problemId='44444444-4444-4444-8444-444444444444';
const secondProblemId='55555555-5555-4555-8555-555555555555';
const publishedFields={
  revision:1,description:'Shared published record',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
  spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
};
const climbId=index=>`44444444-1111-4111-8111-00000000000${index}`;
const rock=ClimbingRecordSchema.parse({...publishedFields,id:ids[0],parentId:null,kind:'BOULDER',name:'Fixture rock',
  media:[{id:drawingId,assetId:drawingId,kind:'PHOTO',revision:1,problemIds:[climbId(0)]}]});
const browseClimbs=['PROBLEM','PROBLEM','ROUTE','PITCH'].map((kind,index)=>ClimbingRecordSchema.parse({
  ...publishedFields,id:climbId(index),kind,name:['Drawn problem','Undrawn problem','Browse route','Browse pitch'][index],
  parentId:kind==='PITCH'?climbId(2):rock.id,
  ...(index===0?{presentation:{mediaOrder:[],numberingRevision:1,numberingPending:false,stableCode:null,photoId:drawingId,documentId:null}}:{}),
}));
const mediaRock=ClimbingRecordSchema.parse({...publishedFields,id:ids[1],parentId:null,kind:'BOULDER',name:'Root 2'});
const lockedRatings=resolveRatings({kind:'PROBLEM',createdByHuman:true,baseline:null,sourceQuality:null,
  authority:{...emptyRatingAuthority(),gradeEverEstablished:true,grade:{lower:'6A',upper:'6A',voters:5}}});
const mediaProblems=[{id:problemId,name:'Fixture problem'},{id:secondProblemId,name:'Second line'}].map(problem=>
  ClimbingRecordSchema.parse({...publishedFields,...problem,kind:'PROBLEM',parentId:mediaRock.id,ratings:lockedRatings,grade:lockedRatings.grade.value}));
const owner=new ClimbingExplorerIndex([rock,...browseClimbs,mediaRock,...mediaProblems].map(record=>({record,updatedAt:time})),new Map(),'browse-regression');
const browseNodes=new Map(new ClimbingEditorBrowseIndex(owner).nodes({mode:'FLAT'}).map(node=>[node.problemId,node]));
assert.equal(browseNodes.get(climbId(0)).photoId,drawingId);
assert.equal(browseNodes.get(climbId(1)).photoId,null);
const capabilities={canAddProblem:false,canEditProblem:true,canOpenEditor:true,canArchiveProblem:true,
  canRestoreProblem:true,canArchiveTopo:true,canRestoreTopo:true,canSubmitToCatalog:false};
let problemName='Fixture problem', description='Start on the low holds', metadataRevision=1;
let problemArchived=false,topoArchived=false,failedEdit=false;
let fieldRevision=1;
let highball=null,highballRevision=1;
const writes=[];
let base;
const server = createServer(async (request, response) => {
  const send = (value, status = 200, type = 'application/json') => {
    response.writeHead(status, { 'content-type': type, 'cache-control': 'no-store',...isolatedBrowserHeaders,
      'set-cookie': 'topomare_csrf=fixture-csrf; Path=/; SameSite=Strict',
      'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' https://rockdevdraw.topomare.de; frame-src https://rockdevdraw.topomare.de; font-src 'self' data:; worker-src 'self' blob:" });
    response.end(Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value));
  };
  try {
    const url = new URL(request.url, base);
    if (url.pathname === '/') return send('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/browser-browse-recovery.css"></head><body><div id="root"></div><script type="module" src="/browser-browse-recovery.js"></script></body></html>', 200, 'text/html');
    if (/^\/browser-browse-recovery\.(js|css)$/.test(url.pathname)) return send(await readFile(path.join(run, url.pathname.slice(1))), 200,
      url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
    if (url.pathname === '/fixture.png') return send(png, 200, 'image/png');
    if (url.pathname === '/platform-api/v1/auth/session') return send({user:{id:ids[0],displayName:'Synthetic browser fixture'}});
    if (!url.pathname.startsWith('/api/')) return send('', 404);
    if (url.pathname === '/api/health/live') return send({status:'ok'});
    if (url.pathname === '/api/v1/rockdev/climbing/explorer/detail') {
      const item=owner.item(url.searchParams.get('id'));
      return item?send(item):send({},404);
    }
    if (url.pathname === '/api/v1/rockdev/climbing/explorer') return send(owner.page(Object.fromEntries(url.searchParams)));
    if (url.pathname.startsWith('/api/v1/rockdev/climbing/records/')) {
      const record=owner.records.get(url.pathname.split('/').at(-1));return record?send(record):send({},404);
    }
    if (url.pathname === '/api/v1/rockdev/problems/without-drawing') return send({problems:[]});
    if (request.method==='POST'&&url.pathname==='/api/v18/rockdev/offline/workspace') return send({message:'No offline pack in this fixture'},404);
    if (/^\/api\/v1\/rockdev\/records\/[^/]+\/source$/.test(url.pathname)) return send({source:null});
    if(url.pathname.match(/^\/api\/v11\/rockdev\/places\/[^/]+\/events$/))return send('',204);
    if(url.pathname.match(/^\/api\/v11\/rockdev\/places\/[^/]+\/collaboration$/))return send({
      sequence:0,leases:[],presence:[],activity:[]});
    const fieldPath=`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/PROBLEM_NAME`;
    const highballPath=`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/CHARACTERISTIC_HIGHBALL`;
    const descriptionPath=`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/DESCRIPTION`;
    if(request.method==='GET'&&url.pathname===fieldPath)return send({placeId:ids[1],fieldRevision,
      value:problemName,projection:'VERIFIED'});
    if(request.method==='GET'&&url.pathname===highballPath)return send({placeId:ids[1],fieldRevision:highballRevision,
      value:highball,projection:'VERIFIED'});
    if(request.method==='GET'&&url.pathname===descriptionPath)return send({placeId:ids[1],fieldRevision:1,
      value:description,projection:'VERIFIED'});
    if (request.method !== 'GET') {
      assert.equal(request.headers['x-topomare-csrf'],'fixture-csrf');
      assert.equal(request.headers.origin,base);
      let text='';for await(const bytes of request){text+=bytes;assert(Buffer.byteLength(text)<65536);}
      const input=text?JSON.parse(text):{};
      writes.push({method:request.method,path:url.pathname,body:input});
      if(request.method==='POST'&&url.pathname===`${fieldPath}/lease`)return send({
        leaseId:'66666666-6666-4666-8666-666666666666',fieldRevision,
        expiresAt:new Date(Date.now()+45_000).toISOString()});
      if(request.method==='DELETE'&&url.pathname.startsWith(`${fieldPath}/lease/`))return send({released:true});
      if(request.method==='PATCH'&&url.pathname===fieldPath){
        assert.equal(input.expectedFieldRevision,fieldRevision);
        if(!failedEdit){failedEdit=true;return send({error:'provider_invalid',message:'Synthetic edit rejection'},503);}
        problemName=input.value;fieldRevision++;metadataRevision++;
        return send({fieldRevision,projection:'PENDING'});
      }
      if(request.method==='POST'&&url.pathname===`${highballPath}/lease`)return send({
        leaseId:'77777777-7777-4777-8777-777777777777',fieldRevision:highballRevision,
        expiresAt:new Date(Date.now()+45_000).toISOString()});
      if(request.method==='DELETE'&&url.pathname.startsWith(`${highballPath}/lease/`))return send({released:true});
      if(request.method==='PATCH'&&url.pathname===highballPath){
        assert.equal(input.expectedFieldRevision,highballRevision);
        assert.deepEqual(input.value,{key:'HIGHBALL',valueSchemaVersion:1,value:{}});
        highball=input.value;highballRevision++;metadataRevision++;
        return send({fieldRevision:highballRevision,projection:'PENDING'});
      }
      if(request.method==='POST'&&url.pathname===`${descriptionPath}/lease`)return send({
        leaseId:'88888888-8888-4888-8888-888888888888',fieldRevision:1,
        expiresAt:new Date(Date.now()+45_000).toISOString()});
      if(request.method==='DELETE'&&url.pathname.startsWith(`${descriptionPath}/lease/`))return send({released:true});
      if(request.method==='PATCH'&&url.pathname===descriptionPath)return send({
        error:'provider_unavailable',message:'Synthetic connection loss'},503);
      // Open topo editor starts on the first unfinished problem; any launch fails here to exercise recovery.
      if(request.method==='POST'&&[problemId,secondProblemId].some(id=>url.pathname===`/api/v6/rockdev/topo-problems/${id}/editor-launches`))
        return send({error:'editor_unavailable',message:'Synthetic editor launch rejection'},503);
      const lifecycle=url.pathname.match(/^\/api\/v6\/rockdev\/(topo-problems|drawing-documents)\/([^/]+)\/(archive|restore)$/);
      if(request.method==='POST'&&lifecycle){
        RockdevArchiveRequestSchema.parse(input);
        const isProblem=lifecycle[1]==='topo-problems';assert.equal(lifecycle[2],isProblem?problemId:drawingId);
        if(isProblem)problemArchived=lifecycle[3]==='archive';else topoArchived=lifecycle[3]==='archive';
        return send({targetId:lifecycle[2],targetKind:isProblem?'PROBLEM':'TOPO',archiveState:lifecycle[3]==='archive'?'ARCHIVED':'ACTIVE',lifecycleRevision:2,replayed:false});
      }
      throw Error(`Unexpected fixture mutation: ${request.method} ${url.pathname}`);
    }
    // The list also asks for opportunities (records=CANDIDATES); this fixture has none.
    if (url.pathname.endsWith('/browse') && url.searchParams.get('records') === 'CANDIDATES')
      return send(RockdevBrowsePageV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',
        mode:url.searchParams.get('mode')??'TREE',nextCursor:null,filterCatalogVersion:1,nodes:[]}));
    const key = url.pathname + ':' + (url.searchParams.get('cursor') ?? 'first');
    requests.push({ path: url.pathname, cursor: url.searchParams.get('cursor') });
    counts[key] = (counts[key] ?? 0) + 1;
    // Each page and media/preview boundary fails once, then really recovers.
    if (counts[key] === 1) return send({ error: 'provider_invalid', message: 'Synthetic integration rejection' }, 503);
    const second = url.searchParams.has('cursor'), index = second ? 1 : 0;
    if (url.pathname.endsWith('/browse')) {
      const mode=url.searchParams.get('mode')??'TREE';
      const entries=second?[{id:ids[1],name:'Root 2'}]:Array.from({length:100},(_,number)=>({
        id:`11111111-1111-4111-8111-${String(number+1).padStart(12,'0')}`,name:`Root ${String(number+1).padStart(3,'0')}`}));
      return send(RockdevBrowsePageV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',mode,
        nextCursor:second?null:'page-two',filterCatalogVersion:1,nodes:entries.map(({id,name},index)=>{
          const climb=!second&&index>=96?browseClimbs[index-96]:undefined;
          if(climb)return browseNodes.get(climb.id);
          return {
          nodeId:`place:${id}`,parentNodeId:'branch:ungrouped',kind:'BOULDER',name,
          path:[{nodeId:'branch:ungrouped',name:'Ungrouped',kind:'BRANCH'},
            {nodeId:`place:${id}`,name,kind:'BOULDER'}],placeId:id,candidateId:null,photoId:null,problemId:null,
          mapPlaceId:id,stage:'DEVELOPMENT_ADVANCED',archiveState:'ACTIVE',lastEditedAt:time,
          grade:null,description:null,characteristics:[],matched:true,hasChildren:true};})}));
    }
    if (/^\/api\/v7\/rockdev\/places\/[^/]+\/media$/u.test(url.pathname)) return send(RockdevPlaceMediaResponseV5Schema.parse({
      schemaVersion: 5, contract: 'topomare.rockdev.place-media.v5', placeId: ids[1], scopeKind: 'BOULDER', acceptsNewBoulderMedia: true,
      capabilities: { canAddBoulder: false, canAddPhoto: false, canDrawTopo: true, canCurateCatalog: false },
      boulders: [{ id: ids[1], parentPlaceId: null, name: 'Root 2', source: 'DIRECT', createdAt: time, characteristics: [], archivedTopoCount: topoArchived?1:0,
        photos: [{ id: ids[0], source: 'DIRECT', capturedAt: time, uploadedByCurrentUser: false, canDelete: false, canStartTopo: false,
          canAddProblem:false,hasTopo:true,previewKind: 'PHOTO',
          drawing:{id:drawingId,state:topoArchived?'ARCHIVED':'ACTIVE',archiveState:topoArchived?'ARCHIVED':'ACTIVE',
            ...(topoArchived?{archivedAt:time,archiveReason:'Fixture archive'}:{}),previewUpdating:false,
            archivedProblemCount:problemArchived?1:0,catalogState:'NOT_LINKED',capabilities,
            completedProblemCount:0,draftProblemCount:problemArchived?1:2,
            problems:[{id:problemId,stableCode:'R001',presentationName:problemName??'Problem R001',problemName,
              description,metadataRevision,characteristics:highball?[{...highball,resolution:'DIRECT',
                sourceSubject:{kind:'PROBLEM',subjectId:problemId},observedAt:time}]:[],archiveState:problemArchived?'ARCHIVED':'ACTIVE',
              ...(problemArchived?{archivedAt:time,archiveReason:'Fixture archive'}:{}),layerReady:true,
              drawingStatus:{state:'UNKNOWN',revision:null},complete:false,
              editorLease:{state:'AVAILABLE'},catalogState:'NOT_LINKED',capabilities},
              {id:secondProblemId,stableCode:'R002',presentationName:'Second line',problemName:'Second line',
                description:'Start at the right edge',metadataRevision:1,characteristics:[],archiveState:'ACTIVE',
                layerReady:true,drawingStatus:{state:'UNKNOWN',revision:null},complete:false,
                editorLease:{state:'AVAILABLE'},catalogState:'NOT_LINKED',capabilities}]}}] }],
    }));
    if (url.pathname.endsWith('/preview-authorization')) return send({ photoId: ids[0], previewKind: 'PHOTO', sha256: 'a'.repeat(64),
      url: `${base}/fixture.png`, expiresAt: new Date(Date.now() + 60_000).toISOString() });
    if (url.pathname.endsWith('/read-authorization')) return send({url:`${base}/fixture.png`,sha256:'a'.repeat(64),
      expiresAt:new Date(Date.now()+60_000).toISOString()});
    throw new Error(`Unexpected browser integration request: ${url.pathname}`);
  } catch (error) { errors.push(error.message); send({ message: error.message }, 500); }
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
base = `http://127.0.0.1:${server.address().port}`;
const drawpileBoundary=workspaceDrawpileBoundary(base);
let browser, playwrightBrowser, playwrightContext, playwrightPage;
if (browserEngine === 'chromium') {
  browser = spawn(process.env.CHROMIUM_BINARY ?? '/usr/lib64/chromium-browser/chromium-browser', [
    ...(process.env.ROCKDEV_BROWSER_HEADED==='1'?[]:['--headless=new']), '--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--no-first-run', '--remote-debugging-port=0', `--user-data-dir=${path.join(run, 'profile')}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
} else if (browserEngine === 'firefox') {
  playwrightBrowser = await firefox.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0)});
  playwrightContext = await playwrightBrowser.newContext({viewport:{width:mobile?390:1280,height:mobile?844:800},
    deviceScaleFactor:mobile?2:1,isMobile:mobile});
  playwrightPage = await playwrightContext.newPage();
} else throw new Error(`Unsupported browser engine: ${browserEngine}`);
let socket, sequence = 0, log = '', debuggerPort; const pending = new Map();
browser?.stderr.on('data', bytes => { if (log.length < 65536) log += bytes.toString(); });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(fn) {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try { if (await fn()) return; }
    catch (error) { if (!String(error).includes('Inspected target navigated or closed')) throw error; }
    await delay(100);
  }
  throw new Error('Browser assertion timed out');
}
function cdp(method, params = {}) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 15_000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject: value => { clearTimeout(timer); reject(value); } });
    socket.send(JSON.stringify({ id, method, params }));
  });
}
async function ownedRequest(request,respond,proceed,abort){
  const raw=typeof request.url==='function'?request.url():request.url,url=new URL(raw);
  if(url.origin===base||url.protocol==='blob:')return proceed();
  const fixture=drawpileBoundary.respond(raw);
  if(fixture)return respond(fixture);
  return abort();
}
async function evaluate(expression) {
  if (playwrightPage) return playwrightPage.evaluate(expression);
  const value = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  assert(!value.exceptionDetails, JSON.stringify(value.exceptionDetails)); return value.result.value;
}
async function setOffline(offline) {
  if (playwrightContext) return playwrightContext.setOffline(offline);
  await cdp('Network.enable');
  await cdp('Network.emulateNetworkConditions', {offline, latency:0,
    downloadThroughput:-1, uploadThroughput:-1});
}
const has = text => evaluate(`Boolean(document.body?.innerText.includes(${JSON.stringify(text)}))`);
const click = text => evaluate(`(() => { const element = [...document.querySelectorAll('button,label')].find(e => e.getClientRects().length && (e.textContent.trim() === ${JSON.stringify(text)} || e.getAttribute('aria-label') === ${JSON.stringify(text)})); if (!element) throw Error('Control missing'); element.click(); })()`);
async function expandPhotos(){
  await eventually(()=>evaluate("!!document.querySelector('.rockexplorer-media-groups [data-ui=collapse-header]')"));
  await evaluate("document.querySelector('.rockexplorer-media-groups [data-ui=collapse-header][aria-expanded=false]')?.click()");
}
// Problem actions (edit, archive, restore) live in each problem’s menu.
const menu = async text => {
  await evaluate(`(() => { const trigger=[...document.querySelectorAll('.rockexplorer-problem-menu')].find(e => e.getClientRects().length); if (!trigger) throw Error('Problem menu missing'); trigger.click(); })()`);
  const item = `[...document.querySelectorAll('[data-ui=dropdown-item]')].find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(text)})`;
  await eventually(() => evaluate(`Boolean(${item})`));
  await evaluate(`${item}.click()`);
};
try {
  if (playwrightPage) {
    playwrightPage.on('pageerror',error=>errors.push(error.message));
    await playwrightContext.route('**/*',route=>ownedRequest(route.request(),
      fixture=>route.fulfill({body:fixture.body,contentType:fixture.type,headers:isolatedBrowserHeaders}),
      ()=>route.continue(),()=>route.abort()));
    await playwrightPage.goto(base);
  } else {
    await eventually(async () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.test(log));
    debuggerPort = log.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/)[1];
    const pages = await (await fetch(`http://127.0.0.1:${debuggerPort}/json/list`)).json();
    socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
    await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data), target = pending.get(message.id);
      if (target) { pending.delete(message.id); message.error ? target.reject(new Error(JSON.stringify(message.error))) : target.resolve(message.result); }
      if (message.method === 'Runtime.exceptionThrown') errors.push(JSON.stringify(message.params.exceptionDetails));
      if(message.method==='Fetch.requestPaused'){
        const {requestId,request}=message.params;
        void ownedRequest(request,fixture=>cdp('Fetch.fulfillRequest',{requestId,responseCode:200,
          responseHeaders:Object.entries({'content-type':fixture.type,...isolatedBrowserHeaders}).map(([name,value])=>({name,value})),
          body:fixture.body.toString('base64')}),()=>cdp('Fetch.continueRequest',{requestId}),
          ()=>cdp('Fetch.failRequest',{requestId,errorReason:'BlockedByClient'})).catch(error=>errors.push(String(error)));
      }
    });
    await cdp('Runtime.enable'); await cdp('Page.enable');
    await cdp('Fetch.enable',{patterns:[{urlPattern:'*'}]});
    await cdp('Emulation.setDeviceMetricsOverride',{width:mobile?390:1280,height:mobile?844:800,
      deviceScaleFactor:mobile?2:1,mobile});
    await cdp('Page.navigate', { url: base });
  }
  await eventually(() => has('List unavailable'));
  assert.equal(await evaluate(`document.querySelectorAll('[data-ui=skeleton]').length`), 0, 'Failure must end the loading placeholder');
  await click('Retry'); await eventually(() => has('Root 001'));
  await click('Load more results'); await eventually(() => has('List unavailable'));
  await click('Retry'); await eventually(() => has('Root 2'));
  assert.equal(await evaluate(`document.querySelectorAll('tbody tr').length`), 101, 'Retry must preserve the cursor without duplicating rows');
  for(const climb of browseClimbs){
    await click(climb.name);
    const selector=`[role="dialog"] .rockexplorer-record-details[data-record-id="${climb.id}"]`;
    await eventually(()=>evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)}))`));
    // A linked photo without a delivered topo and the three undrawn
    // records expose Details. Neither invents a climbing presentation.
    await eventually(()=>evaluate(`document.querySelector(${JSON.stringify(selector)})?.dataset.section==='details'`));
    assert(await has('Shared published record'));
    assert.equal(await evaluate(`document.querySelectorAll('[role="dialog"] button[data-section="climbing"]').length`),0);
    assert.equal(await evaluate(`Boolean(document.querySelector('[role="dialog"] form'))`),false);
    await evaluate(`document.querySelector('[role="dialog"] [data-ui=modal-close] button').click()`);
    await eventually(()=>evaluate(`!document.querySelector(${JSON.stringify(selector)})`));
  }
  console.log(JSON.stringify({canonicalBrowseClimbs:browseClimbs.map(climb=>climb.name),passed:true}));
  await click('Tree'); await eventually(() => has('Ungrouped'));
  // A loading button ignores clicks; wait for the tree's first page to settle before paging.
  await eventually(() => evaluate(`[...document.querySelectorAll('button')].some(b => b.textContent.trim() === 'Load more results' && b.getClientRects().length && !b.matches('[aria-busy=true]') && !b.disabled)`));
  await click('Load more results'); await eventually(() => has('Root 2'));
  await evaluate(`(() => {const row=[...document.querySelectorAll('.explorer-tree-row')]
    .find(element=>[...element.firstElementChild.querySelectorAll('button')].some(button=>button.textContent.trim()==='Root 2'));
    const button=[...row.firstElementChild.querySelectorAll('button')].find(value=>value.textContent.trim()==='Show on map');
    if(!button)throw Error('Show on map is missing');button.click();})()`);
  await eventually(()=>evaluate(`window.shownMapPlaceId==='${ids[1]}'`));
  const headingTop=await evaluate("document.querySelector('.explorer-inventory-heading').getBoundingClientRect().top");
  await evaluate("(()=>{const results=document.querySelector('.explorer-inventory-body');results.scrollTop=results.scrollHeight;})()");
  assert.equal(await evaluate("document.querySelector('.explorer-inventory-body').scrollTop>0"),true,
    'The long result list must actually scroll');
  assert(Math.abs(await evaluate("document.querySelector('.explorer-inventory-heading').getBoundingClientRect().top")-headingTop)<1,
    'List controls must remain stationary while results scroll');
  if(!mobile)assert.equal(await evaluate(`(() => {const panel=document.querySelector('.place-inventory-mode .rockdev-tool-rail');
    const rect=panel?.getBoundingClientRect();return rect&&rect.top>=0&&rect.top<innerHeight&&rect.right<=innerWidth;})()`),true,
    'The Browse side panel stays reachable after scrolling a long list');
  else assert.equal(await evaluate(`(() => {const panel=document.querySelector('.place-inventory-mode .rockdev-tool-rail');return panel&&panel.getBoundingClientRect().width<=window.innerWidth;})()`),true,
    'The Browse side panel remains reachable at mobile width');
  await click('Root 2'); await eventually(() => has('Synthetic integration rejection'));
  assert.equal(await has('No photos'), false, 'Failed media is not a successful empty collection');
  await click('Retry');
  await expandPhotos();
  await eventually(() => has('Preview unavailable'));
  await click('Retry preview'); await eventually(() => evaluate(`Boolean(document.querySelector('img.boulder-photo')?.complete)`));
  await menu('Edit problem');
  await eventually(()=>evaluate(`Boolean(document.querySelector('input[id$="-PROBLEM_NAME"]'))`));
  assert.equal(await has('Grade is resolved from source evidence and community votes.'),true);
  assert.equal(await evaluate(`Boolean(document.querySelector('[id$="-GRADE_VALUE"]'))`),false);
  await eventually(()=>evaluate(`['Highball','Tide dependent'].every(name=>[...document.querySelectorAll('label')].some(label=>label.textContent.trim()===name&&label.querySelector('input:enabled')))`));
  await evaluate(`(() => {const input=document.querySelector('input[id$="-PROBLEM_NAME"]');input.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));})()`);
  await eventually(()=>writes.some(write=>write.path.endsWith('/PROBLEM_NAME/lease')));
  await eventually(()=>has('Editing'));
  await evaluate(`(() => {const input=document.querySelector('input[id$="-PROBLEM_NAME"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Edited fixture problem');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await eventually(()=>has('Synthetic edit rejection'));
  await evaluate(`(() => {const input=document.querySelector('input[id$="-PROBLEM_NAME"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Edited fixture problem again');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await eventually(()=>has('Saved · Mergin projection pending'));
  await evaluate(`(() => {const label=[...document.querySelectorAll('label')].find(element=>element.textContent.trim()==='Highball');const input=label?.querySelector('input[type="checkbox"]');if(!input)throw Error('Highball checkbox missing');input.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));})()`);
  await eventually(()=>writes.some(write=>write.path===`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/CHARACTERISTIC_HIGHBALL/lease`&&write.method==='POST'));
  await eventually(()=>has('Editing'));
  await click('Highball');
  await eventually(()=>writes.some(write=>write.path===`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/CHARACTERISTIC_HIGHBALL`&&write.method==='PATCH'));
  await click('Close');
  await eventually(()=>has('Edited fixture problem again'));
  await eventually(()=>has('Highball'));
  for(const [control,confirm,archived] of [['Archive problem','Archive',true],['Restore problem','Restore',false]]) {
    await menu(control);await eventually(()=>evaluate(`Boolean(document.querySelector('[data-ui=modal] textarea'))`));
    await evaluate(`(() => {const input=document.querySelector('[data-ui=modal] textarea');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Isolated fixture lifecycle');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    await click(confirm);await eventually(()=>problemArchived===archived);
    await eventually(()=>evaluate(`[...document.querySelectorAll('[data-ui=modal]')].every(element=>element.getClientRects().length===0)`));
  }
  // The editor opens directly on the first unfinished problem (its own list switches between problems).
  await click('Open topo editor');
  await eventually(()=>has('Synthetic editor launch rejection'));
  assert.equal(await has('PHOTO'),false,'The protected photo must not be presented as a problem');
  await click('Close');
  await eventually(async()=>{
    if(playwrightContext)return playwrightContext.pages().length===1;
    const tabs=await (await fetch(`http://127.0.0.1:${debuggerPort}/json/list`)).json();
    return tabs.filter(tab=>tab.type==='page').length===1;
  });
  await menu('Edit problem');
  await eventually(()=>evaluate(`Boolean(document.querySelector('textarea[id$="-DESCRIPTION"]'))`));
  await evaluate(`(() => {const input=document.querySelector('textarea[id$="-DESCRIPTION"]');input.dispatchEvent(new FocusEvent('focusin',{bubbles:true}));})()`);
  await eventually(()=>writes.some(write=>write.path===`/api/v11/rockdev/collaboration/PROBLEM/${problemId}/DESCRIPTION/lease`&&write.method==='POST'));
  await eventually(()=>has('Editing'));
  await evaluate(`(() => {const input=document.querySelector('textarea[id$="-DESCRIPTION"]');Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Unsaved after connection loss');input.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await eventually(()=>has('Synthetic connection loss'));
  await setOffline(true);
  await eventually(()=>evaluate('navigator.onLine===false'));
  // This account has no enrolled photo workspace. Disconnecting switches to
  // its saved-data view; the failed connected edit must remain protected.
  await eventually(()=>has('No protected photos were saved for this place.'));
  await eventually(()=>evaluate(`new Promise(resolve=>{
    const open=indexedDB.open('topomare-rockdev-connected-drafts-v1');
    open.onerror=()=>resolve(false);
    open.onsuccess=()=>{const db=open.result;
      const get=db.transaction('drafts').objectStore('drafts').get('11111111-1111-4111-8111-111111111111:PROBLEM:${problemId}:DESCRIPTION');
      get.onsuccess=()=>{resolve(Boolean(get.result?.ciphertext));db.close();};
      get.onerror=()=>{resolve(false);db.close();};};
  })`));
  await setOffline(false);
  await eventually(()=>evaluate('navigator.onLine===true'));
  if(playwrightPage)await playwrightPage.reload();else await cdp('Page.reload').catch(error=>{
    if(!String(error).includes('Inspected target navigated or closed'))throw error;
  });
  await eventually(async()=>!(await has('Synthetic connection loss')));
  await eventually(()=>has('Root 001'));
  await click('Load more results');await eventually(()=>has('Root 2'));
  await click('Root 2');await expandPhotos();await eventually(()=>has('Edited fixture problem again'));
  await menu('Edit problem');
  await eventually(()=>evaluate(`document.querySelector('textarea[id$="-DESCRIPTION"]')?.value==='Unsaved after connection loss'`));
  assert.equal(metadataRevision,3);assert.equal(problemArchived,false);assert.equal(topoArchived,false);
  assert.equal(writes.filter(write=>write.method==='PATCH'&&write.path.endsWith('/PROBLEM_NAME')).length,2);
  assert.equal(writes.filter(write=>write.method==='PATCH'&&write.path.endsWith('/CHARACTERISTIC_HIGHBALL')).length,1);
  assert.ok(writes.some(write=>write.method==='PATCH'&&write.path.endsWith('/DESCRIPTION')));
  assert.deepEqual(errors, []);
  await writeFile(path.join(run, 'report.json'), JSON.stringify({ passed: true, mobile, browserEngine, requests, writes, checks: [
    'canonical details without fabricated topos for photo-linked and undrawn climbs',
    'flat recovery', 'flat pagination recovery', 'tree recovery', 'tree pagination recovery',
    'tree and flat parity', 'Browse Show on map action', 'sticky long-list side panel', 'standalone boulder media recovery',
    'preview recovery', 'problem edit recovery', 'problem characteristic field save',
    'problem archive and restore', 'multi-problem editor chooser',
    'editor launch failure retains the inline draft and closes without popups', 'failed field save survives reload',
    'browser network outage retains unsaved field draft',
  ] }, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ passed: true, report: path.join(run, 'report.json'), requests: requests.length }) + '\n');
} catch (error) {
  await writeFile(path.join(run, 'failure.json'), JSON.stringify({ error: error.message, errors, requests, writes,
    body: socket||playwrightPage ? await evaluate('document.body.innerText').catch(() => '') : log,
    navigatorOnline:socket||playwrightPage?await evaluate('navigator.onLine').catch(()=>null):null }, null, 2));
  process.stderr.write(`Failure details: ${path.join(run, 'failure.json')}\n`);
  throw error;
} finally {
  socket?.close();
  if(browser&&browser.exitCode===null&&browser.signalCode===null){browser.kill('SIGTERM');await once(browser,'exit');}
  await playwrightBrowser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  for(const name of ['browser-browse-recovery.js','browser-browse-recovery.css'])await rm(path.join(run,name),{force:true});
  await rm(path.join(run,'profile'),{recursive:true,force:true,maxRetries:5,retryDelay:200});
}
