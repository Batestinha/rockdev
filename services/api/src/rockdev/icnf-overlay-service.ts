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

/** Exact fill is fused in adaptive spatial cells. Original boundary fragments
 * stay indexed at full resolution; low zoom linework is noded cell by cell.
 * No national unsimplified geometry collection reaches GEOS in one operation. */
async function buildParts(db:DiscoveryDatabase,id:string,snapshotIds:string[],signal?:AbortSignal){
  const deadline=Date.now()+20*60_000;
  let boundaryBase=0;
  for(const snapshotId of snapshotIds){
    signal?.throwIfAborted();
    boundaryBase=(await db.query<{maximum:number}>(`WITH inserted AS (
      INSERT INTO rockdev.icnf_overlay_parts(release_id,kind,zoom_band,part,geometry)
      SELECT $1,'boundary',16,$3::int+row_number() OVER()::int,g FROM rockdev.scanning_source_features f
      CROSS JOIN LATERAL ST_Subdivide(ST_Transform(CASE
        WHEN ST_YMin(f.geometry)>=-85 AND ST_YMax(f.geometry)<=85 THEN ST_Boundary(f.geometry)
        ELSE ST_Intersection(ST_Boundary(f.geometry),ST_MakeEnvelope(-180,-85,180,85,4326)) END,3857),256) p(g)
      WHERE f.snapshot_id=$2 AND ST_Dimension(f.geometry)=2 AND NOT ST_IsEmpty(g) RETURNING part)
      SELECT coalesce(max(part),$3)::int maximum FROM inserted`,[id,snapshotId,boundaryBase])).rows[0]!.maximum;
  }
  await db.query(`WITH points AS (SELECT ST_UnaryUnion(ST_Collect(ST_Transform(geometry,3857))) g
    FROM rockdev.scanning_source_features WHERE snapshot_id=ANY($2::uuid[]) AND ST_Dimension(geometry)=0 AND CASE WHEN ST_Dimension(geometry)=0 THEN ST_Y(geometry) BETWEEN -85 AND 85 ELSE false END)
    INSERT INTO rockdev.icnf_overlay_parts(release_id,kind,zoom_band,part,geometry)
    SELECT $1,'point',band,row_number() OVER(PARTITION BY band)::int,p.geom FROM points CROSS JOIN LATERAL ST_Dump(g) p
    CROSS JOIN (VALUES(5),(8),(11),(16)) b(band)`,[id,snapshotIds]);
  type Cell={west:number;south:number;east:number;north:number;depth:number};
  const cells=(await db.query<Cell>(`WITH extent AS (SELECT ST_SetSRID(ST_Extent(geometry)::geometry,3857) g
    FROM rockdev.overlay_feature_parts WHERE snapshot_id=ANY($1::uuid[]) AND ST_Dimension(geometry)=2)
    SELECT ST_XMin(cell.geom) west,ST_YMin(cell.geom) south,ST_XMax(cell.geom) east,ST_YMax(cell.geom) north,0 depth
    FROM extent CROSS JOIN LATERAL ST_SquareGrid(50000,extent.g) cell
    WHERE EXISTS(SELECT 1 FROM rockdev.overlay_feature_parts p WHERE p.snapshot_id=ANY($1::uuid[])
      AND p.geometry&&cell.geom AND ST_Intersects(p.geometry,cell.geom)) LIMIT 8193`,[snapshotIds])).rows;
  if(cells.length>8192)throw Error('ICNF extent exceeds its bounded build grid');
  const offsets=[...[5,8,11,16].map(band=>({kind:'fill',band,base:0})),...[5,8,11].map(band=>({kind:'boundary',band,base:0}))];
  let visited=0;
  while(cells.length){
    signal?.throwIfAborted();if(++visited>32768||Date.now()>deadline)throw Error('ICNF build exceeded its bounded work budget');
    const cell=cells.pop()!,bounds=[cell.west,cell.south,cell.east,cell.north];
    const vertices=(await db.query<{n:number}>(`WITH box AS(SELECT ST_MakeEnvelope($3,$4,$5,$6,3857) g),input AS (
      SELECT ST_NPoints(ST_Intersection(p.geometry,box.g)) n FROM rockdev.overlay_feature_parts p,box
      WHERE p.snapshot_id=ANY($2::uuid[]) AND ST_Dimension(p.geometry)=2 AND p.geometry&&box.g
      UNION ALL SELECT ST_NPoints(ST_Intersection(p.geometry,box.g)) FROM rockdev.icnf_overlay_parts p,box
      WHERE p.release_id=$1 AND p.kind='boundary' AND p.zoom_band=16 AND p.geometry&&box.g)
      SELECT coalesce(sum(n),0)::int n FROM input`,[id,snapshotIds,...bounds])).rows[0]!.n;
    if(!vertices)continue;
    if(vertices>50_000){
      if(cell.depth>=10)throw Error('ICNF geometry remains too dense for a safe build cell');
      const x=(cell.west+cell.east)/2,y=(cell.south+cell.north)/2,depth=cell.depth+1;
      for(const [west,east] of [[cell.west,x],[x,cell.east]])for(const [south,north] of [[cell.south,y],[y,cell.north]])cells.push({west:west!,east:east!,south:south!,north:north!,depth});
      continue;
    }
    const counts=(await db.query<{kind:string;band:number;maximum:number}>(`WITH box AS MATERIALIZED(SELECT ST_MakeEnvelope($3,$4,$5,$6,3857) g),
      fill AS MATERIALIZED(SELECT ST_UnaryUnion(ST_Collect(ST_CollectionExtract(ST_Intersection(p.geometry,box.g),3))) g FROM rockdev.overlay_feature_parts p,box
        WHERE p.snapshot_id=ANY($2::uuid[]) AND ST_Dimension(p.geometry)=2 AND p.geometry&&box.g),
      boundary AS MATERIALIZED(SELECT ST_Collect(ST_Intersection(p.geometry,box.g)) g FROM rockdev.icnf_overlay_parts p,box
        WHERE p.release_id=$1 AND p.kind='boundary' AND p.zoom_band=16 AND p.geometry&&box.g),
      bands AS(SELECT band,40075016.686/power(2,band)/4096 tolerance FROM(VALUES(5),(8),(11)) b(band)),
      faces AS(SELECT 1 face,fill.g FROM fill UNION ALL SELECT 2,ST_Difference(box.g,fill.g) FROM box,fill),
      simplified AS(SELECT band,face,ST_CoverageSimplify(g,tolerance,false) OVER(PARTITION BY band) g
        FROM faces CROSS JOIN bands WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)),
      shapes AS(SELECT 'fill' kind,16 band,g FROM fill
        UNION ALL SELECT 'fill',band,g FROM simplified WHERE face=1
        UNION ALL SELECT 'boundary',band,ST_SimplifyPreserveTopology(ST_LineMerge(ST_UnaryUnion(ST_ReducePrecision(boundary.g,tolerance))),tolerance) FROM boundary CROSS JOIN bands),
      pieces AS(SELECT kind,band,p.g FROM shapes CROSS JOIN LATERAL ST_Subdivide(shapes.g,256) p(g) WHERE kind='fill' AND shapes.g IS NOT NULL AND NOT ST_IsEmpty(p.g)
        UNION ALL SELECT kind,band,g FROM shapes WHERE kind='boundary' AND g IS NOT NULL AND NOT ST_IsEmpty(g)),
      positions AS(SELECT * FROM jsonb_to_recordset($7::jsonb) v(kind text,band int,base int)),
      inserted AS(INSERT INTO rockdev.icnf_overlay_parts(release_id,kind,zoom_band,part,geometry)
        SELECT $1,pieces.kind,pieces.band,positions.base+(row_number() OVER(PARTITION BY pieces.kind,pieces.band))::int,pieces.g
        FROM pieces JOIN positions USING(kind,band) RETURNING kind,zoom_band,part)
      SELECT kind,zoom_band band,max(part)::int maximum FROM inserted GROUP BY kind,zoom_band`,[id,snapshotIds,...bounds,JSON.stringify(offsets)])).rows;
    for(const count of counts)offsets.find(v=>v.kind===count.kind&&v.band===count.band)!.base=count.maximum;
  }
}
export async function refreshIcnfComposite(pool:DatabasePool,signal?:AbortSignal){
  try{return await discoveryTransaction(pool,async db=>{
    await db.query("SET LOCAL statement_timeout='30s'");await db.query("SET LOCAL work_mem='8MB'");
    if(!(await db.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('icnf-composite',0)) locked")).rows[0]!.locked)return false;
    const manifest=await sources(db);if(!manifest.length)return false;
    const fingerprint=discoveryDigest({processingVersion:1,sources:manifest});
    const previous=(await db.query<{id:string}>('SELECT id FROM rockdev.icnf_overlay_releases WHERE fingerprint=$1',[fingerprint])).rows[0];
    const id=previous?.id??randomUUID();
    if(!previous){
      await db.query('INSERT INTO rockdev.icnf_overlay_releases(id,fingerprint,processing_version,sources) VALUES($1,$2,1,$3)',[id,fingerprint,JSON.stringify(manifest)]);
      await buildParts(db,id,manifest.map(s=>s.snapshotId),signal);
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
  const row=(await db.query<{tile:Buffer;count:number;vertices:number}>(`WITH box AS (SELECT ST_TileEnvelope($2,$3,$4) g,40075016.686/power(2,$2)/(CASE WHEN $2<12 THEN 1024 ELSE 4096 END) tolerance),
    candidates AS MATERIALIZED (SELECT kind,geometry FROM rockdev.icnf_overlay_parts,box
      WHERE release_id=$1 AND zoom_band=CASE WHEN $2<=5 THEN 5 WHEN $2<=8 THEN 8 WHEN $2<=11 THEN 11 ELSE 16 END
        AND geometry&&box.g LIMIT 30001),
    pieces AS MATERIALIZED (SELECT kind,CASE WHEN kind='fill'
      THEN ST_ReducePrecision(ST_Intersection(geometry,box.g),box.tolerance)
      WHEN kind='boundary' THEN ST_SimplifyPreserveTopology(ST_LineMerge(ST_UnaryUnion(ST_SnapToGrid(ST_Intersection(geometry,box.g),box.tolerance))),box.tolerance)
      ELSE ST_SnapToGrid(ST_Intersection(geometry,box.g),box.tolerance) END geometry FROM candidates,box
      WHERE (SELECT count(*) FROM candidates)<=30000),
    budget AS (SELECT coalesce(sum(ST_NPoints(geometry)),0)::int vertices FROM pieces),
    shapes AS (SELECT kind,ST_UnaryUnion(ST_Collect(geometry)) g FROM pieces,box
      WHERE (SELECT vertices FROM budget)<=CASE WHEN $2>=12 THEN 50000 ELSE 200000 END GROUP BY kind),
    drawable AS (SELECT kind,g FROM shapes WHERE kind<>'point' UNION ALL SELECT kind,(ST_Dump(g)).geom FROM shapes WHERE kind='point'),
    tile AS (SELECT kind,ST_AsMVTGeom(ST_SimplifyPreserveTopology(drawable.g,40075016.686/power(2,$2)/4096),box.g,4096,0,true) geom FROM drawable,box)
    SELECT coalesce((SELECT ST_AsMVT(tile,'objects',4096,'geom') FROM tile),'') tile,(SELECT count(*)::int FROM candidates) count,(SELECT vertices FROM budget) vertices`,[p.releaseId,p.z,p.x,p.y])).rows[0]!;
  if(row.count>30000||row.vertices>(p.z>=12?50_000:200_000)||row.tile.length>2*1024**2)discoveryFail('overlay_display_bound','Zoom in to see this ICNF extent');
  return row.tile;
}
