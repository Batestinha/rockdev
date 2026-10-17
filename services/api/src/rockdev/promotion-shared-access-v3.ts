import {
  ApproachRecordV3Schema,CatalogSharedApproachChangeV5Schema,RockdevAccessProvenanceSchema,
  RockdevParkingRecordSchema,RockdevPlacePromotionAccessV3Schema,
  type CatalogEntityReferenceV2,type CatalogProposalEnvelopeV6,type RockdevPromotionPlaceV4,
} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';

interface Binding {resource_kind:string;resource_id:string;catalog_entity_id:string;catalog_version:string;}
type Change=Extract<CatalogProposalEnvelopeV6['changes'][number],{entityKind:'ACCESS_FEATURE'}>;
export class PromotionSharedAccessV3Error extends Error {}

/** Serialize the entry-free access graph without synthesizing named arrivals.
 * Every external owner and parking link must already have an accepted Catalog
 * identity; selected hierarchy members remain source references. */
export async function loadPlacePromotionSharedAccessV3(client:PoolClient,places:RockdevPromotionPlaceV4[],lockRows:boolean){
  const sectors=places.filter(place=>place.kind==='SECTOR').map(place=>place.placeId);
  const metadata=(await client.query<{id:string;byte_size:number}>(`
    SELECT approach.id,octet_length(approach.payload::text) byte_size FROM rockdev.shared_approaches approach
    WHERE (approach.retired_at IS NULL OR EXISTS(SELECT 1 FROM rockdev.catalog_entity_bindings_v3 binding
      WHERE binding.resource_kind IN('APPROACH','APPROACH_ROUTE') AND binding.resource_id=approach.id))
      AND NOT(approach.retired_at IS NOT NULL AND EXISTS(
        SELECT 1 FROM rockdev.catalog_entity_binding_history history
        JOIN rockdev.catalog_publication_imports imported ON imported.snapshot_id=history.snapshot_id
        JOIN rockdev.place_promotion_snapshots_v2 snapshot ON snapshot.id=history.snapshot_id
        CROSS JOIN LATERAL jsonb_array_elements(snapshot.canonical_payload#>'{envelope,changes}') change
        WHERE history.resource_kind IN('APPROACH','APPROACH_ROUTE') AND history.resource_id=approach.id
          AND change->>'localRef'=history.local_ref AND change ? 'retirement'))
      AND EXISTS(SELECT 1 FROM rockdev.shared_approach_owners owner
        WHERE owner.approach_id=approach.id AND owner.sector_id=ANY($1::uuid[])
          AND (approach.retired_at IS NOT NULL OR owner.retired_at IS NULL))
    ORDER BY approach.id LIMIT 129 ${lockRows?'FOR SHARE OF approach':''}`,[sectors])).rows;
  if(metadata.length>128||metadata.reduce((sum,row)=>sum+row.byte_size,0)>8*1024**2)
    throw new PromotionSharedAccessV3Error('Choose a smaller hierarchy; this shared approach review exceeds its record or byte limit.');
  const rows=metadata.length?(await client.query<{id:string;payload:unknown;updated_at:Date;provenance:unknown|null;retirement_reason:string|null}>(`
    SELECT approach.id,approach.payload,approach.updated_at,approach.retirement_reason,migration.original_payload->'provenance' provenance
    FROM rockdev.shared_approaches approach
    LEFT JOIN rockdev.legacy_approach_reassignments reassigned ON reassigned.approach_id=approach.id
    LEFT JOIN rockdev.legacy_approach_migrations migration ON migration.approach_id=approach.id OR migration.route_id=reassigned.route_id
    WHERE approach.id=ANY($1::uuid[]) ORDER BY approach.id`,[metadata.map(row=>row.id)])).rows:[];
  const ids=rows.map(row=>row.id);
  const ownerRows=ids.length?(await client.query<{approach_id:string;sector_id:string;path_id:string;preference_tier:string|null;
    preference_revision:string;minimum_tier:string|null}>(`
    SELECT owner.approach_id,owner.sector_id,owner.path_id,owner.preference_tier::text,
      coalesce(preference.revision,1)::text preference_revision,
      (SELECT min(other.preference_tier)::text FROM rockdev.shared_approach_owners other
       JOIN rockdev.shared_approaches active ON active.id=other.approach_id AND active.retired_at IS NULL
       WHERE other.sector_id=owner.sector_id AND other.retired_at IS NULL) minimum_tier
    FROM rockdev.shared_approach_owners owner
    LEFT JOIN rockdev.sector_approach_preferences preference ON preference.sector_id=owner.sector_id
    WHERE owner.approach_id=ANY($1::uuid[]) ORDER BY owner.approach_id,owner.sector_id,owner.path_id LIMIT 16385`,[ids])).rows:[];
  if(ownerRows.length>16384)throw new PromotionSharedAccessV3Error('Shared approach ownership exceeds the publication bound.');
  const approaches=rows.map(row=>{const approach=ApproachRecordV3Schema.parse(row.payload);
    if(!approach.retiredAt&&approach.owners.filter(owner=>!owner.retiredAt).some(owner=>!ownerRows.some(current=>
      current.approach_id===approach.approachId&&current.sector_id===owner.sectorId&&current.path_id===owner.pathId)))
      throw new PromotionSharedAccessV3Error(`Approach ${approach.name} has an unresolved current owner/path association.`);
    return ApproachRecordV3Schema.parse({...approach,owners:approach.owners.map(owner=>{const current=ownerRows.find(row=>
      row.approach_id===approach.approachId&&row.sector_id===owner.sectorId&&row.path_id===owner.pathId);
      if(!current)return owner;
      return {...owner,preferenceTier:current.preference_tier===null?null:Number(current.preference_tier),
        preferenceRevision:Number(current.preference_revision),preferred:current.preference_tier!==null&&current.preference_tier===current.minimum_tier};
    })});
  });
  if(approaches.some(approach=>!approach.parkingId))throw new PromotionSharedAccessV3Error('Approaches without parking are published through the automatic RockDB catalogue projection. The retained proposal contract requires parking.');
  const parkingIds=[...new Set(approaches.flatMap(approach=>approach.parkingId?[approach.parkingId]:[]))];
  const parkingRows=parkingIds.length?(await client.query<{id:string;name:string;location:unknown;capacity:string|null;notes:string|null;
    provenance:unknown;aggregate_revision:string;geometry_revision:string;updated_at:Date;tombstoned_at:Date|null}>(`
    SELECT id,name,ST_AsGeoJSON(location,15)::jsonb location,capacity::text,notes,provenance,
      aggregate_revision::text,geometry_revision::text,updated_at,tombstoned_at FROM rockdev.access_parkings
    WHERE id=ANY($1::uuid[]) ORDER BY id ${lockRows?'FOR SHARE':''}`,[parkingIds])).rows:[];
  const links=parkingIds.length?(await client.query<{parking_id:string;place_id:string}>(`
    SELECT parking_id,place_id FROM rockdev.access_parking_place_links WHERE parking_id=ANY($1::uuid[])
    ORDER BY parking_id,place_id LIMIT 16385`,[parkingIds])).rows:[];
  if(parkingRows.length!==parkingIds.length)throw new PromotionSharedAccessV3Error('A shared approach references missing parking.');
  if(parkingIds.length>128||links.length>16384)throw new PromotionSharedAccessV3Error('Shared approach parking context exceeds the publication bound.');
  const resourceIds=[...places.map(place=>place.placeId),...parkingIds,...ids,
    ...approaches.flatMap(approach=>approach.owners.map(owner=>owner.sectorId)),...links.map(link=>link.place_id)];
  const bindings=(await client.query<Binding>(`SELECT resource_kind,resource_id,catalog_entity_id,catalog_version::text
    FROM rockdev.catalog_entity_bindings_v3 WHERE resource_id=ANY($1::uuid[]) ORDER BY resource_kind,resource_id`,[resourceIds])).rows;
  const binding=(kind:string,id:string)=>{const current=bindings.find(value=>value.resource_kind===kind&&value.resource_id===id);
    const legacy=kind==='APPROACH'&&rows.some(row=>row.id===id&&row.provenance!==null)
      ?bindings.find(value=>value.resource_kind==='APPROACH_ROUTE'&&value.resource_id===id):undefined;
    if(current&&legacy&&current.catalog_entity_id!==legacy.catalog_entity_id)
      throw new PromotionSharedAccessV3Error('The converted approach has conflicting accepted RockDB identities.');
    return current??legacy;
  };
  const target=(kind:string,id:string)=>{const current=binding(kind,id);return current?
    {targetCatalogEntityId:current.catalog_entity_id,baseCatalogVersion:Number(current.catalog_version)}:{};};
  const reference=(kind:string,id:string,localRef:string,included:boolean):CatalogEntityReferenceV2=>{
    if(included)return {kind:'SOURCE',localRef};const current=binding(kind,id);
    if(!current)throw new PromotionSharedAccessV3Error(`Unresolved ${kind==='CONTAINER_PLACE'?'owning or served place':'parking'} ${id}. Publish it in this proposal or bind its accepted RockDB identity first.`);
    return {kind:'CATALOG',catalogEntityId:current.catalog_entity_id,catalogVersion:Number(current.catalog_version)};
  };
  const placeRef=(id:string)=>reference('CONTAINER_PLACE',id,`place:${id}`,places.some(place=>place.placeId===id));
  const parkings=parkingRows.map(row=>RockdevParkingRecordSchema.parse({parkingId:row.id,name:row.name,location:row.location,
    ...(row.capacity!==null?{capacity:Number(row.capacity)}:{}),...(row.notes!==null?{notes:row.notes}:{}),provenance:row.provenance,
    placeIds:links.filter(link=>link.parking_id===row.id).map(link=>link.place_id),aggregateRevision:Number(row.aggregate_revision),
    geometryRevision:Number(row.geometry_revision),...(row.tombstoned_at?{tombstonedAt:row.tombstoned_at.toISOString()}:{})}));
  for(const approach of approaches.filter(value=>!value.retiredAt)){
    const parking=parkings.find(value=>value.parkingId===approach.parkingId)!;
    if(parkingRows.find(row=>row.id===approach.parkingId)!.tombstoned_at||approach.paths.some(path=>
      path.coordinates[0]!.some((coordinate,index)=>coordinate!==parking.location.coordinates[index])))
      throw new PromotionSharedAccessV3Error(`Approach ${approach.name} must retain its exact parking start.`);
  }
  const currentParkingIds=new Set(approaches.filter(approach=>!approach.retiredAt).map(approach=>approach.parkingId));
  const parkingRef=(id:string)=>reference('PARKING',id,`access:parking:${id}`,currentParkingIds.has(id));
  const changes:Change[]=[...parkings.filter(parking=>currentParkingIds.has(parking.parkingId)).map(parking=>({
    entityKind:'ACCESS_FEATURE' as const,featureKind:'PARKING' as const,localRef:`access:parking:${parking.parkingId}`,
    ...target('PARKING',parking.parkingId),visibility:'MEMBERS' as const,name:parking.name,servedPlaces:parking.placeIds.map(placeRef),
    geometry:parking.location,...(parking.capacity!==undefined?{capacity:parking.capacity}:{}),
    ...(parking.notes!==undefined?{notes:parking.notes}:{}),provenance:parking.provenance,characteristics:[],
  })),...approaches.map(approach=>CatalogSharedApproachChangeV5Schema.parse({entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',
    localRef:`access:approach:${approach.approachId}`,...target('APPROACH',approach.approachId),visibility:'MEMBERS',
    approachId:approach.approachId,name:approach.name,parking:parkingRef(approach.parkingId??(()=>{throw new PromotionSharedAccessV3Error('Approaches without parking are published through the automatic RockDB catalogue projection. The retained proposal contract requires parking.');})()),identityRevision:approach.identityRevision,
    membershipRevision:approach.membershipRevision,
    segments:approach.segments.filter(segment=>!segment.retiredAt).map(({segmentId,revision,sections})=>({segmentId,revision,sections})),
    paths:approach.paths.filter(path=>!path.retiredAt).map(({pathId,segmentIds,geometryRevision,notesRevision,characteristicsRevision,
      coordinates,distanceMetres,notes,characteristics})=>({pathId,segmentIds,geometryRevision,notesRevision,characteristicsRevision,
      coordinates,distanceMetres,notes,characteristics})),
    owners:approach.owners.filter(owner=>!owner.retiredAt).map(({sectorId,pathId,membershipRevision,preferenceTier,preferenceRevision})=>
      ({sector:placeRef(sectorId),pathId,membershipRevision,preferenceTier,preferenceRevision})),
    provenance:RockdevAccessProvenanceSchema.parse(rows.find(row=>row.id===approach.approachId)!.provenance??{source:'MANUAL'}),
    ...(approach.retiredAt?{retirement:{retiredAt:approach.retiredAt,reason:rows.find(row=>row.id===approach.approachId)!.retirement_reason!}}:{}),
  }))];
  const provenance:CatalogProposalEnvelopeV6['provenance']=[...parkingRows.map(row=>({kind:'FIELD_OBSERVATION' as const,
    reference:`rockdev:parking:${row.id}:${row.aggregate_revision}`,observedAt:row.updated_at.toISOString()})),
    ...rows.map(row=>({kind:'FIELD_OBSERVATION' as const,reference:`rockdev:approach:${row.id}`,observedAt:row.updated_at.toISOString()}))];
  return {access:RockdevPlacePromotionAccessV3Schema.parse({parkings,approaches}),changes,provenance,
    placeTarget:(place:RockdevPromotionPlaceV4)=>target(place.kind==='BOULDER'?'BOULDER':'CONTAINER_PLACE',place.placeId)};
}
