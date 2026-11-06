import type {GeographyClient} from '@topomare/geography-client';
import type {GeographicSearchSnapshot,MapLayerCatalog} from '@topomare/rockdev-contracts';
import {mapCatalogV4,mapCatalogV5} from '@topomare/rockdev-contracts';
import {freezeOfflineLneg} from './geology-offline-service.js';
import {MapLayerService} from "./map-layer-service.js";
import {discoveryScanCoverage} from "./discovery-progress-service.js";
import { randomUUID } from "node:crypto";
import { NationalMapPackRequestSchema, NationalMapPackStatusSchema,
  type NationalMapPackRequest, type NationalMapPackStatus, type RockdevMapCatalog } from "@topomare/rockdev-contracts";
import { loadGeographicSnapshot, mapDigest, planNationalMapPack } from "@topomare/rockdev-map-delivery";
import type { DatabasePool } from "../database.js";
import { RockdevMapPackError } from "./map-pack-errors.js";
import {ApproachNetworkService} from './approach-network-service.js';

export class NationalMapPackService {
  constructor(private readonly pool:DatabasePool,private readonly catalog?:RockdevMapCatalog,private readonly network?:ApproachNetworkService,private readonly geography?:GeographyClient) {}
  async create(actor:string,input:NationalMapPackRequest):Promise<{pack:NationalMapPackStatus;replayed:boolean}> {
    const request=NationalMapPackRequestSchema.parse(input),digest=mapDigest(request);
    if(request.schemaVersion<8)throw new RockdevMapPackError('source_unavailable','New map downloads require version 8 or later');
    const client=await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:national-pack-admission',0))");
      const prior=await client.query<{id:string;actor_user_id:string;request_sha256:string}>(
        "SELECT id,actor_user_id,request_sha256 FROM rockdev.national_map_pack_requests WHERE request_id=$1",[request.requestId]);
      if(prior.rows[0]) {
        if(prior.rows[0].actor_user_id!==actor||prior.rows[0].request_sha256!==digest)throw new RockdevMapPackError("idempotency_conflict","This download request ID already binds different work");
        await client.query("COMMIT");
        return {pack:await this.readFrom(client,actor,prior.rows[0].id),replayed:true};
      }
      if(!this.catalog||(this.catalog.schemaVersion!==4&&this.catalog.schemaVersion!==5&&this.catalog.schemaVersion!==6))throw new RockdevMapPackError("source_unavailable","The national map source index is unavailable");
      const active=await client.query<{actor_count:string;total:string}>(`SELECT count(*) FILTER(WHERE r.actor_user_id=$1)::text actor_count,count(*)::text total
        FROM rockdev.national_map_pack_requests r JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id WHERE w.state IN ('QUEUED','BUILDING')`,[actor]);
      if(Number(active.rows[0]!.actor_count)>=3||Number(active.rows[0]!.total)>=20)throw new RockdevMapPackError("map_pack_capacity","Map downloads are busy; wait for a pending download to finish");
      const id=randomUUID();let plan;
      const frozen=this.geography?await this.geography.rpc<{geology:Awaited<ReturnType<typeof freezeOfflineLneg>>;search:GeographicSearchSnapshot;layers:MapLayerCatalog;imagery:Awaited<ReturnType<MapLayerService['freezeImagery']>>}>('packs.freeze',[{...request.bounds,revision:request.mapRevision,sourceSha256:request.sourceSha256},request.sourceIds.includes('ortofotos'),request.schemaVersion>=11?request.presentation!.localPublicationRevision:'0']):undefined;
      const geology=frozen?.geology??await freezeOfflineLneg(client,request.bounds);
      try {plan=planNationalMapPack(request.schemaVersion===13?this.catalog:request.schemaVersion===12?mapCatalogV5(this.catalog):mapCatalogV4(this.catalog),request,id,new Date().toISOString(),frozen?.search??await loadGeographicSnapshot(client),
        frozen?.layers??await new MapLayerService(client).catalog({...request.bounds,revision:request.mapRevision,sourceSha256:request.sourceSha256}),
        await discoveryScanCoverage(this.pool,{...request.bounds,zoom:request.maximumZoom},client),geology?.binding,
        request.schemaVersion>=9&&(request.schemaVersion<11||(request.savedSectorIds?.length??0)>0)?await this.network?.freezePack(request.bounds,request.savedSectorIds??[],client,actor):undefined,
        request.schemaVersion>=11?frozen?.imagery??await new MapLayerService(client).freezeImagery(request.bounds,request.presentation!.localPublicationRevision,request.sourceIds.includes('ortofotos')):undefined);}
      catch(error) {throw new RockdevMapPackError("source_unavailable",error instanceof Error?error.message:"The selected map download is unavailable");}
      await client.query(`INSERT INTO rockdev.national_map_pack_requests(id,request_id,actor_user_id,request_sha256,plan,plan_sha256)
        VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[id,request.requestId,actor,digest,JSON.stringify(plan),mapDigest(plan)]);
      for(const network of plan.approachNetworks??[])await client.query(`INSERT INTO rockdev.approach_network_references
        (release_id,reference_kind,reference_id,actor_user_id) VALUES($1,'MAP_PACK',$2,$3)`,[network.binding.releaseId,id,actor]);
      if(geology)await client.query('INSERT INTO rockdev.national_map_pack_geology(pack_id,sha256,packet) VALUES($1,$2,$3)',[id,geology.binding.contextSha256,JSON.stringify(geology.packet)]);
      await client.query("INSERT INTO rockdev.national_map_pack_work(pack_id) VALUES($1)",[id]);
      await client.query("INSERT INTO rockdev.national_map_pack_events(pack_id,event) VALUES($1,'QUEUED')",[id]);
      await client.query("COMMIT");
      return {pack:await this.readFrom(client,actor,id),replayed:false};
    } catch(error) {await client.query("ROLLBACK").catch(()=>undefined);throw error;}
    finally {client.release();}
  }
  async read(actor:string,id:string):Promise<NationalMapPackStatus> { return this.readFrom(this.pool,actor,id); }
  private async readFrom(database: Pick<DatabasePool,"query">,actor:string,id:string):Promise<NationalMapPackStatus> {
    const successor=await database.query<{new_pack_id:string}>(
      'SELECT new_pack_id FROM rockdev.national_map_pack_replans WHERE old_pack_id=$1',[id]);
    if(successor.rows[0])return NationalMapPackStatusSchema.parse({
      ...await this.readFrom(database,actor,successor.rows[0].new_pack_id),replannedFromPackId:id,
    });
    const result=await database.query(`SELECT r.id,r.request_id,r.plan->'request' request,r.requested_at,
      jsonb_array_length(r.plan->'files') total_files,w.state,w.completed_files,w.failure_code,
      p.file_name,p.sha256,p.byte_size,p.expires_at FROM rockdev.national_map_pack_requests r
      JOIN rockdev.national_map_pack_work w ON w.pack_id=r.id LEFT JOIN rockdev.national_map_pack_publications p ON p.pack_id=r.id
      WHERE r.id=$1 AND r.actor_user_id=$2 AND r.plan->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13')`,[id,actor]);
    const row=result.rows[0];if(!row)throw new RockdevMapPackError("map_pack_not_found","This map download was not found");
    const expired=row.expires_at&&new Date(row.expires_at).getTime()<=Date.now();
    return NationalMapPackStatusSchema.parse({schemaVersion:row.request.schemaVersion,packId:id,requestId:row.request_id,
      state:expired?"EXPIRED":row.state,catalogVersion:row.request.catalogVersion,bounds:row.request.bounds,
      completedFiles:row.completed_files,totalFiles:row.total_files,requestedAt:row.requested_at.toISOString(),
      expiresAt:row.expires_at?.toISOString()??null,fileName:row.state==="READY"&&!expired?row.file_name:null,
      sha256:row.state==="READY"&&!expired?row.sha256:null,byteSize:Number(row.byte_size??0),failureCode:row.failure_code});
  }
}
