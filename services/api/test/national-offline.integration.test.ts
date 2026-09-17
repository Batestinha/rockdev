import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { describe, it, expect } from "vitest";
import { canonicalJson, RockdevMapCatalogV3Schema, RockdevOfflineSyncBatchV4Schema } from "@topomare/rockdev-contracts";
import { mapDigest } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { NationalMapPackService } from "../src/rockdev/national-map-pack-service.js";
import { RockdevOfflineFieldService } from "../src/rockdev/offline-field-service.js";
import type { AccessService } from "../src/access-service.js";
import { prepareActiveMerginLedgerFixture, finalizeMerginLedgerFixture } from "./mergin-provisioning-ledger-fixture.js";

const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)("national offline PostgreSQL boundaries",()=>{
  it("admits map-only work, binds field-v3 batches and preserves replay with API privileges",async()=>{
    const url=new URL((await readFile(file!,"utf8")).trim());
    if(url.hostname!=="127.0.0.1"||!["55437", "55487"].includes(url.port)||url.pathname!=="/rockdev")throw new Error("requires the isolated national fixture database");
    const owner=new pg.Pool({connectionString:url.toString(),max:2});
    const operator=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_operator",max:2});
    const api=new pg.Pool({connectionString:url.toString(),options:"-c role=rockdev_api",max:3});
    const actor=randomUUID(),upstream=randomUUID(),project="rockdev-field-v3",provider=`fixture-${randomUUID()}`;
    const path=`topomare/${project}`,secret=`secret://isolated-national-fixture/${actor}`;
    const access={check:async()=>({allowed:true})} as unknown as AccessService;
    const catalog=nationalMapCatalog(RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog));
    const offline=new RockdevOfflineFieldService(api,access,catalog),packs=new NationalMapPackService(api,catalog);
    try {
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-national-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",["a".repeat(64),actor]);
      expect(await offline.nationalWorkspaceManifest(actor)).toMatchObject({schemaVersion:7,projectId:null,projectVersion:null,placeAssignments:[]});
      const selection={schemaVersion:5 as const,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
        bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds:["ortofotos"],includeRouting:false,layerIds:[]};
      expect((await owner.query("SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active")).rows).toEqual([]);
      await expect(packs.create(actor,selection)).rejects.toMatchObject({code:"source_unavailable"});
      expect((await owner.query("SELECT id FROM rockdev.national_map_pack_requests WHERE request_id=$1",[selection.requestId])).rows).toEqual([]);
      const geographicSnapshot=`isolated-national-${randomUUID()}`;
      // Source metadata fixture; full geographic import completeness has its own integration coverage.
      await owner.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
        VALUES($1,'https://example.test/portugal.pbf',$2,'2026-09-13T20:21:20Z','ODbL-1.0','Isolated national offline fixture',$3,300,true)`,
        [geographicSnapshot,"c".repeat(64),JSON.stringify({state:"READY",territories:["MAINLAND","MADEIRA","AZORES"],counts:{MAINLAND:100,MADEIRA:100,AZORES:100}})]);
      const download=await packs.create(actor,selection);expect(download.pack.state).toBe("QUEUED");
      expect((await owner.query("SELECT plan->'geographicSearch'->>'snapshotId' snapshot FROM rockdev.national_map_pack_requests WHERE id=$1",[download.pack.packId])).rows[0].snapshot).toBe(geographicSnapshot);
      expect((await packs.create(actor,selection)).replayed).toBe(true);
      await expect(packs.read(randomUUID(),download.pack.packId)).rejects.toMatchObject({code:"map_pack_not_found"});
      await expect(packs.create(actor,{...selection,maximumZoom:15})).rejects.toMatchObject({code:"idempotency_conflict"});
      const ledger=await prepareActiveMerginLedgerFixture(operator,{providerNamespace:provider,workspaceName:"topomare",actorUserId:actor,
        accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:secret}],
        projects:[{projectId:project,upstreamProjectId:upstream,projectPath:path,fieldSchemaVersion:"rockdev-field-v3",creatorUpstreamUserId:101,
          memberships:[{userId:actor,upstreamUserId:101,role:"writer"}]}]});
      await operator.query("SELECT rockdev.apply_mergin_account_projection($1,$2,101,$3,$1,$4)",[actor,provider,secret,ledger.accountCreateOperations.get(actor)]);
      await operator.query("SELECT rockdev.register_mergin_project($1,$2,$3,$4,'rockdev-field-v3',$5,$6,false)",[project,provider,upstream,path,actor,ledger.projectCreateOperations.get(project)]);
      await operator.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",[project,actor,ledger.membershipGrantOperations.get(`${project}:${actor}`)]);
      await operator.query("SELECT rockdev.activate_mergin_project($1,$2)",[project,actor]);
      await finalizeMerginLedgerFixture(operator,ledger.runId,actor);
      await operator.query("SELECT rockdev.record_field_project_route($1,$2,'rockdev-field-v3',true,$3,'Isolated national offline fixture')",[randomUUID(),project,actor]);
      const native={schemaVersion:1,provenanceKind:"MERGIN_NATIVE_EMPTY_V0",providerNamespace:provider,upstreamProjectId:upstream,
        projectPath:path,projectVersion:0,versionManifestSha256:"b".repeat(64),merginAuthor:`tm-${actor.replaceAll("-","")}`,changes:[]};
      const client=await owner.connect();
      try {
        await client.query("BEGIN");
        await client.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,version_manifest_sha256,
          mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
          VALUES($1,0,'rockdev-field-v3',$2,$3,$4,$5,$6,'APPLIED','MERGIN_NATIVE_EMPTY_V0',0,0,0)`,
          [project,mapDigest(native),native.versionManifestSha256,native.merginAuthor,actor,native]);
        await client.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE project_id=$1 AND project_version=0",[project]);
        await client.query("COMMIT");
      }finally{client.release();}
      expect(await offline.nationalWorkspaceManifest(actor,project)).toMatchObject({schemaVersion:7,projectId:project,projectVersion:0});
      const creation=randomUUID(),now=new Date().toISOString();
      const batch=RockdevOfflineSyncBatchV4Schema.parse({schemaVersion:4,contract:"topomare.rockdev.offline-sync.v4",fieldSchemaVersion:"rockdev-field-v3",
        batchId:randomUUID(),deviceId:randomUUID(),sequence:1,projectId:project,baseProjectVersion:0,createdAt:now,submissionState:"NEVER_ATTEMPTED",
        operations:[{kind:"PLACE_CREATE",operationId:creation,featureId:randomUUID(),placeKind:"BOULDER",parent:null,name:"Standalone offline fixture",
          location:{type:"Point",coordinates:[-25.5,37.8]},observedAt:now},
          {kind:"PLACE_TRANSITION",operationId:randomUUID(),target:{referenceKind:"EARLIER_IN_BATCH",creationOperationId:creation},lifecycle:"DEVELOPMENT_STARTED",reason:"Field visit",observedAt:now}],objects:[]});
      expect((await offline.submitBatchV4(actor,batch)).stage).toBe("QUEUED");
      expect((await offline.submitBatchV4(actor,batch)).replayed).toBe(true);
      expect((await offline.status(actor,batch.batchId)).batchId).toBe(batch.batchId);
      const retained=(await owner.query("SELECT payload FROM rockdev.offline_sync_batches WHERE id=$1",[batch.batchId])).rows[0].payload;
      expect(canonicalJson(retained)).toBe(canonicalJson(batch));
      const before=await owner.query("SELECT count(*)::int n FROM rockdev.boulders WHERE source_project_id=$1",[project]);expect(before.rows[0].n).toBe(0);
      await expect(api.query("DELETE FROM rockdev.offline_sync_batches WHERE id=$1",[batch.batchId])).rejects.toThrow();
    }finally{await api.end();await operator.end();await owner.end();}
  },30_000);
});
