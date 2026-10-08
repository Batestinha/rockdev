import { createHash, randomUUID } from "node:crypto";
import {
  CatalogCharacteristicV3Schema,
  CatalogProposalStateSchema,
  CatalogProposalEnvelopeV4Schema, CatalogProposalEnvelopeV5Schema,CatalogProposalEnvelopeV6Schema,
  CATALOG_PROPOSAL_V4_CONTRACT,
  CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_SHA256,
  CHARACTERISTIC_REGISTRY_VERSION,
  GeoJsonPointSchema,
  RockdevPlacePromotionV2RequestSchema, RockdevPlacePromotionV5RequestSchema,RockdevPlacePromotionV6RequestSchema,
  RockdevPlacePromotionSnapshotV4Schema, RockdevPlacePromotionSnapshotV5Schema,RockdevPlacePromotionSnapshotV6Schema,
  RockdevRetainedPlacePromotionSnapshotSchema,
  RockdevPlacePromotionSubmitRequestSchema,
  RockdevPlacePromotionSubmissionResponseSchema,
  RockdevPromotionPlaceV4Schema as RockdevPromotionPlaceSchema,
  UuidSchema,
  canonicalJson,
  PlacePromotionReadinessSchema,PlacePromotionHistorySchema,
  type CatalogProposalEnvelopeV4, type CatalogProposalEnvelopeV5,type CatalogProposalEnvelopeV6,
  type RockdevRetainedPlacePromotionSnapshot,
  type RockdevPlacePromotionV2Request, type RockdevPlacePromotionV5Request,type RockdevPlacePromotionV6Request,
  type RockdevPlacePromotionSubmitRequest,
  type RockdevPlacePromotionSubmissionResponse,
  type RockdevPromotionPlaceV4 as RockdevPromotionPlace,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { derivePlacePromotionMedia, loadPlacePromotionMedia } from "./promotion-media.js";
import {loadPlacePromotionAccess} from "./promotion-access.js";
import {loadPlacePromotionSharedAccess, PromotionSharedAccessError} from "./promotion-shared-access.js";
import {loadPlacePromotionSharedAccessV3,PromotionSharedAccessV3Error} from './promotion-shared-access-v3.js';
async function loadSharedAccess(...args:Parameters<typeof loadPlacePromotionSharedAccess>) {
  try {return await loadPlacePromotionSharedAccess(...args);} catch(error) {
    if(error instanceof PromotionSharedAccessError)throw new RockdevPromotionError('snapshot_not_ready',error.message);
    throw error;
  }
}
async function loadSharedAccessV3(...args:Parameters<typeof loadPlacePromotionSharedAccessV3>){
  try{return await loadPlacePromotionSharedAccessV3(...args);}catch(error){
    if(error instanceof PromotionSharedAccessV3Error)throw new RockdevPromotionError('snapshot_not_ready',error.message);
    throw error;
  }
}
import {
  RockdevCatalogProposalConflictError,
  RockdevCatalogProposalUnavailableError,
  type RockdbRequestCredential,
  type RockdevCatalogProposalSubmitter,
} from "./catalog-proposal-boundary.js";


export type RockdevPromotionErrorCode =
  | "permission_denied"
  | "place_not_found"
  | "snapshot_not_found"
  | "snapshot_not_ready"
  | "snapshot_integrity_failed"
  | "snapshot_reviewer_mismatch"
  | "aggregate_revision_conflict"
  | "snapshot_review_mismatch"
  | "idempotency_conflict"
  | "rockdb_unavailable";

export class RockdevPromotionError extends Error {
  constructor(
    readonly code: RockdevPromotionErrorCode,
    message: string,
    readonly accessReason?: string,
    readonly counts?:{includedBoulders:number;excludedBoulders:number},
  ) {
    super(message);
  }
}

interface PromotionV2ContainerRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: RockdevPromotionPlace["lifecycle"];
  label_point: unknown;
  footprint: unknown;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  aggregate_revision: string;
  geometry_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  updated_at: Date;
  tombstoned_at: Date | null;
}

interface PromotionV2BoulderRow {
  id: string;
  parent_place_id: string | null;
  depth: number;
  name: string;
  lifecycle: RockdevPromotionPlace["lifecycle"];
  location: unknown | null;
  position_source: "MANUAL" | "GPS" | "MERGIN" | "DETECTOR" | null;
  aggregate_revision: string;
  geometry_revision: string;
  creation_origin: "DIRECT" | "MERGIN" | "DETECTOR";
  updated_at: Date;
  archived_at: Date | null;
  tombstoned_at: Date | null;
}

interface PromotionV2Graph {
  selectedKind: "CONTAINER" | "BOULDER";
  selectedAggregateRevision: number;
  ancestors: Array<{ place: RockdevPromotionPlace; updatedAt: Date }>;
  subtree: Array<{ place: RockdevPromotionPlace; updatedAt: Date }>;
  includedBoulders: number;
  excludedBoulders: number;
  eligibilitySha256: string;
}

interface PlaceCharacteristicRow {
  subject_id:string;
  key:string;
  value_schema_version:number;
  payload:unknown;
}

