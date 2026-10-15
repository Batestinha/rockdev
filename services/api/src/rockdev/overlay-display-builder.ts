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
async function stage(db:DiscoveryDatabase,id:string,input:Input,land:LandContextService,geology:PublishedGeologyService,signal?:AbortSignal){
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  const insert=async(batch:Raw[])=>{
    signal?.throwIfAborted();if(!batch.length)return;
    await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT category,types,scale,'fill',g FROM jsonb_to_recordset($1::jsonb)
      r(geometry jsonb,category text,types text[],scale int) CROSS JOIN LATERAL
      ST_Subdivide(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(geometry),4326),3857),256) p(g) WHERE NOT ST_IsEmpty(g)`,[JSON.stringify(batch)]);
  };
  if(input.composite){
    await db.query(`INSERT INTO rockdev.overlay_display_build_input SELECT 'DEFAULT','{}',0,kind,geometry FROM rockdev.icnf_overlay_parts WHERE release_id=$1 AND zoom_band=16`,[input.composite]);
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
      const {LandReleaseSchema}=await import('@topomare/rockdev-contracts');const snapshot=await land.snapshot(LandReleaseSchema.parse(row.manifest));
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
  -- Coverage simplification alone retains every tiny polygon. Snap shared
  -- edges to the same global quarter-screen-pixel grid so subpixel patches
  -- collapse consistently, including across independently built cells.
  simplified AS(SELECT band,category,rock_type_ids,mixed,
    ST_ReducePrecision(ST_CoverageSimplify(g,tolerance,false) OVER(PARTITION BY band),tolerance*4) g
    FROM dissolved CROSS JOIN bands),
  grouped AS(SELECT band,category,rock_type_ids,mixed,ST_UnaryUnion(ST_Collect(ST_SetSRID(g,3857))) g FROM simplified
    WHERE category IS NOT NULL GROUP BY band,category,rock_type_ids,mixed),
  shapes AS(SELECT band,category,rock_type_ids,mixed,'fill' kind,g FROM grouped
    UNION ALL SELECT band,category,rock_type_ids,false,kind,ST_SimplifyPreserveTopology(ST_Intersection(geometry,box.g),tolerance)
      FROM rockdev.overlay_display_build_input,box,bands WHERE kind<>'fill' AND geometry&&box.g),
  pieces AS(SELECT band,category,rock_type_ids,mixed,kind,p.g FROM shapes CROSS JOIN LATERAL ST_Subdivide(g,256) p(g)
    WHERE shapes.g IS NOT NULL AND NOT ST_IsEmpty(shapes.g))
  INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,rock_type_ids,mixed,kind,geometry)
    SELECT $1,band,category,rock_type_ids,mixed,kind,g FROM pieces WHERE NOT ST_IsEmpty(g)`;
export const DISPLAY_GRID_SQL=`WITH extent AS(SELECT ST_SetSRID(ST_Extent(geometry)::geometry,3857) g FROM rockdev.overlay_display_build_input)
    SELECT ST_XMin(c.geom) west,ST_YMin(c.geom) south,ST_XMax(c.geom) east,ST_YMax(c.geom) north,0 depth
    FROM extent CROSS JOIN LATERAL ST_SquareGrid(50000,g) c
    WHERE EXISTS(SELECT 1 FROM rockdev.overlay_display_build_input p WHERE p.geometry&&c.geom) LIMIT 8193`;
