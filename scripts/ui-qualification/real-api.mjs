// Actual production UI -> HTTP -> Fastify/AccessService -> API-role PostGIS.
// Platform identity/grant decisions are synthetic; no deployed peer is called.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer as httpServer} from 'node:http';
import {Readable} from 'node:stream';
import {readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {resolve,join,extname,sep} from 'node:path';
import pg from 'pg';
import * as playwright from 'playwright-core';
import {createServer} from '../../services/api/src/server.ts';
import {activateGeographyProfile,loadGeographyProfile} from '../../services/api/src/rockdev/geography-profile.ts';
import {AccessService} from '../../services/api/src/access-service.ts';
import {PlatformRockdevAuthorizationError} from '../../services/api/src/platform-rockdev-authorization-provider.ts';
import {RockdevPlaceService} from '../../services/api/src/rockdev/place-service.ts';
import {RockdevPlaceDetailV6Schema} from '@topomare/rockdev-contracts';
import {qualificationClimbing} from './qualification-climbing.mjs';
import {catalog,workspaceExplorerItem} from '../tests/workspace-discovery-fixtures.mjs';
import {isolatedBrowserHeaders} from '../tests/workspace-drawpile-boundary.mjs';
import {RockdevMapCatalogV6Schema} from '@topomare/rockdev-contracts';
import {expectedReloadNetworkDiagnostic} from './navigation-diagnostics.mjs';
import {runDeployedFeatureChecks} from './deployed-feature-checks.mjs';

const [buildArg,outputArg]=process.argv.slice(2),url=process.env.UI_QUAL_DATABASE_URL;
assert(buildArg&&outputArg&&url?.startsWith('postgresql://rockdev_owner:ui-qualification-synthetic-only@127.0.0.1:'));
const build=resolve(buildArg),output=resolve(outputArg);await mkdir(output,{mode:0o700});
const owner=new pg.Pool({connectionString:url,max:2}),pool=new pg.Pool({connectionString:url,max:8,options:'-c role=rockdev_api'});
const actorId=randomUUID();let role='admin';const requests=[],reports=[],proxyErrors=[];
const access=new AccessService({authorize:async input=>{
  if(role==='viewer'&&input.permissionKey!=='rockdev.view')throw new PlatformRockdevAuthorizationError('denied','Synthetic viewer has no mutation grant','DEFAULT_DENY');
  return {topomareUserId:actorId,displayName:'Isolated UI assessment',credentialKind:'BROWSER_SESSION',providerDecisionId:randomUUID(),providerDecisionSha256:'a'.repeat(64)};
}});
let api,sharedApi,http;
const climbing=qualificationClimbing();
const background=new Map();let backgroundChanged=0,backgroundSequence=0;
const isBackgroundPath=path=>(path.startsWith('/api/')||path.startsWith('/platform-api/'))&&
  !path.endsWith('/events')&&!/\/collaboration\/PLACE\/[^/]+\/NAME(?:\/|$)/u.test(path);
const eventual=async(work,timeout=12000)=>{const end=Date.now()+timeout;for(;;){if(await work())return;if(Date.now()>end)throw Error('Timed out waiting for persisted outcome');await new Promise(r=>setTimeout(r,150));}};
try{
  await owner.query(`SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-ui-qualification',$2::uuid)
    WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)`,['a'.repeat(64),actorId]);
  await owner.query("SELECT rockdev.retire_legacy_detector_epoch(0,0,$1,'Synthetic UI qualification history')",[actorId]);
  // Explicit historical fixture state, not evidence of a real Mergin/client cutover.
  // Preserve all table constraints and immutable-history triggers; never use this in deployment.
  const history={schemaVersion:1,contract:'synthetic.ui-qualification.bootstrap-history',externalCutoverQualified:false};
  await owner.query(`INSERT INTO rockdev.active_client_retirements(id,client_epoch,hierarchy_cutover_id,detector_retirement_id,
    evidence,evidence_sha256,inventory,activated_by,reason)
    SELECT $1,2,h.id,d.id,$2::jsonb,rockdev.canonical_json_sha256($2::jsonb),'{}'::jsonb,$3,
      'Synthetic historical bootstrap only; no deployed cutover or Mergin qualification'
    FROM rockdev.hierarchy_epoch_cutovers h CROSS JOIN rockdev.legacy_detector_epoch_retirements d
    WHERE h.epoch=2 AND d.candidate_epoch=1`,[randomUUID(),JSON.stringify(history),actorId]);
  const createPlace=async()=>{const created=await access.runAuthorized({credential:{kind:'BROWSER_SESSION',cookie:'session=synthetic-ui',host:'localhost'},
    method:'POST',path:'/fixture/create',permissionKey:'rockdev.location.create'},
    ()=>new RockdevPlaceService(pool,access).createBoulder(actorId,{mutationId:randomUUID(),name:'Qualification boulder',parentPlaceId:null,
      expectedParentAggregateRevision:null,featureKind:'BOULDER',location:{type:'Point',coordinates:[-9.09066,38.44043]},positionSource:'MANUAL'}));
    return created.place.placeId;};
  let place;
  const mapCatalog=RockdevMapCatalogV6Schema.parse({...catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',
    navigationEnabled:false,navigationDatasets:[],sources:catalog.sources.filter(s=>s.kind==='XYZ_RASTER')});
  // The workspace map waits for /v1/rockdev/geography; activate the production profile as main.ts does.
  await activateGeographyProfile(pool,await loadGeographyProfile(resolve('ops/geography/portugal.json')));
  const apiOptions={logger:false,pool,access,mapCatalog,catalogProposals:{},catalogEvidenceToken:'isolated-ui-qualification-token-0000001',
    featureFlags:{spatialEpoch:true,dgtAcquisition:true,discovery:true,offlineSyncV9:true,offlineSyncV10:true}};
  api=createServer(apiOptions);
  sharedApi=createServer({...apiOptions,sharedClimbing:climbing.client});
  const sharedBase=await sharedApi.listen({host:'127.0.0.1',port:0});
  const apiBase=await api.listen({host:'127.0.0.1',port:0});let base;
  const faults={dropNameCommitResponses:false,droppedCommit:false,delayNextFieldRead:0,delayNextLease:0,
    holdNextFieldRead:false,releaseHeldRead:undefined};
  http=httpServer(async(req,res)=>{
    const headers={...isolatedBrowserHeaders,'Access-Control-Allow-Origin':base,'Access-Control-Allow-Credentials':'true'};
    try{
      const path=new URL(req.url,base).pathname;
      const heldCandidates=faults.candidateBrowse&&req.method==='GET'&&path==='/api/v7/rockdev/browse'&&new URL(req.url,base).searchParams.get('records')==='CANDIDATES'?faults.candidateBrowse:undefined;
      if(isBackgroundPath(path)&&!heldCandidates){
        const id=++backgroundSequence;background.set(id,path);backgroundChanged=Date.now();
        const finished=()=>{if(background.delete(id))backgroundChanged=Date.now();};
        res.once('finish',finished);res.once('close',finished);
      }
      if(path==='/platform-api/v1/auth/session'){res.writeHead(200,{'content-type':'application/json',...headers});return res.end(JSON.stringify({authenticated:true,user:{id:actorId,displayName:'Isolated UI assessment'}}));}
      if(path.startsWith('/platform-api/')){res.writeHead(503,{'content-type':'application/json',...headers});return res.end('{"error":"synthetic_external_provider_unavailable"}');}
      if(path.startsWith('/api/')){
        if(heldCandidates){heldCandidates.started=true;await heldCandidates.gate;}
        let data='';for await(const chunk of req)data+=chunk;
        const controller=new AbortController();res.on('close',()=>{if(!res.writableFinished)controller.abort();});
        // The isolated API has no external climbing owner. Adapt its own
        // permission-checked detail to the shared read contract. All edits,
        // grants, leases and persistence still go through the running API.
        // Opportunity conversion is owner-only. Keep converted records on
        // that API for later reads while legacy fixtures use the local API.
        const id=path.endsWith('/explorer/detail')?new URL(req.url,base).searchParams.get('id'):path.split('/').at(-1);
        const shared=/^\/api\/v7\/rockdev\/detector\/candidates\/[^/]+\/review$/u.test(path)||climbing.owns(id);
        const projectDetail=!shared&&req.method==='GET'&&path==='/api/v1/rockdev/climbing/explorer/detail';
        const requestedId=projectDetail?new URL(req.url,base).searchParams.get('id'):null;
        const endpoint=projectDetail?`/v5/rockdev/places/${encodeURIComponent(requestedId)}?detailContract=6`:req.url.slice(4);
        const upstream=await fetch((shared?sharedBase:apiBase)+endpoint,{method:req.method,headers:{cookie:req.headers.cookie??'session=synthetic-ui',
          origin:base,'x-topomare-csrf':req.headers['x-topomare-csrf']??'synthetic-ui',...(data?{'content-type':req.headers['content-type']??'application/json'}:{})},
          ...(data?{body:data}:{}),signal:controller.signal});
        const record={method:req.method,path: req.url,status:upstream.status,...(data?{body:JSON.parse(data)}:{})};requests.push(record);
        if(req.method==='GET'&&faults.placeDetails&&path===`/api/v5/rockdev/places/${faults.placeDetails.placeId}`){
          record.heldPlaceDetail=true;await faults.placeDetails.gate;
        }
        if(faults.holdNextFieldRead&&req.method==='GET'&&path===`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`){
          faults.holdNextFieldRead=false;record.heldRead=true;
          await new Promise(resolve=>{faults.releaseHeldRead=resolve;});faults.releaseHeldRead=undefined;
        }
        if(faults.delayNextLease&&req.method==='POST'&&path===`/api/v11/rockdev/collaboration/PLACE/${place}/NAME/lease`){
          const delay=faults.delayNextLease;faults.delayNextLease=0;record.delayedLeaseMs=delay;await new Promise(r=>setTimeout(r,delay));
        }
        if(faults.delayNextFieldRead&&req.method==='GET'&&path===`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`){
          const delay=faults.delayNextFieldRead;faults.delayNextFieldRead=0;record.delayedReadMs=delay;await new Promise(r=>setTimeout(r,delay));
          res.once('finish',()=>{record.delayedReadForwarded=true;});
        }
        if(faults.dropNameCommitResponses&&req.method==='PATCH'&&path===`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`){faults.droppedCommit=true;record.lostAcknowledgement=true;
          await upstream.arrayBuffer();res.destroy();return;}
        if(projectDetail&&upstream.ok){
          const detail=RockdevPlaceDetailV6Schema.parse(await upstream.json());
          assert.equal(detail.place.placeId,requestedId);
          const item=workspaceExplorerItem(detail.place,[...detail.ancestorChain.map((p,i)=>({...p,parentPlaceId:detail.ancestorChain[i-1]?.placeId})),detail.place]);
          res.writeHead(200,{'content-type':'application/json',...headers});res.end(JSON.stringify(item));return;
        }
        if(res.destroyed)return;
        res.writeHead(upstream.status,{'content-type':upstream.headers.get('content-type')??'application/json',...headers});
        if(upstream.body)Readable.fromWeb(upstream.body).on('error',()=>{if(!res.writableFinished&&!res.destroyed)res.destroy();}).pipe(res);else res.end();return;
      }
      const file=resolve(build,'.'+(path==='/'?'/index.html':path));
      if(!file.startsWith(build+sep)||!(await stat(file).catch(()=>null))?.isFile()){res.writeHead(404,headers);return res.end();}
      res.writeHead(200,{'content-type':({'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json',
        '.png':'image/png','.wasm':'application/wasm','.svg':'image/svg+xml','.woff2':'font/woff2'})[extname(file)]??'application/octet-stream',...headers});res.end(await readFile(file));
    }catch(error){
      if(error?.name==='AbortError'){res.destroy();return;}
      proxyErrors.push({path:req.url,error:String(error)});
      if(!res.destroyed){if(!res.headersSent)res.writeHead(500,{'content-type':'application/json',...headers});res.end(JSON.stringify({error:String(error)}));}
    }
  });await new Promise(r=>http.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${http.address().port}`;
  const persistedName=async()=> (await owner.query('SELECT name FROM rockdev.boulders WHERE id=$1',[place])).rows[0]?.name;
  const queuePaused=async()=> (await owner.query('SELECT paused FROM rockdev.scanning_selection_control')).rows[0]?.paused;
  for(const engine of (process.env.UI_QUAL_ENGINES??'chromium,firefox,webkit').split(','))for(const width of (process.env.UI_QUAL_WIDTHS??'1440,390').split(',').map(Number)){
    place=await createPlace();
    const report={engine,width,steps:[],errors:[],domErrors:[],navigationNetworkDiagnostics:[],navigations:[],requestFailures:[],requestsStart:requests.length};reports.push(report);
    const dir=join(output,engine+'-'+width);await mkdir(dir);let browser,context,page;
    let navigation,currentStep;
    async function step(name,work){
      if(process.env.UI_QUAL_STEPS&&!process.env.UI_QUAL_STEPS.split(',').includes(name))return;
      currentStep=name;
      console.log(JSON.stringify({engine,width,name,status:'started'}));
      const errorsBefore=report.errors.length,domErrorsBefore=report.domErrors.length;
      try{
        await work();
        assert.deepEqual(report.errors.slice(errorsBefore),[],'No unexpected page errors during '+name);
        assert.deepEqual(report.domErrors.slice(domErrorsBefore),[],'No DOM errors during '+name);
        report.steps.push({name,status:'passed'});
      }catch(error){report.steps.push({name,status:'failed',error:error.stack??String(error)});}
      finally{faults.dropNameCommitResponses=false;faults.delayNextFieldRead=0;faults.delayNextLease=0;
        faults.holdNextFieldRead=false;faults.releaseHeldRead?.();faults.releaseHeldRead=undefined;
        faults.placeDetails?.release();faults.placeDetails=undefined;
        faults.candidateBrowse?.release();faults.candidateBrowse=undefined;}
      if(page){await page.screenshot({path:join(dir,name+'.png')}).catch(()=>{});await writeFile(join(dir,name+'.txt'),await page.locator('body').innerText().catch(()=>''));}
      console.log(JSON.stringify({engine,width,...report.steps.at(-1)}));currentStep=undefined;}
    try{
      browser=await playwright[engine].launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),
        ...(process.env.ROCKDEV_BROWSER_EXECUTABLE?{executablePath:process.env.ROCKDEV_BROWSER_EXECUTABLE}:{}),
        ...(engine==='chromium'?{args:['--no-sandbox','--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']}:{}),
        ...(engine==='firefox'?{firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.software':true}}:{})});report.version=browser.version();
      context=await browser.newContext({viewport:{width,height:width===390?844:900},hasTouch:width===390,serviceWorkers:'block'});
      await context.exposeBinding('__recordRockdevUIError',(_source,error)=>{report.domErrors.push({...error,step:currentStep});});
      await context.addInitScript(()=>{
        const record=error=>void window.__recordRockdevUIError({...error,url:location.href}).catch(()=>{});
        addEventListener('error',event=>{if(event instanceof ErrorEvent)record({kind:'error',message:event.message,stack:event.error?.stack});});
        addEventListener('unhandledrejection',event=>record({kind:'unhandledrejection',message:String(event.reason),stack:event.reason?.stack}));
      });
      await context.addCookies([{name:'session',value:'synthetic-ui',url:base},{name:'topomare_csrf',value:'synthetic-ui',url:base}]);
      await context.addInitScript(()=>{
        if(location.protocol==='http:'||location.protocol==='https:')
          localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,theme:'light',language:'en'}));
      });
      await context.route(url=>url.origin!==base,async route=>{const u=new URL(route.request().url());
        if(u.hostname==='browser-fixture.invalid'&&u.pathname.startsWith('/tiles/'))return route.fulfill({body:await readFile('scripts/tests/workspace-grid-background.png'),contentType:'image/png',headers:isolatedBrowserHeaders});
        return route.abort();});
      await context.tracing.start({snapshots:true,screenshots:true});
      page=await context.newPage();page.setDefaultTimeout(60000);
      page.on('framenavigated',frame=>{if(frame===page.mainFrame()&&navigation){navigation.committed=true;navigation.committedAt=Date.now();}});
      page.on('pageerror',e=>{
        const detail={message:e.message,stack:e.stack,time:Date.now(),step:currentStep,navigation:navigation?{...navigation}:null};
        if(expectedReloadNetworkDiagnostic({engine,stack:e.stack,navigation,base,mapResources:true}))report.navigationNetworkDiagnostics.push(detail);
        else {report.errors.push(e.message);(report.errorDetails??=[]).push(detail);}
      });
      context.on('requestfailed',request=>{
        report.requestFailures.push({url:request.url(),error:request.failure()?.errorText,time:Date.now()});});
      const backgroundIdle=async()=>{
        if(process.env.ROCKDEV_BROWSER_HEADED==='1')await page.bringToFront();
        // Measure actual HTTP response completion, including disconnected
        // clients, rather than browser-driver loading-event bookkeeping.
        // Let ordinary metadata complete between independent documents. The
        // delayed/dropped name requests and event streams deliberately stay out
        // of this barrier, preserving the actual reload/recovery fault cases.
        try{await eventual(async()=>{
          if(background.size||Date.now()-backgroundChanged<500)return false;
          await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
            if(typeof requestIdleCallback==='function')requestIdleCallback(()=>resolve(),{timeout:1000});
            else setTimeout(resolve,0);
          }))));
          // A transitioned camera/metadata update may start its next request
          // during those frames. Recheck rather than navigating away from it.
          return background.size===0&&Date.now()-backgroundChanged>=500;
        });}
        catch{throw Error('Background HTTP did not settle: '+[...background.values()].join(', '));}
      };
      const changeDocument=async(kind,url)=>{
        await backgroundIdle();
        navigation={kind,startedAt:Date.now(),outgoingUrl:page.url(),dropNameCommitResponses:faults.dropNameCommitResponses,committed:false};
        report.navigations.push(navigation);
        try{if(kind==='reload')await page.reload();else await page.goto(url);}
        finally{navigation.finishedAt=Date.now();navigation=undefined;}
        await backgroundIdle();
      };
      const navigate=async url=>changeDocument('goto',url);
      const reload=async()=>changeDocument('reload');
      const activate=locator=>width<600?locator.tap():locator.click();
      const hasNameDraft=()=>page.evaluate(({actorId,place})=>new Promise((resolve,reject)=>{
        const opening=indexedDB.open('topomare-rockdev-connected-drafts-v1');opening.onerror=()=>reject(opening.error);
        opening.onsuccess=()=>{const db=opening.result;
          const request=db.transaction('drafts').objectStore('drafts').get(`${actorId}:PLACE:${place}:NAME`);
          request.onsuccess=()=>{db.close();resolve(request.result!==undefined);};request.onerror=()=>{db.close();reject(request.error);};};
      }),{actorId,place});
      const openName=async()=>{
        await navigate(base+'/?place='+place);
        await activate(page.getByRole('button',{name:'Manage',exact:true}));
        // Activate the menu through its native keyboard contract. Backend timing
        // cases must not race a newly positioned WebKit dropdown's mouse target.
        const rename=page.getByRole('menuitem',{name:'Rename',exact:true});await rename.focus();await rename.press('Enter');
        await page.getByRole('textbox',{name:'Place name',exact:true}).waitFor();
      };
      const beginEditing=async()=>{await openName();await activate(page.getByRole('textbox',{name:'Place name',exact:true}));await page.getByText('Editing',{exact:true}).waitFor();};
      await runDeployedFeatureChecks({page,base,owner,pool,actorId,engine,width,requests,step,navigate,reload,activate,eventual,
        setRole:value=>{role=value;},holdCandidateBrowse:()=>{
          assert(!faults.candidateBrowse);let release;const gate=new Promise(done=>{release=done;});
          const hold={started:false,gate,release:()=>{release();faults.candidateBrowse=undefined;}};
          faults.candidateBrowse=hold;return hold;
        },holdPlaceDetails:placeId=>{
          assert(!faults.placeDetails);let release;const gate=new Promise(done=>{release=done;});
          faults.placeDetails={placeId,gate,release};return ()=>{release();faults.placeDetails=undefined;};
        }});
      await step('name-save-reload-real-api',async()=>{
        role='admin';await beginEditing();const name=`Qualified ${engine} ${width}`;await page.getByRole('textbox',{name:'Place name',exact:true}).fill(name);
        await eventual(async()=>await persistedName()===name);await page.getByRole('textbox',{name:'Place name',exact:true}).blur();await reload();await page.getByText(name,{exact:true}).first().waitFor();
      });
      await step('lost-name-acknowledgement-recovery',async()=>{
        place=await createPlace();faults.delayNextLease=350;await openName();const name=`Recovered ${engine} ${width}`;faults.dropNameCommitResponses=true;faults.droppedCommit=false;
        await page.getByRole('textbox',{name:'Place name',exact:true}).fill(name);await eventual(()=>faults.droppedCommit);
        await eventual(async()=>await persistedName()===name);await eventual(hasNameDraft);
        // Keep dropping blur/unload retries too: recovery must use the journal
        // after a new document loads, rather than an acknowledgement just before reload.
        await reload();faults.dropNameCommitResponses=false;const replayAfterReload=requests.length;await openName();
        assert.equal(await page.getByRole('textbox',{name:'Place name',exact:true}).inputValue(),name);
        await activate(page.getByRole('textbox',{name:'Place name',exact:true}));
        await eventual(async()=>!(await hasNameDraft()));
        assert.equal(await page.getByText('Resolve name conflict',{exact:true}).isVisible(),false);
        const writes=requests.filter(request=>request.method==='PATCH'&&request.path===`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`);
        const original=writes.find(request=>request.lostAcknowledgement);
        assert(original&&writes.length>=2,'Recover the dropped acknowledgement through a real replay');
        assert(requests.slice(replayAfterReload).some(request=>request.method==='PATCH'&&request.path===original.path&&!request.lostAcknowledgement),
          'A new document must replay the protected request after reload');
        assert(writes.every(request=>request.body.mutationId===original.body.mutationId&&
          request.body.expectedFieldRevision===original.body.expectedFieldRevision&&request.body.value===original.body.value));
        assert.equal(Number((await owner.query("SELECT count(*) count FROM rockdev.collaboration_mutations WHERE response_snapshot->>'placeId'=$1",[place])).rows[0].count),1,
          'Recovering a lost acknowledgement must replay the original mutation');
        assert.equal(await hasNameDraft(),false,'The acknowledged protected draft must be cleared');
        assert(requests.some(request=>request.path.includes(place)&&request.delayedLeaseMs===350),
          'Exercise typing before lease acquisition supplies the base revision');
      });
      await step('rapid-name-entry-observation',async()=>{
        place=await createPlace();faults.delayNextFieldRead=1200;await openName();
        const input=page.getByRole('textbox',{name:'Place name',exact:true}),name=`Rapid ${engine} ${width}`;await input.fill(name);
        await eventual(()=>requests.some(request=>request.path.includes(place)&&request.delayedReadMs===1200&&request.delayedReadForwarded));
        await eventual(async()=>await persistedName()===name);
        await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
        report.rapidEntry={concurrentEditors:0,delayedInitialReadMs:1200,typed:name,
          visible:await input.inputValue(),persisted:await persistedName(),
          conflictShown:await page.getByText('Resolve name conflict',{exact:true}).isVisible()};
        await writeFile(join(dir,'rapid-entry.json'),JSON.stringify(report.rapidEntry,null,2)+'\n');
        assert.equal(report.rapidEntry.persisted,name,'Rapid input must persist without an unrelated conflict');
        assert.equal(report.rapidEntry.visible,name,'A delayed initial read must not replace the saved editor value');
        assert.equal(report.rapidEntry.conflictShown,false,'Rapid typing must not invent another editor');
      });
      await step('intervening-name-edit-needs-explicit-resolution',async()=>{
        place=await createPlace();await openName();
        await page.getByRole('textbox',{name:'Place name',exact:true}).blur();
        await eventual(async()=>!(await owner.query('SELECT EXISTS(SELECT 1 FROM rockdev.collaboration_field_leases WHERE record_id=$1 AND expires_at>clock_timestamp()) active',[place])).rows[0].active);
        const intervening=`Intervening ${engine} ${width}`,draft=`Reviewed ${engine} ${width}`;
        await page.evaluate(async({place,value})=>{
          const path=`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`;
          const headers={'content-type':'application/json','x-topomare-csrf':'synthetic-ui'};
          const focused=await fetch(path+'/lease',{method:'POST',headers,body:'{}'});
          if(!focused.ok)throw Error('Independent client could not acquire its lease');
          const lease=await focused.json();
          const saved=await fetch(path,{method:'PATCH',headers,body:JSON.stringify({mutationId:crypto.randomUUID(),leaseId:lease.leaseId,
            expectedFieldRevision:lease.fieldRevision,value})});
          if(!saved.ok)throw Error('Independent client could not save');
          const released=await fetch(path+'/lease/'+lease.leaseId,{method:'DELETE',headers:{'x-topomare-csrf':'synthetic-ui'}});
          if(!released.ok)throw Error('Independent client could not release its lease');
        },{place,value:intervening});
        faults.delayNextLease=350;faults.delayNextFieldRead=1200;
        await page.getByRole('textbox',{name:'Place name',exact:true}).fill(draft);
        await page.getByText('Resolve name conflict',{exact:true}).waitFor();
        assert.equal(await persistedName(),intervening,'Typing before the initial read must not overwrite an intervening edit');
        assert.equal(await page.getByRole('textbox',{name:'Place name',exact:true}).inputValue(),draft);
        await activate(page.getByRole('button',{name:'Save my draft',exact:true}));
        await eventual(async()=>await persistedName()===draft);
        assert.equal(await page.getByText('Resolve name conflict',{exact:true}).isVisible(),false);
        report.interveningEdit={actor:'same account, independent client',reviewRequired:true,reviewedDraftSaved:true};
      });
      await step('unsubmitted-name-draft-retains-explicit-review',async()=>{
        place=await createPlace();faults.holdNextFieldRead=true;await openName();
        const input=page.getByRole('textbox',{name:'Place name',exact:true}),name=`Unsubmitted ${engine} ${width}`;
        await activate(input);await eventual(()=>typeof faults.releaseHeldRead==='function');
        await input.fill(name);await eventual(hasNameDraft);
        await reload();faults.releaseHeldRead?.();await openName();
        assert.equal(await persistedName(),'Qualification boulder');
        const review=page.getByRole('button',{name:'Review saved name',exact:true});
        await eventual(async()=>await review.isVisible()||await page.getByText('Resolve name conflict',{exact:true}).isVisible());
        if(await review.isVisible())await activate(review);
        await page.getByText('Resolve name conflict',{exact:true}).waitFor();
        assert.equal(await input.inputValue(),name);assert.equal(await persistedName(),'Qualification boulder');
        await activate(page.getByRole('button',{name:'Save my draft',exact:true}));
        await eventual(async()=>await persistedName()===name);
        await eventual(async()=>!(await hasNameDraft()));
      });
      await step('manual-selection-queue-pause-reload-resume',async()=>{
        await navigate(base+'/?panel=discovery&discoveryView=scans');
        const next=!(await queuePaused());await activate(page.getByRole('button',{name:next?'Pause queue':'Resume queue',exact:true}));
        await eventual(async()=>await queuePaused()===next);await reload();await activate(page.getByRole('button',{name:next?'Resume queue':'Pause queue',exact:true}));
        await eventual(async()=>await queuePaused()===!next);
      });
      await step('stale-queue-command-is-rejected',async()=>{
        const result=await page.evaluate(async()=>{const response=await fetch('/api/v2/rockdev/scanning/selections/control',{method:'POST',headers:{'content-type':'application/json','x-topomare-csrf':'synthetic-ui'},
          body:JSON.stringify({requestId:crypto.randomUUID(),expectedGeneration:999999,paused:true})});return {status:response.status,body:await response.json()};});
        assert(result.status>=400);assert(JSON.stringify(result.body).includes('conflict'));report.staleCommand=result;
      });
      await step('activity-opens-and-resumes-current-selection-queue',async()=>{
        await navigate(base+'/?panel=discovery&discoveryView=scans');
        if(!(await queuePaused()))await activate(page.getByRole('button',{name:'Pause queue',exact:true}));
        await eventual(async()=>await queuePaused()===true);
        await navigate(base+'/?view=map');
        if(width<600)await activate(page.locator('.app-shell-account-trigger'));
        await activate(page.getByRole('button',{name:/Activity: [1-9]\d* need attention,.*unread/}));
        const activity=page.getByRole('dialog',{name:'Activity',exact:true});
        await activity.getByText('The scan selection queue is paused.',{exact:true}).waitFor();
        await activate(activity.getByRole('button',{name:'Open Discovery',exact:true}));
        await activity.waitFor({state:'hidden'});
        assert.equal(await queuePaused(),true,'Opening the owning task must not mutate the queue');
        await activate(page.getByRole('button',{name:'Resume queue',exact:true}));
        await eventual(async()=>await queuePaused()===false);
        await reload();await page.getByRole('button',{name:'Pause queue',exact:true}).waitFor();
        assert.equal(requests.slice(report.requestsStart).some(r=>r.path?.includes('/scanning-plan')),false,
          'The production App must not poll or mutate the retired scanning plan');
      });
      await step('viewer-cannot-mutate',async()=>{role='viewer';
        const result=await page.evaluate(async()=>{const response=await fetch('/api/v2/rockdev/scanning/selections/control',{method:'POST',headers:{'content-type':'application/json','x-topomare-csrf':'synthetic-ui'},
          body:JSON.stringify({requestId:crypto.randomUUID(),expectedGeneration:0,paused:true})});return response.status;});assert.equal(result,403);role='admin';
      });
      await step('retired-notification-action-rejected',async()=>{
        const result=await page.evaluate(async()=>{const response=await fetch('/api/v1/rockdev/scanning-plan/resume',{method:'POST',headers:{'content-type':'application/json','x-topomare-csrf':'synthetic-ui'},
          body:JSON.stringify({requestId:crypto.randomUUID(),expectedGeneration:0})});return {status:response.status,body:await response.json()};});
        assert(result.status>=400);assert.equal(result.body.error,'scanning_plan_retired');report.retiredNotification=result;
      });
      await page.screenshot({path:join(dir,'final.png')});
    }catch(error){report.setupError=String(error);}finally{
      role='admin';faults.dropNameCommitResponses=false;
      if(context){await context.tracing.stop({path:join(dir,'trace.zip')}).catch(()=>{});await context.close();}await browser?.close();
      report.requests=requests.slice(report.requestsStart);delete report.requestsStart;
      await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({engine,width,steps:report.steps,setupError:report.setupError}));
    }
  }
  await writeFile(join(output,'summary.json'),JSON.stringify({schemaVersion:1,boundary:'real-ui-http-fastify-access-service-api-role-postgis',
    externalServices:'synthetic Platform grants, isolated climbing command owner, legacy owner view from real RockDev detail, raster and cave website',databaseRole:(await pool.query('SELECT current_user')).rows[0],
    migrations:(await owner.query('SELECT count(*)::int count,max(version) latest FROM rockdev.schema_migrations')).rows[0],proxyErrors,reports},null,2)+'\n');
  if(proxyErrors.length||reports.some(r=>r.setupError||r.errors.length||r.domErrors.length||r.steps.some(s=>s.status!=='passed')))process.exitCode=1;
}finally{
  if(http){http.closeAllConnections();await new Promise(r=>http.close(r));}await sharedApi?.close();await api?.close();await pool.end();await owner.end();
}
