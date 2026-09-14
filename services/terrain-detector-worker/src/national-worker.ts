import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, rm, statfs, link, unlink } from "node:fs/promises";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { canonicalJson, NationalDetectorWorkSchema, NationalDetectorRunSchema, NationalCandidateSchema,
  NationalAcquisitionWorkSchema, NationalDetectorSourceSchema, NationalDetectorProfileSchema,
  NationalManualWorkSchema, NationalManualReceiptSchema, NationalTrainingWorkSchema, NationalModelReceiptSchema,
  NationalRankingWorkSchema,rockdevDetectorScores,
  type NationalManualWork, type NationalDetectorWork, type NationalDetectorRun } from "@topomare/rockdev-contracts";
import type { TerrainDetectorWorkerConfig } from "./config.js";

const digest=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
const GiB=1024**3;
async function bytes(path:string,maximum:number) {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
    const s=await h.stat();if(!s.isFile()||s.size>maximum)throw new Error("national input exceeds its byte bound");return await h.readFile();
  }finally{await h.close();}
}
async function fileDigest(path:string,maximum=2*GiB) {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
    const s=await h.stat();if(!s.isFile()||s.size<1||s.size>maximum)throw new Error("national artifact exceeds its byte bound");
    const sha=createHash("sha256");for await(const b of h.createReadStream({autoClose:false}))sha.update(b);
    return {sha256:sha.digest("hex"),byteSize:s.size};
  }finally{await h.close();}
}
async function atomicJson(path:string,v:unknown) {
  const b=Buffer.from(JSON.stringify(v));if(b.length>64*1024**2)throw new Error("national JSON exceeds its byte bound");
  const p=`${path}.partial`;await rm(p,{force:true});
  const h=await open(p,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  try{await h.writeFile(b);await h.sync();}finally{await h.close();}await rename(p,path);
}
async function maybeJson(path:string) {try{return JSON.parse((await bytes(path,64*1024**2)).toString("utf8"));}
  catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return;throw e;}}
async function run(command:string,args:string[],signal:AbortSignal) {
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(command,args,{shell:false,stdio:["ignore","ignore","inherit"],signal,
      env:Object.fromEntries(["PATH","LANG","LC_ALL","PROJ_DATA","GDAL_DATA","GDAL_DRIVER_PATH"]
        .flatMap(k=>process.env[k]===undefined?[]:[[k,process.env[k]!]]))});
    const timer=setTimeout(()=>child.kill("SIGKILL"),20*60*1000);
    child.once("error",reject);child.once("exit",code=>{clearTimeout(timer);code===0?resolve():reject(new Error("national GIS stage failed"));});
  });
}
export function nationalAssetIntersects(a:{metricBounds:number[]},w:NationalDetectorWork) {
  const [l,b,r,t]=w.cell.bounds,h=w.cell.haloMetres;
  return a.metricBounds[0]!<r+h&&a.metricBounds[2]!>l-h&&a.metricBounds[1]!<t+h&&a.metricBounds[3]!>b-h;
}
function publicAddress(address:string):boolean {
  // Official asset hosts currently resolve to IPv4. Reject ambiguous/mapped
  // IPv6 and every non-public IPv4 range instead of using the system resolver twice.
  if(isIP(address)!==4)return false;
  const [a,b]=address.split(".").map(Number) as [number,number];
  return a!==0&&a!==10&&a!==127&&a<224&&!(a===169&&b===254)&&!(a===172&&b>=16&&b<=31)&&
    !(a===192&&(b===168||b===0||b===2))&&!(a===100&&b>=64&&b<=127)&&!(a===198&&(b===18||b===19||b===51))&&!(a===203&&b===0);
}
async function download(urlText:string,path:string,expected:{sha256:string;byteSize:number},signal:AbortSignal) {
  signal=AbortSignal.any([signal,AbortSignal.timeout(10*60*1000)]);
  const url=new URL(urlText);
  if(url.protocol!=="https:"||url.username||url.password||url.hash||url.port||
    !["cdd.dgterritorio.gov.pt","cartografia.dgterritorio.gov.pt","geoportal-irig.madeira.gov.pt","ambiente.azores.gov.pt"].includes(url.hostname))
    throw new Error("national download is not an approved official HTTPS asset");
  const addresses=await lookup(url.hostname,{all:true,family:4});
  if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new Error("national asset resolved to a non-public address");
  const chosen=addresses[0]!;
  const response=await new Promise<import("node:http").IncomingMessage>((resolve,reject)=>{
    const req=httpsRequest(url,{method:"GET",signal,timeout:60_000,lookup:(_hostname,options,callback)=>{
      if(options.all)callback(null,[chosen]);else callback(null,chosen.address,chosen.family);
    }},resolve);req.once("error",reject);req.once("timeout",()=>req.destroy(new Error("national asset timeout")));req.end();
  });
  if(response.statusCode!==200){response.destroy();throw new Error(`national asset HTTP ${response.statusCode}`);}
  const partial=`${path}.partial`;await rm(partial,{force:true});
  const h=await open(partial,constants.O_CREAT|constants.O_EXCL|constants.O_WRONLY|constants.O_NOFOLLOW,0o600);
  let size=0;const hash=createHash("sha256");
  try {for await(const b of response){size+=b.length;if(size>expected.byteSize)throw new Error("national download exceeded its declared byte size");
    hash.update(b);await h.writeFile(b);}
    if(size!==expected.byteSize||hash.digest("hex")!==expected.sha256)throw new Error("national source checksum mismatch");await h.sync();
  }catch(e){response.destroy();await rm(partial,{force:true});throw e;}finally{await h.close();}
  await rename(partial,path);
}

