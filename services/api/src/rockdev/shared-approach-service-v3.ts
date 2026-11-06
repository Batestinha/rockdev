import type {ClimbingAccess} from './climbing-access.js';
import {retainPathSections} from './path-section-service.js';
import {normalizePathTopology} from './path-network-service.js';
import {bindApproachSectors} from './approach-endpoint-service.js';
import {automaticPathName,retainedAutomaticName} from './automatic-path-name.js';
import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {
  ApproachCreateRequestV3Schema,ApproachIdentityPatchV3Schema,ApproachMembershipPatchV3Schema,
  ApproachMutationResponseV3Schema,ApproachPathPatchV3Schema,ApproachQueryV3Schema,ApproachRecordV3Schema,
  ApproachRetireV3Schema,ApproachSegmentPatchV3Schema,RockdevAccessPlaceResponseV3Schema,
  RockdevHistoricalApproachV3Schema,RockdevParkingContextV3Schema,RockdevParkingCreateRequestV3Schema,
  RockdevParkingRetireRequestV3Schema,RockdevParkingUpdateRequestV3Schema,SectorApproachPreferencesV3Schema,
  RockdevOfflineApproachContextV3Schema,
  approachComponentIdentity,canonicalJson,connectApproachParkingV3,createApproachRecordV3,editApproachIdentityV3,
  editApproachMembershipV3,editApproachPathV3,editApproachSegmentV3,matchesApproachPathFiltersV3,
  requireApproachOwnerContextV3,retireApproachV3,type ApproachOwnerContextV3Schema,type ApproachRecordV3,
  type ApproachSection,
} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {ApproachNetworkService} from './approach-network-service.js';
import {RockdevAccessRouteService} from './access-route-service.js';
import {RockdevSharedApproachError,approachConflict} from './shared-approach-model.js';

type MutationResponse=z.infer<typeof ApproachMutationResponseV3Schema>;
type Context=z.infer<typeof ApproachOwnerContextV3Schema>;
type Mutation={mutationId:string;observedAt:string};
type Stored={record:ApproachRecordV3;revision:number};
type OwnerRow={approach_id:string;sector_id:string;path_id:string;membership_revision:string;
  preference_tier:string|null;preference_revision:string;minimum_tier:string|null};
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
const associationKey=(sectorId:string,pathId:string)=>`${sectorId}:${pathId}`;

export class RockdevSharedApproachServiceV3{
  private readonly legacy:RockdevAccessRouteService;
  constructor(private readonly pool:DatabasePool,private readonly network:ApproachNetworkService,private readonly climbing?:ClimbingAccess){
    this.legacy=new RockdevAccessRouteService(pool);
  }

