import type {DiscoveryDatabase} from './discovery-support.js';

type Polygon={type:'Polygon';coordinates:number[][][]};
export type LandDisplayFace={id:number;category:string|null;area:number;protected:boolean;geometry:Polygon};
type Node={parent:number;category:string|null;area:number;protected:boolean;revision:number;edges:Map<number,number>};
type QueueItem={id:number;area:number;revision:number};

/** Eliminate subscale regions along existing shared edges. Coordinates never
 * move here. The exterior/background and processing-cell boundary are protected,
 * so independently processed cells retain identical classifications at seams. */
export function generalizeLandFaces(faces:readonly LandDisplayFace[],minimumArea:number):{id:number;category:string|null}[]{
  if(!Number.isFinite(minimumArea)||minimumArea<0||faces.length>100000)throw Error('Invalid land generalization bound');
  const nodes:Node[]=faces.map((f,id)=>({parent:id,category:f.category,area:f.area,protected:f.protected,
    revision:0,edges:new Map()}));
  const edgeOwners=new Map<string,{id:number;length:number}>();
  let vertices=0;
  for(let id=0;id<faces.length;id++){
    const face=faces[id]!;
    if(!Number.isFinite(face.area)||face.area<=0||face.geometry.type!=='Polygon')throw Error('Invalid land partition face');
    for(const ring of face.geometry.coordinates){
      if((vertices+=ring.length)>500000)throw Error('Land partition exceeds coordinate bound');
      for(let i=1;i<ring.length;i++){
        const a=ring[i-1]!,b=ring[i]!;
        if(a.length!==2||b.length!==2||![...a,...b].every(Number.isFinite))throw Error('Invalid land partition coordinate');
        const from=a.join(','),to=b.join(',');if(from===to)continue;
        const key=from<to?from+';'+to:to+';'+from,length=Math.hypot(b[0]!-a[0]!,b[1]!-a[1]!);
        const other=edgeOwners.get(key);
        if(!other){edgeOwners.set(key,{id,length});continue;}
        if(other.id<0||other.id===id)throw Error('Land partition has a non-manifold edge');
        nodes[id]!.edges.set(other.id,(nodes[id]!.edges.get(other.id)??0)+length);
        nodes[other.id]!.edges.set(id,(nodes[other.id]!.edges.get(id)??0)+length);
        other.id=-1;
      }
    }
  }
  edgeOwners.clear();
  const root=(id:number):number=>{
    let at=id;while(nodes[at]!.parent!==at)at=nodes[at]!.parent;
    while(id!==at){const next=nodes[id]!.parent;nodes[id]!.parent=at;id=next;}return at;
  };
  const merge=(from:number,to:number)=>{
    const a=nodes[from]!,b=nodes[to]!;
    a.parent=to;b.area+=a.area;b.protected||=a.protected;b.revision++;
    b.edges.delete(from);
    for(const [neighbor,length] of a.edges){
      if(neighbor===to)continue;
      nodes[neighbor]!.edges.delete(from);
      const total=(b.edges.get(neighbor)??0)+length;b.edges.set(neighbor,total);nodes[neighbor]!.edges.set(to,total);
    }
    a.edges.clear();
  };
  // Undo source subdivision and dissolve connected equal categories before
  // measuring regions. A small source fragment is not necessarily a small area.
  const equal:[number,number][]=[];
  for(let id=0;id<nodes.length;id++)for(const neighbor of nodes[id]!.edges.keys())
    if(id<neighbor&&nodes[id]!.category===nodes[neighbor]!.category)equal.push([id,neighbor]);
  for(const pair of equal){
    let [a,b]=pair.map(root) as [number,number];if(a===b)continue;
    if(nodes[a]!.area>nodes[b]!.area||nodes[a]!.area===nodes[b]!.area&&a<b)[a,b]=[b,a];merge(a,b);
  }
  const queue:QueueItem[]=[];
  const before=(a:QueueItem,b:QueueItem)=>a.area<b.area||a.area===b.area&&a.id<b.id;
  const eligible=(id:number)=>{const n=nodes[id]!;return n.parent===id&&!n.protected&&n.category!==null&&n.category!=='UNKNOWN'&&n.area<minimumArea;};
  const push=(id:number)=>{
    if(!eligible(id))return;
    const n=nodes[id]!,item={id,area:n.area,revision:n.revision};let at=queue.length;queue.push(item);
    while(at){const p=(at-1)>>1;if(!before(item,queue[p]!))break;queue[at]=queue[p]!;at=p;}queue[at]=item;
  };
  const pop=()=>{
    const first=queue[0]!,last=queue.pop()!;
    if(queue.length){let at=0;
      while(at*2+1<queue.length){let child=at*2+1;if(child+1<queue.length&&before(queue[child+1]!,queue[child]!))child++;
        if(!before(queue[child]!,last))break;queue[at]=queue[child]!;at=child;}queue[at]=last;
    }return first;
  };
  for(let id=0;id<nodes.length;id++)push(id);
  while(queue.length){
    const item=pop(),node=nodes[item.id]!;
    if(!eligible(item.id)||node.revision!==item.revision)continue;
    let target=-1,longest=-1;
    for(const [neighbor,length] of node.edges){
      const candidate=nodes[neighbor]!;if(candidate.category===null||candidate.category==='UNKNOWN')continue;
      if(length>longest||length===longest&&(target<0||candidate.area>nodes[target]!.area||candidate.area===nodes[target]!.area&&neighbor<target)){
        target=neighbor;longest=length;
      }
    }
    if(target<0)continue;
    merge(item.id,target);
    // The new label can connect to another region of the same class. Dissolve
    // those before the next area decision, just as for the original partition.
    for(const neighbor of [...nodes[target]!.edges.keys()])
      if(nodes[neighbor]!.category===nodes[target]!.category)merge(neighbor,target);
    push(target);
  }
  return faces.map((face,id)=>({id:face.id,category:nodes[root(id)]!.category}));
}

