import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {open,realpath} from "node:fs/promises";
import {dirname,isAbsolute,join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import pg from "pg";
import {z} from "zod";
import {canonicalJson,RockdevDgtCollectionPolicyCreateRequestSchema,RockdevDgtPolicyMetadataEvidenceSchema,
  RockdevDgtReleaseApprovalEvidenceSchema,RockdevDgtReleasePolicyCreateRequestSchema} from "@topomare/rockdev-contracts";
import {RockdevDgtReleasePolicyService} from "../services/api/src/rockdev/dgt-release-policy-service.js";

const Sha=z.string().regex(/^[a-f0-9]{64}$/u),GitSha=z.string().regex(/^[a-f0-9]{40}$/u);
export const DgtReleasePolicyPacketSchema=z.object({
  schemaVersion:z.literal(1),releaseId:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u),
  sourceCommit:GitSha,sourceTree:GitSha,releaseInventorySha256:Sha,
  policies:z.array(RockdevDgtCollectionPolicyCreateRequestSchema.extend({
    previousPolicySha256:Sha.nullable(),reviewSummary:z.string().trim().min(32).max(4000),
    metadataEvidence:z.array(RockdevDgtPolicyMetadataEvidenceSchema).min(3).max(16),
  }).strict()).min(1).max(2),
}).strict();
const Inventory=z.object({schemaVersion:z.literal("rockdev.oci-release-inventory.v1"),
  source:z.object({commit:GitSha,tree:GitSha}).strict(),
  artifacts:z.array(z.object({role:z.string(),imageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),reference:z.string()}).passthrough()).min(1).max(32),
}).passthrough();
const hash=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
async function boundedBytes(path:string,maximum:number,privateFile=false) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {
    const before=await file.stat();
    if(!before.isFile()||before.size<1||before.size>maximum||(privateFile&&(before.mode&0o077)!==0))
      throw new Error("Release approval input must be a bounded regular file with its required privacy mode");
    const bytes=await file.readFile(),after=await file.stat();
    if(bytes.length!==before.size||before.size!==after.size||before.ino!==after.ino||before.dev!==after.dev||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)
      throw new Error("Release approval evidence changed while reading");
    return bytes;
  } finally {await file.close();}
}

/** Read-only preparation is independently callable before opening a database. */
export async function verifyDgtReleasePolicyPacket(directory:string,input:unknown,inventoryBytes:Uint8Array) {
  const packet=DgtReleasePolicyPacketSchema.parse(input),inventory=Inventory.parse(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(inventoryBytes)));
  if(hash(inventoryBytes)!==packet.releaseInventorySha256||inventory.source.commit!==packet.sourceCommit||inventory.source.tree!==packet.sourceTree)
    throw new Error("Release policy packet differs from its source-bound release inventory");
  const agents=inventory.artifacts.filter(artifact=>artifact.role==="dgt-acquisition-agent");
  // The release authority can publish the same qualified role through its
  // host-local registry. Bind the complete immutable inventory and exact digest,
  // not one historical registry hostname; tags and credentials remain forbidden.
  if(agents.length!==1||!agents[0]!.reference.endsWith(`@${agents[0]!.imageDigest}`)||
    !/^[a-z0-9.-]+(?::[0-9]{1,5})?\/[a-z0-9]+(?:[._/-][a-z0-9]+)*@sha256:[a-f0-9]{64}$/u.test(agents[0]!.reference))
    throw new Error("Release inventory does not identify one exact DGT acquisition image");
  if(new Set(packet.policies.map(row=>row.policy.collectionKey)).size!==packet.policies.length)
    throw new Error("Release policy packet repeats a collection");
  const root=await realpath(directory),requests=[];
  for(const row of packet.policies) {
    if(hash(Buffer.from(canonicalJson(row.policy)))!==row.policySha256)throw new Error("Reviewed policy digest differs from its document");
    if(row.policy.agentImageDigest!==agents[0]!.imageDigest)throw new Error("Reviewed policy targets a different released agent image");
    const approvalEvidence=RockdevDgtReleaseApprovalEvidenceSchema.parse({schemaVersion:1,kind:"RELEASE_OPERATOR",
      releaseId:packet.releaseId,sourceCommit:packet.sourceCommit,sourceTree:packet.sourceTree,releaseInventorySha256:packet.releaseInventorySha256,
      previousPolicySha256:row.previousPolicySha256,reviewSummary:row.reviewSummary,metadataEvidence:row.metadataEvidence});
    if(!approvalEvidence.metadataEvidence.some(item=>item.kind==="LICENSE"&&item.sha256===row.policy.licenseSha256))
      throw new Error("Reviewed licence digest must identify retained licence evidence");
    for(const item of approvalEvidence.metadataEvidence) {
      const bytes=await boundedBytes(join(root,item.fileName),8*1024**2);
      if(bytes.length!==item.byteSize||hash(bytes)!==item.sha256)throw new Error("Retained official policy metadata differs from its evidence digest");
    }
    requests.push(RockdevDgtReleasePolicyCreateRequestSchema.parse({mutationId:row.mutationId,policyId:row.policyId,
      policy:row.policy,policySha256:row.policySha256,approvalEvidence}));
  }
  return {packet,requests};
}

