import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {RockdevGroupingPolicyV1Schema,type RockdevGroupingDistancesV1} from '@topomare/rockdev-contracts';
import {mergedContainerNames} from './container-names.js';
import {captureAccessRegroupSnapshot,transferRegroupedAccess} from './regrouping-access.js';

type Kind = "SECTOR" | "AREA" | "REGION";
type Child = { id:string; parent_id:string|null; created_at:Date };
type Group = Child & { grouping_mode:string;kind:Kind;name:string;name_components:string[] };
type Edge = { a:string; b:string; metres?:number };
type ParentContributions=Map<string,Set<string>>;

async function recordGroupGeometry(client:PoolClient,id:string,actor:string|null,basis:object){
  const json=JSON.stringify(basis);
  await client.query(`INSERT INTO rockdev.place_geometry_revisions
    (id,place_id,geometry_revision,label_point,footprint,footprint_mode,basis,basis_sha256,actor_user_id,actor_service)
    SELECT gen_random_uuid(),id,geometry_revision,label_point,footprint,footprint_mode,$2::jsonb,
      rockdev.canonical_json_sha256($2::jsonb),$3,CASE WHEN $3::uuid IS NULL THEN 'rockdev.catalog-import' END FROM rockdev.development_place_containers WHERE id=$1`,[id,json,actor]);
}

function components(children:Child[],edges:Edge[]):string[][] {
  const adjacent=new Map(children.map(child=>[child.id,[] as string[]]));
  for(const {a,b} of edges){adjacent.get(a)?.push(b);adjacent.get(b)?.push(a);}
  const seen=new Set<string>(),result:string[][]=[];
  for(const child of children){if(seen.has(child.id))continue;
    const members:string[]=[],pending=[child.id];seen.add(child.id);
    while(pending.length){const id=pending.pop()!;members.push(id);
      for(const next of adjacent.get(id)??[])if(!seen.has(next)){seen.add(next);pending.push(next);}}
    result.push(members.sort());
  }
  return result;
}

/**
 * Imported sectors, and regions a source states, keep the borders their source gave them, however close they are.
 * Their imported boulders never merge. Any other boulders group by distance as usual,
 * and a group within reach of an imported boulder joins that boulder's sector.
 */
export function groupWithImportedSectors(children:Child[],edges:Edge[],pinned:Map<string,string>){
  const free=children.filter(child=>!pinned.has(child.id)),isFree=(id:string)=>!pinned.has(id);
  const loose=components(free,edges.filter(edge=>isFree(edge.a)&&isFree(edge.b)));
  const members=new Map<string,string[]>();
  for(const [id,sector] of pinned)members.set(sector,[...(members.get(sector)??[]),id]);
  const unattached:string[][]=[];
  for(const group of loose){
    const inside=new Set(group);
    const nearest=edges.filter(edge=>inside.has(edge.a)!==inside.has(edge.b)&&(pinned.has(edge.a)||pinned.has(edge.b)))
      .sort((x,y)=>(x.metres??0)-(y.metres??0)||x.a.localeCompare(y.a)||x.b.localeCompare(y.b))[0];
    const sector=nearest&&(pinned.get(nearest.a)??pinned.get(nearest.b));
    if(sector)members.set(sector,[...members.get(sector)!,...group]);else unattached.push(group);
  }
  const sectors=[...members.keys()].sort();
  return {parts:[...sectors.map(sector=>members.get(sector)!.sort()),...unattached],sectors};
}

export async function readGroupingPolicy(client:Pick<PoolClient,'query'>){
  const row=(await client.query<{revision:number;sector_metres:number;area_metres:number;region_metres:number;updated_at:Date;actor_user_id:string|null}>(
    'SELECT revision,sector_metres,area_metres,region_metres,updated_at,actor_user_id FROM rockdev.geographic_grouping_policy_revisions ORDER BY revision DESC LIMIT 1')).rows[0];
  if(!row)throw Error('Geographic grouping policy is unavailable');
  return RockdevGroupingPolicyV1Schema.parse({schemaVersion:1,revision:row.revision,
    distances:{sectorMetres:row.sector_metres,areaMetres:row.area_metres,regionMetres:row.region_metres},
    updatedAt:row.updated_at.toISOString(),updatedBy:row.actor_user_id});
}

