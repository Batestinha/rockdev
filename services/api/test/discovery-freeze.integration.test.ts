import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PoolClient } from "pg";
import { describe, expect, it, vi } from "vitest";
import {
  DiscoveryNativeRunSchema, DiscoveryRasterSourceSchema, DiscoveryTrainingSnapshotSchema,
  type DiscoveryArtifact, type DiscoveryLearningScene,
} from "@topomare/rockdev-contracts";
import { DiscoveryService } from "../src/rockdev/discovery-service.js";
import { DiscoveryObservationService } from "../src/rockdev/discovery-observation-service.js";
import { importDiscoveryGeologySnapshot } from "../src/rockdev/discovery-geology-import.js";
import { freezeDiscoveryObjectContexts } from "../src/rockdev/discovery-training-contexts.js";
import { discoveryDigest } from "../src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const empty={fullyReviewed:false,reviewedRegions:[],annotations:[]};
const sha="a".repeat(64);
type Box=[number,number,number,number];
async function polygon(c:PoolClient,bounds:Box) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g",bounds)).rows[0].g;
}
async function point(c:PoolClient,x:number,y:number) {
  return (await c.query("SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_MakePoint($1,$2),3763),4326))::jsonb g",[x,y])).rows[0].g;
}
async function retainedArtifact(root:string):Promise<DiscoveryArtifact> {
  // Inert source bytes are explicit fixtures; this test exercises retained-byte
  // verification and real PostGIS learning services, not native image decoding.
  const bytes=Buffer.from("isolated freeze source artifact");
  // Artifact verification hashes bytes directly, rather than JSON encoding.
  const actual=createHash("sha256").update(bytes).digest("hex");
  const key=`discovery/artifacts/sha256/${actual.slice(0,2)}/${actual}`,path=join(root,key);
  await mkdir(dirname(path),{recursive:true});await writeFile(path,bytes);
  return {key,sha256:actual,byteSize:bytes.length,mediaType:"application/octet-stream"};
}
function trainOrigins() {
  const origins:Array<[number,number]>=[];
  for(let gx=6;origins.length<3;gx++) {
    const gy=-5,group=`EPSG:3763:${gx}:${gy}`;
    if(parseInt(discoveryDigest(group).slice(0,8),16)%100<70)
      origins.push([Math.ceil((gx*5000+1000)/512)*512,Math.ceil((gy*5000+1000)/512)*512]);
  }
  return origins;
}
async function sourceScene(c:PoolClient,service:DiscoveryService,raster:DiscoveryArtifact,origin:[number,number]) {
  const [x,y]=origin,bounds:Box=[x,y,x+512,y+512],sourceId=`freeze-source-${randomUUID()}`;
  const source=DiscoveryRasterSourceSchema.parse({sourceId,sourceVersion:"isolated-v1",nativeCrs:"EPSG:3763",resolutionMetres:.5,
    license:"Isolated fixture",attribution:"Fixture",analysisAllowed:true,
    assets:[{fileName:"source.tif",sha256:raster.sha256,byteSize:raster.byteSize,metricBounds:bounds}]});
  const registered=await service.register({source,modality:"LIDAR",territory:"MAINLAND",priority:0,geography:await polygon(c,bounds)},null);
  const sceneId=`freeze-scene-${randomUUID()}`,sceneBounds:Box=[x+64,y+64,x+192,y+192];
  await service.learning.registerScene({scene:{sceneId,areaId:"assigned-by-server",spatialGroup:"assigned-by-server",partition:"TRAIN",
    modality:"LIDAR",sourceId,sourceSha256:registered.sourceManifestSha256,raster,
    window:{column:0,row:0,width:256,height:256},annotationSha256:discoveryDigest(empty),...empty},
    nativeCrs:"EPSG:3763",transform:[.5,0,sceneBounds[0],0,-.5,sceneBounds[3]],bounds:await polygon(c,sceneBounds)});
  const scene=(await service.learning.scene(sceneId))!;expect(scene.scene.partition).toBe("TRAIN");
  return {source,registered,bounds,sceneBounds,scene};
}
type Scene=Awaited<ReturnType<typeof sourceScene>>;
async function position(c:PoolClient,scene:Scene,index:number) {
  const left=20+(index%10)*20,top=20+Math.floor(index/10)*20,box:Box=[left,top,left+8,top+8];
  const x=scene.sceneBounds[0]+(left+4)*.5,y=scene.sceneBounds[3]-(top+4)*.5;
  return {box,location:await point(c,x,y),footprint:await polygon(c,[x-2,y-2,x+2,y+2])};
}
async function predictedObject(c:PoolClient,service:DiscoveryService,scene:Scene) {
  const shape=await position(c,scene,0),leaseId=randomUUID();
  const job=(await c.query(`UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes'
    WHERE payload->'terrain'->>'sourceManifestSha256'=$1 RETURNING id,work_sha256`,[scene.registered.sourceManifestSha256,leaseId])).rows[0];
  expect(job).toBeDefined();
  // A declared synthetic detector output tests the current publication service;
  // it is never presented as native inference or detector accuracy evidence.
  const run=DiscoveryNativeRunSchema.parse({schemaVersion:1,contract:"topomare.rockdev.discovery-native-run.v1",modality:"LIDAR",engine:"GEOMETRY",
    sourceEvidence:{sourceId:scene.source.sourceId,sourceSha256:scene.registered.sourceManifestSha256,crs:"EPSG:3763",
      resolutionMetres:.5,metricBounds:scene.bounds,coreBounds:scene.bounds},statistics:{minimumBoulderHeightMetres:2,maximumBoulderHeightMetres:10,
        minimumLowCliffHeightMetres:2,maximumLowCliffHeightMetres:10,
        apronMinimumSourceHeightExclusiveMetres:20,apronPolicy:'connected-gentle-base-v1'},
    candidates:[{stableKey:"synthetic-freeze-object",kind:"BOULDER",location:shape.location,footprint:shape.footprint,base:null,sourceFace:null,
      metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,
        baseMaxStepMetres:null,prominenceMetres:3,areaSquareMetres:16},score:.7,reasonCodes:["EXPLICIT_ISOLATED_TEST_FIXTURE"],reviewFlags:[]}]});
  await service.publish({jobId:job.id,leaseId,workSha256:job.work_sha256,receipt:{schemaVersion:1,
    contract:"topomare.rockdev.discovery-scan-receipt.v1",status:"COMPLETED",runs:[run],artifacts:[],imageDigest:`sha256:${sha}`,
    resources:{wallSeconds:1,peakRssMiB:1,cpuThreads:1}}});
  return (await c.query("SELECT object_id FROM rockdev.discovery_candidates WHERE job_id=$1",[job.id])).rows[0].object_id as string;
}
async function geologyPacket(c:PoolClient,scene:Scene,sourceId:string,version:string,description:string) {
  return {snapshotId:`${sourceId}-${version}`,sourceId,sourceVersion:version,sourceSha256:discoveryDigest({sourceId,version,description}),
    metadata:{sourceUrl:"https://example.org/freeze-geology",metadataUrl:"https://example.org/freeze-metadata",scaleDenominator:50_000,
      license:"Isolated fixture",attribution:"Fixture",acquiredAt:new Date().toISOString(),bounds:[-10,36,-6,43],
      pageReceipts:[{url:"https://example.org/freeze-geology/page",sha256:sha,byteSize:100}]},
    units:[{unitId:"training-context",geometry:await polygon(c,scene.bounds),
      properties:{original:{description},normalized:{unitName:description,representativeLithology:""}}}]};
}

