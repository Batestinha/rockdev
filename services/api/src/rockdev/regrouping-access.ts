import {createHash,randomUUID} from 'node:crypto';
import {ApproachRecordV3Schema,canonicalJson,type ApproachRecordV3} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';

type Association={
  approachId:string;sectorId:string;pathId:string;membershipRevision:number;preferenceTier:number|null;
};
type ParkingOption={parkingId:string;sectorId:string;linkedPlaceIds:string[]};
export type AccessRegroupSnapshot={
  sectorMembers:Map<string,string[]>;associations:Association[];parkings:ParkingOption[];
};
type OwnerState={retired:boolean;retirementKind:string|null;tier:number|null;membershipRevision:number};
type TargetAssociation={
  approachId:string;sectorId:string;pathId:string;predecessors:Set<string>;tiers:(number|null)[];
};
type TargetParking={parkingId:string;sectorId:string;predecessors:Set<string>;linkedPlaceIds:Set<string>};

const ownerKey=(approachId:string,sectorId:string,pathId:string)=>`${approachId}:${sectorId}:${pathId}`;
const pairKey=(first:string,second:string)=>`${first}:${second}`;
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const lowestTier=(values:readonly (number|null)[])=>{
  const assigned=values.filter((value):value is number=>value!==null);
  return assigned.length?Math.min(...assigned):null;
};

/** Capture access against actual pre-regrouping Boulder membership. This is
 * intentionally inert during the migration-201 bootstrap, before shared
 * access tables exist on a fresh database. */
export async function captureAccessRegroupSnapshot(client:PoolClient):Promise<AccessRegroupSnapshot|null>{
  const available=(await client.query<{present:boolean}>(`SELECT to_regclass('rockdev.shared_approach_owners') IS NOT NULL
    AND to_regclass('rockdev.access_parking_place_links') IS NOT NULL present`)).rows[0]!.present;
  if(!available)return null;
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v3',0))");
  const memberRows=(await client.query<{sector_id:string;boulder_id:string|null}>(`
    SELECT sector.id sector_id,boulder.id boulder_id
    FROM rockdev.development_place_containers sector
    LEFT JOIN rockdev.boulders boulder ON boulder.parent_place_id=sector.id
      AND boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL AND boulder.archived_at IS NULL
    WHERE sector.kind='SECTOR' AND sector.tombstoned_at IS NULL
    ORDER BY sector.id,boulder.id LIMIT 100001`)).rows;
  if(memberRows.length>100000)throw new Error('Access regrouping exceeds the bounded member snapshot');
  const sectorMembers=new Map<string,string[]>();
  for(const row of memberRows){const members=sectorMembers.get(row.sector_id)??[];
    if(row.boulder_id)members.push(row.boulder_id);sectorMembers.set(row.sector_id,members);}
  const ownerRows=(await client.query<{approach_id:string;sector_id:string;path_id:string;membership_revision:string;preference_tier:string|null}>(`
    SELECT owner.approach_id,owner.sector_id,owner.path_id,owner.membership_revision::text,owner.preference_tier::text
    FROM rockdev.shared_approach_owners owner
    JOIN rockdev.shared_approaches approach ON approach.id=owner.approach_id AND approach.retired_at IS NULL
    JOIN rockdev.development_place_containers sector ON sector.id=owner.sector_id
    WHERE owner.retired_at IS NULL AND sector.kind='SECTOR' AND sector.tombstoned_at IS NULL
    ORDER BY owner.approach_id,owner.sector_id,owner.path_id LIMIT 50001`)).rows;
  if(ownerRows.length>50000)throw new Error('Access regrouping exceeds the bounded association snapshot');
  const parkingRows=(await client.query<{sector_id:string;parking_id:string;place_id:string}>(`
    WITH RECURSIVE ancestors(sector_id,place_id,parent_id) AS (
      SELECT id,id,parent_id FROM rockdev.development_place_containers
      WHERE kind='SECTOR' AND tombstoned_at IS NULL
      UNION ALL
      SELECT child.sector_id,parent.id,parent.parent_id
      FROM ancestors child JOIN rockdev.development_place_containers parent ON parent.id=child.parent_id
      WHERE parent.tombstoned_at IS NULL
    )
    SELECT ancestors.sector_id,link.parking_id,link.place_id
    FROM ancestors JOIN rockdev.access_parking_place_links link ON link.place_id=ancestors.place_id
    JOIN rockdev.access_parkings parking ON parking.id=link.parking_id AND parking.tombstoned_at IS NULL
    ORDER BY ancestors.sector_id,link.parking_id,link.place_id LIMIT 50001`)).rows;
  if(parkingRows.length>50000)throw new Error('Access regrouping exceeds the bounded parking snapshot');
  const parkingMap=new Map<string,ParkingOption>();
  for(const row of parkingRows){const key=pairKey(row.sector_id,row.parking_id),option=parkingMap.get(key)??{
      sectorId:row.sector_id,parkingId:row.parking_id,linkedPlaceIds:[]};
    option.linkedPlaceIds.push(row.place_id);parkingMap.set(key,option);}
  return {sectorMembers,associations:ownerRows.map(row=>({approachId:row.approach_id,sectorId:row.sector_id,pathId:row.path_id,
    membershipRevision:Number(row.membership_revision),preferenceTier:row.preference_tier===null?null:Number(row.preference_tier)})),
    parkings:[...parkingMap.values()]};
}