async function reconcileLevel(client:PoolClient,kind:Kind,actor:string|null,mutationId:string,distances:RockdevGroupingDistancesV1,retainNames:boolean,
  inherited:ParentContributions,flattenedParents:Map<string,string>):Promise<ParentContributions> {
  const childKind=kind==="SECTOR"?"BOULDER":kind==="AREA"?"SECTOR":"AREA";
  const metres=kind==="SECTOR"?distances.sectorMetres:kind==="AREA"?distances.areaMetres:distances.regionMetres;
  const children=(await client.query<Child>(childKind==="BOULDER"?`
    SELECT id,parent_place_id parent_id,created_at FROM rockdev.boulders
    WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL
      AND location IS NOT NULL AND standalone_lifecycle<>'BUSTED'
      AND NOT rockdev.product_place_is_quarantined(NULL,id) ORDER BY id LIMIT 10001`:`
    SELECT id,parent_id,created_at FROM rockdev.development_place_containers
    WHERE kind=$1 AND tombstoned_at IS NULL AND (source_kind<>'CATALOG' OR footprint IS NOT NULL)
      AND NOT rockdev.product_place_is_quarantined(id,NULL) ORDER BY id LIMIT 10001`,childKind==="BOULDER"?[]:[childKind])).rows;
  if(children.length>10000)throw new Error(`${kind} hierarchy exceeds the transaction bound`);
  const groups=(await client.query<Group>(`SELECT id,parent_id,created_at,grouping_mode,kind,name,${retainNames?'name_components':"'{}'::text[] AS name_components"}
    FROM rockdev.development_place_containers WHERE kind=$1 AND tombstoned_at IS NULL
      AND NOT rockdev.product_place_is_quarantined(id,NULL) ORDER BY created_at,id LIMIT 10001`,[kind])).rows;
  if(groups.length>10000)throw new Error(`${kind} hierarchy exceeds the transaction bound`);
  const edges=(await client.query<Edge>(childKind==="BOULDER"?`
    SELECT a.id a,b.id b,ST_Distance(a.location::geography,b.location::geography) metres FROM rockdev.boulders a JOIN rockdev.boulders b ON a.id<b.id
    WHERE a.id=ANY($1::uuid[]) AND b.id=ANY($1::uuid[])
      AND ST_DWithin(a.location::geography,b.location::geography,$2::double precision+0.000001)
    ORDER BY ST_Distance(a.location::geography,b.location::geography),a.id,b.id LIMIT 100001`:`
    SELECT a.id a,b.id b FROM rockdev.development_place_containers a
    JOIN rockdev.development_place_containers b ON a.id<b.id
    WHERE a.id=ANY($1::uuid[]) AND b.id=ANY($1::uuid[])
      AND ST_DWithin(a.footprint::geography,b.footprint::geography,$2::double precision+0.000001) LIMIT 100001`,[children.map(c=>c.id),metres])).rows;
  if(edges.length>100000)throw new Error(`${kind} proximity graph exceeds the transaction bound`);
  // Bootstrap migrations regroup before catalog imports exist.
  const catalog=(await client.query<{present:boolean}>("SELECT to_regclass('rockdev.catalog_source_bindings') IS NOT NULL present")).rows[0]!.present;
  const pinned=new Map(kind==="SECTOR"&&catalog?(await client.query<{id:string;sector:string}>(`SELECT boulder.id,boulder.parent_place_id sector
    FROM rockdev.boulders boulder JOIN rockdev.development_place_containers sector ON sector.id=boulder.parent_place_id
    WHERE boulder.id=ANY($1::uuid[]) AND boulder.creation_origin='CATALOG' AND sector.kind='SECTOR' AND sector.source_kind='CATALOG'
      AND sector.tombstoned_at IS NULL`,[children.map(c=>c.id)])).rows.map(row=>[row.id,row.sector] as const):[]);
  // A sector stays in the area its source states, however near another area's sectors are.
  if(kind==="AREA"&&catalog)for(const row of (await client.query<{id:string;area:string}>(`WITH RECURSIVE climb AS (
      SELECT binding.record_id sector,binding.source_id,binding.source_parent_subject_id parent,0 hops
      FROM rockdev.catalog_source_bindings binding JOIN rockdev.development_place_containers place ON place.id=binding.record_id
      WHERE binding.record_kind='SECTOR' AND binding.withdrawn_at IS NULL AND binding.record_id=ANY($1::uuid[]) AND place.last_human_editor_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=place.parent_id AND current.last_human_editor_id IS NOT NULL)
        AND binding.source_parent_subject_id IS NOT NULL
      UNION ALL SELECT climb.sector,climb.source_id,up.source_parent_subject_id,climb.hops+1 FROM climb
      JOIN rockdev.catalog_source_bindings up ON up.source_id=climb.source_id AND up.source_subject_id=climb.parent AND up.record_kind='SECTOR'
      WHERE climb.hops<8 AND up.source_parent_subject_id IS NOT NULL)
    SELECT DISTINCT ON(climb.sector) climb.sector id,place.id area FROM climb
    LEFT JOIN rockdev.catalog_source_bindings stated ON stated.source_id=climb.source_id AND stated.source_subject_id=climb.parent AND stated.record_kind='AREA' AND stated.withdrawn_at IS NULL
    LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=climb.source_id AND alias.source_subject_id=climb.parent
    JOIN rockdev.development_place_containers place ON place.id=coalesce(alias.record_id,stated.record_id) AND place.kind='AREA' AND place.tombstoned_at IS NULL
    ORDER BY climb.sector,climb.hops`,[children.map(c=>c.id)])).rows)pinned.set(row.id,row.area);
  // A region a source states holds its areas however far apart they are, and never takes in another source's.
  if(kind==="REGION"&&catalog)for(const row of (await client.query<{id:string;region:string}>(`SELECT DISTINCT ON(area.id) area.id,region.id region
    FROM rockdev.development_place_containers area
    JOIN rockdev.catalog_source_bindings binding ON binding.record_id=area.id AND binding.record_kind='AREA' AND binding.withdrawn_at IS NULL
    LEFT JOIN rockdev.catalog_source_bindings stated ON stated.source_id=binding.source_id AND stated.source_subject_id=binding.source_parent_subject_id AND stated.record_kind='REGION' AND stated.withdrawn_at IS NULL
    LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=binding.source_id AND alias.source_subject_id=binding.source_parent_subject_id
    JOIN rockdev.development_place_containers region ON region.id=coalesce(alias.record_id,stated.record_id) AND region.kind='REGION' AND region.tombstoned_at IS NULL
    WHERE area.id=ANY($1::uuid[]) AND area.last_human_editor_id IS NULL
      -- What a person arranged or corrected stays, whatever a later reading says.
      AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=area.parent_id AND current.id<>region.id AND current.last_human_editor_id IS NOT NULL)
    ORDER BY area.id,binding.updated_at`,[children.map(c=>c.id)])).rows)pinned.set(row.id,row.region);
  const imported=pinned.size?groupWithImportedSectors(children,edges.map(edge=>({...edge,metres:Number(edge.metres??0)})),pinned):{parts:components(children,edges),sectors:[] as string[]};
  const parts=imported.parts,byId=new Map(children.map(c=>[c.id,c]));
  const offers=parts.flatMap((members,index)=>groups.map(group=>({index,group,
    overlap:members.filter(id=>byId.get(id)?.parent_id===group.id).length})).filter(o=>o.overlap>0))
    .sort((a,b)=>b.overlap-a.overlap||a.group.created_at.getTime()-b.group.created_at.getTime()
      ||a.group.id.localeCompare(b.group.id)||a.index-b.index);
  const retained=new Map<number,string>(imported.sectors.map((sector,index)=>[index,sector])),used=new Set<string>(imported.sectors);
  for(const offer of offers)if(!retained.has(offer.index)&&!used.has(offer.group.id)){
    retained.set(offer.index,offer.group.id);used.add(offer.group.id);
  }
  const created:string[]=[],moves:{placeId:string;from:string|null;to:string}[]=[],nameCompositions:{placeId:string;names:string[]}[]=[];
  const nextParents:ParentContributions=new Map();
  for(const [index,members] of parts.entries()){
    let groupId=retained.get(index);
    if(!groupId){
      groupId=randomUUID();const first=members[0]!;
      if(childKind==="BOULDER")await client.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by,grouping_mode)
        SELECT $1::uuid,'SECTOR',NULL,0,'Sector '||left($1::uuid::text,8),'POTENTIAL_UNVISITED',location,
          ST_Buffer(location::geography,25)::geometry,'AUTOMATIC','DIRECT',$3,'AUTOMATIC'
        FROM rockdev.boulders WHERE id=$2`,[groupId,first,actor]);
      else await client.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by,grouping_mode)
        SELECT $1::uuid,$3::rockdev.place_kind,NULL,0,$3||' '||left($1::uuid::text,8),'POTENTIAL_UNVISITED',
          ST_PointOnSurface(footprint),footprint,'AUTOMATIC','DIRECT',$4,'AUTOMATIC'
        FROM rockdev.development_place_containers WHERE id=$2`,[groupId,first,kind,actor]);
      await recordGroupGeometry(client,groupId,actor,{kind:`AUTOMATIC_${kind}`,mutationId});
      created.push(groupId);
    }else await client.query(`UPDATE rockdev.development_place_containers SET grouping_mode='AUTOMATIC'
      WHERE id=$1 AND grouping_mode<>'AUTOMATIC'`,[groupId]);
    // Read all contributing names before moving any members or retiring their
    // old containers. Stored components flatten repeated merges without guessing
    // whether commas or conjunctions inside a proper name are separators.
    const parents=new Set(members.flatMap(id=>[byId.get(id)?.parent_id,...(inherited.get(id)??[])]).filter((id):id is string=>Boolean(id)));
    for(const id of parents){let parent=flattenedParents.get(id);const seen=new Set<string>();
      while(parent&&!seen.has(parent)){seen.add(parent);parents.add(parent);parent=flattenedParents.get(parent);}}
    const contributors=groups.filter(group=>parents.has(group.id));
    const names=mergedContainerNames(contributors);
    // If a Sector merger empties an Area (or an Area merger empties a Region),
    // that parent's name must still reach the next level. Carry pre-move ancestry
    // forward instead of relying only on the surviving child's parent pointer.
    nextParents.set(groupId,new Set(contributors.map(group=>group.parent_id).filter((id):id is string=>id!==null)));
    // A place from a source is called what the source calls it, whatever earlier grouping merged into it.
    if(retainNames&&imported.sectors.includes(groupId))await client.query(`UPDATE rockdev.development_place_containers SET name_components='{}',aggregate_revision=aggregate_revision+1
      WHERE id=$1 AND source_kind='CATALOG' AND last_human_editor_id IS NULL AND cardinality(name_components)>0`,[groupId]);
    // An imported sector keeps its source name; what joins it adds to it silently.
    if(retainNames&&names.length&&!imported.sectors.includes(groupId)){
      const changed=await client.query(`UPDATE rockdev.development_place_containers
        SET name=$2,name_components=$3,aggregate_revision=aggregate_revision+1
        WHERE id=$1 AND name_components IS DISTINCT FROM $3::text[]`,[groupId,names[0],names]);
      if(changed.rowCount)nameCompositions.push({placeId:groupId,names});
    }
    for(const id of members){const child=byId.get(id)!;
      if(child.parent_id===groupId){
        if(childKind==="BOULDER")await client.query(`UPDATE rockdev.boulders SET membership_mode='AUTOMATIC',
          aggregate_revision=aggregate_revision+1 WHERE id=$1 AND membership_mode<>'AUTOMATIC'`,[id]);
        continue;
      }
      if(childKind==="BOULDER")await client.query(`UPDATE rockdev.boulders SET parent_place_id=$2,
        membership_mode='AUTOMATIC',aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1`,[id,groupId]);
      else {await client.query(`UPDATE rockdev.development_place_containers SET parent_id=$2,
        depth=(SELECT depth+1 FROM rockdev.development_place_containers WHERE id=$2),
        grouping_mode='AUTOMATIC',aggregate_revision=aggregate_revision+1,
        geometry_revision=geometry_revision+1 WHERE id=$1`,[id,groupId]);
        await recordGroupGeometry(client,id,actor,{kind:"AUTOMATIC_GROUP_MOVE",mutationId,from:child.parent_id,to:groupId});}
      moves.push({placeId:id,from:child.parent_id,to:groupId});
    }
  }
  // Existing identities that lose all members are retained as tombstones.
  const retired=(await client.query<{id:string}>(`UPDATE rockdev.development_place_containers p
    SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,${actor===null?"tombstoned_service='rockdev.catalog-import',":''}
      tombstone_reason=CASE WHEN grouping_mode='MANUAL' THEN 'manual_group_rebuilt'
        ELSE 'automatic_'||lower($1::text)||'_retired' END,aggregate_revision=aggregate_revision+1
    WHERE p.kind=$1 AND p.tombstoned_at IS NULL AND NOT (p.id=ANY($3::uuid[]))
      AND (p.source_kind<>'CATALOG'${catalog?` OR (p.kind IN ('SECTOR','REGION') AND p.last_human_editor_id IS NULL AND EXISTS(SELECT 1 FROM rockdev.catalog_source_bindings retired
        WHERE retired.record_id=p.id AND retired.withdrawn_at IS NOT NULL))`:''})
      AND NOT EXISTS(SELECT 1 FROM rockdev.boulders b WHERE b.parent_place_id=p.id AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(NULL,b.id))
      AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers c WHERE c.parent_id=p.id AND c.tombstoned_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(c.id,NULL))
    RETURNING p.id`,[kind,actor,[...retained.values(),...created]])).rows.map(row=>row.id);
  if(created.length||moves.length||retired.length||nameCompositions.length)await client.query(`INSERT INTO rockdev.place_grouping_events(mutation_id,actor_user_id,kind,detail${actor===null?',actor_service':''})
    VALUES($1,$2,'AUTOMATIC',$3::jsonb${actor===null?",'rockdev.catalog-import'":''})`,[mutationId,actor,JSON.stringify({level:kind,created,retired,moves,nameCompositions,maximumNeighbourMetres:metres})]);
  return nextParents;
}

