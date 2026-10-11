// Read-only qualification against a retained/live catalog and immutable map
// bytes. No account, API mutations, imagery-provider session or routing graph.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {resolve,extname,join} from 'node:path';
import {createInterface} from 'node:readline';
import {chromium,firefox} from 'playwright-core';
import {browserLaunchOptions} from './browser-rendering-profile.mjs';

const [name,build,catalogFile,output]=process.argv.slice(2);
assert(['chromium','firefox'].includes(name));
for(const path of [build,catalogFile,output])assert.equal(resolve(path),path);
await mkdir(output,{mode:0o700});
const catalog=JSON.parse(await readFile(catalogFile,'utf8'));
assert.equal(catalog.schemaVersion,5,'The regression is specific to the deployed v5 catalog');
// A retained, immutable mainland aerial overview isolates styling from paid
// provider sessions and live acquisition. All other sources are unchanged.
const imagery=JSON.parse(await readFile(process.env.ROCKDEV_TEST_AERIAL_CATALOG,'utf8')).sources.find(s=>s.sourceId==='ortofotos');
catalog.sources=catalog.sources.map(source=>source.sourceId==='ortofotos'?imagery:source);
const allowed=new Set(catalog.sources.flatMap(s=>s.archiveUrl?[new URL(s.archiveUrl).pathname]:[]));
const pending=new Map();let sequence=0,bytesRead=0;
const python=`import sys,json,base64,http.client,re
for line in sys.stdin:
 try:
  item=json.loads(line); path=item['path']; span=item['range']
  assert re.fullmatch(r'/maps/[A-Za-z0-9_.-]+\\.pmtiles',path)
  match=re.fullmatch(r'bytes=(\\d+)-(\\d+)',span); assert match
  assert 0<=int(match[2])-int(match[1])<8*1024*1024
  conn=http.client.HTTPConnection('127.0.0.1',3330,timeout=45)
  conn.request('GET',path,headers={'Host':'rockdev.topomare.de','Range':span})
  res=conn.getresponse(); data=res.read(8*1024*1024+1);assert len(data)<=8*1024*1024
  print(json.dumps({'id':item['id'],'status':res.status,'headers':dict(res.getheaders()),'data':base64.b64encode(data).decode()}),flush=True)
  conn.close()
 except Exception as e:
  print(json.dumps({'id':item.get('id'),'error':str(e)}),flush=True)
`;
const quote=text=>"'"+text.replaceAll("'","'\\''")+"'";
const remote=spawn('ssh',[process.env.ROCKDEV_TEST_MAP_SSH??'strongsidecar','python3','-u','-c',quote(python)],{stdio:['pipe','pipe','inherit']});
const lines=createInterface({input:remote.stdout});
lines.on('line',line=>{const row=JSON.parse(line),request=pending.get(row.id);pending.delete(row.id);
  if(row.error)request?.reject(Error(row.error));else request?.resolve(row);});
