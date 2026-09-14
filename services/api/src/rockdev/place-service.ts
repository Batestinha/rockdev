import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson, rockdevPlacePageScope, RockdevPlacePageResponseSchema, RockdevPlaceViewportQuerySchema,
  RockdevBoulderCreateV3RequestSchema,
  RockdevBoulderPositionRequestSchema,
  RockdevContainerGeometryPreviewRequestSchema,
  RockdevGeometryPreviewConfirmationRequestSchema,
  RockdevGeometryPreviewV2Schema,
  RockdevPlaceDeleteRequestSchema,
  RockdevPlaceDeleteResponseSchema,
  RockdevPlaceActionDetailSchema,
  RockdevPlaceDetailV3Schema,
  RockdevPlaceFeedResponseSchema,
  RockdevPlaceMutationResponseSchema,
  RockdevParentCandidatesResponseSchema,
  RockdevPointPlaceProposalRequestSchema,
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
  type RockdevParentCandidateQuery,
  type RockdevParentCandidatesResponse,
  type RockdevPointPlaceProposalRequest,
  type RockdevPlaceRenameRequest,
  type RockdevRegionCreateV2Request,
  type RockdevPlaceV3,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import { AccessService } from "../access-service.js";
import type { DatabasePool } from "../database.js";
import { RockdevPlaceCommandService } from "./place-command-service.js";

interface ContainerRow {
  id: string;
  kind: "REGION" | "AREA" | "SECTOR";
  parent_id: string | null;
  depth: number;
  name: string;
  lifecycle: RockdevPlaceV3["lifecycle"];
  label_point: string;
  footprint: string;
  footprint_mode: "AUTOMATIC" | "CURATED" | "PROVISIONAL";
  aggregate_revision: string;
  geometry_revision: string;
  source_kind: "DIRECT" | "MERGIN";
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
  tombstoned_at: Date | null;
  has_children: boolean;
  has_assignments: boolean;
  assigned_actor_ids: string[];
  has_promotion_work: boolean;
  has_catalog_submission: boolean;
}

interface BoulderRow {
  id: string;
  parent_place_id: string | null;
  parent_depth: number;
  name: string;
  notes: string | null;
  parent_lifecycle: RockdevPlaceV3["lifecycle"];
  location: string | null;
  position_source: "MANUAL" | "GPS" | "MERGIN" | "DETECTOR" | null;
  aggregate_revision: string;
  geometry_revision: string;
  creation_origin: "DIRECT" | "MERGIN" | "DETECTOR";
  source_kind: "DIRECT" | "MERGIN";
  originating_candidate_id: string | null;
  created_by: string;
  created_at: Date;
  updated_at: Date;
  archived_at: Date | null;
  tombstoned_at: Date | null;
  has_media: boolean;
  has_topos: boolean;
  has_assignments: boolean;
  assigned_actor_ids: string[];
  has_promotion_work: boolean;
  has_catalog_submission: boolean;
}

interface PreviewRow {
  id: string;
  actor_user_id: string;
  request_sha256: string;
  parent_place_id: string;
  parent_aggregate_revision: string;
  child_revision_bindings: unknown;
  assignment_ids: string[];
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

const POINT_PROPOSAL_RADIUS_METRES = 5;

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
  return Math.max(6, Math.min(18, zoom));
}

