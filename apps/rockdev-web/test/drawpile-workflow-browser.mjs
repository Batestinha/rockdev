import {accessStyles} from './build-access-browser-fixture.mjs';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'esbuild';
import {chromium,firefox,webkit} from 'playwright-core';
import {RockdevPlaceMediaResponseV5Schema} from '@topomare/rockdev-contracts';
import {observeEmbeddedDrawpile,waitForEmbeddedDrawpile,finishEmbeddedDrawpile} from '../../../scripts/lib/drawpile-browser-acceptance.mjs';

const root=path.resolve(import.meta.dirname,'../../..'),origin='https://rockdev.topomare.de',drawOrigin='https://rockdevdraw.topomare.de';
const nativeInitialize=process.argv.includes('--native-initialize');
const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';
assert(['chromium','firefox','webkit'].includes(engine),'ROCKDEV_BROWSER_ENGINE must be chromium, firefox or webkit');
const built=await build({absWorkingDir:root,entryPoints:['apps/rockdev-web/test/browser-drawpile-workflow.tsx'],
  bundle:true,write:false,format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outfile:'fixture.js',
  loader:{'.ttf':'dataurl','.woff2':'dataurl'},
  plugins:[accessStyles(root),{name:'unused-fixture-workers',setup(builder){
    builder.onResolve({filter:/^\/map-assets\/fonts\/[^/]+\.(?:ttf|woff2)$/},args=>({path:path.join(root,'apps/rockdev-web/public',args.path)}));
    builder.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-fixture-workers'}));
    builder.onLoad({filter:/.*/,namespace:'unused-fixture-workers'},()=>({contents:'export default class UnusedWorker {}',loader:'js'}));
  // Embedded editing is a product invariant, not a build-time rollout choice.
  // Deliberately emulate an old/disabled build flag and require every launch
  // path below to stay in the retained application iframe with zero popups.
  }}],define:{'process.env.NODE_ENV':'"production"','import.meta.env':JSON.stringify({VITE_ROCKDEV_DRAWPILE_MODAL_ENABLED:'false'})}});
const assets=new Map(built.outputFiles.map(file=>[path.basename(file.path),file.contents]));
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const placeId=id(1),photoId=id(2),drawingId=id(3),problemId=id(4),newProblemId=id(5),replacementId=id(6),replacementPhotoId=id(7),replacementProblemId=id(8);
const time='2026-10-05T00:00:00.000Z',sha='a'.repeat(64);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64');
const capabilities={canAddProblem:true,canEditProblem:true,canOpenEditor:true,canArchiveProblem:false,
  canRestoreProblem:false,canArchiveTopo:false,canRestoreTopo:false,canSubmitToCatalog:false};
const problem=(problemId,name)=>({id:problemId,stableCode:problemId===newProblemId?'R0002':'R0001',presentationName:name,problemName:name,
  description:'Synthetic retained problem draft',metadataRevision:1,characteristics:[],archiveState:'ACTIVE',layerReady:true,
  editorLease:{state:'AVAILABLE'},catalogState:'NOT_LINKED',capabilities,drawingStatus:{state:'UNKNOWN',revision:null},complete:false});
const files=['assets.bundle','drawpile.css','drawpile.js','drawpile.svg','drawpile.wasm','drawpile.worker.js','favicon.ico','index.html','init.js','qtloader.js']
  .map(name=>({name,byteSize:1,sha256:sha}));
const applicationSha256=createHash('sha256').update(JSON.stringify(files)).digest('hex');
const entryPath=`/drawpile/releases/${applicationSha256}/index.html`;
const manifest={schemaVersion:1,contract:'topomare.rockdev.drawpile-workflow-assets.v1',applicationSha256,entryPath,files};
const policy={'cross-origin-opener-policy':'same-origin','cross-origin-embedder-policy':'require-corp',
  'cross-origin-resource-policy':'same-site','permissions-policy':`cross-origin-isolated=(self "${origin}" "${drawOrigin}")`};