remote.on('exit',code=>{for(const item of pending.values())item.reject(Error('Map data reader exited '+code));pending.clear();});
const requests=[];
const server=createServer(async(req,res)=>{
  try{
    const path=new URL(req.url,'http://localhost').pathname;
    if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
    if(path==='/fixture/catalog.json'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(catalog));return;}
    if(allowed.has(path)){
      const id=++sequence,range=req.headers.range;assert(range);
      const response=await new Promise((resolve,reject)=>{pending.set(id,{resolve,reject});remote.stdin.write(JSON.stringify({id,path,range})+'\n');});
      const data=Buffer.from(response.data,'base64');bytesRead+=data.length;assert(bytesRead<512*1024**2,'Bounded visual qualification exceeded 512 MiB');
      const headers={'content-type':response.headers['Content-Type']??'application/octet-stream','access-control-allow-origin':'*'};
      for(const key of ['Content-Range','Accept-Ranges','ETag'])if(response.headers[key])headers[key]=response.headers[key];
      requests.push({path,range,status:response.status,bytes:data.length});res.writeHead(response.status,headers);res.end(data);return;
    }
    const root=path.startsWith('/map-assets/')?resolve('apps/rockdev-web/public'):build;
    const file=resolve(root,'.'+(path==='/'?'/scripts/tests/outdoor-relief-fixture.html':decodeURIComponent(path)));
    assert(file.startsWith(root+'/'));const data=await readFile(file);
    res.setHeader('content-type',({'.js':'application/javascript','.html':'text/html','.css':'text/css','.pbf':'application/octet-stream'})[extname(file)]??'application/octet-stream');res.end(data);
  }catch(e){res.statusCode=500;res.end(String(e));}
});
let context,browser;const results=[],errors=[],profile=join(output,'browser-profile');
try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  await mkdir(profile,{mode:0o700});console.log(JSON.stringify({ownedProfile:profile,removalCondition:'finally'}));
  context=await {chromium,firefox}[name].launchPersistentContext(profile,{...browserLaunchOptions(name,{software:true}),viewport:{width:1365,height:900},serviceWorkers:'block'});
  browser=context.browser();const page=await context.newPage();
  page.on('pageerror',error=>{errors.push(String(error));console.error(String(error));});
  page.on('console',message=>{if(message.type()==='error')console.error(message.text());});
  await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.relief?.ready,undefined,{timeout:60000});
  for(const [region,center,zoom,options] of [
    ['arrabida',[-9.04,38.47],13,{}],['arrabida-close',[-9.04,38.47],15,{}],
    ['sintra',[-9.405,38.783],14,{}],['estrela',[-7.612,40.322],12,{}],
    ['portugal-overview',[-8.2,39.5],6.7,{}],['portugal',[-8.2,39.5],7,{}],['lisbon-region',[-8.78,38.89],9,{}],['madeira',[-16.95,32.75],13,{}],
    ['plain',[-9.04,38.47],15,{plain:true}],['aerial',[-9.04,38.47],13,{aerial:true}],
  ]){
    console.log(JSON.stringify({region,phase:'render'}));
    const result=await page.evaluate(({center,zoom,options})=>window.relief.pose(center,zoom,options),{center,zoom,options});
    results.push({region,...result});console.log(JSON.stringify({region,shade:result.visibleShade,comparison:result.comparison}));await page.screenshot({path:join(output,region+'.png')});
    assert.deepEqual(result.errors,[],region);
    if(region==='portugal-overview')assert(Object.keys(result.counts).some(id=>id.startsWith('rockdev-base:')&&id.endsWith(':landcover')),'Overview land cover disappeared before outdoor detail starts');
    if(region==='portugal'){
      const ownership=await page.evaluate(()=>{
        const map=window.relief.map;
        // The centre of the detailed mainland must have no legacy roads,
        // including fragments of merged cross-boundary road features.
        const bounds=[map.project([-9.45,41.8]),map.project([-6.2,37.2])];
        return map.queryRenderedFeatures(bounds,{layers:map.getStyle().layers.filter(l=>l.id.startsWith('rockdev-annotations:')&&l.id.endsWith('roads-fill')).map(l=>l.id)}).map(f=>({id:f.layer.id,properties:f.properties}));
      });
      assert.deepEqual(ownership,[],'Legacy roads overlap authoritative outdoor coverage');
    }
    if(['madeira','plain','aerial'].includes(region))assert.deepEqual(result.visibleShade,[],region);
    else {
      assert.equal(result.visibleShade.length,1,region+' has no visible hillshade');
      assert(result.comparison.changedFraction>.005,region+' has no visible shaded relief: '+JSON.stringify(result.comparison));
      assert(result.comparison.meanChannelDifference>.15,region+' shading has negligible pixel contrast');
    }
    if(region==='plain')assert(!Object.keys(result.counts).some(id=>id.includes(':texture-')||id.includes(':contours')));
  }
  const landscapes=await page.evaluate(()=>window.relief.landscapes());results.push({landscapes});
  await page.screenshot({path:join(output,'landscapes.png')});
  assert.deepEqual(landscapes.errors,[]);
  for(const kind of landscapes.textures)assert(Object.entries(landscapes.counts).some(([id,count])=>id.endsWith(':texture-'+kind)&&count>0),kind+' is missing');
  assert(landscapes.comparison.changedFraction>.02,'Landscape glyphs have no visible ink');
  assert.deepEqual(errors,[]);
  assert(requests.some(r=>r.path.includes('mainland-terrain-')&&r.status===206),'No actual DEM bytes loaded');
  const receipt={passed:true,browser:name,version:browser.version(),catalogVersion:catalog.catalogVersion,results,errors,requests,bytesRead};
  await writeFile(join(output,'results.json'),JSON.stringify(receipt,null,2)+'\n');
  console.log(JSON.stringify({passed:true,browser:name,views:results.length,bytesRead,output}));
}catch(error){await writeFile(join(output,'failure.json'),JSON.stringify({error:String(error),results,errors,requests},null,2)+'\n');throw error;}
finally{await context?.close();server.closeAllConnections();server.close();remote.stdin.end();remote.kill();lines.close();await rm(profile,{recursive:true,force:true});}
