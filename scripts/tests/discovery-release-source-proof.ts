import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DiscoveryScanReceiptSchema, DiscoveryWorkSchema } from "@topomare/rockdev-contracts";
import { DiscoveryInstallationSchema } from "../install-discovery-data.js";
import { DiscoveryService } from "../../services/api/src/rockdev/discovery-service.js";
import { importDiscoveryGeologySnapshot } from "../../services/api/src/rockdev/discovery-geology-import.js";
import { validateDiscoveryScanReceipt } from "../../services/api/src/rockdev/discovery-scan-validation.js";
import { discoveryDigest } from "../../services/api/src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "../../services/api/test/discovery-database-fixture.js";

const bundle="/home/sidecar/rockdev-discovery-release/data-context";
const visualRoot="/home/sidecar/rockdev-issued-native-visual-container";
const retained={
  LIDAR:{root:"/home/sidecar/rockdev-issued-native-lidar",attempt:"/home/sidecar/rockdev-issued-native-lidar",retainedScenes:2,coverage:511*319.5/262144},
  VISUAL:{root:visualRoot,attempt:join(visualRoot,"attempts/2026-09-14T22-00-11.247Z-af9f5b58-23bf-48d5-81f4-9fd583982830"),retainedScenes:18,coverage:383.5*319.5/262144},
};
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE??"/tmp/rockdev-discovery-test/database-url";
const output=process.argv[2];
if(!output||!output.startsWith("/"))throw new Error("supply an absolute new receipt path");
const installation=DiscoveryInstallationSchema.parse(JSON.parse(await readFile(join(bundle,"installation.json"),"utf8")));
const verifiedFiles:Array<{path:string;sha256:string;byteSize:number}>=[];
for(const registration of installation.sources) {
  for(const asset of registration.source.assets) {
    const path=join("sources",discoveryDigest(registration.source),asset.fileName),hash=createHash("sha256");let size=0;
    for await(const chunk of createReadStream(join(bundle,path))){hash.update(chunk);size+=chunk.length;}
    assert.equal(size,asset.byteSize);assert.equal(hash.digest("hex"),asset.sha256);
    verifiedFiles.push({path,sha256:asset.sha256,byteSize:size});
  }
}
const sources:unknown[]=[],geology:unknown[]=[];
await discoveryDatabaseFixture(file,async(client,pool)=>{
  await client.query("SET LOCAL ROLE rockdev_api");
  const grants=(await client.query(`SELECT
    has_table_privilege(current_user,'rockdev.discovery_context_epochs','SELECT') epochs,
    (has_table_privilege(current_user,'rockdev.discovery_context_assessments','SELECT') AND
      has_table_privilege(current_user,'rockdev.discovery_context_assessments','INSERT')) assessments,
    has_table_privilege(current_user,'rockdev.discovery_context_targets','SELECT') targets,
    has_table_privilege(current_user,'rockdev.discovery_effective_candidates','SELECT') candidates,
    (has_table_privilege(current_user,'rockdev.geology_snapshots','SELECT') AND
      has_table_privilege(current_user,'rockdev.geology_snapshots','INSERT') AND
      has_table_privilege(current_user,'rockdev.geology_snapshots','UPDATE')) snapshots,
    (has_table_privilege(current_user,'rockdev.geology_units','SELECT') AND
      has_table_privilege(current_user,'rockdev.geology_units','INSERT')) units`)).rows[0];
  assert(Object.values(grants).every(Boolean));
  for(const registration of installation.sources) {
    const proof=retained[registration.modality];process.env.ROCKDEV_DISCOVERY_DATA_ROOT=proof.root;
    const service=new DiscoveryService(pool),registered=await service.register(registration,null);
    assert.equal(registered.queued,1);assert.equal(registration.territory,"MAINLAND");
    const key=registration.modality==="LIDAR"?"terrain":"imagery";
    const jobs=(await client.query(`SELECT payload FROM rockdev.discovery_jobs
      WHERE kind='SCAN' AND payload->$1::text->>'sourceManifestSha256'=$2`,[key,registered.sourceManifestSha256])).rows;
    assert.equal(jobs.length,1);const payload=jobs[0]!.payload;
    assert.deepEqual(payload[key].cell.bounds,[-83968,-136192,-83456,-135680]);
    const published=JSON.parse(await readFile(join(proof.attempt,"publication-1.json"),"utf8"));
    const receipt=DiscoveryScanReceiptSchema.parse(published.request.receipt);
    const issued=DiscoveryWorkSchema.parse(JSON.parse(await readFile(join(proof.attempt,"issued-1.json"),"utf8")));
    assert.equal(issued.kind,"SCAN");if(issued.kind!=="SCAN")throw new Error("retained issued scan required");
    validateDiscoveryScanReceipt(issued.payload,receipt);validateDiscoveryScanReceipt(payload,receipt);
    let accepted=0,skipped=0;
    for(const scene of receipt.scenes??[]) {
      const result=await service.learning.registerScene(scene,undefined,true);
      if("skipped" in result)skipped++;else accepted++;
    }
    assert.equal(accepted,proof.retainedScenes);
    const coverage=(await client.query<{fraction:number;covers_reference:boolean}>(`SELECT
      ST_Area(ST_Intersection(ST_Transform(geography,3763),ST_MakeEnvelope(-83968,-136192,-83456,-135680,3763)))/262144 fraction,
      ST_Covers(geography,ST_Transform(ST_SetSRID(ST_MakePoint(-83600,-135880),3763),4326)) covers_reference
      FROM rockdev.discovery_sources WHERE manifest_sha256=$1`,[registered.sourceManifestSha256])).rows[0]!;
    assert(Math.abs(coverage.fraction-proof.coverage)<1e-5);assert.equal(coverage.covers_reference,true);
    sources.push({sourceId:registration.source.sourceId,modality:registration.modality,...registered,ownedCell:payload[key].cell.bounds,
      coreGeographicCoverageFraction:coverage.fraction,coversKnownBeachBlock:coverage.covers_reference,
      producedScenes:receipt.scenes?.length??0,retainedScenes:accepted,skippedCoverageEdges:skipped,
      actualArtifactBytesVerified:true,retainedAndCurrentScanContractsAccepted:true,runtimeRole:"rockdev_api"});
  }
  // Empty fine-scale receipts exercise actual activation and replay using the
  // runtime role without pretending that they establish geological coverage.
  for(const name of installation.geology.filter(name=>name!=="lneg-mainland-1m.json")) {
    const raw=JSON.parse(await readFile(join(bundle,"context",name),"utf8"));
    const first=await importDiscoveryGeologySnapshot(pool,raw,null),replay=await importDiscoveryGeologySnapshot(pool,raw,null);
    assert.equal(first.units,0);assert.deepEqual(replay,{...first,replayed:true});geology.push({file:name,first,replay});
  }
  await client.query("RESET ROLE");
});
await writeFile(output,`${JSON.stringify({contract:"topomare.rockdev.discovery-release-source-proof.v1",verifiedAt:new Date().toISOString(),
  installationSha256:discoveryDigest(installation),verifiedFiles,sources,geology,
  notes:["All database writes were in an isolated outer-rollback transaction.",
    "Retained genuine native receipts were validated and their actual scenes registered; no scan publication or inference was fabricated.",
    "The seed geography retains the original half-metre interior margins that prevent touching an adjacent cell. Native raster coverage is slightly larger.",
    "The seed schedules one partially covered beach cell per modality; it makes no national terrain or imagery coverage claim."]},null,2)}\n`,{flag:"wx",mode:0o600});
console.log(JSON.stringify({verifiedFiles:verifiedFiles.length,sources,geologicalFineScaleReceipts:geology.length,rollback:true,output}));
