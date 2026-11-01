import {createHash,randomUUID} from 'node:crypto';
import {z} from 'zod';
import {ApproachCreateRequestSchema,ApproachIdentityPatchSchema,ApproachMembershipPatchSchema,ApproachMutationResponseSchema,
  ApproachPathPatchSchema,ApproachQueryV2Schema,ApproachRecordSchema,ApproachRetireSchema,ApproachSegmentPatchSchema,RockdevHistoricalApproachSchema,
  RockdevAccessPlaceResponseV2Schema,RockdevAccessEndpointContextV2Schema,UuidSchema,SectorApproachPreferencesSchema,canonicalJson,matchesApproachPathFilters,
  RockdevParkingCreateRequestV2Schema,RockdevParkingUpdateRequestV2Schema,RockdevEntryCreateRequestV2Schema,
  RockdevEntryUpdateRequestV2Schema,RockdevAccessRetireRequestV2Schema,RockdevOfflineApproachContextSchema,
  approachComponentIdentity,requireHistoricalApproachGeometry,type ApproachRecord,type ApproachOwnerContextSchema,type ApproachSection} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {RockdevAccessRouteService} from './access-route-service.js';
import {ApproachNetworkService} from './approach-network-service.js';
import {RockdevSharedApproachError,approachConflict,connectApproachEndpoint,createApproachRecord,editApproachIdentity,
  editApproachMembership,editApproachPath,editApproachSegment,retireApproach,requireApproachOwnerContext} from './shared-approach-model.js';
export {RockdevSharedApproachError};
const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
type MutationResponse=z.infer<typeof ApproachMutationResponseSchema>;
type Context=z.infer<typeof ApproachOwnerContextSchema>;
type OwnerRow={approach_id:string;sector_id:string;path_id:string;membership_revision:string;preference_tier:string|null;preference_revision:string;minimum_tier:string|null};
type Stored={record:ApproachRecord;revision:number};
type Mutation={mutationId:string;observedAt:string};

