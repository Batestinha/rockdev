import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {describe,it,expect} from 'vitest';
import {CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,RockdevCompactCnnModelSchema,rockdevDetectorScores} from '@topomare/rockdev-contracts';
import {NationalDetectorService,nationalDigest} from '../src/rockdev/national-detector-service.js';
import {NationalTrainingService,nationalModelMetrics} from '../src/rockdev/national-training-service.js';
import {NationalRankingService} from '../src/rockdev/national-ranking-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import type {AccessService} from '../src/access-service.js';
const file=process.env.ROCKDEV_NATIONAL_TEST_DATABASE_FILE;
describe.skipIf(!file)('national model lifecycle with restricted API role',()=>{
  it('retains unsure visits, freezes spatial evidence, independently checks predictions and withdraws stale models',async()=>{
    const url=new URL((await readFile(file!,'utf8')).trim());
    if(url.hostname!=='127.0.0.1'||url.port!=='55437'||url.pathname!=='/rockdev')throw Error('isolated database required');
    const owner=new pg.Pool({connectionString:url.toString(),max:1}),api=new pg.Pool({connectionString:url.toString(),max:2,options:'-c role=rockdev_api'});
    const actor=randomUUID(),detector=new NationalDetectorService(api),training=new NationalTrainingService(api),ranking=new NationalRankingService(api);
    try{
      await owner.query('UPDATE rockdev.national_processing_control SET paused=true');
      await owner.query('UPDATE rockdev.national_model_ranking_work SET suspended=true');
      const origin=20000+12000*Number((await owner.query("SELECT count(*) n FROM rockdev.national_source_releases WHERE source_id LIKE 'model-fixture-%'")).rows[0].n);
      const coverage=(await owner.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1::float8,20000,$1::float8+8000,40000,3763),4326))::jsonb g',[origin])).rows[0].g;
      const source={schemaVersion:1,contract:'topomare.rockdev.national-detector-source.v1',sourceId:`model-fixture-${randomUUID()}`,sourceVersion:'v1',territory:'MAINLAND',
        title:'Isolated synthetic evidence',acquiredAt:null,product:'DTM',nativeCrs:'EPSG:3763',verticalDatum:'Cascais',resolutionMetres:.5,coverage,license:'CC BY 4.0',attribution:'Fixture',metadataUrl:'https://example.org/fixture',analysisAllowed:true,sampleVerifiedAt:new Date().toISOString(),
        assets:[20000,30000].map(y=>({fileName:`dtm-${y}.tif`,sha256:'a'.repeat(64),byteSize:100,metricBounds:[origin,y,origin+8000,y+10000],downloadUrl:null})),
        access:{fileName:'access.geojson',sha256:'b'.repeat(64),byteSize:100,snapshotAt:new Date().toISOString(),crs:'EPSG:4326'}};
      const profile={profileId:randomUUID(),sourceManifestSha256:nationalDigest(source),geography:coverage,algorithm:'CLIFF_TOE_APRON_GRID_V2',algorithmSha256:'c'.repeat(64),configuration:CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION,configurationSha256:nationalDigest(CLIFF_TOE_APRON_V1_DEFAULT_CONFIGURATION)};
      await detector.register(source,profile,actor);
      const channels=(value:number)=>Object.fromEntries(['slope','roughness','localRelief','curvature'].map(k=>[k,Array(256).fill(value)]));
      const now=new Date().toISOString(),fake=nationalDigest(randomUUID()),blob=randomUUID();
      // Native publication is covered separately. These are explicitly synthetic
      // retained rows in the owned fixture database, never production observations.
      const c=await owner.connect();let candidate='',photo='',location:unknown;
      try{await c.query('BEGIN');
        await c.query(`UPDATE rockdev.national_detector_jobs SET stage='COMPLETED',completed_at=clock_timestamp() WHERE profile_id=$1`,[profile.profileId]);
        await c.query(`INSERT INTO rockdev.national_detector_runs(job_id,run_sha256,generated_at,candidate_count) SELECT id,$2,$3,16 FROM rockdev.national_detector_jobs WHERE profile_id=$1`,[profile.profileId,fake,now]);
        await c.query(`INSERT INTO rockdev.media_blobs(id,object_key,sha256,byte_size,mime_type,width,height,verified_at) VALUES($1,$2,$3,100,'image/png',10,10,$4)`,[blob,`sha256/${fake.slice(0,2)}/${fake}`,fake,now]);
        for(let index=0;index<640;index++){
          const x=origin+250+(index%16)*500,y=20250+Math.floor(index/16)*500,id=randomUUID(),upload=randomUUID(),pid=randomUUID(),truth=index%4!==0,features=channels(truth?1:0);
          const job=(await c.query('SELECT id FROM rockdev.national_detector_jobs WHERE profile_id=$1 AND cell_x=$2 AND cell_y=$3',[profile.profileId,Math.floor(x/2000),Math.floor(y/2000)])).rows[0].id;
          const point=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326))::jsonb g',[x,y])).rows[0].g;
          await c.query(`INSERT INTO rockdev.national_detector_candidates(id,job_id,stable_grid_key,evidence,location,feature_sha256,spatial_block) VALUES($1::uuid,$2,$1::uuid::text,$3,ST_GeomFromGeoJSON($4),$5,$6)`,[id,job,{terrainChannels:features,weightedScore:truth?.9:.1,location:point},JSON.stringify(point),nationalDigest(features),`EPSG:3763:${Math.floor(x/2000)}:${Math.floor(y/2000)}`]);
          await c.query(`INSERT INTO rockdev.detector_evidence_upload_intents(id,national_candidate_id,actor_user_id,mutation_id,request_sha256,original_file_name,staged_object_key,expected_sha256,expected_byte_size,expected_mime_type,expected_width,expected_height,captured_at,expires_at) VALUES($1,$2,$3,$1,$4,'fixture.png',$5,$4,100,'image/png',10,10,$6,clock_timestamp()+interval '1 hour')`,[upload,id,actor,fake,`staged/rockdev/${upload}`,now]);
          await c.query(`INSERT INTO rockdev.detector_evidence_photos(id,upload_intent_id,national_candidate_id,blob_id,uploader_user_id,captured_at,canonical_pixel_sha256,pixel_decoder_sha256,verified_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$6)`,[pid,upload,id,blob,actor,now,fake]);
          if(index===639){candidate=id;photo=pid;location=point;}
          else {const request={schemaVersion:3,candidateId:id,label:truth?'POSITIVE':'NEGATIVE',evidenceId:pid,observation:{location:point,accuracyMetres:5,observedAt:now},note:'Synthetic isolated evidence'};
            await c.query(`INSERT INTO rockdev.national_detector_reviews(id,candidate_id,actor_user_id,label,evidence_photo_id,request_sha256,request) VALUES($1,$2,$3,$4,$5,$6,$7)`,[randomUUID(),id,actor,request.label,pid,nationalDigest(request),request]);}
        }
        await c.query('COMMIT');
      }catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}
      const unsure={schemaVersion:3,candidateId:candidate,label:'UNSURE'},review={schemaVersion:3,candidateId:candidate,label:'POSITIVE',evidenceId:photo,observation:{location,accuracyMetres:5,observedAt:new Date().toISOString()}};
      expect((await detector.review(actor,unsure)).replayed).toBe(false);
      await expect(detector.review(randomUUID(),review)).rejects.toMatchObject({code:'evidence_not_owned'});
      expect((await detector.review(actor,review)).replayed).toBe(false);
      expect((await detector.review(actor,unsure)).replayed).toBe(true);
      expect((await detector.review(actor,review)).replayed).toBe(true);
      expect(await training.items(profile.profileId)).toHaveLength(640);
      const frozen=await training.freeze(profile.profileId,actor);expect(await training.freeze(profile.profileId,actor)).toEqual(frozen);
      expect(await training.claim()).toBeUndefined();
      await owner.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
      const work=(await training.claim())!;expect(work.snapshot.snapshotId).toBe(frozen.snapshotId);
      const model=RockdevCompactCnnModelSchema.parse({schemaVersion:1,contract:'topomare.rockdev.terrain-cnn.v1',modelVersion:'synthetic-isolated-model',inputSize:16,channelOrder:['slope','roughness','localRelief','curvature'],filters:Array.from({length:8},()=>({bias:0,kernels:Object.fromEntries(['slope','roughness','localRelief','curvature'].map(k=>[k,Array(9).fill(0)]))})),denseWeights:Array(8).fill(0),denseBias:10});
      const receipt={schemaVersion:1,contract:'topomare.rockdev.national-model-receipt.v1',snapshotId:frozen.snapshotId,snapshotSha256:frozen.snapshotSha256,profileSha256:work.snapshot.profileSha256,model,modelSha256:nationalDigest(model),trainerSha256:fake,imageDigest:`sha256:${fake}`,seed:parseInt(frozen.snapshotSha256.slice(0,8),16),thresholds:{heuristic:.35,model:.5,ensemble:.55},holdout:nationalModelMetrics(model,work.snapshot.items),trainedAt:new Date().toISOString()};
      await expect(training.publish({...receipt,holdout:{...receipt.holdout,precision:0}},work.leaseId)).rejects.toMatchObject({code:'model_metrics'});
      expect((await training.publish(receipt,work.leaseId)).gatePassed).toBe(true);expect((await training.publish(receipt,work.leaseId)).replayed).toBe(true);
      expect((await training.activeModels([profile.profileId])).size).toBe(0);
      await training.activate(frozen.snapshotId,actor);expect((await training.activeModels([profile.profileId])).size).toBe(1);
      const rank=(await ranking.claim())!,results=rank.candidates.map(i=>{const {heuristicScore,modelScore,ensembleScore}=rockdevDetectorScores(rank.model,i.channels);return {candidateId:i.candidateId,heuristicScore,modelScore,ensembleScore};});
      expect(rank.snapshotId).toBe(frozen.snapshotId);
      await expect(ranking.publish({work:rank,results:results.map((r,i)=>i? r:{...r,modelScore:0})})).rejects.toMatchObject({code:'ranking_binding'});
      expect((await ranking.publish({work:rank,results})).replayed).toBe(false);expect((await ranking.publish({work:rank,results})).replayed).toBe(true);
      const coordinates=(location as {coordinates:[number,number]}).coordinates;
      const viewport={west:coordinates[0]-.00001,south:coordinates[1]-.00001,east:coordinates[0]+.00001,north:coordinates[1]+.00001,limit:500,offset:0};
      expect((await detector.mapCandidates(viewport,ids=>training.activeModels(ids))).candidates).toEqual([
        expect.objectContaining({candidateId:candidate,status:'CONFIRMED'}),
      ]);
      const access={check:async()=>({allowed:true}),currentActor:()=>({topomareUserId:actor})} as unknown as AccessService;
      const boulder=await new RockdevPlaceService(api,access).createBoulder(actor,{mutationId:randomUUID(),name:'Explicit human-created candidate fixture',parentPlaceId:null,expectedParentAggregateRevision:null,location,positionSource:'MANUAL',nationalCandidateId:candidate});
      expect((await api.query('SELECT evidence_photo_id FROM rockdev.national_candidate_places WHERE boulder_id=$1',[boulder.place.placeId])).rows[0].evidence_photo_id).toBe(photo);
      const reviewId=(await api.query("SELECT id FROM rockdev.national_detector_reviews WHERE candidate_id=$1 AND label='POSITIVE'",[candidate])).rows[0].id;
      const correction={mutationId:randomUUID(),reviewId,priorCorrectionId:null,reason:'Withdraw isolated evidence after review',review:unsure};
      expect((await detector.correct(actor,correction)).replayed).toBe(false);expect((await detector.correct(actor,correction)).replayed).toBe(true);
      await expect(detector.correct(actor,{...correction,mutationId:randomUUID()})).rejects.toMatchObject({code:'review_conflict'});
      expect((await training.activeModels([profile.profileId])).size).toBe(0);await expect(training.activate(frozen.snapshotId,actor)).rejects.toMatchObject({code:'model_gate'});
      expect((await detector.mapCandidates(viewport,ids=>training.activeModels(ids))).candidates).toEqual([
        expect.objectContaining({candidateId:candidate,status:'UNREVIEWED',ensembleScore:.9}),
      ]);
      const negative=(await owner.query(`SELECT c.id,ST_X(c.location) x,ST_Y(c.location) y FROM rockdev.national_detector_candidates c
        JOIN rockdev.national_effective_reviews r ON r.candidate_id=c.id WHERE r.label='NEGATIVE' AND c.job_id IN
        (SELECT id FROM rockdev.national_detector_jobs WHERE profile_id=$1) LIMIT 1`,[profile.profileId])).rows[0];
      const suppressed=randomUUID();
      await owner.query(`INSERT INTO rockdev.national_detector_candidates(id,job_id,stable_grid_key,evidence,location,feature_sha256,spatial_block)
        SELECT $2,job_id,$2::uuid::text,jsonb_set(evidence,'{location}',ST_AsGeoJSON(ST_Translate(location,.001,0))::jsonb),
        ST_Translate(location,.001,0),feature_sha256,spatial_block FROM rockdev.national_detector_candidates WHERE id=$1`,[negative.id,suppressed]);
      expect((await detector.mapCandidates({west:negative.x+.00099,east:negative.x+.00101,south:negative.y-.00001,north:negative.y+.00001,limit:500,offset:0})).candidates).toEqual([]);
      await expect(owner.query('DELETE FROM rockdev.national_candidate_predictions WHERE snapshot_id=$1',[frozen.snapshotId])).rejects.toThrow('immutable');
      expect(Number((await owner.query('SELECT count(*) n FROM rockdev.national_detector_reviews WHERE candidate_id=$1',[candidate])).rows[0].n)).toBe(2);
    }finally{await owner.query('UPDATE rockdev.national_processing_control SET paused=true');await api.end();await owner.end();}
  },120000);
});
