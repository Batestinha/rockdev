// Explicit archive-asset acceptance, never paid-provider or runtime admission.
// The input directories are native verifier outputs, not screenshots or mocks.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {readFile,mkdir,rm,writeFile,stat} from 'node:fs/promises';
import {resolve,join,extname} from 'node:path';
import {build} from 'vite';
import react from '@vitejs/plugin-react';
import {chromium} from 'playwright-core';
import {RockdevMapCatalogV4Schema} from '@topomare/rockdev-contracts';
import {prepareMainlandTopographicDeployment,MAINLAND_TERRAIN_ID,MAINLAND_CONTOURS_ID} from '../prepare-mainland-topographic-deployment.js';
import {browserLaunchOptions} from './browser-rendering-profile.mjs';

process.umask(0o077);
const [samples,vectorSamples,output]=process.argv.slice(2);
assert([samples,vectorSamples,output].every(path=>path&&resolve(path)===path),
  'Usage: node --import tsx scripts/tests/mainland-topographic-browser.mjs /verified/terrain-samples /verified/vector-samples /new/evidence');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const read=async(path,maximum)=>{const info=await stat(path);assert(info.isFile()&&info.size>0&&info.size<=maximum);return readFile(path);};
const verificationBytes=await read(join(samples,'verification.json'),1024**2),verification=JSON.parse(verificationBytes);
assert(verification.passed&&verification.diagnosticSubsetsOnly&&verification.views.length===7);
const vector=JSON.parse(await read(join(vectorSamples,'verification.json'),1024**2));
assert(vector.passed&&vector.diagnosticSubsetsOnly&&vector.sourceVerificationSha256===sha(verificationBytes));
const receipt=JSON.parse(await read(join(samples,'source-receipt.json'),262144));
assert.equal(receipt.receiptSha256,verification.sourceReceiptSha256);
const previous=JSON.parse(await read(join(samples,'source-deployment.json'),2*1024**2));
const next=prepareMainlandTopographicDeployment({previous,receipt,
  expectedBuilderScriptSha256:sha(await readFile('scripts/build-mainland-topographic.py')),
  generatedAt:new Date().toISOString(),deploymentId:'00000000-0000-4000-8000-000000000001',environment:'STAGING'});
assert(next.catalog.sources.some(source=>source.sourceId===vector.source.sourceId&&source.sourceVersion===vector.source.sourceVersion));
const files=new Map(),etags=new Map(),artifacts=[...verification.artifacts.map(artifact=>({...artifact,root:samples})),{...vector.artifact,root:vectorSamples}];
for(const artifact of artifacts){const data=await read(join(artifact.root,artifact.fileName),192*1024**2);
  assert.equal(data.length,artifact.byteSize);assert.equal(sha(data),artifact.sha256);files.set('/'+artifact.fileName,data);etags.set('/'+artifact.fileName,'"'+artifact.sha256+'"');}
await mkdir(output,{mode:0o700});
const staticRoot=join(output,'static'),checks=[],errors=[],unknown=[],requests=[];
await mkdir(staticRoot,{mode:0o700});
let browser,page,server,passed=false,failure,sourceHashes,stage='build',mapDiagnostic;
const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp',
  'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'};