/** Rebuild all three transitive proximity graphs inside the physical edit transaction. */
/** Files of one guide can state one area before either has a good position, and end up as two.
 * Once they sit together under one name they are one: the later file shares the first's place. */
const SAME_AREA_METRES=5000;
async function uniteStatedAreas(client:PoolClient){
  const pairs=(await client.query<{source_id:string;source_subject_id:string;duplicate:string;kept:string}>(`SELECT DISTINCT ON(later.id) binding.source_id,binding.source_subject_id,later.id duplicate,earlier.id kept
    FROM rockdev.development_place_containers later
    JOIN rockdev.catalog_source_bindings binding ON binding.record_id=later.id AND binding.record_kind='AREA' AND binding.withdrawn_at IS NULL
    JOIN rockdev.development_place_containers earlier ON earlier.kind='AREA' AND earlier.source_kind='CATALOG' AND earlier.tombstoned_at IS NULL AND earlier.id<>later.id
      AND lower(earlier.name)=lower(later.name) AND (earlier.created_at,earlier.id)<(later.created_at,later.id)
      AND ST_DWithin(earlier.label_point::geography,later.label_point::geography,$1)
    WHERE later.kind='AREA' AND later.source_kind='CATALOG' AND later.tombstoned_at IS NULL AND later.last_human_editor_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM rockdev.catalog_source_bindings own WHERE own.record_id=earlier.id AND own.source_id=binding.source_id)
    ORDER BY later.id,earlier.created_at,earlier.id`,[SAME_AREA_METRES])).rows;
  for(const pair of pairs){
    await client.query(`INSERT INTO rockdev.catalog_area_aliases(source_id,source_subject_id,record_id) VALUES($1,$2,$3)
      ON CONFLICT(source_id,source_subject_id) DO UPDATE SET record_id=excluded.record_id`,[pair.source_id,pair.source_subject_id,pair.kept]);
    await client.query('UPDATE rockdev.catalog_source_bindings SET withdrawn_at=clock_timestamp(),updated_at=clock_timestamp() WHERE source_id=$1 AND source_subject_id=$2',[pair.source_id,pair.source_subject_id]);
    await client.query(`UPDATE rockdev.development_place_containers SET parent_id=$2,depth=(SELECT depth+1 FROM rockdev.development_place_containers WHERE id=$2),
      aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE parent_id=$1 AND tombstoned_at IS NULL`,[pair.duplicate,pair.kept]);
    await client.query(`UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_service='rockdev.catalog-import',
      tombstone_reason='automatic_area_retired',aggregate_revision=aggregate_revision+1 WHERE id=$1`,[pair.duplicate]);
  }
}