async function build(db:DiscoveryDatabase,id:string,key:string,signal?:AbortSignal){
  type Cell={west:number;south:number;east:number;north:number;depth:number};
  await db.query('SELECT rockdev.analyze_overlay_display(true)');
  const cells=(await db.query<Cell>(DISPLAY_GRID_SQL)).rows;
  if(cells.length>8192)throw Error('Display extent exceeds bounded build grid');
  let visited=0;const deadline=Date.now()+6*60*60_000;
  while(cells.length){
    signal?.throwIfAborted();if(++visited>32768||Date.now()>deadline)throw Error('Display derivation exceeds bounded work budget');
    const cell=cells.pop()!,bounds=[cell.west,cell.south,cell.east,cell.north];
    const vertices=(await db.query<{n:number}>(`WITH box AS(SELECT ST_MakeEnvelope($1,$2,$3,$4,3857) g)
      SELECT coalesce(sum(ST_NPoints(ST_Intersection(geometry,box.g))),0)::int n FROM rockdev.overlay_display_build_input,box WHERE geometry&&box.g`,bounds)).rows[0]!.n;
    if(vertices>30000){
      if(cell.depth>=10)throw Error('Display geometry remains too dense for a safe cell');
      const x=(cell.west+cell.east)/2,y=(cell.south+cell.north)/2,depth=cell.depth+1;
      for(const [west,east] of [[cell.west,x],[x,cell.east]])for(const [south,north] of [[cell.south,y],[y,cell.north]])cells.push({west:west!,east:east!,south:south!,north:north!,depth});
      continue;
    }
    if(vertices)await db.query(DISPLAY_CELL_SQL,[id,...bounds,key,OVERLAY_DETAIL_LEVELS]);
    if(visited%64===0)console.log(JSON.stringify({event:'overlay-display-progress',key,releaseId:id,visited,pending:cells.length}));
  }
  // A complete world overview is the guaranteed fallback. Never activate a
  // release that can only answer by truncating or asking the viewer to zoom in.
  await db.query('SELECT rockdev.analyze_overlay_display(false)');
  const overview=await overlayDisplayTile(db,{sourceId:'00000000-0000-5000-8000-000000000001',releaseId:id,z:0,x:0,y:0},{budget:100000},false);
  if(!overview.bytes.length&&['land.classification','land.ownership','geology.rock-types'].includes(key)&&
    (await db.query('SELECT 1 FROM rockdev.overlay_display_build_input LIMIT 1')).rowCount)throw Error('National display overview lost all source coverage');
  if(!(await db.query('SELECT 1 FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=18 LIMIT 1',[id])).rowCount&&
    (await db.query('SELECT 1 FROM rockdev.overlay_display_build_input LIMIT 1')).rowCount)throw Error('Detailed display lost all source coverage');
  if((await db.query('SELECT 1 FROM rockdev.overlay_display_parts WHERE release_id=$1 AND (NOT ST_IsValid(geometry) OR ST_IsEmpty(geometry)) LIMIT 1',[id])).rowCount)
    throw Error('Display derivation contains invalid geometry');
}
export async function refreshOverlayDisplays(pool:DatabasePool,signal?:AbortSignal,options:{activate?:boolean}={}){
  const lock=await pool.connect();let locked=false;const releases:{layerId:string;releaseId:string}[]=[];
  const land=new LandContextService(pool),geology=new PublishedGeologyService(pool);
  try{
    // Display derivation reads pinned immutable releases. Serialize display
    // builders independently of network acquisition; publication permission and
    // source freshness are checked against those bindings before activation.
    locked=(await lock.query('SELECT pg_try_advisory_lock(hashtextextended($1,0)) locked',[OVERLAY_DISPLAY_BUILD_LOCK])).rows[0]?.locked===true;
    if(!locked)return releases;
    for(const input of await inputs(pool)){
      signal?.throwIfAborted();const fingerprint=discoveryDigest({processingVersion:1,precisionTileUnits:4,key:input.layer.key,snapshot:input.layer.snapshotId,bindings:input.bindings});
      try{
        const id=await discoveryTransaction(pool,async db=>{
          await db.query("SET LOCAL statement_timeout='60s'");await db.query("SET LOCAL work_mem='8MB'");
          await db.query('SET LOCAL max_parallel_workers_per_gather=0');
          const previous=(await db.query('SELECT id FROM rockdev.overlay_display_releases WHERE fingerprint=$1',[fingerprint])).rows[0];
          const id:string=previous?.id??randomUUID();
          if(!previous){
            const descriptor=OverlayLayerV2Schema.parse({...input.layer,displayReleaseId:id,sourceBindings:input.bindings,
              geologyRevision:input.bindings.find(b=>b.kind==='GEOLOGY')?.revision??null,
              tiles:`/v2/rockdev/overlays/${input.layer.id}/${id}/tiles/{z}/{x}/{y}.mvt`});
            await db.query('INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings) VALUES($1,$2,$3,1,$4,$5)',
              [id,input.layer.id,fingerprint,JSON.stringify(descriptor),JSON.stringify(input.bindings)]);
            console.log(JSON.stringify({event:'overlay-display-stage',key:input.layer.key,releaseId:id}));
            await stage(db,id,input,land,geology,signal);
            console.log(JSON.stringify({event:'overlay-display-derive',key:input.layer.key,releaseId:id}));
            await build(db,id,input.layer.key,signal);
            await db.query('DELETE FROM rockdev.overlay_display_build_input');
          }
          if(!(await displaySourceHealth(db,input.bindings)).allowed)throw Error('Source was revoked during display preparation');
          signal?.throwIfAborted();
          if(options.activate!==false)await db.query(`INSERT INTO rockdev.overlay_display_activation(layer_id,release_id,failure,attempted_at) VALUES($1,$2,NULL,clock_timestamp())
            ON CONFLICT(layer_id) DO UPDATE SET release_id=excluded.release_id,failure=NULL,attempted_at=excluded.attempted_at`,[input.layer.id,id]);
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
