import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ICNF_OVERLAY_SOURCES,IcnfOverlayCatalogSchema,IcnfReleaseSourceSchema,IcnfIdentifyRequestSchema,IcnfIdentifyResponseSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction,discoveryUuid,discoveryFail,type DiscoveryDatabase} from './discovery-support.js';
import {overlayFeature,overlayFeatureColumns,overlayFeatureTables,type OverlayFeatureRow} from './overlay-service.js';

const keys=ICNF_OVERLAY_SOURCES.map(s=>s.key);
export const ICNF_COMPOSITE_ID=discoveryUuid('rockdev:icnf-composite:1');
async function sources(db:DiscoveryDatabase){
  const rows=(await db.query(`SELECT p.id "sourceId",s.id "snapshotId",p.key,o.definition->>'title' title,
    s.acquired_at "acquiredAt",coalesce(s.adapter->'config'->>'url',o.definition->>'url') "sourceUrl",o.definition->>'sourceDate' "sourceDate",s.feature_count::int "featureCount"
    FROM rockdev.scanning_source_packages p JOIN rockdev.overlay_sources o ON o.source_id=p.id
    JOIN rockdev.scanning_source_snapshots s ON s.id=p.active_snapshot_id
    WHERE p.key=ANY($1) AND p.enabled AND o.publication_allowed AND s.state='COMPLETE' ORDER BY p.key`,[keys])).rows;
  return rows.map(r=>IcnfReleaseSourceSchema.parse({...r,acquiredAt:r.acquiredAt.toISOString()}));
}
type Release={id:string;sources:unknown;created_at:Date;failure:string|null};
async function sourceRefreshStale(db:DiscoveryDatabase,snapshotIds:string[]){
  return (await db.query<{stale:boolean}>(`SELECT EXISTS(
    SELECT 1 FROM rockdev.scanning_source_snapshots s JOIN rockdev.scanning_source_packages p ON p.id=s.source_id
    WHERE s.id=ANY($1::uuid[]) AND (p.next_refresh_at<=clock_timestamp() OR p.revision<>s.source_revision OR EXISTS(
      SELECT 1 FROM rockdev.scanning_source_snapshots newer WHERE newer.source_id=p.id AND newer.created_at>s.created_at AND newer.state='FAILED'))
  ) stale`,[snapshotIds])).rows[0]!.stale;
}
async function release(db:DiscoveryDatabase,id?:string){
  const row=(await db.query<Release>(`SELECT r.*,a.failure FROM rockdev.icnf_overlay_activation a
    JOIN rockdev.icnf_overlay_releases r ON r.id=coalesce($1::uuid,a.release_id) WHERE a.singleton`,[id??null])).rows[0];
  if(!row)return undefined;
  const manifest=IcnfReleaseSourceSchema.array().max(18).parse(row.sources);
  // Revocation is enforced on every retained release, including old tile URLs.
  const allowed=(await db.query<{count:number}>(`SELECT count(*)::int count FROM rockdev.scanning_source_packages p
    JOIN rockdev.overlay_sources o ON o.source_id=p.id WHERE p.id=ANY($1::uuid[]) AND p.enabled AND o.publication_allowed`,[manifest.map(s=>s.sourceId)])).rows[0]!.count;
  if(allowed!==manifest.length)return undefined;
  return {...row,sources:manifest};
}
export async function icnfCatalog(db:DiscoveryDatabase){
  const current=await release(db),available=await sources(db),stale=!!current&&(!!current.failure||discoveryDigest(current.sources)!==discoveryDigest(available)||await sourceRefreshStale(db,current.sources.map(s=>s.snapshotId)));
  return IcnfOverlayCatalogSchema.parse({schemaVersion:1,processingVersion:1,sources:current?.sources??[],expectedSources:18,
    layer:{id:ICNF_COMPOSITE_ID,key:'icnf.composite',title:'ICNF',group:'CONSERVATION',color:'#16856f',snapshotId:current?.id??null,
      status:current?(stale?'STALE':'READY'):available.length?'PENDING':'UNAVAILABLE',failure:current?.failure??null,
      selectable:false,sourceUrl:'https://geocatalogo.icnf.pt/catalogo.html',metadataUrl:null,
      attribution:`ICNF · ${current?.sources.length??0}/18 sources`,license:'Source-specific ICNF attribution and reuse terms apply.',
      acquiredAt:current?.created_at.toISOString()??null,sourceDate:null,featureCount:current?.sources.reduce((n,s)=>n+s.featureCount,0)??0,
      tiles:current?`/v1/rockdev/icnf-overlay/${current.id}/tiles/{z}/{x}/{y}.mvt`:null}});
}