/** Whether a source states a parent the tree does not show yet. A new parent moves no boulder, so nothing else would regroup. */
export async function sourceParentsOutOfStep(client:Pick<PoolClient,'query'>){
  return (await client.query<{out:boolean}>(`WITH stated AS (
      SELECT child.id,child.parent_id,place.id stated_id FROM rockdev.catalog_source_bindings binding
      JOIN rockdev.development_place_containers child ON child.id=binding.record_id AND child.tombstoned_at IS NULL AND child.footprint IS NOT NULL AND child.last_human_editor_id IS NULL
      LEFT JOIN rockdev.catalog_source_bindings direct ON direct.source_id=binding.source_id AND direct.source_subject_id=binding.source_parent_subject_id AND direct.withdrawn_at IS NULL
      LEFT JOIN rockdev.catalog_area_aliases alias ON alias.source_id=binding.source_id AND alias.source_subject_id=binding.source_parent_subject_id
      JOIN rockdev.development_place_containers place ON place.id=coalesce(alias.record_id,direct.record_id) AND place.tombstoned_at IS NULL
        AND place.kind=CASE child.kind WHEN 'AREA' THEN 'REGION'::rockdev.place_kind ELSE 'AREA'::rockdev.place_kind END
      WHERE binding.record_kind IN ('AREA','SECTOR') AND binding.withdrawn_at IS NULL
        AND NOT EXISTS(SELECT 1 FROM rockdev.development_place_containers current WHERE current.id=child.parent_id AND current.last_human_editor_id IS NOT NULL))
    SELECT EXISTS(SELECT 1 FROM stated WHERE parent_id IS DISTINCT FROM stated_id)
      OR EXISTS(SELECT 1 FROM rockdev.catalog_source_bindings binding JOIN rockdev.development_place_containers region ON region.id=binding.record_id
        WHERE binding.record_kind='REGION' AND binding.withdrawn_at IS NOT NULL AND region.tombstoned_at IS NULL AND region.last_human_editor_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM rockdev.catalog_source_bindings other WHERE other.record_id=region.id AND other.withdrawn_at IS NULL)) out`)).rows[0]!.out;
}