async function main() {
  const args=process.argv.slice(2),credential=process.env.ROCKDEV_DATABASE_URL_FILE;
  if(args.length!==4||args[0]!=="--packet"||args[2]!=="--inventory"||!isAbsolute(args[1]!)||!isAbsolute(args[3]!)||!credential||!isAbsolute(credential))
    throw new Error("Use --packet <absolute JSON> --inventory <absolute final inventory> and the private Rockdev database credential");
  const connectionString=(await boundedBytes(credential,4096,true)).toString("utf8").trim(),url=new URL(connectionString);
  const production=process.env.ROCKDEV_DEPLOYMENT_MODE==="production";
  if(url.protocol!=="postgresql:"||url.pathname!=="/rockdev"||
    (production?(url.hostname!=="database"||url.port!=="5432"||!["rockdev_owner","rockdev_operator"].includes(decodeURIComponent(url.username))):
      (url.hostname!=="127.0.0.1"||url.port!=="55487")))throw new Error("Release approval requires the dedicated Rockdev database boundary");
  if(production&&process.getuid?.()!==0)throw new Error("Production release approval must start at the private credential boundary");
  if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
  const packetPath=resolve(args[1]!);
  const {packet,requests}=await verifyDgtReleasePolicyPacket(dirname(packetPath),
    JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(await boundedBytes(packetPath,4*1024**2))),
    await boundedBytes(resolve(args[3]!),8*1024**2));
  const pool=new pg.Pool({connectionString,max:1,statement_timeout:30000});
  const client=await pool.connect();
  try {
    await client.query("BEGIN");
    const service=new RockdevDgtReleasePolicyService(pool),policies=[];
    for(const request of requests)policies.push(await service.approve(request,client));
    await client.query("COMMIT");
    console.log(JSON.stringify({schemaVersion:1,contract:"topomare.rockdev.dgt-release-policy-receipt.v1",releaseId:packet.releaseId,
      sourceCommit:packet.sourceCommit,sourceTree:packet.sourceTree,releaseInventorySha256:packet.releaseInventorySha256,
      policies:policies.map(({policy,replayed})=>({policyId:policy.policyId,policySha256:policy.policySha256,
        collectionKey:policy.collectionKey,agentImageDigest:policy.agentImageDigest,approvedAt:policy.approvedAt,
        approvalKind:"RELEASE_OPERATOR",replayed}))}));
  } catch(error) {await client.query("ROLLBACK");throw error;} finally {client.release();await pool.end();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(()=>{
  // Driver messages can contain SQL or credentials; the retained input remains reviewable.
  console.error("DGT release policy approval failed: check packet, metadata hashes, release image binding and Rockdev operator permissions");process.exitCode=1;
});
