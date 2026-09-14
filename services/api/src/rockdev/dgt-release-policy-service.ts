import {createHash} from "node:crypto";
import {canonicalJson,RockdevDgtCollectionPolicySchema,RockdevDgtCollectionPolicyDocumentSchema,
  RockdevDgtReleasePolicyCreateRequestSchema,type RockdevDgtCollectionPolicy,
  type RockdevDgtReleasePolicyCreateRequest} from "@topomare/rockdev-contracts";
import type {DatabasePool} from "../database.js";
import type {PoolClient} from "pg";
import {RockdevDgtAcquisitionService,RockdevDgtAcquisitionError} from "./dgt-acquisition-service.js";

const digest=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
function document(policy:RockdevDgtCollectionPolicy) {
  return RockdevDgtCollectionPolicyDocumentSchema.parse({schemaVersion:1,collectionKey:policy.collectionKey,
    collectionId:policy.collectionId,providerCatalogSha256:policy.providerCatalogSha256,
    allowedAssetKeys:policy.allowedAssetKeys,allowedOrigins:policy.allowedOrigins,allowedPathPrefixes:policy.allowedPathPrefixes,
    gdalProfile:policy.gdalProfile,licenseSha256:policy.licenseSha256,attribution:policy.attribution,agentImageDigest:policy.agentImageDigest});
}
export function equivalentDgtDeliveryPolicy(left:RockdevDgtCollectionPolicy,right:RockdevDgtCollectionPolicy) {
  const a=document(left),b=document(right);
  return canonicalJson({...a,agentImageDigest:null})===canonicalJson({...b,agentImageDigest:null});
}

/** Called by the release operator after it verifies the source-bound inventory
 * and retained metadata. There is no unauthenticated HTTP approval endpoint. */
export class RockdevDgtReleasePolicyService {
  constructor(private readonly pool:DatabasePool) {}
  async approve(input:RockdevDgtReleasePolicyCreateRequest,client?:PoolClient) {
    const request=RockdevDgtReleasePolicyCreateRequestSchema.parse(input);
    if(digest(request.policy)!==request.policySha256)
      throw new RockdevDgtAcquisitionError("configuration_digest_mismatch","release policy digest differs from its document");
    const c=client??await this.pool.connect();
    try {
      if(!client)await c.query("BEGIN");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev:dgt-policy:${request.policy.collectionKey}`]);
      const previous=request.approvalEvidence.previousPolicySha256;
      if(previous) {
        const row=(await c.query<{collection_key:string;provider_collection_id:string}>(
          "SELECT collection_key,provider_collection_id FROM rockdev.dgt_collection_policies WHERE policy_sha256=$1",[previous])).rows[0];
        if(row?.collection_key!==request.policy.collectionKey||row.provider_collection_id!==request.policy.collectionId)
          throw new RockdevDgtAcquisitionError("policy_drift","release approval must identify the previous policy for this collection");
      } else {
        const prior=await c.query("SELECT id FROM rockdev.dgt_collection_policies WHERE collection_key=$1 AND policy_sha256<>$2 LIMIT 1",[request.policy.collectionKey,request.policySha256]);
        if(prior.rowCount)throw new RockdevDgtAcquisitionError("policy_drift","an existing collection requires explicit previous-policy evidence");
      }
      const requestSha=digest(request);
      const result=await c.query(`INSERT INTO rockdev.dgt_collection_policies(id,mutation_id,collection_key,provider_collection_id,
        provider_catalog_sha256,allowed_asset_keys,allowed_origins,allowed_path_prefixes,gdal_profile,license_sha256,attribution,
        agent_image_digest,policy_document,policy_sha256,request_sha256,approved_by,approval_evidence)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NULL,$16) ON CONFLICT DO NOTHING`,[
        request.policyId,request.mutationId,request.policy.collectionKey,request.policy.collectionId,request.policy.providerCatalogSha256,
        JSON.stringify(request.policy.allowedAssetKeys),JSON.stringify(request.policy.allowedOrigins),JSON.stringify(request.policy.allowedPathPrefixes),
        request.policy.gdalProfile,request.policy.licenseSha256,request.policy.attribution,request.policy.agentImageDigest,
        JSON.stringify(request.policy),request.policySha256,requestSha,JSON.stringify(request.approvalEvidence)]);
      const retained=(await c.query<{id:string;request_sha256:string;approved_by:string|null}>(
        "SELECT id,request_sha256,approved_by FROM rockdev.dgt_collection_policies WHERE id=$1 OR (approved_by IS NULL AND mutation_id=$2)",[request.policyId,request.mutationId])).rows;
      if(retained.length!==1||retained[0]?.id!==request.policyId||retained[0].request_sha256!==requestSha||retained[0].approved_by!==null)
        throw new RockdevDgtAcquisitionError("idempotency_conflict","release approval identifiers already bind other evidence");
      const policy=RockdevDgtCollectionPolicySchema.parse(await new RockdevDgtAcquisitionService(this.pool).retainedPolicy(request.policyId,c));
      if(!client)await c.query("COMMIT");return {policy,replayed:result.rowCount===0};
    } catch(error) {if(!client)await c.query("ROLLBACK");throw error;} finally {if(!client)c.release();}
  }
}

/** Only explicit release approval chains may change the executing image. The
 * original inventory, policy and byte digest remain retained and unchanged. */
export async function dgtPolicyForImage(pool:DatabasePool,id:string,imageDigest:string|undefined,client:Pick<DatabasePool,"query">=pool) {
  const service=new RockdevDgtAcquisitionService(pool),raw=await service.retainedPolicy(id,client);
  if(!raw)return undefined;
  const original=RockdevDgtCollectionPolicySchema.parse(raw);
  if(!imageDigest||original.agentImageDigest===imageDigest)return original;
  const candidates=await client.query<{id:string}>(`SELECT id FROM rockdev.dgt_collection_policies
    WHERE collection_key=$1 AND agent_image_digest=$2 AND approved_by IS NULL
    ORDER BY approved_at DESC,id LIMIT 16`,[original.collectionKey,imageDigest]);
  for(const candidate of candidates.rows) {
    const current=RockdevDgtCollectionPolicySchema.parse(await service.retainedPolicy(candidate.id,client));
    let node=current;const visited=new Set<string>();
    for(let depth=0;depth<32;depth++) {
      if(visited.has(node.policySha256)||!equivalentDgtDeliveryPolicy(original,node))break;
      if(node.policySha256===original.policySha256)return current;
      visited.add(node.policySha256);
      const previous=node.approvalEvidence?.previousPolicySha256;if(!previous)break;
      const parent=(await client.query<{id:string}>("SELECT id FROM rockdev.dgt_collection_policies WHERE policy_sha256=$1",[previous])).rows[0];
      if(!parent)break;
      node=RockdevDgtCollectionPolicySchema.parse(await service.retainedPolicy(parent.id,client));
    }
  }
  return undefined;
}
