import {accessStyles} from './build-access-browser-fixture.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {build} from 'esbuild';
import {chromium,firefox} from 'playwright-core';
import {GlobalGeographicResultSchema,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema,rockdevPlacePageScopeV3,RockdevPlacePageResponseV3Schema} from '@topomare/rockdev-contracts';

const repository=path.resolve(import.meta.dirname,'../../..');
const engine=process.env.ROCKDEV_BROWSER_ENGINE??'chromium';
const mobile=process.env.ROCKDEV_MOBILE_LAYOUT==='1';
const output=path.resolve(process.argv[2]??path.join(tmpdir(),'rockdev-search-browser'));
await mkdir(output,{recursive:true});
const run=await mkdtemp(path.join(output,'run-'));
console.log(JSON.stringify({owner:'search-workflow-browser',transientBuild:run,removalCondition:'finally; reports and screenshots retained'}));
await build({absWorkingDir:repository,entryPoints:['apps/rockdev-web/test/browser-search-workflow.tsx'],
  bundle:true,format:'esm',platform:'browser',jsx:'automatic',target:'es2022',outdir:run,
  loader:{'.ttf':'dataurl','.woff2':'dataurl'},
  plugins:[accessStyles(repository),{name:'unused-vite-workers',setup(build){
    build.onResolve({filter:/^\/map-assets\/fonts\/[^/]+\.(?:ttf|woff2)$/},args=>({path:path.join(repository,'apps/rockdev-web/public',args.path)}));
    build.onResolve({filter:/\?worker&inline$/},args=>({path:args.path,namespace:'unused-vite-workers'}));
    build.onLoad({filter:/.*/,namespace:'unused-vite-workers'},()=>({contents:'export default class UnusedWorker { constructor() { throw new Error("Worker is outside the search fixture"); } }',loader:'js'}));}}],
  define:{'process.env.NODE_ENV':'"production"','import.meta.env':'{}'},
  alias:{'@topomare/rockdev-contracts':path.join(repository,'packages/contracts/src/index.ts')}});