export async function reconcilePlaceGroups(client:PoolClient,actor:string|null,mutationId:string,previewDistances?:RockdevGroupingDistancesV1):Promise<void>{
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
  const accessSnapshot=await captureAccessRegroupSnapshot(client);
  const distances=previewDistances??(await readGroupingPolicy(client)).distances;
  // The historical migration-201 bootstrap also calls this reconciler before
  // migration 259 exists on a brand-new database. Do not require a future column
  // during that bootstrap; normal current-schema writes always retain names.
  const retainNames=(await client.query<{present:boolean}>(`SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_attribute
    WHERE attrelid='rockdev.development_place_containers'::regclass AND attname='name_components' AND NOT attisdropped) present`)).rows[0]!.present;
  const previous=(await client.query<{actor:string|null|null}>("SELECT current_setting('rockdev.human_actor_id',true) actor")).rows[0]?.actor??"";
  const previousProjection=(await client.query<{actor:string|null|null}>(
    "SELECT current_setting('rockdev.structural_projection_actor_id',true) actor")).rows[0]?.actor??"";
  await client.query("SELECT set_config('rockdev.structural_projection_actor_id',$1,true)",[actor??'']);
  await client.query("SELECT set_config('rockdev.human_actor_id','',true)");
  const nested=(await client.query<{id:string;parent_id:string}>(`UPDATE rockdev.development_place_containers child
    SET parent_id=NULL,depth=0,grouping_mode='AUTOMATIC',aggregate_revision=child.aggregate_revision+1,
      geometry_revision=child.geometry_revision+1
    FROM rockdev.development_place_containers parent
      WHERE child.parent_id=parent.id AND child.tombstoned_at IS NULL AND parent.tombstoned_at IS NULL
      AND child.kind=parent.kind AND child.kind IN ('SECTOR','AREA')
      AND NOT rockdev.product_place_is_quarantined(child.id,NULL)
    RETURNING child.id,parent.id parent_id`)).rows;
  for(const row of nested)await recordGroupGeometry(client,row.id,actor,{kind:"AUTOMATIC_GROUP_FLATTEN",mutationId,from:row.parent_id});
  await client.query(`UPDATE rockdev.boulders SET parent_place_id=NULL,membership_mode='AUTOMATIC',
    aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1
    WHERE place_epoch=2 AND parent_place_id IS NOT NULL AND tombstoned_at IS NULL AND archived_at IS NULL
      AND (location IS NULL OR standalone_lifecycle='BUSTED')`);
  const flattenedParents=new Map(nested.map(row=>[row.id,row.parent_id]));
  if((await client.query<{present:boolean}>("SELECT to_regclass('rockdev.catalog_area_aliases') IS NOT NULL present")).rows[0]!.present)await uniteStatedAreas(client);
  const areaParents=await reconcileLevel(client,"SECTOR",actor,mutationId,distances,retainNames,new Map(),flattenedParents);
  await refreshGroupFootprints(client,actor,mutationId,"SECTOR");
  const regionParents=await reconcileLevel(client,"AREA",actor,mutationId,distances,retainNames,areaParents,flattenedParents);
  await refreshGroupFootprints(client,actor,mutationId,"AREA");
  await reconcileLevel(client,"REGION",actor,mutationId,distances,retainNames,regionParents,flattenedParents);
  const revised=(await client.query<{id:string}>(`UPDATE rockdev.development_place_containers sector SET depth=2,
    aggregate_revision=sector.aggregate_revision+1,geometry_revision=sector.geometry_revision+1
    FROM rockdev.development_place_containers area
    WHERE sector.kind='SECTOR' AND sector.parent_id=area.id AND sector.tombstoned_at IS NULL
      AND area.parent_id IS NOT NULL AND sector.depth<>2 RETURNING sector.id`)).rows;
  for(const row of revised)await recordGroupGeometry(client,row.id,actor,{kind:"AUTOMATIC_GROUP_DEPTH",mutationId});
  await refreshGroupFootprints(client,actor,mutationId,"REGION");
  await centreImportedPlaces(client,actor,mutationId);
  await nameImportedGroups(client);
  await transferRegroupedAccess(client,actor,mutationId,accessSnapshot);
  await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[previous]);
  await client.query("SELECT set_config('rockdev.structural_projection_actor_id',$1,true)",[previousProjection]);
}