export class RockdevSharedApproachService{
  private readonly legacy:RockdevAccessRouteService;
  constructor(private readonly pool:DatabasePool,private readonly network:ApproachNetworkService){this.legacy=new RockdevAccessRouteService(pool);}
  async forPlace(actorUserId:string,placeId:string,rawQuery:unknown={}){
    const q=ApproachQueryV2Schema.parse({characteristicFilters:[],...rawQuery as object}),client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=8000');
      const contract=(await client.query<{read_contract_version:number}>(`SELECT coalesce(
        (to_jsonb(state)->>'read_contract_version')::smallint,2) read_contract_version
        FROM rockdev.shared_approach_runtime_state state WHERE singleton`)).rows[0]?.read_contract_version??2;
      if(contract>=3)throw new RockdevSharedApproachError('upgrade_required','Rockdev access v2 is read-only history after the entry-free v3 cutover');
      const place=(await client.query<{kind:string}>(`SELECT kind::text FROM rockdev.development_place_containers
        WHERE id=$1 AND tombstoned_at IS NULL UNION ALL SELECT 'BOULDER' FROM rockdev.boulders
        WHERE id=$1 AND place_epoch=2 AND tombstoned_at IS NULL`,[placeId])).rows[0];
      if(!place)throw new RockdevSharedApproachError('resource_not_found','Place was not found');
      const legacy=await this.legacy.forPlace(placeId,{},client),approaches:ApproachRecord[]=[];
      const history=legacy.routes.length?(await client.query(`SELECT m.route_id,m.disposition,r.approach_id
        FROM rockdev.legacy_approach_migrations m LEFT JOIN rockdev.legacy_approach_reassignments r ON r.route_id=m.route_id
        WHERE m.route_id=ANY($1::uuid[]) AND m.disposition<>'CONVERTED' ORDER BY m.route_id`,[legacy.routes.map(r=>r.routeId)])).rows:[];
      if(place.kind==='SECTOR'){
        const rows=(await client.query<{payload:unknown}>(`SELECT approach.payload FROM rockdev.shared_approaches approach
          JOIN rockdev.shared_approach_owners owner ON owner.approach_id=approach.id
          WHERE owner.sector_id=$1 AND owner.retired_at IS NULL AND approach.retired_at IS NULL ORDER BY approach.id LIMIT 129`,[placeId])).rows;
        if(rows.length>128)throw Error('Sector exceeds the bounded approach read limit');
        for(const row of rows){const record=await this.hydrate(client,ApproachRecordSchema.parse(row.payload));
          const pathId=record.owners.find(o=>o.sectorId===placeId)!.pathId,path=record.paths.find(p=>p.pathId===pathId)!;
          if(matchesApproachPathFilters(path,q.characteristicFilters))approaches.push(record);}
      }
      const radius=(await client.query<{snap_radius_metres:number}>(`SELECT snap_radius_metres FROM rockdev.account_approach_preferences WHERE actor_user_id=$1`,[actorUserId])).rows[0]?.snap_radius_metres??10;
      const pref=place.kind==='SECTOR'?(await client.query<{revision:string}>(`SELECT revision::text FROM rockdev.sector_approach_preferences WHERE sector_id=$1`,[placeId])).rows[0]?.revision??'1':null;
      const response=RockdevAccessPlaceResponseV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.access.v2',placeId,placeKind:place.kind,
        parkings:legacy.parkings,accessPoints:place.kind==='SECTOR'?legacy.accessPoints:[],approaches,
        historicalRoutes:history.map(h=>RockdevHistoricalApproachSchema.parse({route:legacy.routes.find(r=>r.routeId===h.route_id),
          disposition:h.disposition,...(h.approach_id?{reassignedApproachId:h.approach_id}:{})})),
        ownerContext:approaches.flatMap(a=>a.owners.map(o=>({sectorId:o.sectorId,approachId:a.approachId,pathId:o.pathId,
          geometryRevision:a.paths.find(p=>p.pathId===o.pathId)!.geometryRevision,membershipRevision:o.membershipRevision,preferenceRevision:o.preferenceRevision}))),
        network:await this.network.current(client),snapRadiusMetres:radius,preferenceRevision:pref===null?null:Number(pref)});
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
  async endpointContext(endpointId:string,kind:'PARKING'|'ENTRY_POINT'){
    UuidSchema.parse(endpointId);const client=await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await client.query('SET LOCAL statement_timeout=8000');
      await this.requireV2Read(client);
      const table=kind==='PARKING'?'access_parkings':'sector_access_points';
      const endpoint=(await client.query(`SELECT aggregate_revision::text FROM rockdev.${table} WHERE id=$1 AND tombstoned_at IS NULL`,[endpointId])).rows[0];
      if(!endpoint)throw new RockdevSharedApproachError('resource_not_found','The active endpoint was not found');
      const rows=(await client.query(`SELECT o.sector_id,o.approach_id,o.path_id,o.membership_revision::text,
        coalesce(preference.revision,1)::text preference_revision,path->>'geometryRevision' geometry_revision,sector.name
        FROM rockdev.shared_approaches a JOIN rockdev.shared_approach_owners o ON o.approach_id=a.id AND o.retired_at IS NULL
        JOIN rockdev.development_place_containers sector ON sector.id=o.sector_id
        LEFT JOIN rockdev.sector_approach_preferences preference ON preference.sector_id=o.sector_id
        CROSS JOIN LATERAL jsonb_array_elements(a.payload->'paths') path
        WHERE a.retired_at IS NULL AND path->>'pathId'=o.path_id::text AND
          ($2::text='PARKING' AND a.parking_id=$1::uuid OR $2::text='ENTRY_POINT' AND path->>'entryPointId'=$1::text)
        ORDER BY a.id,o.sector_id LIMIT 129`,[endpointId,kind])).rows;
      if(rows.length>128)throw new RockdevSharedApproachError('missing_owner_context','This endpoint affects more than 128 Sector paths. Narrow shared ownership before moving it.');
      const names=new Map(rows.map(r=>[r.sector_id,r.name]));
      const response=RockdevAccessEndpointContextV2Schema.parse({schemaVersion:2,contract:'topomare.rockdev.access.v2',endpointKind:kind,
        endpointId,endpointRevision:Number(endpoint.aggregate_revision),sectorNames:[...names].map(([sectorId,name])=>({sectorId,name})),
        ownerContext:rows.map(r=>({sectorId:r.sector_id,approachId:r.approach_id,pathId:r.path_id,
          geometryRevision:Number(r.geometry_revision),membershipRevision:Number(r.membership_revision),preferenceRevision:Number(r.preference_revision)}))});
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }
  async radius(actorUserId:string,radiusMetres:number){
    const radius=z.number().finite().min(1).max(100).parse(radiusMetres);
    await this.pool.query(`INSERT INTO rockdev.account_approach_preferences(actor_user_id,snap_radius_metres) VALUES($1,$2)
      ON CONFLICT(actor_user_id) DO UPDATE SET snap_radius_metres=$2`,[actorUserId,radius]);return {snapRadiusMetres:radius};
  }
  async offlineContext(actorUserId:string,sectorIds:string[],client:PoolClient){
    await this.requireV2Read(client);
    const rows=(await client.query<{payload:unknown}>(`SELECT approach.payload FROM rockdev.shared_approaches approach
      WHERE approach.retired_at IS NULL AND EXISTS(SELECT 1 FROM rockdev.shared_approach_owners owner
        WHERE owner.approach_id=approach.id AND owner.retired_at IS NULL AND owner.sector_id=ANY($1::uuid[]))
      ORDER BY approach.id LIMIT 10001`,[sectorIds])).rows;
    if(rows.length>10000)throw Error('Approaches exceed the bounded offline snapshot');
    const approaches:ApproachRecord[]=[];
    for(const row of rows)approaches.push(await this.hydrate(client,ApproachRecordSchema.parse(row.payload)));
    const {parkings,entryPoints}=await this.legacy.snapshotEndpoints(client);
    const sectorPreferences=(await client.query<{sector_id:string;revision:string}>(`SELECT sector_id,revision::text
      FROM rockdev.sector_approach_preferences WHERE sector_id=ANY($1::uuid[]) ORDER BY sector_id`,[sectorIds])).rows;
    const ownerContext=approaches.flatMap(a=>a.owners.map(o=>({sectorId:o.sectorId,approachId:a.approachId,pathId:o.pathId,
      geometryRevision:a.paths.find(p=>p.pathId===o.pathId)!.geometryRevision,membershipRevision:o.membershipRevision,preferenceRevision:o.preferenceRevision})));
    const bindings=new Map<string,{releaseId:string;manifestSha256:string}>();
    const current=await this.network.current(client);if(current)bindings.set(current.releaseId,current);
    for(const a of approaches)for(const s of a.segments)for(const section of s.sections)if(section.mode==='FOLLOW'){
      const old=bindings.get(section.network.releaseId);
      if(old&&old.manifestSha256!==section.network.manifestSha256)throw Error('Approach release has conflicting pinned manifests');
      bindings.set(section.network.releaseId,section.network);
    }
    const networkReleases=[];
    for(const binding of bindings.values())networkReleases.push({binding,manifest:(await this.network.manifest(binding.releaseId,binding.manifestSha256,client)).manifest});
    const radius=(await client.query<{snap_radius_metres:number}>(`SELECT snap_radius_metres FROM rockdev.account_approach_preferences WHERE actor_user_id=$1`,[actorUserId])).rows[0]?.snap_radius_metres??10;
    return RockdevOfflineApproachContextSchema.parse({approaches,parkings,entryPoints,ownerContext,networkReleases,currentNetwork:current,snapRadiusMetres:radius,
      sectorPreferences:sectorIds.map(sectorId=>({sectorId,revision:Number(sectorPreferences.find(p=>p.sector_id===sectorId)?.revision??1)}))});
  }
  async create(actorUserId:string,input:z.infer<typeof ApproachCreateRequestSchema>){
    const r=ApproachCreateRequestSchema.parse(input);
    return this.mutation(actorUserId,'APPROACH',r.approachId,r,async client=>{
      if((await client.query(`SELECT id FROM rockdev.shared_approaches WHERE id=$1`,[r.approachId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','Approach identity already exists');
      if(!r.legacyRoute&&(await client.query(`SELECT 1 FROM rockdev.approach_routes WHERE id=$1`,[r.approachId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','A historical approach identity requires explicit Sector reassignment');
      const record=createApproachRecord(actorUserId,r);
      if(r.legacyRoute){
        const source=(await client.query(`SELECT route.parking_id,route.aggregate_revision::text,route.geometry_revision::text,
          ST_AsGeoJSON(route.geometry,15)::jsonb geometry,m.disposition,m.original_payload,m.original_sha256
          FROM rockdev.approach_routes route JOIN rockdev.legacy_approach_migrations m ON m.route_id=route.id
          WHERE route.id=$1 AND route.tombstoned_at IS NULL FOR SHARE OF route`,[r.legacyRoute.routeId])).rows[0];
        if(!source||source.disposition!=='SECTOR_REASSIGNMENT_REQUIRED')
          throw new RockdevSharedApproachError('resource_unavailable','Only a retained Boulder approach can be explicitly reassigned to a Sector');
        if(Number(source.aggregate_revision)!==r.legacyRoute.expectedRevision)approachConflict('The historical approach revision changed');
        if(source.parking_id!==record.parkingId)
          throw new RockdevSharedApproachError('invalid_endpoint','Historical reassignment retains its original parking');
        requireHistoricalApproachGeometry(record,source.geometry.coordinates);
        const path=record.paths[0]!;path.geometryRevision=Number(source.geometry_revision)+1;
        path.characteristics=source.original_payload.characteristics.map((c:{key:string;value_schema_version:number;payload:unknown;
          basis_geometry_revision:number;observed_at:string;observer_user_id:string})=>({key:c.key,valueSchemaVersion:c.value_schema_version,
          value:c.payload,geometryRevision:Number(c.basis_geometry_revision),status:'NEEDS_REVIEW',observedAt:new Date(c.observed_at).toISOString(),actorUserId:c.observer_user_id}));
        if(r.paths[0]!.characteristics.length)
          throw new RockdevSharedApproachError('invalid_geometry','Review retained historical characteristics after the Sector reassignment is saved');
        ApproachRecordSchema.parse(record);
      }
      await this.validate(client,record);await this.persist(client,actorUserId,r,record);
      if(r.legacyRoute)await client.query(`INSERT INTO rockdev.legacy_approach_reassignments
        (route_id,approach_id,sector_id,actor_user_id,mutation_id,original_sha256)
        SELECT route_id,$2,$3,$4,$5,original_sha256 FROM rockdev.legacy_approach_migrations WHERE route_id=$1`,
        [r.legacyRoute.routeId,record.approachId,record.owners[0]!.sectorId,actorUserId,r.mutationId]);
      return this.response(r.mutationId,'APPROACH',r.approachId,{identity:1,membership:1});
    });
  }
  async identity(actorUserId:string,approachId:string,input:z.infer<typeof ApproachIdentityPatchSchema>){
    const r=ApproachIdentityPatchSchema.parse(input);
    return this.mutation(actorUserId,'APPROACH',approachId,r,async client=>{
      const current=await this.load(client,approachId),base=editApproachIdentity(current.record,r);
      const record=base.parkingId!==current.record.parkingId?connectApproachEndpoint(base,base.paths.map(p=>p.pathId),
        await this.parkingCoordinate(client,base.parkingId),'PARKING',pathId=>approachComponentIdentity(r.mutationId,`endpoint:${base.approachId}:${pathId}:PARKING`)):base;
      await this.validate(client,record);await this.persist(client,actorUserId,r,record,current.revision);
      return this.response(r.mutationId,'APPROACH',approachId,{identity:record.identityRevision,membership:record.membershipRevision});
    });
  }
  async segment(actorUserId:string,approachId:string,segmentId:string,input:z.infer<typeof ApproachSegmentPatchSchema>){
    const r=ApproachSegmentPatchSchema.parse(input);
    return this.mutation(actorUserId,'SEGMENT',segmentId,{...r,approachId},async client=>{
      const current=await this.load(client,approachId),next=editApproachSegment(current.record,segmentId,r);
      await this.validate(client,next.record);await this.persist(client,actorUserId,r,next.record,current.revision);
      return {...this.response(r.mutationId,'SEGMENT',segmentId,this.pathRevisions(next.record,r.selectedPathIds)),
        ...(next.forkedSegmentId?{forkedSegmentId:next.forkedSegmentId}:{})};
    });
  }
  async path(actorUserId:string,approachId:string,pathId:string,input:z.infer<typeof ApproachPathPatchSchema>){
    const r=ApproachPathPatchSchema.parse(input);
    return this.mutation(actorUserId,'PATH',pathId,{...r,approachId},async client=>{
      const current=await this.load(client,approachId),record=editApproachPath(current.record,pathId,actorUserId,r);
      await this.validate(client,record);await this.persist(client,actorUserId,r,record,current.revision);
      return this.response(r.mutationId,'PATH',pathId,this.pathRevisions(record,[pathId]));
    });
  }
  async owners(actorUserId:string,approachId:string,input:z.infer<typeof ApproachMembershipPatchSchema>){
    const r=ApproachMembershipPatchSchema.parse(input);
    return this.mutation(actorUserId,'OWNERS',approachId,r,async client=>{
      const current=await this.load(client,approachId),record=editApproachMembership(current.record,actorUserId,r);
      await this.validate(client,record);await this.persist(client,actorUserId,r,record,current.revision);
      return this.response(r.mutationId,'OWNERS',approachId,{membership:record.membershipRevision});
    });
  }
  async retire(actorUserId:string,approachId:string,input:z.infer<typeof ApproachRetireSchema>){
    const r=ApproachRetireSchema.parse(input);
    return this.mutation(actorUserId,'APPROACH',approachId,{...r,action:'RETIRE'},async client=>{
      const current=await this.load(client,approachId),record=retireApproach(current.record,r,new Date().toISOString());
      await this.persist(client,actorUserId,r,record,current.revision,r.reason);
      return this.response(r.mutationId,'APPROACH',approachId,{identity:record.identityRevision,membership:record.membershipRevision});
    });
  }
  async preferences(actorUserId:string,sectorId:string,input:z.infer<typeof SectorApproachPreferencesSchema>){
    const r=SectorApproachPreferencesSchema.parse(input);
    return this.mutation(actorUserId,'PREFERENCES',sectorId,r,async client=>{
      await this.lockSectors(client,[sectorId]);
      const current=(await client.query<{revision:string}>(`SELECT revision::text FROM rockdev.sector_approach_preferences WHERE sector_id=$1 FOR UPDATE`,[sectorId])).rows[0]!;
      if(Number(current.revision)!==r.expectedRevision)approachConflict('Sector preferences changed; compare the complete saved ranking');
      const rows=(await client.query<{approach_id:string}>(`SELECT approach_id FROM rockdev.shared_approach_owners
        WHERE sector_id=$1 AND retired_at IS NULL ORDER BY approach_id FOR UPDATE`,[sectorId])).rows;
      if(canonicalJson(rows.map(x=>x.approach_id))!==canonicalJson(r.preferences.map(p=>p.approachId).sort()))
        throw new RockdevSharedApproachError('invalid_membership','Preference updates must cover all current approaches of this Sector');
      for(const pref of r.preferences)await client.query(`UPDATE rockdev.shared_approach_owners SET preference_tier=$3
        WHERE sector_id=$1 AND approach_id=$2 AND retired_at IS NULL`,[sectorId,pref.approachId,pref.tier]);
      const revision=r.expectedRevision+1;
      await client.query(`UPDATE rockdev.sector_approach_preferences SET revision=$2 WHERE sector_id=$1`,[sectorId,revision]);
      await client.query(`INSERT INTO rockdev.sector_approach_preference_revisions(sector_id,revision,actor_user_id,mutation_id,preferences)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[sectorId,revision,actorUserId,r.mutationId,canonicalJson(r.preferences)]);
      await this.bumpSectors(client,[sectorId]);return this.response(r.mutationId,'PREFERENCES',sectorId,{preference:revision});
    });
  }
  async createParking(actorUserId:string,input:z.infer<typeof RockdevParkingCreateRequestV2Schema>){
    const r=RockdevParkingCreateRequestV2Schema.parse(input);
    return this.mutation(actorUserId,'PARKING',r.parkingId,r,async client=>{
      await this.requireParkingPlaces(client,r.placeIds);
      if((await client.query(`SELECT 1 FROM rockdev.access_parkings WHERE id=$1`,[r.parkingId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','Parking identity already exists');
      await client.query(`INSERT INTO rockdev.access_parkings(id,name,location,capacity,notes,provenance,created_by)
        VALUES($1,$2,ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),$4,$5,$6::jsonb,$7)`,
        [r.parkingId,r.name,canonicalJson(r.location),r.capacity??null,r.notes??null,canonicalJson(r.provenance),actorUserId]);
      for(const placeId of r.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by)
        VALUES($1,$2,$3)`,[r.parkingId,placeId,actorUserId]);
      await this.bumpSectors(client,r.placeIds);return this.response(r.mutationId,'PARKING',r.parkingId,{parking:1,geometry:1});
    });
  }
  async createEntry(actorUserId:string,input:z.infer<typeof RockdevEntryCreateRequestV2Schema>){
    const r=RockdevEntryCreateRequestV2Schema.parse(input);
    return this.mutation(actorUserId,'ENTRY_POINT',r.entryPointId,r,async client=>{
      await this.lockSectors(client,[r.sectorId]);
      if((await client.query(`SELECT 1 FROM rockdev.sector_access_points WHERE id=$1`,[r.entryPointId])).rowCount)
        throw new RockdevSharedApproachError('idempotency_conflict','Sector entry identity already exists');
      const covered=(await client.query(`SELECT 1 FROM rockdev.development_place_containers WHERE id=$1
        AND ST_Covers(footprint,ST_SetSRID(ST_GeomFromGeoJSON($2::jsonb),4326))`,[r.sectorId,canonicalJson(r.location)])).rowCount;
      if(!covered)throw new RockdevSharedApproachError('invalid_endpoint','The named entry must be covered by its owning Sector');
      await client.query(`INSERT INTO rockdev.sector_access_points(id,sector_id,name,location,notes,provenance,created_by)
        VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4::jsonb),4326),$5,$6::jsonb,$7)`,
        [r.entryPointId,r.sectorId,r.name,canonicalJson(r.location),r.notes??null,canonicalJson(r.provenance),actorUserId]);
      await this.bumpSectors(client,[r.sectorId]);return this.response(r.mutationId,'ENTRY_POINT',r.entryPointId,{entry:1,geometry:1});
    });
  }
  async updateParking(actorUserId:string,parkingId:string,input:z.infer<typeof RockdevParkingUpdateRequestV2Schema>){
    const r=RockdevParkingUpdateRequestV2Schema.parse(input);
    return this.mutation(actorUserId,'PARKING',parkingId,r,async client=>{
      const old=(await client.query<{aggregate_revision:string;geometry_revision:string;location:unknown;tombstoned_at:Date|null}>(
        `SELECT aggregate_revision::text,geometry_revision::text,ST_AsGeoJSON(location,15)::jsonb location,tombstoned_at
          FROM rockdev.access_parkings WHERE id=$1 FOR UPDATE`,[parkingId])).rows[0];
      if(!old||old.tombstoned_at)throw new RockdevSharedApproachError('resource_unavailable','Parking is unavailable');
      if(Number(old.aggregate_revision)!==r.expectedRevision)approachConflict('Parking changed; compare the saved draft');
      await this.requireParkingPlaces(client,r.placeIds);
      const moved=canonicalJson(old.location)!==canonicalJson(r.location),records=await this.affected(client,'parking_id=$1',[parkingId]);
      // Relinking can remove an owner from the served hierarchy, so it also
      // requires that owner's saved context and complete endpoint validation.
      const links=(await client.query<{place_id:string}>(`SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1 ORDER BY place_id`,[parkingId])).rows.map(x=>x.place_id);
      const relinked=canonicalJson(links)!==canonicalJson([...r.placeIds].sort());
      if(moved||relinked)for(const current of records)requireApproachOwnerContext(current.record,current.record.paths.map(p=>p.pathId),r.ownerContext,true);
      await client.query(`UPDATE rockdev.access_parkings SET name=$2,location=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
        capacity=$4,notes=$5,provenance=$6::jsonb,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+$7 WHERE id=$1`,
        [parkingId,r.name,canonicalJson(r.location),r.capacity??null,r.notes??null,canonicalJson(r.provenance),moved?1:0]);
      if(relinked){await client.query(`DELETE FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[parkingId]);
        for(const placeId of r.placeIds)await client.query(`INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)`,[parkingId,placeId,actorUserId]);}
      if(moved||relinked)for(const current of records){
        const record=moved?connectApproachEndpoint(current.record,current.record.paths.map(p=>p.pathId),r.location.coordinates,'PARKING',
          pathId=>approachComponentIdentity(r.mutationId,`endpoint:${current.record.approachId}:${pathId}:PARKING`)):current.record;
        await this.validate(client,record);if(moved)await this.persist(client,actorUserId,r,record,current.revision);
      }
      await this.bumpSectors(client,[...links,...r.placeIds]);
      return this.response(r.mutationId,'PARKING',parkingId,{parking:r.expectedRevision+1,geometry:Number(old.geometry_revision)+(moved?1:0)});
    });
  }
  async updateEntry(actorUserId:string,entryPointId:string,input:z.infer<typeof RockdevEntryUpdateRequestV2Schema>){
    const r=RockdevEntryUpdateRequestV2Schema.parse(input);
    return this.mutation(actorUserId,'ENTRY_POINT',entryPointId,r,async client=>{
      const old=(await client.query<{sector_id:string;aggregate_revision:string;geometry_revision:string;location:unknown;tombstoned_at:Date|null}>(
        `SELECT sector_id,aggregate_revision::text,geometry_revision::text,ST_AsGeoJSON(location,15)::jsonb location,tombstoned_at
          FROM rockdev.sector_access_points WHERE id=$1 FOR UPDATE`,[entryPointId])).rows[0];
      if(!old||old.tombstoned_at)throw new RockdevSharedApproachError('resource_unavailable','Sector entry is unavailable');
      if(Number(old.aggregate_revision)!==r.expectedRevision)approachConflict('Sector entry changed; compare the saved draft');
      await this.lockSectors(client,[old.sector_id]);
      const covered=(await client.query(`SELECT 1 FROM rockdev.development_place_containers WHERE id=$1
        AND ST_Covers(footprint,ST_SetSRID(ST_GeomFromGeoJSON($2::jsonb),4326))`,[old.sector_id,canonicalJson(r.location)])).rowCount;
      if(!covered)throw new RockdevSharedApproachError('invalid_endpoint','The named entry must be covered by its owning Sector');
      const moved=canonicalJson(old.location)!==canonicalJson(r.location),records=await this.affected(client,
        `EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'paths') path WHERE path->>'entryPointId'=$1::text)`,[entryPointId]);
      if(moved)for(const current of records)requireApproachOwnerContext(current.record,current.record.paths.filter(p=>p.entryPointId===entryPointId).map(p=>p.pathId),r.ownerContext,true);
      await client.query(`UPDATE rockdev.sector_access_points SET name=$2,location=ST_SetSRID(ST_GeomFromGeoJSON($3::jsonb),4326),
        notes=$4,provenance=$5::jsonb,aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+$6 WHERE id=$1`,
        [entryPointId,r.name,canonicalJson(r.location),r.notes??null,canonicalJson(r.provenance),moved?1:0]);
      if(moved)for(const current of records){const paths=current.record.paths.filter(p=>p.entryPointId===entryPointId).map(p=>p.pathId);
        const record=connectApproachEndpoint(current.record,paths,r.location.coordinates,'ENTRY',
          pathId=>approachComponentIdentity(r.mutationId,`endpoint:${current.record.approachId}:${pathId}:ENTRY`));
        await this.validate(client,record);await this.persist(client,actorUserId,r,record,current.revision);}
      await this.bumpSectors(client,[old.sector_id]);return this.response(r.mutationId,'ENTRY_POINT',entryPointId,
        {entry:r.expectedRevision+1,geometry:Number(old.geometry_revision)+(moved?1:0)});
    });
  }
  async retireEndpoint(actorUserId:string,id:string,kind:'PARKING'|'ENTRY_POINT',input:z.infer<typeof RockdevAccessRetireRequestV2Schema>){
    const r=RockdevAccessRetireRequestV2Schema.parse(input);
    return this.mutation(actorUserId,kind,id,{...r,action:'RETIRE'},async client=>{
      const table=kind==='PARKING'?'access_parkings':'sector_access_points';
      const old=(await client.query<{aggregate_revision:string;tombstoned_at:Date|null;sector_id?:string}>(
        `SELECT aggregate_revision::text,tombstoned_at${kind==='ENTRY_POINT'?',sector_id':''} FROM rockdev.${table} WHERE id=$1 FOR UPDATE`,[id])).rows[0];
      if(!old||old.tombstoned_at)throw new RockdevSharedApproachError('resource_unavailable','Endpoint is unavailable');
      if(Number(old.aggregate_revision)!==r.expectedRevision)approachConflict('Endpoint changed; reload before retiring');
      const records=await this.affected(client,kind==='PARKING'?'parking_id=$1':
        `EXISTS(SELECT 1 FROM jsonb_array_elements(payload->'paths') path WHERE path->>'entryPointId'=$1::text)`,[id]);
      if(records.length)throw new RockdevSharedApproachError('dependent_approaches','Retire or reassign every active approach using this endpoint first');
      await client.query(`UPDATE rockdev.${table} SET aggregate_revision=aggregate_revision+1,tombstoned_at=clock_timestamp(),
        tombstoned_by=$2,tombstone_reason=$3 WHERE id=$1`,[id,actorUserId,r.reason]);
      const sectors=old.sector_id?[old.sector_id]:(await client.query<{place_id:string}>(
        `SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=$1`,[id])).rows.map(x=>x.place_id);
      await this.bumpSectors(client,sectors);return this.response(r.mutationId,kind,id,{endpoint:r.expectedRevision+1});
    });
  }
  private async requireParkingPlaces(client:PoolClient,ids:string[]){
    const rows=(await client.query(`SELECT id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[]) AND kind='SECTOR'
      AND tombstoned_at IS NULL AND lifecycle<>'ARCHIVED' ORDER BY id FOR UPDATE`,[[...ids].sort()])).rows;
    if(rows.length!==ids.length)throw new RockdevSharedApproachError('invalid_place','Parking must explicitly serve active Sectors');
  }
  private async affected(client:PoolClient,predicate:string,values:unknown[]):Promise<Stored[]>{
    const rows=(await client.query<{payload:unknown;record_revision:string}>(`SELECT payload,record_revision::text
      FROM rockdev.shared_approaches WHERE retired_at IS NULL AND (${predicate}) ORDER BY id LIMIT 129 FOR UPDATE`,values)).rows;
    if(rows.length>128)throw new RockdevSharedApproachError('missing_owner_context','This endpoint affects more than 128 approaches; narrow the shared edit first');
    const records:Stored[]=[];
    for(const row of rows)records.push({record:await this.hydrate(client,ApproachRecordSchema.parse(row.payload)),revision:Number(row.record_revision)});
    return records;
  }
  private response(mutationId:string,resourceKind:MutationResponse['resourceKind'],resourceId:string,revisions:Record<string,number>):MutationResponse{
    return {schemaVersion:2,contract:'topomare.rockdev.access.v2',mutationId,resourceKind,resourceId,revisions,replayed:false};
  }
  private pathRevisions(record:ApproachRecord,ids:string[]){
    return Object.fromEntries(record.paths.filter(p=>ids.includes(p.pathId)).flatMap(p=>[
      [`geometry:${p.pathId}`,p.geometryRevision],[`notes:${p.pathId}`,p.notesRevision],[`characteristics:${p.pathId}`,p.characteristicsRevision]]));
  }
  private async mutation<T extends Mutation>(actorUserId:string,kind:MutationResponse['resourceKind'],resourceId:string,request:T,
    apply:(client:PoolClient)=>Promise<MutationResponse>){
    const binding={resourceKind:kind,resourceId,request},sha=digest(binding),client=await this.pool.connect();
    try{await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,[`shared-approach-mutation:${actorUserId}:${request.mutationId}`]);
      const receipt=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
        FROM rockdev.shared_approach_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actorUserId,request.mutationId])).rows[0];
      if(receipt){if(receipt.request_sha256!==sha)throw new RockdevSharedApproachError('idempotency_conflict','Original mutation identity was reused with different values');
        const response=ApproachMutationResponseSchema.parse(receipt.response_payload);await client.query('COMMIT');return {...response,replayed:true};}
      const runtime=(await client.query<{enabled:boolean;write_contract_version:number}>(`SELECT enabled,coalesce(
        (to_jsonb(state)->>'write_contract_version')::smallint,2) write_contract_version
        FROM rockdev.shared_approach_runtime_state state WHERE singleton`)).rows[0];
      if(!runtime?.enabled)throw new RockdevSharedApproachError('resource_unavailable','Shared approach editing is not enabled');
      if(runtime.write_contract_version>=3)throw new RockdevSharedApproachError('upgrade_required',
        'This saved access-v2 operation was not applied before cutover; retain the draft and upgrade it explicitly to access v3');
      // Coordinate shared parking, memberships and paths in one lock order.
      // Component revisions still permit independent edits from stale snapshots.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended('shared-approach-write.v3',0))`);
      await client.query(`SELECT pg_advisory_xact_lock(hashtextextended($1,0))`,[`shared-approach-resource:${kind}:${resourceId}`]);
      const response=ApproachMutationResponseSchema.parse(await apply(client));
      await client.query(`INSERT INTO rockdev.shared_approach_mutations(actor_user_id,mutation_id,resource_kind,resource_id,
        request_sha256,request_payload,response_payload,observed_at) VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8)`,
        [actorUserId,request.mutationId,kind,resourceId,sha,canonicalJson(binding),canonicalJson(response),request.observedAt]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,actor_service,action,target_type,target_id,detail)
        VALUES($1,'rockdev-api','rockdev.shared_approach.mutated',$2,$3,$4::jsonb)`,[actorUserId,`rockdev.${kind.toLowerCase()}`,resourceId,
          canonicalJson({mutationId:request.mutationId,requestSha256:sha,revisions:response.revisions})]);
      await client.query('COMMIT');return response;
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }
  private async load(client:PoolClient,id:string):Promise<Stored>{
    const row=(await client.query<{payload:unknown;record_revision:string;retired_at:Date|null}>(`SELECT payload,record_revision::text,retired_at
      FROM rockdev.shared_approaches WHERE id=$1 FOR UPDATE`,[id])).rows[0];
    if(!row)throw new RockdevSharedApproachError('resource_not_found','Shared approach was not found');
    if(row.retired_at)throw new RockdevSharedApproachError('resource_unavailable','Shared approach is retired');
    return {record:await this.hydrate(client,ApproachRecordSchema.parse(row.payload)),revision:Number(row.record_revision)};
  }
  private async requireV2Read(client:PoolClient){
    const version=(await client.query<{version:number}>(`SELECT coalesce(
      (to_jsonb(state)->>'read_contract_version')::smallint,2) version
      FROM rockdev.shared_approach_runtime_state state WHERE singleton`)).rows[0]?.version??2;
    if(version>=3)throw new RockdevSharedApproachError('upgrade_required',
      'Rockdev access v2 is retained for historical evidence; use the entry-free access v3 reader for current access');
  }
  private async hydrate(client:PoolClient,record:ApproachRecord){
    const rows=(await client.query<OwnerRow>(`SELECT owner.approach_id,owner.sector_id,owner.path_id,owner.membership_revision::text,
      owner.preference_tier::text,coalesce(preferences.revision,1)::text preference_revision,
      (SELECT min(other.preference_tier)::text FROM rockdev.shared_approach_owners other
        JOIN rockdev.shared_approaches active ON active.id=other.approach_id AND active.retired_at IS NULL
        WHERE other.sector_id=owner.sector_id AND other.retired_at IS NULL) minimum_tier
      FROM rockdev.shared_approach_owners owner LEFT JOIN rockdev.sector_approach_preferences preferences ON preferences.sector_id=owner.sector_id
      WHERE owner.approach_id=$1 AND owner.retired_at IS NULL`,[record.approachId])).rows;
    return ApproachRecordSchema.parse({...record,owners:record.owners.map(o=>{const row=rows.find(r=>r.sector_id===o.sectorId);
      return row?{...o,preferenceTier:row.preference_tier===null?null:Number(row.preference_tier),preferenceRevision:Number(row.preference_revision),
        preferred:row.preference_tier!==null&&row.preference_tier===row.minimum_tier}:o;})});
  }
  private async parkingCoordinate(client:PoolClient,id:string):Promise<[number,number]>{
    const row=(await client.query<{coordinate:[number,number]}>(`SELECT ST_AsGeoJSON(location,15)::jsonb->'coordinates' coordinate
      FROM rockdev.access_parkings WHERE id=$1 AND tombstoned_at IS NULL FOR SHARE`,[id])).rows[0];
    if(!row)throw new RockdevSharedApproachError('invalid_endpoint','Parking is unavailable');return row.coordinate;
  }
  private async validate(client:PoolClient,record:ApproachRecord){
    ApproachRecordSchema.parse(record);await this.lockSectors(client,record.owners.map(o=>o.sectorId));
    const parking=await this.parkingCoordinate(client,record.parkingId);
    for(const owner of record.owners){const path=record.paths.find(p=>p.pathId===owner.pathId)!;
      const point=(await client.query<{coordinate:[number,number]}>(`SELECT ST_AsGeoJSON(point.location,15)::jsonb->'coordinates' coordinate
        FROM rockdev.sector_access_points point JOIN rockdev.development_place_containers sector ON sector.id=point.sector_id
        WHERE point.id=$1 AND point.sector_id=$2 AND point.tombstoned_at IS NULL AND sector.kind='SECTOR'
          AND sector.tombstoned_at IS NULL AND sector.lifecycle<>'ARCHIVED' AND ST_Covers(sector.footprint,point.location)`,[path.entryPointId,owner.sectorId])).rows[0];
      if(!point)throw new RockdevSharedApproachError('invalid_endpoint','Every path needs a named entry covered by its active owning Sector');
      const served=(await client.query(`WITH RECURSIVE ancestors(id,parent_id) AS(
        SELECT id,parent_id FROM rockdev.development_place_containers WHERE id=$2
        UNION ALL SELECT parent.id,parent.parent_id FROM rockdev.development_place_containers parent JOIN ancestors child ON child.parent_id=parent.id)
        SELECT 1 FROM rockdev.access_parking_place_links link JOIN ancestors ON ancestors.id=link.place_id WHERE link.parking_id=$1 LIMIT 1`,[record.parkingId,owner.sectorId])).rowCount;
      const first=path.coordinates[0]!,last=path.coordinates.at(-1)!;
      if(!served||first[0]!==parking[0]||first[1]!==parking[1]||last[0]!==point.coordinate[0]||last[1]!==point.coordinate[1])
        throw new RockdevSharedApproachError('invalid_endpoint','Complete paths must retain exact parking and Sector entry coordinates, using explicit Free connectors');
    }
    for(const segment of record.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      try{await this.network.validate(section);}catch(e){if(e instanceof RockdevSharedApproachError)throw e;
        throw new RockdevSharedApproachError('invalid_geometry',e instanceof Error?e.message:'Network evidence is invalid');}
    }
  }
  private async lockSectors(client:PoolClient,ids:string[],requireActive=true){
    const sorted=[...new Set(ids)].sort();
    const valid=(await client.query(`SELECT id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
      AND kind='SECTOR' AND (NOT $2 OR (tombstoned_at IS NULL AND lifecycle<>'ARCHIVED')) ORDER BY id FOR UPDATE`,[sorted,requireActive])).rows;
    if(valid.length!==sorted.length)throw new RockdevSharedApproachError('invalid_place','Only active Sectors can own approaches');
    for(const id of sorted){await client.query(`INSERT INTO rockdev.sector_approach_preferences(sector_id) VALUES($1) ON CONFLICT DO NOTHING`,[id]);
      await client.query(`SELECT sector_id FROM rockdev.sector_approach_preferences WHERE sector_id=$1 FOR UPDATE`,[id]);}
  }
  private async bumpSectors(client:PoolClient,ids:string[]){
    if(ids.length)await client.query(`UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1,
      updated_at=clock_timestamp() WHERE id=ANY($1::uuid[])`,[[...new Set(ids)]]);
  }
  private async persist(client:PoolClient,actorUserId:string,mutation:Mutation,record:ApproachRecord,previousRevision?:number,reason?:string){
    const before=previousRevision?(await client.query<{payload:ApproachRecord}>(`SELECT payload FROM rockdev.shared_approaches WHERE id=$1`,[record.approachId])).rows[0]!.payload:undefined;
    const sectors=[...new Set([...record.owners.map(o=>o.sectorId),...(before?.owners.map(o=>o.sectorId)??[])])];
    await this.lockSectors(client,sectors,false);
    const revision=(previousRevision??0)+1;
    if(previousRevision)await client.query(`UPDATE rockdev.shared_approaches SET parking_id=$2,record_revision=$3,payload=$4::jsonb,
      retired_at=$5,retirement_reason=$6 WHERE id=$1`,[record.approachId,record.parkingId,revision,canonicalJson(record),record.retiredAt??null,reason??null]);
    else await client.query(`INSERT INTO rockdev.shared_approaches(id,parking_id,payload,created_by) VALUES($1,$2,$3::jsonb,$4)`,
      [record.approachId,record.parkingId,canonicalJson(record),actorUserId]);
    await client.query(`UPDATE rockdev.shared_approach_owners SET retired_at=clock_timestamp() WHERE approach_id=$1 AND retired_at IS NULL
      AND ($3 OR NOT(sector_id=ANY($2::uuid[])))`,[record.approachId,record.owners.map(o=>o.sectorId),Boolean(record.retiredAt)]);
    if(!record.retiredAt)for(const o of record.owners)await client.query(`INSERT INTO rockdev.shared_approach_owners
      (approach_id,sector_id,path_id,membership_revision) VALUES($1,$2,$3,$4) ON CONFLICT(approach_id,sector_id)
      DO UPDATE SET path_id=$3,membership_revision=$4,
        preference_tier=CASE WHEN rockdev.shared_approach_owners.retired_at IS NULL THEN rockdev.shared_approach_owners.preference_tier ELSE NULL END,
        retired_at=NULL`,[record.approachId,o.sectorId,o.pathId,o.membershipRevision]);
    const current=record.retiredAt?record:await this.hydrate(client,record),bytes=canonicalJson(current);
    await client.query(`INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256)
      VALUES($1,$2,$3,$4,$5::jsonb,$6)`,[record.approachId,revision,actorUserId,mutation.mutationId,bytes,digest(current)]);
    const component=async(kind:string,id:string,number:number,payload:unknown)=>{
      const sha=digest(payload),row=(await client.query<{payload_sha256:string}>(`INSERT INTO rockdev.shared_approach_component_revisions
        (approach_id,component_kind,component_id,revision,payload,payload_sha256,actor_user_id,mutation_id)
        VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8) ON CONFLICT DO NOTHING RETURNING payload_sha256`,
        [record.approachId,kind,id,number,canonicalJson(payload),sha,actorUserId,mutation.mutationId])).rows[0];
      const retained=row??(await client.query<{payload_sha256:string}>(`SELECT payload_sha256 FROM rockdev.shared_approach_component_revisions
        WHERE approach_id=$1 AND component_kind=$2 AND component_id=$3 AND revision=$4`,[record.approachId,kind,id,number])).rows[0];
      if(retained?.payload_sha256!==sha)throw new RockdevSharedApproachError('revision_conflict','An immutable component revision was reused with different values');
    };
    await component('IDENTITY',record.approachId,record.identityRevision,{name:record.name,parkingId:record.parkingId});
    await component('MEMBERSHIP',record.approachId,record.membershipRevision,record.owners.map(o=>({sectorId:o.sectorId,pathId:o.pathId,membershipRevision:o.membershipRevision})).sort((a,b)=>a.sectorId.localeCompare(b.sectorId)));
    for(const s of record.segments)await component('SEGMENT',s.segmentId,s.revision,{sections:s.sections});
    for(const p of record.paths){
      await component('GEOMETRY',p.pathId,p.geometryRevision,{entryPointId:p.entryPointId,segmentIds:p.segmentIds,
        segments:p.segmentIds.map(id=>({segmentId:id,revision:record.segments.find(s=>s.segmentId===id)!.revision})),coordinates:p.coordinates,distanceMetres:p.distanceMetres});
      await component('NOTES',p.pathId,p.notesRevision,{notes:p.notes});
      await component('CHARACTERISTICS',p.pathId,p.characteristicsRevision,p.characteristics.map(({status:_,...c})=>c));
    }
    const networkIds=new Set(record.segments.flatMap(s=>s.sections.flatMap((section:ApproachSection)=>section.mode==='FOLLOW'?[section.network.releaseId]:[])));
    for(const releaseId of networkIds)await client.query(`INSERT INTO rockdev.approach_network_references(release_id,reference_kind,reference_id,actor_user_id)
      VALUES($1,'APPROACH_REVISION',$2,$3) ON CONFLICT DO NOTHING`,[releaseId,mutation.mutationId,actorUserId]);
    await this.bumpSectors(client,sectors);
  }
}
