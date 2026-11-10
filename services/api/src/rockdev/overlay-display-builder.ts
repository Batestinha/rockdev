import {randomUUID} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {GeologyDataReleaseSchema,LnegUnitSchema,RockdevGeoJsonAreaSchema,OverlayLayerV2Schema,ROCK_TYPES_OVERLAY_ID,
  OVERLAY_DETAIL_LEVELS,classifyRockTypeUnit,type OverlayLayer,type OverlaySourceBinding} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction,type DiscoveryDatabase} from './discovery-support.js';
import {overlayCatalog} from './overlay-service.js';
import {landOverlayCatalog,landOverlayModel} from './land-overlay-service.js';
import {LandContextService,OWNERSHIP_SOURCE_VALUES} from './land-context-service.js';
import {icnfCatalog} from './icnf-overlay-service.js';
import {PublishedGeologyService} from './published-geology-service.js';
import {overlayDisplayTile,displaySourceHealth} from './overlay-display-service.js';
import {buildNaturalLandOverviews} from './land-display-generalization.js';

type Input={layer:OverlayLayer;bindings:OverlaySourceBinding[];composite?:string};
export const OVERLAY_DISPLAY_BUILD_LOCK='rockdev.overlay-display-build';
async function inputs(db:DiscoveryDatabase):Promise<Input[]>{
  const normal=await overlayCatalog(db),land=await landOverlayCatalog(db),model=await landOverlayModel(db),icnf=await icnfCatalog(db);
  const result:Input[]=normal.layers.filter(l=>l.snapshotId&&['READY','STALE'].includes(l.status)).map(layer=>({layer,
    bindings:[{kind:'SOURCE',sourceId:layer.id,snapshotId:layer.snapshotId!}]}));
  for(const layer of land){
    const local=model.local.get(layer.key==='land.classification'?'cos2025':'ifap-baldios2025');
    const bindings:OverlaySourceBinding[]=local?[{kind:'LAND',key:local.release.sourceKey,releaseId:local.release.id}]:[];
    if(layer.key==='land.ownership')for(const s of model.refloa){
      const source=normal.layers.find(l=>l.key===s.key);if(source)bindings.push({kind:'SOURCE',sourceId:source.id,snapshotId:s.id});
    }
    result.push({layer,bindings});
  }
  if(icnf.layer.snapshotId){
    const cos=model.local.get('cos2025');
    const mask=(await db.query(`SELECT m.land_release_id FROM rockdev.icnf_overlay_releases r JOIN rockdev.icnf_terrestrial_masks m ON m.id=r.terrestrial_mask_id WHERE r.id=$1`,[icnf.layer.snapshotId])).rows[0];
    if(cos&&mask)result.push({layer:icnf.layer,composite:icnf.layer.snapshotId,
      bindings:[...icnf.sources.map(s=>({kind:'SOURCE' as const,sourceId:s.sourceId,snapshotId:s.snapshotId})),{kind:'LAND',key:'cos2025',releaseId:mask.land_release_id}]});
  }
  const geo=(await db.query(`SELECT r.revision::text,r.manifest FROM rockdev.geology_data_activations a
    JOIN rockdev.geology_data_releases r ON r.id=a.release_id ORDER BY a.sequence DESC LIMIT 1`)).rows[0];
  if(geo){const release=GeologyDataReleaseSchema.parse(geo.manifest);
    result.push({bindings:[{kind:'GEOLOGY',releaseId:release.id,revision:geo.revision}],layer:{id:ROCK_TYPES_OVERLAY_ID,key:'geology.rock-types',title:'Rock types',
      group:'CUSTOM',color:'#c7a68b',snapshotId:release.id,status:'READY',failure:null,selectable:true,
      sourceUrl:'https://geoportal.lneg.pt/',metadataUrl:null,attribution:'LNEG · geological mapping · 1:50,000 / 1:200,000 / 1:1,000,000',
      license:'LNEG source attribution and reuse terms apply.',acquiredAt:release.observedAt,sourceDate:null,featureCount:release.unitCount,tiles:null}});
  }
  return result;
}
type Raw={geometry:unknown;category:string;types:string[];scale:number};
export const ICNF_DISPLAY_STAGE_SQL=`WITH batch AS MATERIALIZED(
  SELECT part,kind,geometry FROM rockdev.icnf_overlay_parts
  WHERE release_id=$1 AND zoom_band=16 AND kind=$2 AND part>$3::bigint ORDER BY part LIMIT 2048),
  inserted AS(INSERT INTO rockdev.overlay_display_build_input
    SELECT 'DEFAULT','{}',0,kind,geometry FROM batch RETURNING 1)
  SELECT (SELECT count(*)::int FROM inserted) count,max(part)::text last FROM batch`;