/** The fine immutable display is already a classified coverage. Node its
 * clipped linework once, and use the spatial index for face attribution. The
 * latter is essential for the national cell: a quadratic face/part join is not
 * bounded by the otherwise small geometry budget. */
export const LAND_PARTITION_SQL=`WITH box AS MATERIALIZED(SELECT ST_MakeEnvelope($3,$4,$5,$6,3857) g),
  raw AS MATERIALIZED(SELECT ST_CollectionExtract(ST_Intersection(geometry,box.g),3) g
    FROM rockdev.overlay_display_parts,box WHERE release_id=$1 AND zoom_band=$2 AND kind='fill' AND geometry&&box.g),
  linework AS(SELECT ST_UnaryUnion(ST_Collect(g)) g FROM(SELECT ST_Boundary(g) g FROM raw WHERE NOT ST_IsEmpty(g)
    UNION ALL SELECT ST_Boundary(g) FROM box) lines),
  faces AS MATERIALIZED(SELECT row_number() OVER()::int id,p.geom g,ST_PointOnSurface(p.geom) point
    FROM linework CROSS JOIN LATERAL ST_Dump(ST_Polygonize(ARRAY[linework.g])) p
    WHERE ST_Area(p.geom)>0)
  SELECT f.id,hit.category,ST_Area(f.g) area,ST_Intersects(f.g,ST_Boundary(box.g)) protected,ST_AsGeoJSON(f.g,15)::json geometry
    FROM faces f CROSS JOIN box LEFT JOIN LATERAL(SELECT category FROM rockdev.overlay_display_parts p
      WHERE p.release_id=$1 AND p.zoom_band=$2 AND p.kind='fill' AND p.geometry&&f.point AND ST_Covers(p.geometry,f.point)
      ORDER BY category LIMIT 1) hit ON true ORDER BY f.id`;

