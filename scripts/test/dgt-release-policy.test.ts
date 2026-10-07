import {createHash,randomUUID} from "node:crypto";
import {mkdtemp,rm,writeFile,symlink,unlink} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {afterEach,describe,expect,it} from "vitest";
import {canonicalJson,RockdevDgtCollectionPolicySchema} from "@topomare/rockdev-contracts";
import {verifyDgtReleasePolicyPacket} from "../approve-dgt-release-policies.js";
import {equivalentDgtDeliveryPolicy} from "../../services/api/src/rockdev/dgt-release-policy-service.js";

const sha=(value:string|Uint8Array)=>createHash("sha256").update(value).digest("hex");
const roots:string[]=[];
afterEach(async()=>{await Promise.all(roots.splice(0).map(root=>rm(root,{recursive:true,force:true})));});
async function fixture() {
  const root=await mkdtemp(join(tmpdir(),"dgt-release-policy-"));roots.push(root);
  const image="sha256:"+"a".repeat(64),source={commit:"b".repeat(40),tree:"c".repeat(40)};
  const inventory=Buffer.from(JSON.stringify({schemaVersion:"rockdev.oci-release-inventory.v1",source,
    artifacts:[{role:"dgt-acquisition-agent",imageDigest:image,reference:`ghcr.io/batestinha/rockdev-dgt-acquisition-agent@${image}`}]}));
  const kinds=["COLLECTION_METADATA","LICENSE","SAMPLE_ITEM"] as const,metadata=[];
  for(const kind of kinds) {
    const bytes=Buffer.from(JSON.stringify({kind,official:"retained test fixture"})),fileName=kind+".json";
    await writeFile(join(root,fileName),bytes);
    metadata.push({kind,sourceUrl:"https://cdd.dgterritorio.gov.pt/"+fileName,fileName,sha256:sha(bytes),byteSize:bytes.length,observedAt:"2026-09-14T22:00:00Z"});
  }
  const policy={schemaVersion:1 as const,collectionKey:"ORTOS_2025" as const,collectionId:"ortos-2025",providerCatalogSha256:"d".repeat(64),
    allowedAssetKeys:["visual"],allowedOrigins:["https://stratus.d.incd.pt:8080"],allowedPathPrefixes:["/orto/ortos2025/"],
    gdalProfile:"DGT_ORTOS_2025_GEOTIFF_V1" as const,licenseSha256:metadata[1]!.sha256,attribution:"Direção-Geral do Território",agentImageDigest:image};
  const packet={schemaVersion:1 as const,releaseId:"discovery-test",sourceCommit:source.commit,sourceTree:source.tree,
    releaseInventorySha256:sha(inventory),policies:[{mutationId:randomUUID(),policyId:randomUUID(),policy,
      policySha256:sha(canonicalJson(policy)),previousPolicySha256:null,reviewSummary:"Reviewed the exact official collection, sample asset and retained licence evidence.",metadataEvidence:metadata}]};
  return {root,inventory,packet};
}
describe("release operator DGT evidence",()=>{
  it('accepts a digest-pinned host-registry artifact only when bound by the exact reviewed inventory',async()=>{
    const {root,packet,inventory}=await fixture(),value=JSON.parse(inventory.toString());
    value.artifacts[0].reference='169.254.74.1:5055/topomare/navigation-rockdev-dgt-r18@'+value.artifacts[0].imageDigest;
    const mirrored=Buffer.from(JSON.stringify(value));packet.releaseInventorySha256=sha(mirrored);
    expect((await verifyDgtReleasePolicyPacket(root,packet,mirrored)).requests).toHaveLength(1);
    value.artifacts[0].reference='169.254.74.1:5055/topomare/rockdev-dgt:latest';
    const tagged=Buffer.from(JSON.stringify(value));packet.releaseInventorySha256=sha(tagged);
    await expect(verifyDgtReleasePolicyPacket(root,packet,tagged)).rejects.toThrow('one exact DGT');
  });
  it("binds the official bytes, source identity and exact newly released agent without claiming a human approval",async()=>{
    const {root,packet,inventory}=await fixture();
    const result=await verifyDgtReleasePolicyPacket(root,packet,inventory);
    const request=result.requests[0]!;
    expect(request.approvalEvidence.kind).toBe("RELEASE_OPERATOR");
    expect(request).not.toHaveProperty("approvedBy");
    const {schemaVersion:_,...document}=request.policy;
    expect(RockdevDgtCollectionPolicySchema.parse({...document,policyId:request.policyId,policySha256:request.policySha256,
      approvedAt:"2026-09-14T22:10:00Z",approvedBy:null,approvalEvidence:request.approvalEvidence}).approvalEvidence?.releaseId).toBe(packet.releaseId);
  });
  it("rejects source/image substitutions and a licence not represented by verified evidence",async()=>{
    const {root,packet,inventory}=await fixture();
    await expect(verifyDgtReleasePolicyPacket(root,{...packet,sourceCommit:"e".repeat(40)},inventory)).rejects.toThrow("source-bound");
    const changed=structuredClone(packet);changed.policies[0]!.policy.agentImageDigest="sha256:"+"f".repeat(64);
    changed.policies[0]!.policySha256=sha(canonicalJson(changed.policies[0]!.policy));
    await expect(verifyDgtReleasePolicyPacket(root,changed,inventory)).rejects.toThrow("different released agent");
    changed.policies[0]!.policy.agentImageDigest=packet.policies[0]!.policy.agentImageDigest;
    changed.policies[0]!.policy.licenseSha256="f".repeat(64);
    changed.policies[0]!.policySha256=sha(canonicalJson(changed.policies[0]!.policy));
    await expect(verifyDgtReleasePolicyPacket(root,changed,inventory)).rejects.toThrow("licence digest");
  });
  it("rejects changed files and symbolic links before any database action",async()=>{
    const {root,packet,inventory}=await fixture(),item=packet.policies[0]!.metadataEvidence[0]!;
    await writeFile(join(root,item.fileName),"changed");
    await expect(verifyDgtReleasePolicyPacket(root,packet,inventory)).rejects.toThrow("metadata differs");
    await unlink(join(root,item.fileName));await symlink(packet.policies[0]!.metadataEvidence[1]!.fileName,join(root,item.fileName));
    await expect(verifyDgtReleasePolicyPacket(root,packet,inventory)).rejects.toBeDefined();
  });
  it("permits only the executing image to differ in a raw-source equivalence chain",async()=>{
    const {root,packet,inventory}=await fixture(),request=(await verifyDgtReleasePolicyPacket(root,packet,inventory)).requests[0]!;
    const {schemaVersion:_,...document}=request.policy;
    const first=RockdevDgtCollectionPolicySchema.parse({...document,policyId:request.policyId,policySha256:request.policySha256,
      approvedAt:"2026-09-14T22:10:00Z",approvedBy:randomUUID()});
    expect(equivalentDgtDeliveryPolicy(first,{...first,agentImageDigest:"sha256:"+"e".repeat(64)})).toBe(true);
    for(const difference of [{licenseSha256:"e".repeat(64)},{providerCatalogSha256:"e".repeat(64)},
      {allowedAssetKeys:["other"]},{allowedOrigins:["https://other.example"]},{allowedPathPrefixes:["/"]}])
      expect(equivalentDgtDeliveryPolicy(first,{...first,...difference})).toBe(false);
  });
});
