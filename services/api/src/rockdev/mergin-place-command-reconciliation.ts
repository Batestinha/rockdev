import { createHash,randomUUID } from "node:crypto";
import { canonicalJson,MerginFeatureChangeSchema,Sha256Schema,type MerginDevelopmentPlaceUpsert } from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { MERGIN_NATIVE_GPKG_V1_PROVENANCE,type MerginCeFinalVersion,type MerginCeNativeGpkgV1FinalVersion } from "./mergin-ce-2025-7-3-adapter.js";
import { PlaceCommandExecutionDenied,PlaceCommandPublicationAuthoritySchema } from "./mergin-place-command-publisher.js";
import { placeCommandPublicationInput,placeCommandSelect,type PlaceCommandRow } from "./mergin-place-command-record.js";
import { hasCurrentPlaceCommandAssignment,placeCommandPermissionAllowed,recheckPlaceCommandSource } from "./mergin-place-command-preconditions.js";
import { TerminalPublicationError } from "./mergin-offline-publisher.js";
import { placeCommandMarkerBytes,placeCommandMarkerPath,type MerginPlaceCommandProofReader,
  type PlaceCommandPublication,type PlaceCommandPublicationInput } from "./mergin-place-command-transport.js";

export const PlaceCommandReconciliationAuthoritySchema=PlaceCommandPublicationAuthoritySchema.omit({credential:true}).extend({
  intakeSha256:Sha256Schema,sourceProjectVersion:z.number().int().positive().safe(),
}).strict();
export type PlaceCommandReconciliationAuthority=z.infer<typeof PlaceCommandReconciliationAuthoritySchema>;
export interface PlaceCommandApplicationAuthority {
  authorizeReconciliation(input:{publication:PlaceCommandPublicationInput;intakeSha256:string;sourceProjectVersion:number},
    signal:AbortSignal):Promise<PlaceCommandReconciliationAuthority>;
}
export interface PlaceCommandReconciliationOptions {
  proofReader:MerginPlaceCommandProofReader;
  authority:PlaceCommandApplicationAuthority;
  authorityTimeoutMs?:number;
}
export interface PreparedPlaceCommand {
  input:PlaceCommandPublicationInput;proof:PlaceCommandPublication;change:MerginDevelopmentPlaceUpsert;
  version:MerginCeNativeGpkgV1FinalVersion;
}
export interface AdmittedPlaceCommand extends PreparedPlaceCommand {
  row:PlaceCommandRow;authority?:PlaceCommandReconciliationAuthority;failureCode?:string;failureDetail?:string;
}
export class PlaceCommandReconciliationError extends Error {
  constructor(readonly code:string,message:string) {super(message);}
}
const hash=(value:unknown)=>createHash("sha256").update(canonicalJson(value)).digest("hex");
const fail=(code:string,message:string):never=>{throw new PlaceCommandReconciliationError(code,message);};
const normalizedPoint=(point:{type:"Point";coordinates:number[]}|null)=>point===null?null:
  {type:"Point",coordinates:point.coordinates.map(value=>Number(value.toFixed(9)))};