export const LAND_SIMPLIFY_SQL=`WITH faces AS(SELECT category,ST_SetSRID(ST_GeomFromGeoJSON(geometry),3857) g
    FROM jsonb_to_recordset($3::jsonb) f(category text,geometry jsonb)),
  dissolved AS(SELECT category,ST_UnaryUnion(ST_Collect(g)) g FROM faces GROUP BY category),
  simplified AS MATERIALIZED(SELECT category,ST_SetSRID(ST_CoverageSimplify(g,$4,false) OVER(),3857) g FROM dissolved),
  coverage AS(SELECT bool_and(ST_IsValid(g)) valid,sum(ST_Area(g)) area,ST_UnaryUnion(ST_Collect(g)) g FROM simplified),
  checked AS(SELECT c.valid AND abs(c.area-ST_Area(c.g))<=greatest(0.0001,ST_Area(box.g)*1e-10)
    AND ST_Area(ST_SymDifference(c.g,box.g))<=greatest(0.0001,ST_Area(box.g)*1e-10) valid
    FROM coverage c CROSS JOIN LATERAL(SELECT ST_MakeEnvelope($5,$6,$7,$8,3857) g) box),
  pieces AS MATERIALIZED(SELECT category,p.g FROM simplified CROSS JOIN LATERAL ST_Subdivide(g,256) p(g)
    WHERE category IS NOT NULL AND NOT ST_IsEmpty(p.g) AND (SELECT valid FROM checked)),
  inserted AS(INSERT INTO rockdev.overlay_display_parts(release_id,zoom_band,category,rock_type_ids,mixed,kind,geometry)
    SELECT $1,$2,category,'{}',false,'fill',g FROM pieces WHERE NOT $9::boolean RETURNING 1),
  staged AS(INSERT INTO rockdev.overlay_display_build_input(category,rock_type_ids,scale,kind,geometry)
    SELECT category,'{}',$2,'fill',g FROM pieces WHERE $9::boolean RETURNING 1)
  SELECT ((SELECT count(*) FROM inserted)+(SELECT count(*) FROM staged))::int parts,valid FROM checked`;

// Level 2 is an internal, transaction-scoped reduction between regional and
// national views. It keeps the final national operation bounded without either
// exposing processing cells or increasing the immutable public band inventory.
const landSource=(band:number)=>band===2?`(SELECT category,kind,geometry,scale zoom_band,
  current_setting('rockdev.display_build')::uuid release_id FROM rockdev.overlay_display_build_input WHERE scale=2)`:'rockdev.overlay_display_parts';

type Cell={west:number;south:number;east:number;north:number;depth:number};
export async function deriveNaturalLandBand(db:DiscoveryDatabase,id:string,inputBand:number,band:number,cells:Cell[],signal?:AbortSignal){
  const tolerance=40075016.686/2**band/4096,minimumArea=(tolerance*4)**2;
  let visited=0,parts=0;const deadline=Date.now()+2*60*60_000;
  while(cells.length){
    signal?.throwIfAborted();if(++visited>32768||Date.now()>deadline)throw Error('Land generalization exceeds bounded work budget');
    const cell=cells.pop()!,bounds=[cell.west,cell.south,cell.east,cell.north];
    const subdivide=()=>{
      if(band===0)throw Error('National land overview exceeds its geometry budget');
      if(cell.depth>=10)throw Error('Land coverage remains unsafe at maximum cell depth');
      const x=(cell.west+cell.east)/2,y=(cell.south+cell.north)/2;
      for(const [west,east] of [[cell.west,x],[x,cell.east]])for(const [south,north] of [[cell.south,y],[y,cell.north]])
        cells.push({west:west!,south:south!,east:east!,north:north!,depth:cell.depth+1});
    };
    if(visited===1||visited%32===0)console.log(JSON.stringify({event:'land-generalization-progress',releaseId:id,band,visited,pending:cells.length,parts}));
    await db.query('SAVEPOINT natural_land_cell');
    try{
      const count=(await db.query<{vertices:number}>(`WITH box AS NOT MATERIALIZED(SELECT ST_MakeEnvelope($3,$4,$5,$6,3857) g)
        SELECT coalesce(sum(ST_NPoints(ST_Intersection(geometry,box.g))),0)::int vertices
        FROM ${landSource(inputBand)} source,box WHERE release_id=$1 AND zoom_band=$2 AND kind='fill' AND geometry&&box.g`,[id,inputBand,...bounds])).rows[0]!.vertices;
      if(count>(band===0?400000:band===2?150000:30000)){await db.query('RELEASE SAVEPOINT natural_land_cell');subdivide();continue;}
      if(count){
        const faces=(await db.query<LandDisplayFace>(LAND_PARTITION_SQL.replaceAll('rockdev.overlay_display_parts',landSource(inputBand)),[id,inputBand,...bounds])).rows;
        const labels=generalizeLandFaces(faces,minimumArea);
        const payload=faces.map((face,index)=>({category:labels[index]!.category,geometry:face.geometry}));
        const result=(await db.query<{parts:number;valid:boolean}>(LAND_SIMPLIFY_SQL,[id,band,JSON.stringify(payload),tolerance,...bounds,band===2])).rows[0]!;
        if(!result.valid)throw Object.assign(Error('Land simplification changed coverage'),{refine:true});
        parts+=result.parts;
      }
      await db.query('RELEASE SAVEPOINT natural_land_cell');
    }catch(error){
      const failure=error as {code?:string;message?:string;refine?:boolean};
      if(!failure.refine&&failure.code!=='57014'&&!(failure.code==='XX000'&&/GEOS.*(?:TopologyException|Topology error)/.test(failure.message??'')))throw error;
      await db.query('ROLLBACK TO SAVEPOINT natural_land_cell');await db.query('RELEASE SAVEPOINT natural_land_cell');
      signal?.throwIfAborted();console.log(JSON.stringify({event:'land-generalization-refine',band,bounds,reason:failure.message}));subdivide();
    }
  }
  console.log(JSON.stringify({event:'land-generalization-complete',releaseId:id,band,visited,parts}));
}

