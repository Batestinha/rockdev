import {
  RockdevPortableMapPackCreateRequestSchema,
  RockdevPortableMapPackSchema,
  type RockdevMapCatalog,
  type RockdevPortableMapPack,
  type RockdevPortableMapPackCreateRequest,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

interface PackRow {
  id: string;
  request_id: string;
  actor_user_id: string;
  imagery_source_id: string;
  source_version: string;
  west: number;
  south: number;
  east: number;
  north: number;
  maximum_zoom: number;
  estimated_tile_count: number;
  requested_at: Date;
  state: RockdevPortableMapPack["state"];
  tile_count: number;
  byte_size: string;
  sha256: string | null;
  file_name: string | null;
  failure_code: string | null;
  completed_at: Date | null;
  expires_at: Date | null;
}

export class RockdevMapPackError extends Error {
  constructor(
    readonly code:
      | "map_pack_unavailable"
      | "imagery_source_not_found"
      | "bounds_outside_arrabida"
      | "tile_limit_exceeded"
      | "request_conflict"
      | "map_pack_not_found"
      | "map_pack_not_ready",
    message: string,
  ) { super(message); }
}

function pointInRing(point: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let current = 0, previous = ring.length - 1; current < ring.length; previous = current++) {
    const [x, y] = ring[current]!;
    const [previousX, previousY] = ring[previous]!;
    if ((y > point[1]) !== (previousY > point[1]) &&
        point[0] < (previousX - x) * (point[1] - y) / (previousY - y) + x) inside = !inside;
  }
  return inside;
}

function segmentsIntersect(
  leftStart: [number, number], leftEnd: [number, number],
  rightStart: [number, number], rightEnd: [number, number],
): boolean {
  const cross = (a: [number, number], b: [number, number], c: [number, number]) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const a = cross(leftStart, leftEnd, rightStart);
  const b = cross(leftStart, leftEnd, rightEnd);
  const c = cross(rightStart, rightEnd, leftStart);
  const d = cross(rightStart, rightEnd, leftEnd);
  return ((a > 0 && b < 0) || (a < 0 && b > 0)) &&
    ((c > 0 && d < 0) || (c < 0 && d > 0));
}

function rectangleInOfflineImagery(
  catalog: Extract<RockdevMapCatalog, { schemaVersion: 2 }>,
  bounds: RockdevPortableMapPackCreateRequest["bounds"],
): boolean {
  const corners: [number, number][] = [
    [bounds.west, bounds.south], [bounds.east, bounds.south],
    [bounds.east, bounds.north], [bounds.west, bounds.north],
  ];
  const edges = corners.map((corner, index) => [corner, corners[(index + 1) % 4]!] as const);
  const polygons = catalog.areas.acquisition.type === "Polygon"
    ? [catalog.areas.acquisition.coordinates] : catalog.areas.acquisition.coordinates;
  return polygons.some((polygon) => {
    if (!corners.every((corner) => pointInRing(corner, polygon[0] ?? []) &&
        polygon.slice(1).every((hole) => !pointInRing(corner, hole)))) return false;
    for (const ring of polygon) {
      for (let index = 1; index < ring.length; index += 1) {
        if (edges.some(([start, end]) => segmentsIntersect(start, end, ring[index - 1]!, ring[index]!))) {
          return false;
        }
      }
    }
    return polygon.slice(1).every((hole) => !hole.some(([longitude, latitude]) =>
      longitude > bounds.west && longitude < bounds.east &&
      latitude > bounds.south && latitude < bounds.north));
  });
}