  async forPlace(actorUserId:string,placeId:string,rawQuery:unknown={}){
    if(this.climbing)return this.climbing.forPlace(actorUserId,placeId,rawQuery);
    const query=ApproachQueryV3Schema.parse({characteristicFilters:[],...rawQuery as object}),client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=8000');
      await this.requireV3Read(client);
      const place=(await client.query<{kind:string}>(`SELECT kind::text FROM rockdev.development_place_containers
        WHERE id=$1 AND tombstoned_at IS NULL UNION ALL SELECT 'BOULDER' FROM rockdev.boulders
        WHERE id=$1 AND place_epoch=2 AND tombstoned_at IS NULL`,[placeId])).rows[0];
      if(!place)throw new RockdevSharedApproachError('resource_not_found','Place was not found');
      const legacy=await this.legacy.forPlace(placeId,{},client),approaches:ApproachRecordV3[]=[];
      const history=legacy.routes.length?(await client.query<{route_id:string;disposition:string;approach_id:string|null}>(`
        SELECT migration.route_id,migration.disposition,reassignment.approach_id
        FROM rockdev.legacy_approach_migrations migration
        LEFT JOIN rockdev.legacy_approach_reassignments reassignment ON reassignment.route_id=migration.route_id
        WHERE migration.route_id=ANY($1::uuid[]) AND migration.disposition<>'CONVERTED' ORDER BY migration.route_id`,
        [legacy.routes.map(route=>route.routeId)])).rows:[];
      if(place.kind==='SECTOR'){
        const rows=(await client.query<{payload:unknown}>(`SELECT DISTINCT approach.id,approach.payload
          FROM rockdev.shared_approaches approach JOIN rockdev.shared_approach_owners owner ON owner.approach_id=approach.id
          WHERE owner.sector_id=$1 AND owner.retired_at IS NULL AND approach.retired_at IS NULL
            AND approach.access_schema_version=3 ORDER BY approach.id LIMIT 1001`,[placeId])).rows;
        if(rows.length>1000)throw new Error('Sector exceeds the bounded approach read limit');
        for(const row of rows){const record=await this.hydrate(client,ApproachRecordV3Schema.parse(row.payload));
          record.name??=await retainedAutomaticName(client,'APPROACH',record.approachId)??null;
          const pathIds=new Set(record.owners.filter(owner=>owner.sectorId===placeId&&!owner.retiredAt).map(owner=>owner.pathId));
          if(record.paths.some(path=>pathIds.has(path.pathId)&&matchesApproachPathFiltersV3(path,query.characteristicFilters)))approaches.push(record);}
      }
      const radius=(await client.query<{snap_radius_metres:number}>(`SELECT snap_radius_metres
        FROM rockdev.account_approach_preferences WHERE actor_user_id=$1`,[actorUserId])).rows[0]?.snap_radius_metres??10;
      const pref=place.kind==='SECTOR'?(await client.query<{revision:string}>(`SELECT revision::text
        FROM rockdev.sector_approach_preferences WHERE sector_id=$1`,[placeId])).rows[0]?.revision??'1':null;
      const response=RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',placeId,placeKind:place.kind,
        parkings:legacy.parkings,approaches,historicalRoutes:history.map(item=>RockdevHistoricalApproachV3Schema.parse({
          route:legacy.routes.find(route=>route.routeId===item.route_id),disposition:item.disposition,
          ...(item.approach_id?{reassignedApproachId:item.approach_id}:{})})),ownerContext:this.context(approaches),
        network:await this.network.current(client),snapRadiusMetres:radius,preferenceRevision:pref===null?null:Number(pref)});
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async parkingContext(parkingId:string,actorUserId?:string){
    if(this.climbing){if(!actorUserId)throw new Error('Original actor is required');return this.climbing.parkingContext(actorUserId,parkingId);}
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await this.requireV3Read(client);
      const parking=(await client.query<{aggregate_revision:string}>(`SELECT aggregate_revision::text FROM rockdev.access_parkings
        WHERE id=$1 AND tombstoned_at IS NULL`,[parkingId])).rows[0];
      if(!parking)throw new RockdevSharedApproachError('resource_not_found','The active parking was not found');
      const rows=(await client.query<{sector_id:string;approach_id:string;path_id:string;membership_revision:string;
        preference_revision:string;geometry_revision:string;name:string}>(`SELECT owner.sector_id,owner.approach_id,owner.path_id,
        owner.membership_revision::text,coalesce(preference.revision,1)::text preference_revision,
        path.value->>'geometryRevision' geometry_revision,sector.name
        FROM rockdev.shared_approaches approach
        JOIN rockdev.shared_approach_owners owner ON owner.approach_id=approach.id AND owner.retired_at IS NULL
        JOIN rockdev.development_place_containers sector ON sector.id=owner.sector_id
        LEFT JOIN rockdev.sector_approach_preferences preference ON preference.sector_id=owner.sector_id
        CROSS JOIN LATERAL jsonb_array_elements(approach.payload->'paths') path(value)
        WHERE approach.retired_at IS NULL AND approach.access_schema_version=3 AND approach.parking_id=$1
          AND path.value->>'pathId'=owner.path_id::text ORDER BY owner.approach_id,owner.sector_id,owner.path_id LIMIT 4097`,[parkingId])).rows;
      if(rows.length>4096)throw new RockdevSharedApproachError('missing_owner_context','This parking affects more than 4096 Sector/path associations');
      const names=new Map(rows.map(row=>[row.sector_id,row.name]));
      const response=RockdevParkingContextV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',parkingId,
        parkingRevision:Number(parking.aggregate_revision),sectorNames:[...names].map(([sectorId,name])=>({sectorId,name})),
        ownerContext:rows.map(row=>({sectorId:row.sector_id,approachId:row.approach_id,pathId:row.path_id,
          geometryRevision:Number(row.geometry_revision),membershipRevision:Number(row.membership_revision),
          preferenceRevision:Number(row.preference_revision)}))});
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }

  async radius(actorUserId:string,radiusMetres:number){
    const radius=z.number().finite().min(1).max(100).parse(radiusMetres);
    await this.pool.query(`INSERT INTO rockdev.account_approach_preferences(actor_user_id,snap_radius_metres) VALUES($1,$2)
      ON CONFLICT(actor_user_id) DO UPDATE SET snap_radius_metres=$2`,[actorUserId,radius]);
    return {snapRadiusMetres:radius};
  }

  async offlineContext(actorUserId:string,sectorIds:string[],client:PoolClient){
    if(this.climbing)return this.climbing.offlineContext(actorUserId,sectorIds,client);
    await this.requireV3Read(client);
    const rows=(await client.query<{payload:unknown}>(`SELECT approach.payload FROM rockdev.shared_approaches approach
      WHERE approach.retired_at IS NULL AND approach.access_schema_version=3 AND EXISTS(
        SELECT 1 FROM rockdev.shared_approach_owners owner WHERE owner.approach_id=approach.id
          AND owner.retired_at IS NULL AND owner.sector_id=ANY($1::uuid[])) ORDER BY approach.id LIMIT 10001`,[sectorIds])).rows;
    if(rows.length>10000)throw new Error('Approaches exceed the bounded offline snapshot');
    const approaches:ApproachRecordV3[]=[];
    for(const row of rows){const record=await this.hydrate(client,ApproachRecordV3Schema.parse(row.payload));
      record.name??=await retainedAutomaticName(client,'APPROACH',record.approachId)??null;approaches.push(record);}
    const {parkings}=await this.legacy.snapshotEndpoints(client);
    const sectorPreferences=(await client.query<{sector_id:string;revision:string}>(`SELECT sector_id,revision::text
      FROM rockdev.sector_approach_preferences WHERE sector_id=ANY($1::uuid[]) ORDER BY sector_id`,[sectorIds])).rows;
    const bindings=new Map<string,{releaseId:string;manifestSha256:string}>(),current=await this.network.current(client);
    if(current)bindings.set(current.releaseId,current);
    for(const approach of approaches)for(const segment of approach.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      const old=bindings.get(section.network.releaseId);if(old&&old.manifestSha256!==section.network.manifestSha256)
        throw new Error('Approach release has conflicting pinned manifests');bindings.set(section.network.releaseId,section.network);}
    const networkReleases=[];
    for(const binding of bindings.values())networkReleases.push({binding,manifest:(await this.network.manifest(binding.releaseId,binding.manifestSha256,client)).manifest});
    const radius=(await client.query<{snap_radius_metres:number}>(`SELECT snap_radius_metres FROM rockdev.account_approach_preferences
      WHERE actor_user_id=$1`,[actorUserId])).rows[0]?.snap_radius_metres??10;
    return RockdevOfflineApproachContextV3Schema.parse({approaches,parkings,ownerContext:this.context(approaches),networkReleases,
      currentNetwork:current,snapRadiusMetres:radius,sectorPreferences:sectorIds.map(sectorId=>({sectorId,
        revision:Number(sectorPreferences.find(preference=>preference.sector_id===sectorId)?.revision??1)}))});
  }

  async create(actorUserId:string,input:z.infer<typeof ApproachCreateRequestV3Schema>){
    const request=ApproachCreateRequestV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'CREATE',request});
    return this.mutation(actorUserId,'APPROACH',request.approachId,request,async client=>{
      if((await client.query(`SELECT 1 FROM rockdev.shared_approaches WHERE id=$1`,[request.approachId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','Approach identity already exists');
      let record=createApproachRecordV3(actorUserId,request);
      if(request.legacyRoute){
        const source=(await client.query<{parking_id:string;aggregate_revision:string;geometry_revision:string;geometry:{coordinates:[number,number][]};
          disposition:string;original_payload:{characteristics:{key:string;value_schema_version:number;payload:unknown;basis_geometry_revision:number;
            observed_at:string;observer_user_id:string}[]}}>(`SELECT route.parking_id,route.aggregate_revision::text,route.geometry_revision::text,
          ST_AsGeoJSON(route.geometry,15)::jsonb geometry,migration.disposition,migration.original_payload
          FROM rockdev.approach_routes route JOIN rockdev.legacy_approach_migrations migration ON migration.route_id=route.id
          WHERE route.id=$1 AND route.tombstoned_at IS NULL FOR SHARE OF route`,[request.legacyRoute.routeId])).rows[0];
        if(!source||source.disposition!=='SECTOR_REASSIGNMENT_REQUIRED')
          throw new RockdevSharedApproachError('resource_unavailable','Only retained Boulder approach history can be reassigned');
        if(Number(source.aggregate_revision)!==request.legacyRoute.expectedRevision)approachConflict('The historical approach revision changed');
        if(source.parking_id!==record.parkingId)throw new RockdevSharedApproachError('invalid_endpoint','Historical reassignment retains its parking');
        this.requireHistoricalGeometry(record,source.geometry.coordinates);
        const path=record.paths[0]!;path.geometryRevision=Number(source.geometry_revision)+1;
        path.characteristics=source.original_payload.characteristics.map(value=>({key:value.key as 'APPROACH_STEEPNESS'|'APPROACH_SAFETY',
          valueSchemaVersion:1 as const,value:value.payload as {stars:1|2|3},geometryRevision:Number(value.basis_geometry_revision),
          status:'NEEDS_REVIEW' as const,observedAt:new Date(value.observed_at).toISOString(),actorUserId:value.observer_user_id}));
        record=ApproachRecordV3Schema.parse(record);
      }
      await this.validate(client,record);await this.persist(client,actorUserId,request,record);
      if(request.legacyRoute)await client.query(`INSERT INTO rockdev.legacy_approach_reassignments
        (route_id,approach_id,sector_id,actor_user_id,mutation_id,original_sha256)
        SELECT route_id,$2,$3,$4,$5,original_sha256 FROM rockdev.legacy_approach_migrations WHERE route_id=$1`,
        [request.legacyRoute.routeId,record.approachId,record.owners[0]!.sectorId,actorUserId,request.mutationId]);
      return this.response(request.mutationId,'APPROACH',record.approachId,{identity:1,membership:1});
    });
  }

  async identity(actorUserId:string,approachId:string,input:z.infer<typeof ApproachIdentityPatchV3Schema>){
    const request=ApproachIdentityPatchV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'IDENTITY',id:approachId,request});
    return this.mutation(actorUserId,'APPROACH',approachId,request,async client=>{
      const current=await this.load(client,approachId),base=editApproachIdentityV3(current.record,request);
      const record=base.parkingId===null||base.parkingId===current.record.parkingId?base:connectApproachParkingV3(base,base.paths.map(path=>path.pathId),
        await this.parkingCoordinate(client,base.parkingId),pathId=>approachComponentIdentity(request.mutationId,`parking:${base.approachId}:${pathId}`));
      await this.validate(client,record);await this.persist(client,actorUserId,request,record,current.revision);
      return this.response(request.mutationId,'APPROACH',approachId,{identity:record.identityRevision,membership:record.membershipRevision});
    });
  }

  async segment(actorUserId:string,approachId:string,segmentId:string,input:z.infer<typeof ApproachSegmentPatchV3Schema>){
    const request=ApproachSegmentPatchV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'SEGMENT',id:approachId,segmentId,request});
    return this.mutation(actorUserId,'SEGMENT',segmentId,{...request,approachId},async client=>{
      const current=await this.load(client,approachId),result=editApproachSegmentV3(current.record,segmentId,request);
      await this.validate(client,result.record);await this.persist(client,actorUserId,request,result.record,current.revision);
      return {...this.response(request.mutationId,'SEGMENT',segmentId,this.pathRevisions(result.record,
        result.forkedPathIds.length?result.forkedPathIds:request.selectedOwners.map(owner=>owner.pathId))),
        ...result.forkedSegmentId?{forkedSegmentId:result.forkedSegmentId}:{},...result.forkedPathIds.length?{forkedPathIds:result.forkedPathIds}:{}};
    });
  }

  async path(actorUserId:string,approachId:string,pathId:string,input:z.infer<typeof ApproachPathPatchV3Schema>){
    const request=ApproachPathPatchV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'PATH',id:approachId,pathId,request});
    return this.mutation(actorUserId,'PATH',pathId,{...request,approachId},async client=>{
      const current=await this.load(client,approachId),result=editApproachPathV3(current.record,pathId,actorUserId,request);
      await this.validate(client,result.record);await this.persist(client,actorUserId,request,result.record,current.revision);
      return {...this.response(request.mutationId,'PATH',result.pathId,this.pathRevisions(result.record,[result.pathId])),
        ...result.forkedPathId?{forkedPathId:result.forkedPathId,forkedPathIds:[result.forkedPathId]}:{}};
    });
  }

  async owners(actorUserId:string,approachId:string,input:z.infer<typeof ApproachMembershipPatchV3Schema>){
    const request=ApproachMembershipPatchV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'OWNERS',id:approachId,request});
    return this.mutation(actorUserId,'OWNERS',approachId,request,async client=>{
      const current=await this.load(client,approachId),record=editApproachMembershipV3(current.record,actorUserId,request);
      await this.validate(client,record);await this.persist(client,actorUserId,request,record,current.revision);
      return this.response(request.mutationId,'OWNERS',approachId,{membership:record.membershipRevision});
    });
  }

  async retire(actorUserId:string,approachId:string,input:z.infer<typeof ApproachRetireV3Schema>){
    const request=ApproachRetireV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'RETIRE',id:approachId,request});
    return this.mutation(actorUserId,'APPROACH',approachId,{...request,action:'RETIRE'},async client=>{
      const current=await this.load(client,approachId),record=retireApproachV3(current.record,request,new Date().toISOString());
      await this.persist(client,actorUserId,request,record,current.revision,request.reason);
      return this.response(request.mutationId,'APPROACH',approachId,{identity:record.identityRevision,membership:record.membershipRevision});
    });
  }

  async preferences(actorUserId:string,sectorId:string,input:z.infer<typeof SectorApproachPreferencesV3Schema>){
    const request=SectorApproachPreferencesV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'PREFERENCES',id:sectorId,request});
    return this.mutation(actorUserId,'PREFERENCES',sectorId,request,async client=>{
      await this.lockSectors(client,[sectorId]);
      const current=(await client.query<{revision:string}>(`SELECT revision::text FROM rockdev.sector_approach_preferences
        WHERE sector_id=$1 FOR UPDATE`,[sectorId])).rows[0]!;
      if(Number(current.revision)!==request.expectedRevision)approachConflict('Sector preferences changed; compare the saved ranking');
      const rows=(await client.query<{approach_id:string;path_id:string}>(`SELECT approach_id,path_id FROM rockdev.shared_approach_owners
        WHERE sector_id=$1 AND retired_at IS NULL ORDER BY approach_id,path_id FOR UPDATE`,[sectorId])).rows;
      const actual=rows.map(row=>`${row.approach_id}:${row.path_id}`),requested=request.preferences.map(item=>`${item.approachId}:${item.pathId}`).sort();
      if(canonicalJson(actual)!==canonicalJson(requested))throw new RockdevSharedApproachError('invalid_membership',
        'Preference updates must cover every current approach/path option in this Sector');
      for(const preference of request.preferences)await client.query(`UPDATE rockdev.shared_approach_owners SET preference_tier=$4
        WHERE sector_id=$1 AND approach_id=$2 AND path_id=$3 AND retired_at IS NULL`,
        [sectorId,preference.approachId,preference.pathId,preference.tier]);
      const revision=request.expectedRevision+1;
      await client.query(`UPDATE rockdev.sector_approach_preferences SET revision=$2 WHERE sector_id=$1`,[sectorId,revision]);
      await client.query(`INSERT INTO rockdev.sector_approach_preference_revisions
        (sector_id,revision,key_version,actor_user_id,mutation_id,preferences) VALUES($1,$2,2,$3,$4,$5::jsonb)`,
        [sectorId,revision,actorUserId,request.mutationId,canonicalJson(request.preferences)]);
      await this.bumpPlaces(client,[sectorId]);return this.response(request.mutationId,'PREFERENCES',sectorId,{preference:revision});
    });
  }

  async createParking(actorUserId:string,input:z.infer<typeof RockdevParkingCreateRequestV3Schema>){
    const request=RockdevParkingCreateRequestV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'CREATE_PARKING',request});
    return this.mutation(actorUserId,'PARKING',request.parkingId,request,async client=>{
      await this.requireParkingPlaces(client,request.placeIds);
      if((await client.query(`SELECT 1 FROM rockdev.access_parkings WHERE id=$1`,[request.parkingId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','Parking identity already exists');
      const name=request.name??await automaticPathName(client,'PARKING',request.parkingId,await this.servedSectors(client,request.placeIds),request.location.coordinates);
      await client.query(`INSERT INTO rockdev.access_parkings(id,name,location,capacity,notes,provenance,created_by)
        VALUES($1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),$4,$5,$6::jsonb,$7)`,[request.parkingId,name,
        canonicalJson(request.location),request.capacity??null,request.notes??null,canonicalJson(request.provenance),actorUserId]);
      for(const placeId of request.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by)
        VALUES($1,$2,$3)`,[request.parkingId,placeId,actorUserId]);
      await this.bumpPlaces(client,await this.servedSectors(client,request.placeIds));
      return this.response(request.mutationId,'PARKING',request.parkingId,{parking:1,geometry:1});
    });
  }

  async updateParking(actorUserId:string,parkingId:string,input:z.infer<typeof RockdevParkingUpdateRequestV3Schema>){
    const request=RockdevParkingUpdateRequestV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'UPDATE_PARKING',id:parkingId,request});
    return this.mutation(actorUserId,'PARKING',parkingId,request,async client=>{
      const old=(await client.query<{aggregate_revision:string;geometry_revision:string;location:unknown;tombstoned_at:Date|null}>(`
        SELECT aggregate_revision::text,geometry_revision::text,ST_AsGeoJSON(location,15)::jsonb location,tombstoned_at
        FROM rockdev.access_parkings WHERE id=$1 FOR UPDATE`,[parkingId])).rows[0];
      if(!old||old.tombstoned_at)throw new RockdevSharedApproachError('resource_unavailable','Parking is unavailable');
      if(Number(old.aggregate_revision)!==request.expectedRevision)approachConflict('Parking changed; compare the saved draft');
      await this.requireParkingPlaces(client,request.placeIds);
      const links=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links
        WHERE parking_id=$1 ORDER BY place_id`,[parkingId])).rows.map(row=>row.place_id);
      const moved=canonicalJson(old.location)!==canonicalJson(request.location),relinked=canonicalJson(links)!==canonicalJson([...request.placeIds].sort());
      const records=await this.affected(client,parkingId);
      if(moved||relinked)for(const current of records)requireApproachOwnerContextV3(current.record,
        current.record.owners.map(owner=>({sectorId:owner.sectorId,pathId:owner.pathId})),request.ownerContext,true);
      const name=request.name??await automaticPathName(client,'PARKING',parkingId,await this.servedSectors(client,request.placeIds),request.location.coordinates);
      await client.query(`UPDATE rockdev.access_parkings SET name=$2,location=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
        capacity=$4,notes=$5,provenance=$6::jsonb,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+$7 WHERE id=$1`,
        [parkingId,name,canonicalJson(request.location),request.capacity??null,request.notes??null,canonicalJson(request.provenance),moved?1:0]);
      if(relinked){
        const removed=links.filter(id=>!request.placeIds.includes(id)),added=request.placeIds.filter(id=>!links.includes(id));
        for(const placeId of removed)await this.parkingDecision(client,parkingId,placeId,'SUPPRESS',actorUserId,request.mutationId,'Manual parking link removal');
        for(const placeId of added)await this.parkingDecision(client,parkingId,placeId,'ALLOW',actorUserId,request.mutationId,'Manual parking link addition');
        await client.query(`DELETE FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[parkingId]);
        for(const placeId of request.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by)
          VALUES($1,$2,$3)`,[parkingId,placeId,actorUserId]);
      }
      if(moved||relinked)for(const current of records){const record=moved?connectApproachParkingV3(current.record,
          current.record.paths.map(path=>path.pathId),request.location.coordinates,
          pathId=>approachComponentIdentity(request.mutationId,`parking:${current.record.approachId}:${pathId}`)):current.record;
        await this.validate(client,record);if(moved)await this.persist(client,actorUserId,request,record,current.revision);}
      await this.bumpPlaces(client,await this.servedSectors(client,[...links,...request.placeIds]));
      return this.response(request.mutationId,'PARKING',parkingId,{parking:request.expectedRevision+1,
        geometry:Number(old.geometry_revision)+(moved?1:0)});
    });
  }

  async retireParking(actorUserId:string,parkingId:string,input:z.infer<typeof RockdevParkingRetireRequestV3Schema>){
    const request=RockdevParkingRetireRequestV3Schema.parse(input);
    if(this.climbing)return this.climbing.command(actorUserId,{operation:'RETIRE_PARKING',id:parkingId,request});
    return this.mutation(actorUserId,'PARKING',parkingId,{...request,action:'RETIRE'},async client=>{
      const old=(await client.query<{aggregate_revision:string;tombstoned_at:Date|null}>(`SELECT aggregate_revision::text,tombstoned_at
        FROM rockdev.access_parkings WHERE id=$1 FOR UPDATE`,[parkingId])).rows[0];
      if(!old||old.tombstoned_at)throw new RockdevSharedApproachError('resource_unavailable','Parking is unavailable');
      if(Number(old.aggregate_revision)!==request.expectedRevision)approachConflict('Parking changed; reload before retiring');
      if((await client.query(`SELECT 1 FROM rockdev.shared_approaches WHERE parking_id=$1 AND retired_at IS NULL LIMIT 1`,[parkingId])).rowCount)
        throw new RockdevSharedApproachError('dependent_approaches','Retire or reassign every active approach using this parking first');
      const links=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[parkingId])).rows.map(row=>row.place_id);
      await client.query(`UPDATE rockdev.access_parkings SET aggregate_revision=aggregate_revision+1,tombstoned_at=clock_timestamp(),
        tombstoned_by=$2,tombstone_reason=$3 WHERE id=$1`,[parkingId,actorUserId,request.reason]);
      await this.bumpPlaces(client,await this.servedSectors(client,links));
      return this.response(request.mutationId,'PARKING',parkingId,{parking:request.expectedRevision+1});
    });
  }

  private context(records:ApproachRecordV3[]):Context[]{return records.flatMap(record=>record.owners.filter(owner=>!owner.retiredAt).map(owner=>({
    sectorId:owner.sectorId,approachId:record.approachId,pathId:owner.pathId,
    geometryRevision:record.paths.find(path=>path.pathId===owner.pathId)!.geometryRevision,
    membershipRevision:owner.membershipRevision,preferenceRevision:owner.preferenceRevision})))}
  private response(mutationId:string,resourceKind:MutationResponse['resourceKind'],resourceId:string,revisions:Record<string,number>):MutationResponse{
    return {schemaVersion:3,contract:'topomare.rockdev.access.v3',mutationId,resourceKind,resourceId,revisions,replayed:false};
  }
  private pathRevisions(record:ApproachRecordV3,pathIds:string[]){return Object.fromEntries(record.paths.filter(path=>pathIds.includes(path.pathId)).flatMap(path=>[
    [`geometry:${path.pathId}`,path.geometryRevision],[`notes:${path.pathId}`,path.notesRevision],
    [`characteristics:${path.pathId}`,path.characteristicsRevision]]));}

  private async mutation<T extends Mutation>(actorUserId:string,kind:MutationResponse['resourceKind'],resourceId:string,request:T,
    apply:(client:PoolClient)=>Promise<MutationResponse>){
    const binding={resourceKind:kind,resourceId,request},sha=digest(binding),client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,[`shared-approach-mutation:${actorUserId}:${request.mutationId}`]);
      const receipt=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
        FROM rockdev.shared_approach_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actorUserId,request.mutationId])).rows[0];
      if(receipt){if(receipt.request_sha256!==sha)throw new RockdevSharedApproachError('idempotency_conflict','Mutation identity was reused with different values');
        const response=ApproachMutationResponseV3Schema.parse(receipt.response_payload);await client.query('COMMIT');return {...response,replayed:true};}
      const runtime=(await client.query<{enabled:boolean;write_contract_version:number}>(`SELECT enabled,write_contract_version
        FROM rockdev.shared_approach_runtime_state WHERE singleton`)).rows[0];
      if(!runtime?.enabled)throw new RockdevSharedApproachError('resource_unavailable','Shared approach editing is not enabled');
      if(runtime.write_contract_version!==3)throw new RockdevSharedApproachError('upgrade_required','Access v3 writes are not active');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v3',0))");
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,[`shared-approach-resource:${kind}:${resourceId}`]);
      const response=ApproachMutationResponseV3Schema.parse(await apply(client));
      await client.query(`INSERT INTO rockdev.shared_approach_mutations(actor_user_id,mutation_id,resource_kind,resource_id,
        request_sha256,request_payload,response_payload,observed_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)`,
        [actorUserId,request.mutationId,kind,resourceId,sha,canonicalJson(binding),canonicalJson(response),request.observedAt]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
        VALUES($1,'rockdev-api','rockdev.shared_approach.v3.mutated',$2,$3,$4::jsonb)`,[actorUserId,`rockdev.${kind.toLowerCase()}`,resourceId,
          canonicalJson({mutationId:request.mutationId,requestSha256:sha,revisions:response.revisions})]);
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }

  private async requireV3Read(client:PoolClient){const version=(await client.query<{version:number}>(`
    SELECT read_contract_version version FROM rockdev.shared_approach_runtime_state WHERE singleton`)).rows[0]?.version;
    if(version!==3)throw new RockdevSharedApproachError('resource_unavailable','Entry-free access v3 is not active');}
  private async load(client:PoolClient,approachId:string):Promise<Stored>{
    const row=(await client.query<{payload:unknown;record_revision:string;retired_at:Date|null;access_schema_version:number}>(`
      SELECT payload,record_revision::text,retired_at,access_schema_version FROM rockdev.shared_approaches WHERE id=$1 FOR UPDATE`,[approachId])).rows[0];
    if(!row)throw new RockdevSharedApproachError('resource_not_found','Shared approach was not found');
    if(row.retired_at)throw new RockdevSharedApproachError('resource_unavailable','Shared approach is retired');
    if(row.access_schema_version!==3)throw new RockdevSharedApproachError('upgrade_required','This approach has not been upgraded to access v3');
    return {record:await this.hydrate(client,ApproachRecordV3Schema.parse(row.payload)),revision:Number(row.record_revision)};
  }
  private async hydrate(client:PoolClient,record:ApproachRecordV3){
    const rows=(await client.query<OwnerRow>(`SELECT owner.approach_id,owner.sector_id,owner.path_id,owner.membership_revision::text,
      owner.preference_tier::text,coalesce(preference.revision,1)::text preference_revision,
      (SELECT min(other.preference_tier)::text FROM rockdev.shared_approach_owners other
        JOIN rockdev.shared_approaches active ON active.id=other.approach_id AND active.retired_at IS NULL
        WHERE other.sector_id=owner.sector_id AND other.retired_at IS NULL) minimum_tier
      FROM rockdev.shared_approach_owners owner
      LEFT JOIN rockdev.sector_approach_preferences preference ON preference.sector_id=owner.sector_id
      WHERE owner.approach_id=$1 AND owner.retired_at IS NULL ORDER BY owner.sector_id,owner.path_id`,[record.approachId])).rows;
    return bindApproachSectors(client,ApproachRecordV3Schema.parse({...record,owners:rows.map(row=>({approachId:record.approachId,sectorId:row.sector_id,pathId:row.path_id,
      membershipRevision:Number(row.membership_revision),preferenceTier:row.preference_tier===null?null:Number(row.preference_tier),
      preferenceRevision:Number(row.preference_revision),preferred:row.preference_tier!==null&&row.preference_tier===row.minimum_tier}))}),undefined,true);
  }
  private async affected(client:PoolClient,parkingId:string){
    const rows=(await client.query<{payload:unknown;record_revision:string}>(`SELECT payload,record_revision::text FROM rockdev.shared_approaches
      WHERE retired_at IS NULL AND access_schema_version=3 AND parking_id=$1 ORDER BY id LIMIT 4097 FOR UPDATE`,[parkingId])).rows;
    if(rows.length>4096)throw new RockdevSharedApproachError('missing_owner_context','This parking affects more than 4096 approaches');
    const records:Stored[]=[];for(const row of rows)records.push({record:await this.hydrate(client,ApproachRecordV3Schema.parse(row.payload)),revision:Number(row.record_revision)});
    return records;
  }
  private async parkingCoordinate(client:PoolClient,parkingId:string):Promise<[number,number]>{
    const row=(await client.query<{coordinate:[number,number]}>(`SELECT ST_AsGeoJSON(location,15)::jsonb->'coordinates' coordinate
      FROM rockdev.access_parkings WHERE id=$1 AND tombstoned_at IS NULL FOR SHARE`,[parkingId])).rows[0];
    if(!row)throw new RockdevSharedApproachError('invalid_endpoint','Parking is unavailable');return row.coordinate;
  }
  private async validate(client:PoolClient,record:ApproachRecordV3){
    ApproachRecordV3Schema.parse(record);await this.lockSectors(client,record.owners.map(owner=>owner.sectorId));
    const old=(await client.query<{payload:ApproachRecordV3}>('SELECT payload FROM rockdev.shared_approaches WHERE id=$1',[record.approachId])).rows[0]?.payload;
    await bindApproachSectors(client,record,old);
    const parking=record.parkingId?await this.parkingCoordinate(client,record.parkingId):undefined;
    if(parking)for(const owner of record.owners){const path=record.paths.find(item=>item.pathId===owner.pathId)!;
      const served=(await client.query(`WITH RECURSIVE ancestors(id,parent_id) AS(
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$2
        UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
        SELECT 1 FROM rockdev.access_parking_place_links link JOIN ancestors ON ancestors.id=link.place_id
        WHERE link.parking_id=$1 LIMIT 1`,[record.parkingId,owner.sectorId])).rowCount;
      const first=path.coordinates[0]!;
      if(!served||first[0]!==parking[0]||first[1]!==parking[1])throw new RockdevSharedApproachError('invalid_endpoint',
        'Every complete path must start at its exact parking coordinate and that parking must serve its Sector hierarchy');
    }
    // A saved Follow section is pinned to an immutable network release, so only new or changed sections need verifying.
    const saved=new Set((old?.segments??[]).flatMap(segment=>segment.sections).filter(section=>section.mode==='FOLLOW').map(section=>canonicalJson(section)));
    const pending=new Map(record.segments.flatMap(segment=>segment.sections).flatMap(section=>{
      if(section.mode!=='FOLLOW')return [];const key=canonicalJson(section);return saved.has(key)?[]:[[key,section] as const];}));
    try{await this.network.validateAll([...pending.values()]);}catch(error){if(error instanceof RockdevSharedApproachError)throw error;
      throw new RockdevSharedApproachError('invalid_geometry',error instanceof Error?error.message:'Network evidence is invalid');}
  }
  private async lockSectors(client:PoolClient,sectorIds:string[],requireActive=true){
    const ids=[...new Set(sectorIds)].sort();
    const rows=(await client.query(`SELECT id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
      AND kind='SECTOR' AND (NOT $2 OR (tombstoned_at IS NULL AND lifecycle<>'ARCHIVED')) ORDER BY id FOR UPDATE`,[ids,requireActive])).rows;
    if(rows.length!==ids.length)throw new RockdevSharedApproachError('invalid_place','Only active Sectors can own approaches');
    for(const id of ids){await client.query(`INSERT INTO rockdev.sector_approach_preferences(sector_id) VALUES($1) ON CONFLICT DO NOTHING`,[id]);
      await client.query(`SELECT sector_id FROM rockdev.sector_approach_preferences WHERE sector_id=$1 FOR UPDATE`,[id]);}
  }
  private async requireParkingPlaces(client:PoolClient,placeIds:string[]){
    const ids=[...new Set(placeIds)].sort(),rows=(await client.query<{id:string}>(`SELECT id FROM rockdev.development_place_containers
      WHERE id=ANY($1::uuid[]) AND kind IN('SECTOR','AREA') AND tombstoned_at IS NULL AND lifecycle<>'ARCHIVED' ORDER BY id FOR UPDATE`,[ids])).rows;
    if(rows.length!==ids.length)throw new RockdevSharedApproachError('invalid_place','Parking can serve only active Sector or Area places');
  }
  private async servedSectors(client:PoolClient,placeIds:string[]){
    if(!placeIds.length)return [];
    return (await client.query<{id:string}>(`WITH RECURSIVE descendants(id,kind) AS(
      SELECT id,kind::text FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
      UNION ALL SELECT child.id,child.kind::text FROM rockdev.development_place_containers child
        JOIN descendants parent ON child.parent_id=parent.id WHERE child.tombstoned_at IS NULL)
      SELECT DISTINCT id FROM descendants WHERE kind='SECTOR' ORDER BY id`,[[...new Set(placeIds)]])).rows.map(row=>row.id);
  }
  private async bumpPlaces(client:PoolClient,placeIds:string[]){if(placeIds.length)await client.query(`UPDATE rockdev.development_place_containers
    SET aggregate_revision=aggregate_revision+1,updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])`,[[...new Set(placeIds)]]);}
  private async parkingDecision(client:PoolClient,parkingId:string,placeId:string,decision:'SUPPRESS'|'ALLOW',actor:string,mutationId:string,reason:string){
    await client.query(`INSERT INTO rockdev.access_parking_link_decisions
      (decision_id,parking_id,place_id,decision,actor_user_id,mutation_id,reason) VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [randomUUID(),parkingId,placeId,decision,actor,mutationId,reason]);
  }
  private requireHistoricalGeometry(record:ApproachRecordV3,original:readonly [number,number][]){
    const path=record.paths[0]!,same=(a:readonly number[],b:readonly number[])=>a[0]===b[0]&&a[1]===b[1];
    const offset=same(path.coordinates[0]!,original[0]!)?0:1,suffix=path.coordinates.length-offset-original.length;
    if(record.paths.length!==1||suffix<0||suffix>1||original.length<2||original.some((point,index)=>!path.coordinates[offset+index]||
      !same(point,path.coordinates[offset+index]!))||record.segments.some(segment=>segment.sections.some(section=>section.mode!=='FREE')))
      throw new RockdevSharedApproachError('invalid_geometry','Reassignment must preserve the exact historical path with an optional parking connector');
  }
  private async persist(client:PoolClient,actor:string,mutation:Mutation,record:ApproachRecordV3,previousRevision?:number,reason?:string){
    const before=previousRevision?(await client.query<{payload:ApproachRecordV3}>(`SELECT payload FROM rockdev.shared_approaches WHERE id=$1`,
      [record.approachId])).rows[0]!.payload:undefined;
    for(const segment of record.segments)if(!before?.segments.some(s=>s.segmentId===segment.segmentId&&s.revision===segment.revision))await normalizePathTopology(client,segment.sections);
    const sectors=[...new Set([...record.owners.map(owner=>owner.sectorId),...(before?.owners.map(owner=>owner.sectorId)??[])])];
    await this.lockSectors(client,sectors,false);const revision=(previousRevision??0)+1;
    if(record.name===null&&(!before||record.identityRevision!==before.identityRevision))record.name=await automaticPathName(client,'APPROACH',record.approachId,
      record.owners.filter(owner=>!owner.retiredAt).map(owner=>owner.sectorId),undefined,record.parkingId);
    if(previousRevision)await client.query(`UPDATE rockdev.shared_approaches SET parking_id=$2,record_revision=$3,payload=$4::jsonb,
      retired_at=$5,retirement_reason=$6 WHERE id=$1`,[record.approachId,record.parkingId,revision,canonicalJson(record),record.retiredAt??null,reason??null]);
    else await client.query(`INSERT INTO rockdev.shared_approaches(id,parking_id,payload,created_by,access_schema_version)
      VALUES($1,$2,$3::jsonb,$4,3)`,[record.approachId,record.parkingId,canonicalJson(record),actor]);
    await retainPathSections(client,actor,mutation.mutationId,record.segments.flatMap(s=>s.sections),{kind:'APPROACH',id:record.approachId,revision});
    const active=new Set(record.retiredAt?[]:record.owners.map(owner=>associationKey(owner.sectorId,owner.pathId)));
    const existing=(await client.query<{sector_id:string;path_id:string}>(`SELECT sector_id,path_id FROM rockdev.shared_approach_owners
      WHERE approach_id=$1 AND retired_at IS NULL FOR UPDATE`,[record.approachId])).rows;
    for(const owner of existing)if(!active.has(associationKey(owner.sector_id,owner.path_id)))await client.query(`UPDATE rockdev.shared_approach_owners
      SET retired_at=clock_timestamp(),retirement_kind='USER' WHERE approach_id=$1 AND sector_id=$2 AND path_id=$3`,[record.approachId,owner.sector_id,owner.path_id]);
    if(!record.retiredAt)for(const owner of record.owners)await client.query(`INSERT INTO rockdev.shared_approach_owners
      (approach_id,sector_id,path_id,membership_revision,preference_tier) VALUES($1,$2,$3,$4,$5)
      ON CONFLICT(approach_id,sector_id,path_id) DO UPDATE SET membership_revision=$4,preference_tier=$5,retired_at=NULL,retirement_kind=NULL`,
      [record.approachId,owner.sectorId,owner.pathId,owner.membershipRevision,owner.preferenceTier]);
    const current=record.retiredAt?record:await this.hydrate(client,record),bytes=canonicalJson(current);
    await client.query(`INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[record.approachId,revision,actor,mutation.mutationId,bytes,digest(current)]);
    const component=async(kind:string,id:string,number:number,payload:unknown)=>{const sha=digest(payload),value=canonicalJson(payload);
      const inserted=(await client.query<{payload_sha256:string}>(`INSERT INTO rockdev.shared_approach_component_revisions
        (approach_id,component_kind,component_id,revision,representation_version,payload,payload_sha256,actor_user_id,mutation_id)
        VALUES($1,$2,$3,$4,3,$5::jsonb,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING payload_sha256`,
        [record.approachId,kind,id,number,value,sha,actor,mutation.mutationId])).rows[0];
      const retained=inserted??(await client.query<{payload_sha256:string}>(`SELECT payload_sha256 FROM rockdev.shared_approach_component_revisions
        WHERE approach_id=$1 AND component_kind=$2 AND component_id=$3 AND revision=$4 AND representation_version=3`,
        [record.approachId,kind,id,number])).rows[0];
      if(retained?.payload_sha256!==sha)throw new RockdevSharedApproachError('revision_conflict','An immutable component revision was reused with different values');};
    await component('IDENTITY',record.approachId,record.identityRevision,{name:record.name,parkingId:record.parkingId});
    await component('MEMBERSHIP',record.approachId,record.membershipRevision,record.owners.map(owner=>({sectorId:owner.sectorId,
      pathId:owner.pathId,membershipRevision:owner.membershipRevision})).sort((a,b)=>a.sectorId.localeCompare(b.sectorId)||a.pathId.localeCompare(b.pathId)));
    for(const segment of record.segments)await component('SEGMENT',segment.segmentId,segment.revision,{sections:segment.sections});
    for(const path of record.paths){await component('GEOMETRY',path.pathId,path.geometryRevision,{segmentIds:path.segmentIds,
        segments:path.segmentIds.map(segmentId=>({segmentId,revision:record.segments.find(segment=>segment.segmentId===segmentId)!.revision})),
        coordinates:path.coordinates,distanceMetres:path.distanceMetres});
      await component('NOTES',path.pathId,path.notesRevision,{notes:path.notes});
      const values=path.characteristics.map(({status:_,...value})=>value);
      // Historical component arrays remain byte-for-byte unchanged. Explicit
      // exposure review creates a new component revision and retains its basis.
      await component('CHARACTERISTICS',path.pathId,path.characteristicsRevision,
        path.distanceRating!==undefined?{characteristics:values,...(path.exposure!==undefined?{exposure:path.exposure}:{}),distanceRating:path.distanceRating}:path.exposure===undefined?values:{characteristics:values,exposure:path.exposure});}
    const releaseIds=new Set(record.segments.flatMap(segment=>segment.sections.flatMap((section:ApproachSection)=>section.mode==='FOLLOW'?[section.network.releaseId]:[])));
    for(const releaseId of releaseIds)await client.query(`INSERT INTO rockdev.approach_network_references
      (release_id,reference_kind,reference_id,actor_user_id) VALUES($1,'APPROACH_REVISION',$2,$3) ON CONFLICT DO NOTHING`,
      [releaseId,mutation.mutationId,actor]);
    await this.bumpPlaces(client,sectors);
  }
}