// Places worth naming an Area after, nearest first: what a climber would call it.
const AREA_NAME_CATEGORIES=['bay','beach','cape','cliff','peak','locality','hamlet','village','neighbourhood'];
const AREA_NAME_METRES=1500,REGION_NAME_METRES=30000;
/**
 * Groups holding imported places get a nearby real name in place of a placeholder.
 * Only placeholders change, so a source name or a person's rename is never replaced.
 */
export async function nameImportedGroups(client:PoolClient):Promise<void>{
  const snapshot=(await client.query<{snapshot_id:string}>('SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active')).rows[0]?.snapshot_id;
  if(!snapshot)return;
  const groups=(await client.query<{id:string;kind:'AREA'|'REGION'}>(`WITH RECURSIVE imported AS (
      SELECT parent_id id FROM rockdev.development_place_containers WHERE source_kind='CATALOG' AND tombstoned_at IS NULL AND parent_id IS NOT NULL
      UNION SELECT parent.parent_id FROM rockdev.development_place_containers parent JOIN imported ON imported.id=parent.id WHERE parent.parent_id IS NOT NULL)
    SELECT place.id,place.kind FROM rockdev.development_place_containers place JOIN imported ON imported.id=place.id
    WHERE place.tombstoned_at IS NULL AND place.label_point IS NOT NULL AND place.kind IN ('AREA','REGION')
      AND place.name=place.kind::text||' '||left(place.id::text,8)`)).rows;
  for(const group of groups){
    const area=group.kind==='AREA';
    const named=(await client.query<{name:string}>(`SELECT entry.name FROM rockdev.geographic_search_entries entry
      JOIN rockdev.development_place_containers place ON place.id=$2
      WHERE entry.snapshot_id=$1 AND entry.category=ANY($3::text[])
        AND ST_DWithin(entry.location::geography,place.label_point::geography,$4::double precision)
      ORDER BY ST_Distance(entry.location::geography,place.label_point::geography),entry.feature_id LIMIT 1`,
      [snapshot,group.id,area?AREA_NAME_CATEGORIES:['city','town'],area?AREA_NAME_METRES:REGION_NAME_METRES])).rows[0]?.name;
    if(named)await client.query(`UPDATE rockdev.development_place_containers SET name=$2,
      notes=CASE WHEN coalesce(notes,'')='' THEN 'Name chosen automatically from a nearby OpenStreetMap place.' ELSE notes END,
      aggregate_revision=aggregate_revision+1 WHERE id=$1`,[group.id,named]);
  }
}

