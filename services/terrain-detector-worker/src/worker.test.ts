import { createHash,randomUUID } from "node:crypto";
import { mkdtemp,mkdir,rm,writeFile,readFile,symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach,describe,expect,it,vi } from "vitest";
import { canonicalJson,DiscoveryWorkSchema,DiscoveryPublishSchema,type DiscoveryWork } from "@topomare/rockdev-contracts";
import { DiscoveryWorker,managedPath,publicAddress } from "./worker.js";
import type { DiscoveryWorkerConfig } from "./config.js";
import { loadConfig } from "./config.js";

const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
const sha=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const contentHash=(value:string)=>createHash("sha256").update(value).digest("hex");
async function setup() {
  const root=await mkdtemp(join(tmpdir(),"rockdev-discovery-worker-"));roots.push(root);
  const config:DiscoveryWorkerConfig={dataRoot:root,pythonExecutable:"/image/python",nativeDirectory:"/image/scripts",modelsRoot:"/image/models",acquisitionRoot:join(root,"acquisition"),
    imageDigest:`sha256:${"f".repeat(64)}`,apiOrigin:"http://api:3300",importToken:"x".repeat(32),pollMilliseconds:60000,
    workClass:"background"};
  return {root,config};
}
function work(kind:string,payload:unknown) {
  const result=DiscoveryWorkSchema.parse({schemaVersion:6,contract:"topomare.rockdev.discovery-work.v6",jobId:randomUUID(),leaseId:randomUUID(),jobKey:"b".repeat(64),workSha256:"c".repeat(64),kind,payload});
  result.workSha256=sha({kind:result.kind,payload:result.payload});return result;
}
const source={sourceId:"fixture",sourceVersion:"one",nativeCrs:"EPSG:3763",resolutionMetres:.5,verticalDatum:"Cascais height datum",license:"CC BY 4.0",attribution:"DGT",analysisAllowed:true,
  assets:[{fileName:"tile.tif",sha256:contentHash("raster"),byteSize:6,metricBounds:[0,0,512,512]}]};
