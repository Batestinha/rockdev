import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevAccessRouteService} from "../src/rockdev/access-route-service.js";
import {RockdevCharacteristicService} from "../src/rockdev/characteristic-service.js";
import {RockdevPlaceService} from "../src/rockdev/place-service.js";
import {RockdevBrowseV2Service} from "../src/rockdev/browse-v2-service.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)("characteristics and saved approaches against PostGIS",()=>{
  it("persists, filters, versions, invalidates and replays characteristic-backed approaches atomically",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),otherActor=randomUUID(),region=randomUUID(),area=randomUUID(),sector=randomUUID(),boulder=randomUUID();
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-characteristics-access-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",
        ["a".repeat(64),actor]);
      await owner.query(`INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
        VALUES($1,'REGION',0,'Access region','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
          ST_MakeEnvelope(-8.52,39.98,-8.48,40.02,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[region,actor]);
      for(const [id,parent,kind,depth] of [[area,region,"AREA",1],[sector,area,"SECTOR",2]] as const){
        await owner.query(`INSERT INTO rockdev.development_place_containers
          (id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
          VALUES($1,$2::rockdev.place_kind,$3,$4,$2::text,'DEVELOPMENT_STARTED',
            ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),
          'AUTOMATIC','AUTOMATIC','DIRECT',$5)`,[id,kind,parent,depth,actor]);
      }
      await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,
        position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
        VALUES($1,NULL,'Tidal boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40),4326),
          'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sector]);

      await owner.query("SET LOCAL ROLE rockdev_api");
      const access=new RockdevAccessRouteService(pool);
      await expect(access.createParking(actor,{mutationId:randomUUID(),observedAt:new Date().toISOString(),
        name:"Invalid Area parking",location:{type:"Point",coordinates:[-8.505,40]},provenance:{source:"MANUAL"},placeIds:[area]}))
        .rejects.toThrow('Expected SECTOR place links');
      const parking=await access.createParking(actor,{mutationId:randomUUID(),observedAt:new Date().toISOString(),
        name:"West lay-by",location:{type:"Point",coordinates:[-8.505,40]},capacity:8,
        provenance:{source:"MANUAL"},placeIds:[sector]});
      const point=await access.createAccessPoint(actor,{mutationId:randomUUID(),observedAt:new Date().toISOString(),
        sectorId:sector,name:"Lower gate",location:{type:"Point",coordinates:[-8.5,40]},provenance:{source:"MANUAL"}});
      const legId=randomUUID();
      const created=await access.createRoute(actor,{mutationId:randomUUID(),observedAt:new Date().toISOString(),
        name:"Main path",parkingId:parking.resourceId,
        destination:{kind:"SECTOR_ACCESS_POINT",accessPointId:point.resourceId},provenance:{source:"MANUAL"},
        legs:[{legId,from:{kind:"PARKING",parkingId:parking.resourceId},
          to:{kind:"SECTOR_ACCESS_POINT",accessPointId:point.resourceId},direction:"BOTH",
          geometry:{type:"LineString",coordinates:[[-8.505,40],[-8.5,40]]}}],
        characteristics:[
          {key:"APPROACH_SAFETY",valueSchemaVersion:1,value:{stars:3}},
          {key:"APPROACH_STEEPNESS",valueSchemaVersion:1,value:{stars:2}},
        ]});
      expect(created).toMatchObject({resourceKind:"APPROACH_ROUTE",resultingRevision:1,replayed:false});
      const initial=await access.forPlace(sector);
      expect(initial.parkings[0]).toMatchObject({parkingId:parking.resourceId,placeIds:[sector]});
      expect(initial.routes[0]).toMatchObject({routeId:created.resourceId,aggregateRevision:1,geometryRevision:1,
        availability:"AVAILABLE"});
      expect(initial.routes[0]!.characteristics).toEqual(expect.arrayContaining([
        expect.objectContaining({key:"APPROACH_DISTANCE",resolution:"DERIVED",value:expect.objectContaining({stars:3})}),
        expect.objectContaining({key:"APPROACH_SAFETY",value:{stars:3}}),
        expect.objectContaining({key:"APPROACH_STEEPNESS",value:{stars:2}}),
      ]));
      const unified=new RockdevBrowseV2Service(pool);
      const approachFilters=[{key:"APPROACH_DISTANCE",facetId:"maximumDistance",value:1000},
        {key:"APPROACH_SAFETY",facetId:"stars",value:[3]}];
      expect((await unified.page({mode:"FLAT",kind:"SECTOR",characteristicFilters:approachFilters})).nodes)
        .toMatchObject([{nodeId:`place:${sector}`}]);
      expect(await unified.matchingMapPlaceIds([{placeId:sector,kind:"SECTOR"},{placeId:boulder,kind:"BOULDER"}],
        approachFilters,false)).toEqual(new Set([sector]));
      expect((await access.forPlace(sector,{characteristicFilters:JSON.stringify([
        {key:"APPROACH_SAFETY",acceptedStars:[3]},
      ])})).routes).toHaveLength(1);

      await access.updateRoute(actor,created.resourceId,{mutationId:randomUUID(),expectedRevision:1,
        observedAt:new Date().toISOString(),name:"Main path",parkingId:parking.resourceId,
        destination:{kind:"SECTOR_ACCESS_POINT",accessPointId:point.resourceId},provenance:{source:"MANUAL"},
        legs:[{legId,from:{kind:"PARKING",parkingId:parking.resourceId},
          to:{kind:"SECTOR_ACCESS_POINT",accessPointId:point.resourceId},direction:"BOTH",
          geometry:{type:"LineString",coordinates:[[-8.505,40],[-8.5025,40.0004],[-8.5,40]]}}],
        characteristics:[{key:"APPROACH_STEEPNESS",valueSchemaVersion:1,value:{stars:1}}]});
      const changed=(await access.forPlace(sector)).routes[0]!;
      expect(changed).toMatchObject({aggregateRevision:2,geometryRevision:2,availability:"AVAILABLE"});
      expect(changed.characteristics).toEqual(expect.arrayContaining([
        expect.objectContaining({key:"APPROACH_DISTANCE",resolution:"DERIVED"}),
        expect.objectContaining({key:"APPROACH_STEEPNESS",value:{stars:1}}),
      ]));
      expect(changed.staleCharacteristics).toEqual([
        expect.objectContaining({key:"APPROACH_SAFETY",value:{stars:3}}),
      ]);
      expect((await access.forPlace(sector,{characteristicFilters:JSON.stringify([
        {key:"APPROACH_SAFETY",acceptedStars:[3]},
      ])})).routes).toHaveLength(0);

      const characteristicAccess={check:async()=>({allowed:false})} as never;
      const characteristics=new RockdevCharacteristicService(pool,characteristicAccess);
      const routePatch=await characteristics.patchApproachRoute(actor,created.resourceId,{mutationId:randomUUID(),
        expectedRevision:2,observedAt:new Date().toISOString(),upsert:[],remove:["APPROACH_STEEPNESS"]});
      expect(routePatch.characteristics).toEqual([
        expect.objectContaining({key:"APPROACH_DISTANCE",resolution:"DERIVED"}),
      ]);
      expect(routePatch.stale).toEqual([expect.objectContaining({key:"APPROACH_SAFETY"})]);

      const revision=Number((await owner.query<{aggregate_revision:string}>(
        "SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1",[area])).rows[0]!.aggregate_revision);
      const mutationId=randomUUID(),observedAt=new Date().toISOString();
      const patch={mutationId,expectedRevision:revision,observedAt,
        upsert:[{key:"TIDE_DEPENDENT" as const,valueSchemaVersion:1 as const,value:{maximumUsableHeightMetres:1.2,
          referenceStation:"Cascais",datum:"CHART_DATUM" as const}}],remove:[]};
      expect(await characteristics.patchPlace(actor,area,patch)).toMatchObject({resultingRevision:revision+1,replayed:false,
        characteristics:[expect.objectContaining({key:"TIDE_DEPENDENT",resolution:"DIRECT"})]});
      expect(await characteristics.patchPlace(actor,area,patch)).toMatchObject({resultingRevision:revision+1,replayed:true});
      await characteristics.patchPlace(actor,boulder,{mutationId:randomUUID(),expectedRevision:1,observedAt,
        upsert:[{key:"TIDE_DEPENDENT",valueSchemaVersion:1,value:{maximumUsableHeightMetres:1.4,
          referenceStation:"Cascais",datum:"CHART_DATUM"}}],remove:[]});

      const places=new RockdevPlaceService(pool,{check:async()=>({allowed:true}),
        currentActor:()=>({topomareUserId:actor})} as never);
      const filter=[{key:"TIDE_DEPENDENT" as const,usableAtHeightMetres:1.1}];
      const tree=await places.tree(actor,{rootPlaceId:region,maximumDepth:3,includeArchived:false,limit:100,
        characteristicFilters:filter});
      expect(tree.places.map(place=>place.placeId).sort()).toEqual([area,boulder].sort());
      const viewport=await places.viewport(actor,{west:-8.53,south:39.97,east:-8.47,north:40.03,zoom:14,
        includeArchived:false,limit:100,characteristicFilters:JSON.stringify(filter)});
      expect(viewport.places.map(place=>place.placeId).sort()).toEqual([area,boulder].sort());
      expect(await places.treeV4(actor,{rootPlaceId:region,maximumDepth:3,includeArchived:false,limit:100}))
        .toMatchObject({schemaVersion:4,contract:"topomare.rockdev.places.v4"});
      expect(await places.detailV4(actor,area)).toMatchObject({schemaVersion:4,
        place:expect.not.objectContaining({characteristics:expect.anything()})});
      expect(await places.detailV6(actor,sector)).toMatchObject({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',
        ancestorChain:[{placeId:region,name:'Access region',kind:'REGION'},{placeId:area,name:'AREA',kind:'AREA'}]});
      await expect(characteristics.patchPlace(otherActor,area,{...patch,mutationId:randomUUID(),expectedRevision:revision+1}))
        .rejects.toMatchObject({code:"permission_denied"});
      await characteristics.patchApproachRoute(actor,created.resourceId,{mutationId:randomUUID(),
        expectedRevision:routePatch.resultingRevision,observedAt:new Date().toISOString(),
        upsert:[{key:"APPROACH_SAFETY",valueSchemaVersion:1,value:{stars:3}},
          {key:"APPROACH_STEEPNESS",valueSchemaVersion:1,value:{stars:3}}],remove:[]});
      expect((await unified.page({mode:"FLAT",kind:"SECTOR",characteristicFilters:[
        {key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]}]})).nodes)
        .toMatchObject([{nodeId:`place:${sector}`}]);
      expect((await unified.page({mode:"FLAT",kind:"SECTOR",characteristicFilters:[
        {key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]},
        {key:"APPROACH_SAFETY",facetId:"stars",value:[3]}]})).nodes)
        .toMatchObject([{nodeId:`place:${sector}`}]);
      expect(await unified.matchingMapPlaceIds([{placeId:sector,kind:"SECTOR"},{placeId:boulder,kind:"BOULDER"}],
        [{key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]}],false)).toEqual(new Set([sector]));
      expect(await unified.matchingMapPlaceIds([{placeId:sector,kind:"SECTOR"},{placeId:boulder,kind:"BOULDER"}],
        [{key:"TIDE_DEPENDENT",facetId:"usableHeight",value:1.3},
          {key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]}],false)).toEqual(new Set([boulder]));
      expect((await unified.page({mode:"FLAT",kind:"BOULDER",characteristicFilters:[
        {key:"TIDE_DEPENDENT",facetId:"usableHeight",value:1.3},
        {key:"APPROACH_STEEPNESS",facetId:"stars",value:[3]}]})).nodes)
        .toMatchObject([{nodeId:`place:${boulder}`}]);
    });
  },60_000);
});