describe.skipIf(!file)("discovery snapshot freezing (isolated PostGIS)",()=>{
  it("requires 50 positive and negative objects in three training areas and freezes current map context and immutable human revisions",async()=>{
    const root=await mkdtemp(join(tmpdir(),"rockdev-freeze-test-"));vi.stubEnv("ROCKDEV_DISCOVERY_DATA_ROOT",root);
    try {await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      await c.query("UPDATE rockdev.discovery_learning_control SET paused=true");
      await c.query("UPDATE rockdev.geology_snapshots SET active=false WHERE active");
      const actor=randomUUID(),service=new DiscoveryService(pool),observations=new DiscoveryObservationService(pool,service.learning);
      const raster=await retainedArtifact(root),scenes:Scene[]=[];
      for(const origin of trainOrigins())scenes.push(await sourceScene(c,service,raster,origin));
      expect(new Set(scenes.map(scene=>scene.scene.scene.spatialGroup)).size).toBe(3);
      const first=scenes[0]!,second=scenes[1]!,third=scenes[2]!,geologySource=`freeze-geology-${randomUUID()}`;
      await importDiscoveryGeologySnapshot(pool,await geologyPacket(c,first,geologySource,"v1","Sandstone and beach deposits"));
      const predicted=await predictedObject(c,service,first),annotations=new Map<string,DiscoveryLearningScene["annotations"]>();
      const add=async(scene:Scene,index:number,presence:boolean,existingObjectId?:string)=>{
        const shape=await position(c,scene,index),objectId=existingObjectId??(await observations.createObject(actor,{
          requestId:randomUUID(),kind:"BOULDER",location:shape.location,footprint:shape.footprint})).objectId;
        const observed=await observations.observe(actor,{requestId:randomUUID(),objectId,expectedRevision:0,kind:"BOULDER",method:"TERRAIN",
          presence:presence?"PRESENT":"ABSENT",location:shape.location,footprint:shape.footprint,sceneId:scene.scene.scene.sceneId,
          observedAt:new Date().toISOString()});
        const a={objectId,observationId:observed.observationId,revision:1,kind:"BOULDER" as const,presence,box:shape.box};
        const id=scene.scene.scene.sceneId,entries=annotations.get(id)??[];entries.push(a);annotations.set(id,entries);return a;
      };
      const annotate=async(scene:Scene)=>{
        const id=scene.scene.scene.sceneId,current=(await service.learning.scene(id))!;
        await service.learning.annotate(actor,id,{requestId:randomUUID(),expectedRevision:current.revision,fullyReviewed:true,
          reviewedRegions:[],annotations:annotations.get(id)??[]});
      };
      for(let index=0;index<50;index++)await add(first,index,index<25,index===0?predicted:undefined);
      await annotate(first);
      for(let index=0;index<49;index++)await add(second,index,index<25);
      await annotate(second);
      await expect(service.learning.freeze("LIDAR",actor)).rejects.toMatchObject({code:"learning_not_ready"});
      expect((await service.learning.status()).find(item=>item.modality==="LIDAR")).toMatchObject({positives:50,negatives:49,trainingAreas:2,ready:false});
      await add(second,49,false);await annotate(second);
      await expect(service.learning.freeze("LIDAR",actor)).rejects.toMatchObject({code:"learning_not_ready"});
      expect((await service.learning.status()).find(item=>item.modality==="LIDAR")).toMatchObject({positives:50,negatives:50,trainingAreas:2,ready:false});
      const unknown=await add(third,0,true);await annotate(third);
      const missed=annotations.get(first.scene.scene.sceneId)![1]!;
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE object_id=$1",[missed.objectId])).rows[0].n).toBe(0);
      const before=(await c.query("SELECT geology FROM rockdev.discovery_object_assessments WHERE object_id=$1",[missed.objectId])).rows[0].geology;
      expect(before.contexts.map((context:{kind:string})=>context.kind)).toEqual(["BEACH"]);
      await importDiscoveryGeologySnapshot(pool,await geologyPacket(c,first,geologySource,"v2","Sandstone with talus"));
      const refreshed=await freezeDiscoveryObjectContexts(c,[predicted,missed.objectId,unknown.objectId]);
      expect(refreshed).toEqual({[predicted]:["TALUS"],[missed.objectId]:["TALUS"],[unknown.objectId]:[]});
      expect((await c.query("SELECT geology FROM rockdev.discovery_object_assessments WHERE object_id=$1",[missed.objectId])).rows[0].geology).toEqual(before);

      const frozen=await service.learning.freeze("LIDAR",actor);expect(frozen.queued).toBe(true);
      const retained=(await c.query("SELECT id,snapshot_sha256,snapshot FROM rockdev.discovery_training_snapshots WHERE id=$1",[frozen.snapshotId])).rows[0];
      const snapshot=DiscoveryTrainingSnapshotSchema.parse(retained.snapshot);
      expect(snapshot.candidateKinds).toEqual(["BOULDER"]);expect(snapshot.scenes).toHaveLength(3);
      expect(snapshot.scenes.every(scene=>scene.partition==="TRAIN")).toBe(true);
      expect(snapshot.scenes.flatMap(scene=>scene.annotations)).toHaveLength(101);
      expect(snapshot.contextsByObject?.[predicted]).toEqual(["TALUS"]);
      expect(snapshot.contextsByObject?.[missed.objectId]).toEqual(["TALUS"]);
      expect(snapshot.contextsByObject?.[unknown.objectId]).toEqual([]);
      expect(discoveryDigest(snapshot)).toBe(retained.snapshot_sha256);expect(await service.learning.isStale(snapshot)).toBe(false);
      const queued=(await c.query("SELECT payload FROM rockdev.discovery_jobs WHERE kind='TRAIN' AND payload->'snapshot'->>'snapshotId'=$1",[snapshot.snapshotId])).rows[0];
      expect(queued.payload.snapshot).toEqual(snapshot);
      const shape=await position(c,first,1);
      const corrected=await observations.observe(actor,{requestId:randomUUID(),objectId:missed.objectId,expectedRevision:1,kind:"BOULDER",method:"TERRAIN",
        presence:"ABSENT",location:shape.location,footprint:shape.footprint,sceneId:first.scene.scene.sceneId,observedAt:new Date().toISOString()});
      expect(corrected.revision).toBe(2);expect(await service.learning.isStale(snapshot)).toBe(true);
      expect((await c.query("SELECT snapshot FROM rockdev.discovery_training_snapshots WHERE id=$1",[snapshot.snapshotId])).rows[0].snapshot).toEqual(snapshot);
      expect(snapshot.scenes.flatMap(scene=>scene.annotations).find(a=>a.objectId===missed.objectId)).toMatchObject({revision:1,presence:true,observationId:missed.observationId});
      expect((await c.query("SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1",[missed.objectId])).rows[0].n).toBe(2);
      await c.query("SAVEPOINT immutable_frozen_snapshot");
      await expect(c.query("UPDATE rockdev.discovery_training_snapshots SET snapshot='{}' WHERE id=$1",[snapshot.snapshotId])).rejects.toThrow(/immutable/i);
      await c.query("ROLLBACK TO SAVEPOINT immutable_frozen_snapshot");
    });}finally {vi.unstubAllEnvs();await rm(root,{recursive:true,force:true});}
  },60_000);
});