export async function buildNaturalLandOverviews(db:DiscoveryDatabase,id:string,signal?:AbortSignal){
  await db.query("SELECT set_config('rockdev.display_build',$1,true)",[id]);
  // Fine classified geometry is immutable now; the original acquisition
  // staging is no longer needed. Reuse its scoped work area for level 2 only.
  await db.query("SET LOCAL statement_timeout='10min'");await db.query('DELETE FROM rockdev.overlay_display_build_input');
  // Copied fine bands are uncommitted, so autovacuum cannot refresh their
  // statistics. Without this the planner can scan an entire national band for
  // each cell instead of using the spatial index.
  await db.query('SELECT rockdev.analyze_overlay_display(false)');
  await db.query("SET LOCAL statement_timeout='60s'");
  const extent=(await db.query<{west:number;south:number;east:number;north:number}>(`SELECT floor(ST_XMin(g)/50000)*50000 west,
    floor(ST_YMin(g)/50000)*50000 south,(floor(ST_XMax(g)/50000)+1)*50000 east,(floor(ST_YMax(g)/50000)+1)*50000 north
    FROM(SELECT ST_Extent(geometry)::geometry g FROM rockdev.overlay_display_parts WHERE release_id=$1 AND zoom_band=11) extent`,[id])).rows[0]!;
  if(!Object.values(extent).every(v=>typeof v==='number'&&Number.isFinite(v)))return;
  for(const [inputBand,band] of [[11,8],[8,5],[5,2],[2,0]]){
    const cells:Cell[]=band===0?[{...extent,depth:0}]:(await db.query<Cell>(`WITH extent AS(SELECT ST_MakeEnvelope($1,$2,$3,$4,3857) g)
      SELECT ST_XMin(c.geom) west,ST_YMin(c.geom) south,ST_XMax(c.geom) east,ST_YMax(c.geom) north,0 depth
      FROM extent CROSS JOIN LATERAL ST_SquareGrid($5,g) c LIMIT 8193`,
      [extent.west,extent.south,extent.east,extent.north,band===2?200000:50000])).rows;
    if(cells.length>8192)throw Error('Land extent exceeds bounded build grid');
    await db.query(band!<=2?"SET LOCAL statement_timeout='3min'":"SET LOCAL statement_timeout='60s'");
    await deriveNaturalLandBand(db,id,inputBand!,band!,cells,signal);
    await db.query('SELECT rockdev.analyze_overlay_display($1)',[band===2]);
  }
  await db.query("SET LOCAL statement_timeout='60s'");
}
