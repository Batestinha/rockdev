import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevBrowseV2Service} from "../src/rockdev/browse-v2-service.js";
import {RockdevPhotoService,type RockdevMediaGateway} from "../src/rockdev/photo-service.js";
import {RockdevTopoWorkflowService} from "../src/rockdev/topo-workflow-service.js";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("unified Browse against isolated PostGIS",()=>{
  it("deduplicates nodes, pages, includes standalone and candidate branches, and searches full problem text",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const actor=randomUUID(),boulder=randomUUID(),other=randomUUID(),photoSha="a".repeat(64),pixelSha="b".repeat(64);
      await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-browse-v2',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",[photoSha,actor]);
      for(const [id,name] of [[boulder,"Solo boulder"],[other,"Another standalone"]])await owner.query(`INSERT INTO rockdev.boulders
        (id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
        VALUES($1,NULL,$2,'DIRECT',$3,2,ST_SetSRID(ST_Point(-8.5,40),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[id,name,actor]);
      const job=randomUUID(),object=randomUUID(),candidate=randomUUID(),jobDigest=discoveryDigest(job);
      await owner.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
        VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,
        [job,jobDigest,JSON.stringify({terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[0,0,512,512]}}})]);
      await owner.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
        VALUES($1,'LOW_CLIFF',ST_SetSRID(ST_Point(-8.5,40),4326),ST_MakeEnvelope(-8.5001,39.9999,-8.4999,40.0001,4326))`,[object]);
      await owner.query(`INSERT INTO rockdev.discovery_candidates
        (id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
        SELECT $1::uuid,id,$3::uuid,$1::uuid::text,'LOW_CLIFF','LIDAR','GEOMETRY',$3::uuid::text,$4,location,footprint,.7,
          '{"score":0.7,"metrics":{"heightMetres":4,"faceSlopeDegrees":60,"baseMeanSlopeDegrees":4,"baseP90SlopeDegrees":8,"baseMaxStepMetres":0.2},"base":{},"exclusionReasons":[],"geologicalGate":{"decision":"NO_VETO"}}'::jsonb,false
        FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,jobDigest]);
      const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:"https://media.invalid/upload",uploadMethod:"PUT",requiredHeaders:{}}),
        finalizeUpload:async()=>({objectKey:`sha256/aa/${photoSha}`,sha256:photoSha,byteSize:2048,mimeType:"image/jpeg",width:100,height:100,
          canonicalPixelSha256:pixelSha,pixelDecoderSha256:"c".repeat(64),verifiedAt:new Date().toISOString()}),
        authorizeRead:async()=>({url:"https://media.invalid/photo",expiresAt:new Date(Date.now()+60_000).toISOString()})};
      await owner.query("SET LOCAL ROLE rockdev_api");
      const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,gateway);
      const upload=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:"fixture.jpg",byteSize:2048,
        mimeType:"image/jpeg",sha256:photoSha,width:100,height:100,capturedAt:new Date().toISOString()});
      const photo=await photos.completeUpload(actor,upload.uploadId,{});
      const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixelSha});
      const landing=await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:"Wave traverse",
        description:"Start on the sea-facing rail",gradeSystem:"Font",gradeValue:"6A",observedAt:new Date().toISOString(),
        characteristics:[{key:"LANDING",valueSchemaVersion:1,value:{stars:2}}]});
      await photos.createLine(actor,drawing.drawingDocumentId,{mutationId:randomUUID(),problemName:"Edge highball",
        description:"Tall finish",observedAt:new Date().toISOString(),
        characteristics:[{key:"HIGHBALL",valueSchemaVersion:1,value:{heightMetres:6}}]});
      const browse=new RockdevBrowseV2Service(pool);
      expect((await browse.page({records:'CANDIDATES',characteristicFilters:[]})).nodes.map(n=>n.candidateId)).toEqual([candidate]);
      const all=await browse.page({mode:"FLAT",archive:"ALL",limit:100,characteristicFilters:[]});
      expect(all.nodes.filter(node=>node.nodeId===`place:${boulder}`)).toHaveLength(1);
      expect(all.nodes.filter(node=>node.kind==="PHOTO")).toHaveLength(1);
      const children=await browse.page({records:'PLACES',parentNodeId:`place:${boulder}`,characteristicFilters:[]});
      expect(children.nodes.map(n=>n.nodeId)).toEqual([`photo:${photo.photoId}`]);
      expect(children.nodes.every(n=>n.parentNodeId===`place:${boulder}`)).toBe(true);
      const problems=await browse.page({records:'PLACES',parentNodeId:`photo:${photo.photoId}`,limit:1,characteristicFilters:[]});
      expect(problems.nodes).toHaveLength(1);expect(problems.nextCursor).not.toBeNull();
      const next=await browse.page({records:'PLACES',parentNodeId:`photo:${photo.photoId}`,limit:1,characteristicFilters:[],cursor:problems.nextCursor});
      expect(next.nodes).toHaveLength(1);expect(next.nodes[0]!.nodeId).not.toBe(problems.nodes[0]!.nodeId);
      await expect(browse.page({records:'PLACES',parentNodeId:`place:${other}`,limit:1,characteristicFilters:[],cursor:problems.nextCursor})).rejects.toMatchObject({code:'invalid_cursor'});
      expect(all.nodes.filter(node=>node.kind==="PROBLEM")).toHaveLength(2);
      expect(all.nodes.find(node=>node.nodeId===`candidate:${object}`)?.path.map(part=>part.name))
        .toEqual(["Candidate review","Potential boulder"]);
      expect((await browse.page({q:"potential boulder",mode:"FLAT",characteristicFilters:[]})).nodes)
        .toMatchObject([{candidateId:candidate,name:"Potential boulder"}]);
      expect((await browse.page({kind:"LOW_CLIFF",stage:"UNREVIEWED",mode:"FLAT",characteristicFilters:[]})).nodes)
        .toMatchObject([{candidateId:candidate}]);
      expect(all.nodes.find(node=>node.problemId===landing.lineId)?.path.map(part=>part.kind)).toEqual(["REGION","AREA","SECTOR","BOULDER","PHOTO","PROBLEM"]);
      const first=await browse.page({mode:"TREE",archive:"ALL",limit:1,characteristicFilters:[]});
      const second=await browse.page({mode:"TREE",archive:"ALL",limit:1,characteristicFilters:[],cursor:first.nextCursor});
      expect(second.nodes[0]?.nodeId).not.toBe(first.nodes[0]?.nodeId);
      expect((await browse.page({q:"sea-facing rail",mode:"FLAT",characteristicFilters:[]})).nodes)
        .toMatchObject([{nodeId:`problem:${landing.lineId}`,mapPlaceId:boulder}]);
      const filteredFlat=await browse.page({q:"sea-facing rail",mode:"FLAT",characteristicFilters:[]});
      const filteredTree=await browse.page({q:"sea-facing rail",mode:"TREE",characteristicFilters:[]});
      expect(filteredTree.nodes.map(node=>node.nodeId)).toEqual(filteredFlat.nodes.map(node=>node.nodeId));
      expect(await browse.matchingMapBrowseIds({q:"sea-facing rail",kind:"PROBLEM",archive:"ACTIVE",
        characteristicFilters:[]},[boulder,other])).toEqual({ids:new Set([boulder]),truncated:false});
      expect((await browse.page({sort:"GRADE_ASC",mode:"FLAT",characteristicFilters:[]})).nodes[0]?.grade).toBe("Font 6A");
      const filters=[{key:"LANDING"},{key:"HIGHBALL",facetId:"minimumHeight",value:5}];
      expect((await browse.page({mode:"FLAT",characteristicFilters:filters})).nodes).toEqual([]);
      await owner.query("RESET ROLE");
      await owner.query(`INSERT INTO rockdev.subject_characteristics
        (topo_line_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
        VALUES($1,'HIGHBALL',1,'{"heightMetres":6}'::jsonb,$2,clock_timestamp(),'WEB')`,[landing.lineId,actor]);
      await owner.query(`INSERT INTO rockdev.subject_characteristics
        (topo_line_id,key,value_schema_version,payload,observer_user_id,observed_at,source)
        VALUES($1,'TIDE_DEPENDENT',1,'{}'::jsonb,$2,clock_timestamp(),'WEB')`,[landing.lineId,actor]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      expect((await browse.page({mode:"FLAT",characteristicFilters:filters})).nodes.map(node=>node.nodeId))
        .toEqual([`problem:${landing.lineId}`]);
      expect((await browse.matchingMapPlaceIds([{placeId:boulder,kind:"BOULDER"},{placeId:other,kind:"BOULDER"}],filters,false)))
        .toEqual(new Set([boulder]));
      expect(await browse.matchingMapPlaceIds([{placeId:boulder,kind:"BOULDER"},{placeId:other,kind:"BOULDER"}],
        [{key:"TIDE_DEPENDENT"}],false)).toEqual(new Set([boulder]));
      const workflow=new RockdevTopoWorkflowService(pool,photos,gateway);
      await workflow.archiveProblem(actor,landing.lineId,{mutationId:randomUUID(),reason:"fixture archive"});
      expect((await browse.page({mode:"FLAT",q:"sea-facing",archive:"ACTIVE",characteristicFilters:[]})).nodes).toEqual([]);
      expect((await browse.page({mode:"FLAT",q:"sea-facing",archive:"ARCHIVED",characteristicFilters:[]})).nodes)
        .toMatchObject([{nodeId:`problem:${landing.lineId}`,archiveState:"ARCHIVED"}]);
      expect(await browse.matchingMapBrowseIds({q:"sea-facing",archive:"ARCHIVED",characteristicFilters:[]},[boulder,other]))
        .toEqual({ids:new Set([boulder]),truncated:false});
      await owner.query("RESET ROLE");
      await owner.query("UPDATE rockdev.protected_photos SET publication_state='PENDING_REPLACEMENT' WHERE id=$1",[photo.photoId]);
      await owner.query("SET LOCAL ROLE rockdev_api");
      const pending=await browse.page({mode:"FLAT",archive:"ALL",characteristicFilters:[]});
      expect(pending.nodes.some(node=>node.photoId===photo.photoId)).toBe(false);
      expect(await browse.matchingMapBrowseIds({q:"sea-facing",archive:"ALL",characteristicFilters:[]},[boulder,other]))
        .toEqual({ids:new Set(),truncated:false});
    });
  },60_000);
});
