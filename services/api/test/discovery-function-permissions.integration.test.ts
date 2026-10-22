import {createHash,randomUUID} from "node:crypto";
import type {PoolClient} from "pg";
import {describe,expect,it} from "vitest";
import {canonicalJson,RockdevDgtReleasePolicyCreateRequestSchema} from "@topomare/rockdev-contracts";
import {RockdevDgtAcquisitionService} from "../src/rockdev/dgt-acquisition-service.js";
import {RockdevDgtReleasePolicyService} from "../src/rockdev/dgt-release-policy-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
async function deniedAction(client:PoolClient,action:()=>Promise<unknown>) {
  await client.query("SAVEPOINT denied_permission_probe");
  try {await expect(action()).rejects.toMatchObject({code:"42501"});}
  finally {
    await client.query("ROLLBACK TO SAVEPOINT denied_permission_probe");
    await client.query("RELEASE SAVEPOINT denied_permission_probe");
  }
}
const denied=(client:PoolClient,sql:string,values:unknown[]=[])=>deniedAction(client,()=>client.query(sql,values));

describe.skipIf(!file)("discovery function permission boundaries",()=>{
  it("closes existing functions and the migration owner's future function defaults",async()=>{
    await discoveryDatabaseFixture(file!,async(client)=>{
      const leaks=await client.query(`SELECT p.oid::regprocedure::text signature FROM pg_proc p
        JOIN pg_namespace n ON n.oid=p.pronamespace
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE n.nspname='rockdev' AND a.grantee=0 AND a.privilege_type='EXECUTE'`);
      expect(leaks.rows).toEqual([]);
      const name="permission_default_probe_"+randomUUID().replaceAll("-","");
      await client.query(`CREATE FUNCTION rockdev.${name}() RETURNS integer LANGUAGE sql AS 'SELECT 1'`);
      const probe=(await client.query(`SELECT NOT EXISTS(SELECT 1 FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
        WHERE p.oid=$1::regprocedure AND a.grantee=0 AND a.privilege_type='EXECUTE') closed`,[`rockdev.${name}()`])).rows[0];
      expect(probe.closed).toBe(true);
      await client.query("SET LOCAL ROLE rockdev_api");
      await denied(client,`SELECT rockdev.${name}()`);
      expect((await client.query("SELECT rockdev.normalize_search_text('Praia da Califórnia') normalized")).rows[0].normalized)
        .toBe("praia da california");
      await client.query("SET LOCAL ROLE rockdev_map_pack_worker");
      expect((await client.query("SELECT rockdev.normalize_search_text('Sesimbra') normalized")).rows[0].normalized).toBe("sesimbra");
      await client.query("RESET ROLE");
      const direct=(await client.query(`SELECT has_function_privilege('rockdev_api',
        'rockdev.guard_dgt_release_policy_actor()','EXECUTE') api,
        has_function_privilege('rockdev_operator','rockdev.guard_dgt_release_policy_actor()','EXECUTE') operator`)).rows[0];
      expect(direct).toEqual({api:false,operator:false});
    });
  });

  it("requires the validator grant for human and operator inserts while refusing API release attribution",async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const human=randomUUID(),dgt=new RockdevDgtAcquisitionService(pool),release=new RockdevDgtReleasePolicyService(pool);
      const policy={schemaVersion:1 as const,collectionKey:"MDT_50CM" as const,collectionId:"permission-"+randomUUID(),
        providerCatalogSha256:digest(randomUUID()),allowedAssetKeys:["data"],allowedOrigins:["https://stratus.d.incd.pt:8080"],
        allowedPathPrefixes:["/mdt/"],gdalProfile:"DGT_MDT_50CM_GEOTIFF_V1" as const,licenseSha256:digest("license"),
        attribution:"Direção-Geral do Território",agentImageDigest:"sha256:"+"a".repeat(64)};
      const humanRequest={mutationId:randomUUID(),policyId:randomUUID(),policy,policySha256:digest(policy)};
      await client.query("REVOKE EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) FROM rockdev_api");
      await client.query("SET LOCAL ROLE rockdev_api");
      await deniedAction(client,()=>dgt.addCollectionPolicy(human,humanRequest));
      await client.query("RESET ROLE");
      await client.query("GRANT EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) TO rockdev_api");
      await client.query("SET LOCAL ROLE rockdev_api");
      const original=await dgt.addCollectionPolicy(human,humanRequest);
      expect(original.policy.approvedBy).toBe(human);
      const before=(await client.query("SELECT to_jsonb(p) value FROM rockdev.dgt_collection_policies p WHERE id=$1",[humanRequest.policyId])).rows[0].value;
      const updated={...policy,agentImageDigest:"sha256:"+"b".repeat(64)};
      const request=RockdevDgtReleasePolicyCreateRequestSchema.parse({mutationId:randomUUID(),policyId:randomUUID(),policy:updated,
        policySha256:digest(updated),approvalEvidence:{schemaVersion:1,kind:"RELEASE_OPERATOR",releaseId:"permission-"+randomUUID(),
          sourceCommit:"c".repeat(40),sourceTree:"d".repeat(40),releaseInventorySha256:"e".repeat(64),
          previousPolicySha256:original.policy.policySha256,reviewSummary:"Fixture review of the exact image and unchanged official acquisition delivery constraints.",
          metadataEvidence:["COLLECTION_METADATA","LICENSE","SAMPLE_ITEM"].map(kind=>({kind,
            sourceUrl:"https://cdd.dgterritorio.gov.pt/metadata",fileName:kind+".json",sha256:digest(kind),
            byteSize:20,observedAt:"2026-09-15T03:00:00Z"}))}});
      await client.query("RESET ROLE");
      await client.query("REVOKE EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) FROM rockdev_operator");
      await client.query("SET LOCAL ROLE rockdev_operator");
      await expect(release.approve(request)).rejects.toMatchObject({code:"42501"});
      await client.query("RESET ROLE");
      await client.query("GRANT EXECUTE ON FUNCTION rockdev.valid_dgt_release_approval(jsonb) TO rockdev_operator");
      await client.query("SET LOCAL ROLE rockdev_operator");
      const approved=await release.approve(request);
      expect(approved.policy.approvedBy).toBeNull();
      expect((await release.approve(request)).replayed).toBe(true);
      await client.query("SET LOCAL ROLE rockdev_api");
      const rejectedPolicy={...updated,agentImageDigest:"sha256:"+"f".repeat(64)};
      await expect(release.approve({...request,mutationId:randomUUID(),policyId:randomUUID(),policy:rejectedPolicy,
        policySha256:digest(rejectedPolicy)})).rejects.toMatchObject({code:"42501"});
      expect((await client.query("SELECT to_jsonb(p) value FROM rockdev.dgt_collection_policies p WHERE id=$1",[humanRequest.policyId])).rows[0].value).toEqual(before);
    });
  });

  it("requires only the normalizer grant for Mergin indexed boulder name writes",async()=>{
    await discoveryDatabaseFixture(file!,async(client)=>{
      const actor=randomUUID(),identity=randomUUID(),sha=digest(randomUUID());
      if(!(await client.query("SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2")).rowCount)
        await client.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'permission-fixture',$2)",[sha,actor]);
      const insert=`INSERT INTO rockdev.boulders(id,site_id,name,source_project_id,source_feature_id,current_source_version,
        created_by,source_kind,place_epoch,parent_place_id,aggregate_revision,geometry_revision,creation_origin)
        VALUES($1,NULL,$2,NULL,NULL,NULL,$3,'DIRECT',2,NULL,1,1,'DIRECT')`;
      await client.query("REVOKE EXECUTE ON FUNCTION rockdev.normalize_search_text(text) FROM rockdev_mergin_worker");
      await client.query("SET LOCAL ROLE rockdev_mergin_worker");
      await denied(client,insert,[identity,"Califórnia fixture",actor]);
      await client.query("RESET ROLE");
      await client.query("GRANT EXECUTE ON FUNCTION rockdev.normalize_search_text(text) TO rockdev_mergin_worker");
      await client.query("SET LOCAL ROLE rockdev_mergin_worker");
      expect((await client.query("SELECT rockdev.active_boulder_problem_count($1) count",[identity])).rows[0].count).toBe(0);
      await denied(client,"SELECT name FROM rockdev.undrawn_problems");
      await denied(client,"UPDATE rockdev.undrawn_problems SET archived_at=clock_timestamp() WHERE id=$1",[identity]);
      await client.query(insert,[identity,"Califórnia fixture",actor]);
      await client.query("UPDATE rockdev.boulders SET name=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1",[identity,"Califórnia renamed"]);
      expect((await client.query("SELECT name FROM rockdev.boulders WHERE id=$1",[identity])).rows[0].name).toBe("Califórnia renamed");
    });
  });
});