export function estimateMapPackTiles(
  bounds: RockdevPortableMapPackCreateRequest["bounds"],
  maximumZoom: number,
  minimumZoom = 8,
): number {
  let count = 0;
  for (let z = minimumZoom; z <= maximumZoom; z += 1) {
    const scale = 2 ** z;
    const longitude = (value: number) => Math.max(0, Math.min(scale - 1,
      Math.floor((value + 180) / 360 * scale)));
    const latitude = (value: number) => {
      const radians = Math.max(-85.05112878, Math.min(85.05112878, value)) * Math.PI / 180;
      return Math.max(0, Math.min(scale - 1, Math.floor(
        (1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2 * scale,
      )));
    };
    count += (longitude(bounds.east) - longitude(bounds.west) + 1) *
      (latitude(bounds.south) - latitude(bounds.north) + 1);
  }
  return count;
}

export class RockdevMapPackService {
  constructor(
    private readonly pool: DatabasePool,
    private readonly catalog?: RockdevMapCatalog,
  ) {}

  async create(
    actorUserId: string,
    input: RockdevPortableMapPackCreateRequest,
  ): Promise<{ pack: RockdevPortableMapPack; replayed: boolean }> {
    const request = RockdevPortableMapPackCreateRequestSchema.parse(input);
    const catalog = this.catalog;
    if (!catalog || catalog.schemaVersion !== 2) {
      throw new RockdevMapPackError("map_pack_unavailable", "portable imagery packs require map catalog v2");
    }
    const source = catalog.sources.find((candidate) =>
      candidate.sourceId === request.imagerySourceId && candidate.role === "IMAGERY_BASEMAP" &&
      candidate.kind === "COMPOSITE_IMAGERY" && candidate.rights.offlineAllowed &&
      candidate.rights.redistributionAllowed);
    if (!source) {
      throw new RockdevMapPackError("imagery_source_not_found", "portable packs require the hosted Arrábida imagery source");
    }
    if (!rectangleInOfflineImagery(catalog, request.bounds)) {
      throw new RockdevMapPackError(
        "bounds_outside_arrabida",
        "portable pack bounds must lie inside the reviewed Arrábida imagery coverage",
      );
    }
    const tileCount = estimateMapPackTiles(
      request.bounds,
      request.maximumZoom,
      source.minimumZoom,
    );
    if (tileCount < 1 || tileCount > 100_000) {
      throw new RockdevMapPackError("tile_limit_exceeded", `portable pack requires ${tileCount} tiles; the limit is 100000`);
    }
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
        `rockdev:map-pack-request:${request.requestId}`,
      ]);
      const existing = await this.findByRequest(client, request.requestId);
      if (existing) {
        if (existing.actor_user_id !== actorUserId || existing.imagery_source_id !== request.imagerySourceId ||
            existing.source_version !== source.sourceVersion || existing.maximum_zoom !== request.maximumZoom ||
            existing.west !== request.bounds.west || existing.south !== request.bounds.south ||
            existing.east !== request.bounds.east || existing.north !== request.bounds.north) {
          throw new RockdevMapPackError("request_conflict", "map-pack request UUID is already bound to different input");
        }
        await client.query("COMMIT");
        return { pack: this.present(existing), replayed: true };
      }
      const created = await client.query<{ id: string }>(
        `
          INSERT INTO rockdev.map_pack_requests (
            request_id, actor_user_id, imagery_source_id, source_version, bounds,
            maximum_zoom, estimated_tile_count
          ) VALUES (
            $1, $2, $3, $4,
            ST_MakeEnvelope($5, $6, $7, $8, 4326), $9, $10
          )
          RETURNING id
        `,
        [request.requestId, actorUserId, source.sourceId, source.sourceVersion,
          request.bounds.west, request.bounds.south, request.bounds.east, request.bounds.north,
          request.maximumZoom, tileCount],
      );
      await client.query(
        "INSERT INTO rockdev.map_pack_status_events (pack_id, state) VALUES ($1, 'QUEUED')",
        [created.rows[0]!.id],
      );
      await client.query(
        "INSERT INTO rockdev.map_pack_outbox_work (pack_id) VALUES ($1)",
        [created.rows[0]!.id],
      );
      const row = await this.findById(client, created.rows[0]!.id, actorUserId);
      await client.query("COMMIT");
      return { pack: this.present(row!), replayed: false };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }

  async read(actorUserId: string, packId: string): Promise<RockdevPortableMapPack> {
    const row = await this.findById(this.pool, packId, actorUserId);
    if (!row) throw new RockdevMapPackError("map_pack_not_found", "portable map pack was not found");
    return this.present(row);
  }

  async authorizeFile(actorUserId: string, packId: string): Promise<{ fileName: string }> {
    const pack = await this.read(actorUserId, packId);
    if (pack.state !== "READY" || !pack.fileName || !pack.expiresAt ||
        Date.parse(pack.expiresAt) <= Date.now()) {
      throw new RockdevMapPackError("map_pack_not_ready", "portable map pack is not ready for download");
    }
    return { fileName: pack.fileName };
  }

  private async findByRequest(client: DatabasePool | PoolClient, requestId: string) {
    const result = await client.query<PackRow>(`${this.selectPack()} WHERE request.request_id = $1`, [requestId]);
    return result.rows[0];
  }

  private async findById(client: DatabasePool | PoolClient, packId: string, actorUserId: string) {
    const result = await client.query<PackRow>(
      `${this.selectPack()} WHERE request.id = $1 AND request.actor_user_id = $2`,
      [packId, actorUserId],
    );
    return result.rows[0];
  }

  private selectPack(): string {
    return `
      SELECT request.id, request.request_id, request.actor_user_id, request.imagery_source_id,
             request.source_version,
             public.ST_XMin(public.Box3D(request.bounds)) AS west,
             public.ST_YMin(public.Box3D(request.bounds)) AS south,
             public.ST_XMax(public.Box3D(request.bounds)) AS east,
             public.ST_YMax(public.Box3D(request.bounds)) AS north,
             request.maximum_zoom,
             request.estimated_tile_count, request.requested_at,
             event.state, event.tile_count, event.byte_size, event.sha256,
             event.file_name, event.failure_code, event.recorded_at AS completed_at,
             event.expires_at
      FROM rockdev.map_pack_requests AS request
      JOIN LATERAL (
        SELECT * FROM rockdev.map_pack_status_events
        WHERE pack_id = request.id ORDER BY id DESC LIMIT 1
      ) AS event ON true
    `;
  }

  private present(row: PackRow): RockdevPortableMapPack {
    return RockdevPortableMapPackSchema.parse({
      packId: row.id,
      requestId: row.request_id,
      imagerySourceId: row.imagery_source_id,
      sourceVersion: row.source_version,
      bounds: { west: row.west, south: row.south, east: row.east, north: row.north },
      maximumZoom: row.maximum_zoom,
      state: row.state,
      tileCount: row.tile_count,
      byteSize: Number(row.byte_size),
      ...(row.sha256 ? { sha256: row.sha256 } : {}),
      ...(row.file_name ? { fileName: row.file_name } : {}),
      ...(row.failure_code ? { failureCode: row.failure_code } : {}),
      requestedAt: row.requested_at.toISOString(),
      ...(row.completed_at ? { completedAt: row.completed_at.toISOString() } : {}),
      ...(row.expires_at ? { expiresAt: row.expires_at.toISOString() } : {}),
    });
  }
}
