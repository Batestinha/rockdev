import {RockdevPlaceGroupingRequestSchema,RockdevPlaceGroupingResponseSchema,SearchAreaProspectSchema,type SearchAreaProspect} from "@topomare/rockdev-contracts";
import { recordPhysicalStage, recordPhysicalPosition, linkedPhysicalPlace, correctedPhysicalStage } from "./physical-place-stage.js";
import { reconcilePlaceGroups, refreshGroupFootprints } from "./place-grouping.js";
import { createHash, randomUUID } from "node:crypto";
import {
  DiscoveryPlaceReviewRequestSchema,
  type RockdevPlaceLifecycle,
  canonicalJson, normalizeSearchText, rockdevPlacePageScope,rockdevPlacePageScopeV3,shouldIncludeBusted,
  RockdevPlacePageResponseSchema,RockdevPlacePageResponseV3Schema,RockdevPlaceViewportQuerySchema,RockdevMapViewportQuerySchema,
  RockdevPlaceInventoryQuerySchema, RockdevPlaceInventoryResponseSchema,
  RockdevBoulderCreateV3RequestSchema,
  RockdevBoulderPositionRequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevGeometryPreviewConfirmationRequestSchema,
  RockdevGeometryPreviewV2Schema,
  RockdevPlaceDeleteRequestSchema,
  RockdevPlaceDeleteResponseSchema,
  RockdevPlaceActionDetailV2Schema,
  RockdevPlaceDetailV4Schema,
  RockdevPlaceDetailV5Schema,
  RockdevPlaceDetailV6Schema,
  CharacteristicReadValueSchema,
  matchesCharacteristicFilters,
  RockdevPlaceFeedResponseV4Schema,
  RockdevPlaceFeedResponseSchema,
  RockdevPlaceMutationResponseSchema,
  RockdevParentCandidatesResponseSchema,
  RockdevPointPlaceProposalRequestSchema,
  RockdevSearchAreaRadiusRequestSchema,
  SEARCH_AREA_RADIUS_DEFAULT_METRES,
  SEARCH_AREA_CIRCLE_SPAN_RATIO,
  SEARCH_AREA_CIRCLE_AREA_RATIO_MIN,
  SEARCH_AREA_CIRCLE_AREA_RATIO_MAX,
  SearchAreaRadiusMetresSchema,
  RockdevPlaceGeometryUpdateRequestSchema,
  RockdevPlaceRenameRequestSchema,
  RockdevRegionCreateV2RequestSchema,
  RockdevPlaceTransitionV2RequestSchema,
  type RockdevBoulderCreateV3Request,
  type RockdevContainerGeometryPreviewRequest,
  type RockdevGeometryPreviewV2,
  type RockdevPlaceDeleteRequest,
  type RockdevPlaceFeedResponse,
  type RockdevPlaceManagement,
  type RockdevPlaceGeometryUpdateRequest,
  type RockdevPlaceMutationResponse,
  type RockdevPlaceMerginCommandResponse,
  type RockdevPlacePageResponse,
  type RockdevPlacePageResponseV3,
  type PlaceCharacteristicFilter,
  type RockdevParentCandidateQuery,
  type RockdevParentCandidatesResponse,
  type RockdevPointPlaceProposalRequest,
  type RockdevPlaceRenameRequest,
  type RockdevRegionCreateV2Request,
  type RockdevPlaceV4,
  type RockdevPlaceV5,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { RockdevPlaceCommandService } from "./place-command-service.js";
import {RockdevMapChildrenQuerySchema,RockdevMapChildrenPageSchema} from '@topomare/rockdev-contracts';
import {mapChildrenCursor,nextMapChildrenCursor} from './map-children-cursor.js';

interface ContainerRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR" | "SEARCH_AREA";
  eligible_leaf_count?: number;
  advanced_leaf_count?: number;
  grouping_mode?: "AUTOMATIC" | "MANUAL";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: RockdevPlaceV5["lifecycle"];
  label_point: string;
  footprint: string;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  position_sketch?: boolean;
  aggregate_revision: string;
  geometry_revision: string;
  source_kind: "DIRECT" | "MERGIN" | "CATALOG";
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  tombstoned_at: Date | null;
  has_discovery_evidence?:boolean;
  has_children: boolean;
  has_promotion_work: boolean;
  has_catalog_submission: boolean;
  characteristics: unknown;
  prospect?: SearchAreaProspect|null;
}

/** Saved search areas state whether a person drew them or reviewed them from
 * a candidate, the candidate's area type, and the boulders found inside. */
function prospectColumn(place:string) {
  return `CASE WHEN ${place}.kind='SEARCH_AREA' THEN (SELECT jsonb_build_object('origin',CASE WHEN review.candidate_id IS NULL THEN 'MANUAL' ELSE 'CANDIDATE' END,
      'areaType',nullif(rockdev.discovery_area_type(candidate.kind,candidate.payload),'UNCLASSIFIED'),'foundBoulders',coalesce(rockdev.search_area_found_boulders(${place}.id),0),
      'target',coalesce(${place}.search_target,'BOULDERS'))
    FROM (SELECT 1) one LEFT JOIN rockdev.discovery_place_reviews review ON review.place_id=${place}.id
    LEFT JOIN rockdev.discovery_candidates candidate ON candidate.id=review.candidate_id) END AS prospect`;
}

interface BoulderRow {
  feature_kind: "BOULDER";
  id: string;
  parent_place_id: string | null;
  parent_depth: number;
  name: string;
  notes: string | null;
  parent_lifecycle: RockdevPlaceV5["lifecycle"];
  location: string | null;
  position_source: "MANUAL" | "GPS" | "MERGIN" | "DETECTOR" | "CATALOG" | null;
  position_sketch?: boolean;
  aggregate_revision: string;
  geometry_revision: string;
  creation_origin: "DIRECT" | "MERGIN" | "DETECTOR" | "CATALOG";
  source_kind: "DIRECT" | "MERGIN" | "CATALOG";
  originating_candidate_id: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  tombstoned_at: Date | null;
  has_discovery_evidence?:boolean;
  has_media: boolean;
  has_topos: boolean;
  has_promotion_work: boolean;
  has_catalog_submission: boolean;
  characteristics: unknown;
}

interface PreviewRow {
  id: string;
  actor_user_id: string;
  request_sha256: string;
  parent_place_id: string;
  parent_aggregate_revision: string;
  child_revision_bindings: unknown;
  computed_label_point: string;
  computed_footprint: string;
  direct_sibling_subtree_ids: string[];
  basis: unknown;
  basis_sha256: string;
  created_at: Date;
  expires_at: Date;
}

type PlacePermission =
  | "rockdev.view"
  | "rockdev.location.create"
  | "rockdev.location.transition"
  | "rockdev.boulder.add"
  | "rockdev.curate"
  | "rockdev.admin";

/** Retired Region, Area and Sector point proposals. Search areas use their own radius. */
const POINT_PROPOSAL_RADIUS_METRES = 5;
async function markHumanActor(client:PoolClient,actorId:string) {
  await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actorId]);
}

export class RockdevPlaceError extends Error {
  constructor(
    readonly code:
      | "permission_denied"
      | "invalid_cursor"
      | "invalid_geometry"
      | "place_not_found"
      | "place_deleted"
      | "invalid_parent"
      | "invalid_place_kind"
      | "blocked_ancestor"
      | "revision_conflict"
      | "no_change"
      | "idempotency_conflict"
      | "preview_expired"
      | "preview_drift"
      | "deletion_blocked"
      | "field_locked"
      | "mergin_sync_required"
      | "relocation_requires_curator"
      | "legacy_place_immutable",
    message: string,
  ) {
    super(message);
  }
}

export function adaptiveRevealZoom(input: {
  west: number;
  south: number;
  east: number;
  north: number;
}): number {
  const latitude = (input.south + input.north) / 2;
  const longitudeSpan = Math.max(1e-12, input.east - input.west);
  const latitudeSpan = Math.max(1e-12, input.north - input.south);
  const mercatorLatitudeScale = 1 / Math.max(0.01, Math.cos(latitude * Math.PI / 180));
  const worldSpan = Math.max(longitudeSpan, latitudeSpan * mercatorLatitudeScale);
  const zoom = Math.ceil(Math.log2((144 * 360) / (256 * worldSpan)));
  // Place markers stop clustering at 17. Reveal even small groups by then so
  // ordinary zooming exposes their children without selecting the parent.
  return Math.max(6, Math.min(17, zoom));
}

export class RockdevPlaceService {
  private manualGroupsRetired():boolean{return true;}

  constructor(
    private readonly pool: DatabasePool,
    private readonly access: AccessService,
    private readonly commands = new RockdevPlaceCommandService(pool,access),
  ) {}

  async detail(actorUserId: string, placeId: string) {
    await this.requirePermission(actorUserId,"rockdev.view");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const canCurate = await this.mayCurate(actorUserId);
      const containers = await client.query<ContainerRow>(`${this.containerSelect()} WHERE place.id=$1`,[placeId]);
      const place = containers.rows[0] ? this.containerRecord(containers.rows[0],actorUserId,canCurate)
        : this.boulderRecord(await this.loadBoulder(client,placeId),actorUserId,canCurate);
      const capabilities = await this.commands.capabilities(actorUserId,placeId,client);
      const response = RockdevPlaceDetailV5Schema.parse({schemaVersion:5,contract:"topomare.rockdev.place-detail.v5",place,capabilities});
      await client.query("COMMIT");
      return response;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  async detailV6(actorUserId: string, placeId: string) {
    await this.requirePermission(actorUserId,"rockdev.view");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='5s'");
      const canCurate = await this.mayCurate(actorUserId);
      const containers = await client.query<ContainerRow>(`${this.containerSelect()} WHERE place.id=$1`,[placeId]);
      const place = containers.rows[0] ? this.containerRecord(containers.rows[0],actorUserId,canCurate)
        : this.boulderRecord(await this.loadBoulder(client,placeId),actorUserId,canCurate);
      const capabilities = await this.commands.capabilities(actorUserId,placeId,client);
      const ancestors = place.parentPlaceId ? (await client.query<{id:string;name:string;kind:RockdevPlaceV5["kind"];lifecycle:RockdevPlaceLifecycle}>(`
        WITH RECURSIVE ancestors AS (
          SELECT parent.id,parent.parent_id,parent.name,parent.kind,parent.lifecycle,1 depth
          FROM rockdev.development_place_containers parent WHERE parent.id=$1
          UNION ALL
          SELECT parent.id,parent.parent_id,parent.name,parent.kind,parent.lifecycle,child.depth+1
          FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id
          WHERE child.depth<32
        )
        SELECT id,name,kind::text,lifecycle::text FROM ancestors ORDER BY depth DESC LIMIT 32`,[place.parentPlaceId])).rows : [];
      const response = RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:"topomare.rockdev.place-detail.v6",place,capabilities,
        ancestorChain:ancestors.map(row=>({placeId:row.id,name:row.name,kind:row.kind,lifecycle:row.lifecycle}))});
      await client.query("COMMIT");
      return response;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  async detailV4(actorUserId: string, placeId: string) {
    const current = await this.detail(actorUserId, placeId);
    return RockdevPlaceDetailV4Schema.parse({
      schemaVersion: 4,
      contract: "topomare.rockdev.place-detail.v4",
      place: this.withoutCharacteristics(current.place),
      capabilities: current.capabilities,
    });
  }

  async browse(actorUserId: string, mode: "CHILDREN" | "SEARCH", raw: unknown): Promise<RockdevPlacePageResponse> {
    return await this.browseVersion(actorUserId,mode,raw,false) as RockdevPlacePageResponse;
  }

  async browseV3(actorUserId:string,mode:"CHILDREN"|"SEARCH",raw:unknown):Promise<RockdevPlacePageResponseV3>{
    return await this.browseVersion(actorUserId,mode,raw,true) as RockdevPlacePageResponseV3;
  }