function safeInteger(value: string | number, label: string): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`${label} exceeds the supported integer range`);
  }
  return parsed;
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export class RockdevPromotionService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly catalogProposals: RockdevCatalogProposalSubmitter,
  ) {}

  async readiness(actorUserId:string,placeId:string,scope:"ALL"|"APPROACHES"="ALL",version:4|5|6=4) {
    UuidSchema.parse(placeId);await this.requireCurate(UuidSchema.parse(actorUserId));
    const client=await this.pool.connect();
    let graph:PromotionV2Graph|undefined;
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=8000');
      graph=await this.loadPlacePromotionGraph(client,placeId,false,scope);
      const media=derivePlacePromotionMedia(await loadPlacePromotionMedia(client,
        scope==='APPROACHES'?[]:graph.subtree.filter(row=>row.place.kind==='BOULDER').map(row=>row.place.placeId),false),'MEMBERS');
      const ordered=[...graph.ancestors,...graph.subtree];
      const promotionAccess=version===6?await loadSharedAccessV3(client,ordered.map(row=>row.place),false):
        version===5?await loadSharedAccess(client,ordered.map(row=>row.place),false):
        await loadPlacePromotionAccess(client,ordered.map(row=>row.place.placeId),false);
      const places=ordered.length,changes=places+media.changes.length+promotionAccess.changes.length;
      const provenance=places+media.provenance.length+promotionAccess.provenance.length;
      const blockers=changes>80||provenance>100?[{code:'proposal_limit',message:'Choose a smaller subtree; this proposal exceeds the RockDB limit.'}]:[];
      await client.query('COMMIT');
      return PlacePromotionReadinessSchema.parse({placeId,ready:!blockers.length,blockers,places,photos:media.media.photos.length,
        verifiedTopos:media.media.exports.length,changes,includedBoulders:graph.includedBoulders,
        excludedBoulders:graph.excludedBoulders,checkedAt:new Date().toISOString()});
    }catch(error){await client.query('ROLLBACK');
      if(error instanceof RockdevPromotionError&&error.code==='snapshot_not_ready')return PlacePromotionReadinessSchema.parse({
        placeId,ready:false,blockers:[{code:error.code,message:error.message}],places:0,photos:0,verifiedTopos:0,
        changes:0,includedBoulders:error.counts?.includedBoulders??graph?.includedBoulders??0,
        excludedBoulders:error.counts?.excludedBoulders??graph?.excludedBoulders??0,checkedAt:new Date().toISOString()});
      throw error;
    }finally{client.release();}
  }

  async history(actorUserId:string,placeId:string,version:4|5|6=4) {
    UuidSchema.parse(placeId);await this.requireCurate(UuidSchema.parse(actorUserId));
    const result=await this.pool.query(`SELECT s.id,s.sealed_at,s.selected_aggregate_revision,s.actor_user_id,
      s.canonical_payload->>'visibility' visibility,(s.canonical_payload->>'schemaVersion')::int version,
      jsonb_array_length(s.canonical_payload->'subtree') places,
      jsonb_array_length(coalesce(s.canonical_payload->'media'->'photos','[]')) photos,
      jsonb_array_length(coalesce(s.canonical_payload->'media'->'exports','[]')) topos,
      r.proposal_id,r.submitted_at FROM rockdev.place_promotion_snapshots_v2 s
      LEFT JOIN rockdev.place_catalog_submissions_v2 r ON r.snapshot_id=s.id
      WHERE s.selected_container_place_id=$1 OR s.selected_boulder_id=$1 ORDER BY s.sealed_at DESC,s.id DESC LIMIT 101`,[placeId]);
    return PlacePromotionHistorySchema.parse({placeId,truncated:result.rows.length>100,snapshots:result.rows.slice(0,100).map(r=>({
      snapshotId:r.id,sealedAt:r.sealed_at.toISOString(),revision:Number(r.selected_aggregate_revision),visibility:r.visibility,
      places:r.places,photos:r.photos,verifiedTopos:r.topos,canResume:r.actor_user_id===actorUserId&&r.version===version&&!r.proposal_id,
      historical:r.version!==version,catalogProposalId:r.proposal_id,submittedAt:r.submitted_at?.toISOString()??null}))});
  }

  async createPlaceSnapshot(
    actorUserIdInput: string,
    requestInput:RockdevPlacePromotionV2Request|RockdevPlacePromotionV5Request|RockdevPlacePromotionV6Request,
    version:4|5|6=4,
  ): Promise<RockdevRetainedPlacePromotionSnapshot> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const request=version===6?RockdevPlacePromotionV6RequestSchema.parse(requestInput):
      version===5?RockdevPlacePromotionV5RequestSchema.parse(requestInput):RockdevPlacePromotionV2RequestSchema.parse(requestInput);
    const scope=RockdevPlacePromotionV5RequestSchema.shape.scope.parse("scope" in request?request.scope:"ALL");
    await this.requireCurate(actorUserId);
    const requestSha256 = digest({schemaVersion:version,request});
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      const replay = await client.query<{
        request_sha256: string;
        canonical_payload: unknown;
        snapshot_sha256: string;
      }>(`
        SELECT request_sha256, canonical_payload, snapshot_sha256
        FROM rockdev.place_promotion_snapshots_v2
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256 ||
            digest(replay.rows[0].canonical_payload) !== replay.rows[0].snapshot_sha256) {
          throw new RockdevPromotionError(
            "idempotency_conflict",
            "place promotion mutation ID already binds different work",
          );
        }
        const response=(version===6?RockdevPlacePromotionSnapshotV6Schema:
          version===5?RockdevPlacePromotionSnapshotV5Schema:RockdevPlacePromotionSnapshotV4Schema).parse({
          ...(replay.rows[0].canonical_payload as object),
          snapshotSha256: replay.rows[0].snapshot_sha256,
        });
        await client.query("COMMIT");
        return response;
      }

      const graph = await this.loadPlacePromotionGraph(client, request.selectedPlaceId, true,scope);
      if (graph.selectedAggregateRevision !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "aggregate_revision_conflict",
          "selected place changed after promotion review",
        );
      }
      const ordered = [...graph.ancestors, ...graph.subtree];
      if (ordered.length > 80) {
        throw new RockdevPromotionError(
          "snapshot_not_ready",
          "selected place subtree exceeds the RockDB proposal limit of 80 places",
        );
      }
      const included = new Set(ordered.map((entry) => entry.place.placeId));
      const promotionAccess=version===6?await loadSharedAccessV3(client,ordered.map(entry=>entry.place),true):
        version===5?await loadSharedAccess(client,ordered.map(entry=>entry.place),true):
        await loadPlacePromotionAccess(client,ordered.map(entry=>entry.place.placeId),true);
      const changes:Array<CatalogProposalEnvelopeV6['changes'][number]|CatalogProposalEnvelopeV5['changes'][number]|
        CatalogProposalEnvelopeV4['changes'][number]>=ordered.map(({place})=>({
        entityKind: "PLACE" as const,
        localRef: `place:${place.placeId}`,
        ...("placeTarget" in promotionAccess?promotionAccess.placeTarget(place):{}),
        placeKind: place.kind,
        ...(place.parentPlaceId && included.has(place.parentPlaceId)
          ? { parent: { kind: "SOURCE" as const, localRef: `place:${place.parentPlaceId}` } }
          : {}),
        name: place.name,
        aliases: [],
        ...(place.kind === "BOULDER" && place.location ? { location: place.location } : {}),
        characteristics:place.characteristics,
        visibility: request.visibility,
      }));
      const media = derivePlacePromotionMedia(await loadPlacePromotionMedia(client,
        scope==="APPROACHES"?[]:graph.subtree.filter(entry => entry.place.kind === "BOULDER").map(entry => entry.place.placeId),true),request.visibility);
      changes.push(...media.changes);
      // Both envelope versions validate their own strict access family below.
      changes.push(...promotionAccess.changes);
      if (changes.length > 80 || ordered.length + media.provenance.length + promotionAccess.provenance.length > 100) {
        throw new RockdevPromotionError("snapshot_not_ready","selected hierarchy and media exceed the RockDB proposal limit");
      }
      const snapshotId = randomUUID();
      const envelope=(version===6?CatalogProposalEnvelopeV6Schema:
        version===5?CatalogProposalEnvelopeV5Schema:CatalogProposalEnvelopeV4Schema).parse({
        schemaVersion: version,
        contract:version===6?'topomare.rockdb.catalog-proposal.v6':version===5?'topomare.rockdb.catalog-proposal.v5':CATALOG_PROPOSAL_V4_CONTRACT,
        characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,
          version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},
        sourceSystem: "ROCKDEV",
        sourceRecordId: `place:${request.selectedPlaceId}`,
        sourceVersion: `aggregate:${request.expectedAggregateRevision}:snapshot:${snapshotId}`,
        idempotencyKey: `rockdev-place-promotion:${snapshotId}`,
        submittedByUserId: actorUserId,
        changes,
        provenance: [...ordered.map(({ place, updatedAt }) => ({
          kind: "FIELD_OBSERVATION" as const,
          reference: `rockdev:place:${place.placeId}:geometry:${place.geometryRevision}`,
          observedAt: updatedAt.toISOString(),
        })), ...media.provenance,...promotionAccess.provenance],
      });
      const sealedAt = new Date().toISOString();
      if(Buffer.byteLength(JSON.stringify(envelope))>2_000_000)
        throw new RockdevPromotionError('snapshot_not_ready','Choose a smaller hierarchy or approach geometry; this proposal exceeds the RockDB HTTP limit.');
      const canonicalPayload = {
        schemaVersion: version,
        contract: `topomare.rockdev.place-promotion.v${version}`,
        ...(version===5||version===6?{scope}:{}),
        snapshotId,
        selectedPlaceId: request.selectedPlaceId,
        visibility: request.visibility,
        ancestorChain: graph.ancestors.map((entry) => entry.place),
        subtree: graph.subtree.map((entry) => entry.place),
        includedBoulders:graph.includedBoulders,
        excludedBoulders:graph.excludedBoulders,
        eligibilitySha256:graph.eligibilitySha256,
        media: media.media,
        access:promotionAccess.access,
        envelope,
        sealedAt,
      };
      const snapshotSha256 = digest(canonicalPayload);
      const response=(version===6?RockdevPlacePromotionSnapshotV6Schema:
        version===5?RockdevPlacePromotionSnapshotV5Schema:RockdevPlacePromotionSnapshotV4Schema).parse({
        ...canonicalPayload,
        snapshotSha256,
      });
      await client.query(`
        INSERT INTO rockdev.place_promotion_snapshots_v2 (
          id, mutation_id, selected_container_place_id, selected_boulder_id,
          actor_user_id, request_sha256, selected_aggregate_revision,
          canonical_payload, snapshot_sha256, sealed_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10)
      `, [snapshotId, request.mutationId,
        graph.selectedKind === "CONTAINER" ? request.selectedPlaceId : null,
        graph.selectedKind === "BOULDER" ? request.selectedPlaceId : null,
        actorUserId, requestSha256, request.expectedAggregateRevision,
        canonicalJson(canonicalPayload), snapshotSha256, sealedAt]);
      for (const [ordinal, entry] of ordered.entries()) {
        const memberKind = entry.place.placeId === request.selectedPlaceId
          ? "SELECTED"
          : ordinal < graph.ancestors.length ? "ANCESTOR" : "DESCENDANT";
        await client.query(`
          INSERT INTO rockdev.place_promotion_snapshot_members_v2 (
            snapshot_id, ordinal, member_kind, container_place_id, boulder_id,
            aggregate_revision, geometry_revision, member_sha256
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        `, [snapshotId, ordinal, memberKind,
          entry.place.kind === "BOULDER" ? null : entry.place.placeId,
          entry.place.kind === "BOULDER" ? entry.place.placeId : null,
          entry.place.aggregateRevision, entry.place.geometryRevision,
          digest(entry.place)]);
      }
      for (const photo of media.media.photos) {
        await client.query(`INSERT INTO rockdev.place_promotion_snapshot_photos_v2
          (snapshot_id,photo_id,blob_id,evidence) VALUES ($1,$2,$3,$4::jsonb)`,
          [snapshotId,photo.id,photo.blobId,canonicalJson(photo)]);
      }
      for (const bundle of media.media.exports) {
        await client.query(`INSERT INTO rockdev.place_promotion_snapshot_exports_v2
          (snapshot_id,drawing_export_bundle_id,evidence) VALUES ($1,$2,$3::jsonb)`,
          [snapshotId,bundle.id,canonicalJson(bundle)]);
      }
      await this.audit(client, actorUserId, "rockdev.place_promotion.snapshot.created", snapshotId, {
        selectedPlaceId: request.selectedPlaceId,
        snapshotSha256,
        memberCount: ordered.length,
      });
      await this.enqueue(client, "rockdev.place_promotion.snapshot.created", snapshotId, {
        snapshotId,
        selectedPlaceId: request.selectedPlaceId,
        snapshotSha256,
      });
      await client.query("COMMIT");
      return response;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async readPlaceSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
    version:4|5|6=4,
  ): Promise<RockdevRetainedPlacePromotionSnapshot> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    await this.requireCurate(actorUserId);
    const result = await this.pool.query<{
      canonical_payload: unknown;
      snapshot_sha256: string;
    }>(`
      SELECT canonical_payload, snapshot_sha256
      FROM rockdev.place_promotion_snapshots_v2
      WHERE id = $1
    `, [snapshotId]);
    const row = result.rows[0];
    if (!row || digest(row.canonical_payload) !== row.snapshot_sha256) {
      throw new RockdevPromotionError("snapshot_not_found", "place promotion snapshot was not found");
    }
    return this.currentSnapshot(row.canonical_payload,row.snapshot_sha256,version);
  }

  private currentSnapshot(payload:unknown,sha256:string,version:4|5|6) {
    const snapshot=RockdevRetainedPlacePromotionSnapshotSchema.parse({
      ...(payload as object),
      snapshotSha256: sha256,
    });
    if(snapshot.schemaVersion!==version)throw new RockdevPromotionError("snapshot_not_ready","Historical snapshots remain in review history. Freeze a current snapshot to continue.");
    if(snapshot.schemaVersion!==4&&snapshot.schemaVersion!==5&&snapshot.schemaVersion!==6)throw new Error("Unsupported current snapshot");
    return snapshot;
  }

  async submitPlaceSnapshot(
    actorUserIdInput: string,
    snapshotIdInput: string,
    requestInput: RockdevPlacePromotionSubmitRequest,
    credential: RockdbRequestCredential = {},
    version:4|5|6=4,
  ): Promise<RockdevPlacePromotionSubmissionResponse> {
    const actorUserId = UuidSchema.parse(actorUserIdInput);
    const snapshotId = UuidSchema.parse(snapshotIdInput);
    const request = RockdevPlacePromotionSubmitRequestSchema.parse(requestInput);
    await this.requireCurate(actorUserId);
    const requestSha256 = digest({ snapshotId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",[`rockdev-place-submission:${snapshotId}`]);
      const result = await client.query<{
        actor_user_id: string;
        selected_aggregate_revision: string;
        canonical_payload: unknown;
        snapshot_sha256: string;
      }>(`
        SELECT actor_user_id, selected_aggregate_revision,
               canonical_payload, snapshot_sha256
        FROM rockdev.place_promotion_snapshots_v2
        WHERE id = $1
      `, [snapshotId]);
      const row = result.rows[0];
      if (!row || digest(row.canonical_payload) !== row.snapshot_sha256) {
        throw new RockdevPromotionError("snapshot_not_found", "place promotion snapshot was not found");
      }
      if (row.actor_user_id !== actorUserId) {
        throw new RockdevPromotionError(
          "snapshot_reviewer_mismatch",
          "only the curator who sealed this place snapshot may submit it",
        );
      }
      if (row.snapshot_sha256 !== request.expectedSnapshotSha256 ||
          Number(row.selected_aggregate_revision) !== request.expectedAggregateRevision) {
        throw new RockdevPromotionError(
          "snapshot_review_mismatch",
          "submission must echo the exact reviewed place snapshot",
        );
      }
      const snapshot = this.currentSnapshot(row.canonical_payload,row.snapshot_sha256,version);
      const existing = await client.query<{ snapshot_id: string; request_id: string; proposal_id: string; submitted_at: Date; request_sha256: string }>(`
        SELECT snapshot_id, request_id, proposal_id, submitted_at, request_sha256
        FROM rockdev.place_catalog_submissions_v2
        WHERE snapshot_id = $1 OR request_id = $2 LIMIT 2
      `, [snapshotId,request.mutationId]);
      if (existing.rows.some(receipt => receipt.request_id === request.mutationId && receipt.request_sha256 !== requestSha256)) {
        throw new RockdevPromotionError("idempotency_conflict","submission mutation already binds another request");
      }
      const receipt = existing.rows.find(item => item.snapshot_id === snapshotId);
      if (receipt) {
        // Reopening an accepted snapshot can use a new browser mutation ID. The
        // actor, snapshot digest and reviewed revision have already been bound.
        await client.query("COMMIT");
        return RockdevPlacePromotionSubmissionResponseSchema.parse({
          snapshotId,
          snapshotSha256: row.snapshot_sha256,
          catalogProposalId: receipt.proposal_id,
          catalogState: "SUBMITTED",
          submittedAt: receipt.submitted_at.toISOString(),
          replayed: true,
        });
      }
      if (snapshot.envelope.schemaVersion !== version) {
        throw new RockdevPromotionError("snapshot_not_ready", "Historical RockDB proposals are read-only; seal and review a current snapshot before submitting.");
      }
      if (!snapshot.media) {
        throw new RockdevPromotionError("snapshot_not_ready","create a current snapshot that binds its media before submitting");
      }
      const shared=snapshot.schemaVersion===5||snapshot.schemaVersion===6;
      const graph=await this.loadPlacePromotionGraph(client,snapshot.selectedPlaceId,true,shared?snapshot.scope:'ALL');
      if (snapshot.eligibilitySha256 && graph.eligibilitySha256!==snapshot.eligibilitySha256) {
        throw new RockdevPromotionError("aggregate_revision_conflict","Boulder stages changed after this snapshot was sealed");
      }
      if (digest(graph.ancestors.map(entry => entry.place)) !== digest(snapshot.ancestorChain) ||
          digest(graph.subtree.map(entry => entry.place)) !== digest(snapshot.subtree)) {
        throw new RockdevPromotionError("aggregate_revision_conflict","the reviewed place hierarchy changed before submission");
      }
      const media = derivePlacePromotionMedia(await loadPlacePromotionMedia(client,
        shared&&snapshot.scope==='APPROACHES'?[]:graph.subtree.filter(entry=>entry.place.kind==='BOULDER').map(entry=>entry.place.placeId),true),snapshot.visibility);
      const promotionAccess=snapshot.schemaVersion===6?await loadSharedAccessV3(client,[...graph.ancestors,...graph.subtree].map(entry=>entry.place),true):
        snapshot.schemaVersion===5?await loadSharedAccess(client,[...graph.ancestors,...graph.subtree].map(entry=>entry.place),true):
        await loadPlacePromotionAccess(client,[...graph.ancestors,...graph.subtree].map(entry=>entry.place.placeId),true);
      if (digest(media.media) !== digest(snapshot.media) ||
          digest(promotionAccess.access)!==digest(snapshot.access) ||
          digest([...media.changes,...promotionAccess.changes]) !==
            digest(snapshot.envelope.changes.filter(change => change.entityKind !== "PLACE"))) {
        throw new RockdevPromotionError("snapshot_review_mismatch","characteristics, access, protected media, or topo metadata changed after review");
      }
      let stored;
      try {
        stored = await this.catalogProposals.submitSealedPlaceSnapshot(
          client,
          snapshotId,
          digest(snapshot.envelope),
          credential,
        );
      } catch (error) {
        if (error instanceof RockdevCatalogProposalConflictError) {
          throw new RockdevPromotionError("idempotency_conflict", "RockDB proposal identity conflicts");
        }
        if (error instanceof RockdevCatalogProposalUnavailableError) {
          throw new RockdevPromotionError("rockdb_unavailable", error.message);
        }
        throw error;
      }
      if (CatalogProposalStateSchema.parse(stored.state) !== "SUBMITTED") {
        throw new RockdevPromotionError(
          "idempotency_conflict",
          "RockDB proposal already advanced without a place submission receipt",
        );
      }
      const submittedAt = new Date();
      const responseBinding = {
        snapshotId,
        proposalId: stored.id,
        catalogState: stored.state,
        submittedAt: submittedAt.toISOString(),
      };
      await client.query(`
        INSERT INTO rockdev.place_catalog_submissions_v2 (
          id, snapshot_id, request_id, proposal_id, request_sha256,
          response_sha256, rockdb_endpoint_version, submitted_by, submitted_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$9,$7,$8)
      `, [randomUUID(), snapshotId, request.mutationId, stored.id, requestSha256,
        digest(responseBinding), actorUserId, submittedAt,`v${version}`]);
      await this.audit(client, actorUserId, "rockdev.place_promotion.catalog.submitted", snapshotId, {
        snapshotId,
        snapshotSha256: row.snapshot_sha256,
        catalogProposalId: stored.id,
      });
      await this.enqueue(client, "rockdev.place_promotion.catalog.submitted", snapshotId, responseBinding);
      await client.query("COMMIT");
      return RockdevPlacePromotionSubmissionResponseSchema.parse({
        snapshotId,
        snapshotSha256: row.snapshot_sha256,
        catalogProposalId: stored.id,
        catalogState: "SUBMITTED",
        submittedAt: submittedAt.toISOString(),
        replayed: false,
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async loadPlacePromotionGraph(
    client: PoolClient,
    selectedPlaceId: string,
    lockSelected: boolean,
    scope:"ALL"|"APPROACHES"="ALL",
  ): Promise<PromotionV2Graph> {
    const containerResult = await client.query<PromotionV2ContainerRow>(`
      SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
             place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
             ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
             place.footprint_mode::text, place.aggregate_revision,
             place.geometry_revision, place.source_kind, place.updated_at,
             place.tombstoned_at
      FROM rockdev.development_place_containers place
      WHERE place.id = $1 AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
      ${lockSelected ? "FOR UPDATE" : ""}
    `, [selectedPlaceId]);
    const selectedContainer = containerResult.rows[0];
    let selectedBoulder: PromotionV2BoulderRow | undefined;
    if (!selectedContainer) {
      selectedBoulder = (await client.query<PromotionV2BoulderRow>(`
        SELECT boulder.id, boulder.parent_place_id, coalesce(parent.depth,-1) + 1 AS depth,
               boulder.name, boulder.standalone_lifecycle::text AS lifecycle,
               CASE WHEN boulder.location IS NULL THEN NULL
                 ELSE ST_AsGeoJSON(boulder.location)::jsonb END AS location,
               boulder.position_source, boulder.aggregate_revision,
               boulder.geometry_revision, boulder.creation_origin,
               boulder.updated_at, boulder.archived_at, boulder.tombstoned_at
        FROM rockdev.boulders boulder
        LEFT JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id
        WHERE boulder.id = $1 AND boulder.place_epoch = 2
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
        ${lockSelected ? "FOR UPDATE OF boulder" : ""}
      `, [selectedPlaceId])).rows[0];
    }
    if(scope==="APPROACHES"&&!selectedContainer)throw new RockdevPromotionError("snapshot_not_ready","Choose a Sector or its parent group to publish shared approaches.");
    if ((!selectedContainer || selectedContainer.tombstoned_at) &&
        (!selectedBoulder || selectedBoulder.tombstoned_at || selectedBoulder.archived_at)) {
      throw new RockdevPromotionError("place_not_found", "active place was not found");
    }

    const ancestorStartId = selectedContainer ? selectedContainer.parent_id : selectedBoulder!.parent_place_id;
    const ancestors = ancestorStartId ? await client.query<PromotionV2ContainerRow>(`
      WITH RECURSIVE chain AS (
        SELECT place.id
        FROM rockdev.development_place_containers place
        WHERE place.id = $1
        UNION ALL
        SELECT parent.id
        FROM rockdev.development_place_containers child
        JOIN chain ON chain.id = child.id
        JOIN rockdev.development_place_containers parent ON parent.id = child.parent_id
      )
      SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
             place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
             ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
             place.footprint_mode::text, place.aggregate_revision,
             place.geometry_revision, place.source_kind, place.updated_at,
             place.tombstoned_at
      FROM rockdev.development_place_containers place
      JOIN chain ON chain.id = place.id
      ORDER BY place.depth, place.id LIMIT 33
      ${lockSelected ? "FOR UPDATE OF place" : ""}
    `, [ancestorStartId]) : { rows: [] as PromotionV2ContainerRow[] };

    let subtreeContainers: PromotionV2ContainerRow[] = [];
    let subtreeBoulders: PromotionV2BoulderRow[] = [];
    if (selectedContainer) {
      subtreeContainers = (await client.query<PromotionV2ContainerRow>(`
        WITH RECURSIVE subtree AS (
          SELECT place.id
          FROM rockdev.development_place_containers place
          WHERE place.id = $1 AND place.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
          UNION ALL
          SELECT child.id
          FROM rockdev.development_place_containers child
          JOIN subtree parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(child.id,NULL)
        )
        SELECT place.id, place.kind::text, place.parent_id, place.depth, place.name,
               place.lifecycle::text, ST_AsGeoJSON(place.label_point)::jsonb AS label_point,
               ST_AsGeoJSON(place.footprint)::jsonb AS footprint,
               place.footprint_mode::text, place.aggregate_revision,
               place.geometry_revision, place.source_kind, place.updated_at,
               place.tombstoned_at
        FROM rockdev.development_place_containers place
        JOIN subtree ON subtree.id = place.id
        ORDER BY place.depth, place.name, place.id LIMIT 10001
        ${lockSelected ? "FOR UPDATE OF place" : ""}
      `, [selectedPlaceId])).rows;
      subtreeBoulders = scope==="APPROACHES"?[]:(await client.query<PromotionV2BoulderRow>(`
        WITH RECURSIVE subtree AS (
          SELECT place.id
          FROM rockdev.development_place_containers place
          WHERE place.id = $1 AND place.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
          UNION ALL
          SELECT child.id
          FROM rockdev.development_place_containers child
          JOIN subtree parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
            AND NOT rockdev.product_place_is_quarantined(child.id,NULL)
        )
        SELECT boulder.id, boulder.parent_place_id, coalesce(parent.depth,-1) + 1 AS depth,
               boulder.name, boulder.standalone_lifecycle::text AS lifecycle,
               CASE WHEN boulder.location IS NULL THEN NULL
                 ELSE ST_AsGeoJSON(boulder.location)::jsonb END AS location,
               boulder.position_source, boulder.aggregate_revision,
               boulder.geometry_revision, boulder.creation_origin,
               boulder.updated_at, boulder.archived_at, boulder.tombstoned_at
        FROM rockdev.boulders boulder
        JOIN subtree ON subtree.id = boulder.parent_place_id
        LEFT JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id
        WHERE boulder.place_epoch = 2
          AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
        ORDER BY parent.depth, boulder.name, boulder.id LIMIT 10001
        ${lockSelected ? "FOR UPDATE OF boulder" : ""}
      `, [selectedPlaceId])).rows;
    } else {
      subtreeBoulders = [selectedBoulder!];
    }
    if (ancestors.rows.length > 32 || subtreeContainers.length > 10000 || subtreeBoulders.length > 10000) {
      throw new RockdevPromotionError("snapshot_not_ready","selected place hierarchy exceeds the bounded RockDB proposal");
    }
    const eligibilitySha256=digest(subtreeBoulders.map(row=>({id:row.id,lifecycle:row.lifecycle,
      aggregateRevision:row.aggregate_revision})).sort((a,b)=>a.id.localeCompare(b.id)));
    const excludedBoulders=subtreeBoulders.filter(row=>row.lifecycle!=="DEVELOPMENT_ADVANCED").length;
    if(selectedBoulder && selectedBoulder.lifecycle!=="DEVELOPMENT_ADVANCED")throw new RockdevPromotionError(
      "snapshot_not_ready","The selected Boulder must be Advanced before RockDB review",undefined,
      {includedBoulders:0,excludedBoulders:1});
    subtreeBoulders=subtreeBoulders.filter(row=>row.lifecycle==="DEVELOPMENT_ADVANCED");
    if(scope==="ALL"&&!subtreeBoulders.length)throw new RockdevPromotionError(
      "snapshot_not_ready","This group has no Advanced Boulders for RockDB review",undefined,
      {includedBoulders:0,excludedBoulders});
    const containersById=new Map([...ancestors.rows,...subtreeContainers].map(row=>[row.id,row]));
    const needed=new Set<string>();
    for(const boulder of subtreeBoulders){let parent=boulder.parent_place_id;
      while(parent&&!needed.has(parent)){needed.add(parent);parent=containersById.get(parent)?.parent_id??null;}}
    if(scope==="ALL")subtreeContainers=subtreeContainers.filter(row=>needed.has(row.id));
    if(ancestors.rows.length+subtreeContainers.length+subtreeBoulders.length>80)throw new RockdevPromotionError(
      "snapshot_not_ready","selected Advanced hierarchy exceeds the RockDB proposal limit");
    const allContainers = [...ancestors.rows, ...subtreeContainers];
    if (allContainers.some((place) => place.tombstoned_at ||
        scope==="ALL" && !["DEVELOPMENT_STARTED", "DEVELOPMENT_ADVANCED"].includes(place.lifecycle))) {
      throw new RockdevPromotionError(
        "snapshot_not_ready",
        "every active container in the ancestor chain and selected subtree must be development-ready",
      );
    }
    const containerIds=allContainers.map(row=>row.id);
    const boulderIds=subtreeBoulders.map(row=>row.id);
    const characteristicRows=(await client.query<PlaceCharacteristicRow>(`
      SELECT coalesce(container_place_id,boulder_id) subject_id,key::text,value_schema_version,payload
      FROM rockdev.subject_characteristics
      WHERE status='ACTIVE' AND ((container_place_id IS NOT NULL AND container_place_id=ANY($1::uuid[]))
        OR (boulder_id IS NOT NULL AND boulder_id=ANY($2::uuid[])))
      ORDER BY subject_id,key LIMIT 1001 ${lockSelected ? 'FOR SHARE' : ''}
    `,[containerIds,boulderIds])).rows;
    if(characteristicRows.length>1000||characteristicRows.some(row=>row.key!=="TIDE_DEPENDENT")){
      throw new RockdevPromotionError("snapshot_not_ready","place characteristics are not publishable under the current registry");
    }
    const characteristics=(id:string)=>characteristicRows.filter(row=>row.subject_id===id).map(row=>
      CatalogCharacteristicV3Schema.parse({key:row.key,valueSchemaVersion:row.value_schema_version,
        resolution:"DIRECT",value:row.payload})).sort((left,right)=>left.key.localeCompare(right.key));
    const ancestorEntries = ancestors.rows.map((row) => ({
      place: this.promotionContainer(row,characteristics(row.id)),
      updatedAt: row.updated_at,
    }));
    const subtreeEntries = [
      ...subtreeContainers.map((row) => ({
        place: this.promotionContainer(row,characteristics(row.id)),
        updatedAt: row.updated_at,
      })),
      ...subtreeBoulders.map((row) => ({
        place: this.promotionBoulder(row,characteristics(row.id)),
        updatedAt: row.updated_at,
      })),
    ];
    return {
      selectedKind: selectedContainer ? "CONTAINER" : "BOULDER",
      selectedAggregateRevision: Number(
        selectedContainer?.aggregate_revision ?? selectedBoulder!.aggregate_revision,
      ),
      includedBoulders:subtreeBoulders.length,
      excludedBoulders,
      eligibilitySha256,
      ancestors: ancestorEntries,
      subtree: subtreeEntries,
    };
  }

  private promotionContainer(row: PromotionV2ContainerRow,characteristics:RockdevPromotionPlace["characteristics"]): RockdevPromotionPlace {
    return RockdevPromotionPlaceSchema.parse({
      placeId: row.id,
      kind: row.kind,
      name: row.name,
      parentPlaceId: row.parent_id,
      depth: Number(row.depth),
      lifecycle: row.lifecycle,
      source: row.source_kind,
      aggregateRevision: safeInteger(row.aggregate_revision, "place aggregate revision"),
      geometryRevision: safeInteger(row.geometry_revision, "place geometry revision"),
      labelPoint: GeoJsonPointSchema.parse(row.label_point),
      footprint: row.footprint,
      footprintMode: row.footprint_mode,
      characteristics,
    });
  }

  private promotionBoulder(row: PromotionV2BoulderRow,characteristics:RockdevPromotionPlace["characteristics"]): RockdevPromotionPlace {
    return RockdevPromotionPlaceSchema.parse({
      placeId: row.id,
      kind: "BOULDER",
      name: row.name,
      parentPlaceId: row.parent_place_id,
      depth: Number(row.depth),
      lifecycle: row.lifecycle,
      source: row.creation_origin,
      aggregateRevision: safeInteger(row.aggregate_revision, "Boulder aggregate revision"),
      geometryRevision: safeInteger(row.geometry_revision, "Boulder geometry revision"),
      location: row.location === null ? null : GeoJsonPointSchema.parse(row.location),
      positionSource: row.position_source,
      characteristics,
    });
  }

  private async requireCurate(actorUserId: string): Promise<void> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    });
    if (!decision.allowed) {
      throw new RockdevPromotionError(
        "permission_denied",
        "Permission rockdev.curate is required",
        decision.reason,
      );
    }
  }

  private async audit(
    client: PoolClient,
    actorUserId: string,
    action: string,
    snapshotId: string,
    detail: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.audit_events (
          actor_user_id, action, target_type, target_id, detail
        ) VALUES ($1, $2, 'rockdev.promotion_snapshot', $3, $4::jsonb)
      `,
      [actorUserId, action, snapshotId, JSON.stringify(detail)],
    );
  }

  private async enqueue(
    client: PoolClient,
    topic:
      | "rockdev.promotion.snapshot.created"
      | "rockdev.promotion.catalog.submitted"
      | "rockdev.place_promotion.snapshot.created"
      | "rockdev.place_promotion.catalog.submitted",
    snapshotId: string,
    payload: object,
  ): Promise<void> {
    await client.query(
      `
        INSERT INTO rockdev.outbox (topic, aggregate_id, payload)
        VALUES ($1, $2, $3::jsonb)
      `,
      [topic, snapshotId, JSON.stringify(payload)],
    );
  }
}
