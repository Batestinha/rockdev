import assert from "node:assert/strict";
import {disconnectBrowserNetwork,reconnectBrowserNetwork} from './offline-browser-network.mjs';
import {createHash,randomUUID} from "node:crypto";
import {createServer} from "node:http";
import {once} from "node:events";
import {mkdtemp,readFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";
import {pathToFileURL} from "node:url";
import {build} from "esbuild";
import {accessStyles} from "./build-access-browser-fixture.mjs";
import {chromium,firefox,webkit} from "playwright-core";

async function waitForJournal(page,predicate){
  for(let attempt=0;attempt<300;attempt++){
    const entries=await page.evaluate(()=>window.offlinePhotoJournal());
    if(predicate(entries))return;
    await page.evaluate(()=>window.offlinePhotoSync());
    await page.waitForTimeout(100);
  }
  const entries=await page.evaluate(()=>window.offlinePhotoJournal());
  throw new Error(JSON.stringify({message:"The journal did not reach the expected recovery state",entries,
    state:await page.evaluate(()=>({online:navigator.onLine,providerOnline:window.offlinePhotoOnline,
      status:window.offlinePhotoStatus,syncing:window.offlinePhotoIsSyncing})),body:(await page.locator("body").innerText()).slice(-3000)}));
}
assert(!process.env.ROCKDEV_TEST_BROWSER||['chromium','firefox','webkit'].includes(process.env.ROCKDEV_TEST_BROWSER));
const repository=path.resolve(import.meta.dirname,"../../..");
const directory=await mkdtemp(path.join(tmpdir(),"rockdev-offline-photo-browser-"));
console.log(JSON.stringify({owner:'offline-photo-browser',transientDirectory:directory,removalCondition:'finally'}));
await build({absWorkingDir:repository,entryPoints:["apps/rockdev-web/test/offline-photo-browser-fixture.ts"],
  bundle:true,format:"esm",platform:"node",target:"node22",outfile:path.join(directory,"fixture.mjs"),
  alias:{"@topomare/rockdev-contracts":path.join(repository,"packages/contracts/src/index.ts")}});
const fixture=(await import(pathToFileURL(path.join(directory,"fixture.mjs")).href)).photoBrowserFixture();
await build({absWorkingDir:repository,entryPoints:{
    bundle:"apps/rockdev-web/test/browser-offline-photo.tsx",
    "offline-vault-worker":"apps/rockdev-web/src/offline-vault-worker.ts"
  },
  bundle:true,format:"esm",platform:"browser",plugins:[accessStyles(repository)],loader:{".woff2":"dataurl"},jsx:"automatic",target:"es2022",
  outdir:directory,define:{"process.env.NODE_ENV":"\"production\"",
    "import.meta.env":JSON.stringify({VITE_ROCKDEV_OFFLINE_FIELD_ENABLED:"true"}),
    __OFFLINE_PHOTO_FIXTURE__:JSON.stringify(fixture)},
  alias:{"@topomare/rockdev-contracts":path.join(repository,"packages/contracts/src/index.ts")}});
const server=createServer(async(request,response)=>{
  if(request.url==="/bundle.css"){
    response.writeHead(200,{"content-type":"text/css"});response.end(await readFile(path.join(directory,"bundle.css")));return;
  }
  if(request.url==="/bundle.js"){
    response.writeHead(200,{"content-type":"text/javascript"});response.end(await readFile(path.join(directory,"bundle.js")));return;
  }
  // esbuild preserves new URL('./offline-vault-worker.ts', import.meta.url).
  // WebKit loads this module before disconnecting the enrolled device.
  if(request.url==="/offline-vault-worker.ts"){
    response.writeHead(200,{"content-type":"text/javascript"});
    response.end(await readFile(path.join(directory,"offline-vault-worker.js")));return;
  }
  if(request.url!=="/"){response.writeHead(404);response.end();return;}
  response.writeHead(200,{"content-type":"text/html"});
  response.end('<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>');
});
server.listen(0,"127.0.0.1");await once(server,"listening");
const base=`http://127.0.0.1:${server.address().port}`,report=[];
try{
  for(const [name,engine,viewport] of [["chromium",chromium,{width:1280,height:800}],
    ["mobile chromium",chromium,{width:390,height:844}],["firefox",firefox,{width:1280,height:800}],
    ...(process.env.ROCKDEV_TEST_WEBKIT==='1'?[["mobile firefox",firefox,{width:390,height:844}],["webkit",webkit,{width:1280,height:800}],["mobile webkit",webkit,{width:390,height:844}]]:[])]){
    if(process.env.ROCKDEV_TEST_BROWSER&&engine.name()!==process.env.ROCKDEV_TEST_BROWSER)continue;
    const profile=path.join(directory,'profile-'+name.replaceAll(' ','-'));
    console.log(JSON.stringify({browser:name,profile,status:'started'}));
    const context=await engine.launchPersistentContext(profile,{headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),viewport,
      ...(engine===chromium?{executablePath:process.env.CHROMIUM_BINARY??chromium.executablePath(),args:['--no-sandbox']}:{})});
    try{
      const page=await context.newPage();
      // The fixture represents an enrolled, qualified device. OPFS, encryption,
      // signature verification and journal writes still use the browser itself.
      await page.addInitScript(()=>Object.defineProperty(Object.getPrototypeOf(navigator.storage),"persisted",{configurable:true,value:async()=>true}));
      const errors=[];page.on("pageerror",error=>errors.push(String(error)));
      await page.goto(base);
      assert.equal(await page.evaluate(()=>navigator.storage.persisted()),true,'The enrolled-device fixture supplies its persistence grant');
      try{await page.getByRole("button",{name:"Open saved photo"}).waitFor();}
      catch(error){process.stderr.write(JSON.stringify({browser:name,errors,body:await page.locator("body").innerText()})+"\n");throw error;}
      await disconnectBrowserNetwork(page,engine);
      await page.getByRole("button",{name:"Open saved photo"}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('img[alt="Saved photo for Saved Boulder"]')]
        .some(image=>image.complete&&image.naturalWidth===1&&image.src.startsWith("blob:")));
      await page.getByRole("button",{name:"Edit saved problem details"}).click();
      await page.getByLabel("Problem name",{exact:true}).fill("Field Problem");
      await page.getByLabel("Font grade",{exact:true}).fill("6B");
      await page.getByRole("option",{name:"6B",exact:true}).click();
      await page.getByRole("textbox",{name:"Description",exact:true}).fill("Observed without a connection");
      await page.getByRole("switch",{name:"Highball",exact:true}).click();
      await page.getByRole("button",{name:"Save on device",exact:true}).click();
      await page.getByText("Problem details saved on this device",{exact:true}).waitFor();
      await page.getByRole("button",{name:"Archive saved problem"}).click();
      await page.getByRole("textbox",{name:"Reason",exact:true}).fill("Field evidence");
      await page.getByRole("button",{name:"Save on device",exact:true}).click();
      await page.getByText("Archive change saved on this device",{exact:true}).waitFor();
      await page.getByLabel("Choose boulder photos",{exact:true}).setInputFiles({name:"field-capture.png",mimeType:"image/png",
        buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","base64")});
      await page.getByRole("button",{name:"Save photos on device",exact:true}).click();
      await page.getByText("Saved on device",{exact:true}).waitFor();
      const recovered=await page.evaluate(async()=>{
        const value=await window.offlinePhotoRestart();
        return {entries:value.entries,photoBytes:value.photo?.length,draftFiles:value.draftFiles};
      });
      assert.equal(recovered.entries.length,3);assert.ok(recovered.photoBytes>0);
      assert.deepEqual(recovered.entries[0].batch.operations.map(operation=>operation.fieldKey),
        ["PROBLEM_NAME","GRADE_VALUE","DESCRIPTION","CHARACTERISTIC_HIGHBALL"]);
      assert.equal(recovered.entries[1].batch.operations[0].archiveState,"ARCHIVED");
      assert.equal(recovered.entries[2].batch.operations[0].kind,"PHOTO_ADD");
      assert.equal(recovered.draftFiles.length,1);assert.equal(recovered.draftFiles[0].foreign,false);
      assert.equal(recovered.draftFiles[0].bytes.length,recovered.entries[2].batch.operations[0].photo.byteSize);
      await page.evaluate(()=>window.offlinePhotoRemount());
      await page.getByRole("button",{name:"Open device photo",exact:true}).click();
      await page.waitForFunction(()=>[...document.querySelectorAll('img[alt="Device photo field-capture.png"]')]
        .some(image=>image.complete&&image.naturalWidth===1&&image.src.startsWith("blob:")));
      const deviceCard=page.locator('[aria-label="Device photo field-capture.png"]');
      await deviceCard.getByRole("button",{name:"Draw a problem on device",exact:true}).click();
      const surface=deviceCard.getByRole("application",{name:"Photo markup drawing surface"});
      await surface.focus();await surface.press("Enter");await surface.press("ArrowRight");await surface.press("ArrowUp");await surface.press("Enter");
      await surface.press("Escape");
      await deviceCard.getByLabel("Problem name",{exact:true}).fill("Offline numbered line");
      await deviceCard.getByLabel(/Problem description/).fill("Marked start and top without network access.");
      await deviceCard.getByRole("button",{name:"Save drawing on device",exact:true}).click();
      await deviceCard.getByText("Drawing saved on device",{exact:true}).waitFor();
      const marked=await page.evaluate(()=>window.offlinePhotoRestart());
      assert.equal(marked.entries.length,4);Object.assign(recovered,{entries:marked.entries});
      const drawing=marked.entries[3].batch.operations[0];
      assert.equal(drawing.kind,"TOPO_MARKUP");assert.equal(drawing.provisionalNumber,1);
      assert.equal(drawing.photo.batchId,recovered.entries[2].batch.batchId);
      assert.equal(drawing.markup.image.sha256,recovered.entries[2].batch.operations[0].photo.sha256);
      assert.deepEqual(drawing.markup.strokes[0].points,[{x:0.5,y:0.5},{x:0.51,y:0.49}]);
      await page.evaluate(()=>window.offlinePhotoRemount());
      await page.getByRole("button",{name:"Open device photo",exact:true}).click();
      await deviceCard.getByRole("img",{name:"Provisional problem drawing",exact:true}).waitFor();
      await deviceCard.getByText("~1",{exact:true}).waitFor();
      assert.ok(recovered.entries.every(entry=>entry.batch.accountId===fixture.snapshot.identity.id));
      await page.getByText("Field Problem",{exact:true}).waitFor();
      await page.getByText("Archived",{exact:true}).waitFor();
      // Reconnect through the same provider and encrypted journal. These HTTP
      // fixtures inject lost transport and commit acknowledgements; PostgreSQL
      // and decoder journeys separately exercise the owning server domains.
      await reconnectBrowserNetwork(page);
      const submissions=[],uploadId=randomUUID(),syncedPhotoId=randomUUID();let staged=false,partCount=0,commitAckLost=false,drawingAckLost=false;
      const syncedProblemId=randomUUID(),drawingRevisionId=randomUUID();
      const photoOperation=recovered.entries[2].batch.operations[0];
      const status=()=>({schemaVersion:1,contract:"topomare.rockdev.protected-upload.v1",uploadId,
        chunkByteSize:1048576,totalByteSize:photoOperation.photo.byteSize,staged,received:[]});
      await page.route("**/platform-api/v1/rockdev/offline/devices/*/status",route=>route.fulfill({json:{revoked:false}}));
      await page.route("**/api/v12/rockdev/offline/workspace",route=>route.fulfill({json:fixture.snapshot.workspace}));
      await page.route("https://media.example/v1/uploads/**",async route=>{
        const request=route.request();assert.equal(request.headers().cookie,undefined);assert.equal(request.headers().referer,undefined);
        if(request.method()==="PUT"){
          partCount++;const body=request.postDataBuffer();
          assert.equal(createHash("sha256").update(body).digest("hex"),photoOperation.photo.sha256);
          assert.equal(request.headers()["content-range"],`bytes 0-${body.length-1}/${body.length}`);
          staged=true;await route.abort("failed");return;
        }
        await route.fulfill({json:status()});
      });
      await page.route("**/api/v9/rockdev/offline/batches",async route=>{
        const batch=route.request().postDataJSON();submissions.push(batch);
        const results=batch.operations.map(operation=>operation.kind==="PHOTO_ADD"?
          staged?{operationId:operation.operationId,status:"APPLIED",recordId:syncedPhotoId,
            localPhotoId:operation.localPhotoId,blobSha256:operation.photo.sha256}:
            {operationId:operation.operationId,status:"DEFERRED",reason:"photo_upload_pending",localPhotoId:operation.localPhotoId,
              uploadIntent:{uploadId,stagedObjectKey:`staged/rockdev/${uploadId}`,
                uploadUrl:`https://media.example/v1/uploads/${uploadId}/content?cap=fixture`,uploadMethod:"PUT",
                requiredHeaders:{"content-type":"image/png","x-topomare-content-sha256":operation.photo.sha256,
                  "x-topomare-upload-id":uploadId},expiresAt:new Date(Date.now()+900000).toISOString()}}:
          operation.kind==="TOPO_MARKUP"?{operationId:operation.operationId,status:"APPLIED",recordId:syncedProblemId,
            localProblemId:operation.localProblemId,stableCode:"R000003",assignedNumber:1,drawingRevisionId,renderedPngSha256:"e".repeat(64)}:
          {operationId:operation.operationId,status:"APPLIED",recordId:fixture.snapshot.workspace.fieldProblems[0].problemId});
        if(staged&&batch.operations.some(operation=>operation.kind==="PHOTO_ADD")&&!commitAckLost){
          commitAckLost=true;await route.abort("failed");return;
        }
        if(batch.operations.some(operation=>operation.kind==="TOPO_MARKUP")&&!drawingAckLost){
          drawingAckLost=true;await route.abort("failed");return;
        }
        await route.fulfill({json:{schemaVersion:9,contract:batch.contract,batchId:batch.batchId,
          stage:results.some(result=>result.status==="DEFERRED")?"RETRY_PENDING":"COMMITTED",
          replayed:true,acceptedAt:batch.createdAt,results}});
      });
      await page.evaluate(()=>window.offlinePhotoConnection(true));
      await page.waitForFunction(()=>window.offlinePhotoOnline===true);
      await page.evaluate(()=>window.offlinePhotoSync());
      await waitForJournal(page,entries=>entries.length===4&&entries.every(entry=>entry.receipt?.stage==="COMMITTED"));
      assert.equal(partCount,1);assert.equal(commitAckLost,true);assert.equal(drawingAckLost,true);
      const drawingSubmissions=submissions.filter(batch=>batch.operations.some(operation=>operation.kind==="TOPO_MARKUP"));
      assert.ok(drawingSubmissions.length>=2);assert.ok(drawingSubmissions.every(batch=>batch.batchId===recovered.entries[3].batch.batchId));
      assert.ok(drawingSubmissions.every(batch=>JSON.stringify(batch.operations)===JSON.stringify(recovered.entries[3].batch.operations)));
      const photoSubmissions=submissions.filter(batch=>batch.operations.some(operation=>operation.kind==="PHOTO_ADD"));
      assert.ok(photoSubmissions.length>=3);assert.ok(photoSubmissions.every(batch=>batch.batchId===recovered.entries[2].batch.batchId));
      assert.ok(photoSubmissions.every(batch=>JSON.stringify(batch.operations)===JSON.stringify(recovered.entries[2].batch.operations)));
      await page.evaluate(()=>window.offlinePhotoConnection(false));await disconnectBrowserNetwork(page,engine);
      await page.evaluate(()=>window.offlinePhotoRemount());
      await page.getByRole("button",{name:"Open device photo",exact:true}).click();
      await deviceCard.getByRole("img",{name:"Assigned problem drawing",exact:true}).waitFor();
      await deviceCard.getByText("1",{exact:true}).waitFor();
      const numberBounds=await deviceCard.getByRole("img",{name:"Assigned problem drawing",exact:true}).getByText("1",{exact:true}).boundingBox();
      assert.ok(numberBounds&&numberBounds.height>=16&&numberBounds.height<=40,
        `The assigned number must remain readable at the displayed photo size: ${JSON.stringify(numberBounds)}`);
      await page.getByText("Saved in Rockdev",{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      report.push({browser:name,photo:"decrypted and rendered",fieldJournal:"details, archive, captured photo and numbered markup durable after unlock",photoCapture:"reopened after UI restart",markup:"canonical points and readable provisional/assigned numbers",reconnect:"lost upload and commit acknowledgements recovered with original batch",
        network:"disabled before opening or editing",persistence:"qualified device fixture"});
      console.log(JSON.stringify({...report.at(-1),status:'passed'}));
    }catch(error){
      for(const page of context.pages())if(page.url()!=='about:blank')console.error(JSON.stringify({browser:name,
        failure:String(error),body:await page.locator('body').innerText().catch(()=>''),
        state:await page.evaluate(async()=>({online:window.offlinePhotoOnline,status:window.offlinePhotoStatus,
          persisted:await navigator.storage.persisted(),persistedImplementation:String(navigator.storage.persisted)})).catch(()=>null)}));
      throw error;
    }finally{await context.close();}
  }
  assert(report.length>0,'No selected browser cases were run');
  process.stdout.write(`${JSON.stringify({passed:true,report})}\n`);
}finally{server.close();await rm(directory,{recursive:true,force:true});}