  private async browseVersion(actorUserId:string,mode:"CHILDREN"|"SEARCH",raw:unknown,current:boolean){
    const currentScope=current?rockdevPlacePageScopeV3(mode,raw):undefined;
    const legacyScope=currentScope?((({characteristicFilters:_filters,...value})=>value)(currentScope)):
      rockdevPlacePageScope(mode,raw);
    const scope=currentScope??{...legacyScope,characteristicFilters:[]};
    const tideFilter=scope.characteristicFilters[0];
    await this.requirePermission(actorUserId,"rockdev.view");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      await client.query("SET LOCAL pg_trgm.word_similarity_threshold='0.3'");
      const row = (await client.query<{ parent_valid: boolean; cursor_valid: boolean; places: unknown[] }>(`
        WITH RECURSIVE visible AS (
          SELECT root.id FROM rockdev.development_place_containers root
          WHERE (($2::text='SEARCH' AND (($9::uuid IS NULL AND root.parent_id IS NULL) OR root.id=$9)) OR
            ($2='CHILDREN' AND (($3::uuid IS NULL AND root.parent_id IS NULL) OR root.id=$3)))
            AND root.tombstoned_at IS NULL AND ($1::boolean OR root.lifecycle<>'ARCHIVED')
            AND ($13::boolean OR root.lifecycle<>'BUSTED')
            AND NOT rockdev.product_place_is_quarantined(root.id,NULL)
            AND NOT EXISTS (WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=root.parent_id
              UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
                JOIN ancestors child ON child.parent_id=parent.id)
              SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $1 AND lifecycle='ARCHIVED') OR (NOT $13 AND lifecycle='BUSTED'))
          UNION ALL SELECT child.id FROM rockdev.development_place_containers child JOIN visible parent ON parent.id=child.parent_id
            WHERE ($2='SEARCH' OR parent.id=$3) AND child.tombstoned_at IS NULL AND ($1 OR child.lifecycle<>'ARCHIVED')
              AND ($13::boolean OR child.lifecycle<>'BUSTED')
              AND NOT rockdev.product_place_is_quarantined(child.id,NULL)
        ), available AS (
          SELECT place.id,place.name,place.kind::text,place.source_kind::text AS source,place.parent_id,place.depth,
            place.lifecycle::text,place.label_point AS location,NULL::text feature_kind,
            concat_ws(' ',place.name,array_to_string(place.name_components,' ')) search_name
          FROM rockdev.development_place_containers place JOIN visible ON visible.id=place.id
          WHERE (NOT $11::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
            WHERE characteristic.container_place_id=place.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
              AND ($12::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
                (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $12)))
          UNION ALL SELECT boulder.id,boulder.name,'BOULDER',CASE WHEN boulder.creation_origin IN('DETECTOR','CATALOG') THEN boulder.creation_origin ELSE boulder.source_kind::text END,
            boulder.parent_place_id,(coalesce(parent.depth,-1)+1)::smallint,CASE WHEN boulder.archived_at IS NOT NULL THEN 'ARCHIVED' ELSE boulder.standalone_lifecycle::text END,boulder.location,boulder.feature_kind,boulder.name
          FROM rockdev.boulders boulder LEFT JOIN visible ON visible.id=boulder.parent_place_id
          LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
          WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND ($1 OR boulder.archived_at IS NULL)
            AND ($13::boolean OR boulder.standalone_lifecycle<>'BUSTED')
            AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
            AND (visible.id IS NOT NULL OR (boulder.parent_place_id IS NULL AND $9::uuid IS NULL AND $3::uuid IS NULL))
            AND (NOT $11::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
              WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
                AND ($12::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
                  (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $12)))
        ), scored AS (
          SELECT *, rockdev.normalize_search_text(search_name) AS normalized_name,
            CASE WHEN $2='CHILDREN' OR $4='' THEN 0 WHEN $10::boolean THEN 85 WHEN rockdev.normalize_search_text(name)=$4 THEN 120
              WHEN rockdev.normalize_search_text(name) LIKE $4||'%' THEN 95
              WHEN strpos(rockdev.normalize_search_text(search_name),$4)>0 THEN 85
              ELSE 40+word_similarity($4,rockdev.normalize_search_text(search_name))*30 END AS search_rank FROM available
        ), filtered AS (
          SELECT * FROM scored WHERE (($2::text='CHILDREN' AND parent_id IS NOT DISTINCT FROM $3::uuid)
            OR ($2='SEARCH' AND (CASE WHEN $10::boolean THEN strpos(lower(normalize(search_name,NFKC)),$4)>0
              ELSE strpos(normalized_name,$4)>0 OR (length($4)>=4 AND normalized_name %> $4) END)
              AND ($5::text IS NULL OR kind=$5) AND ($6::text IS NULL OR lifecycle=$6)))
            AND ($13::boolean OR lifecycle<>'BUSTED')
        ), cursor_row AS (SELECT id,name,search_rank FROM filtered WHERE id=$7::uuid), picked AS (
          SELECT * FROM filtered WHERE $7::uuid IS NULL OR search_rank<(SELECT search_rank FROM cursor_row)
            OR (search_rank=(SELECT search_rank FROM cursor_row) AND (name COLLATE "C",id)>(SELECT name COLLATE "C",id FROM cursor_row))
          ORDER BY search_rank DESC,name COLLATE "C",id LIMIT $8
        ) SELECT (CASE WHEN $2='SEARCH' THEN $9::uuid IS NULL OR EXISTS(SELECT 1 FROM visible WHERE id=$9)
          ELSE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM visible WHERE id=$3) END) AS parent_valid,
          ($7::uuid IS NULL OR EXISTS(SELECT 1 FROM cursor_row)) AS cursor_valid,
          coalesce((SELECT jsonb_agg(jsonb_build_object('placeId',place.id,'name',place.name,'kind',place.kind,'source',place.source,
            'parentPlaceId',place.parent_id,'depth',place.depth,'lifecycle',place.lifecycle,'featureKind',place.feature_kind,
            'location',CASE WHEN place.location IS NULL THEN NULL ELSE ST_AsGeoJSON(place.location)::jsonb END,
            'characteristics',coalesce((SELECT jsonb_agg(jsonb_build_object('key',characteristic.key,
              'valueSchemaVersion',characteristic.value_schema_version,'resolution','DIRECT',
              'sourceSubject',jsonb_build_object('kind','PLACE','subjectId',place.id),'observedAt',characteristic.observed_at,
              'value',characteristic.payload) ORDER BY characteristic.key)
              FROM rockdev.subject_characteristics characteristic WHERE characteristic.status='ACTIVE' AND
                ((place.kind='BOULDER' AND characteristic.boulder_id=place.id) OR
                 (place.kind<>'BOULDER' AND characteristic.container_place_id=place.id))),'[]'::jsonb),
            'hasChildren',place.kind<>'BOULDER' AND (EXISTS(SELECT 1 FROM rockdev.development_place_containers child
              WHERE child.parent_id=place.id AND child.tombstoned_at IS NULL AND ($1 OR child.lifecycle<>'ARCHIVED')
                AND ($13::boolean OR child.lifecycle<>'BUSTED')
                AND NOT rockdev.product_place_is_quarantined(child.id,NULL))
              OR EXISTS(SELECT 1 FROM rockdev.boulders child WHERE child.parent_place_id=place.id AND child.place_epoch=2
                AND child.tombstoned_at IS NULL AND ($1 OR child.archived_at IS NULL)
                AND ($13::boolean OR child.standalone_lifecycle<>'BUSTED')
                AND NOT rockdev.product_place_is_quarantined(NULL,child.id))),
            'breadcrumbs',coalesce((WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,name,kind,depth,1 AS level FROM rockdev.development_place_containers WHERE id=place.parent_id
              UNION ALL SELECT parent.id,parent.parent_id,parent.name,parent.kind,parent.depth,child.level+1
                FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id WHERE child.level<32)
              SELECT jsonb_agg(jsonb_build_object('placeId',id,'name',name,'kind',kind) ORDER BY depth) FROM ancestors),'[]'::jsonb)
            ) ORDER BY place.search_rank DESC,place.name COLLATE "C",place.id) FROM picked place),'[]'::jsonb) AS places`,
        [scope.includeArchived,scope.mode,scope.parentPlaceId,scope.q,scope.kind,scope.lifecycle,scope.cursor,scope.limit+1,scope.ancestorPlaceId,
          Boolean(scope.q && !normalizeSearchText(scope.q)),tideFilter!==undefined,tideFilter?.usableAtHeightMetres??null,
          shouldIncludeBusted(scope.includeBusted,scope.lifecycle)])).rows[0]!;
      if (!row.parent_valid) throw new RockdevPlaceError("place_not_found","Parent place is unavailable in this hierarchy view");
      if (!row.cursor_valid) throw new RockdevPlaceError("invalid_cursor","The place cursor no longer belongs to this view; refresh the results");
      const places=row.places.slice(0,scope.limit) as Array<Record<string,unknown>&{placeId:string}>;
      const nextCursor=row.places.length>scope.limit?places.at(-1)!.placeId:null;
      const response=current?RockdevPlacePageResponseV3Schema.parse({schemaVersion:3,contract:"topomare.rockdev.place-page.v3",
        scope,places,nextCursor}):RockdevPlacePageResponseSchema.parse({schemaVersion:2,contract:"topomare.rockdev.place-page.v2",
          scope:legacyScope,places:places.map(({characteristics:_characteristics,...place})=>place),nextCursor});
      await client.query("COMMIT"); return response;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  async inventory(actorUserId:string,raw:unknown,current=false) {
    const input=RockdevPlaceInventoryQuerySchema.parse(raw);
    const tideFilter=input.characteristicFilters[0];
    await this.requirePermission(actorUserId,"rockdev.view");
    const cursor=input.cursor??'S:';
    if(!/^(S:|S:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|C:|C:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/u.test(cursor))
      throw new RockdevPlaceError('invalid_cursor','Invalid inventory cursor');
    const qPattern=`%${input.q.replace(/[%_\\]/gu,'\\$&')}%`;
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='10s'");
      const entries:unknown[]=[];
      let nextCursor:string|null=null;
      // Keyset pages on stable IDs; source-table predicates can use the normalized-name trigram indexes.
      if(cursor.startsWith('S:')&&input.lifecycle!=='UNREVIEWED') {
        // Keep the nullable search parameter typed even when the predicate is
        // inactive: later filters still use $7 and $8 in the same prepared query.
        const namePredicate=input.q?"AND (rockdev.normalize_search_text(container.name) LIKE $6::text ESCAPE '\\' OR EXISTS(SELECT 1 FROM unnest(container.name_components) part WHERE rockdev.normalize_search_text(part) LIKE $6::text ESCAPE '\\'))":'AND $6::text IS NULL';
        const boulderNamePredicate=input.q?"AND rockdev.normalize_search_text(boulder.name) LIKE $6::text ESCAPE '\\'":'AND $6::text IS NULL';
        const saved=await client.query<{id:string;entry:unknown}>(`
          WITH available AS (
            SELECT container.id,container.name,container.kind::text kind,container.source_kind::text source,
              NULL::text feature_kind,container.lifecycle::text lifecycle,container.parent_id,container.label_point location,
              container.created_by,container.created_at,container.last_human_editor_id,container.last_human_edit_at
            FROM rockdev.development_place_containers container
            WHERE container.tombstoned_at IS NULL AND ($3::boolean OR container.lifecycle<>'ARCHIVED')
              AND NOT rockdev.product_place_is_quarantined(container.id,NULL)
              AND ($1::uuid IS NULL OR container.id>$1) AND ($2::text IS NULL OR container.kind::text=$2)
              AND ($4::text IS NULL OR container.lifecycle::text=$4) ${namePredicate}
              AND (NOT $7::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
                WHERE characteristic.container_place_id=container.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
                  AND ($8::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
                    (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $8)))
            UNION ALL
            SELECT boulder.id,boulder.name,'BOULDER',CASE WHEN boulder.creation_origin IN('DETECTOR','CATALOG') THEN boulder.creation_origin ELSE boulder.source_kind::text END,
              rockdev.current_physical_kind(boulder.feature_kind) feature_kind,CASE WHEN boulder.archived_at IS NULL THEN boulder.standalone_lifecycle::text ELSE 'ARCHIVED' END,
              boulder.parent_place_id,boulder.location,boulder.created_by,boulder.created_at,boulder.last_human_editor_id,boulder.last_human_edit_at
            FROM rockdev.boulders boulder
            WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND ($3::boolean OR boulder.archived_at IS NULL)
              AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
              AND ($1::uuid IS NULL OR boulder.id>$1) AND ($2::text IS NULL OR $2='BOULDER' OR rockdev.current_physical_kind(boulder.feature_kind)=$2)
              AND ($4::text IS NULL OR CASE WHEN boulder.archived_at IS NULL THEN boulder.standalone_lifecycle::text ELSE 'ARCHIVED' END=$4)
              ${boulderNamePredicate}
              AND (NOT $7::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
                WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
                  AND ($8::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
                    (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $8)))
          ), picked AS MATERIALIZED (SELECT * FROM available ORDER BY id LIMIT $5)
          SELECT picked.id,jsonb_build_object('recordType','PLACE','placeId',picked.id,'name',picked.name,'kind',picked.kind,
            'source',picked.source,'featureKind',picked.feature_kind,'lifecycle',picked.lifecycle,'parentPlaceId',picked.parent_id,
            'createdAt',picked.created_at,'createdById',picked.created_by,
            'lastHumanEditAt',picked.last_human_edit_at,'lastHumanEditorId',picked.last_human_editor_id,
            'location',CASE WHEN picked.location IS NULL THEN NULL ELSE ST_AsGeoJSON(picked.location)::jsonb END,
            'characteristics',coalesce((SELECT jsonb_agg(jsonb_build_object('key',characteristic.key,
              'valueSchemaVersion',characteristic.value_schema_version,'resolution','DIRECT',
              'sourceSubject',jsonb_build_object('kind','PLACE','subjectId',picked.id),'observedAt',characteristic.observed_at,
              'value',characteristic.payload) ORDER BY characteristic.key) FROM rockdev.subject_characteristics characteristic
              WHERE characteristic.status='ACTIVE' AND ((picked.kind='BOULDER' AND characteristic.boulder_id=picked.id) OR
                (picked.kind<>'BOULDER' AND characteristic.container_place_id=picked.id))),'[]'::jsonb),
            'breadcrumbs',coalesce((WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,name,kind,depth FROM rockdev.development_place_containers WHERE id=picked.parent_id
              UNION ALL SELECT parent.id,parent.parent_id,parent.name,parent.kind,parent.depth FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
              SELECT jsonb_agg(jsonb_build_object('placeId',id,'name',name,'kind',kind) ORDER BY depth) FROM ancestors),'[]'::jsonb)) entry
          FROM picked ORDER BY picked.id`,[cursor.slice(2)||null,input.kind??null,input.includeArchived||input.lifecycle==='ARCHIVED',input.lifecycle??null,input.limit+1,
          input.q?qPattern:null,tideFilter!==undefined,tideFilter?.usableAtHeightMetres??null]);
        entries.push(...saved.rows.slice(0,input.limit).map(row=>row.entry));
        if(saved.rows.length>input.limit)nextCursor=`S:${saved.rows[input.limit-1]!.id}`;
      }
      const areaNames=['Potential rock cluster','Potential rockfall receiving area','Potential exposed bedrock','Potential scouting area'];
      const candidateNames={CLIMBING_FEATURE:['Potential boulder'],SCOUTING_AREA:areaNames,BOULDER:['Potential boulder'],CLIFF_TO_APRON:areaNames} as const;
      const candidateNameMatches=Object.entries(candidateNames).some(([kind,names])=>(!input.kind||input.kind===kind)
        &&names.some(name=>normalizeSearchText(name).includes(input.q)))&&tideFilter===undefined;
      if(!nextCursor&&input.includeCandidates&&candidateNameMatches&&(!input.lifecycle||input.lifecycle==='UNREVIEWED')) {
        if(entries.length===input.limit)nextCursor='C:';
        else {
        // Evaluate candidates in bounded chunks. A 500-item Browse page can
        // otherwise send 2,500 identities through the spatial read function
        // and time out before any saved places are returned.
        const batchSize=Math.max(100,Math.min(250,input.limit*5));
        const candidate=await client.query<{entries:{object_id:string;entry:unknown}[];scanned_count:number;last_scanned:string|null}>(`
          WITH candidate_identities AS MATERIALIZED (
            SELECT DISTINCT raw.object_id FROM rockdev.discovery_candidates raw
            WHERE ($1::uuid IS NULL OR raw.object_id>$1)
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects review WHERE review.object_id=raw.object_id)
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.object_id=raw.object_id)
              AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_objects object WHERE object.id=raw.object_id AND object.boulder_id IS NOT NULL)
            ORDER BY raw.object_id LIMIT $2
          ), effective AS MATERIALIZED (
            SELECT candidate.id,candidate.object_id,candidate.kind,candidate.location,candidate.score,candidate.modalities,
              candidate.created_at,candidate.job_id,candidate.source_id,
              rockdev.discovery_candidate_display_name(candidate.kind,candidate.payload) name
            FROM rockdev.discovery_effective_candidate_read(ARRAY(SELECT object_id FROM candidate_identities)) candidate
            WHERE NOT candidate.excluded AND ($3::text IS NULL OR candidate.kind=$3)
          ), picked AS MATERIALIZED (
            SELECT * FROM effective WHERE ($4::text='' OR strpos(rockdev.normalize_search_text(name),$4)>0)
            ORDER BY object_id LIMIT $5
          ), expanded AS (SELECT picked.object_id,jsonb_build_object('recordType','CANDIDATE','candidateId',picked.id,
            'objectId',picked.object_id,'name',picked.name,'kind',picked.kind,'lifecycle','UNREVIEWED',
            'parentPlaceId',parent.id,'location',ST_AsGeoJSON(picked.location)::jsonb,
            'score',picked.score,'modalities',picked.modalities,'generatedAt',picked.created_at,
            'jobId',picked.job_id,'detectorSourceId',picked.source_id,
            'breadcrumbs',coalesce((WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,name,kind,depth FROM rockdev.development_place_containers WHERE id=parent.id
              UNION ALL SELECT ancestor.id,ancestor.parent_id,ancestor.name,ancestor.kind,ancestor.depth
                FROM rockdev.development_place_containers ancestor JOIN ancestors child ON child.parent_id=ancestor.id)
              SELECT jsonb_agg(jsonb_build_object('placeId',id,'name',name,'kind',kind) ORDER BY depth) FROM ancestors),'[]'::jsonb)) entry
          FROM picked LEFT JOIN LATERAL (
            SELECT container.id FROM rockdev.development_place_containers container
            WHERE container.tombstoned_at IS NULL AND container.lifecycle<>'ARCHIVED'
              AND NOT rockdev.product_place_is_quarantined(container.id,NULL)
              AND ST_Covers(container.footprint,picked.location)
            ORDER BY container.depth DESC,ST_Area(container.footprint::geography),container.id LIMIT 1
          ) parent ON true)
          SELECT coalesce((SELECT jsonb_agg(jsonb_build_object('object_id',object_id,'entry',entry) ORDER BY object_id) FROM expanded),'[]'::jsonb) entries,
            (SELECT count(*)::int FROM candidate_identities) scanned_count,
            (SELECT object_id::text FROM candidate_identities ORDER BY object_id DESC LIMIT 1) last_scanned`,
        [cursor.startsWith('C:')?cursor.slice(2)||null:null,batchSize,input.kind??null,input.q,input.limit-entries.length]);
        const page=candidate.rows[0]!;
        const remaining=input.limit-entries.length;
        entries.push(...page.entries.map(row=>row.entry));
        if(page.scanned_count===batchSize)nextCursor=`C:${page.entries.length===remaining?page.entries.at(-1)!.object_id:page.last_scanned}`;
        }
      }
      const response=RockdevPlaceInventoryResponseSchema.parse(current?{schemaVersion:3,contract:'topomare.rockdev.place-inventory.v3',
        entries,truncated:nextCursor!==null,nextCursor}:{schemaVersion:2,contract:'topomare.rockdev.place-inventory.v2',
        entries:entries.map(entry=>{if(typeof entry!=="object"||entry===null||!("characteristics" in entry))return entry;
          const {characteristics:_characteristics,...retained}=entry as Record<string,unknown>;return retained;}),truncated:nextCursor!==null,nextCursor});
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }

  async tree(
    actorUserId: string,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number;
      characteristicFilters: PlaceCharacteristicFilter[] },
    snapshotClient?:PoolClient,
  ): Promise<RockdevPlaceFeedResponse> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const client = snapshotClient ?? await this.pool.connect();
    try {
      const containers = await this.containerFeedRows(client, input);
      const boulders = input.maximumDepth === 0 && input.rootPlaceId !== undefined
        ? { rows: [] as BoulderRow[] }
        : await this.boulderFeedRows(client,input,input.characteristicFilters[0]);
      const canCurate = (await this.access.check({
        userId: actorUserId,
        applicationKey: "rockdev",
        permissionKey: "rockdev.curate",
      })).allowed;
      const places = [
        ...containers.rows.map((row) => this.containerRecord(row, actorUserId, canCurate)),
        ...boulders.rows.map((row) => this.boulderRecord(row, actorUserId, canCurate)),
      ].slice(0, input.limit);
      return RockdevPlaceFeedResponseSchema.parse({
        schemaVersion: 5,
        contract: "topomare.rockdev.places.v5",
        places,
        truncated: containers.rows.length + boulders.rows.length > input.limit,
      });
    } finally {
      if(!snapshotClient)client.release();
    }
  }

  async mapChildren(actorUserId:string,raw:unknown){
    const query=RockdevMapChildrenQuerySchema.parse(raw);
    await this.requirePermission(actorUserId,'rockdev.view');
    let cursor:ReturnType<typeof mapChildrenCursor>;
    try{cursor=mapChildrenCursor(query);}catch{throw new RockdevPlaceError('invalid_cursor','Map child cursor is invalid for this parent or viewport');}
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL statement_timeout='5s'");
      if(query.parentPlaceId){
        const permitted=await client.query<{available:boolean}>(`WITH RECURSIVE ancestors AS (
          SELECT id,parent_id,lifecycle,tombstoned_at,1 depth FROM rockdev.development_place_containers WHERE id=$1
          UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at,child.depth+1
            FROM rockdev.development_place_containers parent JOIN ancestors child ON parent.id=child.parent_id WHERE child.depth<32)
          SELECT EXISTS(SELECT 1 FROM ancestors) AND NOT EXISTS(SELECT 1 FROM ancestors
            WHERE tombstoned_at IS NOT NULL OR (NOT $2 AND lifecycle='ARCHIVED')
              OR rockdev.product_place_is_quarantined(id,NULL)) available`,[query.parentPlaceId,query.includeArchived]);
        if(!permitted.rows[0]?.available)throw new RockdevPlaceError('place_not_found','Map parent is unavailable');
      }
      const page=await client.query<{kind:'B'|'C';id:string}>(`WITH children AS (
        SELECT 'C'::text kind,place.id FROM rockdev.development_place_containers place
        WHERE place.parent_id IS NOT DISTINCT FROM $1::uuid AND place.tombstoned_at IS NULL
          AND ($2::boolean OR place.lifecycle<>'ARCHIVED') AND NOT rockdev.product_place_is_quarantined(place.id,NULL)
          AND ($5::double precision IS NULL OR ST_Intersects(place.footprint,ST_MakeEnvelope($5,$6,$7,$8,4326)))
        UNION ALL SELECT 'B'::text,boulder.id FROM rockdev.boulders boulder
        WHERE boulder.parent_place_id IS NOT DISTINCT FROM $1::uuid AND boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL
          AND ($2::boolean OR boulder.archived_at IS NULL) AND NOT rockdev.product_place_is_quarantined(NULL,boulder.id)
          AND ($5::double precision IS NULL OR ST_Intersects(boulder.location,ST_MakeEnvelope($5,$6,$7,$8,4326))))
        SELECT kind,id FROM children WHERE $3::text IS NULL OR (kind,id)>($3::text,$4::uuid)
        ORDER BY kind,id LIMIT $9`,[query.parentPlaceId??null,query.includeArchived,cursor?.kind??null,cursor?.id??null,
        query.west??null,query.south??null,query.east??null,query.north??null,query.limit+1]);
      const selected=page.rows.slice(0,query.limit),canCurate=await this.mayCurate(actorUserId);
      const containerIds=selected.filter(row=>row.kind==='C').map(row=>row.id),boulderIds=selected.filter(row=>row.kind==='B').map(row=>row.id);
      const containers=containerIds.length?await client.query<ContainerRow>(`${this.containerSelect()} WHERE place.id=ANY($1::uuid[])`,[containerIds]):{rows:[]};
      const boulders=boulderIds.length?await client.query<BoulderRow>(`${this.boulderSelect()} WHERE boulder.id=ANY($1::uuid[])`,[boulderIds]):{rows:[]};
      const records=new Map<string,RockdevPlaceV5>([
        ...containers.rows.map(row=>[row.id,this.containerRecord(row,actorUserId,canCurate)] as const),
        ...boulders.rows.map(row=>[row.id,this.boulderRecord(row,actorUserId,canCurate)] as const),
      ]);
      const result=RockdevMapChildrenPageSchema.parse({schemaVersion:1,contract:'topomare.rockdev.map-children.v1',
        parentPlaceId:query.parentPlaceId??null,places:selected.map(row=>records.get(row.id)),
        nextCursor:page.rows.length>query.limit?nextMapChildrenCursor(query,selected.at(-1)!):null});
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async treeV4(
    actorUserId: string,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number },
  ) {
    const current = await this.tree(actorUserId, { ...input, characteristicFilters: [] });
    return RockdevPlaceFeedResponseV4Schema.parse({
      schemaVersion: 4,
      contract: "topomare.rockdev.places.v4",
      places: current.places.map((place) => this.withoutCharacteristics(place)),
      truncated: current.truncated,
    });
  }