export class RockdevPlaceService {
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
      const response = RockdevPlaceDetailV3Schema.parse({schemaVersion:3,contract:"topomare.rockdev.place-detail.v3",place,capabilities});
      await client.query("COMMIT");
      return response;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  async browse(actorUserId: string, mode: "CHILDREN" | "SEARCH", raw: unknown) {
    const scope = rockdevPlacePageScope(mode,raw);
    await this.requirePermission(actorUserId,"rockdev.view");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      await client.query("SET LOCAL statement_timeout='10s'");
      const row = (await client.query<{ parent_valid: boolean; cursor_valid: boolean; places: unknown[] }>(`
        WITH RECURSIVE visible AS (
          SELECT root.id FROM rockdev.development_place_containers root
          WHERE (($2::text='SEARCH' AND (($9::uuid IS NULL AND root.parent_id IS NULL) OR root.id=$9)) OR
            ($2='CHILDREN' AND (($3::uuid IS NULL AND root.parent_id IS NULL) OR root.id=$3)))
            AND root.tombstoned_at IS NULL AND ($1::boolean OR root.lifecycle<>'ARCHIVED')
            AND NOT EXISTS (WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=root.parent_id
              UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
                JOIN ancestors child ON child.parent_id=parent.id)
              SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $1 AND lifecycle='ARCHIVED'))
          UNION ALL SELECT child.id FROM rockdev.development_place_containers child JOIN visible parent ON parent.id=child.parent_id
            WHERE ($2='SEARCH' OR parent.id=$3) AND child.tombstoned_at IS NULL AND ($1 OR child.lifecycle<>'ARCHIVED')
        ), available AS (
          SELECT place.id,place.name,place.kind::text,place.source_kind::text AS source,place.parent_id,place.depth,
            place.lifecycle::text,place.label_point AS location FROM rockdev.development_place_containers place JOIN visible ON visible.id=place.id
          UNION ALL SELECT boulder.id,boulder.name,'BOULDER',CASE WHEN boulder.creation_origin='DETECTOR' THEN 'DETECTOR' ELSE boulder.source_kind::text END,
            boulder.parent_place_id,(coalesce(parent.depth,-1)+1)::smallint,CASE WHEN boulder.archived_at IS NOT NULL THEN 'ARCHIVED' ELSE coalesce(parent.lifecycle,boulder.standalone_lifecycle)::text END,boulder.location
          FROM rockdev.boulders boulder LEFT JOIN visible ON visible.id=boulder.parent_place_id
          LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
          WHERE boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND ($1 OR boulder.archived_at IS NULL)
            AND (visible.id IS NOT NULL OR (boulder.parent_place_id IS NULL AND $9::uuid IS NULL AND $3::uuid IS NULL))
        ), filtered AS (
          SELECT * FROM available WHERE ($2::text='CHILDREN' AND parent_id IS NOT DISTINCT FROM $3::uuid)
            OR ($2='SEARCH' AND strpos(lower(normalize(name,NFKC)),$4)>0
              AND ($5::text IS NULL OR kind=$5) AND ($6::text IS NULL OR lifecycle=$6))
        ), cursor_row AS (SELECT id,name FROM filtered WHERE id=$7::uuid), picked AS (
          SELECT * FROM filtered WHERE $7::uuid IS NULL OR (name COLLATE "C",id)>(SELECT name COLLATE "C",id FROM cursor_row)
          ORDER BY name COLLATE "C",id LIMIT $8
        ) SELECT (CASE WHEN $2='SEARCH' THEN $9::uuid IS NULL OR EXISTS(SELECT 1 FROM visible WHERE id=$9)
          ELSE $3::uuid IS NULL OR EXISTS(SELECT 1 FROM visible WHERE id=$3) END) AS parent_valid,
          ($7::uuid IS NULL OR EXISTS(SELECT 1 FROM cursor_row)) AS cursor_valid,
          coalesce((SELECT jsonb_agg(jsonb_build_object('placeId',place.id,'name',place.name,'kind',place.kind,'source',place.source,
            'parentPlaceId',place.parent_id,'depth',place.depth,'lifecycle',place.lifecycle,
            'location',CASE WHEN place.location IS NULL THEN NULL ELSE ST_AsGeoJSON(place.location)::jsonb END,
            'hasChildren',place.kind<>'BOULDER' AND (EXISTS(SELECT 1 FROM rockdev.development_place_containers child
              WHERE child.parent_id=place.id AND child.tombstoned_at IS NULL AND ($1 OR child.lifecycle<>'ARCHIVED'))
              OR EXISTS(SELECT 1 FROM rockdev.boulders child WHERE child.parent_place_id=place.id AND child.place_epoch=2
                AND child.tombstoned_at IS NULL AND ($1 OR child.archived_at IS NULL))),
            'breadcrumbs',coalesce((WITH RECURSIVE ancestors AS (
              SELECT id,parent_id,name,kind,depth,1 AS level FROM rockdev.development_place_containers WHERE id=place.parent_id
              UNION ALL SELECT parent.id,parent.parent_id,parent.name,parent.kind,parent.depth,child.level+1
                FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id WHERE child.level<32)
              SELECT jsonb_agg(jsonb_build_object('placeId',id,'name',name,'kind',kind) ORDER BY depth) FROM ancestors),'[]'::jsonb)
            ) ORDER BY place.name COLLATE "C",place.id) FROM picked place),'[]'::jsonb) AS places`,
        [scope.includeArchived,scope.mode,scope.parentPlaceId,scope.q,scope.kind,scope.lifecycle,scope.cursor,scope.limit+1,scope.ancestorPlaceId])).rows[0]!;
      if (!row.parent_valid) throw new RockdevPlaceError("place_not_found","Parent place is unavailable in this hierarchy view");
      if (!row.cursor_valid) throw new RockdevPlaceError("invalid_cursor","The place cursor no longer belongs to this view; refresh the results");
      const places = row.places.slice(0,scope.limit);
      const response = RockdevPlacePageResponseSchema.parse({schemaVersion:2,contract:"topomare.rockdev.place-page.v2",scope,places,
        nextCursor:row.places.length>scope.limit ? (places.at(-1) as {placeId:string}).placeId : null});
      await client.query("COMMIT"); return response;
    } catch(error) { await client.query("ROLLBACK").catch(()=>undefined); throw error; }
    finally { client.release(); }
  }

  async tree(
    actorUserId: string,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number },
  ): Promise<RockdevPlaceFeedResponse> {
    await this.requirePermission(actorUserId, "rockdev.view");
    const client = await this.pool.connect();
    try {
      const containers = await this.containerFeedRows(client, input);
      const containerIds = containers.rows.map((row) => row.id);
      const boulders = input.maximumDepth === 0 && input.rootPlaceId !== undefined
        ? { rows: [] as BoulderRow[] }
        : await this.boulderFeedRows(client, containerIds, input.includeArchived, input.limit, input.rootPlaceId === undefined);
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
        schemaVersion: 3,
        contract: "topomare.rockdev.places.v3",
        places,
        truncated: containers.rows.length + boulders.rows.length > input.limit,
      });
    } finally {
      client.release();
    }
  }

  async viewport(actorUserId: string, raw: unknown): Promise<RockdevPlaceFeedResponse> {
    const input = RockdevPlaceViewportQuerySchema.parse(raw);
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
          AND NOT EXISTS (WITH RECURSIVE ancestors AS (
            SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=place.id
            UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
              JOIN ancestors child ON child.parent_id=parent.id)
            SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $6 AND lifecycle='ARCHIVED'))
        ORDER BY place.depth, place.name, place.id
        LIMIT $5
      `, [input.west, input.south, input.east, input.north, input.limit + 1, input.includeArchived]);
      const byId = new Map(containers.rows.map((row) => [row.id, row]));
      const revealed = new Set<string>();
      const visibleContainers = containers.rows.filter((row) => {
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
      const boulders = visibleSectors.length === 0 && input.zoom < 10
        ? { rows: [] as BoulderRow[] }
        : await this.viewportBoulderRows(client, input, visibleSectors);
      const places = [
        ...visibleContainers.map((row) => this.containerRecord(row, actorUserId, canCurate)),
        ...boulders.rows.map((row) => this.boulderRecord(row, actorUserId, canCurate)),
      ].slice(0, input.limit);
      return RockdevPlaceFeedResponseSchema.parse({
        schemaVersion: 3,
        contract: "topomare.rockdev.places.v3",
        places,
        truncated: containers.rows.length > input.limit ||
          visibleContainers.length + boulders.rows.length > input.limit,
      });
    } finally {
      client.release();
    }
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
    if (input.kind === "REGION") {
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
    if (request.kind === "REGION") {
      return this.createPointRegion(actorUserId, request);
    }
    if (request.kind === "BOULDER") {
      return this.createBoulder(actorUserId, {
        mutationId: request.mutationId,
        parentPlaceId: request.parentPlaceId,
        expectedParentAggregateRevision: request.expectedParentAggregateRevision,
        name: request.name,
        ...(request.notes === undefined ? {} : { notes: request.notes }),
        location: request.location,
        positionSource: request.positionSource,
        ...(request.nationalCandidateId?{nationalCandidateId:request.nationalCandidateId}:{}),
      });
    }
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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
          footprint_mode, source_kind, created_by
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
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))",[`rockdev:place-preview:${actorUserId}:${request.mutationId}`]);
      const replay = await client.query<PreviewRow>(`
        SELECT id, actor_user_id, request_sha256, parent_place_id,
               parent_aggregate_revision, child_revision_bindings, assignment_ids,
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
      const assignments = await client.query<{ id: string }>(`
        SELECT assignment.id
        FROM rockdev.place_field_assignments_v2 AS assignment
        WHERE assignment.revoked_at IS NULL
          AND (assignment.container_place_id = ANY($1::uuid[])
            OR assignment.boulder_id = ANY($2::uuid[]))
        ORDER BY assignment.id
      `, [geometry.siblingIds, geometry.boulderIds]);
      const previewId = randomUUID();
      const basis = {
        request,
        parentAggregateRevision: Number(parent.aggregate_revision),
        childRevisionBindings: childBindings,
        assignmentIds: assignments.rows.map((row) => row.id),
      };
      const basisSha256 = this.digest(basis);
      const inserted = await client.query<PreviewRow>(`
        INSERT INTO rockdev.place_geometry_previews (
          id, mutation_id, actor_user_id, request_sha256, parent_place_id,
          parent_aggregate_revision, child_revision_bindings, assignment_ids,
          computed_label_point, computed_footprint, direct_sibling_subtree_ids,
          basis, basis_sha256, created_at, expires_at
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7::jsonb, $8::uuid[],
          ST_SetSRID(ST_GeomFromGeoJSON($9), 4326)::geometry(Point,4326),
          ST_SetSRID(ST_GeomFromGeoJSON($10), 4326)::geometry(Polygon,4326),
          $11::uuid[], $12::jsonb, $13, statement_timestamp(), statement_timestamp() + interval '15 minutes'
        )
        RETURNING id, actor_user_id, request_sha256, parent_place_id,
                  parent_aggregate_revision, child_revision_bindings, assignment_ids,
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
        assignments.rows.map((row) => row.id),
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
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already created different Region work");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      await this.assertContainerGeometry(client,request.footprint,request.labelPoint);
      const regionId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by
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
    input: Extract<RockdevPointPlaceProposalRequest, { kind: "REGION" }>,
  ): Promise<RockdevPlaceMutationResponse> {
    // Keep the existing immutable action binding so accepted point requests still replay.
    const request = { mutationId: input.mutationId, name: input.name, location: input.location };
    await this.requirePermission(actorUserId, "rockdev.location.create");
    const canCurate = await this.mayCurate(actorUserId);
    const basis = {
      kind: "MARKER_PROPOSAL",
      request,
      footprintRadiusMetres: POINT_PROPOSAL_RADIUS_METRES,
    };
    const requestSha256 = this.digest(basis);
    const basisSha256 = this.digest(basis);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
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
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      const placeId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by
        ) VALUES (
          $1, 'REGION', NULL, 0, $2, 'POTENTIAL_UNVISITED',
          ST_SetSRID(ST_Point($3, $4), 4326)::geometry(Point,4326),
          ST_Buffer(
            ST_SetSRID(ST_Point($3, $4), 4326)::geography,
            $5::double precision
          )::geometry(Polygon,4326),
          'PROVISIONAL', 'DIRECT', $6
        )
        RETURNING ${this.containerReturning()}
      `, [
        placeId,
        request.name,
        request.location.coordinates[0],
        request.location.coordinates[1],
        POINT_PROPOSAL_RADIUS_METRES,
        actorUserId,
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
    const command = await this.commands.tryQueue(actorUserId,placeId,{...request,operation:"CONTAINER_GEOMETRY"});
    if (command) return command;
    const requestSha256 = this.digest({ placeId, request });
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already changed different geometry");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      const before = await this.lockContainer(client, placeId);
      this.assertDirectSource(before.source_kind);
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
            footprint_mode = 'CURATED',
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1
        RETURNING ${this.containerReturning()}
      `, [placeId, JSON.stringify(request.labelPoint), JSON.stringify(request.footprint)]);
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
      if (before.kind === "AREA") {
        await this.markTrainingSnapshotsStale(
          client,
          "AREA_REVISION_CHANGED",
          before.id,
          `SELECT snapshot.id
           FROM rockdev.detector_training_snapshots_v2 AS snapshot
           JOIN rockdev.detector_area_bindings AS binding ON binding.id = snapshot.area_binding_id
           WHERE binding.area_place_id = $1`,
        );
      }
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
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, requestSha256, occurredAt});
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
      const actionReplay = await this.actionReplay(client, actorUserId, request.mutationId);
      if (actionReplay) {
        if (actionReplay.requestSha256 !== this.digest(request)) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already confirmed a different preview");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: actionReplay.response, replayed: true });
      }
      const previewResult = await client.query<PreviewRow>(`
        SELECT id, actor_user_id, request_sha256, parent_place_id,
               parent_aggregate_revision, child_revision_bindings, assignment_ids,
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
      const currentAssignments = await client.query<{ id: string }>(`
        SELECT id FROM rockdev.place_field_assignments_v2
        WHERE revoked_at IS NULL
          AND (container_place_id = ANY($1::uuid[]) OR boulder_id = ANY($2::uuid[]))
        ORDER BY id
      `, [
        currentGeometry?.siblingIds ?? preview.direct_sibling_subtree_ids,
        currentGeometry?.boulderIds ?? [],
      ]);
      const recomputedBasis = {
        request: original,
        parentAggregateRevision: Number(parent.aggregate_revision),
        childRevisionBindings: currentChildBindings,
        assignmentIds: currentAssignments.rows.map((row) => row.id),
      };
      const recomputedSha256 = this.digest(recomputedBasis);
      if (recomputedSha256 !== preview.basis_sha256) {
        throw new RockdevPlaceError("preview_drift", "parent, child, or assignment basis changed after preview");
      }
      const placeId = randomUUID();
      const inserted = await client.query<ContainerRow>(`
        INSERT INTO rockdev.development_place_containers (
          id, kind, parent_id, depth, name, lifecycle, label_point, footprint,
          footprint_mode, source_kind, created_by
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
  ): Promise<RockdevPlaceMutationResponse> {
    const request = RockdevBoulderCreateV3RequestSchema.parse(input);
    await this.requirePermission(actorUserId, "rockdev.boulder.add");
    const canCurate = await this.mayCurate(actorUserId);
    const requestSha256 = this.digest(request);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))",
        [`rockdev:boulder-place:${actorUserId}:${request.mutationId}`],
      );
      const replay = await this.boulderActionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) throw new RockdevPlaceError("idempotency_conflict", "mutation ID already created different Boulder work");
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      let candidateOrigin:{review_id:string;correction_id:string|null;evidence_photo_id:string;review_sha256:string}|undefined;
      if(request.nationalCandidateId) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-review:${request.nationalCandidateId}`]);
        candidateOrigin=(await client.query<{review_id:string;correction_id:string|null;evidence_photo_id:string;review_sha256:string}>(`
          SELECT r.id review_id,amend.id correction_id,COALESCE(amend.request->'review'->>'evidenceId',r.evidence_photo_id::text) evidence_photo_id,
            COALESCE(amend.request_sha256,r.request_sha256) review_sha256
          FROM rockdev.national_detector_candidates candidate JOIN rockdev.national_detector_reviews r ON r.candidate_id=candidate.id AND r.label<>'UNSURE'
          LEFT JOIN LATERAL(SELECT id,label,request,request_sha256 FROM rockdev.national_review_corrections
            WHERE review_id=r.id ORDER BY corrected_at DESC,id DESC LIMIT 1) amend ON true
          WHERE candidate.id=$1 AND COALESCE(amend.label,r.label)='POSITIVE'
            AND ST_DWithin(candidate.location::geography,ST_GeomFromGeoJSON($2)::geography,50)`,
          [request.nationalCandidateId,JSON.stringify(request.location)])).rows[0];
        if(!candidateOrigin)throw new RockdevPlaceError('revision_conflict','The candidate needs a current confirmed field observation within 50 metres of this place');
      }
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
          geometry_revision, creation_origin
        ) VALUES (
          $1, NULL, $2, $7, NULL, NULL, NULL, $3, 'DIRECT', 2, $4,
          CASE WHEN $5::jsonb IS NULL THEN NULL ELSE
            ST_SetSRID(ST_GeomFromGeoJSON($5::text),4326)::geometry(Point,4326) END,
          $6, 1, 1, 'DIRECT'
        )
        RETURNING ${this.boulderReturningWithoutFacts(parent?.depth ?? -1, parent?.lifecycle ?? "POTENTIAL_UNVISITED")}
      `, [boulderId, request.name, actorUserId, parent?.id ?? null,
        request.location ? JSON.stringify(request.location) : null, request.positionSource ?? null,
        request.notes ?? null]);
      if(candidateOrigin)await client.query(`INSERT INTO rockdev.national_candidate_places
        (boulder_id,candidate_id,review_id,correction_id,evidence_photo_id,review_sha256,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [boulderId,request.nationalCandidateId,candidateOrigin.review_id,candidateOrigin.correction_id,candidateOrigin.evidence_photo_id,candidateOrigin.review_sha256,actorUserId]);
      const row = this.withEmptyBoulderBlockers(inserted.rows[0]!);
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
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async positionBoulder(actorUserId: string, boulderId: string, input: unknown) {
    const request = RockdevBoulderPositionRequestSchema.parse(input);
    const requestSha256 = this.digest({ boulderId, request });
    await this.requirePermission(actorUserId, "rockdev.boulder.add");
    const command = await this.commands.tryQueue(actorUserId,boulderId,{...request,operation:"BOULDER_POSITION"});
    if (command) return command;
    const canCurate = await this.mayCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const replay = await this.boulderActionReplay(client, actorUserId, request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) throw new RockdevPlaceError("idempotency_conflict", "mutation ID already positioned different Boulder work");
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      const current = await this.lockBoulder(client, boulderId);
      this.assertDirectSource(current.source_kind);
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
      if (actionKind === "BOULDER_RELOCATED") {
        await this.markManualBoulderSnapshotsStale(client, boulderId, "BOULDER_RELOCATED");
      }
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
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, requestSha256, occurredAt});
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
    const command = await this.commands.tryQueue(actorUserId,placeId,{...request,operation:"RENAME"});
    if (command) return command;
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
    const command = await this.commands.tryQueue(actorUserId,placeId,{...request,operation:"LIFECYCLE"});
    if (command) return command;
    const canCurate = await this.mayCurate(actorUserId);
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const replay = await this.actionReplay(client, actorUserId, request.mutationId) ?? await this.boulderActionReplay(client,actorUserId,request.mutationId);
      if (replay) {
        if (replay.requestSha256 !== requestSha256) {
          throw new RockdevPlaceError("idempotency_conflict", "mutation ID already records another lifecycle transition");
        }
        await client.query("COMMIT");
        return RockdevPlaceMutationResponseSchema.parse({ place: replay.response, replayed: true });
      }
      const boulderExists=await client.query("SELECT id FROM rockdev.boulders WHERE id=$1 AND place_epoch=2",[placeId]);
      if(boulderExists.rows.length) {
        const current=await this.lockBoulder(client,placeId);
        this.assertDirectSource(current.source_kind);
        if(current.parent_place_id!==null)throw new RockdevPlaceError("invalid_place_kind","grouped Boulders use their group's lifecycle");
        if(Number(current.aggregate_revision)!==request.expectedAggregateRevision)throw new RockdevPlaceError("revision_conflict","Boulder changed before lifecycle transition");
        if(current.parent_lifecycle===request.lifecycle)throw new RockdevPlaceError("no_change","Boulder already has this lifecycle");
        await client.query(`UPDATE rockdev.boulders SET standalone_lifecycle=$2::rockdev.place_lifecycle,
          archived_at=CASE WHEN $2='ARCHIVED' THEN clock_timestamp() ELSE NULL END,
          aggregate_revision=aggregate_revision+1 WHERE id=$1`,[placeId,request.lifecycle]);
        const place=this.boulderRecord(await this.loadBoulder(client,placeId),actorUserId,canCurate);
        const actionId=randomUUID(),occurredAt=new Date().toISOString();
        await client.query(`INSERT INTO rockdev.boulder_place_actions(id,mutation_id,action_kind,target_boulder_id,parent_place_id,
          actor_user_id,request_sha256,response_snapshot,previous_aggregate_revision,aggregate_revision,geometry_revision,occurred_at)
          VALUES($1,$2,'LIFECYCLE_TRANSITION',$3,NULL,$4,$5,$6::jsonb,$7,$8,$9,$10)`,
          [actionId,request.mutationId,placeId,actorUserId,requestSha256,JSON.stringify(place),request.expectedAggregateRevision,
            place.aggregateRevision,place.geometryRevision,occurredAt]);
        await this.retainActionDetail(client,{actionId,actionSource:"BOULDER",placeId,actorUserId,reason:request.reason,
          beforeAggregateRevision:request.expectedAggregateRevision,requestSha256,occurredAt});
        await client.query("COMMIT");return RockdevPlaceMutationResponseSchema.parse({place,replayed:false});
      }
      const current = await this.lockContainer(client, placeId);
      this.assertDirectSource(current.source_kind);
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
      if (request.lifecycle === "ARCHIVED" && current.lifecycle !== "ARCHIVED") {
        await this.markTrainingSnapshotsStale(
          client,
          "ANCESTOR_ARCHIVED",
          placeId,
          `WITH RECURSIVE descendants(id) AS (
             SELECT $1::uuid
             UNION ALL
             SELECT child.id
             FROM rockdev.development_place_containers AS child
             JOIN descendants AS parent ON child.parent_id = parent.id
           )
           SELECT DISTINCT item.snapshot_id AS id
           FROM rockdev.detector_training_snapshot_items_v2 AS item
           JOIN rockdev.manual_boulder_feature_evidence AS evidence
             ON evidence.id = item.manual_boulder_evidence_id
           JOIN rockdev.boulders AS boulder ON boulder.id = evidence.boulder_id
           WHERE boulder.parent_place_id IN (SELECT id FROM descendants)`,
        );
      }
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
        reason:request.reason, beforeAggregateRevision:request.expectedAggregateRevision, requestSha256, occurredAt});
      await client.query("COMMIT");
      return RockdevPlaceMutationResponseSchema.parse({ place, replayed: false });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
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
      if (kind === "RENAME") this.assertDirectSource((container ?? boulder)!.source_kind);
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
        await this.markManualBoulderSnapshotsStale(client, placeId, "BOULDER_DELETED");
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
    reason:string|undefined; beforeAggregateRevision:number; requestSha256:string; occurredAt:string;
  }) {
    if (input.reason === undefined) return;
    const available = await client.query<{available:boolean}>("SELECT to_regclass('rockdev.place_action_details') IS NOT NULL AS available");
    if (!available.rows[0]?.available) return;
    const detailId = randomUUID();
    const detail = RockdevPlaceActionDetailSchema.parse({schemaVersion:1,contract:"topomare.rockdev.place-action-detail.v1",
      detailId,actionId:input.actionId,actionSource:input.actionSource,placeId:input.placeId,
      actor:{kind:"PLATFORM_USER",subject:input.actorUserId},reason:input.reason,
      beforeAggregateRevision:input.beforeAggregateRevision,afterAggregateRevision:input.beforeAggregateRevision+1,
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
    if (kind === "RENAME" && renameMode === "MERGIN_SYNC") {
      return new RockdevPlaceError(
        "mergin_sync_required",
        "Mergin-owned places must be renamed through an assigned offline-sync v2 operation",
      );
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
    return `SELECT place.id, place.kind, place.parent_id, place.depth, place.name,
      place.lifecycle, ST_AsGeoJSON(place.label_point)::text AS label_point,
      ST_AsGeoJSON(place.footprint)::text AS footprint, place.footprint_mode,
      place.aggregate_revision, place.geometry_revision, place.source_kind,
      place.created_by, place.created_at, place.updated_at, place.tombstoned_at,
      (EXISTS (SELECT 1 FROM rockdev.development_place_containers child
        WHERE child.parent_id = place.id AND child.tombstoned_at IS NULL)
       OR EXISTS (SELECT 1 FROM rockdev.boulders child_boulder
        WHERE child_boulder.parent_place_id = place.id AND child_boulder.place_epoch = 2
          AND child_boulder.tombstoned_at IS NULL)) AS has_children,
      EXISTS (SELECT 1 FROM rockdev.place_field_assignments_v2 assignment
        WHERE assignment.container_place_id = place.id AND assignment.revoked_at IS NULL) AS has_assignments,
      ARRAY(SELECT assignment.actor_user_id::text
        FROM rockdev.place_field_assignments_v2 assignment
        WHERE assignment.container_place_id = place.id AND assignment.revoked_at IS NULL
          AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        ORDER BY assignment.actor_user_id) AS assigned_actor_ids,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        WHERE member.container_place_id = place.id) AS has_promotion_work,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id = member.snapshot_id
        WHERE member.container_place_id = place.id) AS has_catalog_submission
      FROM rockdev.development_place_containers place`;
  }

  private containerReturning(): string {
    return `id, kind, parent_id, depth, name, lifecycle,
      ST_AsGeoJSON(label_point)::text AS label_point,
      ST_AsGeoJSON(footprint)::text AS footprint, footprint_mode,
      aggregate_revision, geometry_revision, source_kind, created_by,
      created_at, updated_at, tombstoned_at`;
  }

  private boulderSelect(): string {
    return `SELECT boulder.id, boulder.parent_place_id, coalesce(parent.depth,-1) AS parent_depth,
      boulder.name, boulder.notes, coalesce(parent.lifecycle,boulder.standalone_lifecycle) AS parent_lifecycle,
      CASE WHEN boulder.location IS NULL THEN NULL ELSE ST_AsGeoJSON(boulder.location)::text END AS location,
      boulder.position_source, boulder.aggregate_revision, boulder.geometry_revision,
      boulder.creation_origin, boulder.source_kind, boulder.originating_candidate_id, boulder.created_by,
      boulder.created_at, boulder.updated_at, boulder.archived_at, boulder.tombstoned_at,
      EXISTS (SELECT 1 FROM rockdev.photo_submissions submission
        WHERE submission.boulder_id = boulder.id AND submission.archived_at IS NULL) AS has_media,
      EXISTS (SELECT 1 FROM rockdev.photo_submissions submission
        JOIN rockdev.protected_photos photo ON photo.submission_id = submission.id
        JOIN rockdev.drawing_documents drawing ON drawing.photo_id = photo.id
        WHERE submission.boulder_id = boulder.id AND drawing.archived_at IS NULL) AS has_topos,
      EXISTS (SELECT 1 FROM rockdev.place_field_assignments_v2 assignment
        WHERE assignment.boulder_id = boulder.id AND assignment.revoked_at IS NULL) AS has_assignments,
      ARRAY(SELECT assignment.actor_user_id::text
        FROM rockdev.place_field_assignments_v2 assignment
        WHERE assignment.boulder_id = boulder.id AND assignment.revoked_at IS NULL
          AND (assignment.expires_at IS NULL OR assignment.expires_at > clock_timestamp())
        ORDER BY assignment.actor_user_id) AS assigned_actor_ids,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        WHERE member.boulder_id = boulder.id) AS has_promotion_work,
      EXISTS (SELECT 1 FROM rockdev.place_promotion_snapshot_members_v2 member
        JOIN rockdev.place_catalog_submissions_v2 submission ON submission.snapshot_id = member.snapshot_id
        WHERE member.boulder_id = boulder.id) AS has_catalog_submission
      FROM rockdev.boulders boulder
      LEFT JOIN rockdev.development_place_containers parent ON parent.id = boulder.parent_place_id`;
  }

  private boulderReturningWithoutFacts(parentDepth: number, lifecycle: RockdevPlaceV3["lifecycle"]): string {
    return `id, parent_place_id, ${parentDepth}::smallint AS parent_depth, name, notes,
      '${lifecycle}'::rockdev.place_lifecycle AS parent_lifecycle,
      CASE WHEN location IS NULL THEN NULL ELSE ST_AsGeoJSON(location)::text END AS location,
      position_source, aggregate_revision, geometry_revision, creation_origin, source_kind,
      originating_candidate_id, created_by, created_at, updated_at, archived_at,
      tombstoned_at`;
  }

  private async containerFeedRows(
    client: PoolClient,
    input: { rootPlaceId?: string; maximumDepth: number; includeArchived: boolean; limit: number },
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
      ORDER BY place.depth, place.name, place.id
      LIMIT $4
    `, [input.rootPlaceId ?? null, input.maximumDepth, input.includeArchived, input.limit + 1]);
  }

  private async boulderFeedRows(client: PoolClient, parents: string[], includeArchived: boolean, limit: number, includeRoots=false) {
    return client.query<BoulderRow>(`
      ${this.boulderSelect()}
      WHERE boulder.place_epoch = 2 AND (boulder.parent_place_id = ANY($1::uuid[]) OR ($4 AND boulder.parent_place_id IS NULL))
        AND boulder.tombstoned_at IS NULL AND ($2 OR boulder.archived_at IS NULL)
      ORDER BY parent.depth, boulder.name, boulder.id
      LIMIT $3
    `, [parents, includeArchived, limit + 1, includeRoots]);
  }

  private async viewportBoulderRows(
    client: PoolClient,
    input: { west: number; south: number; east: number; north: number; zoom: number; limit: number; includeArchived: boolean },
    visibleSectors: string[],
  ) {
    return client.query<BoulderRow>(`
      ${this.boulderSelect()}
      WHERE boulder.place_epoch = 2 AND ($8::boolean OR boulder.archived_at IS NULL)
        AND NOT EXISTS (WITH RECURSIVE ancestors AS (
          SELECT id,parent_id,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=boulder.parent_place_id
          UNION ALL SELECT parent.id,parent.parent_id,parent.lifecycle,parent.tombstoned_at FROM rockdev.development_place_containers parent
            JOIN ancestors child ON child.parent_id=parent.id)
          SELECT 1 FROM ancestors WHERE tombstoned_at IS NOT NULL OR (NOT $8 AND lifecycle='ARCHIVED'))
        AND boulder.tombstoned_at IS NULL AND boulder.location IS NOT NULL
        AND ST_Intersects(boulder.location, ST_MakeEnvelope($1,$2,$3,$4,4326))
        AND ($5::double precision >= 18 OR boulder.parent_place_id = ANY($6::uuid[]) OR (boulder.parent_place_id IS NULL AND $5>=10))
      ORDER BY boulder.name, boulder.id LIMIT $7
    `, [input.west, input.south, input.east, input.north, input.zoom, visibleSectors, input.limit + 1, input.includeArchived]);
  }

  private assertDirectSource(source: "DIRECT" | "MERGIN") {
    if (source === "MERGIN") throw new RockdevPlaceError("revision_conflict", "place became Mergin-owned; refresh its command preconditions");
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

  private containerRecord(row: ContainerRow, actorUserId: string, canCurate: boolean): RockdevPlaceV3 {
    const footprint = JSON.parse(row.footprint) as { type: "Polygon"; coordinates: [[number, number][]] };
    return {
      placeId: row.id,
      kind: row.kind,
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
      revealChildrenAtZoom: this.revealZoom(row.footprint),
      ...(row.footprint_mode === "PROVISIONAL"
        ? { provisionalReason: "NO_LOCATED_DESCENDANT_BOULDERS" as const }
        : {}),
    };
  }

  private boulderRecord(row: BoulderRow, actorUserId: string, canCurate: boolean): RockdevPlaceV3 {
    return {
      placeId: row.id,
      kind: "BOULDER",
      name: row.name,
      ...(row.notes ? { notes: row.notes } : {}),
      parentPlaceId: row.parent_place_id,
      depth: Number(row.parent_depth) + 1,
      lifecycle: row.archived_at ? "ARCHIVED" : row.parent_lifecycle,
      source: row.source_kind === "MERGIN" ? "MERGIN" : row.creation_origin,
      aggregateRevision: Number(row.aggregate_revision),
      management: this.management(row, actorUserId, canCurate, true),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
      location: row.location ? JSON.parse(row.location) : null,
      geometryRevision: Number(row.geometry_revision),
      positionSource: row.position_source,
      originatingCandidateId: row.originating_candidate_id,
    };
  }

  private management(
    row: ContainerRow | BoulderRow,
    actorUserId: string,
    canCurate: boolean,
    boulder: boolean,
  ): RockdevPlaceManagement {
    const source = row.source_kind === "MERGIN" ? "MERGIN" : "creation_origin" in row ? row.creation_origin : "DIRECT";
    const ownsDirect = source === "DIRECT" && row.created_by === actorUserId;
    const canManage = ownsDirect || canCurate ||
      (source === "MERGIN" && row.assigned_actor_ids.includes(actorUserId));
    const blockers: RockdevPlaceManagement["deletion"] extends { status: "BLOCKED"; blockers: infer T } ? T : never = [] as never;
    const ordered: string[] = [];
    if (!canManage) ordered.push("UNAUTHORIZED");
    if (source !== "DIRECT") ordered.push("SOURCE_OWNED");
    if (!boulder && (row as ContainerRow).has_children) ordered.push("HAS_CHILD_PLACES");
    if (boulder && (row as BoulderRow).has_media) ordered.push("HAS_BOULDER_MEDIA");
    if (boulder && (row as BoulderRow).has_topos) ordered.push("HAS_BOULDER_TOPOS");
    if (row.has_assignments) ordered.push("HAS_ASSIGNMENTS");
    if (row.has_promotion_work) ordered.push("HAS_PROMOTION_WORK");
    if (row.has_catalog_submission) ordered.push("HAS_CATALOG_SUBMISSION");
    if (source === "MERGIN") ordered.push("MERGIN_DELETE_UNSUPPORTED");
    if (row.tombstoned_at) ordered.push("ALREADY_DELETED");
    (blockers as unknown as string[]).push(...ordered);
    return {
      renameMode: canManage ? (source === "MERGIN" ? "MERGIN_SYNC" : "DIRECT") : "NONE",
      deletion: ordered.length === 0
        ? { status: "ALLOWED", blockers: [] }
        : { status: "BLOCKED", blockers: blockers as never },
    };
  }

  private revealZoom(footprintJson: string): number {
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
      assignmentIds: row.assignment_ids,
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
        if (before.kind === "AREA") {
          await this.markTrainingSnapshotsStale(
            client,
            "AREA_REVISION_CHANGED",
            before.id,
            `SELECT snapshot.id
             FROM rockdev.detector_training_snapshots_v2 AS snapshot
             JOIN rockdev.detector_area_bindings AS binding ON binding.id = snapshot.area_binding_id
             WHERE binding.area_place_id = $1`,
          );
        }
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
      await this.markManualBoulderSnapshotsStale(client, member.id, "BOULDER_RELOCATED");
      await client.query(`
        UPDATE rockdev.boulders
        SET parent_place_id = $2,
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

  private async refreshAncestorFootprints(
    client: PoolClient,
    startingPlaceId: string | null,
    actorUserId: string,
    originatingMutationId: string,
  ): Promise<void> {
    if (startingPlaceId === null) return;
    const ancestors = await client.query<{ id: string }>(`
      WITH RECURSIVE chain AS (
        SELECT id, parent_id, depth FROM rockdev.development_place_containers
        WHERE id = $1 AND tombstoned_at IS NULL
        UNION ALL
        SELECT parent.id, parent.parent_id, parent.depth
        FROM rockdev.development_place_containers parent
        JOIN chain child ON parent.id = child.parent_id
        WHERE parent.tombstoned_at IS NULL
      )
      SELECT id FROM chain ORDER BY depth DESC, id
    `, [startingPlaceId]);
    for (const ancestor of ancestors.rows) {
      const before = await this.lockContainer(client, ancestor.id);
      const derived = await client.query<{
        footprint: string | null;
        label_point: string | null;
        curated_covers_all: boolean;
      }>(`
        WITH RECURSIVE descendants AS (
          SELECT id FROM rockdev.development_place_containers WHERE id = $1
          UNION ALL
          SELECT child.id FROM rockdev.development_place_containers child
          JOIN descendants parent ON child.parent_id = parent.id
          WHERE child.tombstoned_at IS NULL
        ), located AS (
          SELECT boulder.location
          FROM rockdev.boulders boulder
          WHERE boulder.place_epoch = 2
            AND boulder.parent_place_id IN (SELECT id FROM descendants)
            AND boulder.location IS NOT NULL
            AND boulder.archived_at IS NULL AND boulder.tombstoned_at IS NULL
        ), hull AS (
          SELECT rockdev.derive_place_automatic_footprint($1) AS footprint
        )
        SELECT CASE WHEN hull.footprint IS NULL THEN NULL
                    ELSE ST_AsGeoJSON(hull.footprint)::text END AS footprint,
               CASE WHEN hull.footprint IS NULL THEN NULL
                    ELSE ST_AsGeoJSON(ST_PointOnSurface(hull.footprint))::text END AS label_point,
               coalesce(bool_and(ST_Covers(
                 ST_SetSRID(ST_GeomFromGeoJSON($2),4326), located.location
               )), true) AS curated_covers_all
        FROM hull LEFT JOIN located ON true GROUP BY hull.footprint
      `, [ancestor.id, before.footprint]);
      const facts = derived.rows[0]!;
      let action: "AUTOMATIC_HULL_RECOMPUTED" |
        "AUTOMATIC_HULL_RETAINED_PROVISIONALLY" |
        "CURATED_FOOTPRINT_AUTO_UNFROZEN" | undefined;
      let footprint = facts.footprint;
      let labelPoint = facts.label_point;
      let mode: ContainerRow["footprint_mode"] = "AUTOMATIC";
      if (!footprint || !labelPoint) {
        if (before.footprint_mode !== "AUTOMATIC") continue;
        footprint = before.footprint;
        labelPoint = before.label_point;
        mode = "PROVISIONAL";
        action = "AUTOMATIC_HULL_RETAINED_PROVISIONALLY";
      } else if (before.footprint_mode === "CURATED") {
        if (facts.curated_covers_all) continue;
        action = "CURATED_FOOTPRINT_AUTO_UNFROZEN";
      } else {
        const changed = await client.query<{ changed: boolean }>(`
          SELECT NOT ST_Equals(
            ST_SetSRID(ST_GeomFromGeoJSON($1),4326),
            ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Polygon,4326)
          ) OR $3::text <> 'AUTOMATIC' AS changed
        `, [before.footprint, footprint, before.footprint_mode]);
        if (changed.rows[0]?.changed !== true) continue;
        action = "AUTOMATIC_HULL_RECOMPUTED";
      }
      await client.query(`
        UPDATE rockdev.development_place_containers
        SET footprint = ST_SetSRID(ST_GeomFromGeoJSON($2),4326)::geometry(Polygon,4326),
            label_point = ST_SetSRID(ST_GeomFromGeoJSON($3),4326)::geometry(Point,4326),
            footprint_mode = $4::rockdev.place_footprint_mode,
            aggregate_revision = aggregate_revision + 1,
            geometry_revision = geometry_revision + 1
        WHERE id = $1
      `, [ancestor.id, footprint, labelPoint, mode]);
      const after = await this.loadContainer(client, ancestor.id);
      const basis = {
        action,
        originatingMutationId,
        previousGeometryRevision: Number(before.geometry_revision),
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
      `, [randomUUID(), ancestor.id, after.geometry_revision, after.label_point,
        after.footprint, after.footprint_mode, JSON.stringify(basis), this.digest(basis), actorUserId]);
      if (before.kind === "AREA") {
        await this.markTrainingSnapshotsStale(
          client,
          "AREA_REVISION_CHANGED",
          before.id,
          `SELECT snapshot.id
           FROM rockdev.detector_training_snapshots_v2 AS snapshot
           JOIN rockdev.detector_area_bindings AS binding ON binding.id = snapshot.area_binding_id
           WHERE binding.area_place_id = $1`,
        );
      }
      await client.query(`
        INSERT INTO rockdev.place_actions (
          id, mutation_id, action_kind, target_place_id, actor_user_id,
          request_sha256, response_snapshot, previous_aggregate_revision,
          aggregate_revision, occurred_at
        ) VALUES ($1,$2,$3::rockdev.place_action_kind,$4,$5,$6,$7::jsonb,$8,$9,clock_timestamp())
      `, [randomUUID(), randomUUID(), action, ancestor.id, actorUserId, this.digest(basis),
        JSON.stringify(this.containerRecord(after, actorUserId, true)),
        before.aggregate_revision, after.aggregate_revision]);
    }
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

  private async markManualBoulderSnapshotsStale(
    client: PoolClient,
    boulderId: string,
    reason: "BOULDER_RELOCATED" | "BOULDER_DELETED",
  ): Promise<void> {
    await this.markTrainingSnapshotsStale(
      client,
      reason,
      boulderId,
      `SELECT DISTINCT item.snapshot_id AS id
       FROM rockdev.detector_training_snapshot_items_v2 AS item
       JOIN rockdev.manual_boulder_feature_evidence AS evidence
         ON evidence.id = item.manual_boulder_evidence_id
       WHERE evidence.boulder_id = $1`,
    );
  }

  private async markTrainingSnapshotsStale(
    client: PoolClient,
    reason: "BOULDER_RELOCATED" | "BOULDER_DELETED" | "ANCESTOR_ARCHIVED" |
      "SOURCE_REVISION_CHANGED" | "AREA_REVISION_CHANGED",
    targetId: string,
    snapshotQuery: string,
  ): Promise<void> {
    const snapshots = await client.query<{ id: string }>(snapshotQuery, [targetId]);
    for (const snapshot of snapshots.rows) {
      const evidence = {
        contract: "topomare.rockdev.detector-training-staleness.v2",
        snapshotId: snapshot.id,
        reason,
        targetId,
      };
      const evidenceSha256 = this.digest(evidence);
      await client.query(
        `INSERT INTO rockdev.detector_training_staleness_events_v2 (
           id, snapshot_id, reason, target_id, evidence_sha256
         ) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (evidence_sha256) DO NOTHING`,
        [randomUUID(), snapshot.id, reason, targetId, evidenceSha256],
      );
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
    return { ...row, has_children: false, has_assignments: false, assigned_actor_ids: [], has_promotion_work: false, has_catalog_submission: false };
  }

  private withEmptyBoulderBlockers(row: BoulderRow): BoulderRow {
    return { ...row, has_media: false, has_topos: false, has_assignments: false, assigned_actor_ids: [], has_promotion_work: false, has_catalog_submission: false };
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