// Neighbouring imported sectors can be metres apart: a wide margin would overlap them.
const IMPORTED_SECTOR_MARGIN_METRES=2;
/** A place from a source sits at the centre of the source's boulders inside it, as it does in RockDB.
 * A person's edit stands, and a point outside the shape would break the place, so it stays until the shape follows. */
const OFF_CENTRE=`WITH RECURSIVE inside(place,location,hops) AS (
      SELECT boulder.parent_place_id,boulder.location,0 FROM rockdev.boulders boulder
      WHERE boulder.parent_place_id IS NOT NULL AND boulder.location IS NOT NULL AND boulder.creation_origin='CATALOG'
        AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL AND boulder.standalone_lifecycle<>'BUSTED'
      UNION ALL SELECT parent.parent_id,inside.location,inside.hops+1 FROM inside
      JOIN rockdev.development_place_containers parent ON parent.id=inside.place
      WHERE parent.parent_id IS NOT NULL AND inside.hops<8),
    centres AS (SELECT place,ST_Centroid(ST_Collect(location)) centre FROM inside GROUP BY place),
    off AS (SELECT place.id,centres.centre FROM centres JOIN rockdev.development_place_containers place ON place.id=centres.place
      WHERE place.source_kind='CATALOG' AND place.tombstoned_at IS NULL AND place.last_human_editor_id IS NULL
        AND place.footprint IS NOT NULL AND ST_Covers(place.footprint,centres.centre)
        AND (place.label_point IS NULL OR ST_Distance(place.label_point::geography,centres.centre::geography)>1))`;