try{
  // Use the application bundler: inline workers must remain real workers,
  // not mocked imports or Node-side protocol substitutes.
  const inputPaths=new Set();
  await build({configFile:false,root:resolve('apps/rockdev-web'),publicDir:false,logLevel:'warn',
    plugins:[react(),{name:'record-native-renderer-inputs',generateBundle(){
      for(const id of this.getModuleIds())if(id.startsWith('/'))inputPaths.add(id.split('?')[0]);
    }}],build:{outDir:staticRoot,emptyOutDir:false,
      rollupOptions:{input:resolve('apps/rockdev-web/test/browser-mainland-topographic.html')}}});
  sourceHashes=Object.fromEntries(await Promise.all([...inputPaths].map(async path=>[path,sha(await readFile(path))])));
  files.set('/',await readFile(join(staticRoot,'test/browser-mainland-topographic.html')));
  const mime={'.js':'application/javascript','.css':'text/css','.pbf':'application/octet-stream','.png':'image/png'};
  server=createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://127.0.0.1').pathname;
      let bytes=files.get(path);
      if(path.startsWith('/map-assets/fonts/')){
        const root=resolve('apps/rockdev-web/public/map-assets/fonts'),file=resolve(root,decodeURIComponent(path.slice('/map-assets/fonts/'.length)));
        assert(file.startsWith(root+'/'));bytes=await read(file,1024**2);
      }
      if(!bytes&&path.startsWith('/assets/')){
        const file=resolve(staticRoot,'.'+decodeURIComponent(path));assert(file.startsWith(staticRoot+'/'));
        bytes=await read(file,32*1024**2);
      }
      assert(bytes,'Unknown asset '+path);requests.push(path);
      const range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range??'');
      if(path.endsWith('.pmtiles')){assert(range);const from=Number(range[1]),to=Math.min(Number(range[2]),bytes.length-1);assert(from<=to&&to-from<8*1024**2);
        res.writeHead(206,{...headers,'content-type':'application/octet-stream','content-range':`bytes ${from}-${to}/${bytes.length}`,
          'content-length':String(to-from+1),'etag':etags.get(path)});return res.end(bytes.subarray(from,to+1));}
      res.writeHead(200,{...headers,'content-type':path==='/'?'text/html':mime[extname(path)]??'application/octet-stream'});res.end(bytes);
    }catch(error){errors.push(String(error.message).slice(0,500));res.writeHead(500,headers);res.end();}
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const origin='http://127.0.0.1:'+server.address().port;
  // Preserve the production catalog's HTTPS requirement. Only transport is
  // substituted: these responses contain the verified archive bytes above.
  const archiveOrigin='https://owned-topographic.invalid';
  const sourceIds=['portugal-vector',MAINLAND_TERRAIN_ID,MAINLAND_CONTOURS_ID];
  const catalog=RockdevMapCatalogV4Schema.parse({...next.catalog,sources:next.catalog.sources.filter(source=>sourceIds.includes(source.sourceId)).map(source=>{
    const artifact=source.sourceId==='portugal-vector'?vector.artifact:verification.artifacts.find(artifact=>artifact.fileName===(source.sourceId===MAINLAND_TERRAIN_ID?'terrain.pmtiles':'contours.pmtiles'));
    return {...source,archiveUrl:archiveOrigin+'/'+artifact.fileName,archiveSha256:artifact.sha256,archiveByteSize:artifact.byteSize};
  })});
  browser=await chromium.launch(browserLaunchOptions('chromium',{software:true}));
  page=await browser.newPage({viewport:{width:700,height:536},deviceScaleFactor:1,serviceWorkers:'block'});
  page.on('pageerror',error=>errors.push(error.message.slice(0,500)));
  await page.route('**/*',async route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===origin)return route.continue();
    if(url.origin===archiveOrigin){
      try{
        const bytes=files.get(url.pathname),range=/^bytes=(\d+)-(\d+)$/.exec(request.headers().range??'');
        assert(bytes&&range&&!url.search&&request.method()==='GET','Unknown archive request');
        const from=Number(range[1]),to=Math.min(Number(range[2]),bytes.length-1);
        assert(from<=to&&to-from<8*1024**2);
        requests.push(url.pathname);
        return await route.fulfill({status:206,headers:{'content-type':'application/octet-stream',
          'content-range':`bytes ${from}-${to}/${bytes.length}`,'content-length':String(to-from+1),
          'etag':etags.get(url.pathname),'access-control-allow-origin':'*',
          'access-control-expose-headers':'Content-Range,ETag','cross-origin-resource-policy':'cross-origin'},
          body:bytes.subarray(from,to+1)});
      }catch(error){errors.push(String(error.message).slice(0,500));return route.abort();}
    }
    unknown.push(url.origin+url.pathname);return route.abort();
  });
  await page.addInitScript(catalog=>{window.ownedTopographicInput={catalog};},catalog);
  await page.goto(origin);await page.waitForFunction(()=>window.ownedTopographic?.map?.loaded(),undefined,{timeout:60000});
  const snapshot=async()=>page.evaluate(()=>new Promise(resolve=>{
    const {map}=window.ownedTopographic;map.once('render',()=>{
      const canvas=map.getCanvas(),gl=canvas.getContext('webgl2'),buffer=new Uint8Array(canvas.width*canvas.height*4);
      gl.readPixels(0,0,canvas.width,canvas.height,gl.RGBA,gl.UNSIGNED_BYTE,buffer);
      // Quantized RGB histogram is compact, but still based on real rendered
      // pixels. A full screenshot is retained separately for visual review.
      const histogram={};for(let i=0;i<buffer.length;i+=4){const key=[buffer[i]>>2,buffer[i+1]>>2,buffer[i+2]>>2].join(',');histogram[key]=(histogram[key]??0)+1;}
      const contours=map.getStyle().layers.filter(layer=>layer.id.endsWith('contours')).map(layer=>layer.id);
      const features=map.queryRenderedFeatures({layers:contours});
      const decodedDem=Object.values(map.style.tileManagers).flatMap(source=>source._inViewTiles.getAllTiles())
        .filter(tile=>tile.dem).map(tile=>({xyz:tile.tileID.canonical,min:tile.dem.min,max:tile.dem.max}));
      resolve({histogram,contours:features.length,intervals:[...new Set(features.map(feature=>feature.properties.interval))],
        hillshade:map.getStyle().layers.filter(layer=>layer.type==='hillshade').map(layer=>({id:layer.id,visible:map.getLayoutProperty(layer.id,'visibility')})),
        center:map.getCenter().toArray(),zoom:map.getZoom(),terrain:map.getTerrain(),decodedDem,errors:window.ownedTopographic.errors});
    });map.triggerRepaint();
  }));
  const difference=(a,b)=>Object.keys({...a.histogram,...b.histogram}).reduce((sum,key)=>sum+Math.abs((a.histogram[key]??0)-(b.histogram[key]??0)),0)/2;
  const settle=()=>page.waitForFunction(()=>window.ownedTopographic.map.loaded()&&window.ownedTopographic.map.areTilesLoaded(),undefined,{timeout:30000});
  for(const [name,longitude,latitude] of verification.views){
    for(const zoom of name==='estrela'?[8,11,13,14,17]:[13]){
      stage=`${name}/${zoom}/move`;
      await page.evaluate(view=>{window.ownedTopographic.map.jumpTo({center:view.center,zoom:view.zoom});},{center:[longitude,latitude],zoom});
      await settle();const views={};
      for(const mode of ['topographic','hillshade','plain']){
        stage=`${name}/${zoom}/${mode}`;
        await page.locator(`[data-mode="${mode}"]`).click();await settle();await page.waitForTimeout(150);
        views[mode]=await snapshot();assert.deepEqual(views[mode].errors,[]);assert.equal(views[mode].terrain,null);
        if(mode!=='plain')assert(views[mode].decodedDem.length>0&&views[mode].decodedDem.every(tile=>tile.min>=-200&&tile.max<=2500),
          'Native DEM decoding must not turn transparent nodata into extreme terrain: '+JSON.stringify(views[mode].decodedDem));
        assert(Math.max(...views[mode].center.map((n,i)=>Math.abs(n-[longitude,latitude][i])))<1e-9);
        assert.equal(views[mode].hillshade[0].visible,mode==='plain'?'none':'visible');
        await page.screenshot({path:join(output,`${name}-${zoom}-${mode}.png`)});
      }
      const hillshadePixels=difference(views.hillshade,views.plain),contourPixels=difference(views.topographic,views.hillshade);
      assert(hillshadePixels>100,`Actual hillshade pixels required at ${name}/${zoom}: ${hillshadePixels}`);
      assert(contourPixels>20&&views.topographic.contours>0,`Actual contours required at ${name}/${zoom}`);
      assert.equal(views.plain.contours,0);assert.equal(views.hillshade.contours,0);
      const minimum=zoom<11?100:zoom<13?50:10;
      assert(views.topographic.intervals.every(interval=>interval>=minimum));
      const check={name,zoom,hillshadePixels,contourPixels,contours:views.topographic.contours,intervals:views.topographic.intervals,
        minimumDecodedHeight:Math.min(...views.topographic.decodedDem.map(tile=>tile.min)),
        maximumDecodedHeight:Math.max(...views.topographic.decodedDem.map(tile=>tile.max)),passed:true};
      checks.push(check);console.log(JSON.stringify({check}));
    }
  }
  assert.deepEqual(unknown,[]);assert.deepEqual(errors,[]);
  for(const [path,hash] of Object.entries(sourceHashes))assert.equal(sha(await readFile(path)),hash,'Frozen renderer source changed: '+path);
  passed=true;
}catch(error){
  failure=String(error.stack??error).slice(0,3000);
  mapDiagnostic=await page?.evaluate(()=>{
    const {map,errors}=window.ownedTopographic??{};
    return {errors,loaded:map?.loaded(),tilesLoaded:map?.areTilesLoaded(),zoom:map?.getZoom(),center:map?.getCenter(),
      sources:Object.entries(map?.style?.tileManagers??{}).map(([id,source])=>({id,loaded:source.loaded(),
        tiles:source._inViewTiles.getAllTiles().map(tile=>({xyz:tile.tileID?.canonical,state:tile.state,dem:!!tile.dem,min:tile.dem?.min,max:tile.dem?.max}))}))};
  }).catch(()=>undefined);
  await page?.screenshot({path:join(output,'failure.png')}).catch(()=>undefined);
  console.log(JSON.stringify({stage,failure,mapDiagnostic}));process.exitCode=1;
}
finally{
  await browser?.close();if(server?.listening)await new Promise(done=>server.close(done));
  await rm(staticRoot,{recursive:true,force:true});
  await writeFile(join(output,'report.json'),JSON.stringify({passed,stage,failure,mapDiagnostic,checks,errors,unknown,requests,paidStarts:0,
    scope:'Production MapLibre renderer and exact verified archive payloads; headless visual asset checks, not hardware performance.',
    sourceReceiptSha256:receipt.receiptSha256,sourceHashes,staticBuildRemoved:true},null,2)+'\n');
  console.log(JSON.stringify({passed,report:join(output,'report.json')}));
}