  async viewport(actorUserId: string, raw: unknown, allEligible = false): Promise<RockdevPlaceFeedResponse> {
    return this.readViewport(actorUserId,RockdevPlaceViewportQuerySchema.parse(raw),allEligible);
  }

  async mapViewport(actorUserId:string,raw:unknown):Promise<RockdevPlaceFeedResponse>{
    return this.readViewport(actorUserId,RockdevMapViewportQuerySchema.parse(raw),true);
  }

  private async readViewport(actorUserId:string,input:ReturnType<typeof RockdevMapViewportQuerySchema.parse>,allEligible:boolean):Promise<RockdevPlaceFeedResponse>{
    await this.requirePermission(actorUserId, "rockdev.view");
    const canCurate = (await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    })).allowed;
    const client = await this.pool.connect();
    try {
      const containers = await client.query<ContainerRow>(`
        WITH RECURSIVE included(id) AS (
          SELECT candidate.id
          FROM rockdev.development_place_containers candidate
          WHERE candidate.tombstoned_at IS NULL
            AND ($6::boolean OR candidate.lifecycle <> 'ARCHIVED')
            AND ($7::boolean OR candidate.lifecycle <> 'BUSTED')
            AND ST_Intersects(candidate.footprint, ST_MakeEnvelope($1, $2, $3, $4, 4326))
          UNION
          SELECT child.parent_id
          FROM rockdev.development_place_containers child
          JOIN included ON included.id = child.id
          WHERE child.parent_id IS NOT NULL
        )
        ${this.containerSelect()}
        JOIN included ON included.id = place.id
        WHERE place.tombstoned_at IS NULL
          AND ($6::boolean OR place.lifecycle <> 'ARCHIVED')
          AND ($7::boolean OR place.lifecycle <> 'BUSTED')
          AND NOT EXISTS (WITH RECURSIVE ancestors AS (
            SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=place.id
            UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
              JOIN ancestors child ON child.parent_id=parent.id)
            SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $6 AND lifecycle='ARCHIVED') OR (NOT $7 AND lifecycle='BUSTED'))
        ORDER BY place.depth, place.name, place.id
        LIMIT $5
      `, [input.west,input.south,input.east,input.north,input.limit+1,input.includeArchived,input.includeBusted===true]);
      const byId = new Map(containers.rows.map((row) => [row.id, row]));
      const revealed = new Set<string>();
      const visibleContainers = containers.rows.filter((row) => {
        if (allEligible) return true;
        if (row.parent_id === null) {
          revealed.add(row.id);
          return true;
        }
        const parent = byId.get(row.parent_id);
        const visible = parent !== undefined && revealed.has(parent.id) &&
          input.zoom >= this.revealZoom(parent.footprint);
        if (visible) revealed.add(row.id);
        return visible;
      });
      const visibleSectors = visibleContainers
        .filter((row) => row.kind === "SECTOR" && input.zoom >= this.revealZoom(row.footprint))
        .map((row) => row.id);
      const boulders = !allEligible && visibleSectors.length === 0 && input.zoom < 10
        ? { rows: [] as BoulderRow[] }
        : await this.viewportBoulderRows(client, allEligible ? {...input, zoom: 22} : input, visibleSectors);
      const matchingContainers = visibleContainers
        .map((row) => this.containerRecord(row, actorUserId, canCurate))
        .filter((place) => matchesCharacteristicFilters(place.characteristics, input.characteristicFilters));
      const places = [
        ...matchingContainers,
        ...boulders.rows.map((row) => this.boulderRecord(row, actorUserId, canCurate)),
      ].slice(0, input.limit);
      return RockdevPlaceFeedResponseSchema.parse({
        schemaVersion: 5,
        contract: "topomare.rockdev.places.v5",
        places,
        truncated: containers.rows.length > input.limit ||
          matchingContainers.length + boulders.rows.length > input.limit,
      });
    } finally {
      client.release();
    }
  }

  /** Read named regions without walking every descendant. The map also needs
   * search areas at overview zooms so their opportunity markers can cluster. */
  async rootRegionViewport(actorUserId:string,raw:unknown,searchAreas=false):Promise<RockdevPlaceFeedResponse> {
    const input=RockdevMapViewportQuerySchema.parse(raw);
    await this.requirePermission(actorUserId,"rockdev.view");
    const canCurate=(await this.access.check({userId:actorUserId,applicationKey:"rockdev",permissionKey:"rockdev.curate"})).allowed;
    const result=await this.pool.query<ContainerRow>(`${this.containerSelect()}
      WHERE place.parent_id IS NULL AND place.tombstoned_at IS NULL
        AND ($6::boolean OR place.lifecycle<>'ARCHIVED')
        AND (
          (place.kind='REGION' AND ($7::boolean OR place.lifecycle<>'BUSTED'))
          OR ($8::boolean AND place.kind='SEARCH_AREA' AND ($7::boolean OR place.lifecycle<>'BUSTED'))
        )
        AND ST_Intersects(place.footprint,ST_MakeEnvelope($1,$2,$3,$4,4326))
      ORDER BY CASE WHEN place.kind='REGION' THEN 0 ELSE 1 END, place.name, place.id LIMIT $5`,
      [input.west,input.south,input.east,input.north,input.limit+1,
        input.includeArchived,input.includeBusted===true,searchAreas]);
    return RockdevPlaceFeedResponseSchema.parse({schemaVersion:5,contract:"topomare.rockdev.places.v5",
      places:result.rows.slice(0,input.limit).map(row=>this.containerRecord(row,actorUserId,canCurate)),
      truncated:result.rows.length>input.limit});
  }

  async viewportV4(actorUserId: string, raw: unknown) {
    const parsed = RockdevPlaceViewportQuerySchema.parse(raw);
    const current = await this.viewport(actorUserId, { ...parsed, characteristicFilters: [] });
    return RockdevPlaceFeedResponseV4Schema.parse({
      schemaVersion: 4,
      contract: "topomare.rockdev.places.v4",
      places: current.places.map((place) => this.withoutCharacteristics(place)),
      truncated: current.truncated,
    });
  }

  async parentCandidates(
    actorUserId: string,
    input: RockdevParentCandidateQuery,
  ): Promise<RockdevParentCandidatesResponse> {
    const requiredPermission = input.kind === "BOULDER"
      ? "rockdev.boulder.add" as const
      : "rockdev.location.create" as const;
    await this.requirePermission(actorUserId, requiredPermission);
    const location = {
      type: "Point" as const,
      coordinates: [input.longitude, input.latitude] as [number, number],
    };
    if (input.kind === "REGION" || input.kind === "SEARCH_AREA") {
      return RockdevParentCandidatesResponseSchema.parse({
        schemaVersion: 2,
        contract: "topomare.rockdev.parent-candidates.v2",
        childKind: input.kind,
        location,
        candidates: [],
      });
    }
    const validKinds = input.kind === "AREA" ? ["REGION", "AREA"]
      : input.kind === "SECTOR" ? ["AREA", "SECTOR"]
        : ["SECTOR"];
    const client = await this.pool.connect();
    try {
      const result = await client.query<{
        id: string;
        kind: "REGION" | "AREA" | "SECTOR";
        name: string;
        depth: number;
        aggregate_revision: string;
        covers: boolean;
        distance_metres: number;
        breadcrumbs: unknown;
      }>(`
        SELECT candidate.id, candidate.kind, candidate.name, candidate.depth,
               candidate.aggregate_revision,
               spatial.covers,
               spatial.distance_metres,
               breadcrumb.items AS breadcrumbs
        FROM rockdev.development_place_containers AS candidate
        CROSS JOIN LATERAL (
          WITH RECURSIVE ancestors AS (
            SELECT place.id, place.kind, place.name, place.parent_id,
                   place.aggregate_revision, place.depth
            FROM rockdev.development_place_containers AS place
            WHERE place.id = candidate.id
            UNION ALL
            SELECT parent.id, parent.kind, parent.name, parent.parent_id,
                   parent.aggregate_revision, parent.depth
            FROM rockdev.development_place_containers AS parent
            JOIN ancestors AS child ON child.parent_id = parent.id
            WHERE parent.tombstoned_at IS NULL
          )
          SELECT jsonb_agg(jsonb_build_object(
            'placeId', id,
            'kind', kind,
            'name', name,
            'aggregateRevision', aggregate_revision
          ) ORDER BY depth) AS items
          FROM ancestors
        ) AS breadcrumb
        CROSS JOIN LATERAL (
          SELECT
            ST_Covers(
              candidate.footprint,
              ST_SetSRID(ST_Point($1, $2), 4326)
            ) AS covers,
            ST_Distance(
              candidate.footprint::geography,
              ST_SetSRID(ST_Point($1, $2), 4326)::geography
            ) AS distance_metres
        ) AS spatial
        WHERE candidate.kind = ANY($3::rockdev.place_kind[])
          AND candidate.depth < 32
          AND candidate.tombstoned_at IS NULL
          AND candidate.lifecycle NOT IN ('BUSTED', 'ARCHIVED')
          AND NOT rockdev.v2_place_has_blocked_ancestor(candidate.id)
          AND NOT rockdev.product_place_is_quarantined(candidate.id,NULL)
        ORDER BY
          (candidate.id = $4::uuid) DESC,
          spatial.covers DESC,
          CASE WHEN spatial.covers THEN candidate.depth END DESC NULLS LAST,
          CASE WHEN NOT spatial.covers THEN spatial.distance_metres END ASC NULLS LAST,
          candidate.depth DESC,
          candidate.name,
          candidate.id
        LIMIT $5
      `, [input.longitude, input.latitude, validKinds,
        input.selectedParentPlaceId ?? null, input.limit]);
      const candidates = result.rows.map((row) => ({
        placeId: row.id,
        kind: row.kind,
        name: row.name,
        depth: Number(row.depth),
        aggregateRevision: Number(row.aggregate_revision),
        containmentStatus: row.covers ? "COVERS" as const : "OUTSIDE" as const,
        distanceMetres: Number(row.distance_metres),
        breadcrumbs: row.breadcrumbs,
      }));
      const selected = input.selectedParentPlaceId
        ? candidates.find((candidate) => candidate.placeId === input.selectedParentPlaceId)
        : undefined;
      const recommended = selected ?? candidates.find((candidate) =>
        candidate.containmentStatus === "COVERS") ?? candidates[0];
      const basis = selected ? "SELECTED_CONTEXT" as const
        : recommended?.containmentStatus === "COVERS" ? "DEEPEST_COVERING" as const
          : "NEAREST" as const;
      return RockdevParentCandidatesResponseSchema.parse({
        schemaVersion: 2,
        contract: "topomare.rockdev.parent-candidates.v2",
        childKind: input.kind,
        location,
        candidates,
        ...(recommended ? {
          recommendation: {
            parentPlaceId: recommended.placeId,
            basis,
            outsideFootprint: recommended.containmentStatus === "OUTSIDE",
          },
        } : {}),
      });
    } finally {
      client.release();
    }
  }

  async createPointProposal(
    actorUserId: string,
    input: RockdevPointPlaceProposalRequest,
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevPointPlaceProposalRequestSchema.parse(input);
    if (request.kind === "REGION" || request.kind === "SEARCH_AREA") {
      return this.createPointRegion(actorUserId, request);
    }
    if (request.kind === "BOULDER") {
      return this.createBoulder(actorUserId, {
        mutationId: request.mutationId,
        parentPlaceId: request.parentPlaceId,
        expectedParentAggregateRevision: request.expectedParentAggregateRevision,
        name: request.name,
        featureKind: request.featureKind,
        ...(request.notes === undefined ? {} : { notes: request.notes }),
        location: request.location,
        positionSource: request.positionSource,
      });
    }
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:point-place-proposal:${actorUserId}:${request.mutationId}`],
      );
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError(
            "idempotency_conflict",
            "mutation ID already created different point-place work",
          );
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      if(this.manualGroupsRetired())throw new RockdevPlaceError("invalid_place_kind","Manual Area and Sector creation is retired");
      const parent = request.parentPlaceId ? await this.lockContainer(client, request.parentPlaceId) : undefined;
      if (parent) this.requireChildKind(parent.kind, request.kind);
      if (parent && parent.depth >= 32) {
        throw new RockdevPlaceError("invalid_parent", "place hierarchy has reached its depth limit");
      }
      if (parent && Number(parent.aggregate_revision) !== request.expectedParentAggregateRevision) {
        throw new RockdevPlaceError("revision_conflict", "parent changed before point-place creation");
      }
      await this.assertAncestorAvailable(client, parent?.id ?? null);
      const placeId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by, search_target
        ) VALUES (
          $1, $2::rockdev.place_kind, $3, $4, $5, 'POTENTIAL_UNVISITED',
          ST_SetSRID(ST_GeomFromGeoJSON($6),4326)::geometry(Point,4326),
          ST_Buffer(
            ST_SetSRID(ST_GeomFromGeoJSON($6),4326)::geography,
            $7::double precision
          )::geometry(Polygon,4326),
          'PROVISIONAL', 'DIRECT', $8
        )
        RETURNING ${this.containerReturning()}
      `, [placeId, request.kind, parent?.id ?? null, parent ? parent.depth + 1 : 0, request.name,
        JSON.stringify(request.location), POINT_PROPOSAL_RADIUS_METRES, actorUserId]);
      const row = inserted.rows[0];
      if (!row) throw new RockdevPlaceError("place_not_found", "point-place proposal was not created");
      const basis = {
        kind: "POINT_PLACE_PROPOSAL",
        request,
        footprintRadiusMetres: POINT_PROPOSAL_RADIUS_METRES,
      };
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        )
        SELECT $1, id, 1, label_point, footprint, footprint_mode, $3::jsonb, $4, $5
        FROM rockdev.development_place_containers WHERE id = $2
      `, [randomUUID(), placeId, JSON.stringify(basis), this.digest(basis), actorUserId]);
      await this.bumpContainerStructure(client, parent?.id ?? null, actorUserId, request.mutationId);
      const place = this.containerRecord(
        this.withEmptyContainerBlockers(row), actorUserId, canCurate,
      );
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, aggregate_revision, occurred_at
        ) VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,$6::jsonb,1,clock_timestamp())
      `, [randomUUID(), request.mutationId, placeId, actorUserId,
        requestSha256, JSON.stringify(place)]);
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async previewContainer(
    actorUserId: string,
    input: RockdevContainerGeometryPreviewRequest,
  ): Promise<RockdevGeometryPreviewV2> {
    const request = RockdevContainerGeometryPreviewRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",[`rockdev:place-preview:${actorUserId}:${request.mutationId}`]);
      const replay = await client.query<PreviewRow>(`
        SELECT id, actor_user_id, request_sha256, parent_place_id,
               parent_aggregate_revision, child_revision_bindings,
               ST_AsGeoJSON(computed_label_point)::text AS computed_label_point,
               ST_AsGeoJSON(computed_footprint)::text AS computed_footprint,
               direct_sibling_subtree_ids, basis, basis_sha256, created_at, expires_at
        FROM rockdev.place_geometry_previews
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already has a different preview request");
        }
        await client.query("COMMIT");
        return this.previewRecord(replay.rows[0]);
      }
      if(this.manualGroupsRetired())throw new RockdevPlaceError("invalid_place_kind","Manual Area and Sector creation is retired");
      const parent = await this.lockContainer(client, request.parentPlaceId);
      if (Number(parent.aggregate_revision) !== request.expectedParentAggregateRevision) {
        throw new RockdevPlaceError("revision_conflict", "parent aggregate changed before geometry preview");
      }
      this.requireChildKind(parent.kind, request.kind);
      await this.assertAncestorAvailable(client, parent.id);

      let geometry: { labelPoint: unknown; footprint: unknown; siblingIds: string[]; boulderIds: string[] };
      if (request.basis.mode === "PROVISIONAL") {
        await this.assertContainerGeometry(client,request.basis.footprint,request.basis.labelPoint);
        geometry = {
          labelPoint: request.basis.labelPoint,
          footprint: request.basis.footprint,
          siblingIds: [],
          boulderIds: [],
        };
      } else {
        geometry = await this.knownBoulderGeometry(
          client,
          parent.id,
          request.basis.boulderPlaceIds,
        );
      }
      const childBindings = await this.childBindings(client, geometry.siblingIds, geometry.boulderIds);
      const previewId = randomUUID();
      const basis = {
        request,
        parentAggregateRevision: Number(parent.aggregate_revision),
        childRevisionBindings: childBindings,
      };
      const basisSha256 = this.digest(basis);
      const inserted = await client.query<PreviewRow>(`
        INSERT INTO rockdev.place_geometry_previews (
          id, mutation_id, actor_user_id, request_sha256, parent_place_id,
          parent_aggregate_revision, child_revision_bindings,
          computed_label_point, computed_footprint, direct_sibling_subtree_ids,
          basis, basis_sha256, created_at, expires_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7::jsonb,
          ST_SetSRID(ST_GeomFromGeoJSON($8), 4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($9), 4326)::geometry(Polygon,4326),
          $10::uuid[], $11::jsonb, $12, statement_timestamp(), statement_timestamp() + interval '15 minutes'
        )
        RETURNING id, actor_user_id, request_sha256, parent_place_id,
                  parent_aggregate_revision, child_revision_bindings,
                  ST_AsGeoJSON(computed_label_point)::text AS computed_label_point,
                  ST_AsGeoJSON(computed_footprint)::text AS computed_footprint,
                  direct_sibling_subtree_ids, basis, basis_sha256, created_at, expires_at
      `, [
        previewId,
        request.mutationId,
        actorUserId,
        requestSha256,
        parent.id,
        parent.aggregate_revision,
        JSON.stringify(childBindings),
        JSON.stringify(geometry.labelPoint),
        JSON.stringify(geometry.footprint),
        geometry.siblingIds,
        JSON.stringify(basis),
        basisSha256,
      ]);
      await client.query("COMMIT");
      return this.previewRecord(inserted.rows[0]!);
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createRegion(
    actorUserId: string,
    input: RockdevRegionCreateV2Request,
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevRegionCreateV2RequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.admin");
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already created different Region work");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      if(this.manualGroupsRetired())throw new RockdevPlaceError("invalid_place_kind","Manual Region creation is retired");
      await this.assertContainerGeometry(client,request.footprint,request.labelPoint);
      const regionId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by, search_target
        ) VALUES (
          $1, 'REGION', NULL, 0, $2, 'POTENTIAL_UNVISITED',
          ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($4),4326)::geometry(Polygon,4326),
          'CURATED', 'DIRECT', $5
        )
        RETURNING ${this.containerReturning()}
      `, [regionId, request.name, JSON.stringify(request.labelPoint),
        JSON.stringify(request.footprint), actorUserId]);
      const basis = { kind: "REGION_CREATED", requestSha256 };
      const basisSha256 = this.digest(basis);
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        ) VALUES (
          $1,$2,1,
          ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($4),4326)::geometry(Polygon,4326),
          'CURATED',$5::jsonb,$6,$7
        )
      `, [randomUUID(), regionId, JSON.stringify(request.labelPoint),
        JSON.stringify(request.footprint), JSON.stringify(basis), basisSha256, actorUserId]);
      const place = this.containerRecord(
        this.withEmptyContainerBlockers(inserted.rows[0]!), actorUserId, true,
      );
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, aggregate_revision, occurred_at
        ) VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,$6::jsonb,1,clock_timestamp())
      `, [randomUUID(), request.mutationId, regionId, actorUserId,
        requestSha256, JSON.stringify(place)]);
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  private async createPointRegion(
    actorUserId: string,
    input: {
      kind: "REGION" | "SEARCH_AREA";
      mutationId: string;
      name: string;
      location: { type: "Point"; coordinates: [number, number] };
      radiusMetres?: number;
      /** What a search area searches for (user, 2026-11-12); boulders unless the person marked cliffs. */
      searchTarget?: "BOULDERS" | "CLIFFS";
    },
    transaction?:PoolClient, initialLifecycle:RockdevPlaceLifecycle="POTENTIAL_UNVISITED", nativeFootprint?:unknown,
  ): Promise<RockdevPlaceMutationResponse> {
    // Keep the existing immutable action binding so accepted point requests still replay: a boulder search, the
    // default, binds exactly as before; only a cliff search adds its target.
    const searchTarget = input.kind === "SEARCH_AREA" && input.searchTarget === "CLIFFS" ? "CLIFFS" : null;
    const request = { kind:input.kind, mutationId: input.mutationId, name: input.name, location: input.location,
      ...(searchTarget ? { searchTarget } : {}) };
    const radiusMetres = input.kind === "SEARCH_AREA"
      ? SearchAreaRadiusMetresSchema.parse(input.radiusMetres ?? SEARCH_AREA_RADIUS_DEFAULT_METRES)
      : POINT_PROPOSAL_RADIUS_METRES;
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const basis = {
      kind: "MARKER_PROPOSAL",
      request,
      // A saved candidate polygon is the footprint. The radius applies only to a point circle.
      ...(nativeFootprint?{scannerProspectFootprint:nativeFootprint}:{footprintRadiusMetres:radiusMetres}),
      ...(initialLifecycle!=="POTENTIAL_UNVISITED"?{initialLifecycle}:{}),
    };
    const requestSha256 = this.digest(basis);
    const basisSha256 = this.digest(basis);
    const client = transaction ?? await this.pool.connect();
    try {
      if(!transaction)await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:place-marker-proposal:${actorUserId}:${request.mutationId}`],
      );
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError(
            "idempotency_conflict",
            "mutation ID already created different point Region work",
          );
        }
        if(!transaction)await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      if(this.manualGroupsRetired()&&request.kind==="REGION")throw new RockdevPlaceError(
        "invalid_place_kind","Manual Region creation is retired");
      const placeId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by, search_target
        ) VALUES (
          $1, $8::rockdev.place_kind, NULL, 0, $2, $7::rockdev.place_lifecycle,
          ST_SetSRID(ST_Point($3, $4), 4326)::geometry(Point,4326),
          CASE WHEN $9::text IS NULL THEN ST_Buffer(
            ST_SetSRID(ST_Point($3, $4), 4326)::geography,
            $5::double precision
          )::geometry(Polygon,4326) ELSE ST_SetSRID(ST_GeomFromGeoJSON($9),4326)::geometry(Polygon,4326) END,
          'PROVISIONAL', 'DIRECT', $6, $10
        )
        RETURNING ${this.containerReturning()}
      `, [
        placeId,
        request.name,
        request.location.coordinates[0],
        request.location.coordinates[1],
        radiusMetres,
        actorUserId, initialLifecycle, request.kind,nativeFootprint?JSON.stringify(nativeFootprint):null,
        input.kind === "SEARCH_AREA" ? (searchTarget ?? "BOULDERS") : null,
      ]);
      const row = inserted.rows[0];
      if (!row) throw new RockdevPlaceError("place_not_found", "point Region was not created");
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        )
        SELECT $1, id, 1, label_point, footprint, footprint_mode, $3::jsonb, $4, $5
        FROM rockdev.development_place_containers
        WHERE id = $2
      `, [randomUUID(), placeId, JSON.stringify(basis), basisSha256, actorUserId]);
      const place = this.containerRecord(
        this.withEmptyContainerBlockers(row),
        actorUserId,
        canCurate,
      );
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, aggregate_revision, occurred_at
        ) VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,$6::jsonb,1,clock_timestamp())
      `, [randomUUID(), request.mutationId, placeId, actorUserId,
        requestSha256, JSON.stringify(place)]);
      if(!transaction)await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      if(!transaction)await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      if(!transaction)client.release();
    }
  }

  async updateSearchAreaRadius(
    actorUserId: string,
    placeId: string,
    input: unknown,
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevSearchAreaRadiusRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const requestSha256 = this.digest({ placeId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client, actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already changed a different search area radius");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      await this.waitForFieldEditors(client, placeId);
      const before = await this.lockContainer(client, placeId);
      if (before.kind !== "SEARCH_AREA") {
        throw new RockdevPlaceError("invalid_place_kind", "Only a search area has an editable radius");
      }
      if (Number(before.aggregate_revision) !== request.expectedAggregateRevision ||
          Number(before.geometry_revision) !== request.expectedGeometryRevision) {
        throw new RockdevPlaceError("revision_conflict", "This search area changed before the radius was saved.");
      }
      const shape = await client.query<{ holes: number; area_m: number; min_m: number; max_m: number; points: number }>(`
        SELECT ST_NumInteriorRings(footprint)::int AS holes,
          ST_Area(footprint::geography) AS area_m,
          ST_NPoints(ST_ExteriorRing(footprint))::int AS points,
          (SELECT min(ST_Distance(label_point::geography, dumped.geom::geography))
            FROM ST_DumpPoints(ST_ExteriorRing(footprint)) AS dumped) AS min_m,
          (SELECT max(ST_Distance(label_point::geography, dumped.geom::geography))
            FROM ST_DumpPoints(ST_ExteriorRing(footprint)) AS dumped) AS max_m
        FROM rockdev.development_place_containers WHERE id = $1
      `, [placeId]);
      const measured = shape.rows[0];
      const holes = Number(measured?.holes);
      const points = Number(measured?.points);
      const minMetres = Number(measured?.min_m);
      const maxMetres = Number(measured?.max_m);
      const radius = (minMetres + maxMetres) / 2;
      const expectedArea = Math.PI * radius * radius;
      const area = Number(measured?.area_m);
      // Squares share equidistant corners, so area and vertex count keep a mapped outline intact.
      if (!measured || holes !== 0 || points < 9 || !(minMetres > 0) ||
          maxMetres / minMetres > SEARCH_AREA_CIRCLE_SPAN_RATIO ||
          area < expectedArea * SEARCH_AREA_CIRCLE_AREA_RATIO_MIN ||
          area > expectedArea * SEARCH_AREA_CIRCLE_AREA_RATIO_MAX) {
        throw new RockdevPlaceError("invalid_geometry", "This search area keeps its mapped outline.");
      }
      await client.query(`
        UPDATE rockdev.development_place_containers
        SET footprint = ST_Buffer(label_point::geography, $2::double precision)::geometry(Polygon,4326),
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1 AND kind = 'SEARCH_AREA'
      `, [placeId, request.radiusMetres]);
      const basis = {
        kind: "SEARCH_AREA_RADIUS",
        radiusMetres: request.radiusMetres,
        previousAggregateRevision: request.expectedAggregateRevision,
        previousGeometryRevision: request.expectedGeometryRevision,
      };
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        )
        SELECT $1, id, geometry_revision, label_point, footprint, footprint_mode, $3::jsonb, $4, $5
        FROM rockdev.development_place_containers WHERE id = $2
      `, [randomUUID(), placeId, JSON.stringify(basis), this.digest(basis), actorUserId]);
      const place = this.containerRecord(await this.loadContainer(client, placeId), actorUserId, canCurate);
      const actionId = randomUUID(), occurredAt = new Date().toISOString();
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, previous_aggregate_revision,
          aggregate_revision, occurred_at
        ) VALUES ($1,$2,'GEOMETRY_CONFIRMED',$3,$4,$5,$6::jsonb,$7,$8,$9)
      `, [actionId, request.mutationId, placeId, actorUserId, requestSha256,
        JSON.stringify(place), request.expectedAggregateRevision,
        request.expectedAggregateRevision + 1, occurredAt]);
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async updateGeometry(
    actorUserId: string,
    placeId: string,
    input: RockdevPlaceGeometryUpdateRequest,
  ): Promise<RockdevPlaceMutationResponse | RockdevPlaceMerginCommandResponse> {
    const request = RockdevPlaceGeometryUpdateRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.curate");
    await this.assertContainerGeometry(this.pool,request.footprint,request.labelPoint);
    const requestSha256 = this.digest({ placeId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already changed different geometry");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      await this.waitForFieldEditors(client,placeId);
      if(this.manualGroupsRetired())throw new RockdevPlaceError("invalid_place_kind","Manual group boundary edits are retired");
      const before = await this.lockContainer(client, placeId);
      if (Number(before.aggregate_revision) !== request.expectedAggregateRevision ||
          Number(before.geometry_revision) !== request.expectedGeometryRevision) {
        throw new RockdevPlaceError("revision_conflict", "place geometry changed before confirmation");
      }
      await this.assertAncestorAvailable(client, before.id);
      const coverage = await client.query<{ valid: boolean }>(`
        WITH RECURSIVE descendants(id) AS (
          SELECT $1::uuid
          UNION ALL
          SELECT child.id
          FROM rockdev.development_place_containers child
          JOIN descendants parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
        )
        SELECT NOT EXISTS (
          SELECT 1
          FROM rockdev.boulders boulder
          WHERE boulder.place_epoch = 2
            AND boulder.parent_place_id IN (SELECT id FROM descendants)
            AND boulder.archived_at IS NULL
            AND boulder.tombstoned_at IS NULL
            AND boulder.location IS NOT NULL
            AND NOT ST_Covers(
              ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Polygon,4326),
              boulder.location
            )
        ) AS valid
      `, [placeId, JSON.stringify(request.footprint)]);
      if (coverage.rows[0]?.valid !== true) {
        throw new RockdevPlaceError(
          "preview_drift",
          "curated footprint must cover every active located descendant Boulder",
        );
      }
      const updated = await client.query<ContainerRow>(`
        UPDATE rockdev.development_place_containers
        SET label_point = ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Point,4326),
            footprint = ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Polygon,4326),
            footprint_mode = 'CURATED', grouping_mode = 'MANUAL',
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1
        RETURNING ${this.containerReturning()}
      `, [placeId, JSON.stringify(request.labelPoint), JSON.stringify(request.footprint)]);
      await client.query("UPDATE rockdev.boulders SET membership_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE parent_place_id=$1 AND tombstoned_at IS NULL AND membership_mode<>'MANUAL'", [placeId]);
      const basis = {
        kind: "CURATED_GEOMETRY_CONFIRMED",
        reason: request.reason,
        previousAggregateRevision: request.expectedAggregateRevision,
        previousGeometryRevision: request.expectedGeometryRevision,
        requestSha256,
      };
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        ) VALUES (
          $1,$2,$3,
          ST_SetSRID(ST_GeomFromGeoJSON($4),4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($5),4326)::geometry(Polygon,4326),
          'CURATED',$6::jsonb,$7,$8
        )
      `, [randomUUID(), placeId, request.expectedGeometryRevision + 1,
        JSON.stringify(request.labelPoint), JSON.stringify(request.footprint),
        JSON.stringify(basis), this.digest(basis), actorUserId]);
      if (!updated.rows[0]) throw new RockdevPlaceError("place_not_found", "v2 container was not found");
      const place = this.containerRecord(await this.loadContainer(client, placeId), actorUserId, true);
      const actionId = randomUUID(), occurredAt = new Date().toISOString();
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, previous_aggregate_revision,
          aggregate_revision, occurred_at
        ) VALUES ($1,$2,'GEOMETRY_CONFIRMED',$3,$4,$5,$6::jsonb,$7,$8,$9)
      `, [actionId, request.mutationId, placeId, actorUserId, requestSha256,
        JSON.stringify(place), request.expectedAggregateRevision,
        request.expectedAggregateRevision + 1, occurredAt]);
      await this.retainActionDetail(client, {actionId, actionSource:"PLACE", placeId, actorUserId,
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, afterAggregateRevision:place.aggregateRevision, requestSha256, occurredAt});
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async confirmContainer(
    actorUserId: string,
    input: unknown,
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevGeometryPreviewConfirmationRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const actionReplay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (actionReplay) {
        if (actionReplay.requestSha256 !== this.digest(request)) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already confirmed a different preview");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: actionReplay.response, replayed: true });
      }
      if(this.manualGroupsRetired())throw new RockdevPlaceError("invalid_place_kind","Manual Area and Sector creation is retired");
      const previewResult = await client.query<PreviewRow>(`
        SELECT id, actor_user_id, request_sha256, parent_place_id,
               parent_aggregate_revision, child_revision_bindings,
               ST_AsGeoJSON(computed_label_point)::text AS computed_label_point,
               ST_AsGeoJSON(computed_footprint)::text AS computed_footprint,
               direct_sibling_subtree_ids, basis, basis_sha256, created_at, expires_at
        -- Preview rows are immutable. A row lock adds no serialization here and
        -- would require UPDATE authority on this append-only evidence table.
        FROM rockdev.place_geometry_previews WHERE id = $1
      `, [request.previewId]);
      const preview = previewResult.rows[0];
      if (!preview || preview.actor_user_id !== actorUserId || preview.request_sha256 !== request.requestSha256) {
        throw new RockdevPlaceError("place_not_found", "geometry preview was not found for this actor and request");
      }
      if (preview.expires_at.getTime() <= Date.now()) {
        throw new RockdevPlaceError("preview_expired", "geometry preview expired after 15 minutes");
      }
      const parent = await this.lockContainer(client, preview.parent_place_id);
      const basis = preview.basis as { request: RockdevContainerGeometryPreviewRequest };
      const original = RockdevContainerGeometryPreviewRequestSchema.parse(basis.request);
      const currentGeometry = original.basis.mode === "KNOWN_BOULDERS"
        ? await this.knownBoulderGeometry(client, parent.id, original.basis.boulderPlaceIds)
        : undefined;
      const currentChildBindings = await this.childBindings(
        client,
        currentGeometry?.siblingIds ?? preview.direct_sibling_subtree_ids,
        currentGeometry?.boulderIds ?? [],
      );
      const recomputedBasis = {
        request: original,
        parentAggregateRevision: Number(parent.aggregate_revision),
        childRevisionBindings: currentChildBindings,
      };
      const recomputedSha256 = this.digest(recomputedBasis);
      if (recomputedSha256 !== preview.basis_sha256) {
        throw new RockdevPlaceError("preview_drift", "parent or child basis changed after preview");
      }
      const placeId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by, search_target
        ) VALUES (
          $1, $2::rockdev.place_kind, $3, $4, $5, 'POTENTIAL_UNVISITED',
          ST_SetSRID(ST_GeomFromGeoJSON($6),4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($7),4326)::geometry(Polygon,4326),
          $8::rockdev.place_footprint_mode, 'DIRECT', $9
        )
        RETURNING ${this.containerReturning()}
      `, [
        placeId,
        original.kind,
        parent.id,
        parent.depth + 1,
        original.name,
        preview.computed_label_point,
        preview.computed_footprint,
        original.basis.mode === "PROVISIONAL" ? "PROVISIONAL" : "AUTOMATIC",
        actorUserId,
      ]);
      await client.query(`
        INSERT INTO rockdev.place_geometry_revisions (
          id, place_id, geometry_revision, label_point, footprint, footprint_mode,
          basis, basis_sha256, actor_user_id
        ) VALUES (
          $1, $2, 1,
          ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($4),4326)::geometry(Polygon,4326),
          $5::rockdev.place_footprint_mode, $6::jsonb, $7, $8
        )
      `, [randomUUID(), placeId, preview.computed_label_point, preview.computed_footprint,
        original.basis.mode === "PROVISIONAL" ? "PROVISIONAL" : "AUTOMATIC",
        JSON.stringify(recomputedBasis), recomputedSha256, actorUserId]);
      await this.bumpContainerStructure(client, parent.id, actorUserId, request.mutationId);
      if (original.basis.mode === "KNOWN_BOULDERS") {
        await this.reparentPreviewMembers(client, {
          previousParentId: parent.id,
          newParentId: placeId,
          newParentKind: original.kind,
          directSiblingIds: currentGeometry?.siblingIds ?? [],
          boulderIds: currentGeometry?.boulderIds ?? [],
          actorUserId,
          originatingMutationId: request.mutationId,
        });
        await this.refreshAncestorFootprints(client, parent.id, actorUserId, request.mutationId);
        await this.refreshAncestorFootprints(client, placeId, actorUserId, request.mutationId);
      }
      const place = this.containerRecord(await this.loadContainer(client, placeId), actorUserId, canCurate);
      await client.query(`
        INSERT INTO rockdev.place_geometry_confirmations (
          id, mutation_id, preview_id, actor_user_id, request_sha256,
          recomputed_basis_sha256, resulting_place_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7)
      `, [randomUUID(), request.mutationId, preview.id, actorUserId,
        this.digest(request), recomputedSha256, placeId]);
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, aggregate_revision, occurred_at
        ) VALUES ($1,$2,'CONTAINER_CREATED',$3,$4,$5,$6::jsonb,1,clock_timestamp())
      `, [randomUUID(), request.mutationId, placeId, actorUserId,
        this.digest(request), JSON.stringify(place)]);
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async createBoulder(
    actorUserId: string,
    input: RockdevBoulderCreateV3Request,
    transaction?:PoolClient, initialLifecycle:RockdevPlaceLifecycle="POTENTIAL_UNVISITED",
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevBoulderCreateV3RequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.boulder.add");
    const canCurate = await this.mayCurate(actorUserId);
    const requestSha256 = this.digest(initialLifecycle==="POTENTIAL_UNVISITED"?request:{...request,initialLifecycle});
    const client = transaction ?? await this.pool.connect();
    try {
      if(!transaction)await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:boulder-place:${actorUserId}:${request.mutationId}`],
      );
      const replay = await this.boulderActionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) throw new RockdevPlaceError("idempotency_conflict", "mutation ID already created different Boulder work");
        if(!transaction)await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      if(request.parentPlaceId)throw new RockdevPlaceError("invalid_parent","Boulder grouping is automatic; create it at its location");
      if(["DEVELOPMENT_STARTED","DEVELOPMENT_ADVANCED"].includes(initialLifecycle))throw new RockdevPlaceError(
        "invalid_place_kind","A Boulder becomes Early when its first active photo is saved");
      const parent = request.parentPlaceId ? await this.lockContainer(client, request.parentPlaceId) : undefined;
      if (parent && parent.kind !== "SECTOR") throw new RockdevPlaceError("invalid_parent", "Boulder parent must be a Sector");
      if (parent && parent.depth >= 32) {
        throw new RockdevPlaceError("invalid_parent", "place hierarchy has reached its depth limit");
      }
      if (parent && Number(parent.aggregate_revision) !== request.expectedParentAggregateRevision) {
        throw new RockdevPlaceError("revision_conflict", "Sector changed before Boulder creation");
      }
      await this.assertAncestorAvailable(client, parent?.id ?? null);
      const boulderId = randomUUID();
      const inserted = await client.query<BoulderRow>(`
        INSERT INTO rockdev.boulders (
          id, site_id, name, notes, source_project_id, source_feature_id,
          current_source_version, created_by, source_kind, place_epoch,
          parent_place_id, location, position_source, aggregate_revision,
          geometry_revision, creation_origin, standalone_lifecycle, feature_kind, membership_mode
        ) VALUES (
          $1, NULL, $2, $7, NULL, NULL, NULL, $3, 'DIRECT', 2, $4,
          CASE WHEN $5::jsonb IS NULL THEN NULL ELSE
            ST_SetSRID(ST_GeomFromGeoJSON($5::text),4326)::geometry(Point,4326) END,
          $6, 1, 1, 'DIRECT', $8::rockdev.place_lifecycle, $9, CASE WHEN $4::uuid IS NULL THEN 'AUTOMATIC' ELSE 'MANUAL' END
        )
        RETURNING ${this.boulderReturningWithoutFacts(parent?.depth ?? -1, initialLifecycle)}
      `, [boulderId, request.name, actorUserId, parent?.id ?? null,
        request.location ? JSON.stringify(request.location) : null, request.positionSource ?? null,
        request.notes ?? null,initialLifecycle,request.featureKind]);
      // A candidate review binds the discovery identity before recording the stage.
      if(!transaction)await recordPhysicalStage(client,this.pool,actorUserId,boulderId,request.mutationId);
      await reconcilePlaceGroups(client,actorUserId,request.mutationId);
      const row = await this.loadBoulder(client,boulderId);
      const place = this.boulderRecord(row, actorUserId, canCurate);
      await this.bumpContainerStructure(client, parent?.id ?? null, actorUserId, request.mutationId);
      if (request.location) {
        await this.refreshAncestorFootprints(client, parent?.id ?? null, actorUserId, request.mutationId);
      }
      await client.query(`
        INSERT INTO rockdev.boulder_place_actions (
          id, mutation_id, action_kind, target_boulder_id, parent_place_id,
          actor_user_id, request_sha256, response_snapshot, aggregate_revision,
          geometry_revision, occurred_at
        ) VALUES ($1,$2,'BOULDER_CREATED',$3,$4,$5,$6,$7::jsonb,1,1,clock_timestamp())
      `, [randomUUID(), request.mutationId, boulderId, parent?.id ?? null, actorUserId,
        requestSha256, JSON.stringify(place)]);
      if(!transaction)await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      if(!transaction)await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      if(!transaction)client.release();
    }
  }

  /** Direct detections become physical records; rockfall predicts a search location. */
  async correctFromObservation(actor:string,client:PoolClient,objectId:string,presence:"PRESENT"|"ABSENT"|"UNCERTAIN",mutationId:string,featureKind:string) {
    const place=await linkedPhysicalPlace(client,objectId);
    if(!place||presence==="UNCERTAIN")return;
    const lifecycle=correctedPhysicalStage(place.lifecycle,presence);
    if(lifecycle!==place.lifecycle) {
      if(lifecycle==="BUSTED"&&(await client.query<{count:number}>(
        "SELECT rockdev.active_boulder_photo_count($1) count",[place.id])).rows[0]!.count>0)
        throw new RockdevPlaceError("invalid_place_kind","Archive active photos before marking this Boulder Busted");
      await this.requirePermission(actor,"rockdev.location.transition");
      await client.query("UPDATE rockdev.boulders SET standalone_lifecycle=$2::rockdev.place_lifecycle,aggregate_revision=aggregate_revision+1 WHERE id=$1",[place.id,lifecycle]);
      await reconcilePlaceGroups(client,actor,mutationId);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.place.stage.corrected_by_evidence','rockdev.place',$2,$3)`,[actor,place.id,JSON.stringify({objectId,observationId:mutationId,previous:place.lifecycle,lifecycle,source:place.source_kind})]);
    }
  }

  async reviewDiscoveryCandidate(actorUserId:string,candidateId:string,raw:unknown):Promise<RockdevPlaceMutationResponse> {
    const request=DiscoveryPlaceReviewRequestSchema.parse(raw);
    await this.requirePermission(actorUserId,"rockdev.location.create");
    if(request.lifecycle!=="POTENTIAL_UNVISITED")await this.requirePermission(actorUserId,"rockdev.location.transition");
    const sha=this.digest({actorUserId,candidateId,request}),client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const identity=(await client.query<{object_id:string}>("SELECT object_id FROM rockdev.discovery_candidates WHERE id=$1",[candidateId])).rows[0];
      if(!identity)throw new RockdevPlaceError("place_not_found","Discovery candidate is unavailable");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-observation:${identity.object_id}`]);
      const prior=(await client.query<{request_sha256:string;response_snapshot:RockdevPlaceV5}>(
        "SELECT request_sha256,response_snapshot FROM rockdev.discovery_place_reviews WHERE object_id=$1 OR request_id=$2",[identity.object_id,request.requestId])).rows[0];
      if(prior){
        if(prior.request_sha256!==sha)throw new RockdevPlaceError("revision_conflict","This candidate is already reviewed. Open its development place.");
        await client.query("COMMIT");return RockdevPlaceMutationResponseSchema.parse({place:prior.response_snapshot,replayed:true});
      }
      if((await client.query<{superseded:boolean}>('SELECT rockdev.discovery_candidate_is_superseded($1) superseded',[candidateId])).rows[0]!.superseded)
        throw new RockdevPlaceError('revision_conflict','This candidate has been superseded. Inspect its history or use the current result.');
      await client.query("SELECT set_config('rockdev.scanner_revisions',jsonb_build_array(revision_id)::text,true),set_config('rockdev.scanner_history','true',true),set_config('rockdev.scanner_candidate',$1::uuid::text,true) FROM rockdev.discovery_candidates c JOIN rockdev.discovery_scan_revision_bindings r ON r.job_id=c.job_id WHERE c.id=$1",[candidateId]);
      const candidate=(await client.query<{kind:string;location:{type:"Point";coordinates:[number,number]};revision:number;footprint:unknown;area_type:string|null}>(
        `SELECT kind,ST_AsGeoJSON(location)::jsonb location,ST_AsGeoJSON(footprint)::jsonb footprint,coalesce(revision,0)::int revision,payload->>'areaType' area_type
         FROM rockdev.discovery_effective_candidate_read(ARRAY[$1::uuid])`,[identity.object_id])).rows[0];
      if(!candidate||candidate.revision!==request.expectedObservationRevision)throw new RockdevPlaceError("revision_conflict","Candidate evidence changed. Reload before reviewing it.");
      const oldLink=await client.query(`SELECT 1 FROM rockdev.discovery_boulder_links WHERE object_id=$1
        UNION ALL SELECT 1 FROM rockdev.discovery_objects WHERE id=$1 AND boulder_id IS NOT NULL
        UNION ALL SELECT 1 FROM rockdev.discovery_reviewed_objects WHERE object_id=$1`,[identity.object_id]);
      if(oldLink.rowCount)throw new RockdevPlaceError("revision_conflict","This object already has a development place.");
      const name=request.name,mutationId=request.requestId,location=candidate.location;
      if(['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.kind)&&!['POTENTIAL_UNVISITED','BUSTED'].includes(request.lifecycle))throw new RockdevPlaceError('invalid_place_kind','Search areas can only be Potential or Busted');
      const result=!['CLIFF_TO_APRON','SCOUTING_AREA'].includes(candidate.kind)
        ?await this.createBoulder(actorUserId,{mutationId,name,location,positionSource:'MANUAL',featureKind:'BOULDER',parentPlaceId:null,expectedParentAggregateRevision:null},client,request.lifecycle)
        :await this.createPointRegion(actorUserId,{kind:'SEARCH_AREA',mutationId,name,location},client,request.lifecycle,candidate.kind==='SCOUTING_AREA'?candidate.footprint:undefined);
      result.place.management.deletion={status:'BLOCKED',blockers:['HAS_DISCOVERY_EVIDENCE']};
      // Terrain opportunities (rock clusters, rockfall slopes, exposed bedrock) are where boulders form: their search
      // areas search for boulders.
      if(result.place.kind==='SEARCH_AREA')result.place.prospect=SearchAreaProspectSchema.parse({origin:'CANDIDATE',
        areaType:candidate.area_type==='UNCLASSIFIED'?null:candidate.area_type,foundBoulders:result.place.prospect?.foundBoulders??0,target:'BOULDERS'});
      await client.query(`INSERT INTO rockdev.discovery_place_reviews(object_id,candidate_id,place_id,place_kind,request_id,request_sha256,actor_user_id,reason,response_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[identity.object_id,candidateId,result.place.placeId,result.place.kind,request.requestId,sha,actorUserId,request.reason??"",JSON.stringify(result.place)]);
      if(result.place.kind==='BOULDER')await recordPhysicalStage(client,this.pool,actorUserId,result.place.placeId,request.requestId,identity.object_id);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.discovery.place.reviewed','rockdev.place',$2,$3)`,[actorUserId,result.place.placeId,
          JSON.stringify({objectId:identity.object_id,candidateId,requestId:request.requestId,lifecycle:request.lifecycle,reason:request.reason})]);
      await client.query("COMMIT");return result;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
  }

  async reconfigureGroups(actor:string,raw:unknown) {
    const request=RockdevPlaceGroupingRequestSchema.parse(raw);
    await this.requirePermission(actor,"rockdev.curate");
    const sha=this.digest(request),client=await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actor);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const prior=(await client.query<{detail:{requestSha256:string;response:unknown}}>("SELECT detail FROM rockdev.place_grouping_events WHERE actor_user_id=$1 AND mutation_id=$2 AND kind='MANUAL'",[actor,request.mutationId])).rows[0];
      if(prior){
        if(prior.detail.requestSha256!==sha)throw new RockdevPlaceError('idempotency_conflict','This grouping mutation has different work');
        await client.query('COMMIT');return RockdevPlaceGroupingResponseSchema.parse({...prior.detail.response as object,replayed:true});
      }
      if(this.manualGroupsRetired())throw new RockdevPlaceError('invalid_place_kind','Manual grouping is retired');
      let parent=request.parentPlaceId?await this.lockContainer(client,request.parentPlaceId):undefined;
      if(parent&&Number(parent.aggregate_revision)!==request.expectedParentAggregateRevision)throw new RockdevPlaceError('revision_conflict','The target group changed');
      const members:({boulder:BoulderRow}|{container:ContainerRow})[]=[];
      for(const member of request.members){
        const exists=(await client.query('SELECT 1 FROM rockdev.development_place_containers WHERE id=$1',[member.placeId])).rowCount;
        const record=exists?{container:await this.lockContainer(client,member.placeId)}:{boulder:await this.lockBoulder(client,member.placeId)};
        const row='boulder' in record?record.boulder:record.container;
        if(Number(row.aggregate_revision)!==member.expectedAggregateRevision)throw new RockdevPlaceError('revision_conflict','A selected member changed; reload the grouping');
        if(row.id===parent?.id)throw new RockdevPlaceError('invalid_parent','A place cannot contain itself');
        members.push(record);
      }
      if(request.newSectorName){
        if(members.some(m=>!('boulder' in m)))throw new RockdevPlaceError('invalid_place_kind','A split sector requires physical objects');
        if(parent&&!['AREA','SECTOR'].includes(parent.kind))throw new RockdevPlaceError('invalid_parent','A Sector belongs to an Area or Sector');
        const located=members.flatMap(m=>'boulder' in m&&m.boulder.location?[m.boulder.location]:[])[0];
        if(!located)throw new RockdevPlaceError('invalid_geometry','Position at least one selected object before creating a sector');
        const id=randomUUID();
        await client.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by)
          SELECT $1,'SECTOR',$2,$3,$4,'DEVELOPMENT_STARTED',g,ST_Buffer(g::geography,25)::geometry,'AUTOMATIC','DIRECT',$6
          FROM (SELECT ST_GeomFromGeoJSON($5)::geometry(Point,4326) g) q`,[id,parent?.id??null,(parent?.depth??-1)+1,request.newSectorName,located,actor]);
        await client.query(`INSERT INTO rockdev.place_geometry_revisions(id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_user_id)
          SELECT gen_random_uuid(),id,geometry_revision,label_point,footprint,footprint_mode,$2,rockdev.canonical_json_sha256($2::jsonb),$3 FROM rockdev.development_place_containers WHERE id=$1`,[id,JSON.stringify({kind:'MANUAL_SECTOR',mutationId:request.mutationId}),actor]);
        parent=await this.loadContainer(client,id);
      }
      const changes=[];
      for(const member of members){
        if('boulder' in member){
          if(parent&&parent.kind!=='SECTOR')throw new RockdevPlaceError('invalid_parent','Physical objects belong to a Sector');
          await client.query("UPDATE rockdev.boulders SET parent_place_id=$2,membership_mode='MANUAL',aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[member.boulder.id,parent?.id??null]);
          if(member.boulder.parent_place_id)await client.query("UPDATE rockdev.development_place_containers SET grouping_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE id=$1",[member.boulder.parent_place_id]);
          changes.push({placeId:member.boulder.id,from:member.boulder.parent_place_id,to:parent?.id??null});
        }else{
          const group=member.container;
          if(group.kind==='REGION'||group.kind==='SEARCH_AREA')throw new RockdevPlaceError('invalid_parent','Regions and search areas cannot be nested');
          if(parent&&!((group.kind==='AREA'&&['REGION','AREA'].includes(parent.kind))||(group.kind==='SECTOR'&&['AREA','SECTOR'].includes(parent.kind))))throw new RockdevPlaceError('invalid_parent','This parent kind is incompatible');
          const descendants=(await client.query<{id:string;depth:number}>(`WITH RECURSIVE children AS (SELECT id,depth FROM rockdev.development_place_containers WHERE id=$1
            UNION ALL SELECT p.id,p.depth FROM rockdev.development_place_containers p JOIN children c ON p.parent_id=c.id WHERE p.tombstoned_at IS NULL)
            SELECT * FROM children ORDER BY depth,id LIMIT 5001`,[group.id])).rows;
          const delta=(parent?.depth??-1)+1-group.depth;
          if(descendants.length>5000||descendants.some(d=>d.id===parent?.id||d.depth+delta>31))throw new RockdevPlaceError('invalid_parent','Grouping would create a cycle or exceed its depth/size bound');
          for(const row of descendants)await client.query(`UPDATE rockdev.development_place_containers SET depth=depth+$2,grouping_mode='MANUAL',aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1,
            parent_id=CASE WHEN id=$3 THEN $4::uuid ELSE parent_id END WHERE id=$1`,[row.id,delta,group.id,parent?.id??null]);
          await client.query(`UPDATE rockdev.boulders SET membership_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE membership_mode<>'MANUAL' AND parent_place_id=ANY($1::uuid[])`,[descendants.map(d=>d.id)]);
          changes.push({placeId:group.id,from:group.parent_id,to:parent?.id??null});
        }
      }
      const changedGroups=[...new Set(changes.flatMap(c=>[c.from,c.to]).filter((id):id is string=>id!==null))];
      await client.query("UPDATE rockdev.boulders SET membership_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE membership_mode<>'MANUAL' AND parent_place_id=ANY($1::uuid[])",[changedGroups]);
      if(parent)await client.query("UPDATE rockdev.development_place_containers SET grouping_mode='MANUAL',aggregate_revision=aggregate_revision+1 WHERE id=$1",[parent.id]);
      await reconcilePlaceGroups(client,actor,request.mutationId);
      await refreshGroupFootprints(client,actor,request.mutationId);
      const places:RockdevPlaceV5[]=[];
      for(const id of [...new Set([...request.members.map(m=>m.placeId),...(parent?[parent.id]:[])])]){
        const container=(await client.query('SELECT 1 FROM rockdev.development_place_containers WHERE id=$1',[id])).rowCount;
        places.push(container?this.containerRecord(await this.loadContainer(client,id),actor,true):this.boulderRecord(await this.loadBoulder(client,id),actor,true));
      }
      await client.query(`UPDATE rockdev.development_place_containers p SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,tombstone_reason='group_merged',aggregate_revision=aggregate_revision+1
        WHERE id=ANY($1::uuid[]) AND kind='SECTOR' AND id IS DISTINCT FROM $3::uuid AND tombstoned_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.boulders WHERE parent_place_id=p.id AND tombstoned_at IS NULL)
        AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers WHERE parent_id=p.id AND tombstoned_at IS NULL)`,[changes.flatMap(c=>c.from?[c.from]:[]),actor,parent?.id??null]);
      const response=RockdevPlaceGroupingResponseSchema.parse({places,replayed:false});
      await client.query("INSERT INTO rockdev.place_grouping_events(mutation_id,actor_user_id,kind,detail) VALUES($1,$2,'MANUAL',$3)",[request.mutationId,actor,JSON.stringify({requestSha256:sha,changes,response})]);
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async positionBoulder(actorUserId: string, boulderId: string, input: unknown) {
    const request = RockdevBoulderPositionRequestSchema.parse(input);
    const requestSha256 = this.digest({ boulderId, request });
    await this.requirePermission(actorUserId, "rockdev.boulder.add");
    const canCurate = await this.mayCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = await this.boulderActionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) throw new RockdevPlaceError("idempotency_conflict", "mutation ID already positioned different Boulder work");
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      await this.waitForFieldEditors(client,boulderId);
      const current = await this.lockBoulder(client, boulderId);
      if (Number(current.aggregate_revision) !== request.expectedAggregateRevision ||
          Number(current.geometry_revision) !== request.expectedGeometryRevision) {
        throw new RockdevPlaceError("revision_conflict", "Boulder changed before positioning");
      }
      if (current.location !== null) {
        if (!canCurate) throw new RockdevPlaceError("relocation_requires_curator", "relocating a Boulder requires curator permission");
      }
      await this.assertAncestorAvailable(client, current.parent_place_id);
      const actionKind = current.location === null ? "BOULDER_POSITIONED" : "BOULDER_RELOCATED";
      await client.query(`
        UPDATE rockdev.boulders
        SET location = ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Point,4326),
            position_source = $3,
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1
      `, [boulderId, JSON.stringify(request.location), request.positionSource]);
      await recordPhysicalPosition(client,actorUserId,boulderId,request.mutationId,request.accuracyMetres??null);
      await recordPhysicalStage(client,this.pool,actorUserId,boulderId,request.mutationId);
      await reconcilePlaceGroups(client,actorUserId,request.mutationId);
      const row = await this.loadBoulder(client, boulderId);
      const place = this.boulderRecord(row, actorUserId, canCurate);
      await this.refreshAncestorFootprints(client, row.parent_place_id, actorUserId, request.mutationId);
      const actionId = randomUUID(), occurredAt = new Date().toISOString();
      await client.query(`
        INSERT INTO rockdev.boulder_place_actions (
          id, mutation_id, action_kind, target_boulder_id, parent_place_id,
          actor_user_id, request_sha256, response_snapshot,
          previous_aggregate_revision, aggregate_revision, geometry_revision, occurred_at
        ) VALUES ($1,$2,$3::rockdev.place_action_kind,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12)
      `, [actionId, request.mutationId, actionKind, boulderId, row.parent_place_id,
        actorUserId, requestSha256, JSON.stringify(place), request.expectedAggregateRevision,
        place.aggregateRevision, place.geometryRevision, occurredAt]);
      await this.retainActionDetail(client, {actionId, actionSource:"BOULDER", placeId:boulderId, actorUserId,
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, afterAggregateRevision:place.aggregateRevision, requestSha256, occurredAt});
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async rename(actorUserId: string, placeId: string, input: RockdevPlaceRenameRequest) {
    const request = RockdevPlaceRenameRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.view");
    return this.correct(actorUserId, placeId, "RENAME", request);
  }

  async delete(actorUserId: string, placeId: string, input: RockdevPlaceDeleteRequest) {
    const request = RockdevPlaceDeleteRequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.view");
    return this.correct(actorUserId, placeId, "DELETE", request);
  }

  async transition(actorUserId: string, placeId: string, input: unknown) {
    const request = RockdevPlaceTransitionV2RequestSchema.parse(input);
    const requestSha256 = this.digest({ placeId, request });
    await this.requirePermission(actorUserId, "rockdev.location.transition");
    const canCurate = await this.mayCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId) ?? await this.boulderActionReplay(client,actorUserId,request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already records another lifecycle transition");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      await this.waitForFieldEditors(client,placeId);
      const boulderExists=await client.query("SELECT id FROM rockdev.boulders WHERE id=$1 AND place_epoch=2",[placeId]);
      if(boulderExists.rows.length) {
        const current=await this.lockBoulder(client,placeId);
        if(Number(current.aggregate_revision)!==request.expectedAggregateRevision)throw new RockdevPlaceError("revision_conflict","Boulder changed before lifecycle transition");
        if(current.parent_lifecycle===request.lifecycle)throw new RockdevPlaceError("no_change","Boulder already has this lifecycle");
        const activePhotos=(await client.query<{count:number}>(
          "SELECT rockdev.active_boulder_photo_count($1) count",[placeId])).rows[0]!.count;
        if((activePhotos===0&&["DEVELOPMENT_STARTED","DEVELOPMENT_ADVANCED"].includes(request.lifecycle))||
          (activePhotos>0&&["POTENTIAL_UNVISITED","BUSTED"].includes(request.lifecycle)))throw new RockdevPlaceError(
          "invalid_place_kind","Boulder stage must follow its active photos");
        await client.query(`UPDATE rockdev.boulders SET standalone_lifecycle=$2::rockdev.place_lifecycle,
          archived_at=NULL,
          aggregate_revision=aggregate_revision+1 WHERE id=$1`,[placeId,request.lifecycle]);
        await recordPhysicalStage(client,this.pool,actorUserId,placeId,request.mutationId);
        await reconcilePlaceGroups(client,actorUserId,request.mutationId);
        const place=this.boulderRecord(await this.loadBoulder(client,placeId),actorUserId,canCurate);
        const actionId=randomUUID(),occurredAt=new Date().toISOString();
        await client.query(`INSERT INTO rockdev.boulder_place_actions(id,mutation_id,action_kind,target_boulder_id,parent_place_id,
          actor_user_id,request_sha256,response_snapshot,previous_aggregate_revision,aggregate_revision,geometry_revision,occurred_at)
          VALUES($1,$2,'LIFECYCLE_TRANSITION',$3,NULL,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
          [actionId,request.mutationId,placeId,actorUserId,requestSha256,JSON.stringify(place),request.expectedAggregateRevision,
            place.aggregateRevision,place.geometryRevision,occurredAt]);
        await this.retainActionDetail(client,{actionId,actionSource:"BOULDER",placeId,actorUserId,reason:request.reason,
          beforeAggregateRevision:request.expectedAggregateRevision,afterAggregateRevision:place.aggregateRevision,requestSha256,occurredAt});
        await client.query("COMMIT");return RockdevPlaceMutationResponseSchema.parse({place,replayed:false});
      }
      const current = await this.lockContainer(client, placeId);
      if(current.kind!=="SEARCH_AREA")throw new RockdevPlaceError("invalid_place_kind","Group stages are derived from their physical descendants");
      if(!["POTENTIAL_UNVISITED","BUSTED"].includes(request.lifecycle))throw new RockdevPlaceError("invalid_place_kind","Search areas can only be Potential or Busted");
      if (Number(current.aggregate_revision) !== request.expectedAggregateRevision) {
        throw new RockdevPlaceError("revision_conflict", "place changed before lifecycle transition");
      }
      if (current.lifecycle === request.lifecycle) throw new RockdevPlaceError("no_change","place already has the requested lifecycle");
      await client.query(`
        UPDATE rockdev.development_place_containers
        SET lifecycle = $2::rockdev.place_lifecycle,
            aggregate_revision = aggregate_revision + 1
        WHERE id = $1
      `, [placeId, request.lifecycle]);
      const row = await this.loadContainer(client, placeId);
      const place = this.containerRecord(row, actorUserId, canCurate);
      const actionId = randomUUID(), occurredAt = new Date().toISOString();
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, previous_aggregate_revision,
          aggregate_revision, occurred_at
        ) VALUES ($1,$2,'LIFECYCLE_TRANSITION',$3,$4,$5,$6::jsonb,$7,$8,$9)
      `, [actionId, request.mutationId, placeId, actorUserId, requestSha256,
        JSON.stringify(place), request.expectedAggregateRevision, place.aggregateRevision, occurredAt]);
      await this.retainActionDetail(client, {actionId, actionSource:"PLACE", placeId, actorUserId,
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, afterAggregateRevision:place.aggregateRevision, requestSha256, occurredAt});
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  private async waitForFieldEditors(client:PoolClient,placeId:string):Promise<void>{
    // Share the structure lock with lease acquisition so a new focus cannot
    // race past the check while this structural transaction is in progress.
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
      [`rockdev:collaboration-structure:${placeId}`]);
    const held=await client.query(`SELECT 1 FROM rockdev.collaboration_field_leases
      WHERE (record_id=$1 OR place_id=$1) AND expires_at>clock_timestamp() LIMIT 1`,[placeId]);
    if(held.rowCount)throw new RockdevPlaceError("field_locked",
      "Wait for active field editors to finish before changing this place");
  }

  private async correct(
    actorUserId: string,
    placeId: string,
    kind: "RENAME" | "DELETE",
    request: RockdevPlaceRenameRequest | RockdevPlaceDeleteRequest,
  ) {
    const requestSha256 = this.digest({ placeId, kind, request });
    const client = await this.pool.connect();
    let transactionOpen = false;
    try {
      await client.query("BEGIN");
      await markHumanActor(client,actorUserId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      transactionOpen = true;
      const replay = await client.query<{ correction_kind: string; request_sha256: string; response_snapshot: unknown }>(`
        SELECT correction_kind, request_sha256, response_snapshot
        FROM rockdev.place_correction_actions
        WHERE actor_user_id = $1 AND mutation_id = $2
      `, [actorUserId, request.mutationId]);
      if (replay.rows[0]) {
        if (replay.rows[0].correction_kind !== kind || replay.rows[0].request_sha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already records different correction work");
        }
        await client.query("COMMIT");
        transactionOpen = false;
        return kind === "RENAME"
          ? RockdevPlaceMutationResponseSchema.parse({ place: replay.rows[0].response_snapshot, replayed: true })
          : RockdevPlaceDeleteResponseSchema.parse({ ...(replay.rows[0].response_snapshot as object), replayed: true });
      }
      if(kind==="DELETE"){
        await this.waitForFieldEditors(client,placeId);
      }
      const retainedDecision = await client.query<{
        rename_mode: RockdevPlaceManagement["renameMode"];
        deletion_status: "ALLOWED" | "BLOCKED";
        blockers: string[];
        evidence: unknown;
      }>(`
        SELECT rename_mode, deletion_status, blockers, evidence
        FROM rockdev.place_management_evidence
        WHERE actor_user_id = $1 AND request_id = $2
      `, [actorUserId, request.mutationId]);
      if (retainedDecision.rows[0]) {
        const evidence = retainedDecision.rows[0].evidence as Record<string, unknown>;
        if (evidence.requestSha256 !== requestSha256 || evidence.placeId !== placeId ||
            evidence.correctionKind !== kind) {
          throw new RockdevPlaceError(
            "idempotency_conflict",
            "mutation ID already records a different management decision",
          );
        }
        const retainedError = this.managementDecisionError(
          kind,
          retainedDecision.rows[0].rename_mode,
          retainedDecision.rows[0].deletion_status,
          retainedDecision.rows[0].blockers,
        );
        if (!retainedError) {
          throw new RockdevPlaceError(
            "idempotency_conflict",
            "management evidence is missing its atomic correction action",
          );
        }
        await client.query("COMMIT");
        transactionOpen = false;
        throw retainedError;
      }
      const containerResult = await client.query<ContainerRow>(`
        ${this.containerSelect()}
        WHERE place.id = $1
        FOR UPDATE OF place
      `, [placeId]);
      const container = containerResult.rows[0];
      const boulder = container ? undefined : await this.lockBoulder(client, placeId).catch((error) => {
        if (error instanceof RockdevPlaceError && error.code === "place_not_found") return undefined;
        throw error;
      });
      if (!container && !boulder) throw new RockdevPlaceError("place_not_found", "active v2 place was not found");
      const revision = Number((container ?? boulder)!.aggregate_revision);
      if (revision !== request.expectedAggregateRevision) {
        throw new RockdevPlaceError("revision_conflict", "place aggregate revision changed");
      }
      const canCurate = (await this.access.check({ userId: actorUserId, applicationKey: "rockdev", permissionKey: "rockdev.curate" })).allowed;
      const management = container
        ? this.management(container, actorUserId, canCurate, false)
        : this.management(boulder!, actorUserId, canCurate, true);
      const managementEvidence = {
        schemaVersion: 1,
        contract: "topomare.rockdev.place-management-evidence.v1",
        requestId: request.mutationId,
        requestSha256,
        actorUserId,
        placeId,
        placeKind: container?.kind ?? "BOULDER",
        correctionKind: kind,
        expectedAggregateRevision: request.expectedAggregateRevision,
        observedAggregateRevision: revision,
        management,
      };
      await client.query(`
        INSERT INTO rockdev.place_management_evidence (
          id, request_id, actor_user_id, container_place_id, boulder_id,
          aggregate_revision, rename_mode, deletion_status, blockers,
          evidence, evidence_sha256
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9::rockdev.place_management_blocker[],
          $10::jsonb,$11
        )
      `, [randomUUID(), request.mutationId, actorUserId, container ? placeId : null,
        boulder ? placeId : null, revision, management.renameMode,
        management.deletion.status, management.deletion.blockers,
        canonicalJson(managementEvidence), this.digest(managementEvidence)]);
      const managementError = this.managementDecisionError(
        kind,
        management.renameMode,
        management.deletion.status,
        management.deletion.blockers,
      );
      if (managementError) {
        await client.query("COMMIT");
        transactionOpen = false;
        throw managementError;
      }
      let response: unknown;
      const previousName = kind === "RENAME" ? (container ?? boulder)!.name : null;
      if (container) {
        if (kind === "RENAME") {
          await client.query(`UPDATE rockdev.development_place_containers
            SET name = $2, aggregate_revision = aggregate_revision + 1 WHERE id = $1`,
          [placeId, (request as RockdevPlaceRenameRequest).name]);
          response = this.containerRecord(await this.loadContainer(client, placeId), actorUserId, canCurate);
        } else {
          await client.query(`UPDATE rockdev.development_place_containers
            SET tombstoned_at = clock_timestamp(), tombstoned_by = $2,
                tombstone_reason = 'user_confirmed_mistake', aggregate_revision = aggregate_revision + 1
            WHERE id = $1`, [placeId, actorUserId]);
          const deletedAt = await client.query<{ tombstoned_at: Date; aggregate_revision: string }>(
            "SELECT tombstoned_at, aggregate_revision FROM rockdev.development_place_containers WHERE id = $1",
            [placeId],
          );
          response = {
            placeId,
            tombstoneReason: "user_confirmed_mistake",
            aggregateRevision: Number(deletedAt.rows[0]!.aggregate_revision),
            deletedAt: deletedAt.rows[0]!.tombstoned_at.toISOString(),
            replayed: false,
          };
          if (container.parent_id) {
            await this.bumpContainerStructure(client, container.parent_id, actorUserId, request.mutationId);
            await this.refreshAncestorFootprints(
              client, container.parent_id, actorUserId, request.mutationId,
            );
          }
        }
      } else if (kind === "RENAME") {
        await client.query(`UPDATE rockdev.boulders
          SET name = $2, aggregate_revision = aggregate_revision + 1 WHERE id = $1`,
        [placeId, (request as RockdevPlaceRenameRequest).name]);
        response = this.boulderRecord(await this.loadBoulder(client, placeId), actorUserId, canCurate);
      } else {
        await client.query(`UPDATE rockdev.boulders
          SET tombstoned_at = clock_timestamp(), tombstoned_by = $2,
              tombstone_reason = 'user_confirmed_mistake', archived_at = clock_timestamp(),
              archived_by = $2, archive_reason = 'user_confirmed_mistake',
              aggregate_revision = aggregate_revision + 1
          WHERE id = $1`, [placeId, actorUserId]);
        const deletedAt = await client.query<{ tombstoned_at: Date; aggregate_revision: string }>(
          "SELECT tombstoned_at, aggregate_revision FROM rockdev.boulders WHERE id = $1",
          [placeId],
        );
        response = {
          placeId,
          tombstoneReason: "user_confirmed_mistake",
          aggregateRevision: Number(deletedAt.rows[0]!.aggregate_revision),
          deletedAt: deletedAt.rows[0]!.tombstoned_at.toISOString(),
          replayed: false,
        };
        await this.bumpContainerStructure(
          client, boulder!.parent_place_id, actorUserId, request.mutationId,
        );
        await this.refreshAncestorFootprints(
          client, boulder!.parent_place_id, actorUserId, request.mutationId,
        );
      }
      const actionId = randomUUID(), occurredAt = new Date().toISOString();
      await client.query(`
        INSERT INTO rockdev.place_correction_actions (
          id, mutation_id, correction_kind, container_place_id, boulder_id,
          actor_user_id, request_sha256, expected_aggregate_revision,
          previous_name, resulting_name, response_snapshot, occurred_at
        ) VALUES ($1,$2,$3::rockdev.place_correction_kind,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
      `, [actionId, request.mutationId, kind, container ? placeId : null,
        boulder ? placeId : null, actorUserId, requestSha256, request.expectedAggregateRevision,
        previousName, kind === "RENAME" ? (request as RockdevPlaceRenameRequest).name : null,
        JSON.stringify(response), occurredAt]);
      if(kind==="DELETE")await reconcilePlaceGroups(client,actorUserId,request.mutationId);
      if (kind === "RENAME") await this.retainActionDetail(client, {actionId, actionSource:"CORRECTION", placeId, actorUserId,
        reason:(request as RockdevPlaceRenameRequest).reason, beforeAggregateRevision:request.expectedAggregateRevision, requestSha256, occurredAt});
      await client.query("COMMIT");
      transactionOpen = false;
      return kind === "RENAME"
        ? RockdevPlaceMutationResponseSchema.parse({ place: response, replayed: false })
        : RockdevPlaceDeleteResponseSchema.parse(response);
    } catch (error) {
      if (transactionOpen) await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  private async retainActionDetail(client: PoolClient, input: {
    actionId:string; actionSource:"PLACE"|"BOULDER"|"CORRECTION"; placeId:string; actorUserId:string;
    reason:string|undefined; beforeAggregateRevision:number; afterAggregateRevision?:number; requestSha256:string; occurredAt:string;
  }) {
    if (input.reason === undefined) return;
    const available = await client.query<{available:boolean}>("SELECT to_regclass('rockdev.place_action_details') IS NOT NULL AS available");
    if (!available.rows[0]?.available) return;
    const detailId = randomUUID();
    const detail = RockdevPlaceActionDetailV2Schema.parse({schemaVersion:2,contract:"topomare.rockdev.place-action-detail.v2",
      detailId,actionId:input.actionId,actionSource:input.actionSource,placeId:input.placeId,
      actor:{kind:"PLATFORM_USER",subject:input.actorUserId},reason:input.reason,
      beforeAggregateRevision:input.beforeAggregateRevision,afterAggregateRevision:input.afterAggregateRevision??input.beforeAggregateRevision+1,
      requestSha256:input.requestSha256,sourceEvidenceSha256:null,occurredAt:input.occurredAt});
    const column = {PLACE:"place_action_id",BOULDER:"boulder_action_id",CORRECTION:"correction_action_id"}[input.actionSource];
    await client.query(`INSERT INTO rockdev.place_action_details(id,${column},detail,detail_sha256) VALUES ($1,$2,$3,$4)`,
      [detailId,input.actionId,detail,this.digest(detail)]);
  }

  private managementDecisionError(
    kind: "RENAME" | "DELETE",
    renameMode: RockdevPlaceManagement["renameMode"],
    deletionStatus: "ALLOWED" | "BLOCKED",
    blockers: readonly string[],
  ): RockdevPlaceError | undefined {
    if (renameMode === "NONE") {
      return new RockdevPlaceError("permission_denied", "actor cannot manage this place");
    }
    if (kind === "DELETE" && deletionStatus === "BLOCKED") {
      return new RockdevPlaceError(
        "deletion_blocked",
        `place deletion is blocked: ${blockers.join(", ")}`,
      );
    }
    return undefined;
  }

  private containerSelect(): string {
    return `SELECT place.eligible_leaf_count,place.advanced_leaf_count,place.grouping_mode,EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews review WHERE review.place_id=place.id) has_discovery_evidence, place.id, place.kind, place.parent_id, place.depth, place.name,
      place.lifecycle, ST_AsGeoJSON(place.label_point)::text AS label_point,
      ST_AsGeoJSON(place.footprint)::text AS footprint, place.footprint_mode, place.position_sketch,
      place.aggregate_revision, place.geometry_revision, place.source_kind,
      place.created_by, place.created_at, place.updated_at, place.tombstoned_at,
      (EXISTS (SELECT 1 FROM rockdev.development_place_containers child
        WHERE child.parent_id = place.id AND child.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(child.id,NULL))
       OR EXISTS (SELECT 1 FROM rockdev.boulders child_boulder
        WHERE child_boulder.parent_place_id = place.id AND child_boulder.place_epoch = 2
          AND child_boulder.tombstoned_at IS NULL
          AND NOT rockdev.product_place_is_quarantined(NULL,child_boulder.id))) AS has_children,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        WHERE member.container_place_id = place.id) AS has_promotion_work,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id = member.snapshot_id
        WHERE member.container_place_id = place.id) AS has_catalog_submission,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,
        'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',place.id),
        'observedAt',characteristic.observed_at,'value',characteristic.payload) ORDER BY characteristic.key)
        FROM rockdev.subject_characteristics characteristic
        WHERE characteristic.container_place_id=place.id AND characteristic.status='ACTIVE'),'[]'::jsonb) AS characteristics,
      ${prospectColumn('place')}
      FROM rockdev.development_place_containers place
      JOIN LATERAL (SELECT 1 WHERE NOT rockdev.product_place_is_quarantined(place.id,NULL)) product_visible ON true`;
  }

  private containerReturning(): string {
    return `id, kind, parent_id, depth, name, lifecycle, eligible_leaf_count, advanced_leaf_count, grouping_mode,
      ST_AsGeoJSON(label_point)::text AS label_point,
      ST_AsGeoJSON(footprint)::text AS footprint, footprint_mode,
      aggregate_revision, geometry_revision, source_kind, created_by,
      created_at, updated_at, tombstoned_at,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,
        'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',development_place_containers.id),
        'observedAt',characteristic.observed_at,'value',characteristic.payload) ORDER BY characteristic.key)
        FROM rockdev.subject_characteristics characteristic
        WHERE characteristic.container_place_id=development_place_containers.id AND characteristic.status='ACTIVE'),'[]'::jsonb) AS characteristics,
      ${prospectColumn('development_place_containers')}`;
  }

  private boulderSelect(): string {
    return `SELECT EXISTS(SELECT 1 FROM rockdev.discovery_candidates candidate WHERE candidate.object_id IN (
      SELECT object_id FROM rockdev.discovery_reviewed_objects WHERE place_id=boulder.id
      UNION SELECT object_id FROM rockdev.discovery_boulder_links WHERE boulder_id=boulder.id
      UNION SELECT id FROM rockdev.discovery_objects WHERE boulder_id=boulder.id)) has_discovery_evidence, boulder.id, boulder.parent_place_id, coalesce(parent.depth,-1) AS parent_depth,
      boulder.name, boulder.notes, boulder.feature_kind, boulder.standalone_lifecycle AS parent_lifecycle,
      CASE WHEN boulder.location IS NULL THEN NULL ELSE ST_AsGeoJSON(boulder.location)::text END AS location,
      boulder.position_source, boulder.position_sketch, boulder.aggregate_revision, boulder.geometry_revision,
      boulder.creation_origin, boulder.source_kind, boulder.originating_candidate_id, boulder.created_by,
      boulder.created_at, boulder.updated_at, boulder.archived_at, boulder.tombstoned_at,
      EXISTS (SELECT 1 FROM rockdev.photo_submissions submission
        JOIN rockdev.protected_photos photo ON photo.submission_id=submission.id
        WHERE submission.boulder_id = boulder.id AND submission.archived_at IS NULL
          AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE') AS has_media,
      EXISTS (SELECT 1 FROM rockdev.photo_submissions submission
        JOIN rockdev.protected_photos photo ON photo.submission_id = submission.id
        JOIN rockdev.drawing_documents drawing ON drawing.photo_id = photo.id
        JOIN rockdev.topo_lines line ON line.drawing_document_id = drawing.id
        WHERE submission.boulder_id = boulder.id AND submission.archived_at IS NULL
          AND photo.deleted_at IS NULL AND photo.publication_state='ACTIVE'
          AND line.state = 'ACTIVE' AND line.archived_at IS NULL) AS has_topos,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        WHERE member.boulder_id = boulder.id) AS has_promotion_work,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id = member.snapshot_id
        WHERE member.boulder_id = boulder.id) AS has_catalog_submission,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,
        'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',boulder.id),
        'observedAt',characteristic.observed_at,'value',characteristic.payload) ORDER BY characteristic.key)
        FROM rockdev.subject_characteristics characteristic
        WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE'),'[]'::jsonb) AS characteristics
      FROM rockdev.boulders boulder
      JOIN LATERAL (SELECT 1 WHERE NOT rockdev.product_place_is_quarantined(NULL,boulder.id)) product_visible ON true
      LEFT JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id`;
  }

  private boulderReturningWithoutFacts(parentDepth: number, lifecycle: RockdevPlaceV5["lifecycle"]): string {
    return `id, parent_place_id, ${parentDepth}::smallint AS parent_depth, name, notes, feature_kind,
      '${lifecycle}'::rockdev.place_lifecycle AS parent_lifecycle,
      CASE WHEN location IS NULL THEN NULL ELSE ST_AsGeoJSON(location)::text END AS location,
      position_source, position_sketch, aggregate_revision, geometry_revision, creation_origin, source_kind,
      originating_candidate_id, created_by, created_at, updated_at, archived_at,
      tombstoned_at,
      coalesce((SELECT jsonb_agg(jsonb_build_object(
        'key',characteristic.key,'valueSchemaVersion',characteristic.value_schema_version,
        'resolution','DIRECT','sourceSubject',jsonb_build_object('kind','PLACE','subjectId',boulders.id),
        'observedAt',characteristic.observed_at,'value',characteristic.payload) ORDER BY characteristic.key)
        FROM rockdev.subject_characteristics characteristic
        WHERE characteristic.boulder_id=boulders.id AND characteristic.status='ACTIVE'),'[]'::jsonb) AS characteristics`;
  }

  private async containerFeedRows(
    client: PoolClient,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number;
      characteristicFilters: PlaceCharacteristicFilter[] },
  ) {
    return client.query<ContainerRow>(`
      WITH RECURSIVE hierarchy AS (
        SELECT root.id, 0 AS relative_depth
        FROM rockdev.development_place_containers root
        WHERE ($1::uuid IS NULL AND root.parent_id IS NULL OR root.id = $1)
          AND root.tombstoned_at IS NULL AND ($3::boolean OR root.lifecycle<>'ARCHIVED')
          AND NOT EXISTS (WITH RECURSIVE ancestors AS (
            SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=root.parent_id
            UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
              JOIN ancestors child ON child.parent_id=parent.id)
            SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $3 AND lifecycle='ARCHIVED'))
        UNION ALL
        SELECT child.id, hierarchy.relative_depth + 1
        FROM rockdev.development_place_containers child
        JOIN hierarchy ON child.parent_id = hierarchy.id
        WHERE hierarchy.relative_depth < $2 AND child.tombstoned_at IS NULL AND ($3 OR child.lifecycle<>'ARCHIVED')
      )
      ${this.containerSelect()}
      JOIN hierarchy ON hierarchy.id = place.id
      WHERE place.tombstoned_at IS NULL AND ($3 OR place.lifecycle <> 'ARCHIVED')
        AND (NOT $5::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
          WHERE characteristic.container_place_id=place.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
            AND ($6::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
              (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $6)))
      ORDER BY place.depth, place.name, place.id
      LIMIT $4
    `,[input.rootPlaceId??null,input.maximumDepth,input.includeArchived,input.limit+1,
      input.characteristicFilters.length>0,input.characteristicFilters[0]?.usableAtHeightMetres??null]);
  }

  private async boulderFeedRows(
    client: PoolClient,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number },
    tideFilter?: PlaceCharacteristicFilter,
  ) {
    return client.query<BoulderRow>(`
      WITH RECURSIVE hierarchy AS (
        SELECT root.id, 0 AS relative_depth
        FROM rockdev.development_place_containers root
        WHERE ($1::uuid IS NULL AND root.parent_id IS NULL OR root.id = $1)
          AND root.tombstoned_at IS NULL AND ($3::boolean OR root.lifecycle<>'ARCHIVED')
          AND NOT EXISTS (WITH RECURSIVE ancestors AS (
            SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=root.parent_id
            UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at
              FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
            SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $3 AND lifecycle='ARCHIVED'))
        UNION ALL
        SELECT child.id, hierarchy.relative_depth + 1
        FROM rockdev.development_place_containers child JOIN hierarchy ON child.parent_id=hierarchy.id
        WHERE hierarchy.relative_depth < $2 AND child.tombstoned_at IS NULL AND ($3 OR child.lifecycle<>'ARCHIVED')
      )
      ${this.boulderSelect()}
      WHERE boulder.place_epoch = 2 AND (boulder.parent_place_id IN (SELECT id FROM hierarchy)
          OR ($5::boolean AND boulder.parent_place_id IS NULL))
        AND boulder.tombstoned_at IS NULL AND ($3 OR boulder.archived_at IS NULL)
        AND (NOT $6::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
          WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
            AND ($7::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
              (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $7)))
      ORDER BY parent.depth, boulder.name, boulder.id LIMIT $4
    `,[input.rootPlaceId??null,input.maximumDepth,input.includeArchived,input.limit+1,
      input.rootPlaceId===undefined,tideFilter!==undefined,tideFilter?.usableAtHeightMetres??null]);
  }

  private async viewportBoulderRows(
    client: PoolClient,
    input:{west:number;south:number;east:number;north:number;zoom:number;limit:number;includeArchived:boolean;includeBusted?:boolean|undefined;
      characteristicFilters: PlaceCharacteristicFilter[]},
    visibleSectors: string[],
  ) {
    return client.query<BoulderRow>(`
      ${this.boulderSelect()}
      WHERE boulder.place_epoch = 2 AND ($8::boolean OR boulder.archived_at IS NULL)
        AND ($11::boolean OR boulder.standalone_lifecycle <> 'BUSTED')
        AND NOT EXISTS (WITH RECURSIVE ancestors AS (
          SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=boulder.parent_place_id
          UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
            JOIN ancestors child ON child.parent_id=parent.id)
          SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $8 AND lifecycle='ARCHIVED') OR (NOT $11 AND lifecycle='BUSTED'))
        AND boulder.tombstoned_at IS NULL AND boulder.location IS NOT NULL
        AND ST_Intersects(boulder.location, ST_MakeEnvelope($1,$2,$3,$4,4326))
        AND ($5::double precision >= 17 OR boulder.parent_place_id = ANY($6::uuid[]) OR (boulder.parent_place_id IS NULL AND $5>=10))
        AND (NOT $9::boolean OR EXISTS(SELECT 1 FROM rockdev.subject_characteristics characteristic
          WHERE characteristic.boulder_id=boulder.id AND characteristic.status='ACTIVE' AND characteristic.key='TIDE_DEPENDENT'
            AND ($10::double precision IS NULL OR characteristic.payload ? 'maximumUsableHeightMetres' AND
              (characteristic.payload->>'maximumUsableHeightMetres')::double precision >= $10)))
      ORDER BY boulder.name, boulder.id LIMIT $7
    `,[input.west,input.south,input.east,input.north,input.zoom,visibleSectors,input.limit+1,input.includeArchived,
      input.characteristicFilters.length>0,input.characteristicFilters[0]?.usableAtHeightMetres??null,input.includeBusted===true]);
  }

  private async loadContainer(client: PoolClient, placeId: string): Promise<ContainerRow> {
    const result = await client.query<ContainerRow>(`${this.containerSelect()} WHERE place.id = $1`, [placeId]);
    const row = result.rows[0];
    if (!row) throw new RockdevPlaceError("place_not_found", "v2 container was not found");
    return row;
  }

  private async lockContainer(client: PoolClient, placeId: string): Promise<ContainerRow> {
    const result = await client.query<ContainerRow>(`${this.containerSelect()} WHERE place.id = $1 FOR UPDATE OF place`, [placeId]);
    const row = result.rows[0];
    if (!row) throw new RockdevPlaceError("place_not_found", "v2 container was not found");
    if (row.tombstoned_at) throw new RockdevPlaceError("place_deleted", "v2 container is permanently deleted");
    return row;
  }

  private async loadBoulder(client: PoolClient, boulderId: string): Promise<BoulderRow> {
    const result = await client.query<BoulderRow>(`${this.boulderSelect()} WHERE boulder.id = $1 AND boulder.place_epoch = 2`, [boulderId]);
    const row = result.rows[0];
    if (!row) throw new RockdevPlaceError("place_not_found", "v2 Boulder was not found");
    return row;
  }

  private async lockBoulder(client: PoolClient, boulderId: string): Promise<BoulderRow> {
    const result = await client.query<BoulderRow>(`${this.boulderSelect()} WHERE boulder.id = $1 AND boulder.place_epoch = 2 FOR UPDATE OF boulder`, [boulderId]);
    const row = result.rows[0];
    if (!row) throw new RockdevPlaceError("place_not_found", "v2 Boulder was not found");
    if (row.tombstoned_at) throw new RockdevPlaceError("place_deleted", "v2 Boulder is permanently deleted");
    return row;
  }

  private containerRecord(row: ContainerRow, actorUserId: string, canCurate: boolean): RockdevPlaceV5 {
    const footprint = JSON.parse(row.footprint) as { type: "Polygon"; coordinates: [[number, number][]] };
    return {
      placeId: row.id,
      kind: row.kind,
      ...(row.kind!=="SEARCH_AREA"?{groupCounts:{eligible:Number(row.eligible_leaf_count??0),advanced:Number(row.advanced_leaf_count??0)},groupingMode:row.grouping_mode??"MANUAL" as const}:{}),
      name: row.name,
      parentPlaceId: row.parent_id,
      depth: Number(row.depth),
      lifecycle: row.lifecycle,
      source: row.source_kind,
      aggregateRevision: Number(row.aggregate_revision),
      management: this.management(row, actorUserId, canCurate, false),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      labelPoint: JSON.parse(row.label_point),
      footprint,
      footprintMode: row.footprint_mode,
      geometryRevision: Number(row.geometry_revision),
      ...(row.position_sketch===true?{sketch:true}:{}),
      characteristics: CharacteristicReadValueSchema.array().max(32).parse(row.characteristics??[]),
      revealChildrenAtZoom: this.revealZoom(row.footprint),
      ...(row.footprint_mode === "PROVISIONAL"
        ? { provisionalReason: "NO_LOCATED_DESCENDANT_BOULDERS" as const }
        : {}),
      ...(row.kind === "SEARCH_AREA" && row.prospect ? { prospect: SearchAreaProspectSchema.parse(row.prospect) } : {}),
    };
  }

  private boulderRecord(row: BoulderRow, actorUserId: string, canCurate: boolean): RockdevPlaceV5 {
    return {
      placeId: row.id,
      kind: "BOULDER",
      featureKind: row.feature_kind,
      name: row.name,
      ...(row.notes ? { notes: row.notes } : {}),
      parentPlaceId: row.parent_place_id,
      depth: Number(row.parent_depth) + 1,
      lifecycle: row.parent_lifecycle,
      source: row.source_kind === "MERGIN" ? "MERGIN" : row.creation_origin,
      aggregateRevision: Number(row.aggregate_revision),
      management: this.management(row, actorUserId, canCurate, true),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      location: row.location ? JSON.parse(row.location) : null,
      geometryRevision: Number(row.geometry_revision),
      positionSource: row.position_source,
      ...(row.position_sketch===true?{sketch:true}:{}),
      characteristics: CharacteristicReadValueSchema.array().max(32).parse(row.characteristics??[]),
      originatingCandidateId: row.originating_candidate_id,
    };
  }

  private withoutCharacteristics(place: RockdevPlaceV5): RockdevPlaceV4 {
    const { characteristics: _characteristics, ...legacy } = place;
    return legacy as RockdevPlaceV4;
  }

  private management(
    row: ContainerRow | BoulderRow,
    actorUserId: string,
    canCurate: boolean,
    boulder: boolean,
  ): RockdevPlaceManagement {
    const source = row.source_kind === "MERGIN" ? "MERGIN" : "creation_origin" in row ? row.creation_origin : "DIRECT";
    const ownsDirect = source === "DIRECT" && row.created_by === actorUserId;
    const canManage = ownsDirect || canCurate;
    const blockers: RockdevPlaceManagement["deletion"] extends { status: "BLOCKED"; blockers: infer T } ? T : never = [] as never;
    const ordered: string[] = [];
    if (!canManage) ordered.push("UNAUTHORIZED");
    if (!boulder && (row as ContainerRow).has_children) ordered.push("HAS_CHILD_PLACES");
    if (row.has_discovery_evidence) ordered.push("HAS_DISCOVERY_EVIDENCE");
    if (boulder && (row as BoulderRow).has_media) ordered.push("HAS_BOULDER_MEDIA");
    if (boulder && (row as BoulderRow).has_topos) ordered.push("HAS_BOULDER_TOPOS");
    if (row.has_promotion_work) ordered.push("HAS_PROMOTION_WORK");
    if (row.has_catalog_submission) ordered.push("HAS_CATALOG_SUBMISSION");
    if (row.tombstoned_at) ordered.push("ALREADY_DELETED");
    (blockers as unknown as string[]).push(...ordered);
    return {
      renameMode: canManage ? "DIRECT" : "NONE",
      deletion: ordered.length === 0
        ? { status: "ALLOWED", blockers: [] }
        : { status: "BLOCKED", blockers: blockers as never },
    };
  }

  private revealZoom(footprintJson: string): number {
    if(!footprintJson)return 12;
    const polygon = JSON.parse(footprintJson) as { coordinates: [number, number][][] };
    const positions = polygon.coordinates.flat();
    const longitudes = positions.map((position) => position[0]);
    const latitudes = positions.map((position) => position[1]);
    return adaptiveRevealZoom({
      west: Math.min(...longitudes),
      south: Math.min(...latitudes),
      east: Math.max(...longitudes),
      north: Math.max(...latitudes),
    });
  }

  private previewRecord(row: PreviewRow): RockdevGeometryPreviewV2 {
    return RockdevGeometryPreviewV2Schema.parse({
      schemaVersion: 2,
      contract: "topomare.rockdev.place-geometry-preview.v2",
      previewId: row.id,
      actorUserId: row.actor_user_id,
      requestSha256: row.request_sha256,
      expiresAt: row.expires_at.toISOString(),
      parentPlaceId: row.parent_place_id,
      parentAggregateRevision: Number(row.parent_aggregate_revision),
      childRevisionBindings: row.child_revision_bindings,
      computedFootprint: JSON.parse(row.computed_footprint),
      computedLabelPoint: JSON.parse(row.computed_label_point),
      directSiblingSubtreeIds: row.direct_sibling_subtree_ids,
    });
  }

  private async assertContainerGeometry(db: DatabasePool | PoolClient, footprint: unknown, labelPoint: unknown) {
    const result=await db.query<{valid:boolean}>(`WITH shape AS (
      SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) AS footprint,ST_SetSRID(ST_GeomFromGeoJSON($2),4326) AS label_point)
      SELECT CASE WHEN ST_IsValid(footprint) AND NOT ST_IsEmpty(footprint)
        THEN ST_Covers(footprint,label_point) ELSE false END AS valid FROM shape`,[JSON.stringify(footprint),JSON.stringify(labelPoint)]);
    if(result.rows[0]?.valid!==true)throw new RockdevPlaceError("invalid_geometry","The boundary must be a valid polygon without crossings and must contain its label point");
  }

  private async knownBoulderGeometry(client: PoolClient, parentId: string, seedIds: string[]) {
    const result = await client.query<{
      boulder_ids: string[];
      sibling_ids: string[];
      footprint: string;
      label_point: string;
    }>(`
      WITH RECURSIVE container_tree AS (
        SELECT id, parent_id FROM rockdev.development_place_containers WHERE id = $1
        UNION ALL
        SELECT child.id, child.parent_id
        FROM rockdev.development_place_containers child
        JOIN container_tree parent ON child.parent_id = parent.id
        WHERE child.tombstoned_at IS NULL
      ), eligible AS (
        SELECT boulder.id, boulder.parent_place_id, ST_Transform(boulder.location,3763) AS metric
        FROM rockdev.boulders boulder
        WHERE boulder.place_epoch = 2 AND boulder.parent_place_id IN (SELECT id FROM container_tree)
          AND boulder.location IS NOT NULL AND boulder.archived_at IS NULL
          AND boulder.tombstoned_at IS NULL
      ), component AS (
        SELECT eligible.id, eligible.parent_place_id, eligible.metric FROM eligible
        WHERE eligible.id = ANY($2::uuid[])
        UNION
        SELECT candidate.id, candidate.parent_place_id, candidate.metric
        FROM eligible candidate JOIN component member ON ST_DWithin(candidate.metric, member.metric, 50)
      ), direct_ancestors AS (
        SELECT component.id AS boulder_id, container.id, container.parent_id
        FROM component JOIN rockdev.development_place_containers container
          ON container.id = component.parent_place_id
        UNION ALL
        SELECT direct_ancestors.boulder_id, parent.id, parent.parent_id
        FROM direct_ancestors JOIN rockdev.development_place_containers parent
          ON parent.id = direct_ancestors.parent_id
        WHERE direct_ancestors.parent_id <> $1
      ), direct_siblings AS (
        SELECT DISTINCT id FROM direct_ancestors WHERE parent_id = $1
      ), aggregate AS (
        SELECT array_agg(component.id ORDER BY component.id) AS boulder_ids,
               ST_Buffer(ST_ConvexHull(ST_Collect(component.metric)),25) AS footprint_metric,
               ST_Centroid(ST_Buffer(ST_ConvexHull(ST_Collect(component.metric)),25)) AS label_metric
        FROM component
      )
      SELECT aggregate.boulder_ids,
             coalesce((SELECT array_agg(id ORDER BY id) FROM direct_siblings), ARRAY[]::uuid[]) AS sibling_ids,
             ST_AsGeoJSON(ST_Transform(aggregate.footprint_metric,4326))::text AS footprint,
             ST_AsGeoJSON(ST_Transform(aggregate.label_metric,4326))::text AS label_point
      FROM aggregate
    `, [parentId, seedIds]);
    const row = result.rows[0];
    if (!row || !row.boulder_ids || !seedIds.every((id) => row.boulder_ids.includes(id))) {
      throw new RockdevPlaceError("invalid_parent", "known Boulders must be located inside the selected parent");
    }
    return {
      boulderIds: row.boulder_ids,
      siblingIds: row.sibling_ids,
      footprint: JSON.parse(row.footprint),
      labelPoint: JSON.parse(row.label_point),
    };
  }

  private async childBindings(client: PoolClient, containerIds: string[], boulderIds: string[]) {
    const result = await client.query<{ place_id: string; aggregate_revision: string; geometry_revision: string }>(`
      SELECT id AS place_id, aggregate_revision, geometry_revision
      FROM rockdev.development_place_containers WHERE id = ANY($1::uuid[])
      UNION ALL
      SELECT id AS place_id, aggregate_revision, geometry_revision
      FROM rockdev.boulders WHERE id = ANY($2::uuid[]) AND place_epoch = 2
      ORDER BY place_id
    `, [containerIds, boulderIds]);
    return result.rows.map((row) => ({
      placeId: row.place_id,
      aggregateRevision: Number(row.aggregate_revision),
      geometryRevision: Number(row.geometry_revision),
    }));
  }

  private async bumpContainerStructure(
    client: PoolClient,
    placeId: string | null,
    actorUserId: string,
    originatingMutationId: string,
  ): Promise<void> {
    if (placeId === null) return;
    const before = await this.lockContainer(client, placeId);
    await client.query(`
      UPDATE rockdev.development_place_containers
      SET aggregate_revision = aggregate_revision + 1
      WHERE id = $1
    `, [placeId]);
    const after = await this.loadContainer(client, placeId);
    await client.query(`
      INSERT INTO rockdev.place_actions (
        id, mutation_id, action_kind, target_place_id, actor_user_id,
        request_sha256, response_snapshot, previous_aggregate_revision,
        aggregate_revision, occurred_at
      ) VALUES ($1,$2,'CHILD_SET_CHANGED',$3,$4,$5,$6::jsonb,$7,$8,clock_timestamp())
    `, [randomUUID(), randomUUID(), placeId, actorUserId,
      this.digest({ originatingMutationId, placeId, action: "CHILD_SET_CHANGED" }),
      JSON.stringify(this.containerRecord(after, actorUserId, true)),
      before.aggregate_revision, after.aggregate_revision]);
  }

  private async reparentPreviewMembers(
    client: PoolClient,
    input: {
      previousParentId: string;
      newParentId: string;
      newParentKind: "AREA" | "SECTOR";
      directSiblingIds: string[];
      boulderIds: string[];
      actorUserId: string;
      originatingMutationId: string;
    },
  ): Promise<void> {
    const newParent = await this.lockContainer(client, input.newParentId);
    let moved = false;
    for (const rootId of input.directSiblingIds) {
      const subtree = await client.query<{ id: string; depth: number }>(`
        WITH RECURSIVE members AS (
          SELECT id, depth FROM rockdev.development_place_containers
          WHERE id = $1 AND parent_id = $2 AND tombstoned_at IS NULL
          UNION ALL
          SELECT child.id, child.depth
          FROM rockdev.development_place_containers child
          JOIN members parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
        )
        SELECT id, depth FROM members ORDER BY depth, id
      `, [rootId, input.previousParentId]);
      if (!subtree.rows[0] || subtree.rows[0].id !== rootId) {
        throw new RockdevPlaceError("preview_drift", "preview sibling subtree is no longer direct");
      }
      const delta = newParent.depth + 1 - subtree.rows[0].depth;
      if (subtree.rows.some((member) => member.depth + delta > 31)) {
        throw new RockdevPlaceError("invalid_parent", "subtree move would exceed maximum hierarchy depth");
      }
      for (const [index, member] of subtree.rows.entries()) {
        const before = await this.lockContainer(client, member.id);
        await client.query(`
          UPDATE rockdev.development_place_containers
          SET parent_id = CASE WHEN $2 THEN $3 ELSE parent_id END,
              depth = depth + $4,
              aggregate_revision = aggregate_revision + 1,
              geometry_revision = geometry_revision + 1
          WHERE id = $1
        `, [member.id, index === 0, input.newParentId, delta]);
        const after = await this.loadContainer(client, member.id);
        const geometryBasis = {
          action: "SUBTREE_REPARENTED",
          originatingMutationId: input.originatingMutationId,
          previousParentId: index === 0 ? input.previousParentId : before.parent_id,
          newParentId: after.parent_id,
          previousDepth: before.depth,
          newDepth: after.depth,
        };
        await client.query(`
          INSERT INTO rockdev.place_geometry_revisions (
            id, place_id, geometry_revision, label_point, footprint, footprint_mode,
            basis, basis_sha256, actor_user_id
          ) VALUES (
            $1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4),4326)::geometry(Point,4326),
            ST_SetSRID(ST_GeomFromGeoJSON($5),4326)::geometry(Polygon,4326),
            $6::rockdev.place_footprint_mode,$7::jsonb,$8,$9
          )
        `, [randomUUID(), member.id, after.geometry_revision, after.label_point,
          after.footprint, after.footprint_mode, JSON.stringify(geometryBasis),
          this.digest(geometryBasis), input.actorUserId]);
        await client.query(`
          INSERT INTO rockdev.place_actions (
            id, mutation_id, action_kind, target_place_id, actor_user_id,
            request_sha256, response_snapshot, previous_aggregate_revision,
            aggregate_revision, occurred_at
          ) VALUES ($1,$2,'SUBTREE_REPARENTED',$3,$4,$5,$6::jsonb,$7,$8,clock_timestamp())
        `, [randomUUID(), randomUUID(), member.id, input.actorUserId,
          this.digest(geometryBasis),
          JSON.stringify(this.containerRecord(after, input.actorUserId, true)),
          before.aggregate_revision, after.aggregate_revision]);
      }
      moved = true;
    }
    const directBoulders = await client.query<{ id: string }>(`
      SELECT id FROM rockdev.boulders
      WHERE id = ANY($1::uuid[]) AND place_epoch = 2
        AND parent_place_id = $2 AND tombstoned_at IS NULL
      ORDER BY id FOR UPDATE
    `, [input.boulderIds, input.previousParentId]);
    if (directBoulders.rows.length > 0 && input.newParentKind !== "SECTOR") {
      throw new RockdevPlaceError("invalid_parent", "only a Sector can receive direct Boulders");
    }
    for (const member of directBoulders.rows) {
      const before = await this.lockBoulder(client, member.id);
      await client.query(`
        UPDATE rockdev.boulders
        SET parent_place_id = $2, membership_mode='MANUAL',
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1
      `, [member.id, input.newParentId]);
      const after = await this.loadBoulder(client, member.id);
      const response = this.boulderRecord(after, input.actorUserId, true);
      await client.query(`
        INSERT INTO rockdev.boulder_place_actions (
          id, mutation_id, action_kind, target_boulder_id, parent_place_id,
          actor_user_id, request_sha256, response_snapshot,
          previous_aggregate_revision, aggregate_revision, geometry_revision, occurred_at
        ) VALUES ($1,$2,'BOULDER_REPARENTED',$3,$4,$5,$6,$7::jsonb,$8,$9,$10,clock_timestamp())
      `, [randomUUID(), randomUUID(), member.id, input.newParentId, input.actorUserId,
        this.digest({ action: "BOULDER_REPARENTED", originatingMutationId: input.originatingMutationId,
          boulderId: member.id, previousParentId: before.parent_place_id, newParentId: input.newParentId }),
        JSON.stringify(response), before.aggregate_revision, after.aggregate_revision,
        after.geometry_revision]);
      moved = true;
    }
    if (moved) {
      await this.bumpContainerStructure(
        client, input.newParentId, input.actorUserId, input.originatingMutationId,
      );
    }
  }

  private async refreshAncestorFootprints(client:PoolClient,_parent:string|null,actor:string,mutationId:string) {
    await refreshGroupFootprints(client,actor,mutationId);
  }

  private requireChildKind(parent: ContainerRow["kind"], child: "AREA" | "SECTOR") {
    if ((child === "AREA" && !["REGION", "AREA"].includes(parent)) ||
        (child === "SECTOR" && !["AREA", "SECTOR"].includes(parent))) {
      throw new RockdevPlaceError("invalid_parent", `${child} cannot be created beneath ${parent}`);
    }
  }

  private async assertAncestorAvailable(client: PoolClient, parentId: string | null) {
    if (parentId === null) return;
    const result = await client.query<{ blocked: boolean }>(
      "SELECT rockdev.v2_place_has_blocked_ancestor($1) AS blocked",
      [parentId],
    );
    if (result.rows[0]?.blocked !== false) {
      throw new RockdevPlaceError("blocked_ancestor", "busted, archived, or deleted ancestor blocks place work");
    }
  }

  private async actionReplay(client: PoolClient, actorUserId: string, mutationId: string) {
    const result = await client.query<{ request_sha256: string; response_snapshot: unknown }>(`
      SELECT request_sha256, response_snapshot FROM rockdev.place_actions
      WHERE actor_user_id = $1 AND mutation_id = $2
    `, [actorUserId, mutationId]);
    return result.rows[0]
      ? { requestSha256: result.rows[0].request_sha256, response: result.rows[0].response_snapshot }
      : undefined;
  }

  private async boulderActionReplay(client: PoolClient, actorUserId: string, mutationId: string) {
    const result = await client.query<{ request_sha256: string; response_snapshot: unknown }>(`
      SELECT request_sha256, response_snapshot FROM rockdev.boulder_place_actions
      WHERE actor_user_id = $1 AND mutation_id = $2
    `, [actorUserId, mutationId]);
    return result.rows[0]
      ? { requestSha256: result.rows[0].request_sha256, response: result.rows[0].response_snapshot }
      : undefined;
  }

  private withEmptyContainerBlockers(row: ContainerRow): ContainerRow {
    return { ...row, has_children: false, has_promotion_work: false, has_catalog_submission: false };
  }

  private withEmptyBoulderBlockers(row: BoulderRow): BoulderRow {
    return { ...row, has_media: false, has_topos: false, has_promotion_work: false, has_catalog_submission: false };
  }

  private async requirePermission(actorUserId: string, permission: PlacePermission): Promise<void> {
    const decision = await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: permission,
    });
    if (!decision.allowed) throw new RockdevPlaceError("permission_denied", `missing ${permission}`);
  }

  private async mayCurate(actorUserId: string): Promise<boolean> {
    return (await this.access.check({
      userId: actorUserId,
      applicationKey: "rockdev",
      permissionKey: "rockdev.curate",
    })).allowed;
  }

  private digest(value: unknown): string {
    return createHash("sha256").update(canonicalJson(value)).digest("hex");
  }
}