const server=createServer(async(request,response)=>{
  const url=new URL(request.url,'http://127.0.0.1');
  const file=url.pathname==='/'?path.join(repository,'apps/rockdev-web/test/browser-search-workflow.html'):
    path.join(run,path.basename(url.pathname));
  try{const bytes=await readFile(file);response.writeHead(200,{'content-type':url.pathname.endsWith('.js')?'text/javascript':
    url.pathname.endsWith('.css')?'text/css':'text/html','cache-control':'no-store'});response.end(bytes);}
  catch{response.writeHead(404);response.end('Missing fixture asset');}
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const base=`http://127.0.0.1:${server.address().port}`;
const snapshot={snapshotId:'search-fixture-v1',sourceUrl:'https://example.test/osm',sourceSha256:'a'.repeat(64),
  snapshotAt:'2026-09-20T00:00:00.000Z',license:'ODbL 1.0',attribution:'OpenStreetMap contributors',territories:['MAINLAND']};
const geo={origin:'GEOGRAPHIC',featureId:'osm:beach:1',name:'Test beach',aliases:[],category:'BEACH',locality:'Test town',
  localityRelation:'NEAR',territory:'MAINLAND',location:{type:'Point',coordinates:[-9.12,38.45]},bounds:null,
  sourceSnapshotId:snapshot.snapshotId,importance:.8};
const town={...geo,featureId:'osm:town:1',name:'Test town',category:'TOWN',locality:null,
  localityRelation:'UNKNOWN',location:{type:'Point',coordinates:[-9.11,38.46]},importance:.9};
const poi={...geo,featureId:'osm:poi:1',name:'Test viewpoint',category:'VIEWPOINT',locality:'Test town',
  localityRelation:'WITHIN',location:{type:'Point',coordinates:[-9.10,38.43]},importance:.7};
const geography=[geo,town,poi];
const place={placeId:'11111111-1111-4111-8111-111111111111',name:'Test rock',kind:'BOULDER',featureKind:'BOULDER',
  source:'DIRECT',lifecycle:'DEVELOPMENT_STARTED',parentPlaceId:null,depth:0,
  location:{type:'Point',coordinates:[-9.091,38.441]},hasChildren:false,breadcrumbs:[],characteristics:[]};
const requests=[],errors=[],checks=[];
let browser;
try{
  browser=engine==='firefox'?await firefox.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0)}):await chromium.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',slowMo:Number(process.env.ROCKDEV_BROWSER_SLOW_MO??0),
    executablePath:process.env.CHROMIUM_BINARY??'/usr/lib64/chromium-browser/chromium-browser',
    args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--enable-webgl','--use-gl=angle','--use-angle=swiftshader']});
  const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1280,height:800},
    deviceScaleFactor:mobile?2:1});
  await context.addInitScript(()=>localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'light'})));
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(String(error)));
  page.on('console',message=>{if(message.type()==='error')errors.push(message.text());});
  let connected=true;
  await page.route('**/api/v5/rockdev/places/search?*',async route=>{
    const url=new URL(route.request().url());requests.push(url.toString());
    if(!connected){await route.abort('internetdisconnected');return;}
    const scope=rockdevPlacePageScopeV3('SEARCH',Object.fromEntries(url.searchParams));
    await route.fulfill({json:RockdevPlacePageResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.place-page.v3',
      scope,places:scope.q.toLowerCase().includes('test')?[place]:[],nextCursor:null})});
  });
  await page.route('**/api/v2/rockdev/geographic-search?*',async route=>{
    const url=new URL(route.request().url());requests.push(url.toString());
    if(!connected){await route.abort('internetdisconnected');return;}
    const entries=url.searchParams.get('q')?.toLowerCase().includes('test')?
      geography.map(({aliases,sourceSnapshotId,importance,...entry})=>entry):[];
    await route.fulfill({json:GlobalGeographicResultSchema.parse({
      schemaVersion:2,contract:'topomare.geographic-search.v2',state:'READY',entries,nextCursor:null,message:null,
      snapshot:{attribution:snapshot.attribution,snapshotAt:snapshot.snapshotAt},coverage:'WORLD',
      provider:{id:snapshot.snapshotId,attribution:snapshot.attribution,observedAt:snapshot.snapshotAt,kind:'SNAPSHOT'}
    })});
  });
  await page.route('**/api/v6/rockdev/search?*',async route=>{
    try{
    const url=new URL(route.request().url());requests.push(url.toString());
    if(!connected){await route.abort('internetdisconnected');return;}
    const raw=Object.fromEntries(url.searchParams);
    const query=RockdevSearchQueryV6Schema.parse(raw);
    const matching=query.q.toLowerCase().includes('test');
    const response=RockdevSearchResponseV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.search.v6',query,
      rockdev:{state:query.scope==='GEOGRAPHIC'?'NOT_REQUESTED':'READY',entries:matching&&query.scope!=='GEOGRAPHIC'?
        [{origin:'ROCKDEV',place}]:[],nextCursor:null,message:null},
      geographic:{state:query.scope==='ROCKDEV'?'NOT_REQUESTED':'READY',entries:matching&&query.scope!=='ROCKDEV'?geography:[],
        nextCursor:null,message:null,snapshot,coverage:'PORTUGAL'}});
    await route.fulfill({json:response});
    }catch(error){errors.push(String(error));await route.fulfill({status:500,json:{error:String(error)}});}
  });
  await page.goto(base);
  await page.getByRole('textbox',{name:'Search Rockdev places, towns, beaches and points of interest'}).fill('test');
  await page.getByRole('button',{name:'Test rock'}).waitFor().catch(async error=>{
    throw new Error(`${error}\nBody: ${(await page.locator('body').innerText()).slice(0,4000)}\nErrors: ${JSON.stringify(errors)}\nRequests: ${JSON.stringify(requests)}`);
  });
  await page.getByRole('button',{name:'Test beach',exact:true}).waitFor();
  await page.getByRole('button',{name:'Test town',exact:true}).waitFor();
  await page.getByRole('button',{name:'Test viewpoint',exact:true}).waitFor();
  assert.equal(await page.getByRole('heading',{name:'Rockdev places'}).count(),1);
  assert.equal(await page.getByRole('heading',{name:'Places & POIs'}).count(),1);
  await page.getByRole('button',{name:'Test rock'}).click();
  await page.waitForFunction(()=>{const fixture=window.searchFixture,map=fixture?.map;
    return fixture?.selectedPlace===fixture?.place.placeId&&map&&Math.abs(map.getCenter().lng+9.091)<.001&&
      Math.abs(map.getCenter().lat-38.441)<.001&&map.getCanvas().clientWidth>200&&
      map.queryRenderedFeatures({layers:['rockdev-places']}).some(feature=>feature.properties.id===fixture.place.placeId);});
  checks.push('connected Rockdev result opens and moves map');
  await page.getByRole('button',{name:'Test beach',exact:true}).click();
  await page.waitForFunction(()=>{const fixture=window.searchFixture,map=fixture?.map;
    return fixture?.selectedGeo?.name==='Test beach'&&map&&Math.abs(map.getCenter().lng+9.12)<.001&&
      Math.abs(map.getCenter().lat-38.45)<.001;});
  assert(await page.locator('.maplibregl-marker[aria-label="Map place: Test beach"]').isVisible());
  checks.push('connected beach result identifies and moves map');
  for(const entry of [town,poi]){
    await page.getByRole('button',{name:entry.name,exact:true}).click();
    await page.waitForFunction(expected=>{const fixture=window.searchFixture,map=fixture?.map;
      return fixture?.selectedGeo?.name===expected.name&&map&&
        Math.abs(map.getCenter().lng-expected.location.coordinates[0])<.001&&
        Math.abs(map.getCenter().lat-expected.location.coordinates[1])<.001;},entry);
    assert(await page.locator(`.maplibregl-marker[aria-label="Map place: ${entry.name}"]`).isVisible());
  }
  checks.push('connected town and POI results identify and move map');
  await page.evaluate(async entries=>{await window.searchFixture.seedOfflineGeography(entries);
    window.searchFixture.setOnline(false);window.searchFixture.setQuery('');},geography);
  connected=false;
  const beforeOffline=requests.length;
  await page.evaluate(()=>window.searchFixture.setQuery('test'));
  await page.getByRole('button',{name:'Test rock'}).waitFor().catch(async error=>{
    throw new Error(`${error}\nOffline body: ${(await page.locator('body').innerText()).slice(0,4000)}\nErrors: ${JSON.stringify(errors)}\nRequests: ${JSON.stringify(requests)}`);
  });
  await page.getByRole('button',{name:'Test beach',exact:true}).waitFor();
  await page.getByRole('button',{name:'Test town',exact:true}).waitFor();
  await page.getByRole('button',{name:'Test viewpoint',exact:true}).waitFor();
  await page.getByRole('button',{name:'Test beach',exact:true}).click();
  await page.waitForFunction(()=>window.searchFixture.selectedGeo?.name==='Test beach');
  for(const entry of [town,poi]){
    await page.getByRole('button',{name:entry.name,exact:true}).click();
    await page.waitForFunction(expected=>window.searchFixture.selectedGeo?.name===expected,entry.name);
  }
  assert.equal(requests.length,beforeOffline,'Offline search must use saved data without an API request');
  checks.push('offline saved places, beach, town and POI search works without network');
  await page.evaluate(()=>window.searchFixture.setLanguage('pt'));
  await page.getByRole('heading',{name:'Locais RockDev'}).waitFor();
  await page.getByRole('heading',{name:'Locais e POI'}).waitFor();
  await page.getByRole('textbox',{name:'Pesquisar locais RockDev, localidades, praias e pontos de interesse'}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.lang),'pt-PT');
  assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem('topomare-ui-preferences-v1')).language),'pt');
  await page.getByRole('button',{name:'Test beach',exact:true}).click();
  await page.waitForFunction(()=>window.searchFixture.selectedGeo?.name==='Test beach');
  checks.push('Portuguese search labels switch in place while offline results remain usable');
  assert.deepEqual(errors,[]);
  await page.screenshot({path:path.join(run,'search-workflow.png')});
  await context.close();
  await writeFile(path.join(run,'report.json'),JSON.stringify({passed:true,engine,mobile,checks,requests,errors},null,2));
  console.log(JSON.stringify({passed:true,engine,mobile,checks,report:path.join(run,'report.json')}));
}finally{
  await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  for(const name of ['browser-search-workflow.js','browser-search-workflow.css'])await rm(path.join(run,name),{force:true});
}
