import {createHash,randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {canonicalJson,RockdevDgtCollectionPolicySchema,RockdevDgtReleasePolicyCreateRequestSchema} from "@topomare/rockdev-contracts";
import {RockdevDgtAcquisitionService} from "../src/rockdev/dgt-acquisition-service.js";
import {RockdevDgtReleasePolicyService,dgtPolicyForImage} from "../src/rockdev/dgt-release-policy-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
describe.skipIf(!file)("attributable DGT release approvals",()=>{
  it("retains human approvals, replays operator approval, and resolves only an exact image equivalence chain",async()=>{
    await discoveryDatabaseFixture(file!,async(client,pool)=>{
      const human=randomUUID(),dgt=new RockdevDgtAcquisitionService(pool),release=new RockdevDgtReleasePolicyService(pool);
      const policy={schemaVersion:1 as const,collectionKey:"MDT_50CM" as const,collectionId:"mdt-policy-"+randomUUID(),providerCatalogSha256:hash(randomUUID()),
        allowedAssetKeys:["data"],allowedOrigins:["https://stratus.d.incd.pt:8080"],allowedPathPrefixes:["/mdt/"],
        gdalProfile:"DGT_MDT_50CM_GEOTIFF_V1" as const,licenseSha256:hash("licence"),attribution:"Direção-Geral do Território",
        agentImageDigest:"sha256:"+"a".repeat(64)};
      const original=await dgt.addCollectionPolicy(human,{mutationId:randomUUID(),policyId:randomUUID(),policy,policySha256:hash(policy)});
      const before=(await client.query("SELECT to_jsonb(p) value FROM rockdev.dgt_collection_policies p WHERE id=$1",[original.policy.policyId])).rows[0]!.value;
      const updated={...policy,agentImageDigest:"sha256:"+"b".repeat(64)};
      const request=RockdevDgtReleasePolicyCreateRequestSchema.parse({mutationId:randomUUID(),policyId:randomUUID(),policy:updated,policySha256:hash(updated),
        approvalEvidence:{schemaVersion:1,kind:"RELEASE_OPERATOR",releaseId:"integration-"+randomUUID(),sourceCommit:"c".repeat(40),sourceTree:"d".repeat(40),
          releaseInventorySha256:"e".repeat(64),previousPolicySha256:original.policy.policySha256,
          reviewSummary:"Reviewed the exact source release, official metadata and unchanged delivery constraints.",
          metadataEvidence:["COLLECTION_METADATA","LICENSE","SAMPLE_ITEM"].map(kind=>({kind,sourceUrl:"https://cdd.dgterritorio.gov.pt/metadata",
            fileName:kind+".json",sha256:hash(kind),byteSize:20,observedAt:"2026-09-14T22:00:00Z"}))}});
      await client.query("SET LOCAL ROLE rockdev_operator");
      const approved=await release.approve(request);
      expect(approved.policy.approvedBy).toBeNull();expect(approved.policy.approvalEvidence?.kind).toBe("RELEASE_OPERATOR");
      expect((await release.approve(request)).replayed).toBe(true);
      const resolved=await dgtPolicyForImage(pool,original.policy.policyId,updated.agentImageDigest);
      expect(resolved?.policyId).toBe(request.policyId);
      expect(await dgtPolicyForImage(pool,original.policy.policyId,"sha256:"+"f".repeat(64))).toBeUndefined();
      expect((await client.query("SELECT to_jsonb(p) value FROM rockdev.dgt_collection_policies p WHERE id=$1",[original.policy.policyId])).rows[0]!.value).toEqual(before);
      const altered={...updated,agentImageDigest:"sha256:"+"f".repeat(64),allowedPathPrefixes:["/"]};
      await release.approve({...request,mutationId:randomUUID(),policyId:randomUUID(),policy:altered,policySha256:hash(altered),
        approvalEvidence:{...request.approvalEvidence,previousPolicySha256:request.policySha256}});
      expect(await dgtPolicyForImage(pool,original.policy.policyId,altered.agentImageDigest)).toBeUndefined();
      await client.query("SET LOCAL ROLE rockdev_api");
      const denied={...updated,agentImageDigest:"sha256:"+"1".repeat(64)};
      await expect(release.approve({...request,mutationId:randomUUID(),policyId:randomUUID(),policy:denied,policySha256:hash(denied)})).rejects.toMatchObject({code:"42501"});
      await client.query("RESET ROLE");
      expect((await client.query("SELECT rockdev.valid_dgt_release_approval($1::jsonb) valid",[
        JSON.stringify({...request.approvalEvidence,kind:null})])).rows[0]!.valid).toBe(false);
      expect(RockdevDgtCollectionPolicySchema.safeParse({...approved.policy,approvedBy:human}).success).toBe(false);
    });
  });
});