export async function importedPlacesOffCentre(client:Pick<PoolClient,'query'>){
  return (await client.query<{out:boolean}>(`${OFF_CENTRE} SELECT EXISTS(SELECT 1 FROM off) OR EXISTS(SELECT 1 FROM rockdev.development_place_containers place
    JOIN rockdev.catalog_source_bindings binding ON binding.record_id=place.id AND binding.withdrawn_at IS NULL AND binding.record_kind IN ('AREA','REGION')
    WHERE place.source_kind='CATALOG' AND place.tombstoned_at IS NULL AND place.last_human_editor_id IS NULL AND cardinality(place.name_components)>0) "out"`)).rows[0]!.out;
}
async function centreImportedPlaces(client:PoolClient,actor:string|null,mutationId:string):Promise<void>{
  const changed=(await client.query<{id:string;kind:string}>(`${OFF_CENTRE}
    UPDATE rockdev.development_place_containers place SET label_point=off.centre,
      geometry_revision=place.geometry_revision+1,aggregate_revision=place.aggregate_revision+1
    FROM off WHERE place.id=off.id RETURNING place.id,place.kind::text kind`)).rows;
  for(const row of changed)await recordGroupGeometry(client,row.id,actor,{kind:`IMPORTED_${row.kind}_CENTRE`,mutationId});
}

export async function refreshGroupFootprints(client:PoolClient,actor:string|null,mutationId:string,only?:Kind):Promise<void>{
  const kinds:Kind[]=only?[only]:["SECTOR","AREA","REGION"];
  for(const kind of kinds){
    const changed=(await client.query<{id:string}>(kind==="SECTOR"?`WITH hulls AS (
      SELECT p.id,ST_Buffer(ST_ConvexHull(ST_Collect(b.location))::geography,CASE WHEN p.source_kind='CATALOG' THEN ${IMPORTED_SECTOR_MARGIN_METRES} ELSE 25 END)::geometry(Polygon,4326) footprint
      FROM rockdev.development_place_containers p JOIN rockdev.boulders b ON b.parent_place_id=p.id
      WHERE p.kind='SECTOR' AND p.tombstoned_at IS NULL AND b.location IS NOT NULL
        AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(NULL,b.id) GROUP BY p.id)
      UPDATE rockdev.development_place_containers p SET footprint=h.footprint,label_point=ST_PointOnSurface(h.footprint),
        footprint_mode='AUTOMATIC',geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1
      FROM hulls h WHERE p.id=h.id AND (p.footprint IS NULL OR NOT ST_Equals(p.footprint,h.footprint)) RETURNING p.id`:`WITH hulls AS (
      SELECT p.id,ST_ConvexHull(ST_Collect(child.footprint))::geometry(Polygon,4326) footprint
      FROM rockdev.development_place_containers p JOIN rockdev.development_place_containers child ON child.parent_id=p.id
      WHERE p.kind=$1 AND p.tombstoned_at IS NULL AND child.tombstoned_at IS NULL
        AND NOT rockdev.product_place_is_quarantined(child.id,NULL) GROUP BY p.id)
      UPDATE rockdev.development_place_containers p SET footprint=h.footprint,label_point=ST_PointOnSurface(h.footprint),
        footprint_mode='AUTOMATIC',geometry_revision=geometry_revision+1,aggregate_revision=aggregate_revision+1
      FROM hulls h WHERE p.id=h.id AND (p.footprint IS NULL OR NOT ST_Equals(p.footprint,h.footprint)) RETURNING p.id`,kind==="SECTOR"?[]:[kind])).rows;
    for(const row of changed)await recordGroupGeometry(client,row.id,actor,{kind:`AUTOMATIC_${kind}_FOOTPRINT`,mutationId});
  }
}
