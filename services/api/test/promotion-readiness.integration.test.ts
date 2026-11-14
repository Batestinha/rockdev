import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {afterAll,beforeAll,describe,expect,it,vi} from 'vitest';
import {RockdevPromotionService} from '../src/rockdev/promotion-service.js';
import {RockdevAccessRouteService} from '../src/rockdev/access-route-service.js';
import {RockdevCharacteristicService} from '../src/rockdev/characteristic-service.js';
import {RockdevSharedApproachServiceV3} from '../src/rockdev/shared-approach-service-v3.js';
import {ApproachNetworkService} from '../src/rockdev/approach-network-service.js';
import {RockdevPhotoService,type RockdevMediaGateway} from '../src/rockdev/photo-service.js';
import {RockdevTopoWorkflowService} from '../src/rockdev/topo-workflow-service.js';
import {loadPlacePromotionMedia} from '../src/rockdev/promotion-media.js';
import {loadPlacePromotionAccess} from '../src/rockdev/promotion-access.js';
import {loadPlacePromotionSharedAccessV3} from '../src/rockdev/promotion-shared-access-v3.js';
import type {AccessService} from '../src/access-service.js';
import type {RockdevCatalogProposalSubmitter} from '../src/rockdev/catalog-proposal-boundary.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('promotion readiness with real transaction modes',()=>{
  let owner:pg.Pool,api:pg.Pool;
  beforeAll(async()=>{
    const url=new URL((await readFile(file!,'utf8')).trim());
    if(url.hostname!=='127.0.0.1'||url.pathname!=='/rockdev'||
      url.port!==process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT)
      throw Error('Isolated promotion test database required');
    owner=new pg.Pool({connectionString:url.toString(),max:2});
    // Unlike discoveryDatabaseFixture, no outer transaction or SAVEPOINT shim:
    // production BEGIN READ ONLY and SERIALIZABLE reach PostgreSQL unchanged.
    api=new pg.Pool({connectionString:url.toString(),options:'-c role=rockdev_api',max:2});
  });
  afterAll(async()=>{await api?.end();await owner?.end();});

  it('reads all loader branches without locks while freeze/submit retain locks and stale-review guards',async()=>{
    const actor=randomUUID(),sector=randomUUID(),boulder=randomUUID(),parking=randomUUID(),entry=randomUUID();
    const start:[number,number]=[-8.505,40],end:[number,number]=[-8.49,40.001];
    await owner.query(`INSERT INTO rockdev.development_place_containers
      (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
      VALUES($1,'SECTOR',0,'Readiness fixture','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.5,40),4326),
        ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[sector,actor]);
    await owner.query(`INSERT INTO rockdev.boulders(id,name,source_kind,created_by,place_epoch,location,
      position_source,creation_origin,standalone_lifecycle,feature_kind,parent_place_id,membership_mode)
      VALUES($1,'Readiness Boulder','DIRECT',$2,2,ST_SetSRID(ST_Point(-8.5,40.001),4326),
        'MANUAL','DIRECT','DEVELOPMENT_STARTED','BOULDER',$3,'AUTOMATIC')`,[boulder,actor,sector]);
    await owner.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
      VALUES($1,'Parking',ST_SetSRID(ST_Point(-8.505,40),4326),'{"source":"MANUAL"}',$2)`,[parking,actor]);
    await owner.query('INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)',[parking,sector,actor]);
    await owner.query(`INSERT INTO rockdev.sector_access_points(id,sector_id,name,location,provenance,created_by)
      VALUES($1,$2,'Entry',ST_SetSRID(ST_Point(-8.49,40.001),4326),'{"source":"MANUAL"}',$3)`,[entry,sector,actor]);
    const common=()=>({mutationId:randomUUID(),observedAt:new Date().toISOString()});
    const destination={kind:'SECTOR_ACCESS_POINT' as const,accessPointId:entry};
    await new RockdevAccessRouteService(api).createRoute(actor,{...common(),name:'Walking approach',parkingId:parking,
      destination,notes:'Fixture',provenance:{source:'MANUAL'},characteristics:[],
      legs:[{legId:randomUUID(),from:{kind:'PARKING',parkingId:parking},to:destination,direction:'BOTH',
        geometry:{type:'LineString',coordinates:[start,end]}}]});
    const grants={check:async()=>({allowed:true})} as unknown as AccessService;
    const submit=vi.fn<RockdevCatalogProposalSubmitter['submitSealedPlaceSnapshot']>(async(_client,_id,payloadSha256)=>
      ({id:randomUUID(),state:'SUBMITTED',payloadSha256,created:true}));
    const promotions=new RockdevPromotionService(api,grants,{submitSealedPlaceSnapshot:submit,
      loadPublicationReceipt:async()=>{throw Error('No live Catalog calls');}});
    const sha='a'.repeat(64),pixels='b'.repeat(64);
    const gateway:RockdevMediaGateway={authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
      finalizeUpload:async()=>({objectKey:`sha256/aa/${sha}`,sha256:sha,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,
        canonicalPixelSha256:pixels,pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
      authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()})};
    const photos=new RockdevPhotoService(api,grants,gateway);
    const upload=await photos.createUploadIntent(actor,boulder,{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,
      mimeType:'image/jpeg',sha256:sha,width:100,height:100,capturedAt:new Date().toISOString()});
    const photo=await photos.completeUpload(actor,upload.uploadId,{});
    await new RockdevCharacteristicService(api,grants).patchPlace(actor,sector,{...common(),
      expectedRevision:Number((await owner.query('SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1',[sector])).rows[0].aggregate_revision),
      upsert:[{key:'TIDE_DEPENDENT',valueSchemaVersion:1,value:{maximumUsableHeightMetres:1.2,referenceStation:'Cascais',datum:'CHART_DATUM'}}],remove:[]});
    expect(await promotions.readiness(actor,sector,'APPROACHES',4)).toMatchObject({ready:true,photos:0});
    expect(await promotions.readiness(actor,sector,'ALL',4)).toMatchObject({ready:false,includedBoulders:0});

    await owner.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),read_contract_version=3,write_contract_version=3 WHERE singleton');
    const approaches=new RockdevSharedApproachServiceV3(api,new ApproachNetworkService(api,'/tmp/unused-readiness-network'));
    const approachId=randomUUID(),segmentId=randomUUID(),pathId=randomUUID();
    await approaches.create(actor,{...common(),approachId,name:'Shared approach',parkingId:parking,
      segments:[{segmentId,sections:[{mode:'FREE',coordinates:[start,end]}]}],
      paths:[{pathId,segmentIds:[segmentId],notes:'',characteristics:[]}],owners:[{sectorId:sector,pathId}]});
    expect(await promotions.readiness(actor,sector,'APPROACHES',6)).toMatchObject({ready:true});
    expect(await promotions.readiness(actor,sector,'ALL',6)).toMatchObject({ready:false});

    const revision=async()=>Number((await owner.query('SELECT aggregate_revision FROM rockdev.development_place_containers WHERE id=$1',[sector])).rows[0].aggregate_revision);
    const freeze={mutationId:randomUUID(),selectedPlaceId:sector,expectedAggregateRevision:await revision(),visibility:'MEMBERS' as const,scope:'APPROACHES' as const};
    const sealed=await promotions.createPlaceSnapshot(actor,freeze,6);
    expect(await promotions.createPlaceSnapshot(actor,freeze,6)).toEqual(sealed);
    const request={mutationId:randomUUID(),expectedSnapshotSha256:sealed.snapshotSha256,expectedAggregateRevision:freeze.expectedAggregateRevision};
    expect(await promotions.submitPlaceSnapshot(actor,sealed.snapshotId,request,{},6)).toMatchObject({replayed:false});
    expect(await promotions.submitPlaceSnapshot(actor,sealed.snapshotId,request,{},6)).toMatchObject({replayed:true});
    expect(submit).toHaveBeenCalledTimes(1);
    const stale=await promotions.createPlaceSnapshot(actor,{...freeze,mutationId:randomUUID()},6);
    await owner.query("UPDATE rockdev.access_parkings SET notes='Changed after review',aggregate_revision=aggregate_revision+1 WHERE id=$1",[parking]);
    await expect(promotions.submitPlaceSnapshot(actor,stale.snapshotId,{...request,mutationId:randomUUID(),expectedSnapshotSha256:stale.snapshotSha256},{},6))
      .rejects.toMatchObject({code:'snapshot_review_mismatch'});
    expect(submit).toHaveBeenCalledTimes(1);

    const drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:pixels});
    await new RockdevTopoWorkflowService(api,photos,gateway).createProblem(actor,drawing.drawingDocumentId,
      {...common(),problemName:null,description:'',characteristics:[]},true);
    await owner.query("UPDATE rockdev.boulders SET standalone_lifecycle='DEVELOPMENT_ADVANCED',aggregate_revision=aggregate_revision+1 WHERE id=$1",[boulder]);
    for(const version of [4,5,6] as const){
      const unfinished=await promotions.readiness(actor,sector,'ALL',version);
      expect(unfinished).toMatchObject({ready:false});
      expect(unfinished.blockers[0]!.message).toMatch(/unfinished|description|drawing|verification/iu);
    }
    expect(await promotions.readiness(actor,sector,'APPROACHES',6)).toMatchObject({ready:true});

    const reader=await api.connect(),contender=await owner.connect();
    try{
      await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      expect((await reader.query('SHOW transaction_read_only')).rows[0]).toEqual({transaction_read_only:'on'});
      expect((await reader.query('SHOW transaction_isolation')).rows[0]).toEqual({transaction_isolation:'repeatable read'});
      await loadPlacePromotionMedia(reader,[boulder],false);
      await loadPlacePromotionAccess(reader,[sector],false);
      await loadPlacePromotionSharedAccessV3(reader,sealed.subtree,false);
      // A readiness read never blocks an editor's row lock.
      await contender.query('BEGIN');
      await contender.query('SELECT id FROM rockdev.access_parkings WHERE id=$1 FOR UPDATE NOWAIT',[parking]);
      await contender.query('ROLLBACK');await reader.query('COMMIT');
      for(const [target,load] of [
        ['photo_submissions',()=>loadPlacePromotionMedia(reader,[boulder],true)],
        ['access_parkings',()=>loadPlacePromotionAccess(reader,[sector],true)],
        ['access_parkings',()=>loadPlacePromotionSharedAccessV3(reader,sealed.subtree,true)],
      ] as const){
        await reader.query('BEGIN ISOLATION LEVEL SERIALIZABLE');await load();
        await contender.query('BEGIN');
        // Every locking loader includes either the photo submission or parking.
        await expect(contender.query(`SELECT id FROM rockdev.${target} FOR UPDATE NOWAIT`)).rejects.toMatchObject({code:'55P03'});
        await contender.query('ROLLBACK');await reader.query('ROLLBACK');
      }
    }finally{await reader.query('ROLLBACK');await contender.query('ROLLBACK');reader.release();contender.release();}
  },30_000);
});