const terrain={source,cell:{bounds:[0,0,512,512],haloMetres:256},sourceManifestSha256:"a".repeat(64)};
it('dispatches display overviews without running a retired image scanner or reading a TIFF',async()=>{
  const {config}=await setup(),hash='a'.repeat(64);
  const payload={derivation:'PUBLISHED_RGB_OVERVIEW_V1',publicationRevision:'3',sourceSha256:'b'.repeat(64),
    input:{key:`discovery/artifacts/sha256/aa/${hash}`,sha256:hash,byteSize:256,mediaType:'application/vnd.pmtiles'},minimumSourceZoom:13,maximumSourceZoom:19};
  const issued=work('PUBLISH_IMAGERY_OVERVIEW',payload),published:unknown[]=[],failures:unknown[]=[];
  const runner=vi.fn(async(script:string,args:string[])=>{
    expect(script).toBe('publish-imagery-overviews.py');
    const input=JSON.parse(await readFile(args[args.indexOf('--input')+1]!,'utf8'));expect(input).toEqual(payload);
    await writeFile(args[args.indexOf('--output')+1]!,JSON.stringify({schemaVersion:1,contract:'topomare.rockdev.imagery-overview.v1',status:'COMPLETED',
      input,display:{...payload.input,key:`discovery/artifacts/sha256/cc/${'c'.repeat(64)}`,sha256:'c'.repeat(64)},
      minimumZoom:0,maximumZoom:12,tileCount:13,imageDigest:config.imageDigest,resources:{cpuThreads:1,wallSeconds:1,peakRssMiB:20}}));
  });
  expect(await new DiscoveryWorker(config,{fetch:api([issued],published,failures),runNative:runner}).runOnce()).toBe(true);
  expect(runner).toHaveBeenCalledTimes(1);expect(failures).toEqual([]);
  expect(DiscoveryPublishSchema.parse(published[0]).receipt.contract).toBe('topomare.rockdev.imagery-overview.v1');
});
async function installInput(root:string) {
  const directory=join(root,"discovery","sources",terrain.sourceManifestSha256);await mkdir(directory,{recursive:true});await writeFile(join(directory,"tile.tif"),"raster");
}
function api(claims:DiscoveryWork[],published:unknown[],failures:unknown[]) {
  return vi.fn<typeof fetch>(async(input,init)=>{
    const action=String(input).split("/").at(-1);const body=JSON.parse(String(init?.body));
    if(action==="claim"){const claim=claims.shift();return claim?Response.json(claim):new Response(null,{status:204});}
    if(action==="publish"){published.push(DiscoveryPublishSchema.parse(body));return Response.json({recorded:true});}
    if(action==="failed"){failures.push(body);return Response.json({recorded:true});}
    if(action==="heartbeat")return Response.json({active:true});
    if(action==='temporary-artifact-work')return Response.json({objects:[]});
    if(action==='retention-work')return Response.json({jobs:[]});
    return Response.json({recorded:true});
  });
}
async function native(script:string,args:string[]) {
  const argument=(key:string)=>args[args.indexOf(key)+1]!;
  if(script==="prepare-national-detector-cell.py") {
    const request=JSON.parse(await readFile(argument("--work"),"utf8"));const directory=argument("--output-root");
    await writeFile(join(directory,"analysis.tif"),"prepared-raster");
    await writeFile(join(directory,"preparation.json"),JSON.stringify({analysisPath:join(directory,"analysis.tif"),sourceId:request.source.sourceId,sourceSha256:request.sourceManifestSha256,crs:request.source.nativeCrs,coreBounds:request.cell.bounds}));return;
  }
  if(script==="discover-terrain.py") {
    const request=JSON.parse(await readFile(argument("--input"),"utf8"));
    await writeFile(argument("--output"),JSON.stringify({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:"LIDAR",engine:"GEOMETRY",
      sourceEvidence:{sourceId:request.sourceId,sourceSha256:request.sourceSha256,crs:"EPSG:3763",resolutionMetres:.5,metricBounds:[-256,-256,768,768]},candidates:[],statistics:{windows:1}}));return;
  }
  if(script==='measure-discovery-cell.py'){
    const request=JSON.parse(await readFile(argument('--input'),'utf8'));
    await writeFile(argument('--output'),JSON.stringify({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-measurement.v1',
      sourceId:request.sourceId,sourceSha256:request.sourceSha256,rasterSha256:request.raster.sha256,
      crs:request.crs,resolutionMetres:request.resolutionMetres,coreBounds:request.coreBounds,
      validCorePixels:1024**2,totalCorePixels:1024**2}));return;
  }
  throw new Error(`unexpected native script: ${script}`);
}

