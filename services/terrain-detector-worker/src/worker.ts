import {PipelineIoGate} from '@topomare/rockdev-contracts/pipeline-io';
import {attachedBoulderConfiguration,readRetainedDiscoveryRun} from '@topomare/rockdev-contracts';
import { DiscoveryWorkerProgressSchema,DiscoveryPriorityBatchSchema,DiscoveryPointMeasurementSchema,DiscoveryScanMeasurementSchema,ImageryOverviewReceiptSchema } from "@topomare/rockdev-contracts";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open,mkdir,rename,rm,lstat,link,copyFile,statfs,readFile,chmod } from "node:fs/promises";
import { join,resolve,dirname,sep } from "node:path";
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import {canonicalJson,DiscoveryArtifactKeySchema,DiscoveryArtifactSchema,DiscoveryWorkSchema,
  DiscoveryPriorityReceiptSchema,DiscoveryScanReceiptSchema,DiscoveryEmptyCellSchema,DiscoveryNativeRunSchema,DiscoveryTrainingReceiptSchema,DiscoveryEvaluationReceiptSchema,DiscoverySourceReceiptSchema,
  type DiscoveryArtifact,type DiscoveryNativeRun,type DiscoveryWork,type DiscoveryWorkerProgress} from "@topomare/rockdev-contracts";
import type { DiscoveryWorkerConfig } from "./config.js";
import { nativeEnvironment } from "./native-environment.js";
import {verifyRawFile, type VerifiedRawFile} from '@topomare/rockdev-contracts/native-file';
import {cleanScratch} from './storage-retention.js';
import {z} from 'zod';

const PointFailure=z.object({status:z.literal('FAILED'),code:z.enum(['POINT_CLOUD_SOURCE_REQUIRED','WATER_SNAPSHOT_REQUIRED','POINT_DENSITY_BOUND','POINT_DECODE_TIME_BOUND','POINT_CACHE_CAPACITY','POINT_COVERAGE_BOUND'])}).strict();
class PointPolicyFailure extends Error {constructor(readonly code:z.infer<typeof PointFailure>['code']){super(code);}}

const MiB=1024**2;
const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
type ScanPayload=Extract<DiscoveryWork,{kind:"SCAN"}>["payload"];
type Preparation=NonNullable<ScanPayload["terrain"]>;
type ArtifactMetadata=Record<string,unknown>&{analysisPath:string;sourceId:string;sourceSha256:string;crs:string;coreBounds:number[]};
type Prepared={artifact:DiscoveryArtifact;metadata:ArtifactMetadata;noData?:ReturnType<typeof DiscoveryEmptyCellSchema.parse>};
interface ScanState {workSha256:string;imageDigest:string;prepared:Partial<Record<"terrain",Prepared>>;runs:Partial<Record<"geometry"|"lidar",DiscoveryArtifact>>;artifacts:DiscoveryArtifact[];scenes?:unknown[];scenesComplete?:boolean;measurements?:unknown[];nativeCheckpoints:Partial<Record<"lidar",DiscoveryArtifact>>}

export async function readBounded(path:string,maximum:number):Promise<Buffer> {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const info=await handle.stat();if(!info.isFile()||info.size>maximum)throw new Error("worker input exceeds its regular-file bound");return await handle.readFile();}
  finally {await handle.close();}
}
export async function managedPath(root:string,key:string):Promise<string> {
  DiscoveryArtifactKeySchema.parse(key);const path=resolve(root,key),prefix=resolve(root)+sep;
  if(!path.startsWith(prefix))throw new Error("artifact escaped managed storage");
  let current=resolve(root);
  for(const part of key.split("/")) {current=join(current,part);
    try {if((await lstat(current)).isSymbolicLink())throw new Error("worker artifact symlinks are forbidden");}
    catch(error) {if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}}
  return path;
}
export async function fileDigest(path:string,maximum=2*1024**3) {
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const before=await handle.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw new Error("worker artifact exceeds its bound");
    const sha=createHash("sha256");for await(const chunk of handle.createReadStream({autoClose:false}))sha.update(chunk);
    const after=await handle.stat();if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw new Error("artifact changed while it was read");
    return {sha256:sha.digest("hex"),byteSize:before.size};
  } finally {await handle.close();}
}
async function atomicJson(path:string,value:unknown) {
  const bytes=Buffer.from(JSON.stringify(value));if(bytes.length>32*MiB)throw new Error("worker JSON exceeds its bound");
  await mkdir(dirname(path),{recursive:true,mode:0o700});const temporary=path+".partial";await rm(temporary,{force:true});
  const handle=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try {await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}await rename(temporary,path);
}
async function maybeJson(path:string):Promise<unknown|undefined> {
  try {return JSON.parse((await readBounded(path,32*MiB)).toString("utf8"));}
  catch(error) {if((error as NodeJS.ErrnoException).code==="ENOENT")return undefined;throw error;}
}
export function publicAddress(address:string):boolean {
  if(isIP(address)!==4)return false;const [a,b]=address.split(".").map(Number) as [number,number];
  return a!==0&&a!==10&&a!==127&&a<224&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&
    !(a===192&&(b===168||b===0||b===2))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51))&&!(a===203&&b===0);
}
async function download(urlText:string,path:string,expected:{sha256:string;byteSize:number},signal:AbortSignal) {
  const url=new URL(urlText);
  if(url.protocol!=="https:"||url.username||url.password||url.port||url.hash||!["cdd.dgterritorio.gov.pt","cartografia.dgterritorio.gov.pt","geoportal-irig.madeira.gov.pt","ambiente.azores.gov.pt"].includes(url.hostname))
    throw new Error("source download must use a reviewed official HTTPS host; acquire redirected storage assets through the acquisition worker");
  const addresses=await lookup(url.hostname,{all:true,family:4});
  if(!addresses.length||addresses.some(address=>!publicAddress(address.address)))throw new Error("source host resolved to a non-public address");
  const chosen=addresses[0]!;
  const response=await new Promise<import("node:http").IncomingMessage>((accept,reject)=>{
    const request=httpsRequest(url,{method:"GET",signal,timeout:60_000,lookup:(_host,options,callback)=>{if(options.all)callback(null,[chosen]);else callback(null,chosen.address,chosen.family);}},accept);
    request.once("error",reject);request.once("timeout",()=>request.destroy(new Error("source download timed out")));request.end();
  });
  if(response.statusCode!==200){response.destroy();throw new Error("source download did not return a direct immutable artifact");}
  await mkdir(dirname(path),{recursive:true,mode:0o700});const temporary=path+".partial";await rm(temporary,{force:true});
  const output=await open(temporary,constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW|constants.O_WRONLY,0o600);const sha=createHash("sha256");let size=0;
  try {for await(const chunk of response) {size+=chunk.length;if(size>expected.byteSize)throw new Error("source download exceeded declared size");sha.update(chunk);await output.writeFile(chunk);}
    if(size!==expected.byteSize||sha.digest("hex")!==expected.sha256)throw new Error("download differs from immutable source evidence");await output.sync();
  } catch(error){response.destroy();await rm(temporary,{force:true});throw error;}finally{await output.close();}
  await rename(temporary,path);
}

