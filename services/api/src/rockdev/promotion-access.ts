import {
  CatalogCharacteristicV3Schema,
  RockdevApproachRouteRecordSchema,
  RockdevParkingRecordSchema,
  RockdevPlacePromotionAccessV1Schema,
  RockdevSectorAccessPointRecordSchema,
  approachDistanceCharacteristic,
  type CatalogProposalEnvelopeV4,
  type RockdevPlacePromotionAccessV1,
} from "@topomare/rockdev-contracts";
import type {PoolClient} from "pg";

interface BindingRow {resource_kind:string;resource_id:string;catalog_entity_id:string;catalog_version:string;}
interface ParkingRow {id:string;name:string;location:unknown;capacity:string|null;notes:string|null;provenance:unknown;
  aggregate_revision:string;geometry_revision:string;updated_at:Date;}
interface LinkRow {parking_id:string;place_id:string;}
interface PointRow {id:string;sector_id:string;name:string;location:unknown;notes:string|null;provenance:unknown;
  aggregate_revision:string;geometry_revision:string;updated_at:Date;}
interface RouteRow {id:string;name:string;parking_id:string;destination_access_point_id:string|null;destination_boulder_id:string|null;
  estimated_minutes:number|null;notes:string|null;provenance:unknown;geometry:unknown;distance_metres:number;
  aggregate_revision:string;geometry_revision:string;updated_at:Date;}
interface LegRow {route_id:string;leg_id:string;sequence:number;from_endpoint:unknown;to_endpoint:unknown;
  direction:"BOTH"|"A_TO_B"|"B_TO_A";geometry:unknown;}
interface CharacteristicRow {approach_route_id:string;key:string;value_schema_version:number;payload:unknown;observed_at:Date;}

function target(binding:BindingRow|undefined){
  return binding?{targetCatalogEntityId:binding.catalog_entity_id,baseCatalogVersion:Number(binding.catalog_version)}:{};
}
type AccessChange=Extract<CatalogProposalEnvelopeV4["changes"][number],{entityKind:"ACCESS_FEATURE"}>;