/** Bounded background derivation. The source inventory, geometry and activation
 * commit together; rollback leaves the previous release available. */
export async function refreshIcnfComposite(pool:DatabasePool){
  try{return await discoveryTransaction(pool,async db=>{
    await db.query("SET LOCAL statement_timeout='120s'");await db.query("SET LOCAL work_mem='16MB'");
    if(!(await db.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('icnf-composite',0)) locked")).rows[0]!.locked)return false;
    const manifest=await sources(db);if(!manifest.length)return false;
    const fingerprint=discoveryDigest({processingVersion:1,sources:manifest});
    const previous=(await db.query<{id:string}>('SELECT id FROM rockdev.icnf_overlay_releases WHERE fingerprint=$1',[fingerprint])).rows[0];
    const id=previous?.id??randomUUID();
    if(!previous){
      await db.query('INSERT INTO rockdev.icnf_overlay_releases(id,fingerprint,processing_version,sources) VALUES($1,$2,1,$3)',[id,fingerprint,JSON.stringify(manifest)]);
      // Union original, unsimplified shapes first. Never dissolve source records.
      // Boundary union retains designation boundaries, removes coincident strokes,
      // and uses no fuzzy snapping. Points retain every contributor in identify.
      await db.query(`WITH source AS MATERIALIZED (
        SELECT geometry FROM rockdev.scanning_source_features WHERE snapshot_id=ANY($2::uuid[])
      ), shapes AS MATERIALIZED (
        SELECT 'fill' kind,ST_UnaryUnion(ST_Collect(geometry)) g FROM source WHERE ST_Dimension(geometry)=2
        UNION ALL SELECT 'boundary',ST_UnaryUnion(ST_Collect(ST_Boundary(geometry))) FROM source WHERE ST_Dimension(geometry)=2
        UNION ALL SELECT 'point',ST_UnaryUnion(ST_Collect(geometry)) FROM source WHERE ST_Dimension(geometry)=0
      ), projected AS MATERIALIZED (
        SELECT kind,ST_Transform(ST_Intersection(g,ST_MakeEnvelope(-180,-85,180,85,4326)),3857) g FROM shapes WHERE g IS NOT NULL
      ), display AS (
        SELECT kind,band,CASE WHEN band=16 THEN g ELSE ST_SimplifyPreserveTopology(g,40075016.686/power(2,band)/4096) END g
        FROM projected CROSS JOIN (VALUES (5),(8),(11),(16)) bands(band)
      ), pieces AS (
        SELECT kind,band,p.g FROM display shapes CROSS JOIN LATERAL ST_Subdivide(shapes.g,256) p(g)
        WHERE shapes.g IS NOT NULL AND NOT ST_IsEmpty(p.g)
      ) INSERT INTO rockdev.icnf_overlay_parts(release_id,kind,zoom_band,part,geometry)
        SELECT $1,kind,band,row_number() OVER(PARTITION BY kind,band)::int,g FROM pieces`,[id,manifest.map(s=>s.snapshotId)]);
    }
    await db.query('UPDATE rockdev.icnf_overlay_activation SET release_id=$1,failure=NULL,attempted_at=clock_timestamp() WHERE singleton',[id]);return true;
  });}catch(error){
    await pool.query(`UPDATE rockdev.icnf_overlay_activation SET failure='Composite refresh failed; previous complete release retained.',attempted_at=clock_timestamp() WHERE singleton`);
    throw error;
  }
}
export async function identifyIcnf(db:DiscoveryDatabase,raw:unknown){
  const q=IcnfIdentifyRequestSchema.parse(raw),current=await release(db,q.releaseId);
  if(!current)return IcnfIdentifyResponseSchema.parse({schemaVersion:1,releaseId:null,status:'UNAVAILABLE',sources:[],expectedSources:18,items:[],nextCursor:null});
  const available=await sources(db);
  const rows=(await db.query<OverlayFeatureRow&{cursor:string}>(`SELECT ${overlayFeatureColumns},s.source_id::text||':'||f.feature_key cursor
    FROM ${overlayFeatureTables} WHERE f.snapshot_id=ANY($1::uuid[]) AND p.enabled AND o.publication_allowed AND
    (ST_Covers(f.geometry,ST_SetSRID(ST_MakePoint($2,$3),4326)) OR ST_Dimension(f.geometry)=0 AND
      ST_DWithin(f.geometry::geography,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,20))
    AND ($4::text IS NULL OR s.source_id::text||':'||f.feature_key>$4) ORDER BY cursor LIMIT 51`,
    [current.sources.map(s=>s.snapshotId),...q.coordinate,q.cursor??null])).rows;
  return IcnfIdentifyResponseSchema.parse({schemaVersion:1,releaseId:current.id,
    status:current.failure||discoveryDigest(current.sources)!==discoveryDigest(available)||await sourceRefreshStale(db,current.sources.map(s=>s.snapshotId))?'STALE':'READY',sources:current.sources,expectedSources:18,
    items:rows.slice(0,50).map(overlayFeature),nextCursor:rows.length>50?rows[49]!.cursor:null});
}
export async function icnfTile(db:DiscoveryDatabase,raw:unknown){
  const p=z.object({releaseId:z.string().uuid(),z:z.coerce.number().int().min(0).max(16),x:z.coerce.number().int().min(0),y:z.coerce.number().int().min(0)}).strict().parse(raw);
  if(p.x>=2**p.z||p.y>=2**p.z||!await release(db,p.releaseId))discoveryFail('overlay_object_unavailable','ICNF release unavailable');
  const row=(await db.query<{tile:Buffer;count:number}>(`WITH box AS (SELECT ST_TileEnvelope($2,$3,$4) g),
    pieces AS MATERIALIZED (SELECT kind,geometry FROM rockdev.icnf_overlay_parts,box
      WHERE release_id=$1 AND zoom_band=CASE WHEN $2<=5 THEN 5 WHEN $2<=8 THEN 8 WHEN $2<=11 THEN 11 ELSE 16 END
        AND geometry&&box.g LIMIT 30001),
    shapes AS (SELECT kind,ST_UnaryUnion(ST_Collect(ST_Intersection(geometry,box.g))) g FROM pieces,box GROUP BY kind),
    drawable AS (SELECT kind,g FROM shapes WHERE kind<>'point' UNION ALL SELECT kind,(ST_Dump(g)).geom FROM shapes WHERE kind='point'),
    tile AS (SELECT kind,ST_AsMVTGeom(ST_SimplifyPreserveTopology(drawable.g,40075016.686/power(2,$2)/4096),box.g,4096,0,true) geom FROM drawable,box)
    SELECT coalesce((SELECT ST_AsMVT(tile,'objects',4096,'geom') FROM tile),'') tile,(SELECT count(*)::int FROM pieces) count`,[p.releaseId,p.z,p.x,p.y])).rows[0]!;
  if(row.count>30000||row.tile.length>2*1024**2)discoveryFail('overlay_display_bound','Zoom in to see this ICNF extent');
  return row.tile;
}