async function recordEvent(client:PoolClient,actor:string|null,mutationId:string,action:string,input:{
  predecessorSectorId?:string;successorSectorId?:string;approachId?:string;pathId?:string;parkingId?:string;detail:object;
}){
  const bytes=canonicalJson(input.detail);
  await client.query(`INSERT INTO rockdev.shared_access_regroup_events(event_id,mutation_id,actor_user_id,action,
    predecessor_sector_id,successor_sector_id,approach_id,path_id,parking_id,detail,detail_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,[randomUUID(),mutationId,actor,action,input.predecessorSectorId??null,
      input.successorSectorId??null,input.approachId??null,input.pathId??null,input.parkingId??null,bytes,digest(input.detail)]);
}

/** Transfer every access option by actual Boulder movement. Any exception
 * aborts the containing grouping transaction, including the hierarchy edits. */
export async function transferRegroupedAccess(client:PoolClient,actor:string|null,mutationId:string,snapshot:AccessRegroupSnapshot|null){
  if(!snapshot)return;
  const memberIds=[...new Set([...snapshot.sectorMembers.values()].flat())];
  const currentMembers=memberIds.length?(await client.query<{id:string;sector_id:string|null}>(`
    SELECT id,parent_place_id sector_id FROM rockdev.boulders WHERE id=ANY($1::uuid[])
      AND tombstoned_at IS NULL AND archived_at IS NULL ORDER BY id`,[memberIds])).rows:[];
  const sectorActive=new Set((await client.query<{id:string}>(`SELECT id FROM rockdev.development_place_containers
    WHERE kind='SECTOR' AND tombstoned_at IS NULL ORDER BY id`)).rows.map(row=>row.id));
  const byMember=new Map(currentMembers.map(row=>[row.id,row.sector_id]));
  const successors=new Map<string,Set<string>>();
  for(const [sectorId,members] of snapshot.sectorMembers){const target=new Set<string>();
    for(const memberId of members){const sectorId=byMember.get(memberId);if(sectorId&&sectorActive.has(sectorId))target.add(sectorId);}
    // An unchanged empty Sector is not a newly stranded association.
    if(!members.length&&sectorActive.has(sectorId))target.add(sectorId);
    successors.set(sectorId,target);}

  const targets=new Map<string,TargetAssociation>();
  for(const source of snapshot.associations){const next=successors.get(source.sectorId)??new Set<string>();
    if(!next.size){await recordEvent(client,actor,mutationId,'ASSOCIATION_ORPHANED',{predecessorSectorId:source.sectorId,
      approachId:source.approachId,pathId:source.pathId,detail:{reason:'NO_ACTIVE_SUCCESSOR',membershipRevision:source.membershipRevision}});continue;}
    for(const sectorId of next){if(sectorId===source.sectorId)continue;
      const key=ownerKey(source.approachId,sectorId,source.pathId),target=targets.get(key)??{approachId:source.approachId,
        sectorId,pathId:source.pathId,predecessors:new Set<string>(),tiers:[]};
      target.predecessors.add(source.sectorId);target.tiers.push(source.preferenceTier);targets.set(key,target);
    }
  }
  const approachIds=[...new Set(snapshot.associations.map(row=>row.approachId))].sort();
  const ownerRows=approachIds.length?(await client.query<{approach_id:string;sector_id:string;path_id:string;retired_at:Date|null;
    preference_tier:string|null;membership_revision:string;retirement_kind:string|null}>(`SELECT approach_id,sector_id,path_id,retired_at,retirement_kind,preference_tier::text,membership_revision::text
    FROM rockdev.shared_approach_owners WHERE approach_id=ANY($1::uuid[]) ORDER BY approach_id,sector_id,path_id FOR UPDATE`,[approachIds])).rows:[];
  const ownerState=new Map(ownerRows.map(row=>[ownerKey(row.approach_id,row.sector_id,row.path_id),{
    retired:row.retired_at!==null,retirementKind:row.retirement_kind,tier:row.preference_tier===null?null:Number(row.preference_tier),membershipRevision:Number(row.membership_revision)}]));
  const acceptedTargets=new Map<string,TargetAssociation>();
  for(const [key,target] of targets){const state=ownerState.get(key);
    if(state?.retired&&state.retirementKind!=='REGROUPING'){for(const predecessor of target.predecessors){
      await recordEvent(client,actor,mutationId,'ASSOCIATION_SKIPPED_REMOVED',{predecessorSectorId:predecessor,
        successorSectorId:target.sectorId,approachId:target.approachId,pathId:target.pathId,
        detail:{reason:'SUCCESSOR_ASSOCIATION_WAS_EXPLICITLY_REMOVED'}});}continue;}
    acceptedTargets.set(key,target);
  }
  const successfulSources=new Set<string>();
  for(const target of acceptedTargets.values())for(const predecessor of target.predecessors)
    successfulSources.add(ownerKey(target.approachId,predecessor,target.pathId));
  const retiredSources=new Set(snapshot.associations.filter(source=>!sectorActive.has(source.sectorId)&&
    successfulSources.has(ownerKey(source.approachId,source.sectorId,source.pathId)))
    .map(source=>ownerKey(source.approachId,source.sectorId,source.pathId)));

  // Preflight final active association counts before changing hierarchy-linked
  // access. This makes over-limit regrouping fail atomically.
  const finalOwners=new Set(ownerRows.filter(row=>row.retired_at===null).map(row=>ownerKey(row.approach_id,row.sector_id,row.path_id)));
  for(const key of retiredSources)finalOwners.delete(key);
  for(const key of acceptedTargets.keys())finalOwners.add(key);
  const sectorCounts=new Map<string,number>(),approachCounts=new Map<string,number>(),sectorApproaches=new Map<string,Set<string>>();
  for(const key of finalOwners){const [approachId,sectorId]=key.split(':');
    sectorCounts.set(sectorId!,1+(sectorCounts.get(sectorId!)??0));approachCounts.set(approachId!,1+(approachCounts.get(approachId!)??0));
    const unique=sectorApproaches.get(sectorId!)??new Set<string>();unique.add(approachId!);sectorApproaches.set(sectorId!,unique);}
  if([...sectorCounts.values(),...approachCounts.values()].some(count=>count>4096))
    throw new Error('Access regrouping exceeds the 4096-association transaction bound');
  if([...sectorApproaches.values()].some(approaches=>approaches.size>1000))
    throw new Error('Access regrouping exceeds the 1000-approach Sector response bound');

  const changedSectors=new Set<string>(),changedApproaches=new Set<string>();
  for(const key of retiredSources){const [approachId,sectorId,pathId]=key.split(':');
    await client.query(`UPDATE rockdev.shared_approach_owners SET retired_at=clock_timestamp(),retirement_kind='REGROUPING'
      WHERE approach_id=$1 AND sector_id=$2 AND path_id=$3 AND retired_at IS NULL`,[approachId,sectorId,pathId]);
    changedApproaches.add(approachId!);changedSectors.add(sectorId!);
  }
  for(const [key,target] of acceptedTargets){const state=ownerState.get(key),tier=lowestTier([...(state&&!state.retired?[state.tier]:[]),...target.tiers]);
    if(!state||state.retired){changedApproaches.add(target.approachId);changedSectors.add(target.sectorId);}
    else if(state.tier!==tier)changedSectors.add(target.sectorId);
    ownerState.set(key,{retired:false,retirementKind:null,tier,membershipRevision:state?.membershipRevision??0});
  }

  const approachRows=changedApproaches.size?(await client.query<{id:string;record_revision:string;payload:unknown}>(`
    SELECT id,record_revision::text,payload FROM rockdev.shared_approaches
    WHERE id=ANY($1::uuid[]) AND access_schema_version=3 ORDER BY id FOR UPDATE`,[[...changedApproaches].sort()])).rows:[];
  if(approachRows.length!==changedApproaches.size)throw new Error('Regrouping found an unavailable entry-free approach');
  for(const row of approachRows){const record=ApproachRecordV3Schema.parse(row.payload),next=structuredClone(record),nextMembership=record.membershipRevision+1;
    next.owners=next.owners.filter(owner=>!retiredSources.has(ownerKey(row.id,owner.sectorId,owner.pathId)));
    for(const [key,target] of acceptedTargets){if(target.approachId!==row.id||next.owners.some(owner=>owner.sectorId===target.sectorId&&owner.pathId===target.pathId))continue;
      const state=ownerState.get(key)!;
      next.owners.push({approachId:row.id,sectorId:target.sectorId,pathId:target.pathId,membershipRevision:nextMembership,
        preferenceTier:state.tier,preferenceRevision:1,preferred:false});
      await client.query(`INSERT INTO rockdev.shared_approach_owners(approach_id,sector_id,path_id,membership_revision,preference_tier)
        VALUES($1,$2,$3,$4,$5) ON CONFLICT(approach_id,sector_id,path_id) DO UPDATE
          SET membership_revision=$4,preference_tier=$5,retired_at=NULL,retirement_kind=NULL`,[row.id,target.sectorId,target.pathId,nextMembership,state.tier]);
    }
    next.membershipRevision=nextMembership;
    next.owners.sort((a,b)=>a.sectorId.localeCompare(b.sectorId)||a.pathId.localeCompare(b.pathId));
    const parsed=ApproachRecordV3Schema.parse(next),revision=Number(row.record_revision)+1,bytes=canonicalJson(parsed);
    await client.query(`UPDATE rockdev.shared_approaches SET record_revision=$2,payload=$3::jsonb WHERE id=$1`,[row.id,revision,bytes]);
    await client.query(`INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[row.id,revision,actor,mutationId,bytes,digest(parsed)]);
    const component=parsed.owners.map(owner=>({sectorId:owner.sectorId,pathId:owner.pathId,membershipRevision:owner.membershipRevision}));
    const componentBytes=canonicalJson(component);
    await client.query(`INSERT INTO rockdev.shared_approach_component_revisions(approach_id,component_kind,component_id,revision,
      representation_version,payload,payload_sha256,actor_user_id,mutation_id) VALUES($1,'MEMBERSHIP',$1,$2,3,$3::jsonb,$4,$5,$6)`,
      [row.id,nextMembership,componentBytes,digest(component),actor,mutationId]);
  }
  for(const [key,target] of acceptedTargets){const prior=ownerRows.find(row=>ownerKey(row.approach_id,row.sector_id,row.path_id)===key);
    const tier=ownerState.get(key)!.tier;
    if(prior&&((prior.preference_tier===null?null:Number(prior.preference_tier))!==tier))
      await client.query(`UPDATE rockdev.shared_approach_owners SET preference_tier=$4
        WHERE approach_id=$1 AND sector_id=$2 AND path_id=$3 AND retired_at IS NULL`,[target.approachId,target.sectorId,target.pathId,tier]);
    for(const predecessor of target.predecessors)await recordEvent(client,actor,mutationId,prior?'ASSOCIATION_UNIONED':'ASSOCIATION_INHERITED',{
      predecessorSectorId:predecessor,successorSectorId:target.sectorId,approachId:target.approachId,pathId:target.pathId,
      detail:{tier,sourceCount:target.predecessors.size}});
  }

  const parkingTargets=new Map<string,TargetParking>();
  const parkingSectors=[...new Set(snapshot.parkings.map(source=>source.sectorId))];
  const currentAncestors=new Map(parkingSectors.length?(await client.query<{sector_id:string;place_ids:string[]}>(`
    WITH RECURSIVE ancestors(sector_id,place_id,parent_id) AS (
      SELECT id,id,parent_id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[]) AND tombstoned_at IS NULL
      UNION ALL SELECT child.sector_id,parent.id,parent.parent_id FROM ancestors child
        JOIN rockdev.development_place_containers parent ON parent.id=child.parent_id AND parent.tombstoned_at IS NULL)
    SELECT sector_id,array_agg(place_id) place_ids FROM ancestors GROUP BY sector_id`,[parkingSectors])).rows
    .map(row=>[row.sector_id,new Set(row.place_ids)] as const):[]);
  for(const source of snapshot.parkings){const next=successors.get(source.sectorId)??new Set<string>();
    if(!next.size){await recordEvent(client,actor,mutationId,'PARKING_ORPHANED',{predecessorSectorId:source.sectorId,parkingId:source.parkingId,
      detail:{reason:'NO_ACTIVE_SUCCESSOR',linkedPlaceIds:source.linkedPlaceIds}});continue;}
    for(const sectorId of next){
      if(sectorId===source.sectorId&&source.linkedPlaceIds.some(id=>currentAncestors.get(sectorId)?.has(id)))continue;
      const key=pairKey(source.parkingId,sectorId),target=parkingTargets.get(key)??{
        parkingId:source.parkingId,sectorId,predecessors:new Set<string>(),linkedPlaceIds:new Set<string>()};
      target.predecessors.add(source.sectorId);for(const id of source.linkedPlaceIds)target.linkedPlaceIds.add(id);parkingTargets.set(key,target);}
  }
  const parkingIds=[...new Set([...parkingTargets.values()].map(target=>target.parkingId))];
  const existingLinks=new Set(parkingIds.length?(await client.query<{parking_id:string;place_id:string}>(`
    SELECT parking_id,place_id FROM rockdev.access_parking_place_links WHERE parking_id=ANY($1::uuid[])`,[parkingIds])).rows
    .map(row=>pairKey(row.parking_id,row.place_id)):[]);
  const suppressed=new Set(parkingIds.length?(await client.query<{parking_id:string;place_id:string}>(`
    SELECT parking_id,place_id FROM rockdev.current_access_parking_link_suppressions WHERE parking_id=ANY($1::uuid[])`,[parkingIds])).rows
    .map(row=>pairKey(row.parking_id,row.place_id)):[]);
  const projectedLinks=new Set(existingLinks);
  for(const [key] of parkingTargets)if(!suppressed.has(key))projectedLinks.add(key);
  const parkingLinkCounts=new Map<string,number>();
  for(const key of projectedLinks){const parkingId=key.slice(0,key.indexOf(':'));parkingLinkCounts.set(parkingId,1+(parkingLinkCounts.get(parkingId)??0));}
  if([...parkingLinkCounts.values()].some(count=>count>100))throw new Error('Access regrouping exceeds the 100-place parking association bound');
  const targetSectors=[...new Set([...parkingTargets.values()].map(target=>target.sectorId))];
  // Capacity is the complete visible parking set, including unrelated parking
  // already inherited through the successor's new ancestors.
  const effectiveLinks=new Set(targetSectors.length?(await client.query<{sector_id:string;parking_id:string}>(`
    WITH RECURSIVE ancestors(sector_id,place_id,parent_id) AS (
      SELECT id,id,parent_id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[]) AND tombstoned_at IS NULL
      UNION ALL SELECT child.sector_id,parent.id,parent.parent_id FROM ancestors child
        JOIN rockdev.development_place_containers parent ON parent.id=child.parent_id AND parent.tombstoned_at IS NULL)
    SELECT DISTINCT ancestors.sector_id,link.parking_id FROM ancestors
      JOIN rockdev.access_parking_place_links link ON link.place_id=ancestors.place_id
      JOIN rockdev.access_parkings parking ON parking.id=link.parking_id AND parking.tombstoned_at IS NULL`,[targetSectors])).rows
    .map(row=>pairKey(row.parking_id,row.sector_id)):[]);
  for(const [key] of parkingTargets)if(!suppressed.has(key))effectiveLinks.add(key);
  const projectedCounts=new Map<string,number>();
  for(const link of effectiveLinks){const sectorId=link.slice(link.indexOf(':')+1);projectedCounts.set(sectorId,1+(projectedCounts.get(sectorId)??0));}
  if([...projectedCounts.values()].some(count=>count>1000))throw new Error('Access regrouping exceeds the 1000-parking Sector response bound');
  const changedParkings=new Set<string>();
  for(const [key,target] of parkingTargets){
    if(suppressed.has(key)){for(const predecessor of target.predecessors)await recordEvent(client,actor,mutationId,'PARKING_SKIPPED_REMOVED',{
      predecessorSectorId:predecessor,successorSectorId:target.sectorId,parkingId:target.parkingId,
      detail:{reason:'SUCCESSOR_PARKING_LINK_WAS_EXPLICITLY_REMOVED'}});continue;}
    const existed=existingLinks.has(key);
    if(!existed){await client.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by${actor===null?',linked_service':''}) VALUES($1,$2,$3${actor===null?",'rockdev.catalog-import'":''})`,
      [target.parkingId,target.sectorId,actor]);existingLinks.add(key);changedParkings.add(target.parkingId);changedSectors.add(target.sectorId);}
    for(const predecessor of target.predecessors)await recordEvent(client,actor,mutationId,existed?'PARKING_UNIONED':'PARKING_INHERITED',{
      predecessorSectorId:predecessor,successorSectorId:target.sectorId,parkingId:target.parkingId,
      detail:{linkedPlaceIds:[...target.linkedPlaceIds].sort()}});
  }
  if(changedParkings.size)await client.query(`UPDATE rockdev.access_parkings SET aggregate_revision=aggregate_revision+1
    WHERE id=ANY($1::uuid[])`,[[...changedParkings]]);

  // Preference revisions are keyed by (approach,path) in v3. A regroup bumps
  // only Sectors whose membership or inherited tier actually changed.
  for(const sectorId of [...changedSectors].filter(id=>sectorActive.has(id)).sort()){
    await client.query(`INSERT INTO rockdev.sector_approach_preferences(sector_id) VALUES($1) ON CONFLICT DO NOTHING`,[sectorId]);
    const revision=Number((await client.query<{revision:string}>(`UPDATE rockdev.sector_approach_preferences SET revision=revision+1
      WHERE sector_id=$1 RETURNING revision::text`,[sectorId])).rows[0]!.revision);
    const preferences=(await client.query<{approach_id:string;path_id:string;preference_tier:string|null}>(`
      SELECT approach_id,path_id,preference_tier::text FROM rockdev.shared_approach_owners
      WHERE sector_id=$1 AND retired_at IS NULL ORDER BY approach_id,path_id`,[sectorId])).rows.map(row=>({
        approachId:row.approach_id,pathId:row.path_id,tier:row.preference_tier===null?null:Number(row.preference_tier)}));
    await client.query(`INSERT INTO rockdev.sector_approach_preference_revisions(sector_id,revision,key_version,actor_user_id,mutation_id,preferences)
      VALUES($1,$2,2,$3,$4,$5::jsonb)`,[sectorId,revision,actor,mutationId,canonicalJson(preferences)]);
  }
  const activeChangedSectors=[...changedSectors].filter(id=>sectorActive.has(id));
  if(activeChangedSectors.length)await client.query(`UPDATE rockdev.development_place_containers
    SET aggregate_revision=aggregate_revision+1,updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])`,[activeChangedSectors]);
}