// A separate-origin native boundary deliberately delays disconnect. The parent
// must preserve its draft/lease until the native confirmation arrives.
const frameHtml=`<!doctype html><title>Synthetic native frame</title><button id="draw">Draw</button><button id="done">Done</button>
<canvas id="screen" width="500" height="400" style="width:90%;height:65vh"></canvas><script>
const workflowId=new URL(location.href).searchParams.get('workflow'),contract='topomare.rockdev.drawpile-bridge.v1';
let target;const drawings=new Set();window.frameFixture={commands:[],events:[],holdDisconnect:false};
function send(type,extra={}){const event={schemaVersion:1,contract,workflowId,...extra,type};window.frameFixture.events.push(event);parent.postMessage(event,'${origin}');}
window.addEventListener('message',event=>{
 if(event.origin!=='${origin}'||event.source!==parent||event.data.workflowId!==workflowId)return;
 const command=event.data;
 window.frameFixture.commands.push(command);
 if(command.type==='OPEN'){target={launchId:command.launchId,problemId:command.problemId};
   document.body.dataset.problem=command.problemId;document.body.dataset.drawn=String(drawings.has(command.problemId));
   setTimeout(()=>send('CANVAS_READY',target),50);}
 if(command.type==='DISCONNECT'){
   const confirm=()=>{send('DISCONNECTED',target);target=undefined;};
   if(window.frameFixture.holdDisconnect)window.frameFixture.confirmDisconnect=confirm;
   else setTimeout(confirm,20);
 }
});
document.getElementById('draw').onclick=()=>{drawings.add(target.problemId);document.body.dataset.drawn='true';
 const ctx=document.getElementById('screen').getContext('2d');ctx.fillStyle='#ff334e';ctx.fillRect(20,20,100,100);};
document.getElementById('done').onclick=()=>send('REQUEST_CLOSE',target);
setTimeout(()=>send('INITIALIZED'),50);
</script>`;