/** Copy the immutable composite through its release/band/kind/part index.
 * National composites exceed the short per-statement budget as one INSERT. */
export async function stageIcnfDisplayParts(db:DiscoveryDatabase,sourceReleaseId:string,signal?:AbortSignal){
  let copied=0;const deadline=Date.now()+30*60_000;
  for(const kind of ['fill','boundary','point']){
    let cursor='-2147483649';
    while(true){
      signal?.throwIfAborted();if(Date.now()>deadline)throw Error('ICNF display staging exceeds bounded work budget');
      const batch=(await db.query<{count:number;last:string|null}>(ICNF_DISPLAY_STAGE_SQL,[sourceReleaseId,kind,cursor])).rows[0]!;
      if(!batch.count)break;
      if(!batch.last||BigInt(batch.last)<=BigInt(cursor))throw Error('ICNF display staging cursor did not advance');
      cursor=batch.last;copied+=batch.count;
    }
    console.log(JSON.stringify({event:'overlay-display-staged',sourceReleaseId,kind,copied}));
  }
  return copied;
}
async function stage(db:DiscoveryDatabase,id:string,input:Input,land:LandContextService,geology:PublishedGeologyService,signal?:AbortSignal){
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  const insert=async(batch:Raw[])=>{
    signal?.throwIfAborted();if(!batch.length)return;
    await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT category,types,scale,'fill',g FROM jsonb_to_recordset($1::jsonb)
      r(geometry jsonb,category text,types text[],scale int) CROSS JOIN LATERAL
      ST_Subdivide(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(geometry),4326),3857),256) p(g) WHERE NOT ST_IsEmpty(g)`,[JSON.stringify(batch)]);
  };
  if(input.composite){
    await stageIcnfDisplayParts(db,input.composite,signal);
  }else for(const binding of input.bindings){
    signal?.throwIfAborted();
    if(binding.kind==='GEOLOGY'){
      await geology.read(async snapshot=>{
        let batch:Raw[]=[],size=0;
        for(const row of snapshot.db.prepare('SELECT packet FROM units ORDER BY id').iterate()){
          const bytes=gunzipSync(row.packet as Uint8Array,{maxOutputLength:8*1024**2}),f=JSON.parse(bytes.toString('utf8'));
          const unit=LnegUnitSchema.parse(f.unit),geometry=RockdevGeoJsonAreaSchema.parse(f.geometry),types=classifyRockTypeUnit(unit).sort();
          batch.push({geometry,category:types.join(','),types,scale:unit.scale});size+=bytes.length;
          if(size>=2*1024**2||batch.length>=256){await insert(batch);batch=[];size=0;}
        }
        await insert(batch);
      },binding.revision);
    }else if(binding.kind==='LAND'){
      const row=(await db.query('SELECT manifest FROM rockdev.land_data_releases WHERE id=$1',[binding.releaseId])).rows[0];
      const {LandVectorReleaseSchema}=await import('@topomare/rockdev-contracts');const snapshot=await land.snapshot(LandVectorReleaseSchema.parse(row.manifest));
      try{let batch:Raw[]=[],size=0;
        for(const row of snapshot.db.prepare('SELECT p.geometry,f.properties FROM parts p JOIN features f ON f.feature_id=p.feature_id ORDER BY p.id').iterate()){
          const bytes=gunzipSync(row.geometry as Uint8Array,{maxOutputLength:1024**2}),properties=JSON.parse(String(row.properties));
          const code=String(properties.cos25v1_n1_c??'UNKNOWN'),category=binding.key==='ifap-baldios2025'?'COMMUNAL':/^[1-9]$/.test(code)?code:'UNKNOWN';
          batch.push({geometry:JSON.parse(bytes.toString('utf8')),category,types:[],scale:0});size+=bytes.length;
          if(size>=2*1024**2||batch.length>=256){await insert(batch);batch=[];size=0;}
        }await insert(batch);
      }finally{snapshot.close();}
    }else{
      const ownership=input.layer.key==='land.ownership';
      await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT CASE WHEN $2 THEN coalesce(m.value,'UNKNOWN') ELSE 'DEFAULT' END,'{}',0,
        CASE ST_Dimension(p.geometry) WHEN 0 THEN 'point' WHEN 1 THEN 'line' ELSE 'fill' END,p.geometry
        FROM rockdev.overlay_feature_parts p JOIN rockdev.scanning_source_features f ON f.snapshot_id=p.snapshot_id AND f.feature_key=p.feature_key
        LEFT JOIN jsonb_each_text($3::jsonb) m ON m.key=regexp_replace(btrim(rockdev.overlay_search_text(coalesce(f.properties->>'PROPRIEDA',f.properties->>'FIRST_PROPRIEDA',''))),'[[:space:]]+',' ','g')
        WHERE p.snapshot_id=$1`,[binding.snapshotId,ownership,JSON.stringify(OWNERSHIP_SOURCE_VALUES)]);
      if(!ownership)await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT 'DEFAULT','{}',0,'boundary',g FROM rockdev.scanning_source_features f
        CROSS JOIN LATERAL ST_Subdivide(ST_Transform(ST_Boundary(f.geometry),3857),256) p(g)
        WHERE f.snapshot_id=$1 AND ST_Dimension(f.geometry)=2 AND NOT ST_IsEmpty(g)`,[binding.snapshotId]);
    }
  }

}

/** Form an edge-matched planar partition before simplification. Classify each
 * face against original coverage, then dissolve equal categories. No user
 * filter participates here: scale priority and conflicts are immutable facts. */
export const DISPLAY_CELL_SQL=`WITH box AS MATERIALIZED(SELECT ST_MakeEnvelope($2,$3,$4,$5,3857) g),
  raw AS MATERIALIZED(SELECT category,rock_type_ids,scale,ST_CollectionExtract(ST_Intersection(geometry,box.g),3) g
    FROM rockdev.overlay_display_build_input,box WHERE kind='fill' AND geometry&&box.g),
  linework AS(SELECT ST_UnaryUnion(ST_Collect(g)) g FROM(SELECT ST_Boundary(g) g FROM raw WHERE NOT ST_IsEmpty(g)
    UNION ALL SELECT ST_Boundary(g) FROM box) x),
  faces AS MATERIALIZED(SELECT row_number() OVER() id,p.geom g,ST_PointOnSurface(p.geom) point
    FROM linework CROSS JOIN LATERAL ST_Dump(ST_Polygonize(ARRAY[linework.g])) p),
  hits AS MATERIALIZED(SELECT f.id,r.*,min(scale) OVER(PARTITION BY f.id) preferred_scale FROM faces f JOIN raw r ON r.g&&f.point AND ST_Covers(r.g,f.point)),
  categories AS(SELECT id,min(category) category,count(DISTINCT category) categories,
    array_agg(DISTINCT category ORDER BY category) FILTER(WHERE category<>'UNKNOWN') known FROM hits GROUP BY id),
  rock_types AS(SELECT id,array_agg(DISTINCT type ORDER BY type) types FROM hits CROSS JOIN LATERAL unnest(rock_type_ids) type
    WHERE $6='geology.rock-types' AND scale=preferred_scale GROUP BY id),
  classified AS MATERIALIZED(SELECT f.id,f.g,CASE
      WHEN $6='geology.rock-types' THEN array_to_string(t.types,',')
      WHEN $6='land.ownership' THEN CASE WHEN cardinality(h.known)>1 THEN 'CONFLICTING' ELSE coalesce(h.known[1],h.category) END
      WHEN $6='land.classification' AND h.categories>1 THEN 'UNKNOWN' ELSE h.category END category,
      coalesce(t.types,'{}') rock_type_ids,coalesce(cardinality(t.types)>1,false) mixed
    FROM faces f LEFT JOIN categories h ON h.id=f.id LEFT JOIN rock_types t ON t.id=f.id),
  bands AS(SELECT band,40075016.686/power(2,band)/4096 tolerance FROM unnest($7::int[]) band),
  dissolved AS(SELECT category,rock_type_ids,mixed,ST_UnaryUnion(ST_Collect(g)) g FROM classified GROUP BY category,rock_type_ids,mixed),
  -- Round shared linework and polygonize it once per band. Reducing each
  -- category independently can assign collapsed holes to different shells,
  -- producing overlaps or a GEOS topology error even for valid input.
  simplified AS(SELECT band,tolerance,category,rock_type_ids,mixed,
    ST_SetSRID(ST_CoverageSimplify(g,tolerance,false) OVER(PARTITION BY band),3857) g
    FROM dissolved CROSS JOIN bands),
  snapped_edges AS(SELECT band,ST_UnaryUnion(ST_Collect(g)) g FROM(
    SELECT band,ST_SnapToGrid(ST_Boundary(g),tolerance*4) g FROM simplified
    UNION ALL SELECT band,ST_SnapToGrid(ST_Boundary(box.g),tolerance*4) FROM box CROSS JOIN bands) lines GROUP BY band),
  snapped_faces AS MATERIALIZED(SELECT row_number() OVER() id,band,p.geom g,ST_PointOnSurface(p.geom) point
    FROM snapped_edges CROSS JOIN LATERAL ST_Dump(ST_Polygonize(ARRAY[snapped_edges.g])) p),
  snapped_hits AS MATERIALIZED(SELECT DISTINCT ON(f.id) f.id,d.category,d.rock_type_ids,d.mixed
    FROM dissolved d CROSS JOIN LATERAL(SELECT id FROM snapped_faces f
      WHERE d.g&&f.point AND ST_Covers(d.g,f.point) OFFSET 0) f ORDER BY f.id,d.category NULLS FIRST),
  relabelled AS(SELECT f.band,CASE WHEN h.id IS NOT NULL THEN h.category ELSE fallback.category END category,
      coalesce(h.rock_type_ids,fallback.rock_type_ids,'{}') rock_type_ids,coalesce(h.mixed,fallback.mixed,false) mixed,f.g
    FROM snapped_faces f LEFT JOIN snapped_hits h USING(id)
    LEFT JOIN LATERAL(SELECT d.category,d.rock_type_ids,d.mixed FROM dissolved d
      WHERE h.id IS NULL AND d.g&&f.g AND ST_Intersects(d.g,f.g)
      ORDER BY ST_Area(ST_Intersection(d.g,f.g)) DESC,d.category NULLS FIRST LIMIT 1) fallback ON true),
  grouped AS MATERIALIZED(SELECT band,category,rock_type_ids,mixed,ST_UnaryUnion(ST_Collect(ST_SetSRID(g,3857))) g FROM relabelled
    GROUP BY band,category,rock_type_ids,mixed),
  -- Validate the whole partition, including its unpainted background. Equal
  -- rounding grids do not by themselves guarantee that independent GEOS
  -- precision reductions retain a coverage: holes can collapse differently.
  coverage AS(SELECT band,sum(ST_Area(g)) area,ST_UnaryUnion(ST_Collect(g)) g FROM grouped GROUP BY band),
  checked AS(SELECT abs(c.area-ST_Area(c.g))<=greatest(0.0001,ST_Area(expected.g)*1e-10)
      AND ST_Area(ST_SymDifference(c.g,expected.g))<=greatest(0.0001,ST_Area(expected.g)*1e-10) valid
    FROM coverage c JOIN bands b USING(band) CROSS JOIN box
    CROSS JOIN LATERAL(SELECT ST_ReducePrecision(box.g,b.tolerance*4) g) expected),
  -- The composite's exact water-clipped boundaries contain millions of tiny
  -- fragments. Simplifying each fragment separately cannot generalize their
  -- endpoints. Node and merge the complete cell linework on each display grid.
  composite_lines AS MATERIALIZED(SELECT category,rock_type_ids,kind,ST_Intersection(geometry,box.g) g
    FROM rockdev.overlay_display_build_input,box WHERE $6='icnf.composite' AND kind<>'fill' AND geometry&&box.g),
  composite_networks AS(SELECT band,tolerance,category,rock_type_ids,kind,
    ST_UnaryUnion(ST_Collect(ST_SnapToGrid(g,tolerance*4))) g
    FROM composite_lines CROSS JOIN bands GROUP BY band,tolerance,category,rock_type_ids,kind),
  shapes AS(SELECT band,category,rock_type_ids,mixed,'fill' kind,g FROM grouped WHERE category IS NOT NULL
    UNION ALL SELECT band,category,rock_type_ids,false,kind,ST_SimplifyPreserveTopology(ST_Intersection(geometry,box.g),tolerance)
      FROM rockdev.overlay_display_build_input,box,bands WHERE $6<>'icnf.composite' AND kind<>'fill' AND geometry&&box.g
    UNION ALL SELECT band,category,rock_type_ids,false,kind,CASE WHEN kind='point' THEN g
      ELSE ST_SimplifyPreserveTopology(ST_LineMerge(ST_CollectionExtract(g,2)),tolerance) END FROM composite_networks),
  pieces AS(SELECT band,category,rock_type_ids,mixed,kind,p.g FROM shapes CROSS JOIN LATERAL ST_Subdivide(g,256) p(g)
    WHERE shapes.g IS NOT NULL AND NOT ST_IsEmpty(shapes.g))
  ,inserted AS(INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,rock_type_ids,mixed,kind,geometry)
    SELECT $1,band,category,rock_type_ids,mixed,kind,g FROM pieces WHERE NOT ST_IsEmpty(g) RETURNING 1)
  SELECT (SELECT count(*) FROM inserted)::int parts,coalesce(bool_and(valid),true) coverage_valid FROM checked`;
export const DISPLAY_GRID_SQL=`WITH extent AS(SELECT ST_SetSRID(ST_Extent(geometry)::geometry,3857) g FROM rockdev.overlay_display_build_input)
    SELECT ST_XMin(c.geom) west,ST_YMin(c.geom) south,ST_XMax(c.geom) east,ST_YMax(c.geom) north,0 depth
    FROM extent CROSS JOIN LATERAL ST_SquareGrid(50000,g) c
    WHERE EXISTS(SELECT 1 FROM rockdev.overlay_display_build_input p WHERE p.geometry&&c.geom) LIMIT 8193`;
export type OverlayDisplayCell={west:number;south:number;east:number;north:number;depth:number};
class DisplayCoverageError extends Error{}
function canRefineCell(error:unknown){
  if(error instanceof DisplayCoverageError)return true;
  const failure=error as {code?:string;message?:string};
  return failure?.code==='57014'||failure?.code==='XX000'&&Boolean(failure.message?.includes('GEOS')&&/TopologyException|Topology error/.test(failure.message));
}
/** A failed cell never discards earlier cells or publishes partial geometry.
 * Refine only bounded geometry failures; unrelated database failures abort. */
export async function deriveOverlayDisplayCells(db:DiscoveryDatabase,id:string,key:string,cells:OverlayDisplayCell[],signal?:AbortSignal,levels:readonly number[]=OVERLAY_DETAIL_LEVELS){
  let visited=0;const deadline=Date.now()+6*60*60_000;
  while(cells.length){
    signal?.throwIfAborted();if(++visited>32768||Date.now()>deadline)throw Error('Display derivation exceeds bounded work budget');
    const cell=cells.pop()!,bounds=[cell.west,cell.south,cell.east,cell.north];
    const subdivide=()=>{
      if(cell.depth>=10)throw Error('Display geometry remains unsafe at the maximum cell depth');
      const x=(cell.west+cell.east)/2,y=(cell.south+cell.north)/2,depth=cell.depth+1;
      for(const [west,east] of [[cell.west,x],[x,cell.east]])for(const [south,north] of [[cell.south,y],[y,cell.north]])cells.push({west:west!,east:east!,south:south!,north:north!,depth});
    };
    if(visited===1||visited%64===0)console.log(JSON.stringify({event:'overlay-display-progress',key,releaseId:id,visited,pending:cells.length}));
    await db.query('SAVEPOINT overlay_display_cell');
    try{
      const vertices=(await db.query<{n:number}>(`WITH box AS(SELECT ST_MakeEnvelope($1,$2,$3,$4,3857) g)
        SELECT coalesce(sum(ST_NPoints(ST_Intersection(geometry,box.g))),0)::int n FROM rockdev.overlay_display_build_input,box WHERE geometry&&box.g`,bounds)).rows[0]!.n;
      if(vertices>30000){await db.query('RELEASE SAVEPOINT overlay_display_cell');subdivide();continue;}
      if(vertices){
        const result=await db.query<{coverage_valid:boolean}>(DISPLAY_CELL_SQL,[id,...bounds,key,levels]);
        if(!result.rows[0]?.coverage_valid)throw new DisplayCoverageError('Precision reduction changed coverage or introduced overlaps');
      }
      await db.query('RELEASE SAVEPOINT overlay_display_cell');
    }catch(error){
      if(!canRefineCell(error))throw error;
      await db.query('ROLLBACK TO SAVEPOINT overlay_display_cell');
      await db.query('RELEASE SAVEPOINT overlay_display_cell');
      signal?.throwIfAborted();
      console.log(JSON.stringify({event:'overlay-display-refine',key,releaseId:id,bounds,depth:cell.depth,
        reason:error instanceof Error?error.message.slice(0,300):'Geometry operation failed'}));
      subdivide();
    }
  }
}
/** National derivations can contain millions of parts. Validate every part
 * using the release/band/part index; an unbounded ST_IsValid scan can exceed
 * the per-statement deadline after all the geometry has already been built. */
export const DISPLAY_VALIDATION_SQL=`WITH batch AS MATERIALIZED(
  SELECT part,geometry FROM rockdev.overlay_display_parts
  WHERE release_id=$1 AND zoom_band=$2 AND part>$3::bigint ORDER BY part LIMIT 4096)
  SELECT count(*)::int count,max(part)::text last,
    coalesce(bool_and(ST_IsValid(geometry) AND NOT ST_IsEmpty(geometry)),true) valid FROM batch`;
export async function validateOverlayDisplayGeometry(db:DiscoveryDatabase,id:string,signal?:AbortSignal){
  let checked=0;const deadline=Date.now()+30*60_000;
  for(const band of OVERLAY_DETAIL_LEVELS){
    let cursor='0';
    while(true){
      signal?.throwIfAborted();if(Date.now()>deadline)throw Error('Display validation exceeds bounded work budget');
      const batch=(await db.query<{count:number;last:string|null;valid:boolean}>(DISPLAY_VALIDATION_SQL,[id,band,cursor])).rows[0]!;
      if(!batch.valid)throw Error('Display derivation contains invalid or empty geometry');
      if(!batch.count)break;
      if(!batch.last||BigInt(batch.last)<=BigInt(cursor))throw Error('Display validation cursor did not advance');
      cursor=batch.last;checked+=batch.count;
    }
    console.log(JSON.stringify({event:'overlay-display-validated',releaseId:id,band,checked}));
  }
  return checked;
}
async function build(db:DiscoveryDatabase,id:string,key:string,signal?:AbortSignal,seeded=false){
  const hasInput=seeded||Boolean((await db.query('SELECT 1 FROM rockdev.overlay_display_build_input LIMIT 1')).rowCount);
  if(!seeded){
    await db.query('SELECT rockdev.analyze_overlay_display(true)');
    const cells=(await db.query<OverlayDisplayCell>(DISPLAY_GRID_SQL)).rows;
    if(cells.length>8192)throw Error('Display extent exceeds bounded build grid');
    await deriveOverlayDisplayCells(db,id,key,cells,signal,key==='land.classification'?[11,14,18]:OVERLAY_DETAIL_LEVELS);
  }
  if(key==='land.classification')await buildNaturalLandOverviews(db,id,signal);
  // A complete world overview is the guaranteed fallback. Never activate a
  // release that can only answer by truncating or asking the viewer to zoom in.
  await db.query('SELECT rockdev.analyze_overlay_display(false)');
  const overview=await overlayDisplayTile(db,{sourceId:'00000000-0000-5000-8000-000000000001',releaseId:id,z:0,x:0,y:0},{budget:100000},false);
  if(!overview.bytes.length&&['land.classification','land.ownership','geology.rock-types'].includes(key)&&
    hasInput)throw Error('National display overview lost all source coverage');
  if(!(await db.query('SELECT 1 FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18 LIMIT 1',[id])).rowCount&&
    hasInput)throw Error('Detailed display lost all source coverage');
  await validateOverlayDisplayGeometry(db,id,signal);
}
/** Show this release for the layer. Every refresh pass (once a minute) finds most layers already showing it; an upsert
 * of the same values still locked and rewrote the row (11-10: every layer, every minute), so an unchanged activation is
 * left as it is. attempted_at is when the activation last changed. */
export async function activateOverlayDisplay(db:Pick<DiscoveryDatabase,'query'>,layerId:string,releaseId:string){
  await db.query(`INSERT INTO rockdev.overlay_display_activation(layer_id,release_id,failure,attempted_at)
    SELECT $1,$2,NULL,clock_timestamp() WHERE NOT EXISTS(SELECT 1 FROM rockdev.overlay_display_activation
      WHERE layer_id=$1 AND release_id=$2 AND failure IS NULL)
    ON CONFLICT(layer_id) DO UPDATE SET release_id=excluded.release_id,failure=NULL,attempted_at=excluded.attempted_at`,[layerId,releaseId]);
}
/** Reuse a qualified fine coverage only when its complete immutable source
 * bindings agree. This avoids rereading/reindexing the national SQLite source
 * when correcting display generalization; future source editions still stage
 * and classify their own geometry through the usual acquisition boundary. */
export async function seedClassificationDetail(db:DiscoveryDatabase,id:string,input:{layer:Pick<OverlayLayer,'id'>;bindings:OverlaySourceBinding[]},signal?:AbortSignal){
  const previous=(await db.query<{id:string}>(`SELECT r.id FROM rockdev.overlay_display_activation a
    JOIN rockdev.overlay_display_releases r ON r.id=a.release_id WHERE a.layer_id=$1 AND r.source_bindings=$2::jsonb
    AND NOT EXISTS(SELECT 1 FROM unnest(ARRAY[11,14,18]) band WHERE NOT EXISTS(
      SELECT 1 FROM rockdev.overlay_display_parts p WHERE p.release_id=r.id AND p.zoom_band=band))`,
    [input.layer.id,JSON.stringify(input.bindings)])).rows[0];
  if(!previous)return false;
  for(const band of [11,14,18]){
    let cursor='0';
    while(true){
      signal?.throwIfAborted();
      const result=(await db.query<{last:string|null;count:number}>(`WITH batch AS MATERIALIZED(
        SELECT part,category,rock_type_ids,mixed,kind,geometry FROM rockdev.overlay_display_parts
        WHERE release_id=$1 AND zoom_band=$2 AND part>$3::bigint ORDER BY part LIMIT 4096),
        inserted AS(INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,rock_type_ids,mixed,kind,geometry)
          SELECT $4,$2,category,rock_type_ids,mixed,kind,geometry FROM batch RETURNING 1)
        SELECT max(part)::text last,(SELECT count(*)::int FROM inserted) count FROM batch`,[previous.id,band,cursor,id])).rows[0]!;
      if(!result.count)break;
      if(!result.last||BigInt(result.last)<=BigInt(cursor))throw Error('Fine display seed cursor did not advance');
      cursor=result.last;
    }
    console.log(JSON.stringify({event:'land-display-detail-reused',releaseId:id,sourceDisplayReleaseId:previous.id,band}));
  }
  return true;
}

export async function refreshOverlayDisplays(pool:DatabasePool,signal?:AbortSignal,options:{activate?:boolean;layerKeys?:readonly string[]}={}){
  const lock=await pool.connect();let locked=false;const releases:{layerId:string;releaseId:string}[]=[];
  const land=new LandContextService(pool),geology=new PublishedGeologyService(pool);
  try{
    // Display derivation reads pinned immutable releases. Serialize display
    // builders independently of network acquisition; publication permission and
    // source freshness are checked against those bindings before activation.
    locked=(await lock.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) locked',[OVERLAY_DISPLAY_BUILD_LOCK])).rows[0]?.locked===true;
    if(!locked)return releases;
    const available=await inputs(pool);
    if(options.layerKeys?.some(key=>!available.some(input=>input.layer.key===key)))throw Error('Requested display layer is unavailable');
    for(const input of available.filter(input=>!options.layerKeys||options.layerKeys.includes(input.layer.key))){
      signal?.throwIfAborted();const fingerprint=discoveryDigest({processingVersion:1,
        ...(input.layer.key==='land.classification'?{precisionMethod:'area-merged-coverage-v1',minimumRegionTileUnits:4,protectedCellBoundaries:true}:
          {precisionMethod:'shared-linework-v1',precisionTileUnits:4}),
        ...(input.composite?{linearPrecisionMethod:'merged-grid-v1'}:{}),key:input.layer.key,snapshot:input.layer.snapshotId,bindings:input.bindings});
      try{
        const id=await discoveryTransaction(pool,async db=>{
          await db.query("SET LOCAL statement_timeout='60s'");await db.query("SET LOCAL work_mem='8MB'");
          await db.query('SET LOCAL max_parallel_workers_per_gather=0');
          // Each bounded cell is short-lived. Recompiling this large SQL plan
          // for every cell costs more than executing its spatial operations.
          await db.query('SET LOCAL jit=off');
          const previous=(await db.query('SELECT id FROM rockdev.overlay_display_releases WHERE fingerprint=$1',[fingerprint])).rows[0];
          const id:string=previous?.id??randomUUID();
          if(!previous){
            const descriptor=OverlayLayerV2Schema.parse({...input.layer,displayReleaseId:id,sourceBindings:input.bindings,
              geologyRevision:input.bindings.find(b=>b.kind==='GEOLOGY')?.revision??null,
              tiles:`/v2/rockdev/overlays/${input.layer.id}/${id}/tiles/{z}/{x}/{y}.mvt`});
            await db.query('INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings) VALUES($1,$2,$3,1,$4,$5)',
              [id,input.layer.id,fingerprint,JSON.stringify(descriptor),JSON.stringify(input.bindings)]);
            console.log(JSON.stringify({event:'overlay-display-stage',key:input.layer.key,releaseId:id}));
            const seeded=input.layer.key==='land.classification'&&await seedClassificationDetail(db,id,input,signal);
            if(!seeded)await stage(db,id,input,land,geology,signal);
            console.log(JSON.stringify({event:'overlay-display-derive',key:input.layer.key,releaseId:id}));
            await build(db,id,input.layer.key,signal,seeded);
            // Removal of the complete, already bounded input is a bulk write.
            // It need not share the short geometry-cell statement deadline.
            await db.query("SET LOCAL statement_timeout='10min'");
            await db.query('DELETE FROM rockdev.overlay_display_build_input');
            await db.query("SET LOCAL statement_timeout='60s'");
          }
          if(!(await displaySourceHealth(db,input.bindings)).allowed)throw Error('Source was revoked during display preparation');
          signal?.throwIfAborted();
          if(options.activate!==false)await activateOverlayDisplay(db,input.layer.id,id);
          return id;
        });
        releases.push({layerId:input.layer.id,releaseId:id});
      }catch(error){
        if(options.activate!==false)await pool.query(`INSERT INTO rockdev.overlay_display_activation(layer_id,failure,attempted_at) VALUES($1,'Display refresh failed; previous complete release retained.',clock_timestamp())
          ON CONFLICT(layer_id) DO UPDATE SET failure=excluded.failure,attempted_at=excluded.attempted_at`,[input.layer.id]);
        throw error;
      }
    }
    return releases;
  }finally{
    geology.close();if(locked)await lock.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[OVERLAY_DISPLAY_BUILD_LOCK]);lock.release();
  }
}
