/** Explicit development proof. Runs real native programs on retained official
 * beach rasters, through an actually issued v5 job, then rolls back all SQL. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { access as fileAccess, copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { DiscoveryRasterSourceSchema, DiscoveryStatusSchema, DiscoveryWorkSchema, DiscoveryPublishSchema } from "@topomare/rockdev-contracts";
import { createServer } from "../../services/api/src/server.js";
import { nationalCoverageStatus } from "../../services/api/src/rockdev/national-coverage-status.js";
import { discoveryDigest } from "../../services/api/src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "../../services/api/test/discovery-database-fixture.js";
import { DiscoveryWorker, fileDigest } from "../../services/terrain-detector-worker/src/worker.js";
import { remoteNativeProof } from "./discovery-remote-native.js";

const environment=z.object({ROCKDEV_DISCOVERY_TEST_DATABASE_FILE:z.string().min(1),
  ROCKDEV_DISCOVERY_PROOF_ROOT:z.string().refine(path=>isAbsolute(path)&&path.startsWith("/home/sidecar/")),
  ROCKDEV_DISCOVERY_PROOF_MODALITY:z.enum(["LIDAR","VISUAL"]),
  ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE:z.string().default("/home/sidecar/rockdev-discovery-ml/bin/python"),
  ROCKDEV_DISCOVERY_IMAGE_DIGEST:z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  ROCKDEV_DISCOVERY_PROOF_STEP_PAUSES:z.enum(["true","false"]).default("false"),
  ROCKDEV_DISCOVERY_PROOF_EXECUTOR:z.enum(["LOCAL","STRONGSIDECAR"]).default("LOCAL"),
}).parse(process.env);
const root=environment.ROCKDEV_DISCOVERY_PROOF_ROOT,modality=environment.ROCKDEV_DISCOVERY_PROOF_MODALITY;
if(process.argv.length>2&&!(process.argv.length===3&&process.argv[2]==="--stage-only"))throw new Error("Only --stage-only is accepted");
await mkdir(root,{recursive:true,mode:0o700});
const evidenceRoot=join(root,"attempts",`${new Date().toISOString().replaceAll(":","-")}-${randomUUID()}`);
await mkdir(evidenceRoot,{recursive:true,mode:0o700});
await writeFile(join(root,"current-attempt.json"),JSON.stringify({evidenceRoot},null,2),{mode:0o600});
process.env.ROCKDEV_DISCOVERY_DATA_ROOT=root;
const token="isolated-native-proof-token-000000000001",actor=randomUUID();
const sourceDirectory=modality==="LIDAR"?"/tmp/rockdev-discovery-native-pilot":"/tmp/rockdev-discovery-visual-pilot";
const original=modality==="LIDAR"?JSON.parse(await readFile(join(sourceDirectory,"work.json"),"utf8")):JSON.parse(await readFile(join(sourceDirectory,"acquisition.json"),"utf8"));
const rawSource=modality==="LIDAR"?{...original.source,sourceId:"dgt-california-mdt-2024-issued-pilot",sourceVersion:"2024-06-retained-beach-v1",
  license:"CC BY 4.0",attribution:"Direção-Geral do Território",analysisAllowed:true}:
  {sourceId:"dgt-california-ortho-2025-issued-pilot",sourceVersion:original.pngSha256,nativeCrs:"EPSG:3763",resolutionMetres:.25,
    license:original.license,attribution:original.provider,analysisAllowed:true,
    assets:[{fileName:"california-ortho.tif",sha256:original.tiffSha256,byteSize:(await stat(join(sourceDirectory,"california-ortho.tif"))).size,metricBounds:original.metricBounds}]};
const source=DiscoveryRasterSourceSchema.parse(rawSource),sourceManifestSha256=discoveryDigest(source);
const staged=join(root,"discovery","sources",sourceManifestSha256);await mkdir(staged,{recursive:true,mode:0o700});
for(const asset of source.assets) {
  const input=join(sourceDirectory,asset.fileName),actual=await fileDigest(input);
  assert.equal(actual.sha256,asset.sha256);assert.equal(actual.byteSize,asset.byteSize);
  await copyFile(input,join(staged,asset.fileName));
}
await writeFile(join(evidenceRoot,"source-provenance.json"),JSON.stringify({modality,source,sourceManifestSha256,original},null,2),{mode:0o600});
if(process.argv[2]==="--stage-only") {
  console.log(JSON.stringify({modality,sourceManifestSha256,assets:source.assets.length,staged:true}));process.exit(0);
}
const events:unknown[]=[],publications:ReturnType<typeof DiscoveryPublishSchema.parse>[]=[];
let summary:unknown;
try {
  await discoveryDatabaseFixture(environment.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,async(c,pool)=>{
    // Isolated fixture scheduling is transaction-local and rolls back. No
    // issued work payload or native receipt is fabricated or rewritten.
    await c.query("UPDATE rockdev.national_processing_control SET paused=true");
    await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
    await c.query("UPDATE rockdev.discovery_learning_control SET paused=true");
    const active=(await c.query("SELECT count(*)::int n FROM rockdev.discovery_jobs WHERE state IN ('QUEUED','RUNNING')")).rows[0].n;
    assert.equal(active,0,"native proof requires an idle isolated discovery queue");
    const access={runAuthorized:async(_request:unknown,operation:(actor:unknown)=>Promise<unknown>)=>operation({topomareUserId:actor})};
    const server=createServer({pool,access:access as never,catalogProposals:{} as never,
      catalogEvidenceToken:"isolated-catalog-evidence-service-token-000001",discoveryWorker:{token,imageDigest:environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST},
      featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true}});
    server.log.level="silent";
    const headers={authorization:"Bearer isolated-native-proof-platform-fixture"};
    const get=async(path:string)=>{const response=await server.inject({url:path,headers});assert.equal(response.statusCode,200,response.body);return response.json();};
    try {
      // Register the actual raster coverage inside one cell. Interior margins
      // avoid touching a neighboring cell while retaining full review windows.
      const aoi=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,-136000,-83456.5,-135680.5,3763),4326))::jsonb g`,
        [modality==="LIDAR"?-83967.5:-83840])).rows[0].g;
      const registration={source,modality,territory:"MAINLAND",geography:aoi,priority:100};
      const registered=await server.inject({method:"POST",url:"/v5/rockdev/detector/sources",headers,payload:registration});
      assert.equal(registered.statusCode,200,registered.body);assert.equal(registered.json().queued,1);assert.equal(registered.json().sourceManifestSha256,sourceManifestSha256);
      await writeFile(join(evidenceRoot,"registration.json"),JSON.stringify({request:registration,response:registered.json()},null,2),{mode:0o600});
      const job=(await c.query("SELECT id,payload,work_sha256 FROM rockdev.discovery_jobs WHERE state='QUEUED'")).rows[0];
      assert(job);const preparation=job.payload[modality==="LIDAR"?"terrain":"imagery"];
      assert.deepEqual(preparation.cell.bounds,[-83968,-136192,-83456,-135680]);
      assert.equal(preparation.cell.haloMetres,256);
      const localState=join(root,"discovery","jobs",job.work_sha256,environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST.slice(7),"scan-state.json");
      let localRecovery:unknown=null;
      try {
        const retained=JSON.parse(await readFile(localState,"utf8"));
        localRecovery={statePath:localState,...await fileDigest(localState),workSha256:retained.workSha256,imageDigest:retained.imageDigest,
          note:"Existing local work; independently verified by the current worker after a fresh API claim. No database receipt or checkpoint was inserted."};
        await writeFile(join(evidenceRoot,"local-recovery.json"),JSON.stringify(localRecovery,null,2),{mode:0o600});
      }catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
      const claims:ReturnType<typeof DiscoveryWorkSchema.parse>[]=[];
      let imageBoundaryChecked=false;
      const fetcher:typeof fetch=async(input,init)=>{
        const url=new URL(String(input));assert.equal(url.origin,"http://api:3300");
        const body=JSON.parse(String(init?.body??"{}"));
        if(url.pathname.endsWith("/publish")&&!imageBoundaryChecked) {
          const wrongImage=environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST===`sha256:${"0".repeat(64)}`?`sha256:${"1".repeat(64)}`:`sha256:${"0".repeat(64)}`;
          const before=(await c.query("SELECT count(*)::int n FROM rockdev.discovery_receipts WHERE job_id=$1",[job.id])).rows[0].n;
          const rejected=await server.inject({method:"POST",url:url.pathname,headers:{authorization:`Bearer ${token}`},
            payload:{...body,receipt:{...body.receipt,imageDigest:wrongImage}}});
          assert.equal(rejected.statusCode,409,rejected.body);assert.equal(rejected.json().error,"worker_image_binding");
          assert.equal((await c.query("SELECT count(*)::int n FROM rockdev.discovery_receipts WHERE job_id=$1",[job.id])).rows[0].n,before);
          events.push({action:"publish-rejected-image",status:rejected.statusCode,response:rejected.json(),persistedReceipts:0});
          imageBoundaryChecked=true;
        }
        const response=await server.inject({method:"POST",url:url.pathname,headers:{authorization:`Bearer ${token}`,"content-type":"application/json"},payload:body});
        const data=response.statusCode===204?null:response.json();
        if(url.pathname.endsWith("/claim")&&response.statusCode===200) {
          const claim=DiscoveryWorkSchema.parse(data);assert.equal(claim.kind,"SCAN");assert.equal(claim.jobId,job.id);
          assert.equal(claim.workSha256,job.work_sha256);claims.push(claim);
          await writeFile(join(evidenceRoot,`issued-${claims.length}.json`),JSON.stringify(claim,null,2),{mode:0o600});
        }
        if(url.pathname.endsWith("/publish")) {
          publications.push(DiscoveryPublishSchema.parse(body));
          await writeFile(join(evidenceRoot,`publication-${publications.length}.json`),JSON.stringify({request:body,response:data,status:response.statusCode},null,2),{mode:0o600});
        }
        events.push({at:new Date().toISOString(),action:url.pathname.split("/").at(-1),status:response.statusCode,response:data});
        await writeFile(join(evidenceRoot,"events.json"),JSON.stringify(events,null,2),{mode:0o600});
        if(response.statusCode>=400)console.error(JSON.stringify({action:url.pathname,status:response.statusCode,error:data}));
        return new Response(response.statusCode===204?null:response.body,{status:response.statusCode,headers:{"content-type":"application/json"}});
      };
      const worker=new DiscoveryWorker({dataRoot:root,pythonExecutable:environment.ROCKDEV_DISCOVERY_PYTHON_EXECUTABLE,
        nativeDirectory:"/home/sidecar/rockdev-discovery/scripts",modelsRoot:"/home/sidecar/rockdev-discovery-models",acquisitionRoot:join(root,"acquisition"),
        imageDigest:environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST,apiOrigin:"http://api:3300",importToken:token,pollMilliseconds:60_000,
        workClass:"background"},{fetch:fetcher,
          ...(environment.ROCKDEV_DISCOVERY_PROOF_EXECUTOR==="STRONGSIDECAR"?{runNative:await remoteNativeProof({root,
            nativeDirectory:"/home/sidecar/rockdev-discovery/scripts",evidenceRoot,imageDigest:environment.ROCKDEV_DISCOVERY_IMAGE_DIGEST})}:{})});
      for(let pass=0;pass<3;pass++) {
        assert(await worker.runOnce(),"the actually registered source must issue a scan");
        const state=(await c.query("SELECT state FROM rockdev.discovery_jobs WHERE id=$1",[job.id])).rows[0].state;
        console.log(JSON.stringify({pass:pass+1,modality,jobId:job.id,state,receipt:publications.at(-1)?.receipt.status}));
        if(state==="COMPLETED")break;
        if(environment.ROCKDEV_DISCOVERY_PROOF_STEP_PAUSES==="true"&&pass<2) {
          const resume=join(evidenceRoot,`resume-after-pass-${pass+1}`);
          await writeFile(join(evidenceRoot,"checkpoint-waiting.json"),JSON.stringify({jobId:job.id,pass:pass+1,resume},null,2),{mode:0o600});
          // The coordinator can let another bounded local task run between
          // real leases without dropping this rollback-only SQL fixture.
          for(;;) {try {await fileAccess(resume);break;}catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
            await new Promise(resolve=>setTimeout(resolve,1000));}
        }
      }
      assert.equal((await c.query("SELECT state FROM rockdev.discovery_jobs WHERE id=$1",[job.id])).rows[0].state,"COMPLETED","bounded proof did not complete in three genuine leases");
      const candidateRows=(await c.query("SELECT id,object_id,kind,score,payload FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY score DESC",[job.id])).rows;
      assert(candidateRows.length>0,"real beach scan should publish candidates");
      const block=(await c.query(`SELECT id,kind,payload FROM rockdev.discovery_candidates WHERE job_id=$1 AND kind='BOULDER' AND NOT excluded
        AND ST_Covers(footprint,ST_Transform(ST_SetSRID(ST_MakePoint(-83600,-135880),3763),4326)) ORDER BY score DESC LIMIT 1`,[job.id])).rows[0];
      assert(block,"expected obvious beach block was not covered by a boulder footprint");
      const bbox=(await c.query(`SELECT ST_XMin(g) west,ST_YMin(g) south,ST_XMax(g) east,ST_YMax(g) north
        FROM (SELECT ST_Transform(ST_MakeEnvelope(-83968,-136192,-83456,-135680,3763),4326) g) q`)).rows[0];
      const query=new URLSearchParams(Object.entries(bbox).map(([key,value]):[string,string]=>[key,String(value)])).toString();
      const detail=await get(`/v5/rockdev/detector/candidates/${block.id}`),map=await get(`/v5/rockdev/detector/candidates/map?${query}`);
      const scenes=await get(`/v5/rockdev/detector/scenes?${query}&modality=${modality}`),status=DiscoveryStatusSchema.parse(await get("/v5/rockdev/detector/status"));
      const coverage=await nationalCoverageStatus(pool,"isolated-issued-native-proof",bbox);
      assert.equal(detail.candidateKind,"BOULDER");assert.equal(detail.geologicalDecision,"NO_VETO");
      assert.equal(detail.exclusionReasons.length,0,"the reference block must have a resolved, reviewable proposal");
      assert(map.candidates.some((item:{objectId:string})=>item.objectId===detail.objectId),"the reference block must be visible on the ordinary map");
      assert.equal(status.completed,1);assert.equal(status.failed,0);
      assert.equal(coverage.viewport.state,"PROCESSED");assert.equal(coverage.viewport.completed,1);
      const registrations=(await c.query("SELECT id FROM rockdev.discovery_scenes WHERE source_sha256=$1",[sourceManifestSha256])).rows;
      assert(registrations.length>0,"real scan must retain source scenes for review and training");
      const scene=await get(`/v5/rockdev/detector/scenes/${encodeURIComponent(registrations[0].id)}`);
      summary={modality,execution:environment.ROCKDEV_DISCOVERY_PROOF_EXECUTOR==="LOCAL"?"SOURCE_WORKTREE_DEVELOPMENT_TEST":"DEVELOPMENT_CONTAINER_WITH_READ_ONLY_CURRENT_NATIVE_SOURCE",
        imageIdentityPurpose:environment.ROCKDEV_DISCOVERY_PROOF_EXECUTOR==="LOCAL"?"Local API binding fixture; not a deployed container identity":"Actual base image ID plus separately attested current native source mount; not a deployed release",
        scope:"One actually issued 512 m beach scan cell; isolated SQL rolled back after verification",sourceManifestSha256,
        jobId:job.id,evidenceRoot,localRecovery,claims:claims.length,receiptCount:publications.length,imageBoundaryChecked,candidateCount:candidateRows.length,
        byKind:Object.fromEntries(["BOULDER","CLIFF_TO_APRON","LOW_CLIFF"].map(kind=>[kind,candidateRows.filter(row=>row.kind===kind).length])),
        mainBeachBlock:detail,sceneCount:registrations.length,status,coverage,
        resources:publications.map(item=>item.receipt.resources),nativeStatistics:publications.flatMap(item=>"runs" in item.receipt?item.receipt.runs.map(run=>({engine:run.engine,statistics:run.statistics})):[])};
      await writeFile(join(evidenceRoot,"api-responses.json"),JSON.stringify({detail,map,scenes,scene,status,coverage},null,2),{mode:0o600});
      await writeFile(join(evidenceRoot,"summary.json"),JSON.stringify(summary,null,2),{mode:0o600});
      console.log(JSON.stringify({modality,evidenceRoot,candidateCount:candidateRows.length,scenes:registrations.length,mainBeachBlock:block.id,completed:true}));
    } finally {await server.close();}
  });
} finally {
  await writeFile(join(evidenceRoot,"events.json"),JSON.stringify(events,null,2),{mode:0o600});
  await writeFile(join(evidenceRoot,"verification.json"),JSON.stringify({finishedAt:new Date().toISOString(),completed:Boolean(summary),databaseState:"ROLLED_BACK"},null,2),{mode:0o600});
}
