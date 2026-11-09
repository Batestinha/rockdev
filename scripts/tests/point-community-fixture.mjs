// Called by a real-browser route inside the disposable PostGIS rollback.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {applyUseFeedback} from '../../services/api/src/rockdev/discovery-use-feedback.ts';
import {pointFeedbackPartition,pointLearningStatus,pointLearningEvidence,trainPointCommunity} from '../../services/api/src/rockdev/discovery-point-learning.ts';
import {DiscoveryLearningService} from '../../services/api/src/rockdev/discovery-learning-service.ts';
import {discoveryDigest} from '../../services/api/src/rockdev/discovery-support.ts';
export async function pointCommunityChecks(db){
 const checks=[],check=(name,passed,detail)=>{checks.push({name,passed,...(detail?{detail}:{})});assert(passed,name);};
 await db.query('SAVEPOINT point_community');
 try{
  const job=randomUUID(),actor=randomUUID(),sha='9'.repeat(64),groups={TRAIN:[],VALIDATION:[],TEST:[]};
  await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
   VALUES($1,$2,'SCAN','{"terrain":{"source":{"sourceId":"community-fixture","nativeCrs":"EPSG:3763","format":"LAS_LAZ"},"cell":{"bounds":[-100000,-200000,100000,200000]}},"configuration":{"engine":"POINT_CLOUD_V1"}}'::jsonb||jsonb_build_object('configuration',jsonb_build_object('engine','POINT_CLOUD_V1','scannerRevision',rockdev.discovery_current_scanner_revision())),$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,sha]);
  // 6 km steps cross the 2 km five-colour learning grid, so every partition is reached quickly.
  for(let i=0;Object.values(groups).some(a=>a.length<3);i++){
   if(i>=400)throw Error('Fixture grid never reached every learning partition');
   const x=-100000+(i%20)*6000+1000,y=-200000+Math.floor(i/20)*6000+1000;
   const part=pointFeedbackPartition(x,y).partition;if(groups[part]?.length<3)groups[part].push([x,y]);
  }
  const samples=[];
  const fakeLearning={scene(){throw Error('Point feedback attempted to read a raster scene');}};
  async function seed(x,y,presence,{observe=true,engine='POINT_CLOUD_V1'}={}){
   const object=randomUUID(),candidate=randomUUID(),observation=randomUUID();
   const location=(await db.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),15)::jsonb g',[x,y])).rows[0].g;
   const payload={score:.5,measurementStatus:{contract:'topomare.rockdev.point-measurement-status.v2',height:'ESTIMATED',base:'UNRESOLVED',extent:'RESOLVED',attachment:'UNKNOWN',material:'ROCK_SUPPORTED'},metrics:{prominenceMetres:presence?8:2.1,heightMetres:presence?8:2.1,faceSlopeDegrees:65,baseMeanSlopeDegrees:3,baseP90SlopeDegrees:4,baseMaxStepMetres:.1},
    pointEvidence:{surfacePoints:100,facePoints:40,supportedProfiles:presence?10:3,competingClassFraction:presence?0:.1,multipleReturnFraction:0,medianPlanarity:.5,medianScattering:.05,elongation:1},
    base:{},geology:{},geologicalGate:{decision:'NO_VETO'},exclusionReasons:[]};
   await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_Buffer(ST_GeomFromGeoJSON($2)::geography,2)::geometry)`,[object,JSON.stringify(location)]);
   await db.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT $1::uuid,$2::uuid,$3::uuid,$1::text,'BOULDER','LIDAR',$4,'community-fixture',$5,location,footprint,.5,$6,false FROM rockdev.discovery_objects WHERE id=$2`,
    [candidate,object,job,engine,sha,JSON.stringify(payload)]);
   const observationData={kind:'BOULDER',location,method:'PLACE_STAGE',placeId:randomUUID(),lifecycle:presence?'DEVELOPMENT_ADVANCED':'BUSTED',horizontalUncertaintyMetres:2};
   if(observe)await db.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
    VALUES($1,$2,1,$3,$4,$5,$6,'PLACE_STAGE',clock_timestamp())`,[observation,object,actor,sha,JSON.stringify(observationData),presence?'PRESENT':'ABSENT']);
   return {object,candidate,observation,payload,observationData,presence};
  }
  for(const [part,areaList] of Object.entries(groups)){for(let a=0;a<(part==='TRAIN'?3:2);a++){
   const [x,y]=areaList[a];for(let i=0;i<(part==='TRAIN'?40:12);i++)samples.push(await seed(x+i*10,y,i%2===0));
  }
   if(part==='TRAIN'){
    await db.query('SAVEPOINT missing_holdout');await db.query('SET LOCAL ROLE rockdev_api');
    await applyUseFeedback(db,fakeLearning,512);await trainPointCommunity(db);
    const rejected=(await db.query('SELECT model FROM rockdev.discovery_point_rank_models')).rows[0].model;
    check('missing-held-out-feedback-prevents-promotion',!rejected.accepted&&rejected.reasonCodes.includes('TEST_FEEDBACK_INSUFFICIENT')
      &&!(await db.query('SELECT 1 FROM rockdev.discovery_point_rank_active')).rowCount);
    await db.query('ROLLBACK TO SAVEPOINT missing_holdout');
   }
  }
  const ignored=await seed(groups.TRAIN[0][0]+1000,groups.TRAIN[0][1],true,{observe:false});
  const raster=await seed(groups.TRAIN[0][0]+2000,groups.TRAIN[0][1],true,{engine:'GEOMETRY'});
  const buffered=await seed(groups.TRAIN[0][0]-900,groups.TRAIN[0][1],true);
  await db.query('SET LOCAL ROLE rockdev_api');
  await applyUseFeedback(db,fakeLearning,512);await applyUseFeedback(db,fakeLearning,512);
  const rows=(await db.query('SELECT * FROM rockdev.discovery_point_examples')).rows;
  check('community-feedback-is-deduplicated',rows.length===samples.length+1&&new Set(rows.map(r=>r.object_id)).size===rows.length);
  check('unreviewed-predictions-are-not-labels',!rows.some(r=>r.object_id===ignored.object));
  check('point-learning-never-uses-raster-source',!rows.some(r=>r.object_id===raster.object));
  check('partition-buffer-is-retained-without-training',rows.find(r=>r.object_id===buffered.object)?.partition==='BUFFER');
  check('unreviewed-point-result-is-visible',(await db.query('SELECT id FROM rockdev.discovery_effective_candidate_read($1)',[[ignored.object]])).rows[0]?.id===ignored.candidate);
  const status=await pointLearningStatus(db),evidence=await pointLearningEvidence(db);
  check('held-out-feedback-does-not-count-as-training',status.positives===60&&status.negatives===60&&status.trainingAreas===3&&status.ready);
  check('community-status-is-explicitly-point-based',status.learningMode==='POINT_COMMUNITY'&&evidence[0].partitions.TEST.positiveObjects===12);
  await trainPointCommunity(db);
  const model=(await db.query('SELECT * FROM rockdev.discovery_point_rank_models')).rows[0];
  check('actual-ranking-weights-trained',model.model.weights.some(w=>Math.abs(w)>.01));
  check('geographic-ranking-checks-pass',model.model.accepted&&model.model.metrics.VALIDATION.auc===1&&model.model.metrics.TEST.auc===1,{metrics:model.model.metrics,weights:model.model.weights,snapshotSha256:model.snapshot_sha256});
  check('partial-feedback-does-not-claim-area-accuracy',model.model.accuracy==='AREA_PRECISION_RECALL_NOT_ESTABLISHED');
  check('model-retains-immutable-source-and-observation-bindings',model.snapshot.objectExamples.length===samples.length+1&&model.snapshot.objectExamples.every(e=>e.source_sha256===sha&&e.observation_id));
  const ranked=[];for(const sample of samples.slice(0,2))ranked.push((await db.query("SELECT rockdev.discovery_point_rank($1,'BOULDER',.5) score",[JSON.stringify(sample.payload)])).rows[0].score);
  check('learned-ranking-separates-corrected-negatives',ranked[0]>.5&&ranked[1]<.5&&ranked.every(n=>n>=.3&&n<=.7));
  const visible=(await db.query('SELECT score,excluded FROM rockdev.discovery_effective_candidate_read($1)',[[ignored.object]])).rows[0];
  check('published-rank-uses-point-model',visible.score===ranked[0]&&!visible.excluded);
  check('ranking-never-removes-an-exclusion',(await db.query('SELECT excluded FROM rockdev.discovery_effective_candidate_read($1)',[[samples[1].object]])).rows[0].excluded);
  const history=await new DiscoveryLearningService({query:(...args)=>db.query(...args)}).history();
  check('point-ranking-history-is-readable',history.pointEvaluations.length===1&&history.pointEvaluations[0].active);
  const before=discoveryDigest((await db.query('SELECT id,payload,score,excluded FROM rockdev.discovery_candidates ORDER BY id')).rows);
  await trainPointCommunity(db);
  check('unchanged-feedback-does-not-retrain',(await db.query('SELECT count(*)::int n FROM rockdev.discovery_point_rank_models')).rows[0].n===1);
  await db.query('SAVEPOINT ranking_rollback');
  const pool={query:(...args)=>db.query(...args),connect:async()=>({query:(sql,params)=>db.query(sql==='BEGIN'?'SAVEPOINT ranking_command':sql==='COMMIT'?'RELEASE SAVEPOINT ranking_command':sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT ranking_command':sql,params),release(){}})};
  const rollback=await new DiscoveryLearningService(pool).rollback(actor,'LIDAR');
  check('administrative-rollback-pauses-point-ranking',rollback.paused&&rollback.activeModel===null&&(await pointLearningStatus(db)).paused);
  await db.query('ROLLBACK TO SAVEPOINT ranking_rollback');
  await db.query('RESET ROLE');
  const corrected=samples[0];
  await db.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
   VALUES($1,$2,2,$3,$4,$5,'ABSENT','PLACE_STAGE',clock_timestamp())`,[randomUUID(),corrected.object,actor,sha,JSON.stringify({...corrected.observationData,lifecycle:'BUSTED'})]);
  await db.query('SET LOCAL ROLE rockdev_api');
  check('correction-invalidates-dependent-ranking',(await db.query('SELECT invalidated FROM rockdev.discovery_point_rank_active')).rows[0].invalidated);
  check('stale-ranking-falls-back-to-geometry',(await db.query("SELECT rockdev.discovery_point_rank($1,'BOULDER',.5) score",[JSON.stringify(corrected.payload)])).rows[0].score===.5);
  await applyUseFeedback(db,fakeLearning,512);
  const after=await pointLearningStatus(db);
  check('correction-replaces-one-example',after.positives===59&&after.negatives===61);
  check('learning-preserves-native-evidence',before===discoveryDigest((await db.query('SELECT id,payload,score,excluded FROM rockdev.discovery_candidates ORDER BY id')).rows));
  await db.query('RESET ROLE');
  return checks;
 }finally{await db.query('ROLLBACK TO SAVEPOINT point_community');}
}
