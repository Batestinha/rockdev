import {
  ApproachRecordSchema, CatalogSharedApproachChangeV4Schema, RockdevAccessProvenanceSchema,
  RockdevParkingRecordSchema, RockdevSectorAccessPointRecordSchema, RockdevPlacePromotionAccessV2Schema,
  type CatalogProposalEnvelopeV5, type CatalogEntityReferenceV2, type RockdevPromotionPlaceV4,
} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';

interface Binding {resource_kind:string;resource_id:string;catalog_entity_id:string;catalog_version:string;}
type Change = Extract<CatalogProposalEnvelopeV5['changes'][number], {entityKind:'ACCESS_FEATURE'}>;
export class PromotionSharedAccessError extends Error {}

/** Resolve every owner, including owners outside the selected hierarchy. No
 * database access crosses the Rockdev boundary; accepted identities are local
 * receipts of the versioned Catalog HTTP publication workflow. */
export async function loadPlacePromotionSharedAccess(client:PoolClient, places:RockdevPromotionPlaceV4[], lockRows:boolean) {
  const sectors=places.filter(p=>p.kind==='SECTOR').map(p=>p.placeId);
  const metadata=(await client.query<{id:string;byte_size:number}>(`
    SELECT a.id,octet_length(a.payload::text) byte_size FROM rockdev.shared_approaches a
    WHERE (a.retired_at IS NULL OR EXISTS(SELECT 1 FROM rockdev.catalog_entity_bindings_v3 b
      WHERE b.resource_kind IN('APPROACH','APPROACH_ROUTE') AND b.resource_id=a.id))
      AND NOT(a.retired_at IS NOT NULL AND EXISTS(
        SELECT 1 FROM rockdev.catalog_entity_binding_history h
        JOIN rockdev.catalog_publication_imports i ON i.snapshot_id=h.snapshot_id
        JOIN rockdev.place_promotion_snapshots_v2 s ON s.id=h.snapshot_id
        CROSS JOIN LATERAL jsonb_array_elements(s.canonical_payload#>'{envelope,changes}') c
        WHERE h.resource_kind IN('APPROACH','APPROACH_ROUTE') AND h.resource_id=a.id
          AND c->>'localRef'=h.local_ref AND c ? 'retirement'))
      AND EXISTS (SELECT 1 FROM rockdev.shared_approach_owners o
      WHERE o.approach_id=a.id AND o.sector_id=ANY($1::uuid[]) AND (a.retired_at IS NOT NULL OR o.retired_at IS NULL))
    ORDER BY a.id LIMIT 129 ${lockRows?'FOR SHARE OF a':''}`,[sectors])).rows;
  if(metadata.length>128||metadata.reduce((sum,r)=>sum+r.byte_size,0)>8*1024**2)
    throw new PromotionSharedAccessError('Choose a smaller hierarchy; this shared approach review exceeds its record or byte limit.');
  const rows=metadata.length?(await client.query<{id:string;payload:unknown;updated_at:Date;provenance:unknown|null;retirement_reason:string|null}>(`
    SELECT a.id,a.payload,a.updated_at,a.retirement_reason,m.original_payload->'provenance' provenance FROM rockdev.shared_approaches a
    LEFT JOIN rockdev.legacy_approach_reassignments reassigned ON reassigned.approach_id=a.id
    LEFT JOIN rockdev.legacy_approach_migrations m ON m.approach_id=a.id OR m.route_id=reassigned.route_id
    WHERE a.id=ANY($1::uuid[]) ORDER BY a.id`,
    [metadata.map(r=>r.id)])).rows:[];
  const ids=rows.map(r=>r.id);
  const owners=ids.length?(await client.query<{approach_id:string;sector_id:string;preference_tier:string|null;
    preference_revision:string;minimum_tier:string|null}>(`
    SELECT o.approach_id,o.sector_id,o.preference_tier::text,coalesce(p.revision,1)::text preference_revision,
      (SELECT min(other.preference_tier)::text FROM rockdev.shared_approach_owners other
       JOIN rockdev.shared_approaches active ON active.id=other.approach_id AND active.retired_at IS NULL
       WHERE other.sector_id=o.sector_id AND other.retired_at IS NULL) minimum_tier
    FROM rockdev.shared_approach_owners o LEFT JOIN rockdev.sector_approach_preferences p ON p.sector_id=o.sector_id
    WHERE o.approach_id=ANY($1::uuid[]) ORDER BY o.approach_id,o.sector_id LIMIT 16385`,[ids])).rows:[];
  if(owners.length>16384)throw new PromotionSharedAccessError('Shared approach ownership exceeds the publication bound.');
  const approaches=rows.map(r=>{const a=ApproachRecordSchema.parse(r.payload);
    if(a.retiredAt)return a;
    if(a.owners.some(o=>!owners.some(x=>x.approach_id===a.approachId&&x.sector_id===o.sectorId)))
      throw new PromotionSharedAccessError(`Approach ${a.name} has an unresolved current owner.`);
    return ApproachRecordSchema.parse({...a,owners:a.owners.map(o=>{
      const row=owners.find(x=>x.approach_id===a.approachId&&x.sector_id===o.sectorId)!;
      return {...o,preferenceTier:row.preference_tier===null?null:Number(row.preference_tier),
        preferenceRevision:Number(row.preference_revision),preferred:row.preference_tier!==null&&row.preference_tier===row.minimum_tier};
    })});
  });
  const parkingIds=[...new Set(approaches.map(a=>a.parkingId))],entryIds=[...new Set(approaches.flatMap(a=>a.paths.map(p=>p.entryPointId)))];
  const parkingRows=parkingIds.length?(await client.query<{id:string;name:string;location:unknown;capacity:string|null;notes:string|null;
    provenance:unknown;aggregate_revision:string;geometry_revision:string;updated_at:Date;tombstoned_at:Date|null}>(`
    SELECT id,name,ST_AsGeoJSON(location,15)::jsonb location,capacity::text,notes,provenance,
      aggregate_revision::text,geometry_revision::text,updated_at,tombstoned_at FROM rockdev.access_parkings
    WHERE id=ANY($1::uuid[]) ORDER BY id ${lockRows?'FOR SHARE':''}`,[parkingIds])).rows:[];
  const links=parkingIds.length?(await client.query<{parking_id:string;place_id:string}>(`
    SELECT parking_id,place_id FROM rockdev.access_parking_place_links WHERE parking_id=ANY($1::uuid[])
    ORDER BY parking_id,place_id LIMIT 16385`,[parkingIds])).rows:[];
  const pointRows=entryIds.length?(await client.query<{id:string;sector_id:string;name:string;location:unknown;notes:string|null;
    provenance:unknown;aggregate_revision:string;geometry_revision:string;updated_at:Date;tombstoned_at:Date|null}>(`
    SELECT id,sector_id,name,ST_AsGeoJSON(location,15)::jsonb location,notes,provenance,
      aggregate_revision::text,geometry_revision::text,updated_at,tombstoned_at FROM rockdev.sector_access_points
    WHERE id=ANY($1::uuid[]) ORDER BY id ${lockRows?'FOR SHARE':''}`,[entryIds])).rows:[];
  if(parkingRows.length!==parkingIds.length||pointRows.length!==entryIds.length)
    throw new PromotionSharedAccessError('A shared approach references retired or missing parking or arrival points.');
  if(parkingIds.length>128||entryIds.length>128||links.length>16384)
    throw new PromotionSharedAccessError('Shared approach endpoint context exceeds the publication bound.');
  const resourceIds=[...places.map(p=>p.placeId),...parkingIds,...entryIds,...ids,
    ...approaches.flatMap(a=>a.owners.map(o=>o.sectorId)),...links.map(l=>l.place_id)];
  const bindings=(await client.query<Binding>(`SELECT resource_kind,resource_id,catalog_entity_id,catalog_version::text
    FROM rockdev.catalog_entity_bindings_v3 WHERE resource_id=ANY($1::uuid[]) ORDER BY resource_kind,resource_id`,[resourceIds])).rows;
  const binding=(kind:string,id:string)=>{
    const current=bindings.find(b=>b.resource_kind===kind&&b.resource_id===id);
    const legacy=kind==='APPROACH'&&rows.some(r=>r.id===id&&r.provenance!==null)
      ?bindings.find(b=>b.resource_kind==='APPROACH_ROUTE'&&b.resource_id===id):undefined;
    if(current&&legacy&&current.catalog_entity_id!==legacy.catalog_entity_id)
      throw new PromotionSharedAccessError('The converted approach has conflicting accepted RockDB identities.');
    return current??legacy;
  };
  const target=(kind:string,id:string)=>{const b=binding(kind,id);return b?
    {targetCatalogEntityId:b.catalog_entity_id,baseCatalogVersion:Number(b.catalog_version)}:{};};
  const ref=(kind:string,id:string,localRef:string,included:boolean):CatalogEntityReferenceV2=>{
    if(included)return {kind:'SOURCE',localRef};
    const b=binding(kind,id);if(!b)throw new PromotionSharedAccessError(`Unresolved ${kind==='CONTAINER_PLACE'?'owning or served place':'endpoint'} ${id}. Publish it in this proposal or bind its accepted RockDB identity first.`);
    return {kind:'CATALOG',catalogEntityId:b.catalog_entity_id,catalogVersion:Number(b.catalog_version)};
  };
  const placeRef=(id:string)=>ref('CONTAINER_PLACE',id,`place:${id}`,places.some(p=>p.placeId===id));
  const parkings=parkingRows.map(r=>RockdevParkingRecordSchema.parse({parkingId:r.id,name:r.name,location:r.location,
    ...(r.capacity!==null?{capacity:Number(r.capacity)}:{}),...(r.notes!==null?{notes:r.notes}:{}),provenance:r.provenance,
    placeIds:links.filter(l=>l.parking_id===r.id).map(l=>l.place_id),aggregateRevision:Number(r.aggregate_revision),geometryRevision:Number(r.geometry_revision)}));
  const accessPoints=pointRows.map(r=>RockdevSectorAccessPointRecordSchema.parse({accessPointId:r.id,sectorId:r.sector_id,name:r.name,
    location:r.location,...(r.notes!==null?{notes:r.notes}:{}),provenance:r.provenance,
    aggregateRevision:Number(r.aggregate_revision),geometryRevision:Number(r.geometry_revision)}));
  for(const a of approaches.filter(a=>!a.retiredAt))for(const o of a.owners){
    const p=a.paths.find(p=>p.pathId===o.pathId)!,entry=accessPoints.find(e=>e.accessPointId===p.entryPointId)!,parking=parkings.find(e=>e.parkingId===a.parkingId)!;
    if(parkingRows.find(r=>r.id===a.parkingId)!.tombstoned_at||pointRows.find(r=>r.id===p.entryPointId)!.tombstoned_at||
      entry.sectorId!==o.sectorId||p.coordinates[0]!.some((v,i)=>v!==parking.location.coordinates[i])||
      p.coordinates.at(-1)!.some((v,i)=>v!==entry.location.coordinates[i]))
      throw new PromotionSharedAccessError(`Approach ${a.name} must retain each Sector's exact parking and arrival coordinates.`);
  }
  const currentParkingIds=new Set(approaches.filter(a=>!a.retiredAt).map(a=>a.parkingId));
  const currentEntryIds=new Set(approaches.filter(a=>!a.retiredAt).flatMap(a=>a.paths.map(p=>p.entryPointId)));
  const parkingRef=(id:string)=>ref('PARKING',id,`access:parking:${id}`,currentParkingIds.has(id));
  const entryRef=(id:string)=>ref('SECTOR_ACCESS_POINT',id,`access:sector-marker:${id}`,currentEntryIds.has(id));
  const changes:Change[]=[...parkings.filter(p=>currentParkingIds.has(p.parkingId)).map(p=>({entityKind:'ACCESS_FEATURE' as const,featureKind:'PARKING' as const,
    localRef:`access:parking:${p.parkingId}`,...target('PARKING',p.parkingId),visibility:'MEMBERS' as const,name:p.name,
    servedPlaces:p.placeIds.map(placeRef),geometry:p.location,...(p.capacity!==undefined?{capacity:p.capacity}:{}),
    ...(p.notes!==undefined?{notes:p.notes}:{}),provenance:p.provenance,characteristics:[]})),
    ...accessPoints.filter(p=>currentEntryIds.has(p.accessPointId)).map(p=>({entityKind:'ACCESS_FEATURE' as const,featureKind:'SECTOR_MARKER' as const,
      localRef:`access:sector-marker:${p.accessPointId}`,...target('SECTOR_ACCESS_POINT',p.accessPointId),visibility:'MEMBERS' as const,
      name:p.name,place:placeRef(p.sectorId),geometry:p.location,...(p.notes!==undefined?{notes:p.notes}:{}),provenance:p.provenance,characteristics:[]})),
    ...approaches.map(a=>CatalogSharedApproachChangeV4Schema.parse({entityKind:'ACCESS_FEATURE',featureKind:'APPROACH',
      localRef:`access:approach:${a.approachId}`,...target('APPROACH',a.approachId),visibility:'MEMBERS',approachId:a.approachId,
      name:a.name,parking:parkingRef(a.parkingId),identityRevision:a.identityRevision,membershipRevision:a.membershipRevision,
      segments:a.segments.filter(s=>!s.retiredAt).map(({segmentId,revision,sections})=>({segmentId,revision,sections})),
      paths:a.paths.map(({pathId,entryPointId,segmentIds,geometryRevision,notesRevision,characteristicsRevision,coordinates,distanceMetres,notes,characteristics})=>
        ({pathId,entryPoint:entryRef(entryPointId),segmentIds,geometryRevision,notesRevision,characteristicsRevision,coordinates,distanceMetres,notes,characteristics})),
      owners:a.owners.map(({sectorId,pathId,membershipRevision,preferenceTier,preferenceRevision})=>
        ({sector:placeRef(sectorId),pathId,membershipRevision,preferenceTier,preferenceRevision})),
      provenance:RockdevAccessProvenanceSchema.parse(rows.find(r=>r.id===a.approachId)!.provenance??{source:'MANUAL'}),
      ...(a.retiredAt?{retirement:{retiredAt:a.retiredAt,reason:rows.find(r=>r.id===a.approachId)!.retirement_reason!}}:{}),
    }))];
  const provenance:CatalogProposalEnvelopeV5['provenance']=[...parkingRows.map(r=>({kind:'FIELD_OBSERVATION' as const,
    reference:`rockdev:parking:${r.id}:${r.aggregate_revision}`,observedAt:r.updated_at.toISOString()})),
    ...pointRows.map(r=>({kind:'FIELD_OBSERVATION' as const,reference:`rockdev:sector-marker:${r.id}:${r.aggregate_revision}`,observedAt:r.updated_at.toISOString()})),
    ...rows.map(r=>({kind:'FIELD_OBSERVATION' as const,reference:`rockdev:approach:${r.id}`,observedAt:r.updated_at.toISOString()}))];
  return {access:RockdevPlacePromotionAccessV2Schema.parse({parkings,accessPoints,approaches}),changes,provenance,
    placeTarget:(p:RockdevPromotionPlaceV4)=>target(p.kind==='BOULDER'?'BOULDER':'CONTAINER_PLACE',p.placeId)};
}