describe("current discovery worker",()=>{
  it.each([false,true])('refuses imagery scan work before native processing (mixed=%s)',async mixed=>{
    const {config}=await setup(),runner=vi.fn();
    const retired=work('SCAN',{imagery:terrain,...(mixed?{terrain}:{}),configuration:{}});
    await expect(new DiscoveryWorker(config,{fetch:api([retired],[],[]),runNative:runner}).runOnce()).rejects.toThrow('Image scanner is retired');
    expect(runner).not.toHaveBeenCalled();
  });

  it('reports source preparation and detection stages bound to its current lease',async()=>{
    const {root,config}=await setup();await installInput(root);const claim=work('SCAN',{terrain,configuration:{}});
    const fetcher=api([claim],[],[]),worker=new DiscoveryWorker(config,{fetch:fetcher,runNative:native});
    await expect(worker.runOnce()).resolves.toBe(true);
    const reports=fetcher.mock.calls.filter(([url])=>String(url).endsWith('/heartbeat')).map(([,init])=>JSON.parse(String(init?.body)));
    expect(reports.map(r=>r.progress.stage)).toEqual(['STARTING','PREPARING_LIDAR','GEOMETRY','REVIEW_SCENES','SAVING_RESULTS']);
    expect(reports.at(-1)).toEqual({jobId:claim.jobId,leaseId:claim.leaseId,progress:{stage:'SAVING_RESULTS',completedSteps:3,totalSteps:4}});
  });
  it("publishes terminal source-bound no-data evidence without prediction or failure retries",async()=>{
    const {root,config}=await setup();await installInput(root);const claim=work("SCAN",{terrain,configuration:{}});
    const published:unknown[]=[],failures:unknown[]=[];
    const runner=vi.fn(async(script:string,args:string[])=>{
      expect(script).toBe("prepare-national-detector-cell.py");
      await writeFile(join(args[args.indexOf("--output-root")+1]!,"preparation.json"),JSON.stringify({schemaVersion:1,
        contract:"topomare.rockdev.discovery-empty-cell.v1",modality:"LIDAR",sourceId:source.sourceId,
        sourceSha256:terrain.sourceManifestSha256,crs:source.nativeCrs,resolutionMetres:.5,
        coreBounds:terrain.cell.bounds,sourceSha256s:[source.assets[0]!.sha256],validCorePixels:0}));
    });
    await expect(new DiscoveryWorker(config,{fetch:api([claim],published,failures),runNative:runner}).runOnce()).resolves.toBe(true);
    expect(runner).toHaveBeenCalledTimes(1);expect(failures).toEqual([]);
    expect(DiscoveryPublishSchema.parse(published[0]).receipt).toMatchObject({status:"NO_DATA",runs:[],noData:[{evidence:{validCorePixels:0}}]});
  });
  it("accepts image-owned virtualenv executables and refuses retired configuration",async()=>{
    const {root}=await setup();const executable=join(root,"python-real"),python=join(root,"python"),token=join(root,"token");
    await writeFile(executable,"image executable");await symlink(executable,python);await writeFile(token,"x".repeat(32),{mode:0o600});
    const environment={ROCKDEV_DISCOVERY_DATA_ROOT:root,ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE:python,ROCKDEV_DISCOVERY_NATIVE_DIRECTORY:root,
      ROCKDEV_DISCOVERY_MODELS_ROOT:root,ROCKDEV_DISCOVERY_API_ORIGIN:"http://api:3300",ROCKDEV_DISCOVERY_IMAGE_DIGEST:`sha256:${"f".repeat(64)}`,ROCKDEV_DISCOVERY_TOKEN_FILE:token};
    await expect(loadConfig(environment)).resolves.toMatchObject({pythonExecutable:python});
    await expect(loadConfig({...environment,ROCKDEV_TERRAIN_DETECTOR_ENABLED:"true"})).rejects.toThrow("retired detector configuration");
  });
  it("checks completed scratch retention when no processing work is eligible",async()=>{
    const {config}=await setup();const fetcher=api([],[],[]);const worker=new DiscoveryWorker(config,{fetch:fetcher});
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(fetcher.mock.calls.map(([url])=>String(url))).toEqual(["http://api:3300/internal/v6/rockdev/discovery/claim","http://api:3300/internal/v6/rockdev/discovery/retention-work","http://api:3300/internal/v6/rockdev/discovery/temporary-artifact-work"]);
  });
  it("keeps a foreground quantum on member work and skips automatic retention",async()=>{
    const {config}=await setup();const fetcher=api([],[],[]);
    const worker=new DiscoveryWorker({...config,workClass:"foreground"},{fetch:fetcher});
    await expect(worker.runOnce()).resolves.toBe(false);
    expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).toEqual({serviceClass:"foreground"});
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it('evaluates rules in bounded batches and reports actual completed cells',async()=>{
    const {config}=await setup(),claim=work('REFRESH_PRIORITIES',{revision:3});
    const published:unknown[]=[],failures:unknown[]=[],base=api([claim],published,failures),progress:unknown[]=[];
    let batches=0;
    const fetcher:typeof fetch=async(url,init)=>{
      const action=String(url).split('/').at(-1);
      if(action==='priority-refresh'){batches++;const evaluated=batches===1?512:800;return Response.json({revision:3,total:800,evaluated,complete:batches===2,progress:{stage:'PRIORITY_RULES',completedSteps:evaluated,totalSteps:800}});}
      if(action==='heartbeat')progress.push(JSON.parse(String(init?.body)).progress);
      return base(url,init);
    };
    const native=vi.fn();await expect(new DiscoveryWorker(config,{fetch:fetcher,runNative:native}).runOnce()).resolves.toBe(true);
    expect(native).not.toHaveBeenCalled();expect(failures).toEqual([]);expect(batches).toBe(2);
    expect(progress).toContainEqual({stage:'PRIORITY_RULES',completedSteps:512,totalSteps:800});
    expect(DiscoveryPublishSchema.parse(published[0]).receipt).toMatchObject({status:'COMPLETED',revision:3,evaluated:800,total:800});
  });
  it("binds a scan receipt to its immutable work and reuses completed stages on replay",async()=>{
    const {root,config}=await setup();await installInput(root);const first=work("SCAN",{terrain,configuration:{}});
    const second={...first,leaseId:randomUUID()};const published:unknown[]=[],failures:unknown[]=[];const fetcher=api([first,second],published,failures);
    const runner=vi.fn(native);const worker=new DiscoveryWorker(config,{fetch:fetcher,runNative:runner});
    await expect(worker.runOnce()).resolves.toBe(true);await expect(worker.runOnce()).resolves.toBe(true);
    expect(runner.mock.calls.map(([name])=>name)).toEqual(["prepare-national-detector-cell.py","discover-terrain.py","measure-discovery-cell.py"]);
    expect(published).toHaveLength(2);expect(failures).toEqual([]);
    const receipt=DiscoveryPublishSchema.parse(published[0]);expect(receipt.workSha256).toBe(first.workSha256);expect(receipt.receipt.status).toBe("COMPLETED");
  });
  it("passes the issued boulder height cap to native geometry without leaking model-only configuration",async()=>{
    const {root,config}=await setup();await installInput(root);
    const claim=work("SCAN",{terrain,configuration:{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5,maximumLowCliffHeightMetres:5,policyVersion:"discovery-v5.6",visualWindowPixels:256}});
    const requests:Record<string,unknown>[]=[],published:unknown[]=[],failures:unknown[]=[];
    const runner=async(script:string,args:string[])=>{
      if(script==="discover-terrain.py")requests.push(JSON.parse(await readFile(args[args.indexOf("--input")+1]!,"utf8")));
      return native(script,args);
    };
    await expect(new DiscoveryWorker(config,{fetch:api([claim],published,failures),runNative:runner}).runOnce()).resolves.toBe(true);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.configuration).toEqual({minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:5,maximumAttachedBoulderHeightMetres:5});
    expect(DiscoveryPublishSchema.parse(published[0]).workSha256).toBe(claim.workSha256);
    expect(failures).toEqual([]);
  });
  it("starts a fresh local job workspace after the executing image changes",async()=>{
    const {root,config}=await setup();await installInput(root);const claim=work("SCAN",{terrain,configuration:{}});
    const published:unknown[]=[],runner=vi.fn(native);
    await new DiscoveryWorker(config,{fetch:api([claim],published,[]),runNative:runner}).runOnce();
    const current={...config,imageDigest:`sha256:${"e".repeat(64)}`};
    await new DiscoveryWorker(current,{fetch:api([{...claim,leaseId:randomUUID()}],published,[]),runNative:runner}).runOnce();
    expect(runner.mock.calls.map(([name])=>name)).toEqual(["prepare-national-detector-cell.py","discover-terrain.py","measure-discovery-cell.py","prepare-national-detector-cell.py","discover-terrain.py","measure-discovery-cell.py"]);
    expect(DiscoveryPublishSchema.parse(published[1]).receipt.imageDigest).toBe(current.imageDigest);
  });
  it("rejects a retained checkpoint produced by another worker image",async()=>{
    const {root,config}=await setup();await installInput(root);const claim=work("SCAN",{terrain,configuration:{}}),published:unknown[]=[];
    await new DiscoveryWorker(config,{fetch:api([claim],published,[]),runNative:native}).runOnce();
    const receipt=DiscoveryPublishSchema.parse(published[0]).receipt;
    if(!("checkpoint" in receipt)||!receipt.checkpoint)throw new Error("fixture checkpoint missing");
    const runner=vi.fn(native),failures:unknown[]=[];
    const current=new DiscoveryWorker({...config,imageDigest:`sha256:${"e".repeat(64)}`},{fetch:api([{...claim,leaseId:randomUUID(),checkpoint:receipt.checkpoint}],[],failures),runNative:runner});
    await expect(current.runOnce()).rejects.toThrow("worker image");expect(runner).not.toHaveBeenCalled();expect(failures).toHaveLength(1);
  });
  it("refuses a changed source before executing native processing",async()=>{
    const {root,config}=await setup();await installInput(root);await writeFile(join(root,"discovery","sources",terrain.sourceManifestSha256,"tile.tif"),"changed");
    const published:unknown[]=[],failures:unknown[]=[];const runner=vi.fn(native);
    const worker=new DiscoveryWorker(config,{fetch:api([work("SCAN",{terrain,configuration:{}})],published,failures),runNative:runner});
    await expect(worker.runOnce()).rejects.toThrow("source asset differs");expect(runner).not.toHaveBeenCalled();expect(published).toEqual([]);expect(failures).toHaveLength(1);
  });
  it("does not accept work whose content changed after freezing",async()=>{
    const {config}=await setup();const claim=work("SCAN",{terrain,configuration:{}});if(claim.kind!=="SCAN")throw new Error("fixture");claim.payload.configuration.minimumBoulderHeightMetres=3;
    const runner=vi.fn(native);const worker=new DiscoveryWorker(config,{fetch:api([claim],[],[]),runNative:runner});
    await expect(worker.runOnce()).rejects.toThrow("claimed work checksum mismatch");expect(runner).not.toHaveBeenCalled();
  });
  it("rejects path traversal and intermediate symlinks",async()=>{
    const {root}=await setup();await symlink(tmpdir(),join(root,"escape"));
    await expect(managedPath(root,"../outside")).rejects.toThrow();await expect(managedPath(root,"escape/file")).rejects.toThrow("symlinks");
  });
  it('recovers a lost acknowledgement after temporary raster removal',async()=>{
    const {root,config}=await setup(),bytes='temporary-cell',hash=contentHash(bytes),key=`discovery/artifacts/sha256/${hash.slice(0,2)}/${hash}`;
    await mkdir(join(root,key,'..'),{recursive:true});await writeFile(join(root,key),bytes);
    const artifact={key,sha256:hash,byteSize:bytes.length,mediaType:'image/tiff'},id=randomUUID(),receipts:unknown[]=[];
    let acknowledgements=0;
    const fetcher:typeof fetch=async(url,init)=>{
      const action=String(url).split('/').at(-1),body=JSON.parse(String(init?.body));
      if(action==='temporary-artifact-work')return Response.json({objects:[{artifact,jobId:randomUUID()}]});
      if(action==='temporary-artifact-authorize')return Response.json({operationId:id});
      if(action==='temporary-artifact-removed'){receipts.push(body);if(++acknowledgements===1)throw Error('Acknowledgement lost');return Response.json({recorded:true});}
      throw Error('Unexpected retention action');
    };
    const worker=new DiscoveryWorker(config,{fetch:fetcher});
    await expect(worker.cleanupTemporaryArtifacts()).rejects.toThrow('Acknowledgement lost');
    await expect(readFile(join(root,key))).rejects.toMatchObject({code:'ENOENT'});
    await expect(worker.cleanupTemporaryArtifacts()).resolves.toBe(1);
    expect(receipts).toEqual([{operationId:id,artifact,missing:false},{operationId:id,artifact,missing:true}]);
  });
  it("rejects private source-download addresses",()=>{
    for(const address of ["127.0.0.1","10.0.1.1","169.254.169.254","192.168.1.1","172.20.1.1","::1"])expect(publicAddress(address)).toBe(false);
    expect(publicAddress("8.8.8.8")).toBe(true);
  });
});
