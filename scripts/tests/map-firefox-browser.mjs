// Narrow Firefox Map journey against the local React/MapLibre fixture.
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {createServer} from "vite";
import react from "@vitejs/plugin-react";
import {firefox} from "playwright-core";

const output=resolve(process.argv[2]??"/tmp/rockdev-map-firefox-browser");
await mkdir(output,{recursive:true});
const server=await createServer({root:resolve("apps/rockdev-web"),configFile:false,
  plugins:[react()],server:{host:"127.0.0.1",port:0},
  resolve:{alias:{"@topomare/rockdev-contracts":resolve("packages/contracts/src/index.ts")}}});
await server.listen();
const base=`http://127.0.0.1:${server.httpServer.address().port}`;
const browser=await firefox.launch({headless:true});
const context=await browser.newContext({viewport:{width:1280,height:800}});
const page=await context.newPage(),errors=[],responses=[],blocked=[];
page.on("pageerror",error=>errors.push(error.message));
page.on("response",response=>{if(response.status()>=400)responses.push({url:response.url(),status:response.status()});});
await context.route("**/*",route=>{
  if(new URL(route.request().url()).origin===base)return route.continue();
  blocked.push(route.request().url());return route.abort();
});
await context.tracing.start({screenshots:true,snapshots:true});
try{
  await page.goto(`${base}/test/browser-map-views.html`);
  await page.waitForFunction(()=>window.viewFixture?.flat?.isStyleLoaded(),{timeout:30_000});
  const initial=await page.evaluate(()=>({center:viewFixture.flat.getCenter().toArray(),
    pitch:viewFixture.flat.getPitch(),terrain:viewFixture.flat.getTerrain(),
    placeLayer:Boolean(viewFixture.flat.getLayer("rockdev-places")),
    candidateLayer:Boolean(viewFixture.flat.getLayer("rockdev-detector-candidates"))}));
  assert.equal(initial.pitch,0);assert.equal(initial.terrain,null);
  assert.equal(initial.placeLayer,true);assert.equal(initial.candidateLayer,true);
  await page.evaluate(()=>viewFixture.flat.jumpTo({center:[-9.091,38.441],zoom:17}));
  await page.waitForFunction(()=>viewFixture.flat.getZoom()>=16.9);
  await page.waitForFunction(()=>viewFixture.flat.queryRenderedFeatures({layers:["rockdev-places"]}).length>0);
  const markersBefore=await page.evaluate(()=>viewFixture.flat.queryRenderedFeatures({layers:[
    "rockdev-places","rockdev-detector-candidates"]}).map(feature=>feature.properties?.name??
    feature.properties?.candidateKind));
  assert(markersBefore.includes("Test boulder"),"The initial place marker must be visible");
  for(const zoom of [16,17,16.5,17]){
    await page.evaluate(next=>viewFixture.flat.jumpTo({center:[-9.091,38.441],zoom:next}),zoom);
    await page.waitForFunction(next=>Math.abs(viewFixture.flat.getZoom()-next)<0.01,zoom);
  }
  await page.evaluate(()=>viewFixture.setCoverageVisible(false));
  await page.waitForFunction(()=>!viewFixture.flat.getLayoutProperty("rockdev-scan-coverage-fill","visibility")||
    viewFixture.flat.getLayoutProperty("rockdev-scan-coverage-fill","visibility")==="none");
  await page.evaluate(()=>viewFixture.setCoverageVisible(true));
  await page.evaluate(()=>viewFixture.setPlaces([{...viewFixture.place,name:"Updated boulder",lifecycle:"BUSTED"}]));
  await page.waitForFunction(()=>viewFixture.flat.queryRenderedFeatures({layers:["rockdev-places"]})
    .some(feature=>feature.properties?.name==="Updated boulder"));
  await page.evaluate(()=>viewFixture.flat.fitBounds([[-9.56,36.83],[-6.18,42.16]],{padding:36,duration:0}));
  await page.waitForFunction(()=>[[-9.56,36.95],[-6.18,42.16]]
    .every(point=>viewFixture.flat.getBounds().contains(point)));
  assert.deepEqual(errors,[]);assert.deepEqual(responses,[]);
  await page.screenshot({path:resolve(output,"firefox-map.png")});
  const report={passed:true,engine:"firefox",initial,markersBefore,
    finalCenter:await page.evaluate(()=>viewFixture.flat.getCenter().toArray()),
    blockedExternalRequests:blocked.length,errors,responses};
  await writeFile(resolve(output,"report.json"),JSON.stringify(report,null,2)+"\n");
  process.stdout.write(JSON.stringify(report)+"\n");
}catch(error){
  await page.screenshot({path:resolve(output,"failure.png")}).catch(()=>undefined);
  await writeFile(resolve(output,"failure.json"),JSON.stringify({message:String(error),errors,responses,blocked,
    body:await page.locator("body").innerText().catch(()=>"")},null,2)+"\n");
  throw error;
}finally{
  await context.tracing.stop({path:resolve(output,"trace.zip")}).catch(()=>undefined);
  await browser.close();await server.close();
}
