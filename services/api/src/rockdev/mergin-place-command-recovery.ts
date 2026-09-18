import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { NonEmptyIdentifierSchema,UuidSchema } from "@topomare/rockdev-contracts";
import type { DatabasePool } from "../database.js";
import { merginProjectPublishLock } from "./mergin-offline-publisher.js";
import { PlaceCommandNonpublicationRequestSchema, placeCommandProofSha256, validatePlaceCommandNonpublicationProof,
  type MerginPlaceCommandNonpublicationReader, type PlaceCommandNonpublicationProof } from "./mergin-place-command-nonpublication.js";

interface RecoveryRow {
  id:string;source_project_id:string;source_feature_id:string;expected_source_project_version:string;request_sha256:string;basis_sha256:string;
  provider_namespace:string;upstream_project_id:string;project_path:string;event_id:string;revision:string;status:string;
}
const select=`SELECT c.id,c.source_project_id,c.source_feature_id,c.expected_source_project_version,c.request_sha256,c.basis_sha256,
  p.provider_namespace,p.upstream_project_id,p.project_path,s.id AS event_id,s.revision,s.status
  FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
  JOIN rockdev.mergin_projects p ON p.id=c.source_project_id WHERE c.id=$1`;
const requestFor=(row:RecoveryRow)=>PlaceCommandNonpublicationRequestSchema.parse({commandId:row.id,sourceProjectId:row.source_project_id,
  sourceFeatureId:row.source_feature_id,expectedSourceProjectVersion:Number(row.expected_source_project_version),requestSha256:row.request_sha256,
  basisSha256:row.basis_sha256,providerNamespace:row.provider_namespace,expectedProjectId:row.upstream_project_id,projectPath:row.project_path});
export type PlaceCommandRecoveryResult={status:"IDLE"}|{status:"PENDING";commandId:string}|{
  status:"FAILED";commandId:string;failureCode:"native_version_consumed";conflictingProjectVersion:number};

/** Resolve only retained publishing attempts. This service never publishes or applies a native change. */
export class MerginPlaceCommandRecoveryService {
  private afterCommandId:string|null=null;
  constructor(private readonly pool:DatabasePool,private readonly reader:MerginPlaceCommandNonpublicationReader) {}
  /** One bounded recovery per poll cycle; rotate past unresolved work, including disabled projects. */
  async recoverNext(providerNamespace:string):Promise<PlaceCommandRecoveryResult> {
    const selection={text:`SELECT c.id FROM rockdev.place_mergin_commands c
      JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id
      JOIN rockdev.mergin_projects p ON p.id=c.source_project_id
      WHERE p.provider_namespace=$1 AND p.field_schema_version IN ('rockdev-field-v3','rockdev-field-v4') AND s.status='publishing' AND s.revision<10000
      ORDER BY CASE WHEN $2::uuid IS NULL OR c.id>$2 THEN 0 ELSE 1 END,c.id LIMIT 1`,
      values:[NonEmptyIdentifierSchema.parse(providerNamespace),this.afterCommandId],query_timeout:15000};
    const selected=await this.pool.query<{id:string}>(selection);
    const row=selected.rows[0];if(!row)return {status:"IDLE"};
    this.afterCommandId=row.id;
    return this.recover(row.id);
  }
  async recover(rawCommandId:string):Promise<PlaceCommandRecoveryResult> {
    const commandId=UuidSchema.parse(rawCommandId),client=await this.pool.connect();
    let projectId:string|undefined;
    try {
      await this.begin(client);
      const candidate=(await client.query<RecoveryRow>(select,[commandId])).rows[0];
      await client.query("COMMIT");
      if(!candidate||candidate.status!=="publishing"||Number(candidate.revision)>=10000)return {status:"IDLE"};
      const locked=await client.query<{locked:boolean}>("SELECT pg_try_advisory_lock(hashtextextended($1::text,0)) AS locked",
        [merginProjectPublishLock(candidate.source_project_id)]);
      if(!locked.rows[0]?.locked)return {status:"IDLE"};
      projectId=candidate.source_project_id;
      await this.begin(client);
      const retained=(await client.query<RecoveryRow>(select,[commandId])).rows[0];
      await client.query("COMMIT");
      if(!retained||retained.status!=="publishing"||retained.source_project_id!==projectId||Number(retained.revision)>=10000)return {status:"IDLE"};
      let proof:PlaceCommandNonpublicationProof;
      try {
        const request=requestFor(retained),evidence=await this.reader.readPlaceCommandNonpublication(request);
        if(evidence===null)return {status:"PENDING",commandId};
        proof=validatePlaceCommandNonpublicationProof(evidence,request);
      } catch {
        // Missing versions, native outages and contradictory evidence prove no terminal outcome.
        return {status:"PENDING",commandId};
      }
      await this.begin(client);
      const current=(await client.query<RecoveryRow>(select,[commandId])).rows[0];
      if(!current||current.event_id!==retained.event_id)return {status:"IDLE"};
      validatePlaceCommandNonpublicationProof(proof,requestFor(current));
      const eventId=randomUUID(),proofSha256=placeCommandProofSha256(proof),conflictingProjectVersion=proof.request.expectedSourceProjectVersion+1;
      const detail={failureCode:"native_version_consumed",nonpublicationProofSha256:proofSha256,conflictingProjectVersion};
      await client.query(`INSERT INTO rockdev.place_mergin_command_events
        (id,command_id,revision,previous_event_id,status,actor_service,failure_code,detail,detail_sha256)
        VALUES($1,$2,$3,$4,'failed','mergin-intake','native_version_consumed',$5,$6)`,
        [eventId,commandId,Number(current.revision)+1,current.event_id,detail,placeCommandProofSha256(detail)]);
      await client.query(`INSERT INTO rockdev.place_mergin_command_nonpublication_receipts
        (id,command_id,event_id,conflicting_project_version,proof,proof_sha256) VALUES($1,$2,$3,$4,$5,$6)`,
        [randomUUID(),commandId,eventId,conflictingProjectVersion,proof,proofSha256]);
      await client.query("COMMIT");
      return {status:"FAILED",commandId,failureCode:"native_version_consumed",conflictingProjectVersion};
    } finally {
      let connectionError:Error|undefined;
      try {
        await client.query("ROLLBACK");
        if(projectId)await client.query("SELECT pg_advisory_unlock(hashtextextended($1::text,0))",[merginProjectPublishLock(projectId)]);
      } catch(error) {connectionError=error instanceof Error?error:new Error("Command recovery connection cleanup failed");}
      finally {client.release(connectionError);}
    }
  }
  private async begin(client:PoolClient) {
    await client.query("BEGIN");await client.query("SET LOCAL statement_timeout='15s'");await client.query("SET LOCAL lock_timeout='5s'");
  }
}
