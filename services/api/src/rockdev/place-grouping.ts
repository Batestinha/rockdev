import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";

type Leaf = { id:string; parent_id:string|null; membership_mode:"AUTOMATIC"|"MANUAL"; eligible:boolean;
  scope_id:string|null; scope_kind:string|null; scope_depth:number|null; location:unknown };
type Sector = { id:string; parent_id:string|null; grouping_mode:"AUTOMATIC"|"MANUAL"; created_at:Date; footprint_mode:string };
type Edge = { a:string; b:string; distance:number };

/** Serialized with physical edits. Only qualifying leaves participate in the graph;
 * a Potential or Busted leaf cannot connect two otherwise separate components. */
export async function reconcilePlaceGroups(client:PoolClient, actor:string, mutationId:string):Promise<void> {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  const leaves=(await client.query<Leaf>(`WITH RECURSIVE ancestry AS (
    SELECT b.id leaf,p.id,p.parent_id,p.kind,p.depth FROM rockdev.boulders b
      JOIN rockdev.development_place_containers p ON p.id=b.parent_place_id WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL
    UNION ALL SELECT a.leaf,p.id,p.parent_id,p.kind,p.depth FROM ancestry a JOIN rockdev.development_place_containers p ON p.id=a.parent_id
  ) SELECT b.id,b.parent_place_id parent_id,b.membership_mode,
    (b.location IS NOT NULL AND b.standalone_lifecycle IN ('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')) eligible,
    coalesce(assigned.id,cover.id) scope_id,coalesce(assigned.kind,cover.kind)::text scope_kind,
    coalesce(assigned.depth,cover.depth) scope_depth,ST_AsGeoJSON(b.location)::jsonb location
  FROM rockdev.boulders b
  LEFT JOIN LATERAL (SELECT id,kind,depth FROM ancestry a WHERE a.leaf=b.id AND kind IN ('AREA','REGION') ORDER BY depth DESC LIMIT 1) assigned ON true
  LEFT JOIN LATERAL (SELECT id,kind,depth FROM rockdev.development_place_containers p
    WHERE p.kind IN ('AREA','REGION') AND p.tombstoned_at IS NULL AND ST_Covers(p.footprint,b.location)
    ORDER BY depth DESC,created_at,id LIMIT 1) cover ON assigned.id IS NULL
  WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
  ORDER BY b.id LIMIT 10001`)).rows;
  if(leaves.length>10000)throw new Error("Physical grouping exceeds its transaction bound; partition the grouping job before accepting more work");
  const sectors=(await client.query<Sector>(`SELECT id,parent_id,grouping_mode,created_at,footprint_mode
    FROM rockdev.development_place_containers WHERE kind='SECTOR' AND tombstoned_at IS NULL ORDER BY created_at,id LIMIT 10001`)).rows;
  if(sectors.length>10000)throw new Error("Sector grouping exceeds its transaction bound");
  const sectorById=new Map(sectors.map(s=>[s.id,s]));
  const eligible=leaves.filter(b=>b.eligible && (b.membership_mode==='AUTOMATIC'||b.parent_id!==null));
  const byId=new Map(eligible.map(b=>[b.id,b]));
  const edges=(await client.query<Edge>(`SELECT a.id a,b.id b,ST_Distance(a.location::geography,b.location::geography) distance
    FROM rockdev.boulders a JOIN rockdev.boulders b ON a.id<b.id
      AND ST_DWithin(a.location::geography,b.location::geography,50)
    WHERE a.id=ANY($1::uuid[]) AND b.id=ANY($1::uuid[]) LIMIT 100001`,[eligible.map(b=>b.id)])).rows;
  if(edges.length>100000)throw new Error("Sector proximity graph exceeds its transaction bound");
  const adjacent=new Map(eligible.map(b=>[b.id,[] as {id:string;distance:number}[]]));
  for(const edge of edges){
    if(byId.get(edge.a)!.scope_id!==byId.get(edge.b)!.scope_id)continue;
    adjacent.get(edge.a)!.push({id:edge.b,distance:edge.distance}); adjacent.get(edge.b)!.push({id:edge.a,distance:edge.distance});
  }
  // Curated footprints are deliberate limits; automated membership cannot expand them.
  const covers=new Set((await client.query<{sector:string;leaf:string}>(`SELECT p.id sector,b.id leaf
    FROM rockdev.development_place_containers p JOIN rockdev.boulders b ON ST_Covers(p.footprint,b.location)
    WHERE p.id=ANY($1::uuid[]) AND b.id=ANY($2::uuid[])`,[sectors.filter(s=>s.footprint_mode==='CURATED').map(s=>s.id),eligible.map(b=>b.id)])).rows.map(r=>`${r.sector}:${r.leaf}`));
  const assignments=new Map<string,string|null>();
  const queue:{id:string;sector:string;distance:number}[]=[];
  // Fixed members anchor a manual group. Automatic additions may follow eligible neighbours,
  // but no connection can merge two manual groups or move a fixed member.
  for(const leaf of eligible){
    const sector=leaf.parent_id?sectorById.get(leaf.parent_id):undefined;
    if(leaf.membership_mode==='MANUAL'&&sector){assignments.set(leaf.id,sector.id);queue.push({id:leaf.id,sector:sector.id,distance:0});}
  }
  const visited=new Set<string>();
  while(queue.length){
    queue.sort((a,b)=>a.distance-b.distance || sectorById.get(a.sector)!.created_at.getTime()-sectorById.get(b.sector)!.created_at.getTime() || a.sector.localeCompare(b.sector) || a.id.localeCompare(b.id));
    const next=queue.shift()!;
    if(visited.has(next.id))continue;
    const leaf=byId.get(next.id)!;
    if(assignments.has(next.id)&&assignments.get(next.id)!==next.sector)continue;
    const sector=sectorById.get(next.sector)!;
    if(leaf.membership_mode==='MANUAL'&&leaf.parent_id!==next.sector)continue;
    if(leaf.parent_id!==next.sector&&sector.footprint_mode==='CURATED'&&!covers.has(`${sector.id}:${leaf.id}`))continue;
    visited.add(next.id);assignments.set(next.id,next.sector);
    for(const neighbour of adjacent.get(next.id)!)if(!visited.has(neighbour.id))queue.push({id:neighbour.id,sector:next.sector,distance:next.distance+neighbour.distance});
  }
  const components:Leaf[][]=[];
  for(const leaf of eligible){
    if(visited.has(leaf.id)||leaf.membership_mode==='MANUAL')continue;
    const component:Leaf[]=[],pending=[leaf.id];visited.add(leaf.id);
    while(pending.length){const id=pending.pop()!;component.push(byId.get(id)!);
      for(const n of adjacent.get(id)!)if(!visited.has(n.id)&&byId.get(n.id)!.membership_mode==='AUTOMATIC') {visited.add(n.id);pending.push(n.id);}}
    components.push(component);
  }
  // Match greatest member overlap first. One retained identity can serve one component.
  const offers=components.flatMap((members,index)=>sectors.filter(s=>s.grouping_mode==='AUTOMATIC').map(sector=>({index,sector,
    overlap:members.filter(b=>b.parent_id===sector.id).length})).filter(o=>o.overlap>0))
    .sort((a,b)=>b.overlap-a.overlap||a.sector.created_at.getTime()-b.sector.created_at.getTime()||a.sector.id.localeCompare(b.sector.id)||a.index-b.index);
  const retained=new Map<number,string>(),used=new Set<string>();
  for(const offer of offers)if(components[offer.index]!.length>=2&&!retained.has(offer.index)&&!used.has(offer.sector.id)){
    retained.set(offer.index,offer.sector.id);used.add(offer.sector.id);
  }
  const created:string[]=[];
  for(const [index,members] of components.entries()){
    if(members.length<2){assignments.set(members[0]!.id,null);continue;}
    let sector=retained.get(index);
    if(!sector){
      sector=randomUUID();const first=members[0]!;const parent=first.scope_kind==='AREA'?first.scope_id:null;
      await client.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by,grouping_mode)
        SELECT $1::uuid,'SECTOR',$2,$3,'Sector '||left($1::text,8),'DEVELOPMENT_STARTED',g,ST_Buffer(g::geography,25)::geometry,'AUTOMATIC','DIRECT',$5,'AUTOMATIC'
        FROM (SELECT ST_GeomFromGeoJSON($4)::geometry(Point,4326) g) q`,[sector,parent,parent?Number(first.scope_depth)+1:0,JSON.stringify(first.location),actor]);
      await client.query(`INSERT INTO rockdev.place_geometry_revisions(id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_user_id)
        SELECT gen_random_uuid(),id,geometry_revision,label_point,footprint,footprint_mode,$2,rockdev.canonical_json_sha256($2::jsonb),$3 FROM rockdev.development_place_containers WHERE id=$1`,[sector,JSON.stringify({kind:'AUTOMATIC_SECTOR',mutationId}),actor]);
      created.push(sector);
    }
    for(const leaf of members)assignments.set(leaf.id,sector);
  }
  const moves:{placeId:string;from:string|null;to:string|null}[]=[];
  for(const leaf of leaves){
    if(leaf.membership_mode==='MANUAL')continue;
    const target=assignments.get(leaf.id)??null;
    if(leaf.parent_id===target)continue;
    await client.query("UPDATE rockdev.boulders SET parent_place_id=$2,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1",[leaf.id,target]);
    moves.push({placeId:leaf.id,from:leaf.parent_id,to:target});
  }
  if(!moves.length&&!created.length)return;
  await refreshGroupFootprints(client,actor,mutationId);
  const retired=(await client.query<{id:string}>(`UPDATE rockdev.development_place_containers p SET tombstoned_at=clock_timestamp(),
    tombstoned_by=$1,tombstone_reason='automatic_sector_retired',aggregate_revision=aggregate_revision+1
    WHERE kind='SECTOR' AND grouping_mode='AUTOMATIC' AND tombstoned_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM rockdev.boulders b WHERE b.parent_place_id=p.id AND b.tombstoned_at IS NULL)
      AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers child WHERE child.parent_id=p.id AND child.tombstoned_at IS NULL)
    RETURNING id`,[actor])).rows.map(r=>r.id);
  await client.query(`INSERT INTO rockdev.place_grouping_events(mutation_id,actor_user_id,kind,detail) VALUES($1,$2,'AUTOMATIC',$3)`,
    [mutationId,actor,JSON.stringify({created,retired,moves,maximumNeighbourMetres:50})]);
}

export async function refreshGroupFootprints(client:PoolClient,actor:string,mutationId:string):Promise<void>{
  const changed=(await client.query<{id:string;geometry_revision:string}>(`WITH RECURSIVE descendants AS (
    SELECT id root,id FROM rockdev.development_place_containers WHERE tombstoned_at IS NULL AND kind<>'SEARCH_AREA'
    UNION ALL SELECT d.root,p.id FROM descendants d JOIN rockdev.development_place_containers p ON p.parent_id=d.id WHERE p.tombstoned_at IS NULL
  ), hulls AS (SELECT d.root,ST_Buffer(ST_ConvexHull(ST_Collect(b.location)::geography::geometry)::geography,25)::geometry(Polygon,4326) footprint
    FROM descendants d JOIN rockdev.boulders b ON b.parent_place_id=d.id
    WHERE b.location IS NOT NULL AND b.tombstoned_at IS NULL AND b.archived_at IS NULL GROUP BY d.root)
  UPDATE rockdev.development_place_containers p SET footprint=h.footprint,label_point=ST_PointOnSurface(h.footprint),
    footprint_mode='AUTOMATIC',geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1
  FROM hulls h WHERE p.id=h.root AND p.footprint_mode<>'CURATED' AND NOT ST_Equals(p.footprint,h.footprint)
  RETURNING p.id,p.geometry_revision`)).rows;
  for(const row of changed)await client.query(`INSERT INTO rockdev.place_geometry_revisions(id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_user_id)
    SELECT gen_random_uuid(),id,geometry_revision,label_point,footprint,footprint_mode,$2::jsonb,rockdev.canonical_json_sha256($2::jsonb),$3
    FROM rockdev.development_place_containers WHERE id=$1`,[row.id,JSON.stringify({kind:'PHYSICAL_LEAF_GROUPING',mutationId,bufferMetres:25}),actor]);
}
