import { createHash, randomUUID } from "node:crypto";
import {
  CharacteristicMutationValueSchema,
  CharacteristicReadValueSchema,
  RockdevAccessMutationResponseSchema,
  RockdevAccessPlaceResponseSchema,
  RockdevAccessPlaceQuerySchema,
  RockdevAccessProvenanceSchema,
  RockdevAccessRetireRequestSchema,
  RockdevApproachRouteCreateRequestSchema,
  RockdevApproachRouteRecordSchema,
  RockdevApproachRouteUpdateRequestSchema,
  RockdevParkingCreateRequestSchema,
  RockdevParkingRecordSchema,
  RockdevParkingUpdateRequestSchema,
  RockdevSectorAccessPointCreateRequestSchema,
  RockdevSectorAccessPointRecordSchema,
  RockdevSectorAccessPointUpdateRequestSchema,
  approachDistanceCharacteristic,
  canonicalJson,
  matchesCharacteristicFilters,
  type RockdevApproachEndpoint,
  type RockdevApproachRouteCreateRequest,
  type RockdevApproachRouteUpdateRequest,
  type RockdevAccessRetireRequest,
  type RockdevParkingCreateRequest,
  type RockdevParkingUpdateRequest,
  type RockdevSectorAccessPointCreateRequest,
  type RockdevSectorAccessPointUpdateRequest,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

export type AccessRouteErrorCode = "resource_not_found" | "resource_unavailable" | "invalid_place" |
  "invalid_endpoint" | "invalid_geometry" | "revision_conflict" | "idempotency_conflict" |
  "no_change" | "dependent_routes";
export class RockdevAccessRouteError extends Error {
  constructor(readonly code:AccessRouteErrorCode,message:string){super(message);}
}

type ResourceKind="PARKING"|"SECTOR_ACCESS_POINT"|"APPROACH_ROUTE";
type Point=[number,number];
interface ParkingRow {id:string;name:string;location:unknown;capacity:string|null;notes:string|null;provenance:unknown;
  aggregate_revision:string;geometry_revision:string;created_by:string;created_at:Date;updated_at:Date;tombstoned_at:Date|null;}
interface AccessPointRow {id:string;sector_id:string;name:string;location:unknown;notes:string|null;provenance:unknown;
  aggregate_revision:string;geometry_revision:string;created_by:string;created_at:Date;updated_at:Date;tombstoned_at:Date|null;}
interface RouteRow {id:string;name:string;parking_id:string;destination_access_point_id:string|null;destination_boulder_id:string|null;
  estimated_minutes:number|null;notes:string|null;provenance:unknown;geometry:unknown;distance_metres:number;availability:"AVAILABLE"|"NEEDS_REPAIR";
  aggregate_revision:string;geometry_revision:string;created_by:string;created_at:Date;updated_at:Date;tombstoned_at:Date|null;}
interface LegRow {route_id:string;leg_id:string;sequence:number;from_endpoint:unknown;to_endpoint:unknown;
  direction:"BOTH"|"A_TO_B"|"B_TO_A";geometry:unknown;}
interface CharacteristicRow {approach_route_id:string;key:"APPROACH_STEEPNESS"|"APPROACH_SAFETY";
  value_schema_version:number;payload:unknown;observed_at:Date;status:"ACTIVE"|"STALE";}

export class RockdevAccessRouteService {
  constructor(private readonly pool:DatabasePool){}

  async createParking(actorUserId:string,input:RockdevParkingCreateRequest){
    const request=RockdevParkingCreateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"PARKING",undefined,request,async(client,id)=>{
      await this.requireContainerPlaces(client,request.placeIds,["AREA","SECTOR"]);
      await client.query(`INSERT INTO rockdev.access_parkings
        (id,name,location,capacity,notes,provenance,created_by)
        VALUES($1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),$4,$5,$6::jsonb,$7)`,
        [id,request.name,JSON.stringify(request.location),request.capacity??null,request.notes??null,
          JSON.stringify(request.provenance),actorUserId]);
      for(const placeId of request.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links
        (parking_id,place_id,linked_by) VALUES($1,$2,$3)`,[id,placeId,actorUserId]);
      await this.bumpContainers(client,request.placeIds);
      return {resourceId:id,resultingRevision:1};
    });
  }

  async updateParking(actorUserId:string,parkingId:string,input:RockdevParkingUpdateRequest){
    const request=RockdevParkingUpdateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"PARKING",parkingId,request,async(client,id)=>{
      const current=(await client.query<ParkingRow>(this.parkingSql("WHERE parking.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!current)throw new RockdevAccessRouteError("resource_not_found","Parking was not found");
      if(current.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Parking is retired");
      if(Number(current.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Parking changed; reload before saving");
      await this.requireContainerPlaces(client,request.placeIds,["AREA","SECTOR"]);
      const oldLinks=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1 ORDER BY place_id`,[id])).rows.map(row=>row.place_id);
      const geometryChanged=canonicalJson(current.location)!==canonicalJson(request.location);
      const linksChanged=canonicalJson(oldLinks)!==canonicalJson([...request.placeIds].sort());
      if((geometryChanged||linksChanged)&&(await client.query(`SELECT 1 FROM rockdev.approach_routes WHERE parking_id=$1 AND tombstoned_at IS NULL LIMIT 1`,[id])).rowCount){
        throw new RockdevAccessRouteError("dependent_routes","Update dependent routes in the same coordinated operation before moving or unlinking this parking");
      }
      const desired={name:request.name,location:request.location,capacity:request.capacity??null,notes:request.notes??null,provenance:request.provenance,placeIds:[...request.placeIds].sort()};
      const before={name:current.name,location:current.location,capacity:current.capacity===null?null:Number(current.capacity),notes:current.notes,provenance:current.provenance,placeIds:oldLinks};
      if(canonicalJson(desired)===canonicalJson(before))throw new RockdevAccessRouteError("no_change","Parking update would not change values");
      await client.query(`UPDATE rockdev.access_parkings SET name=$2,location=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
        capacity=$4,notes=$5,provenance=$6::jsonb,aggregate_revision=aggregate_revision+1,
        geometry_revision=geometry_revision+$7 WHERE id=$1`,[id,request.name,JSON.stringify(request.location),request.capacity??null,
        request.notes??null,JSON.stringify(request.provenance),geometryChanged?1:0]);
      await client.query(`DELETE FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[id]);
      for(const placeId of request.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links
        (parking_id,place_id,linked_by) VALUES($1,$2,$3)`,[id,placeId,actorUserId]);
      await this.bumpContainers(client,[...new Set([...oldLinks,...request.placeIds])]);
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before};
    });
  }

  async createAccessPoint(actorUserId:string,input:RockdevSectorAccessPointCreateRequest){
    const request=RockdevSectorAccessPointCreateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"SECTOR_ACCESS_POINT",undefined,request,async(client,id)=>{
      await this.requireContainerPlaces(client,[request.sectorId],["SECTOR"]);
      await client.query(`INSERT INTO rockdev.sector_access_points
        (id,sector_id,name,location,notes,provenance,created_by)
        VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4::jsonb),4326),$5,$6::jsonb,$7)`,
        [id,request.sectorId,request.name,JSON.stringify(request.location),request.notes??null,JSON.stringify(request.provenance),actorUserId]);
      await this.bumpContainers(client,[request.sectorId]);
      return {resourceId:id,resultingRevision:1};
    });
  }

  async updateAccessPoint(actorUserId:string,accessPointId:string,input:RockdevSectorAccessPointUpdateRequest){
    const request=RockdevSectorAccessPointUpdateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"SECTOR_ACCESS_POINT",accessPointId,request,async(client,id)=>{
      const current=(await client.query<AccessPointRow>(this.accessPointSql("WHERE point.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!current)throw new RockdevAccessRouteError("resource_not_found","Sector access point was not found");
      if(current.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Sector access point is retired");
      if(Number(current.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Access point changed; reload before saving");
      const geometryChanged=canonicalJson(current.location)!==canonicalJson(request.location);
      const desired={name:request.name,location:request.location,notes:request.notes??null,provenance:request.provenance};
      const before={name:current.name,location:current.location,notes:current.notes,provenance:current.provenance};
      if(canonicalJson(desired)===canonicalJson(before))throw new RockdevAccessRouteError("no_change","Access-point update would not change values");
      await client.query(`UPDATE rockdev.sector_access_points SET name=$2,
        location=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),notes=$4,provenance=$5::jsonb,
        aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+$6 WHERE id=$1`,
        [id,request.name,JSON.stringify(request.location),request.notes??null,JSON.stringify(request.provenance),geometryChanged?1:0]);
      if(geometryChanged)await this.invalidateRoutes(client,`destination_access_point_id=$1`,[id],"ENDPOINT_MOVED");
      await this.bumpContainers(client,[current.sector_id]);
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before};
    });
  }

  async createRoute(actorUserId:string,input:RockdevApproachRouteCreateRequest){
    const request=RockdevApproachRouteCreateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"APPROACH_ROUTE",undefined,request,async(client,id)=>{
      const normalized=await this.validateAndMeasureRoute(client,request);
      await client.query(`INSERT INTO rockdev.approach_routes
        (id,name,parking_id,destination_access_point_id,destination_boulder_id,estimated_minutes,notes,provenance,
         geometry,distance_metres,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb,ST_SetSRID(ST_GeomFromGeoJSON($9::jsonb),4326),$10,$11)`,
        [id,request.name,request.parkingId,request.destination.kind==="SECTOR_ACCESS_POINT"?request.destination.accessPointId:null,
          request.destination.kind==="BOULDER"?request.destination.boulderId:null,request.estimatedMinutes??null,request.notes??null,
          JSON.stringify(request.provenance),JSON.stringify(normalized.geometry),normalized.distanceMetres,actorUserId]);
      await this.replaceLegs(client,id,request.legs);
      await this.replaceRouteCharacteristics(client,id,1,actorUserId,request.observedAt,request.characteristics,false);
      await this.bumpAffectedPlaces(client,request.parkingId,request.destination);
      return {resourceId:id,resultingRevision:1};
    });
  }

  async updateRoute(actorUserId:string,routeId:string,input:RockdevApproachRouteUpdateRequest){
    const request=RockdevApproachRouteUpdateRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"APPROACH_ROUTE",routeId,request,async(client,id)=>{
      const current=(await client.query<RouteRow>(this.routeSql("WHERE route.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!current)throw new RockdevAccessRouteError("resource_not_found","Approach route was not found");
      if(current.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Approach route is retired");
      if(Number(current.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Approach route changed; reload before saving");
      const oldLegs=(await client.query<LegRow>(this.legsSql("WHERE route_id=$1 ORDER BY sequence"),[id])).rows;
      const oldCharacteristics=(await client.query<CharacteristicRow>(`SELECT approach_route_id,key::text,
        value_schema_version,payload,observed_at,status FROM rockdev.subject_characteristics
        WHERE approach_route_id=$1 ORDER BY key`,[id])).rows;
      const normalized=await this.validateAndMeasureRoute(client,request);
      const oldDestination=current.destination_access_point_id?{kind:"SECTOR_ACCESS_POINT",accessPointId:current.destination_access_point_id} as const:
        {kind:"BOULDER",boulderId:current.destination_boulder_id!} as const;
      const geometryBasis={parkingId:request.parkingId,destination:request.destination,legs:request.legs};
      const oldGeometryBasis={parkingId:current.parking_id,destination:oldDestination,legs:oldLegs.map(row=>({legId:row.leg_id,
        from:row.from_endpoint,to:row.to_endpoint,direction:row.direction,geometry:row.geometry}))};
      const geometryChanged=canonicalJson(geometryBasis)!==canonicalJson(oldGeometryBasis);
      const desired={name:request.name,estimatedMinutes:request.estimatedMinutes??null,notes:request.notes??null,
        provenance:request.provenance,...geometryBasis,characteristics:request.characteristics};
      const currentCharacteristics=oldCharacteristics.filter(value=>value.status==="ACTIVE").map(value=>({
        key:value.key,valueSchemaVersion:value.value_schema_version,value:value.payload,
      })).sort((a,b)=>a.key.localeCompare(b.key));
      const desiredCharacteristics=[...request.characteristics].sort((a,b)=>a.key.localeCompare(b.key));
      const before={name:current.name,estimatedMinutes:current.estimated_minutes,notes:current.notes,
        provenance:current.provenance,...oldGeometryBasis,characteristics:currentCharacteristics};
      if(!geometryChanged&&canonicalJson({...desired,characteristics:desiredCharacteristics})===canonicalJson(before)){
        throw new RockdevAccessRouteError("no_change","Approach-route update would not change values");
      }
      const nextGeometryRevision=Number(current.geometry_revision)+(geometryChanged?1:0);
      await client.query(`UPDATE rockdev.approach_routes SET name=$2,parking_id=$3,destination_access_point_id=$4,
        destination_boulder_id=$5,estimated_minutes=$6,notes=$7,provenance=$8::jsonb,
        geometry=ST_SetSRID(ST_GeomFromGeoJSON($9::jsonb),4326),distance_metres=$10,availability='AVAILABLE',
        aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+$11 WHERE id=$1`,[id,request.name,
        request.parkingId,request.destination.kind==="SECTOR_ACCESS_POINT"?request.destination.accessPointId:null,
        request.destination.kind==="BOULDER"?request.destination.boulderId:null,request.estimatedMinutes??null,
        request.notes??null,JSON.stringify(request.provenance),JSON.stringify(normalized.geometry),normalized.distanceMetres,geometryChanged?1:0]);
      await client.query(`DELETE FROM rockdev.approach_route_legs WHERE route_id=$1`,[id]);
      await this.replaceLegs(client,id,request.legs);
      if(geometryChanged)await client.query(`UPDATE rockdev.subject_characteristics SET status='STALE'
        WHERE approach_route_id=$1 AND status='ACTIVE'`,[id]);
      else await client.query(`DELETE FROM rockdev.subject_characteristics WHERE approach_route_id=$1 AND status='ACTIVE'
        AND NOT (key::text=ANY($2::text[]))`,[id,request.characteristics.map(value=>value.key)]);
      await this.replaceRouteCharacteristics(client,id,nextGeometryRevision,actorUserId,request.observedAt,request.characteristics,geometryChanged);
      await this.bumpAffectedPlaces(client,current.parking_id,oldDestination);
      await this.bumpAffectedPlaces(client,request.parkingId,request.destination);
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before};
    });
  }

  async retireParking(actorUserId:string,parkingId:string,input:RockdevAccessRetireRequest){
    const request=RockdevAccessRetireRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"PARKING",parkingId,request,async(client,id)=>{
      const row=(await client.query<ParkingRow>(this.parkingSql("WHERE parking.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!row)throw new RockdevAccessRouteError("resource_not_found","Parking was not found");
      if(row.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Parking is already retired");
      if(Number(row.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Parking changed; reload before retiring");
      if((await client.query(`SELECT 1 FROM rockdev.approach_routes WHERE parking_id=$1 AND tombstoned_at IS NULL LIMIT 1`,[id])).rowCount)
        throw new RockdevAccessRouteError("dependent_routes","Retire this parking's approach routes first");
      const links=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[id])).rows;
      await client.query(`UPDATE rockdev.access_parkings SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,
        tombstone_reason=$3,aggregate_revision=aggregate_revision+1 WHERE id=$1`,[id,actorUserId,request.reason]);
      await this.bumpContainers(client,links.map(link=>link.place_id));
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before:{tombstonedAt:null}};
    });
  }

  async retireAccessPoint(actorUserId:string,accessPointId:string,input:RockdevAccessRetireRequest){
    const request=RockdevAccessRetireRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"SECTOR_ACCESS_POINT",accessPointId,request,async(client,id)=>{
      const row=(await client.query<AccessPointRow>(this.accessPointSql("WHERE point.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!row)throw new RockdevAccessRouteError("resource_not_found","Sector access point was not found");
      if(row.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Sector access point is already retired");
      if(Number(row.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Access point changed; reload before retiring");
      if((await client.query(`SELECT 1 FROM rockdev.approach_routes WHERE destination_access_point_id=$1 AND tombstoned_at IS NULL LIMIT 1`,[id])).rowCount)
        throw new RockdevAccessRouteError("dependent_routes","Retire approach routes to this access point first");
      await client.query(`UPDATE rockdev.sector_access_points SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,
        tombstone_reason=$3,aggregate_revision=aggregate_revision+1 WHERE id=$1`,[id,actorUserId,request.reason]);
      await this.bumpContainers(client,[row.sector_id]);
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before:{tombstonedAt:null}};
    });
  }

  async retireRoute(actorUserId:string,routeId:string,input:RockdevAccessRetireRequest){
    const request=RockdevAccessRetireRequestSchema.parse(input);
    return this.transaction(actorUserId,request.mutationId,"APPROACH_ROUTE",routeId,request,async(client,id)=>{
      const row=(await client.query<RouteRow>(this.routeSql("WHERE route.id=$1 FOR UPDATE"),[id])).rows[0];
      if(!row)throw new RockdevAccessRouteError("resource_not_found","Approach route was not found");
      if(row.tombstoned_at)throw new RockdevAccessRouteError("resource_unavailable","Approach route is already retired");
      if(Number(row.aggregate_revision)!==request.expectedRevision)throw new RockdevAccessRouteError("revision_conflict","Approach route changed; reload before retiring");
      const destination=row.destination_access_point_id
        ? {kind:"SECTOR_ACCESS_POINT" as const,accessPointId:row.destination_access_point_id}
        : {kind:"BOULDER" as const,boulderId:row.destination_boulder_id!};
      await client.query(`UPDATE rockdev.approach_routes SET tombstoned_at=clock_timestamp(),tombstoned_by=$2,
        tombstone_reason=$3,aggregate_revision=aggregate_revision+1 WHERE id=$1`,[id,actorUserId,request.reason]);
      await this.bumpAffectedPlaces(client,row.parking_id,destination);
      return {resourceId:id,resultingRevision:request.expectedRevision+1,before:{tombstonedAt:null}};
    });
  }

  async forPlace(placeId:string,rawQuery:unknown={},snapshotClient?:PoolClient){
    const query=RockdevAccessPlaceQuerySchema.parse(rawQuery);
    const client=snapshotClient??await this.pool.connect();
    try{
      const place=(await client.query<{kind:string;container_start_id:string|null;sector_id:string|null}>(`
        SELECT place.kind::text,place.id container_start_id,CASE WHEN place.kind='SECTOR' THEN place.id END sector_id
        FROM rockdev.development_place_containers place WHERE place.id=$1 AND place.tombstoned_at IS NULL
        UNION ALL
        SELECT 'BOULDER',boulder.parent_place_id,
          CASE WHEN parent.kind='SECTOR' THEN parent.id END
        FROM rockdev.boulders boulder LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
        WHERE boulder.id=$1 AND boulder.place_epoch=2 AND boulder.tombstoned_at IS NULL`,[placeId])).rows[0];
      if(!place)throw new RockdevAccessRouteError("resource_not_found","Place was not found");
      const routes=(await client.query<RouteRow>(this.routeSql(`LEFT JOIN rockdev.sector_access_points destination_point
        ON destination_point.id=route.destination_access_point_id
        WHERE route.tombstoned_at IS NULL AND (destination_point.sector_id=$1 OR route.destination_boulder_id=$1)
        ORDER BY route.distance_metres,route.id`),[placeId])).rows;
      const parkingRows=place.container_start_id?(await client.query<ParkingRow>(this.parkingSql(`WHERE parking.tombstoned_at IS NULL
        AND EXISTS (SELECT 1 FROM rockdev.access_parking_place_links link WHERE link.parking_id=parking.id
          AND link.place_id IN (WITH RECURSIVE ancestors(id,parent_id) AS (
            SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$1
            UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent
              JOIN ancestors child ON child.parent_id=parent.id)
            SELECT id FROM ancestors)) ORDER BY parking.name,parking.id`),[place.container_start_id])).rows:[];
      const accessPoints=place.sector_id?(await client.query<AccessPointRow>(this.accessPointSql(
        "WHERE point.sector_id=$1 AND point.tombstoned_at IS NULL ORDER BY point.name,point.id"),[place.sector_id])).rows:[];
      const parkingIds=parkingRows.map(row=>row.id);
      const allLinks=parkingIds.length?(await client.query<{parking_id:string;place_id:string}>(`
        SELECT parking_id,place_id FROM rockdev.access_parking_place_links WHERE parking_id=ANY($1::uuid[]) ORDER BY place_id`,[parkingIds])).rows:[];
      const routeIds=routes.map(row=>row.id);
      const legs=routeIds.length?(await client.query<LegRow>(this.legsSql("WHERE route_id=ANY($1::uuid[]) ORDER BY route_id,sequence"),[routeIds])).rows:[];
      const characteristics=routeIds.length?(await client.query<CharacteristicRow>(`SELECT approach_route_id,key::text,
        value_schema_version,payload,observed_at,status FROM rockdev.subject_characteristics
        WHERE approach_route_id=ANY($1::uuid[]) ORDER BY approach_route_id,key`,[routeIds])).rows:[];
      const routeRecords=routes.map(row=>this.routeRecord(row,legs.filter(leg=>leg.route_id===row.id),
        characteristics.filter(value=>value.approach_route_id===row.id)))
        .filter(route=>matchesCharacteristicFilters(route.characteristics,query.characteristicFilters));
      return RockdevAccessPlaceResponseSchema.parse({schemaVersion:1,contract:"topomare.rockdev.access.v1",placeId,
        parkings:parkingRows.map(row=>RockdevParkingRecordSchema.parse({parkingId:row.id,name:row.name,location:row.location,
          ...(row.capacity?{capacity:Number(row.capacity)}:{}),...(row.notes?{notes:row.notes}:{}),provenance:row.provenance,
          placeIds:allLinks.filter(link=>link.parking_id===row.id).map(link=>link.place_id),
          aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision)})),
        accessPoints:accessPoints.map(row=>RockdevSectorAccessPointRecordSchema.parse({accessPointId:row.id,sectorId:row.sector_id,
          name:row.name,location:row.location,...(row.notes?{notes:row.notes}:{}),provenance:row.provenance,
          aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision)})),
        routes:routeRecords,
      });
    }finally{if(!snapshotClient)client.release();}
  }

  async snapshotEndpoints(client:PoolClient){
    const parkings=(await client.query<ParkingRow>(this.parkingSql('WHERE parking.tombstoned_at IS NULL ORDER BY parking.id LIMIT 10001'))).rows;
    const entries=(await client.query<AccessPointRow>(this.accessPointSql('WHERE point.tombstoned_at IS NULL ORDER BY point.id LIMIT 10001'))).rows;
    if(parkings.length>10000||entries.length>10000)throw Error('Access endpoints exceed the bounded offline snapshot');
    const links=(await client.query<{parking_id:string;place_id:string}>(`SELECT parking_id,place_id FROM rockdev.access_parking_place_links
      WHERE parking_id=ANY($1::uuid[]) ORDER BY parking_id,place_id`,[parkings.map(p=>p.id)])).rows;
    return {parkings:parkings.map(p=>RockdevParkingRecordSchema.parse({parkingId:p.id,name:p.name,location:p.location,
      ...(p.capacity?{capacity:Number(p.capacity)}:{}),...(p.notes?{notes:p.notes}:{}),provenance:p.provenance,
      placeIds:links.filter(l=>l.parking_id===p.id).map(l=>l.place_id),aggregateRevision:Number(p.aggregate_revision),geometryRevision:Number(p.geometry_revision)})),
    entryPoints:entries.map(p=>RockdevSectorAccessPointRecordSchema.parse({accessPointId:p.id,sectorId:p.sector_id,name:p.name,
      location:p.location,...(p.notes?{notes:p.notes}:{}),provenance:p.provenance,
      aggregateRevision:Number(p.aggregate_revision),geometryRevision:Number(p.geometry_revision)}))};
  }

  private async transaction(actorUserId:string,mutationId:string,resourceKind:ResourceKind,resourceId:string|undefined,
    request:unknown,operation:(client:PoolClient,id:string)=>Promise<{resourceId:string;resultingRevision:number;before?:unknown}>){
    const digest=createHash("sha256").update(canonicalJson({resourceKind,resourceId,request})).digest("hex");
    const client=await this.pool.connect();
    try{
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`rockdev-access:${actorUserId}:${mutationId}`]);
      const replay=(await client.query<{request_sha256:string;response_snapshot:unknown}>(`SELECT request_sha256,response_snapshot
        FROM rockdev.access_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actorUserId,mutationId])).rows[0];
      if(replay){
        if(replay.request_sha256!==digest)throw new RockdevAccessRouteError("idempotency_conflict","This mutation ID was already used for different access values");
        const response=RockdevAccessMutationResponseSchema.parse(replay.response_snapshot);
        await client.query("COMMIT");return {...response,replayed:true};
      }
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v2',0))`);
      if((await client.query(`SELECT 1 FROM rockdev.shared_approach_runtime_state WHERE singleton AND enabled`)).rowCount)
        throw new RockdevAccessRouteError("resource_unavailable",
          "Historical approach routes and endpoints are retained; use the Sector shared approach editor for new changes");
      const result=await operation(client,resourceId??randomUUID());
      const response=RockdevAccessMutationResponseSchema.parse({resourceKind,resourceId:result.resourceId,
        resultingRevision:result.resultingRevision,replayed:false});
      const expected="expectedRevision" in (request as Record<string,unknown>)?Number((request as {expectedRevision:number}).expectedRevision):null;
      await client.query(`INSERT INTO rockdev.access_mutations(mutation_id,actor_user_id,resource_kind,resource_id,
        request_sha256,expected_revision,resulting_revision,observed_at,before_value,after_value,response_snapshot)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb)`,[mutationId,actorUserId,resourceKind,
        result.resourceId,digest,expected,result.resultingRevision,(request as {observedAt:string}).observedAt,
        result.before===undefined?null:JSON.stringify(result.before),JSON.stringify(request),JSON.stringify(response)]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.access.mutated',$2,$3,$4::jsonb)`,[actorUserId,`rockdev.${resourceKind.toLowerCase()}`,
        result.resourceId,JSON.stringify({mutationId,resultingRevision:result.resultingRevision})]);
      await client.query("COMMIT");return response;
    }catch(error){await client.query("ROLLBACK").catch(()=>undefined);throw error;}finally{client.release();}
  }

  private async validateAndMeasureRoute(client:PoolClient,request:RockdevApproachRouteCreateRequest|RockdevApproachRouteUpdateRequest){
    const parking=await this.endpointPoint(client,{kind:"PARKING",parkingId:request.parkingId});
    const destination=await this.endpointPoint(client,request.destination);
    await this.requireParkingServesDestination(client,request.parkingId,request.destination);
    const forward=request.legs.every(leg=>leg.direction!=="B_TO_A");
    const reverse=request.legs.every(leg=>leg.direction!=="A_TO_B");
    if(!forward&&!reverse)throw new RockdevAccessRouteError("invalid_endpoint","Leg directions do not permit one complete traversal");
    const points=new Map<string,Point>();
    points.set(this.endpointIdentity({kind:"PARKING",parkingId:request.parkingId}),parking);
    points.set(this.endpointIdentity(request.destination),destination);
    for(const leg of request.legs){
      for(const endpoint of [leg.from,leg.to]){
        const key=this.endpointIdentity(endpoint);
        if(!points.has(key))points.set(key,await this.endpointPoint(client,endpoint));
      }
      const first=leg.geometry.coordinates[0]!,last=leg.geometry.coordinates.at(-1)!;
      if(!this.samePoint(first,points.get(this.endpointIdentity(leg.from))!)||
          !this.samePoint(last,points.get(this.endpointIdentity(leg.to))!)){
        throw new RockdevAccessRouteError("invalid_geometry","Every leg must start and end exactly at its referenced nodes");
      }
    }
    const coordinates=request.legs.flatMap((leg,index)=>index===0?leg.geometry.coordinates:leg.geometry.coordinates.slice(1));
    const geometry={type:"LineString" as const,coordinates};
    const measured=(await client.query<{distance_metres:number}>(`SELECT ST_Length(
      ST_SetSRID(ST_GeomFromGeoJSON($1::jsonb),4326)::geography) distance_metres`,[JSON.stringify(geometry)])).rows[0];
    if(!measured||!Number.isFinite(Number(measured.distance_metres))||Number(measured.distance_metres)<=0)
      throw new RockdevAccessRouteError("invalid_geometry","Approach geometry has no measurable length");
    return {geometry,distanceMetres:Number(measured.distance_metres)};
  }

  private async endpointPoint(client:PoolClient,endpoint:RockdevApproachEndpoint):Promise<Point>{
    const query=endpoint.kind==="PARKING"?`SELECT ST_AsGeoJSON(location)::jsonb point FROM rockdev.access_parkings
      WHERE id=$1 AND tombstoned_at IS NULL`:endpoint.kind==="SECTOR_ACCESS_POINT"?`SELECT ST_AsGeoJSON(location)::jsonb point
      FROM rockdev.sector_access_points WHERE id=$1 AND tombstoned_at IS NULL`:`SELECT ST_AsGeoJSON(location)::jsonb point
      FROM rockdev.boulders WHERE id=$1 AND place_epoch=2 AND archived_at IS NULL AND tombstoned_at IS NULL AND location IS NOT NULL`;
    const id=endpoint.kind==="PARKING"?endpoint.parkingId:endpoint.kind==="SECTOR_ACCESS_POINT"?endpoint.accessPointId:endpoint.boulderId;
    const row=(await client.query<{point:{type:"Point";coordinates:Point}}>(query,[id])).rows[0];
    if(!row)throw new RockdevAccessRouteError("invalid_endpoint",`${endpoint.kind} endpoint is unavailable`);
    return row.point.coordinates;
  }

  private async requireParkingServesDestination(client:PoolClient,parkingId:string,destination:{kind:"SECTOR_ACCESS_POINT";accessPointId:string}|{kind:"BOULDER";boulderId:string}){
    const destinationContainer=destination.kind==="SECTOR_ACCESS_POINT"
      ? `(SELECT sector_id FROM rockdev.sector_access_points WHERE id=$2)`
      : `(SELECT parent_place_id FROM rockdev.boulders WHERE id=$2 AND place_epoch=2)`;
    const destinationId=destination.kind==="SECTOR_ACCESS_POINT"?destination.accessPointId:destination.boulderId;
    const valid=(await client.query(`WITH RECURSIVE ancestors(id,parent_id) AS (
      SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=${destinationContainer}
      UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
      SELECT 1 FROM rockdev.access_parking_place_links link JOIN ancestors ON ancestors.id=link.place_id
      WHERE link.parking_id=$1 LIMIT 1`,[parkingId,destinationId])).rowCount;
    if(!valid)throw new RockdevAccessRouteError("invalid_endpoint","Parking must be explicitly linked to the destination Sector or an Area/Sector ancestor");
  }

  private async replaceLegs(client:PoolClient,routeId:string,legs:RockdevApproachRouteCreateRequest["legs"]){
    for(const [sequence,leg] of legs.entries())await client.query(`INSERT INTO rockdev.approach_route_legs
      (route_id,leg_id,sequence,from_endpoint,to_endpoint,direction,geometry)
      VALUES($1,$2,$3,$4::jsonb,$5::jsonb,$6,ST_SetSRID(ST_GeomFromGeoJSON($7::jsonb),4326))`,
      [routeId,leg.legId,sequence,JSON.stringify(leg.from),JSON.stringify(leg.to),leg.direction,JSON.stringify(leg.geometry)]);
  }

  private async replaceRouteCharacteristics(client:PoolClient,routeId:string,geometryRevision:number,actorUserId:string,
    observedAt:string,values:RockdevApproachRouteCreateRequest["characteristics"],_geometryChanged:boolean){
    for(const value of values){
      await client.query(`DELETE FROM rockdev.subject_characteristics WHERE approach_route_id=$1 AND key=$2`,[routeId,value.key]);
      await client.query(`INSERT INTO rockdev.subject_characteristics(approach_route_id,key,value_schema_version,payload,
        observer_user_id,observed_at,source,basis_geometry_revision,status) VALUES($1,$2,$3,$4::jsonb,$5,$6,'WEB',$7,'ACTIVE')`,
        [routeId,value.key,value.valueSchemaVersion,JSON.stringify(value.value),actorUserId,observedAt,geometryRevision]);
    }
  }

  private async invalidateRoutes(client:PoolClient,predicate:string,params:unknown[],reason:string){
    const routes=(await client.query<{id:string}>(`SELECT id FROM rockdev.approach_routes WHERE ${predicate}
      AND tombstoned_at IS NULL FOR UPDATE`,params)).rows;
    for(const route of routes){
      await client.query(`UPDATE rockdev.approach_routes SET availability='NEEDS_REPAIR',aggregate_revision=aggregate_revision+1,
        geometry_revision=geometry_revision+1 WHERE id=$1`,[route.id]);
      await client.query(`UPDATE rockdev.subject_characteristics SET status='STALE' WHERE approach_route_id=$1 AND status='ACTIVE'`,[route.id]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail)
        VALUES('rockdev-api','rockdev.approach.invalidated','rockdev.approach_route',$1,$2::jsonb)`,
        [route.id,JSON.stringify({reason})]);
    }
  }

  private async requireContainerPlaces(client:PoolClient,ids:string[],kinds:string[]){
    const result=await client.query<{id:string}>(`SELECT id FROM rockdev.development_place_containers
      WHERE id=ANY($1::uuid[]) AND kind::text=ANY($2::text[]) AND tombstoned_at IS NULL AND lifecycle<>'ARCHIVED' FOR UPDATE`,[ids,kinds]);
    if(result.rows.length!==ids.length)throw new RockdevAccessRouteError("invalid_place",`Expected ${kinds.join(" or ")} place links`);
  }
  private async bumpContainers(client:PoolClient,ids:string[]){
    if(ids.length)await client.query(`UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1
      WHERE id=ANY($1::uuid[])`,[[...new Set(ids)]]);
  }
  private async bumpAffectedPlaces(client:PoolClient,parkingId:string,destination:{kind:"SECTOR_ACCESS_POINT";accessPointId:string}|{kind:"BOULDER";boulderId:string}){
    const links=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[parkingId])).rows;
    await this.bumpContainers(client,links.map(row=>row.place_id));
    if(destination.kind==="SECTOR_ACCESS_POINT"){
      const row=(await client.query<{sector_id:string}>(`SELECT sector_id FROM rockdev.sector_access_points WHERE id=$1`,[destination.accessPointId])).rows[0];
      if(row&&!links.some(link=>link.place_id===row.sector_id))await this.bumpContainers(client,[row.sector_id]);
    }else await client.query(`UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1 WHERE id=$1`,[destination.boulderId]);
  }

  private routeRecord(row:RouteRow,legs:LegRow[],characteristics:CharacteristicRow[]){
    const subject={kind:"APPROACH_ROUTE" as const,subjectId:row.id};
    const reads=characteristics.map(value=>CharacteristicReadValueSchema.parse({key:value.key,valueSchemaVersion:value.value_schema_version,
      value:value.payload,resolution:"DIRECT",sourceSubject:subject,observedAt:value.observed_at.toISOString()}));
    const active=reads.filter((_value,index)=>characteristics[index]!.status==="ACTIVE");
    active.push(CharacteristicReadValueSchema.parse({key:"APPROACH_DISTANCE",valueSchemaVersion:1,resolution:"DERIVED",
      sourceSubject:subject,value:approachDistanceCharacteristic(Number(row.distance_metres))}));
    return RockdevApproachRouteRecordSchema.parse({routeId:row.id,name:row.name,parkingId:row.parking_id,
      destination:row.destination_access_point_id?{kind:"SECTOR_ACCESS_POINT",accessPointId:row.destination_access_point_id}:
        {kind:"BOULDER",boulderId:row.destination_boulder_id},...(row.estimated_minutes?{estimatedMinutes:row.estimated_minutes}:{}),
      ...(row.notes?{notes:row.notes}:{}),provenance:RockdevAccessProvenanceSchema.parse(row.provenance),geometry:row.geometry,
      legs:legs.map(leg=>({legId:leg.leg_id,from:leg.from_endpoint,to:leg.to_endpoint,direction:leg.direction,geometry:leg.geometry})),
      distanceMetres:Number(row.distance_metres),characteristics:active.sort((a,b)=>a.key.localeCompare(b.key)),
      staleCharacteristics:reads.filter((_value,index)=>characteristics[index]!.status==="STALE"),
      aggregateRevision:Number(row.aggregate_revision),geometryRevision:Number(row.geometry_revision),availability:row.availability});
  }

  private endpointIdentity(endpoint:RockdevApproachEndpoint){return endpoint.kind==="PARKING"?`PARKING:${endpoint.parkingId}`:
    endpoint.kind==="BOULDER"?`BOULDER:${endpoint.boulderId}`:`SECTOR_ACCESS_POINT:${endpoint.accessPointId}`;}
  private samePoint(left:readonly number[],right:readonly number[]){return left[0]===right[0]&&left[1]===right[1];}
  private parkingSql(suffix:string){return `SELECT parking.id,parking.name,ST_AsGeoJSON(parking.location,15)::jsonb location,
    parking.capacity,parking.notes,parking.provenance,parking.aggregate_revision,parking.geometry_revision,parking.created_by,
    parking.created_at,parking.updated_at,parking.tombstoned_at FROM rockdev.access_parkings parking ${suffix}`;}
  private accessPointSql(suffix:string){return `SELECT point.id,point.sector_id,point.name,ST_AsGeoJSON(point.location,15)::jsonb location,
    point.notes,point.provenance,point.aggregate_revision,point.geometry_revision,point.created_by,point.created_at,point.updated_at,
    point.tombstoned_at FROM rockdev.sector_access_points point ${suffix}`;}
  private routeSql(suffix:string){return `SELECT route.id,route.name,route.parking_id,route.destination_access_point_id,
    route.destination_boulder_id,route.estimated_minutes,route.notes,route.provenance,ST_AsGeoJSON(route.geometry)::jsonb geometry,
    route.distance_metres,route.availability,route.aggregate_revision,route.geometry_revision,route.created_by,route.created_at,
    route.updated_at,route.tombstoned_at FROM rockdev.approach_routes route ${suffix}`;}
  private legsSql(suffix:string){return `SELECT route_id,leg_id,sequence,from_endpoint,to_endpoint,direction::text,
    ST_AsGeoJSON(geometry)::jsonb geometry FROM rockdev.approach_route_legs ${suffix}`;}
}