export async function loadPlacePromotionAccess(client:PoolClient,includedPlaceIds:string[],lockRows:boolean):Promise<{
  access:RockdevPlacePromotionAccessV1;
  changes:AccessChange[];
  provenance:CatalogProposalEnvelopeV4["provenance"];
}>{
  if(includedPlaceIds.length===0)return {access:{parkings:[],accessPoints:[],routes:[]},changes:[],provenance:[]};
  const parkingRows=(await client.query<ParkingRow>(`
    SELECT parking.id,parking.name,ST_AsGeoJSON(parking.location)::jsonb location,parking.capacity,
      parking.notes,parking.provenance,parking.aggregate_revision,parking.geometry_revision,parking.updated_at
    FROM rockdev.access_parkings parking
    WHERE parking.tombstoned_at IS NULL
      AND EXISTS (SELECT 1 FROM rockdev.access_parking_place_links link
        WHERE link.parking_id=parking.id AND link.place_id=ANY($1::uuid[]))
      AND NOT EXISTS (SELECT 1 FROM rockdev.access_parking_place_links link
        WHERE link.parking_id=parking.id AND NOT (link.place_id=ANY($1::uuid[])))
    ORDER BY parking.id LIMIT 1001 ${lockRows?'FOR SHARE OF parking':''}
  `,[includedPlaceIds])).rows;
  const parkingIds=parkingRows.map(row=>row.id);
  const links=parkingIds.length===0?[]:(await client.query<LinkRow>(`
    SELECT parking_id,place_id FROM rockdev.access_parking_place_links
    WHERE parking_id=ANY($1::uuid[]) ORDER BY parking_id,place_id LIMIT 1001
  `,[parkingIds])).rows;
  const points=(await client.query<PointRow>(`
    SELECT point.id,point.sector_id,point.name,ST_AsGeoJSON(point.location)::jsonb location,
      point.notes,point.provenance,point.aggregate_revision,point.geometry_revision,point.updated_at
    FROM rockdev.sector_access_points point
    WHERE point.sector_id=ANY($1::uuid[]) AND point.tombstoned_at IS NULL
    ORDER BY point.id LIMIT 1001 ${lockRows?'FOR SHARE OF point':''}
  `,[includedPlaceIds])).rows;
  const pointIds=points.map(row=>row.id);
  const routes=parkingIds.length===0?(await Promise.resolve([] as RouteRow[])):(await client.query<RouteRow>(`
    SELECT route.id,route.name,route.parking_id,route.destination_access_point_id,route.destination_boulder_id,
      route.estimated_minutes,route.notes,route.provenance,ST_AsGeoJSON(route.geometry)::jsonb geometry,
      route.distance_metres,route.aggregate_revision,route.geometry_revision,route.updated_at
    FROM rockdev.approach_routes route
    WHERE route.parking_id=ANY($1::uuid[]) AND route.tombstoned_at IS NULL AND route.availability='AVAILABLE'
      AND ((route.destination_access_point_id IS NOT NULL AND route.destination_access_point_id=ANY($2::uuid[]))
        OR (route.destination_boulder_id IS NOT NULL AND route.destination_boulder_id=ANY($3::uuid[])))
    ORDER BY route.id LIMIT 1001 ${lockRows?'FOR SHARE OF route':''}
  `,[parkingIds,pointIds,includedPlaceIds])).rows;
  const routeIds=routes.map(row=>row.id);
  const legs=routeIds.length===0?[]:(await client.query<LegRow>(`
    SELECT route_id,leg_id,sequence,from_endpoint,to_endpoint,direction::text,
      ST_AsGeoJSON(geometry)::jsonb geometry
    FROM rockdev.approach_route_legs WHERE route_id=ANY($1::uuid[])
    ORDER BY route_id,sequence LIMIT 1001
  `,[routeIds])).rows;
  const characteristics=routeIds.length===0?[]:(await client.query<CharacteristicRow>(`
    SELECT approach_route_id,key::text,value_schema_version,payload,observed_at
    FROM rockdev.subject_characteristics
    WHERE approach_route_id=ANY($1::uuid[]) AND status='ACTIVE'
    ORDER BY approach_route_id,key LIMIT 1001
  `,[routeIds])).rows;
  const resourceIds=[...parkingIds,...pointIds,...routeIds];
  const bindings=resourceIds.length===0?[]:(await client.query<BindingRow>(`
    SELECT resource_kind,resource_id,catalog_entity_id,catalog_version
    FROM rockdev.catalog_entity_bindings_v3 WHERE resource_id=ANY($1::uuid[])
  `,[resourceIds])).rows;
  if([parkingRows,links,points,routes,legs,characteristics].some(rows=>rows.length>1000)){
    throw new Error("selected access records exceed the bounded RockDB proposal");
  }
  const binding=(kind:string,id:string)=>bindings.find(row=>row.resource_kind===kind&&row.resource_id===id);
  const parkingRecords=parkingRows.map(row=>RockdevParkingRecordSchema.parse({parkingId:row.id,name:row.name,
    location:row.location,...(row.capacity?{capacity:Number(row.capacity)}:{}),...(row.notes?{notes:row.notes}:{}),
    provenance:row.provenance,placeIds:links.filter(link=>link.parking_id===row.id).map(link=>link.place_id),
    aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision)}));
  const pointRecords=points.map(row=>RockdevSectorAccessPointRecordSchema.parse({accessPointId:row.id,sectorId:row.sector_id,
    name:row.name,location:row.location,...(row.notes?{notes:row.notes}:{}),provenance:row.provenance,
    aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision)}));
  const routeRecords=routes.map(row=>{
    const direct=characteristics.filter(value=>value.approach_route_id===row.id).map(value=>({
      key:value.key,valueSchemaVersion:value.value_schema_version,resolution:"DIRECT",value:value.payload,
      sourceSubject:{kind:"APPROACH_ROUTE",subjectId:row.id},observedAt:value.observed_at.toISOString(),
    }));
    const values=[...direct,{key:"APPROACH_DISTANCE",valueSchemaVersion:1,resolution:"DERIVED",
      value:approachDistanceCharacteristic(Number(row.distance_metres)),sourceSubject:{kind:"APPROACH_ROUTE",subjectId:row.id}}]
      .sort((left,right)=>left.key.localeCompare(right.key));
    return RockdevApproachRouteRecordSchema.parse({routeId:row.id,name:row.name,parkingId:row.parking_id,
      destination:row.destination_access_point_id?{kind:"SECTOR_ACCESS_POINT",accessPointId:row.destination_access_point_id}:
        {kind:"BOULDER",boulderId:row.destination_boulder_id},...(row.estimated_minutes?{estimatedMinutes:row.estimated_minutes}:{}),
      ...(row.notes?{notes:row.notes}:{}),provenance:row.provenance,geometry:row.geometry,
      legs:legs.filter(leg=>leg.route_id===row.id).map(leg=>({legId:leg.leg_id,from:leg.from_endpoint,to:leg.to_endpoint,
        direction:leg.direction,geometry:leg.geometry})),distanceMetres:Number(row.distance_metres),characteristics:values,
      staleCharacteristics:[],aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision),
      availability:"AVAILABLE"});
  });
  const access=RockdevPlacePromotionAccessV1Schema.parse({
    parkings:parkingRecords.map(record=>({parkingId:record.parkingId,aggregateRevision:record.aggregateRevision,
      geometryRevision:record.geometryRevision})),
    accessPoints:pointRecords.map(record=>({accessPointId:record.accessPointId,aggregateRevision:record.aggregateRevision,
      geometryRevision:record.geometryRevision})),
    routes:routeRecords.map(record=>({routeId:record.routeId,aggregateRevision:record.aggregateRevision,
      geometryRevision:record.geometryRevision})),
  });
  const changes:AccessChange[]=[
    ...parkingRecords.map(record=>({entityKind:"ACCESS_FEATURE" as const,featureKind:"PARKING" as const,
      localRef:`access:parking:${record.parkingId}`,...target(binding("PARKING",record.parkingId)),visibility:"MEMBERS" as const,
      name:record.name,servedPlaces:record.placeIds.map(placeId=>({kind:"SOURCE" as const,localRef:`place:${placeId}`})),
      geometry:record.location,...(record.capacity?{capacity:record.capacity}:{}),...(record.notes?{notes:record.notes}:{}),
      provenance:record.provenance,characteristics:[]})),
    ...pointRecords.map(record=>({entityKind:"ACCESS_FEATURE" as const,featureKind:"SECTOR_MARKER" as const,
      localRef:`access:sector-marker:${record.accessPointId}`,...target(binding("SECTOR_ACCESS_POINT",record.accessPointId)),
      visibility:"MEMBERS" as const,name:record.name,place:{kind:"SOURCE" as const,localRef:`place:${record.sectorId}`},
      geometry:record.location,...(record.notes?{notes:record.notes}:{}),provenance:record.provenance,characteristics:[]})),
    ...routeRecords.map(record=>{
      const routeLegs=record.legs;
      const forward=routeLegs.every(leg=>leg.direction!=="B_TO_A");
      const reverse=routeLegs.every(leg=>leg.direction!=="A_TO_B");
      const direction=forward&&reverse?"BOTH" as const:forward?"PARKING_TO_PLACE" as const:"PLACE_TO_PARKING" as const;
      return {entityKind:"ACCESS_FEATURE" as const,featureKind:"APPROACH" as const,
        localRef:`access:approach:${record.routeId}`,...target(binding("APPROACH_ROUTE",record.routeId)),visibility:"MEMBERS" as const,
        name:record.name,parking:{kind:"SOURCE" as const,localRef:`access:parking:${record.parkingId}`},
        destination:record.destination.kind==="BOULDER"?{kind:"BOULDER" as const,boulder:{kind:"SOURCE" as const,
          localRef:`place:${record.destination.boulderId}`}}:{kind:"SECTOR_ACCESS_POINT" as const,
          accessPoint:{kind:"SOURCE" as const,localRef:`access:sector-marker:${record.destination.accessPointId}`}},
        geometry:record.geometry,direction,distanceMetres:record.distanceMetres,
        ...(record.estimatedMinutes?{estimatedMinutes:record.estimatedMinutes}:{}),...(record.notes?{notes:record.notes}:{}),
        provenance:record.provenance,characteristics:record.characteristics.map(value=>CatalogCharacteristicV3Schema.parse({
          key:value.key,valueSchemaVersion:value.valueSchemaVersion,resolution:value.resolution,value:value.value,
        })).sort((left,right)=>left.key.localeCompare(right.key))};
    }),
  ];
  const provenance:CatalogProposalEnvelopeV4["provenance"]=[
    ...parkingRows.map(row=>({kind:"FIELD_OBSERVATION" as const,reference:`rockdev:parking:${row.id}:${row.aggregate_revision}`,
      observedAt:row.updated_at.toISOString()})),
    ...points.map(row=>({kind:"FIELD_OBSERVATION" as const,reference:`rockdev:sector-marker:${row.id}:${row.aggregate_revision}`,
      observedAt:row.updated_at.toISOString()})),
    ...routes.map(row=>({kind:"FIELD_OBSERVATION" as const,reference:`rockdev:approach:${row.id}:${row.aggregate_revision}`,
      observedAt:row.updated_at.toISOString()})),
  ];
  return {access,changes,provenance};
}