export interface DiscoveryWorkerDependencies {fetch?:typeof globalThis.fetch;runNative?:(script:string,args:string[],signal:AbortSignal)=>Promise<void>}
export class DiscoveryWorker {
  private readonly fetcher:typeof globalThis.fetch;
  private peakNodeRssMiB=0;
  private peakNativeRssMiB=0;
  private stopping=false;
  private activeController:AbortController|undefined;
  private readonly ioGate=new PipelineIoGate();
  waitingForResources=false;
  private readonly admissionStarted=performance.now();
  private nativeProgressPath:string|undefined;
  private activity:DiscoveryWorkerProgress={stage:'STARTING',completedSteps:0,totalSteps:2};
  private reportActivity:(()=>Promise<void>)|undefined;
  private async stage(stage:DiscoveryWorkerProgress['stage'],completedSteps=this.activity.completedSteps,totalSteps=this.activity.totalSteps) {
    this.activity={stage,completedSteps,totalSteps};await this.reportActivity?.();
  }
  constructor(private readonly config:DiscoveryWorkerConfig,private readonly dependencies:DiscoveryWorkerDependencies={}) {this.fetcher=dependencies.fetch??globalThis.fetch;}
  requestStop():void {this.stopping=true;this.activeController?.abort();}
  cleanupScratch(jobId?:string) {return cleanScratch(this.config.dataRoot,(action,body)=>this.api(action,body),jobId);}
  async cleanupTemporaryArtifacts(){
    const work=(await this.api('temporary-artifact-work',{})) as {objects:{artifact:DiscoveryArtifact;jobId:string}[]};
    for(const {artifact:raw} of work.objects){
      const artifact=DiscoveryArtifactSchema.parse(raw),path=await managedPath(this.config.dataRoot,artifact.key);
      if(!/^discovery\/artifacts\/sha256\/[a-f0-9]{2}\/[a-f0-9]{64}$/u.test(artifact.key))throw Error('Temporary artifact escaped owned storage');
      const before=await lstat(path).catch(e=>{if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;return undefined;});
      if(before){if(!before.isFile()||before.isSymbolicLink()||before.uid!==process.geteuid?.())throw Error('Unsafe temporary artifact');
        const identity=await fileDigest(path);if(identity.sha256!==artifact.sha256||identity.byteSize!==artifact.byteSize)throw Error('Temporary artifact checksum changed');}
      const authorization=await this.api('temporary-artifact-authorize',{artifact}) as {operationId:string};
      if(before){const current=await lstat(path);if(current.ino!==before.ino||current.dev!==before.dev||current.size!==before.size||current.mtimeMs!==before.mtimeMs)throw Error('Temporary artifact changed after authorization');await rm(path);}
      await this.api('temporary-artifact-removed',{operationId:authorization.operationId,artifact,missing:!before});
    }return work.objects.length;
  }
  private async api(action:string,body:unknown):Promise<unknown|undefined> {
    const response=await this.fetcher(`${this.config.apiOrigin}/internal/v6/rockdev/discovery/${action}`,{method:"POST",headers:{authorization:`Bearer ${this.config.importToken}`,"content-type":"application/json"},body:JSON.stringify(body),redirect:"error",signal:AbortSignal.timeout(120_000)});
    if(response.status===204)return undefined;
    if(!response.ok){
      // Only a bounded, allowlisted error code leaves the authenticated response.
      let code='';const reader=response.body?.getReader();
      try{const chunks:Uint8Array[]=[];let size=0;if(reader)while(true){const r=await reader.read();if(r.done)break;size+=r.value.length;if(size>8192)break;chunks.push(r.value);}
        if(size<=8192){const value=JSON.parse(Buffer.concat(chunks).toString('utf8'));const candidate=value.code??value.error;
          if(typeof candidate==='string'&&/^[a-z][a-z0-9_]{0,95}$/u.test(candidate))code=` ${candidate}`;}
      }catch{}finally{await reader?.cancel().catch(()=>undefined);reader?.releaseLock();}
      throw new Error(`discovery API ${action} failed (${response.status})${code}`);
    }
    if(!response.body)throw new Error("discovery API omitted response body");
    const reader=response.body.getReader();const chunks:Uint8Array[]=[];let size=0;
    try {while(true){const result=await reader.read();if(result.done)break;size+=result.value.length;if(size>32*MiB){await reader.cancel();throw new Error("discovery API response exceeds its bound");}chunks.push(result.value);}}
    finally {reader.releaseLock();}return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  private async native(script:string,args:string[],signal:AbortSignal):Promise<void> {
    if(this.dependencies.runNative){await this.dependencies.runNative(script,args,signal);return;}
    await new Promise<void>((accept,reject)=>{
      const child=spawn(this.config.pythonExecutable,[join(this.config.nativeDirectory,script),...args],{shell:false,stdio:["ignore","ignore","inherit"],env:nativeEnvironment()});
      let hardStop:NodeJS.Timeout|undefined;
      const stop=()=>{child.kill("SIGTERM");hardStop??=setTimeout(()=>child.kill("SIGKILL"),30_000);};
      const timer=setTimeout(stop,20*60_000);
      signal.addEventListener("abort",stop,{once:true});if(signal.aborted)stop();
      const cleanup=()=>{clearTimeout(timer);if(hardStop)clearTimeout(hardStop);signal.removeEventListener("abort",stop);};
      child.once("error",error=>{cleanup();reject(error);});child.once("exit",code=>{cleanup();code===0?accept():reject(new Error(`native discovery stage failed: ${script}`));});
    });
  }
  private async artifactPath(artifact:DiscoveryArtifact) {
    const parsed=DiscoveryArtifactSchema.parse(artifact),path=await managedPath(this.config.dataRoot,parsed.key),actual=await fileDigest(path);
    if(actual.sha256!==parsed.sha256||actual.byteSize!==parsed.byteSize)throw new Error("retained artifact differs from its checksum");return path;
  }
  private async retain(path:string,mediaType="application/json"):Promise<DiscoveryArtifact> {
    const identity=await fileDigest(path),key=`discovery/artifacts/sha256/${identity.sha256.slice(0,2)}/${identity.sha256}`;
    const destination=await managedPath(this.config.dataRoot,key),discovery=await managedPath(this.config.dataRoot,"discovery");
    await mkdir(discovery,{recursive:true,mode:0o710});await chmod(discovery,0o710);
    for(const relative of ["discovery/artifacts","discovery/artifacts/sha256",`discovery/artifacts/sha256/${identity.sha256.slice(0,2)}`]) {
      const directory=await managedPath(this.config.dataRoot,relative);await mkdir(directory,{recursive:true,mode:0o750});await chmod(directory,0o750);
    }
    try {await link(path,destination);}catch(error){if((error as NodeJS.ErrnoException).code!=="EEXIST")throw error;const actual=await fileDigest(destination);if(actual.sha256!==identity.sha256)throw new Error("immutable artifact collision");}
    await chmod(destination,0o640);return {key,...identity,mediaType};
  }
  private async resources(started:number) {
    let peak=this.peakNodeRssMiB+this.peakNativeRssMiB;
    try {const group=(await readFile("/proc/self/cgroup","utf8")).split("\n").find(line=>line.startsWith("0::"))?.slice(3);
      if(group!==undefined){const directory=join("/sys/fs/cgroup",group),limit=Number((await readFile(join(directory,"memory.max"),"utf8")).trim());
        if(Number.isFinite(limit)&&limit>0&&limit<=1792*MiB){const bytes=Number((await readFile(join(directory,"memory.peak"),"utf8")).trim());if(Number.isFinite(bytes)&&bytes>0)peak=Math.max(peak,bytes/MiB);}}
    } catch {/* cgroup v1 or missing delegated counters uses conservative summed RSS. */}
    return {wallSeconds:(performance.now()-started)/1000,peakRssMiB:peak,cpuThreads:1 as const};
  }
  private async ensureInputs(preparation:Preparation,signal:AbortSignal,verifiedInputs?:VerifiedRawFile[]) {
    const sourceRoot=await managedPath(this.config.dataRoot,`discovery/sources/${preparation.sourceManifestSha256}`);
    await mkdir(sourceRoot,{recursive:true,mode:0o700});
    const [w,s,e,n]=preparation.cell.bounds,h=preparation.cell.haloMetres;
    const selected=preparation.source.assets.filter(asset=>asset.metricBounds[0]<e+h&&asset.metricBounds[2]>w-h&&asset.metricBounds[1]<n+h&&asset.metricBounds[3]>s-h);
    for(const asset of selected) {
      const path=asset.acquisitionObjectKey?await managedPath(this.config.acquisitionRoot,asset.acquisitionObjectKey):await managedPath(sourceRoot,asset.fileName);
      try {
        if (verifiedInputs) {
          const cache=join(this.config.dataRoot,'discovery','verified-raw');
          const checked=await verifyRawFile(path,asset,{recordDirectories:[join(this.config.acquisitionRoot,'verification'),cache],
            writeDirectory:cache,requireReadOnly:Boolean(asset.acquisitionObjectKey),shouldYield:()=>signal.aborted||!this.ioGate.allowed('bulk')});
          verifiedInputs.push(checked.record);
        } else {const actual=await fileDigest(path);if(actual.sha256!==asset.sha256||actual.byteSize!==asset.byteSize)throw new Error("source asset differs from manifest");}
      }
      catch(error) {
        if((error as NodeJS.ErrnoException).code==="ENOENT"&&asset.acquisitionObjectKey) {
          await this.api("raw-missing",{sourceManifestSha256:preparation.sourceManifestSha256,fileName:asset.fileName});
          throw new Error("native source reacquisition queued");
        }
        if((error as NodeJS.ErrnoException).code!=="ENOENT"||!asset.downloadUrl)throw error;
        const disk=await statfs(this.config.dataRoot);if(disk.bavail*disk.bsize-asset.byteSize<disk.blocks*disk.bsize*.25)throw new Error("geodata free-space reserve reached");
        await download(asset.downloadUrl,path,asset,signal);
      }
    }
    if(selected.some(asset=>asset.acquisitionObjectKey))await this.api("raw-touch",{sourceManifestSha256:preparation.sourceManifestSha256,fileNames:selected.map(asset=>asset.fileName)});
    if(preparation.source.access) {
      const asset=preparation.source.access,path=await managedPath(sourceRoot,asset.fileName),actual=await fileDigest(path);
      if(actual.sha256!==asset.sha256||actual.byteSize!==asset.byteSize)throw new Error("access artifact differs from source evidence");
    }
    return sourceRoot;
  }
  private async prepare(kind:"terrain",preparation:Preparation,directory:string,signal:AbortSignal):Promise<Prepared> {
    const sourceRoot=await this.ensureInputs(preparation,signal),workPath=join(directory,"preparation-work.json");await atomicJson(workPath,preparation);
    await this.native("prepare-national-detector-cell.py",["--work",workPath,"--source-root",sourceRoot,"--output-root",directory,"--acquisition-root",this.config.acquisitionRoot],signal);
    const metadata=await maybeJson(join(directory,"preparation.json")) as ArtifactMetadata;
    if(metadata?.sourceSha256!==preparation.sourceManifestSha256||metadata?.sourceId!==preparation.source.sourceId)throw new Error("prepared raster lost its source binding");
    if(metadata.contract==="topomare.rockdev.discovery-empty-cell.v1")return {
      artifact:await this.retain(join(directory,"preparation.json")),metadata,noData:DiscoveryEmptyCellSchema.parse(metadata)};
    const path=join(directory,"analysis.tif");
    return {artifact:await this.retain(path,"image/tiff"),metadata};
  }
  private async scan(work:Extract<DiscoveryWork,{kind:"SCAN"}>,directory:string,signal:AbortSignal,started:number) {
    if(work.payload.configuration.engine==='POINT_CLOUD_V1')return this.scanPointCloud(work,directory,signal,started);
    const statePath=join(directory,"scan-state.json");
    if(!(await maybeJson(statePath))&&work.checkpoint)await copyFile(await this.artifactPath(work.checkpoint),statePath,constants.COPYFILE_EXCL);
    const state:ScanState=(await maybeJson(statePath) as ScanState|undefined)??{workSha256:work.workSha256,imageDigest:this.config.imageDigest,prepared:{},runs:{},artifacts:[],nativeCheckpoints:{}};
    if(state.workSha256!==work.workSha256||state.imageDigest!==this.config.imageDigest)throw new Error("retained scan checkpoint belongs to different work or worker image");
    const totalSteps=2+(work.payload.terrain?2:0)+(work.payload.terrain&&work.payload.models?.lidar?1:0);
    const completedSteps=()=>Number(Boolean(state.scenesComplete))+
      (work.payload.terrain?Number(Boolean(state.prepared.terrain))+Number(Boolean(state.prepared.terrain?.noData||state.runs.geometry)):0)+
      (work.payload.terrain&&work.payload.models?.lidar?Number(Boolean(state.prepared.terrain?.noData||state.runs.lidar)):0);
    const stage=(name:DiscoveryWorkerProgress['stage'])=>this.stage(name,completedSteps(),totalSteps);
    const save=()=>atomicJson(statePath,state);
    for(const kind of ["terrain"] as const) {
      const preparation=work.payload[kind];if(!preparation||state.prepared[kind])continue;
      await stage('PREPARING_LIDAR');
      const path=join(directory,kind);await mkdir(path,{recursive:true,mode:0o700});
      state.prepared[kind]=await this.prepare(kind,preparation,path,signal);state.artifacts.push(state.prepared[kind]!.artifact);await save();
      if((performance.now()-started)/1000>900)break;
    }
    const terrain=state.prepared.terrain;
    if(terrain&&!terrain.noData&&!state.runs.geometry&&(performance.now()-started)/1000<900) {
      await stage('GEOMETRY');
      const allowed=new Set(["windowMetres","haloMetres","minimumBoulderHeightMetres","maximumBoulderHeightMetres","maximumBoulderAreaSquareMetres","minimumFaceSlopeDegrees","minimumAttachedBoulderHeightMetres","maximumAttachedBoulderHeightMetres","minimumRockfallSourceHeightExclusiveMetres","baseAlongMetres","baseOutwardMetres","baseMaximumMeanSlopeDegrees","baseMaximumP90SlopeDegrees","baseMaximumStepMetres","maximumCandidates"]);
      const input=join(directory,"geometric-request.json"),output=join(directory,"geometry.json");
      await atomicJson(input,{schemaVersion:1,contract:"topomare.rockdev.discovery-native-request.v1",analysisPath:await this.artifactPath(terrain.artifact),sourceId:terrain.metadata.sourceId,sourceSha256:terrain.metadata.sourceSha256,coreBounds:terrain.metadata.coreBounds,
        configuration:{...Object.fromEntries(Object.entries(work.payload.configuration).filter(([key])=>allowed.has(key))),...attachedBoulderConfiguration(work.payload.configuration)}});
      await this.native("discover-terrain.py",["--input",input,"--output",output],signal);
      DiscoveryNativeRunSchema.parse(await maybeJson(output));state.runs.geometry=await this.retain(output);await save();
    }
    for(const kind of ["lidar"] as const) {
      const prepared=state.prepared.terrain,model=work.payload.models?.[kind];
      if(!prepared||prepared.noData||state.runs[kind]||(kind==="lidar"&&!model))continue;
      const remaining=1100-(performance.now()-started)/1000;if(remaining<30)break;
      await stage('LIDAR_MODEL');
      const path=join(directory,kind);await mkdir(path,{recursive:true,mode:0o700});
      if(state.nativeCheckpoints[kind]&&!(await maybeJson(join(path,"scan.json"))))await copyFile(await this.artifactPath(state.nativeCheckpoints[kind]!),join(path,"scan.json"),constants.COPYFILE_EXCL);
      const input=join(path,"request.json"),output=join(path,"result.json");
      // The native checkpoint identity excludes the remaining per-lease time budget.
      await atomicJson(input,{modality:"LIDAR",analysisPath:await this.artifactPath(prepared.artifact),sourceId:prepared.metadata.sourceId,sourceSha256:prepared.metadata.sourceSha256,coreBounds:prepared.metadata.coreBounds,configuration:work.payload.configuration,...(model?{model}:{}),maxSeconds:Math.floor(Math.min(840,remaining))});
      await this.native("discovery-ml.py",["scan","--input",input,"--output",output,"--root",this.config.dataRoot,"--models-root",this.config.modelsRoot,"--image-digest",this.config.imageDigest],signal);
      const result=await maybeJson(output) as {status:string;checkpoint:DiscoveryArtifact;run:DiscoveryNativeRun;resources:{peakRssMiB:number}};
      this.peakNativeRssMiB=Math.max(this.peakNativeRssMiB,result.resources.peakRssMiB);
      state.nativeCheckpoints[kind]=DiscoveryArtifactSchema.parse(result.checkpoint);
      if(result.status==="COMPLETED") {const runPath=join(path,"run.json");await atomicJson(runPath,DiscoveryNativeRunSchema.parse(result.run));state.runs[kind]=await this.retain(runPath);}
      await save();if(result.status!=="COMPLETED")break;
    }
    let complete=(!work.payload.terrain||Boolean(terrain?.noData)||Boolean(state.runs.geometry))&&(!work.payload.terrain||Boolean(terrain?.noData)||!work.payload.models?.lidar||Boolean(state.runs.lidar));
    if(!state.scenesComplete&&complete) {
      await stage('REVIEW_SCENES');
      state.scenes=[];
      for(const [kind,prepared] of Object.entries(state.prepared)) {
        if(!prepared||prepared.noData)continue;
        const regularGrid=work.payload.configuration.preserveScenes===true,candidates:DiscoveryNativeRun["candidates"]=[];
        if(!regularGrid)for(const artifact of Object.values(state.runs)) {
          if(!artifact)continue;const run=readRetainedDiscoveryRun(await maybeJson(await this.artifactPath(artifact)));
          if(run.sourceEvidence.sourceSha256===prepared.metadata.sourceSha256&&run.sourceEvidence.sourceId===prepared.metadata.sourceId)
            candidates.push(...run.candidates.filter(candidate=>candidate.kind!=="CLIFF_TO_APRON"));
        }
        if(!regularGrid&&!candidates.length)continue;
        const input=join(directory,`${kind}-scenes-request.json`),output=join(directory,`${kind}-scenes.json`);
        await atomicJson(input,{sourceId:prepared.metadata.sourceId,sourceSha256:prepared.metadata.sourceSha256,analysisPath:await this.artifactPath(prepared.artifact),raster:prepared.artifact,modality:"LIDAR",coreBounds:prepared.metadata.coreBounds,
          regularGrid,maximumScenes:regularGrid?64:16,candidateLocations:candidates.sort((a,b)=>b.score-a.score).slice(0,2000).map(candidate=>candidate.location.coordinates)});
        await this.native("prepare-discovery-scenes.py",["--input",input,"--output",output,"--root",this.config.dataRoot],signal);
        const result=await maybeJson(output) as {scenes:unknown[];artifacts:DiscoveryArtifact[]};state.scenes.push(...result.scenes);state.artifacts.push(...result.artifacts);
      }
      state.scenesComplete=true;await save();
    }
    complete=complete&&Boolean(state.scenesComplete);
    const runs=[];for(const artifact of Object.values(state.runs))if(artifact)runs.push(readRetainedDiscoveryRun(await maybeJson(await this.artifactPath(artifact))));
    if(complete&&!state.measurements&&terrain&&!terrain.noData){
      const input=join(directory,'measurement-request.json'),output=join(directory,'measurement.json');
      await atomicJson(input,{sourceId:terrain.metadata.sourceId,sourceSha256:terrain.metadata.sourceSha256,
        raster:terrain.artifact,coreBounds:work.payload.terrain!.cell.bounds,crs:work.payload.terrain!.source.nativeCrs,
        resolutionMetres:work.payload.terrain!.source.resolutionMetres});
      await this.native('measure-discovery-cell.py',['--input',input,'--output',output,'--root',this.config.dataRoot],signal);
      const evidence=DiscoveryScanMeasurementSchema.parse(await maybeJson(output)),artifact=await this.retain(output);
      state.measurements=[{evidence,artifact}];state.artifacts.push(artifact);await save();
    }
    const checkpoint=await this.retain(statePath);
    await stage('SAVING_RESULTS');
    const noData=Object.values(state.prepared).flatMap(p=>p?.noData?[{evidence:p.noData,artifact:p.artifact}]:[]);
    return DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-scan-receipt.v1",status:complete?(runs.length?"COMPLETED":"NO_DATA"):"CHECKPOINT",checkpoint,runs,artifacts:state.artifacts,...(noData.length?{noData}:{}),...(state.scenes?{scenes:state.scenes}:{}),...(state.measurements?{measurements:state.measurements}:{}),imageDigest:this.config.imageDigest,resources:await this.resources(started)});
  }
  private async scanPointCloud(work:Extract<DiscoveryWork,{kind:'SCAN'}>,directory:string,signal:AbortSignal,started:number){
    const preparation=work.payload.terrain;
    if(preparation?.source.format!=='LAS_LAZ'||!preparation.source.pointCloud||preparation.scanPolicyMask?.version!=='mandatory-exclusion-v2'||work.payload.models?.lidar)
      throw Error('Point-cloud work requires raw LAZ and verified mandatory exclusions');
    await this.stage('READING_INPUTS',0,3);
    const verifiedInputs:VerifiedRawFile[]=[];
    const sourceRoot=await this.ensureInputs(preparation,signal,verifiedInputs),input=join(directory,'point-work.json'),output=join(directory,'point-result.json');
    const nativeDirectory=join(directory,'point-cloud'),checkpointPath=join(nativeDirectory,'checkpoint.json');
    await mkdir(nativeDirectory,{recursive:true,mode:0o700});
    if(work.checkpoint&&!(await maybeJson(checkpointPath)))await copyFile(await this.artifactPath(work.checkpoint),checkpointPath,constants.COPYFILE_EXCL);
    await atomicJson(input,{...work.payload,workerImageDigest:this.config.imageDigest,workSha256:work.workSha256,verifiedInputs});
    await this.stage('DECODING_POINTS',0,1);
    this.nativeProgressPath=join(nativeDirectory,'runtime-progress.json');
    try{
      const admitted=Number(process.env.TOPOMARE_WORK_QUANTUM_SECONDS??780);
      if(!Number.isInteger(admitted)||admitted<60||admitted>86400)throw Error('Invalid admitted worker quantum');
      await this.native('discover-point-cloud.py',['--input',input,'--output',output,'--source-root',sourceRoot,'--acquisition-root',this.config.acquisitionRoot,
        '--cache-root',join(this.config.dataRoot,'discovery','point-cache'),
        '--time-budget',String(Math.max(0,Math.floor(Math.min(admitted,780)-(performance.now()-this.admissionStarted)/1000)))],signal);
    }catch(error){
      const failure=PointFailure.safeParse(await maybeJson(output));
      if(failure.success)throw new PointPolicyFailure(failure.data.code);
      throw error;
    }
    this.nativeProgressPath=undefined;
    const result=await maybeJson(output) as {status:'COMPLETED'|'CHECKPOINT';resourceWait?:boolean;run:unknown;measurement:unknown;excerpts:{stableKey:string;path:string;originalPoints:number;retainedPoints:number;thinned:boolean}[];omitted:unknown[];resources:{peakRssMiB:number}};
    this.peakNativeRssMiB=Math.max(this.peakNativeRssMiB,result.resources.peakRssMiB);
    if(result.status==='CHECKPOINT'){
      this.waitingForResources=Boolean(result.resourceWait);
      if(this.waitingForResources)await this.stage('RESOURCE_WAIT');
      const checkpoint=await this.retain(checkpointPath);
      return DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'CHECKPOINT',
        checkpoint,runs:[],artifacts:[checkpoint],imageDigest:this.config.imageDigest,resources:await this.resources(started)});
    }
    const run=DiscoveryNativeRunSchema.parse(result.run),evidence=DiscoveryPointMeasurementSchema.parse(result.measurement);
    const artifacts:DiscoveryArtifact[]=[await this.retain(join(directory,'point-cloud','point-run.json'))];
    const artifact=await this.retain(join(directory,'point-cloud','point-measurement.json'));artifacts.push(artifact);
    const pointExcerpts=[];
    for(const excerpt of result.excerpts){
      const path=resolve(excerpt.path);
      if(dirname(path)!==join(directory,'point-cloud'))throw Error('Point excerpt escaped its job directory');
      const retained=await this.retain(path,'application/vnd.topomare.point-cloud+json+gzip');artifacts.push(retained);
      const {path:_path,...metadata}=excerpt;pointExcerpts.push({...metadata,artifact:retained});
    }
    await this.stage('SAVING_RESULTS',2,3);
    return DiscoveryScanReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.discovery-scan-receipt.v1',status:'COMPLETED',
      runs:[run],artifacts,pointMeasurement:{evidence,artifact},pointExcerpts,omittedPointExcerpts:result.omitted,
      imageDigest:this.config.imageDigest,resources:await this.resources(started)});
  }
  async runOnce():Promise<boolean> {
    this.waitingForResources=!this.ioGate.allowed('bulk');
    if(this.stopping||this.waitingForResources)return false;
    const claimed=await this.api("claim",{serviceClass:this.config.workClass,
      ...(this.config.workClass==='background'?{capabilities:['PUBLISHED_RGB_OVERVIEWS_V1']}:{} )});
    if(!claimed){
      if(this.config.workClass==='foreground')return false;
      const scratch=await this.cleanupScratch(),artifacts=await this.cleanupTemporaryArtifacts();return scratch.jobs+artifacts>0;
    }
    const work=DiscoveryWorkSchema.parse(claimed);
    if((work.kind==="SCAN"&&(!work.payload.terrain||work.payload.imagery||work.payload.models?.visual))||
      ((work.kind==="TRAIN"||work.kind==="EVALUATE")&&"snapshot" in work.payload&&work.payload.snapshot.modality!=="LIDAR")||
      (work.kind==="PUBLISH_MAP_LAYERS"&&work.payload.modality!=="LIDAR"))
      throw new Error("Image scanner is retired; only LiDAR work is supported");
    if(digest({kind:work.kind,payload:work.payload})!==work.workSha256)throw new Error("claimed work checksum mismatch");
    const started=performance.now(),directory=await managedPath(this.config.dataRoot,`discovery/jobs/${work.jobKey}/${this.config.imageDigest.slice(7)}`);await mkdir(directory,{recursive:true,mode:0o700});
    const controller=new AbortController();this.activeController=controller;if(this.stopping)controller.abort();let renewing=false;this.peakNodeRssMiB=process.memoryUsage().rss/MiB;this.peakNativeRssMiB=0;
    this.activity={stage:'STARTING',completedSteps:0,totalSteps:2};
    let reporting=Promise.resolve();
    this.reportActivity=()=>{
      reporting=reporting.then(async()=>{
        if(this.nativeProgressPath){
          const metadata=await lstat(this.nativeProgressPath).catch(()=>undefined);
          if(metadata?.isFile()&&metadata.size<=4096){const sampled=DiscoveryWorkerProgressSchema.safeParse(await maybeJson(this.nativeProgressPath));
            if(sampled.success)this.activity=sampled.data;}
        }
        const progress={...this.activity};
        const response=await this.api('heartbeat',{jobId:work.jobId,leaseId:work.leaseId,progress});
        if(!(response as {active:boolean})?.active){controller.abort();throw new Error('Discovery lease is no longer active');}
      });return reporting;
    };
    const timer=setInterval(()=>{this.peakNodeRssMiB=Math.max(this.peakNodeRssMiB,process.memoryUsage().rss/MiB);if(renewing)return;renewing=true;
      void this.reportActivity?.().catch(()=>controller.abort()).finally(()=>{renewing=false;});
    },5000);
    let published=false;
    try {
      await this.stage('STARTING');
      let receipt:unknown;
      if(work.kind==="SCAN")receipt=await this.scan(work,directory,controller.signal,started);
      else if(work.kind==="EVALUATE"&&"scan" in work.payload)receipt=await this.scan({...work,kind:"SCAN",payload:work.payload.scan},directory,controller.signal,started);
      else if(work.kind==='REFRESH_PRIORITIES') {
        let result:ReturnType<typeof DiscoveryPriorityBatchSchema.parse>;
        do {
          if(controller.signal.aborted)throw new Error('Priority evaluation was interrupted');
          result=DiscoveryPriorityBatchSchema.parse(await this.api('priority-refresh',{jobId:work.jobId,leaseId:work.leaseId}));
          await this.stage(result.progress.stage,result.progress.completedSteps,result.progress.totalSteps);
        }while(!result.complete&&performance.now()-started<30000);
        receipt=DiscoveryPriorityReceiptSchema.parse({schemaVersion:1,contract:'topomare.rockdev.priority-evaluation.v1',
          status:result.complete?'COMPLETED':'CHECKPOINT',revision:work.payload.revision,evaluated:result.evaluated,total:result.total,
          imageDigest:this.config.imageDigest,resources:await this.resources(started)});
      }
      else if(work.kind==='PUBLISH_IMAGERY_OVERVIEW') {
        const input=join(directory,'overview-work.json'),output=join(directory,'overview-receipt.json');
        await atomicJson(input,work.payload);
        await this.native('publish-imagery-overviews.py',['--input',input,'--output',output,'--root',this.config.dataRoot,
          '--image-digest',this.config.imageDigest],controller.signal);
        const parsed=ImageryOverviewReceiptSchema.parse(await maybeJson(output));
        if(digest(parsed.input)!==digest(work.payload))throw Error('Overview receipt differs from issued work');
        this.peakNativeRssMiB=parsed.resources.peakRssMiB;
        receipt={...parsed,resources:await this.resources(started)};
      }
      else if(work.kind==='PUBLISH_MAP_LAYERS')throw Error('Human raster map generation has been retired');
      else if(work.kind==="REGISTER_SOURCE") {
        await this.stage('REGISTERING');
        const verifiedInputs:VerifiedRawFile[]=[];
        for(const asset of work.payload.receipt.objects.filter(a=>a.gdalProfile==='DGT_LAZ_14_V1')){
          const path=await managedPath(this.config.acquisitionRoot,asset.objectKey),cache=join(this.config.dataRoot,'discovery','verified-raw');
          verifiedInputs.push((await verifyRawFile(path,asset,{recordDirectories:[join(this.config.acquisitionRoot,'verification'),cache],writeDirectory:cache,shouldYield:()=>!this.ioGate.allowed('bulk')})).record);
        }
        const input=join(directory,"source-work.json"),output=join(directory,"source-receipt.json");await atomicJson(input,{...work.payload,verifiedInputs});
        await this.native("inspect-discovery-source.py",["--input",input,"--output",output,"--acquisition-root",this.config.acquisitionRoot,"--image-digest",this.config.imageDigest],controller.signal);
        const parsed=DiscoverySourceReceiptSchema.parse(await maybeJson(output));this.peakNativeRssMiB=parsed.resources.peakRssMiB;
        receipt={...parsed,resources:await this.resources(started)};
      }
      else {
        await this.stage(work.kind==='TRAIN'?'TRAINING':'EVALUATING');
        const checkpointName=work.kind==="TRAIN"?"checkpoint.pt":"evaluation.json",checkpointPath=join(directory,checkpointName);
        if(work.checkpoint) {
          try {await lstat(checkpointPath);}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;await copyFile(await this.artifactPath(work.checkpoint),checkpointPath,constants.COPYFILE_EXCL);}
        }
        const input=join(directory,"work.json"),output=join(directory,"receipt.json");await atomicJson(input,work.payload);
        await this.native("discovery-ml.py",[work.kind==="TRAIN"?"train":"evaluate","--input",input,"--output",output,"--root",this.config.dataRoot,"--models-root",this.config.modelsRoot,"--image-digest",this.config.imageDigest],controller.signal);
        const parsed=work.kind==="TRAIN"?DiscoveryTrainingReceiptSchema.parse(await maybeJson(output)):DiscoveryEvaluationReceiptSchema.parse(await maybeJson(output));
        this.peakNativeRssMiB=parsed.resources.peakRssMiB;receipt={...parsed,resources:await this.resources(started)};
      }
      if(work.kind!=='SCAN'&&work.kind!=='REFRESH_PRIORITIES')await this.stage('SAVING_RESULTS',1,2);
      await this.api("publish",{jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt});published=true;return true;
    } catch(error) {
      this.waitingForResources=(error as NodeJS.ErrnoException).code==='WORK_YIELD';
      await this.api("failed",{jobId:work.jobId,leaseId:work.leaseId,code:this.waitingForResources?'RESOURCE_WAIT':controller.signal.aborted?"PAUSED_OR_LEASE_LOST":error instanceof PointPolicyFailure?error.code:"DISCOVERY_STAGE_FAILED"}).catch(()=>undefined);
      if(this.waitingForResources)return false;throw error;
    }
    finally {clearInterval(timer);await reporting.catch(()=>undefined);this.reportActivity=undefined;this.activeController=undefined;this.nativeProgressPath=undefined;
      if(published)await this.cleanupScratch(work.jobId).then(()=>this.cleanupTemporaryArtifacts()).catch(()=>{process.stderr.write('Completed scratch cleanup will be retried\n');});}
  }
}