export class NationalDetectorWorker {
  constructor(private readonly config:TerrainDetectorWorkerConfig) {}
  async runRanking():Promise<boolean> {
    const response=await this.api('claim',{},8*1024**2,'national-ranking');if(!response)return false;
    const work=NationalRankingWorkSchema.parse(response);
    if(digest(work.model)!==work.modelSha256)throw new Error('ranking model checksum mismatch');
    const results=work.candidates.map(item=>{if(digest(item.channels)!==item.featureSha256)throw new Error('ranking feature checksum mismatch');
      const score=rockdevDetectorScores(work.model,item.channels);
      return {candidateId:item.candidateId,heuristicScore:score.heuristicScore,modelScore:score.modelScore,ensembleScore:score.ensembleScore};});
    await this.api('publish',{work,results},1024,'national-ranking');return true;
  }
  private async api(action:string,body:unknown,maximum=8*1024**2,service="national-detector"):Promise<unknown> {
    const r=await fetch(`${this.config.apiOrigin}/internal/v1/rockdev/${service}/${action}`,{method:"POST",
      headers:{authorization:`Bearer ${this.config.importToken}`,"content-type":"application/json"},body:JSON.stringify(body),
      redirect:"error",signal:AbortSignal.timeout(120_000)});
    if(r.status===204)return;
    if(!r.ok){await r.body?.cancel();throw new Error(`national detector API ${action} failed (${r.status})`);}
    if(!r.body)throw new Error("national detector API omitted JSON");
    const chunks=[];let size=0;const reader=r.body.getReader();try{while(true){const v=await reader.read();if(v.done)break;
      size+=v.value.length;if(size>maximum){await reader.cancel();throw new Error("national API response exceeds its byte bound");}chunks.push(v.value);}
    }finally{reader.releaseLock();}return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  }
  private async budget(incoming:number) {
    const root=this.config.dataRoot;
    let used=0,entries=0;const directories=[root,"/var/lib/rockdev-dgt-acquisition","/map-data"];
    while(directories.length){const directory=directories.pop()!;
      let listing;try{listing=await readdir(directory,{withFileTypes:true});}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")continue;throw e;}
      for(const e of listing){
        if(e.name==="national-cache")continue;
        if(++entries>1_000_000)throw new Error("managed geodata inventory exceeds its bound");
        const path=join(directory,e.name);if(e.isDirectory())directories.push(path);
        else if(e.isFile()){const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{used+=(await h.stat()).size;}finally{await h.close();}}
        else throw new Error("managed geodata contains a non-regular object");
      }
    }
    const disk=await statfs(root);if(used+incoming>512*GiB||disk.bavail*disk.bsize-incoming<disk.blocks*disk.bsize*0.2)
      throw new Error("national geodata budget or 20 percent free reserve reached");
  }
  async runOnce():Promise<boolean> {
    const response=await this.api("claim",{});if(!response)return false;
    const work=NationalDetectorWorkSchema.parse(response),lease={jobId:work.jobId,leaseId:work.leaseId};
    const controller=new AbortController();let heartbeatRunning=false;
    const timer=setInterval(()=>{if(heartbeatRunning)return;heartbeatRunning=true;
      void this.api("heartbeat",lease).then(r=>{if(!(r as {active:boolean}).active)controller.abort();})
        .catch(()=>controller.abort()).finally(()=>{heartbeatRunning=false;});},30_000);
    try {await this.process(work,controller.signal);return true;}
    catch(e){await this.api("failed",{...lease,code:controller.signal.aborted?"paused_or_lease_lost":"worker_stage_failed"}).catch(()=>undefined);throw e;}
    finally{clearInterval(timer);}
  }
  async runAcquisition():Promise<boolean> {
    const response=await this.api("claim",{},8*1024**2,"national-acquisition");if(!response)return false;
    const work=NationalAcquisitionWorkSchema.parse(response),root=join(this.config.dataRoot,"national","acquisition",work.cellId);
    try {
      await mkdir(root,{recursive:true,mode:0o700});await this.budget(64*1024**2);
      if(work.receipt.objects.length>200)throw new Error("national acquisition object count exceeds its bound");
      await atomicJson(join(root,"work.json"),work);
      const native=join(dirname(this.config.cliffGeneratorScript),"prepare-national-acquired-source.py");
      await run(this.config.pythonExecutable,[native,"--work",join(root,"work.json"),"--root",root,
        "--osm-root",join(this.config.dataRoot,"national","osm"),"--dgt-root","/var/lib/rockdev-dgt-acquisition"],AbortSignal.timeout(20*60*1000));
      const inventory=await maybeJson(join(root,"native-inventory.json"));
      const source=NationalDetectorSourceSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-detector-source.v1",
        sourceId:`dgt-mainland-${work.cellX}-${work.cellY}`,sourceVersion:`receipt-${work.receipt.receiptSha256.slice(0,32)}`,
        territory:"MAINLAND",title:`DGT 0.5 m terrain · mainland cell ${work.cellX}, ${work.cellY}`,
        acquiredAt:null,product:"DTM",nativeCrs:"EPSG:3763",verticalDatum:"Cascais height datum",resolutionMetres:.5,
        coverage:work.coverage,license:"CC BY 4.0",attribution:"© Direção-Geral do Território",metadataUrl:"https://cdd.dgterritorio.gov.pt/",
        analysisAllowed:true,sampleVerifiedAt:work.receipt.completedAt,...inventory});
      const sourceSha=digest(source),final=join(this.config.dataRoot,"national","sources",sourceSha);
      await mkdir(final,{recursive:true,mode:0o700});
      // Individual atomic moves permit restart after any prefix of this publication.
      for(const a of [source.access]) {
        const target=join(final,a.fileName);
        try{await link(join(root,a.fileName),target);}catch(e){if(!["ENOENT","EEXIST"].includes((e as NodeJS.ErrnoException).code??""))throw e;}
        const actual=await fileDigest(target);if(actual.sha256!==a.sha256||actual.byteSize!==a.byteSize)throw new Error("published national source differs from inventory");
        await unlink(join(root,a.fileName)).catch(e=>{if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;});
      }
      const profile=NationalDetectorProfileSchema.parse({profileId:work.cellId,sourceManifestSha256:sourceSha,geography:work.geography,
        algorithm:"CLIFF_TOE_APRON_GRID_V2",algorithmSha256:work.configuration.algorithmSha256,configuration:work.configuration.configuration,
        configurationSha256:digest(work.configuration.configuration)});
      await this.api("publish",{cellId:work.cellId,leaseId:work.leaseId,source,profile},8*1024**2,"national-acquisition");
      await atomicJson(join(root,"source-receipt.json"),{sourceManifestSha256:sourceSha,receiptSha256:work.receipt.receiptSha256,source,profile});
      for(const name of ["work.json","native-inventory.json"])await rm(join(root,name),{force:true});
      return true;
    }catch(e){await this.api("failed",{cellId:work.cellId,leaseId:work.leaseId},1024,"national-acquisition").catch(()=>undefined);throw e;}
  }
  async runLearning(kind:"manual"|"training"):Promise<boolean> {
    const response=await this.api(`${kind}-claim`,{},32*1024**2,"national-training");if(!response)return false;
    const manual=kind==="manual"?NationalManualWorkSchema.parse(response):undefined;
    const training=kind==="training"?NationalTrainingWorkSchema.parse(response):undefined;
    const id=manual?.work.jobId??training!.snapshot.snapshotId,leaseId=manual?.work.leaseId??training!.leaseId;
    const lease={kind,id,leaseId},controller=new AbortController();let renewing=false;
    const timer=setInterval(()=>{if(renewing)return;renewing=true;
      void this.api("heartbeat",lease,1024,"national-training").then(r=>{if(!(r as {active:boolean}).active)controller.abort();})
        .catch(()=>controller.abort()).finally(()=>{renewing=false;});},30_000);
    try {
      if(manual)await this.process(manual.work,controller.signal,manual);
      else {
        if(digest(training!.snapshot)!==training!.snapshotSha256)throw new Error("national training snapshot checksum mismatch");
        const root=join(this.config.dataRoot,"national","training",training!.snapshotSha256);
        await mkdir(root,{recursive:true,mode:0o700});await this.budget(64*1024**2);
        const retained=await maybeJson(join(root,"receipt.json"));
        let receipt=retained?NationalModelReceiptSchema.parse(retained):undefined;
        if(!receipt) {
          await atomicJson(join(root,"work.json"),training);
          const native=join(dirname(this.config.cliffGeneratorScript),"national-detector-learning.py");
          await run(this.config.pythonExecutable,[native,"training","--input",join(root,"work.json"),"--output",join(root,"model.json")],controller.signal);
          const output=await maybeJson(join(root,"model.json"));
          receipt=NationalModelReceiptSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-model-receipt.v1",
            snapshotId:id,snapshotSha256:training!.snapshotSha256,profileSha256:training!.snapshot.profileSha256,
            ...output,modelSha256:digest(output.model),trainerSha256:digest({native:(await fileDigest(native,1024**2)).sha256,
              trainer:(await fileDigest(join(dirname(native),"train-terrain-detector.py"),1024**2)).sha256}),
            imageDigest:this.config.extractorImageDigest,thresholds:{heuristic:.35,model:.5,ensemble:.55},trainedAt:new Date().toISOString()});
          await atomicJson(join(root,"receipt.json"),receipt);
        }
        if(receipt.snapshotSha256!==training!.snapshotSha256)throw new Error("retained national model has another snapshot");
        await this.api("training-publish",{leaseId,receipt},1024**2,"national-training");
        await rm(join(root,"work.json"),{force:true});await rm(join(root,"model.json"),{force:true});
      }
      return true;
    } catch(e){await this.api("failed",lease,1024,"national-training").catch(()=>undefined);throw e;}
    finally{clearInterval(timer);}
  }
  private async process(work:NationalDetectorWork,signal:AbortSignal,manual?:NationalManualWork) {
    if(digest(work.source)!==work.profile.sourceManifestSha256||digest(work.profile.configuration)!==work.profile.configurationSha256)
      throw new Error("national source/profile digest mismatch");
    const generator=await fileDigest(this.config.cliffGeneratorScript,1024**2);
    const preparation=await fileDigest(join(dirname(this.config.cliffGeneratorScript),"prepare-national-detector-cell.py"),1024**2);
    if(digest({generatorSha256:generator.sha256,preparationSha256:preparation.sha256,gridVersion:2})!==work.profile.algorithmSha256)
      throw new Error("national algorithm differs from the pinned profile");
    const root=join(this.config.dataRoot,"national"),sourceRoot=join(root,"sources",work.profile.sourceManifestSha256),jobRoot=join(root,"jobs",work.jobKey);
    await mkdir(sourceRoot,{recursive:true,mode:0o700});await mkdir(jobRoot,{recursive:true,mode:0o700});
    await this.budget(256*1024**2);
    await atomicJson(join(jobRoot,"work.json"),work);
    const inputs=work.source.assets.filter(a=>nationalAssetIntersects(a,work));
    if(inputs.length>100)throw new Error("cell input count exceeds its bound");
    const sourceArtifacts=[...inputs,{...work.source.access,downloadUrl:null}];
    // Verify inputs on every resumption, including a resumed SCAN/PUBLISH.
    for(const a of sourceArtifacts) {
      const path="acquisitionObjectKey" in a&&a.acquisitionObjectKey?join("/var/lib/rockdev-dgt-acquisition","objects",a.acquisitionObjectKey):join(sourceRoot,a.fileName);
      try{const actual=await fileDigest(path);if(actual.sha256!==a.sha256||actual.byteSize!==a.byteSize)throw new Error("national input checksum mismatch");}
      catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT"&&"acquisitionObjectKey" in a&&a.acquisitionObjectKey) {
          await this.api("missing",{sourceManifestSha256:work.profile.sourceManifestSha256,fileName:a.fileName},1024,"national-raw-assets");
          throw new Error("native asset reacquisition queued");
        }
        if((e as NodeJS.ErrnoException).code!=="ENOENT"||!a.downloadUrl)throw e;
        await this.budget(a.byteSize);await download(a.downloadUrl,path,a,signal);}
    }
    if(sourceArtifacts.some(a=>"acquisitionObjectKey" in a&&a.acquisitionObjectKey))await this.api("touch",{sourceManifestSha256:work.profile.sourceManifestSha256,fileNames:inputs.map(a=>a.fileName)},1024,"national-raw-assets");
    if(manual) {
      await run(this.config.pythonExecutable,[join(dirname(this.config.cliffGeneratorScript),"prepare-national-detector-cell.py"),
        "--work",join(jobRoot,"work.json"),"--source-root",sourceRoot,"--output-root",jobRoot],signal);
      const learning=join(dirname(this.config.cliffGeneratorScript),"national-detector-learning.py");
      await atomicJson(join(jobRoot,"manual-work.json"),manual);
      await run(this.config.pythonExecutable,[learning,"manual","--input",join(jobRoot,"manual-work.json"),
        "--analysis",join(jobRoot,"analysis.tif"),"--output",join(jobRoot,"manual-output.json")],signal);
      const output=await maybeJson(join(jobRoot,"manual-output.json"));
      const receipt=NationalManualReceiptSchema.parse({jobId:work.jobId,leaseId:work.leaseId,workSha256:digest(manual),
        extractorSha256:digest({native:(await fileDigest(learning,1024**2)).sha256,channels:(await fileDigest(this.config.manualExtractorScript,1024**2)).sha256}),
        imageDigest:this.config.extractorImageDigest,...output});
      await atomicJson(join(jobRoot,"manual-receipt.json"),receipt);
      await this.api("manual-publish",receipt,8*1024**2,"national-training");
      for(const name of ["analysis.tif","access.geojson","aoi.geojson","configuration.json","work.json","manual-work.json","manual-output.json"])
        await rm(join(jobRoot,name),{force:true});
      return;
    }
    const sourcePath=(name:string)=>{const asset=sourceArtifacts.find(a=>a.fileName===name);
      return asset&&"acquisitionObjectKey" in asset&&asset.acquisitionObjectKey?join("/var/lib/rockdev-dgt-acquisition","objects",asset.acquisitionObjectKey):join(sourceRoot,name);};
    const sequence=["ACQUIRE","PREPARE","SCAN","PUBLISH"] as const;
    const checkpoint=async(stage:typeof sequence[number],names:string[],source=false)=>{
      const artifacts=[];for(const fileName of names)artifacts.push({fileName,...await fileDigest(source?sourcePath(fileName):join(jobRoot,fileName))});
      const identity={jobId:work.jobId,stage,artifacts};
      await atomicJson(join(jobRoot,`${stage.toLowerCase()}-receipt.json`),identity);
      await this.api("advance",{...identity,leaseId:work.leaseId,receiptSha256:digest(identity)});
    };
    // Prior stage artifacts must still match their durable local receipt. A
    // changed or missing checkpoint is never silently treated as a completed stage.
    for(const stage of sequence.slice(0,sequence.indexOf(work.stage as typeof sequence[number]))) {
      const receipt=await maybeJson(join(jobRoot,`${stage.toLowerCase()}-receipt.json`));
      if(!receipt)throw new Error("national completed stage receipt is missing");
      for(const a of receipt.artifacts){const actual=await fileDigest(stage==="ACQUIRE"?sourcePath(a.fileName):join(jobRoot,a.fileName));
        if(actual.sha256!==a.sha256||actual.byteSize!==a.byteSize)throw new Error("national completed stage artifact changed");}
    }
    for(const stage of sequence.slice(sequence.indexOf(work.stage as typeof sequence[number]))) {
      if(signal.aborted)throw new Error("national processing paused");
      if(!(await this.api("heartbeat",{jobId:work.jobId,leaseId:work.leaseId}) as {active:boolean}).active)throw new Error("national processing paused");
      if(stage==="ACQUIRE")await checkpoint(stage,sourceArtifacts.map(a=>a.fileName),true);
      if(stage==="PREPARE") {
        await run(this.config.pythonExecutable,[join(dirname(this.config.cliffGeneratorScript),"prepare-national-detector-cell.py"),
          "--work",join(jobRoot,"work.json"),"--source-root",sourceRoot,"--output-root",jobRoot],signal);
        await checkpoint(stage,["analysis.tif","aoi.geojson","access.geojson","configuration.json"]);
      }
      if(stage==="SCAN") {
        let retained=await maybeJson(join(jobRoot,"run.json"));
        if(!retained) {
          const output=join(jobRoot,"candidates.partial.json");await rm(output,{force:true});
          await run(this.config.pythonExecutable,[this.config.cliffGeneratorScript,"--analysis",join(jobRoot,"analysis.tif"),
            "--aoi",join(jobRoot,"aoi.geojson"),"--access",join(jobRoot,"access.geojson"),"--configuration",join(jobRoot,"configuration.json"),
            "--output",output,"--national-core",...work.cell.bounds.map(String)],signal);
          const generated=await maybeJson(output);
          if(generated?.algorithm!=="CLIFF_TOE_APRON_GRID_V2"||generated?.resolutionMetres!==2)throw new Error("national generator output has the wrong contract");
          const candidates=generated.proposals.map((p:Record<string,unknown>)=>{
            const {traceSha256,...rest}=p;return NationalCandidateSchema.parse({...rest,candidateKind:"CLIFF_TOE",descent:{...p.descent as object,traceSha256}});});
          retained=NationalDetectorRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-detector-run.v1",jobId:work.jobId,jobKey:work.jobKey,
            algorithmSha256:work.profile.algorithmSha256,sourceManifestSha256:work.profile.sourceManifestSha256,
            profileDigest:work.profile.configurationSha256,candidates,generatedAt:new Date().toISOString()});
          await atomicJson(join(jobRoot,"run.json"),retained);await rm(output,{force:true});
        }
        NationalDetectorRunSchema.parse(retained);await checkpoint(stage,["run.json"]);
      }
      if(stage==="PUBLISH") {
        const run:NationalDetectorRun=NationalDetectorRunSchema.parse(await maybeJson(join(jobRoot,"run.json")));
        await this.api("publish",{leaseId:work.leaseId,run});await checkpoint(stage,["run.json"]);
        // Only derived scratch rasters are evictable. Source versions, complete
        // feature evidence, stage receipts and field photographs remain pinned.
        for(const name of ["analysis.tif","access.geojson","aoi.geojson","configuration.json","work.json"])
          await rm(join(jobRoot,name),{force:true});
      }
    }
  }
}