const scratch=await mkdtemp(path.join(tmpdir(),'rockdev-drawpile-browser-'));
console.log(JSON.stringify({scratch,owner:'drawpile-workflow-browser',removal:'finally'}));
const reports=[];
try{
  for(const viewport of [{width:1280,height:900},{width:390,height:844}]){
    const context=await ({chromium,firefox,webkit})[engine].launchPersistentContext(path.join(scratch,String(viewport.width)),{headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),viewport,
      ...(engine==='chromium'?{...(process.env.CHROMIUM_BINARY?{executablePath:process.env.CHROMIUM_BINARY}:{}),
        args:['--no-sandbox','--disable-dev-shm-usage']}:{}),serviceWorkers:'block'});
    try{
      const page=context.pages()[0],monitor=observeEmbeddedDrawpile(page),errors=[],launches=[],completed=[],checks=[];
      let added=false,launchMode='ready',pendingReply,leasePolls=0;
      page.on('pageerror',error=>errors.push(String(error)));
      await context.addInitScript(()=>{window.drawpileFixtureEvents=[];window.addEventListener('message',event=>{
        if(event.origin==='https://rockdevdraw.topomare.de')window.drawpileFixtureEvents.push(event.data.type);
      });});
      await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url());
        const send=(body,status=200,contentType='application/json')=>route.fulfill({status,contentType,
          headers:{...policy,'cache-control':'no-store','access-control-allow-origin':origin,
            ...(url.origin===origin?{'set-cookie':'topomare_csrf=fixture-csrf; Path=/; SameSite=Strict'}:{})},
          body:typeof body==='string'||Buffer.isBuffer(body)?body:JSON.stringify(body)});
        if(url.origin===drawOrigin){
          if(nativeInitialize)return route.continue();
          if(url.pathname==='/drawpile/workflow-assets.json')return send(manifest);
          if(url.pathname===entryPath)return send(frameHtml,200,'text/html');
          return send({},404);
        }
        if(url.origin!==origin)return route.abort();
        if(url.pathname==='/')return send('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/fixture.css"><div id="root"></div><script type="module" src="/fixture.js"></script>',200,'text/html');
        if(assets.has(url.pathname.slice(1)))return send(Buffer.from(assets.get(url.pathname.slice(1))),200,url.pathname.endsWith('.css')?'text/css':'text/javascript');
        if(url.pathname==='/fixture.png')return send(png,200,'image/png');
        if(url.pathname==='/api/health/live')return send({status:'ok'});
        if(url.pathname==='/platform-api/v1/auth/session')return send({authenticated:true,user:{id:id(99),displayName:'Fixture author'}});
        if(url.pathname.endsWith('/events'))return send('',204);
        if(url.pathname.endsWith('/collaboration'))return send({sequence:0,leases:[],presence:[],activity:[]});
        if(url.pathname.endsWith('/media')){
          const problems=[problem(problemId,'Saved draft'),...(added?[problem(newProblemId,'New draft')]:[])];
          return send(RockdevPlaceMediaResponseV5Schema.parse({schemaVersion:5,contract:'topomare.rockdev.place-media.v5',placeId,
            scopeKind:'BOULDER',acceptsNewBoulderMedia:true,capabilities:{canAddBoulder:false,canAddPhoto:true,canDrawTopo:true,canCurateCatalog:false},
            boulders:[{id:placeId,parentPlaceId:null,name:'Fixture boulder',source:'DIRECT',createdAt:time,characteristics:[],archivedTopoCount:0,
              photos:[{id:photoId,source:'DIRECT',capturedAt:time,uploadedByCurrentUser:true,canDelete:false,canStartTopo:false,canAddProblem:true,
                hasTopo:true,previewKind:'PHOTO',drawing:{id:drawingId,state:'ACTIVE',archiveState:'ACTIVE',previewUpdating:false,archivedProblemCount:0,
                  catalogState:'NOT_LINKED',capabilities,problems,completedProblemCount:0,draftProblemCount:problems.length}}]}]}));
        }
        if(url.pathname.endsWith('/preview-authorization'))return send({photoId,previewKind:'PHOTO',sha256:sha,url:origin+'/fixture.png',expiresAt:time});
        if(url.pathname.endsWith('/read-authorization'))return send({url:origin+'/fixture.png',sha256:sha,expiresAt:time});
        if(url.pathname===`/api/v7/rockdev/drawing-documents/${drawingId}/problems`){
          assert.equal(request.postDataJSON().problemName,null,'Add problem starts an unnamed draft');added=true;
          return send({problemId:newProblemId,stableCode:'R0002',presentationName:'New draft',metadataRevision:1,replayed:false},201);}
        if(url.pathname.endsWith('/replacements')||url.pathname===`/api/v1/rockdev/photo-replacements/${replacementId}`)
          return send({schemaVersion:1,replacementId,sourcePhotoId:photoId,state:'REDRAWING',candidatePhotoId:replacementPhotoId,candidateDrawingId:id(10),
            activeProblemCount:1,requiresCatalogPublication:false,problems:[{sourceProblemId:problemId,stableCode:'R0001',problemName:'Replacement draft',candidateProblemId:replacementProblemId}]});
        if(url.pathname.endsWith('/editor-launches')){
          const targetId=url.pathname.split('/').at(-2);launches.push(targetId);
          if(launchMode==='held')return send({error:'editor_lease_held',message:'Another author is drawing this problem'},409);
          if(launchMode==='preparing')return send({error:'drawing_unavailable',message:'Preparing layer'},409);
          if(launchMode==='delayed')await new Promise(resolve=>{pendingReply=resolve;});
          const launchId=randomUUID();return send({launchId,problemId:targetId,drawingDocumentId:drawingId,
            expiresAt:new Date(Date.now()+60000).toISOString(),
            editorUrl:`${drawOrigin}/?session=01j5a7b8c9d0e1f2g3h4jkmnpq&launch=${launchId}&problem=${targetId}&code=R0001&layer=257`,
            preset:{color:'#ff334e',opacity:1,widthPixels:12,dashPaintWidths:3,dashGapWidths:2,eraserWidthMultiplier:2}},201);
        }
        if(url.pathname.endsWith('/editor-done')){const targetId=url.pathname.split('/').at(-2);completed.push(targetId);
          return send({problemId:targetId,released:false,revisionRequested:false});}
        if(url.pathname.endsWith('/editor-lease'))return send({problemId:url.pathname.split('/').at(-2),state:++leasePolls>1?'RECONCILING':'ACTIVE'});
        return send({},404);
      });
      await page.goto(origin);
      const photos=page.locator('.rockexplorer-media-groups [data-ui=collapse-header]').first();
      await photos.waitFor();
      if(await photos.getAttribute('aria-expanded')==='false')await photos.click();
      await page.getByRole('button',{name:'Add problem',exact:true}).waitFor();
      await page.waitForFunction(()=>window.drawpileFixtureEvents.includes('INITIALIZED'),{},{timeout:120000});
      assert.equal(await page.evaluate(()=>window.crossOriginIsolated),true);
      const assertAvailable=async()=>{
        assert.equal(await page.getByText('Problem editor unavailable',{exact:true}).count(),0);
        assert.equal(await page.getByText('The self-hosted Drawpile client origin is not configured for this build.',{exact:true}).count(),0);
      };
      await assertAvailable();
      if(nativeInitialize){
        assert.equal(launches.length,0);monitor.assertNoPopups();
        checks.push('retained native WASM initializes in an isolated application iframe without launching a session');
      }else{
        await page.getByRole('button',{name:'Open topo editor',exact:true}).click();
        let editor=await waitForEmbeddedDrawpile(page,monitor);
        await assertAvailable();
        await editor.getByRole('button',{name:'Draw',exact:true}).click();
        const before=completed.length;
        await editor.evaluate(()=>{window.frameFixture.holdDisconnect=true;});
        const finishing=finishEmbeddedDrawpile(page,editor,problemId,monitor);
        await page.getByText('Disconnecting drawing…',{exact:true}).waitFor();
        assert.equal(completed.length,before,'Parent released the lease before native disconnection');
        await editor.waitForFunction(()=>typeof window.frameFixture.confirmDisconnect==='function');
        await editor.evaluate(()=>{window.frameFixture.holdDisconnect=false;window.frameFixture.confirmDisconnect();delete window.frameFixture.confirmDisconnect;});
        await finishing;assert(leasePolls>=2);checks.push('saved draft opens inline and Done verifies asynchronous authoritative lease release');
        await page.getByRole('button',{name:'Open topo editor',exact:true}).click();
        editor=await waitForEmbeddedDrawpile(page,monitor);
        assert.equal(await editor.locator('body').getAttribute('data-drawn'),'true');
        await finishEmbeddedDrawpile(page,editor,problemId,monitor);checks.push('retained frame reopens the same drawing');
        for(const mode of ['held','preparing','delayed']){
          launchMode=mode;const prior=completed.length;
          await page.getByRole('button',{name:'Open topo editor',exact:true}).click();
          const modal=page.locator('.drawpile-workflow-modal');await modal.waitFor({state:'visible'});
          if(mode==='held')await modal.getByText('Another author is drawing this problem',{exact:true}).waitFor();
          if(mode==='preparing')await modal.getByText('Preparing problem layer…',{exact:true}).waitFor();
          if(mode==='delayed')for(let i=0;!pendingReply&&i<100;i++)await page.waitForTimeout(20);
          await modal.locator('[data-ui=modal-close] button').click();
          await modal.waitFor({state:'hidden'});
          if(mode==='delayed'){assert(pendingReply);pendingReply();pendingReply=undefined;
            for(let i=0;completed.length===prior&&i<100;i++)await page.waitForTimeout(20);
            assert.equal(completed.length,prior+1,'Cancelled in-flight launch leaked its lease');}
          else assert.equal(completed.length,prior);
          monitor.assertNoPopups();
        }
        launchMode='ready';checks.push('held leases and cancelled provisioning preserve drafts; late launch leases are released');
        await page.getByRole('button',{name:'Add problem',exact:true}).click();
        // The stable eebd40c flow opens a lightweight draft immediately.
        editor=await waitForEmbeddedDrawpile(page,monitor);
        assert.equal(await editor.locator('body').getAttribute('data-problem'),newProblemId);
        await finishEmbeddedDrawpile(page,editor,newProblemId,monitor);checks.push('new unnamed draft opens inline immediately, matching eebd40c');
        await page.getByRole('button',{name:'Replace photo',exact:true}).click();
        await page.getByRole('button',{name:'Start replacement',exact:true}).click();
        await page.getByRole('button',{name:'Replacement draft',exact:true}).click();
        editor=await waitForEmbeddedDrawpile(page,monitor);
        assert.equal(await editor.locator('body').getAttribute('data-problem'),replacementProblemId);
        await finishEmbeddedDrawpile(page,editor,replacementProblemId,monitor);checks.push('replacement-photo problem opens inline with its own target');
        await page.getByRole('button',{name:'Replacement draft',exact:true}).click();
        editor=await waitForEmbeddedDrawpile(page,monitor);
        const priorFailure=completed.length;
        await editor.evaluate(()=>send('FATAL_ERROR',{...target,message:'Synthetic native failure; the draft is retained.'}));
        const failedModal=page.locator('.drawpile-workflow-modal');
        await failedModal.getByText('Synthetic native failure; the draft is retained.',{exact:true}).waitFor();
        await failedModal.locator('[data-ui=modal-close] button').click();
        await failedModal.waitFor({state:'hidden'});
        for(let i=0;completed.length===priorFailure&&i<100;i++)await page.waitForTimeout(20);
        assert.equal(completed.length,priorFailure+1,'Failed native frame leaked its lease');
        await page.getByRole('button',{name:'Replacement draft',exact:true}).click();
        editor=await waitForEmbeddedDrawpile(page,monitor);
        assert.equal(await editor.locator('body').getAttribute('data-problem'),replacementProblemId);
        await finishEmbeddedDrawpile(page,editor,replacementProblemId,monitor);
        checks.push('native failure releases its lease and the retained draft can be reopened');
      }
      await assertAvailable();checks.push('no false unavailable or missing-origin warning before, during, or after embedded editing');
      monitor.assertNoPopups();assert.deepEqual(errors,[]);
      reports.push({viewport,checks,launches:launches.length,completed:completed.length});
    }catch(error){
      const page=context.pages()[0];
      console.error(JSON.stringify({failure:String(error),body:await page.locator('body').innerText().catch(()=>''),
        frames:await Promise.all(page.frames().filter(frame=>frame!==page.mainFrame()).map(frame=>frame.evaluate(()=>window.frameFixture).catch(()=>null)))}));
      throw error;
    }finally{await context.close();}
  }
  console.log(JSON.stringify({passed:true,engine,nativeInitialize,reports}));
}finally{await rm(scratch,{recursive:true,force:true});}
