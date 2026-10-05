// Run against the development-only Vite fixture, never production accounts.
// PLAYWRIGHT_MODULE_PATH=/absolute/playwright-core/index.mjs ROCKDEV_BROWSER_URL=http://127.0.0.1:5181 node scripts/tests/problem-characteristics-browser.mjs
import assert from "node:assert/strict";
const {chromium,firefox}=await import(process.env.PLAYWRIGHT_MODULE_PATH??"playwright");
const base=process.env.ROCKDEV_BROWSER_URL??"http://127.0.0.1:5181";
assert.equal(new URL(base).hostname,"127.0.0.1");
const engines=process.env.ROCKDEV_BROWSER_ENGINE?[process.env.ROCKDEV_BROWSER_ENGINE]:["chromium","firefox"];
const ids={place:"10000000-0000-4000-8000-000000000001",photo:"10000000-0000-4000-8000-000000000002",
  doc:"10000000-0000-4000-8000-000000000003",line:"10000000-0000-4000-8000-000000000004"};
const session="01arz3ndektsv4rrffq69g5fav",observedAt="2026-09-21T10:00:00.000Z";
const direct=value=>({...value,resolution:"DIRECT",sourceSubject:{kind:"PROBLEM",subjectId:ids.line},observedAt});

for(const engine of engines){
  const browser=await ({chromium,firefox}[engine]).launch({headless:true,
    ...(engine==="chromium"&&process.env.CHROMIUM_PATH?{executablePath:process.env.CHROMIUM_PATH}:{})});
  try{
    for(const scenario of (process.env.ROCKDEV_BROWSER_SCENARIO?[process.env.ROCKDEV_BROWSER_SCENARIO]:["normal","retry","conflict"])){
      const context=await browser.newContext({viewport:{width:390,height:844},serviceWorkers:"block"});
      const page=await context.newPage(),errors=[];page.on("pageerror",error=>errors.push(error.message));
      let line,reads=0,creates=0,metadataUpdates=0,characteristicUpdates=0;
      const createBodies=[],patchBodies=[],filterQueries=[];
      const json=(route,body,status=200)=>route.fulfill({status,contentType:"application/json",body:JSON.stringify(body)});
      await context.route("https://drawpile.browser-fixture.invalid/**",async route=>{
        assert.equal(new URL(route.request().url()).searchParams.get("session"),session);
        assert.equal(line?.drawpileLayerId,257,"Do not open Drawpile before the native layer exists");
        await route.fulfill({contentType:"text/html",body:"<title>Drawpile fixture session</title><p>Ready drawing session</p>"});
      });
      await page.route("**/api/**",async route=>{
        const request=route.request(),url=new URL(request.url()),path=url.pathname;
        if(path.endsWith("/media")){
          if(line&&++reads>=3)line.drawpileLayerId=257;
          const problemCharacteristics=JSON.parse(url.searchParams.get("problemCharacteristicFilters")??"[]");
          const boulderCharacteristics=JSON.parse(url.searchParams.get("boulderCharacteristicFilters")??"[]");
          filterQueries.push(problemCharacteristics);
          return json(route,{schemaVersion:3,contract:"topomare.rockdev.place-media.v3",placeId:ids.place,
            scopeKind:"BOULDER",acceptsNewBoulderMedia:true,filters:{boulderCharacteristics,problemCharacteristics},
            capabilities:{canAddBoulder:false,canAddPhoto:true,canDrawTopo:true,isAdmin:false},boulders:[{
              id:ids.place,parentPlaceId:null,name:"Fixture boulder",source:"DIRECT",createdAt:observedAt,characteristics:[],photos:[{
                id:ids.photo,source:"DIRECT",blobSha256:"a".repeat(64),canonicalPixelSha256:"b".repeat(64),mimeType:"image/png",
                width:100,height:100,capturedAt:observedAt,frozen:true,uploadedByCurrentUser:true,canDelete:false,canStartTopo:false,
                drawing:{id:ids.doc,state:"ACTIVE",drawpileSessionUlid:session,canRequestExport:false,lines:line?[line]:[]}}]}]});
        }
        if(path.endsWith("/read-authorization"))return json(route,{sha256:"a".repeat(64),
          url:base+"/fixture-photo.png",expiresAt:"2099-01-01T00:00:00.000Z"});
        if(path.endsWith("/lines")&&request.method()==="POST"){
          creates++;const body=request.postDataJSON();createBodies.push(body);
          const values=new Map(body.characteristics.map(value=>[value.key,value.value]));
          assert.deepEqual(values.get("LANDING"),{stars:2});
          assert.deepEqual(values.get("HIGHBALL"),{heightMetres:6});
          assert.deepEqual(values.get("TIDE_DEPENDENT"),{maximumUsableHeightMetres:1.2,referenceStation:"Cascais",datum:"CHART_DATUM"});
          assert.equal("safety" in body,false,"Retired Safety payload must not return");
          line??={id:ids.line,stableCode:"R000001",semanticLayerId:ids.line,label:body.problemName,
            problemName:body.problemName,gradeSystem:"Font",gradeValue:"6A",description:body.description,state:"ACTIVE",
            characteristics:body.characteristics.map(direct),metadataRevision:1,renamePending:false};
          if(scenario==="retry"&&creates===1)return json(route,{message:"Simulated lost save response"},503);
          return json(route,{lineId:ids.line,stableCode:"R000001",semanticLayerId:ids.line,replayed:creates>1});
        }
        if(path.endsWith("/metadata")&&request.method()==="POST"){
          metadataUpdates++;const body=request.postDataJSON();
          if(scenario==="conflict"&&metadataUpdates===1){
            line={...line,description:"Saved in another session",metadataRevision:2};
            return json(route,{error:"metadata_revision_conflict",
              message:"This problem changed. Reload its details before saving again."},409);
          }
          assert.equal(body.expectedRevision,line.metadataRevision);
          line={...line,problemName:body.problemName,gradeSystem:body.gradeValue?"Font":undefined,
            gradeValue:body.gradeValue??undefined,description:body.description,metadataRevision:line.metadataRevision+1};
          return json(route,{lineId:ids.line,metadataRevision:line.metadataRevision,renamePending:false,replayed:false});
        }
        if(path.endsWith("/characteristics")&&request.method()==="PATCH"){
          characteristicUpdates++;const body=request.postDataJSON();patchBodies.push(body);
          assert.equal(body.expectedRevision,line.metadataRevision);
          const values=new Map(line.characteristics.map(value=>[value.key,value]));
          for(const key of body.remove)values.delete(key);
          for(const value of body.upsert)values.set(value.key,direct(value));
          line={...line,characteristics:[...values.values()].sort((left,right)=>left.key.localeCompare(right.key)),
            metadataRevision:line.metadataRevision+1};
          return json(route,{subject:{kind:"PROBLEM",subjectId:ids.line},resultingRevision:line.metadataRevision,
            characteristics:line.characteristics,stale:[],replayed:false});
        }
        return json(route,{error:"Unexpected fixture request"},404);
      });
      await page.route("**/fixture-photo.png",route=>route.fulfill({contentType:"image/svg+xml",
        body:'<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="#87735e"/></svg>'}));
      await page.goto(base+"/test/browser-problem-characteristics.html");
      const add=page.getByRole("button",{name:"Add line layer",exact:true});await add.focus();await page.keyboard.press("Enter");
      await page.getByLabel("Problem name",{exact:true}).fill("Fixture arete");
      await page.getByLabel("Grade (Font)",{exact:true}).fill("6A");
      await page.getByLabel("Grade (Font)",{exact:true}).press("Enter");
      await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("Sit start; top out above the arete.");
      await page.getByLabel("Landing quality",{exact:true}).click();
      await page.getByText("★★ · Adequate · 2 of 3 stars",{exact:true}).click();
      await page.getByLabel("Highball",{exact:true}).check();
      await page.getByLabel("Known height (metres)",{exact:true}).fill("6");
      await page.getByLabel("Tide dependent",{exact:true}).check();
      await page.getByLabel("Maximum usable tide height (metres)",{exact:true}).fill("1.2");
      await page.getByRole("button",{name:"Create line layer",exact:true}).click();
      assert.equal(creates,0,"Measured tide input must require a reference station before submission");
      await page.getByLabel("Reference station",{exact:true}).fill("Cascais");
      if(scenario==="retry"){
        await page.getByRole("button",{name:"Create line layer",exact:true}).click();
        await page.getByText("Simulated lost save response",{exact:true}).waitFor();
      }
      const popupPromise=context.waitForEvent("page");
      await page.getByRole("button",{name:"Create line layer",exact:true}).click();
      const popup=await popupPromise;
      await popup.waitForURL("https://drawpile.browser-fixture.invalid/drawpile/?session="+session,{timeout:15000});
      assert.equal(creates,scenario==="retry"?2:1);
      if(scenario==="retry")assert.equal(createBodies[0].mutationId,createBodies[1].mutationId,
        "Lost responses must reuse the exact creation mutation");
      await page.getByLabel("★★ · landing · 2 of 3 stars").waitFor();
      await page.getByLabel("Highball · 6 m").waitFor();
      await page.getByLabel("Tide ≤ 1.2 m · Cascais · chart datum").waitFor();

      await page.getByLabel("Filter problems by characteristics").click();
      await page.getByText("Landing recorded",{exact:true}).click();
      await page.getByLabel("Accepted landing stars").click();
      await page.getByText("★★★ · Good · 3 of 3 stars",{exact:true}).click();
      await page.keyboard.press("Escape");
      await page.getByText("Fixture arete",{exact:true}).waitFor({state:"hidden"});
      await page.getByLabel("Accepted landing stars").click();
      await page.getByText("★★ · Adequate · 2 of 3 stars",{exact:true}).click();
      await page.keyboard.press("Escape");
      await page.getByText("Fixture arete",{exact:true}).waitFor();

      await page.getByRole("button",{name:"Edit problem",exact:true}).click();
      if(scenario==="conflict"){
        await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("My unsaved change");
      }
      await page.getByLabel("Landing quality",{exact:true}).click();
      await page.getByText("★★★ · Good · 3 of 3 stars",{exact:true}).click();
      await page.getByLabel("Highball",{exact:true}).uncheck();
      await page.getByRole("button",{name:"Save changes",exact:true}).click();
      if(scenario==="conflict"){
        await page.getByText("This problem changed. Reload its details before saving again.",{exact:true}).waitFor();
        assert.equal(await page.getByLabel("Start, top, and other constraints",{exact:true}).inputValue(),"My unsaved change");
        await page.getByRole("button",{name:"Load latest saved details",exact:true}).click();
        await page.waitForFunction(()=>document.querySelector("textarea")?.value==="Saved in another session");
        await page.getByLabel("Start, top, and other constraints",{exact:true}).fill("Reviewed start and top constraints");
        await page.getByLabel("Landing quality",{exact:true}).click();
        await page.getByText("★★★ · Good · 3 of 3 stars",{exact:true}).click();
        await page.getByLabel("Highball",{exact:true}).uncheck();
        await page.getByRole("button",{name:"Save changes",exact:true}).click();
      }
      await page.getByRole("dialog").waitFor({state:"hidden"});
      assert.equal(metadataUpdates,scenario==="conflict"?2:0,
        "A characteristic-only edit must not create a separate metadata revision");
      assert.equal(characteristicUpdates,1);assert.deepEqual(patchBodies[0].remove,["HIGHBALL"]);
      await page.getByLabel("★★★ · landing · 3 of 3 stars").waitFor();
      assert.equal(await page.getByLabel("Highball · 6 m").count(),0);
      assert.equal(filterQueries.some(filters=>filters.some(filter=>filter.key==="LANDING")),true);
      assert.equal(await page.locator(".rockdev-tool-rail").evaluate(element=>element.scrollWidth<=element.clientWidth),true,
        "The characteristic editor must fit a narrow field layout");
      assert.deepEqual(errors,[]);
      console.log(`${engine}/${scenario}: accessible create/display/filter/edit characteristics and narrow layout passed`);
      await context.close();
    }
  }finally{await browser.close();}
}
