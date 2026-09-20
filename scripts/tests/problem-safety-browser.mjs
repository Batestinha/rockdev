// Run against the development-only Vite fixture, never production accounts.
// PLAYWRIGHT_MODULE_PATH=/absolute/playwright-core/index.mjs ROCKDEV_BROWSER_URL=http://127.0.0.1:5181 node scripts/tests/problem-safety-browser.mjs
import assert from "node:assert/strict";
const {chromium,firefox}=await import(process.env.PLAYWRIGHT_MODULE_PATH ?? "playwright");
const base=process.env.ROCKDEV_BROWSER_URL ?? "http://127.0.0.1:5181";
assert.equal(new URL(base).hostname,"127.0.0.1");
const engines=process.env.ROCKDEV_BROWSER_ENGINE ? [process.env.ROCKDEV_BROWSER_ENGINE] : ["chromium","firefox"];
const ids={place:"10000000-0000-4000-8000-000000000001",photo:"10000000-0000-4000-8000-000000000002",doc:"10000000-0000-4000-8000-000000000003",line:"10000000-0000-4000-8000-000000000004"};
const session="01arz3ndektsv4rrffq69g5fav";
for(const engine of engines){
  const browser=await ({chromium,firefox}[engine]).launch({headless:true,...(engine==="chromium"&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try {
    for(const scenario of (process.env.ROCKDEV_BROWSER_SCENARIO ? [process.env.ROCKDEV_BROWSER_SCENARIO] : ["normal","blocked","retry","conflict"])){
    const context=await browser.newContext({viewport:{width:960,height:1000},serviceWorkers:"block"});
    const page=await context.newPage();const errors=[];page.on("pageerror",e=>errors.push(e.message));
    let line,reads=0,creates=0,updates=0;const bodies=[];
    if(scenario==="blocked")await page.addInitScript(()=>{window.fixtureOriginalOpen=window.open;window.open=()=>null;});
    const json=(route,body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
    await context.route("https://drawpile.browser-fixture.invalid/**",async route=>{
      assert.equal(new URL(route.request().url()).searchParams.get("session"),session);
      assert.equal(line.drawpileLayerId,257,"Do not open before the native layer exists");
      await route.fulfill({contentType:"text/html",body:"<title>Drawpile fixture session</title><p>Ready drawing session</p>"});
    });
    await page.route("**/api/**",async route=>{
      const request=route.request(),path=new URL(request.url()).pathname;
      if(path.endsWith("/media")){
        if(line&&++reads>=3)line.drawpileLayerId=257;
        return json(route,{schemaVersion:2,contract:"topomare.rockdev.place-media.v2",placeId:ids.place,scopeKind:"BOULDER",acceptsNewBoulderMedia:true,
          capabilities:{canAddBoulder:false,canAddPhoto:true,canDrawTopo:true,isAdmin:false},boulders:[{id:ids.place,parentPlaceId:null,name:"Fixture boulder",source:"DIRECT",createdAt:new Date().toISOString(),photos:[{
            id:ids.photo,source:"DIRECT",blobSha256:"a".repeat(64),canonicalPixelSha256:"b".repeat(64),mimeType:"image/png",width:100,height:100,capturedAt:new Date().toISOString(),frozen:true,uploadedByCurrentUser:true,canDelete:false,canStartTopo:false,
            drawing:{id:ids.doc,state:"ACTIVE",drawpileSessionUlid:session,canRequestExport:false,lines:line?[line]:[]}}]}]});
      }
      if(path.endsWith("/read-authorization"))return json(route,{sha256:"a".repeat(64),url:base+"/fixture-photo.png",expiresAt:"2099-01-01T00:00:00Z"});
      if(path.endsWith("/lines")&&request.method()==="POST"){
        creates++;const body=request.postDataJSON();bodies.push(body);
        assert.deepEqual(body.safety,{fallZone:2,crashpadCount:3,sitpadCount:1});assert.equal(body.description,"Sit start; top out above the arete.");
        line??={id:ids.line,stableCode:"R000001",semanticLayerId:ids.line,label:body.problemName,problemName:body.problemName,gradeSystem:"Font",gradeValue:"6A",description:body.description,safety:body.safety,state:"ACTIVE",metadataRevision:1,renamePending:false};
        if(scenario==="retry"&&creates===1)return json(route,{message:"Simulated lost save response"},503);
        return json(route,{lineId:ids.line,stableCode:"R000001",semanticLayerId:ids.line,replayed:false});
      }
      if(path.endsWith("/metadata")&&request.method()==="POST"){
        updates++;const body=request.postDataJSON();bodies.push(body);assert.equal(body.expectedRevision,scenario==="conflict"&&updates>1?2:1);
        if(scenario==="conflict"&&updates===1){
          line={...line,description:"Saved in another session",metadataRevision:2};
          return json(route,{error:"metadata_revision_conflict",message:"This problem changed. Reload its details before saving again."},409);
        }
        line={...line,...body,metadataRevision:2};return json(route,{lineId:ids.line,metadataRevision:2,renamePending:false,replayed:false});
      }
      return json(route,{error:"Unexpected fixture request"},404);
    });
    await page.route("**/fixture-photo.png",route=>route.fulfill({contentType:"image/svg+xml",body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#87735e"/></svg>'}));
    await page.goto(base+"/test/browser-problem-safety.html");
    await page.getByRole("button",{name:"Add line layer",exact:true}).click();
    await page.getByLabel("Problem name",{exact:true}).fill("Fixture arete");
    await page.getByLabel("Grade (Font)",{exact:true}).fill("6A");
    await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("Sit start; top out above the arete.");
    await page.getByRole("button",{name:"Create line layer",exact:true}).click();
    await page.getByText("Assess the fall zone",{exact:true}).waitFor();
    assert.equal(creates,0);assert.equal(context.pages().length,1);
    await page.getByLabel("Fall zone",{exact:true}).click();
    await page.getByText("2 - some obstructions and/or somewhat flat",{exact:true}).click();
    await page.getByLabel("Number of crashpads needed",{exact:true}).fill("3");
    await page.getByLabel("Sitpad required?",{exact:true}).check();
    await page.getByRole("button",{name:"Create line layer",exact:true}).click();
    await page.getByText("Enter the number of sitpads needed",{exact:true}).waitFor();
    assert.equal(creates,0);assert.equal(context.pages().length,1);
    await page.getByLabel("Number of sitpads needed",{exact:true}).fill("1.5");
    await page.getByRole("button",{name:"Create line layer",exact:true}).click();
    await page.getByText("Enter a whole number of 1 or more",{exact:true}).waitFor();assert.equal(creates,0);
    await page.getByLabel("Number of sitpads needed",{exact:true}).fill("1");
    let popup;
    if(scenario==="blocked"){
      await page.getByRole("button",{name:"Create line layer",exact:true}).click();
      await page.getByText("Your problem is saved. Open the topo editor to draw it.",{exact:true}).waitFor({timeout:15000});
      await page.evaluate(()=>{window.open=window.fixtureOriginalOpen;});
      const next=context.waitForEvent("page");await page.getByRole("button",{name:"Open topo editor",exact:true}).click();popup=await next;
    } else {
      if(scenario==="retry"){
        const first=context.waitForEvent("page");await page.getByRole("button",{name:"Create line layer",exact:true}).click();await first;
        await page.getByText("Simulated lost save response",{exact:true}).waitFor();
      }
      const next=context.waitForEvent("page");await page.getByRole("button",{name:"Create line layer",exact:true}).click();popup=await next;
    }
    await popup.waitForURL("https://drawpile.browser-fixture.invalid/drawpile/?session="+session,{timeout:15000});
    assert.equal(creates,scenario==="retry"?2:1);assert.equal(reads>=3,true);
    if(scenario==="retry")assert.equal(bodies[0].mutationId,bodies[1].mutationId,"Lost responses must reuse the same creation id");
    await page.getByRole("button",{name:"Edit problem",exact:true}).click();
    await page.getByLabel("Sitpad required?",{exact:true}).uncheck();
    await page.getByLabel("Number of crashpads needed",{exact:true}).fill("");
    if(scenario==="conflict")await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("My unsaved change");
    await page.getByRole("button",{name:"Save changes",exact:true}).click();
    if(scenario==="conflict"){
      await page.getByText("This problem changed. Reload its details before saving again.",{exact:true}).waitFor();
      assert.equal(await page.getByLabel("Start, top, and other constraints",{exact:true}).inputValue(),"My unsaved change");
      await page.getByRole("button",{name:"Load latest saved details",exact:true}).click();
      await page.waitForFunction(()=>document.querySelector("textarea")?.value==="Saved in another session");
      await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("Reviewed start and top constraints");
      await page.getByLabel("Sitpad required?",{exact:true}).uncheck();
      await page.getByLabel("Number of crashpads needed",{exact:true}).fill("");
      await page.getByRole("button",{name:"Save changes",exact:true}).click();
    }
    await page.getByRole("dialog").waitFor({state:"hidden"});
    assert.equal(updates,scenario==="conflict"?2:1);assert.deepEqual(bodies.at(-1).safety,{fallZone:2,crashpadCount:null,sitpadCount:null});
    assert.equal(await page.locator(".rockdev-tool-rail").evaluate(el=>el.scrollWidth<=el.clientWidth),true,"Sidepanel must not scroll horizontally");
    assert.equal(await page.locator(".boulder-photo").evaluate(el=>el.complete&&el.naturalWidth>0&&el.getBoundingClientRect().width>200),true,"Preview must load and fill the panel");
    assert.deepEqual(errors,[]);console.log(`${engine}/${scenario}: required fields/counts; create → provisioned layer → Drawpile tab; edit/clear safety; preview and narrow layout passed`);
    await context.close();
    }
  } finally {await browser.close();}
}