/** Native proof is read before opening the canonical mutation transaction. */
export class MerginPlaceCommandReconciliation {
  private readonly authorityTimeoutMs:number;
  constructor(private readonly pool:DatabasePool,private readonly options:PlaceCommandReconciliationOptions) {
    this.authorityTimeoutMs=z.number().int().min(250).max(10000).parse(options.authorityTimeoutMs??5000);
  }
  async prepare(projectId:string,version:MerginCeFinalVersion):Promise<PreparedPlaceCommand|undefined> {
    if(version.provenanceKind!==MERGIN_NATIVE_GPKG_V1_PROVENANCE||!["rockdev-field-v2","rockdev-field-v3"].includes(version.fieldSchemaVersion)||
      version.sourceChangeKind!=="UPDATED"||version.publicationMarkers.length!==1||version.changes.length!==1) {
      return fail("command_native_evidence_invalid","Command requires one exact updated field-v2 feature and marker");
    }
    const marker=version.publicationMarkers[0]!;
    if(marker.kind!=="PLACE_COMMAND")return fail("command_native_evidence_invalid","Command marker kind changed");
    const available=await this.pool.query<{available:boolean}>("SELECT to_regclass('rockdev.place_mergin_commands') IS NOT NULL AS available");
    if(!available.rows[0]?.available)return fail("place_command_reconciliation_unavailable","Command ledger is unavailable");
    const row=(await this.pool.query<PlaceCommandRow>(`${placeCommandSelect} WHERE c.id=$1 AND c.source_project_id=$2`,[marker.ledgerId,projectId])).rows[0];
    // Another intake may have finished after the project cursor was read. The
    // locked caller must verify the exact retained replay before returning it.
    if(row&&["applied","quarantined"].includes(row.status))return undefined;
    if(!row||!["publishing","committed"].includes(row.status))return fail("command_publication_not_retained","Native command has no unresolved retained publication attempt");
    const input=placeCommandPublicationInput(row),bytes=placeCommandMarkerBytes(input),targetVersion=input.command.request.expectedSourceProjectVersion+1;
    if(row.provider_namespace!==version.providerNamespace||row.upstream_project_id!==version.upstreamProjectId||row.project_path!==version.projectPath||
      row.mergin_username!==version.merginAuthor||version.projectVersion!==targetVersion||
      (row.source_project_version!==null&&Number(row.source_project_version)!==targetVersion)||
      marker.path!==placeCommandMarkerPath(row.id)||marker.size!==bytes.length||marker.sha1!==createHash("sha1").update(bytes).digest("hex")||
      marker.sha256!==createHash("sha256").update(bytes).digest("hex")) {
      return fail("command_native_evidence_invalid","Native command identity, author, version or marker differs from its retained evidence");
    }
    const parsed=MerginFeatureChangeSchema.safeParse(version.changes[0]);
    if(!parsed.success||parsed.data.operation!=="UPSERT"||parsed.data.entityKind!=="DEVELOPMENT_PLACE") {
      return fail("command_native_evidence_invalid","Command native change is not a valid unified place update");
    }
    const change=parsed.data,result=input.result;
    if(change.featureId!==input.command.source.featureId||change.payload.kind!==result.kind||change.payload.parentFeatureId!==input.parentFeatureId||
      change.payload.name!==result.name||change.payload.aggregateRevision!==result.aggregateRevision||change.payload.geometryRevision!==result.geometryRevision||
      hash(normalizedPoint(change.payload.location))!==hash(result.kind==="BOULDER"?result.location:result.labelPoint)||
      (result.kind!=="BOULDER"&&change.payload.lifecycle!==result.lifecycle)) {
      return fail("command_native_evidence_invalid","Extracted native result differs from the exact retained command");
    }
    const proof=await this.options.proofReader.readPlaceCommandPublication({publication:input,
      providerNamespace:row.provider_namespace,expectedProjectId:row.upstream_project_id,projectPath:row.project_path,
      expectedVersionManifestSha256:version.versionManifestSha256,expectedMerginAuthor:version.merginAuthor,
      expectedGeoPackageSha256:version.sourceGeoPackageSha256});
    if(proof.projectVersion!==targetVersion||proof.author!==version.merginAuthor||proof.sourceGeoPackageSha256!==version.sourceGeoPackageSha256||
      proof.markerSha256!==marker.sha256||hash(proof.observedState)!==hash(result)||proof.recovered!==true) {
      return fail("command_native_evidence_invalid","Native reader did not prove the exact retained command version");
    }
    return {input,proof,change,version};
  }
  /** Caller holds the project publication, spatial mutation and source-route locks. */
  async admit(client:PoolClient,prepared:PreparedPlaceCommand):Promise<AdmittedPlaceCommand> {
    const {input,version,proof}=prepared;
    let row=(await client.query<PlaceCommandRow>(`${placeCommandSelect} WHERE c.id=$1`,[input.command.commandId])).rows[0];
    if(!row||!["publishing","committed"].includes(row.status)||row.request_sha256!==input.command.requestSha256||row.basis_sha256!==input.basisSha256||
      row.mergin_username!==proof.author||row.source_project_id!==input.command.source.projectId) {
      return fail("command_publication_changed","Command publication changed before native intake acquired its project lock");
    }
    let authority:PlaceCommandReconciliationAuthority|undefined,failureCode:string|undefined,failureDetail:string|undefined;
    try {
      const nativeLogin=await recheckPlaceCommandSource(client,input);
      if(nativeLogin!==proof.author)throw new TerminalPublicationError("mergin_source_unavailable","Current native identity differs from the retained author");
      authority=await this.authorize(input,version);
      if(!placeCommandPermissionAllowed(input,authority.permissions,await hasCurrentPlaceCommandAssignment(client,input))) {
        throw new PlaceCommandExecutionDenied("Current command application permission was denied");
      }
    } catch(error) {
      if(error instanceof TerminalPublicationError) {failureCode=error.code;failureDetail=error.message;}
      else if(error instanceof PlaceCommandExecutionDenied) {failureCode="permission_denied";failureDetail=error.message;}
      else throw error;
    }
    // A successful native proof can recover a lost publisher completion using
    // the real intake service actor. Its final reconciliation is required in
    // this same transaction by deferred database constraints.
    if(row.status==="publishing") {
      row=await this.event(client,row,"committed",{recoveredByIntake:true,intakeSha256:version.changesetSha256,
        nativeAuthor:proof.author,sourceGeoPackageSha256:proof.sourceGeoPackageSha256},proof.projectVersion);
      await this.receipt(client,row,"PUBLICATION",prepared,proof.observedState);
    } else {
      const receipt=(await client.query<{source_project_version:string;source_geopackage_sha256:string;marker_sha256:string;observed_state_sha256:string}>(`
        SELECT source_project_version,source_geopackage_sha256,marker_sha256,observed_state_sha256
        FROM rockdev.place_mergin_command_receipts WHERE command_id=$1 AND stage='PUBLICATION'`,[row.id])).rows[0];
      if(!receipt||Number(receipt.source_project_version)!==proof.projectVersion||receipt.source_geopackage_sha256!==proof.sourceGeoPackageSha256||
        receipt.marker_sha256!==proof.markerSha256||receipt.observed_state_sha256!==hash(proof.observedState)) {
        return fail("command_publication_receipt_mismatch","Retained publication receipt differs from the exact proven native version");
      }
    }
    return {...prepared,row,...(authority?{authority}:{}),...(failureCode?{failureCode,failureDetail:failureDetail!}:{})};
  }
  async finish(client:PoolClient,command:AdmittedPlaceCommand,batchId:string):Promise<void> {
    const {input,proof,failureCode}=command;
    const detail={intakeBatchId:batchId,intakeSha256:command.version.changesetSha256,requestSha256:input.command.requestSha256,
      basisSha256:input.basisSha256,authorization:command.authority??null,...(failureCode?{failureCode}:{} )};
    const row=await this.event(client,command.row,failureCode?"quarantined":"applied",detail,proof.projectVersion,failureCode);
    await this.receipt(client,row,"RECONCILIATION",command,failureCode?
      {nativeResult:proof.observedState,disposition:"QUARANTINED",failureCode}:proof.observedState,batchId);
  }
  private async authorize(input:PlaceCommandPublicationInput,version:MerginCeNativeGpkgV1FinalVersion):Promise<PlaceCommandReconciliationAuthority> {
    const signal=AbortSignal.timeout(this.authorityTimeoutMs);let abort=()=>undefined as void;
    const timeout=new Promise<never>((_resolve,reject)=>{abort=()=>reject(new Error("Command reconciliation authority timed out"));signal.addEventListener("abort",abort,{once:true});});
    let result:PlaceCommandReconciliationAuthority;
    try {result=PlaceCommandReconciliationAuthoritySchema.parse(await Promise.race([
      this.options.authority.authorizeReconciliation({publication:input,intakeSha256:version.changesetSha256,sourceProjectVersion:version.projectVersion},signal),timeout]));}
    finally {signal.removeEventListener("abort",abort);}
    const now=Date.now(),issued=Date.parse(result.issuedAt),expires=Date.parse(result.expiresAt);
    if(result.commandId!==input.command.commandId||result.actorUserId!==input.command.actor.subject||result.projectId!==input.command.source.projectId||
      result.requestSha256!==input.command.requestSha256||result.basisSha256!==input.basisSha256||
      result.intakeSha256!==version.changesetSha256||result.sourceProjectVersion!==version.projectVersion||
      issued>now+30000||expires<=now+5000||expires-issued>120000||expires<=issued) {
      throw new Error("Command application authority is stale or belongs to different work");
    }
    return result;
  }
  private async event(client:PoolClient,row:PlaceCommandRow,status:"committed"|"applied"|"quarantined",detail:unknown,version:number,failureCode?:string):Promise<PlaceCommandRow> {
    const event=(await client.query<{id:string;revision:string;recorded_at:Date}>(`INSERT INTO rockdev.place_mergin_command_events
      (id,command_id,revision,previous_event_id,status,actor_service,source_project_version,failure_code,detail,detail_sha256)
      VALUES($1,$2,$3,$4,$5,'mergin-intake',$6,$7,$8,$9) RETURNING id,revision,recorded_at`,
      [randomUUID(),row.id,Number(row.revision)+1,row.event_id,status,version,failureCode??null,detail,hash(detail)])).rows[0];
    if(!event)throw new Error("Command intake event was not retained");
    return {...row,event_id:event.id,revision:event.revision,recorded_at:event.recorded_at,status,source_project_version:String(version)};
  }
  private async receipt(client:PoolClient,row:PlaceCommandRow,stage:"PUBLICATION"|"RECONCILIATION",prepared:PreparedPlaceCommand,observed:unknown,batchId?:string) {
    const {proof}=prepared;
    await client.query(`INSERT INTO rockdev.place_mergin_command_receipts(id,command_id,event_id,stage,source_project_version,intake_batch_id,
      source_geopackage_sha256,marker_sha256,observed_state,observed_state_sha256) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [randomUUID(),row.id,row.event_id,stage,proof.projectVersion,batchId??null,proof.sourceGeoPackageSha256,proof.markerSha256,observed,hash(observed)]);
  }
}
