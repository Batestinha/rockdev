import { z } from "zod";
import {
  canonicalJson, UuidSchema, RockdevLnegPrepareRequestSchema, RockdevLnegPreparedInputSchema,
  RockdevLnegPublicationResponseSchema, RockdevLnegInputHistorySchema, RockdevLnegExperimentHistorySchema,
  RockdevLnegContextHistorySchema, RockdevLnegHistoryQuerySchema, RockdevLnegContextSourceRegistrationRequestSchema,
  RockdevLnegContextFeatureBatchImportSchema, RockdevLnegCurrentPublicationSchema, RockdevLnegContextReleaseSchema,
  type RockdevLnegPrepareRequest, type RockdevLnegPreparedInput, type RockdevLnegCurrentExperiment,
} from "@topomare/rockdev-contracts";
import { detectorJson } from "./detector-generation-api.js";

const prefix = "/v3/rockdev/detector/";
const post = (value: unknown): RequestInit => ({ method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(value) });
async function checkedInput(raw: unknown): Promise<RockdevLnegPreparedInput> {
  const result=RockdevLnegPreparedInputSchema.parse(raw);
  const digest=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(result.input)));
  const sha=[...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,"0")).join("");
  if (sha!==result.inputSha256) throw new Error("Prepared experiment differs from its retained digest");
  return result;
}
export async function lnegStatus(signal?: AbortSignal) {
  return z.object({enabled:z.boolean()}).strict().parse(await detectorJson(`${prefix}lneg-status`,{signal:signal??null}));
}
export async function lnegHistory(kind:"inputs"|"experiments"|"contexts", beforeId?: string, signal?: AbortSignal) {
  const query=RockdevLnegHistoryQuerySchema.parse({beforeId});
  const name=kind==="inputs"?"lneg-training-inputs":kind==="experiments"?"lneg-shadow-experiments":"lneg-context-feature-batches";
  const data=await detectorJson(`${prefix}${name}?limit=${query.limit}${query.beforeId?`&beforeId=${query.beforeId}`:""}`,{signal:signal??null});
  const result=kind==="inputs"?RockdevLnegInputHistorySchema.parse(data):kind==="experiments"?RockdevLnegExperimentHistorySchema.parse(data):RockdevLnegContextHistorySchema.parse(data);
  const ids="inputs"in result?result.inputs.map(row=>row.experimentId):"experiments"in result?result.experiments.map(row=>row.experiment.experimentId):result.batches.map(row=>row.batchId);
  if(ids.length>query.limit || ids.some((id,index)=>(query.beforeId&&id>=query.beforeId)||(index>0&&ids[index-1]!<=id)) ||
    (result.nextBeforeId!==null&&result.nextBeforeId!==ids.at(-1))) throw new Error("Experiment history differs from the requested cursor");
  return result;
}
export async function prepareLnegExperiment(input: RockdevLnegPrepareRequest) {
  const request=RockdevLnegPrepareRequestSchema.parse(input);
  const result=await checkedInput(await detectorJson(`${prefix}lneg-training-inputs`,post(request),64*1_048_576));
  for (const key of ["trainingReceiptId","generationProfileId","candidateRunId","contextReleaseId","featureBatchId"] as const) {
    if(result.input.basis[key]!==request[key]) throw new Error("Prepared experiment belongs to another reviewed input");
  }
  if(result.input.regularization!==request.regularization) throw new Error("Prepared experiment uses different regularization");
  return result;
}
export async function loadLnegInput(id: string) {
  const result=await checkedInput(await detectorJson(`${prefix}lneg-training-inputs/${UuidSchema.parse(id)}`,undefined,64*1_048_576));
  if(result.input.experimentId!==id) throw new Error("Prepared input belongs to another experiment");
  return result;
}
export async function runLnegExperiment(input: RockdevLnegPreparedInput) {
  const id=UuidSchema.parse(input.input.experimentId);
  const result=RockdevLnegPublicationResponseSchema.parse(await detectorJson(`${prefix}lneg-training-inputs/${id}/run`,post({})));
  if(result.experiment.experimentId!==id || result.experiment.inputSha256!==input.inputSha256) throw new Error("Publication belongs to another prepared experiment");
  return result;
}
export async function loadLnegPublication(experiment: RockdevLnegCurrentExperiment) {
  const result=RockdevLnegCurrentPublicationSchema.parse(await detectorJson(
    `${prefix}lneg-shadow-experiments/${UuidSchema.parse(experiment.experimentId)}`,undefined,64*1_048_576));
  if(canonicalJson(result.experiment)!==canonicalJson(experiment)) throw new Error("Publication differs from the selected experiment");
  return result;
}
export async function importLnegFile(kind:"source"|"batch"|"publication", file:File) {
  const maximum=kind==="source"?262_144:kind==="batch"?256*1_048_576:64*1_048_576;
  if(file.size<2 || file.size>maximum) throw new Error(`The selected file exceeds the ${maximum.toLocaleString()} byte import limit`);
  const raw:unknown=JSON.parse(await file.text());
  if(kind==="source") {
    const request=RockdevLnegContextSourceRegistrationRequestSchema.parse(raw);
    const result=z.object({contextRelease:RockdevLnegContextReleaseSchema,replayed:z.boolean()}).strict().parse(
      await detectorJson(`${prefix}lneg-context-sources`,post(request)));
    if(canonicalJson(result.contextRelease)!==canonicalJson(request.release)) throw new Error("Source acknowledgement differs from the reviewed source");
    return result.replayed;
  }
  if(kind==="batch") {
    const request=RockdevLnegContextFeatureBatchImportSchema.parse(raw);
    const result=z.object({batchId:UuidSchema,featureCount:z.number().int().positive(),replayed:z.boolean()}).strict().parse(
      await detectorJson(`${prefix}lneg-context-feature-batches`,post(request)));
    if(result.batchId!==request.batchId || result.featureCount!==request.features.length) throw new Error("Batch acknowledgement differs from the reviewed batch");
    return result.replayed;
  }
  const request=RockdevLnegCurrentPublicationSchema.parse(raw);
  const result=RockdevLnegPublicationResponseSchema.parse(await detectorJson(`${prefix}lneg-shadow-experiments`,post(request)));
  if(canonicalJson(result.experiment)!==canonicalJson(request.experiment)) throw new Error("Publication acknowledgement differs from the reviewed experiment");
  return result.replayed;
}
