// Regional learning against a real database: a detector's findings in one region become a model only through the
// gates, nothing that is not a person's determination teaches it, and going back is one step that holds.
import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {describe,it,expect} from 'vitest';
import {cellKey,cellOf,cellRing,projector,resolveCoordinateSystem,type ProcessingGrid} from '@topomare/geography-contracts';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {learningPartition} from '@topomare/rockdev-contracts';
import {applyClimbingReplica} from '../src/rockdev/climbing-cache.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {reconcileEvidence} from '../src/rockdev/lead-reconciliation.js';
import {LeadService} from '../src/rockdev/lead-service.js';
import {RegionalLearning} from '../src/rockdev/regional-learning.js';
import {runtimeDatabaseFixture as discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const REGION='learning-fixture',DETECTOR='terrain-morphology@1',SOURCE='DATASET:learning-fixture:hills';
const grid:ProcessingGrid={crs:'EPSG:25830',cellSizeMetres:500,originX:0,originY:0,overlapMetres:25};
const project=projector(resolveCoordinateSystem(grid.crs)!);
// A block of five by five 2 km squares: five for testing, five for validation, fifteen for training.
const GX=220,GY=2190;
const squares=[...Array(25).keys()].map(index=>{const gx=GX+index%5,gy=GY+Math.floor(index/5);return {gx,gy,...learningPartition(grid.crs,gx*2000+1000,gy*2000+1000)};});
const test=squares.filter(square=>square.partition==='TEST'),validation=squares.filter(square=>square.partition==='VALIDATION').slice(0,2),training=squares.filter(square=>square.partition==='TRAIN').slice(0,4);
/** A position inside a square, clear of its border and 150 m from its neighbours in the square. */
const spot=(square:{gx:number;gy:number},index:number):[number,number]=>[square.gx*2000+250+(index%10)*150,square.gy*2000+250+Math.floor(index/10)*150];
const point=(xy:[number,number])=>({type:'Point' as const,coordinates:project.inverse(xy) as [number,number]});
const planId=randomUUID();

type Thing={xy:[number,number];score:number;height:number};
async function detect(c:PoolClient,thing:Thing,over:Record<string,unknown>={}){
  const cell=cellKey(cellOf(grid,thing.xy)),key=`${thing.xy[0]}:${thing.xy[1]}`;
  const input={id:randomUUID(),kind:'DETECTION',source:SOURCE,detector:DETECTOR,sourceKey:`dataset:hills:${key}`,contentSha256:discoveryDigest({key,over}),
    binding:{edition:'e1',planId,bindingSha256:'b'.repeat(64),cellKey:cell,regionId:REGION,datasetId:'hills',detector:'terrain-morphology'},target:'BOULDER',scope:'OBJECT',
    geometry:point(thing.xy),uncertaintyMetres:4,score:thing.score,summary:{metrics:{heightMetres:thing.height,areaSquareMetres:12}},payload:null,actorId:null,recordedAt:new Date().toISOString(),regionId:REGION,...over};
  const result=await reconcileEvidence(c,input as never);
  return result.leadId;
}
const found=(c:PoolClient,lead:string,determination:string,method='FIELD',detail:Record<string,unknown>={})=>c.query(
  `INSERT INTO rockdev.lead_findings(id,lead_id,determination,method,actor_id,observed_at,detail,mutation_id) VALUES($1,$2,$3,$4,'user:fixture',clock_timestamp(),$5,$6) RETURNING id`,
  [randomUUID(),lead,determination,method,JSON.stringify(detail),randomUUID()]).then(result=>result.rows[0].id as string);
/** What a square of ground holds: real boulders that score well, mistakes that score badly, and a few mistakes that look real. */
async function populate(c:PoolClient,square:{gx:number;gy:number},counts:{real:number;mistakes:number;lookalikes:number},offset=0){
  for(let i=0;i<counts.real;i++)await found(c,await detect(c,{xy:spot(square,offset+i),score:.55+.04*(i%10),height:3+i%4}),'PRESENT');
  for(let i=0;i<counts.mistakes;i++)await found(c,await detect(c,{xy:spot(square,offset+counts.real+i),score:.12+.03*(i%10),height:1+.2*(i%5)}),'ABSENT',i%2?'FIELD':'IMAGERY');
  for(let i=0;i<counts.lookalikes;i++)await found(c,await detect(c,{xy:spot(square,offset+counts.real+counts.mistakes+i),score:.6+.04*i,height:3+i}),'ABSENT');
}
const record=(kind:'BOULDER'|'CLIFF',xy:[number,number],precision:'PRECISE'|'APPROXIMATE'='PRECISE')=>ClimbingRecordSchema.parse({id:randomUUID(),revision:1,kind,name:'Known '+kind.toLowerCase(),description:'',parentId:null,
  stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point:point(xy),footprint:null,horizontalUncertaintyMetres:precision==='PRECISE'?3:null,precision,evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
const explanation=async(c:PoolClient,lead:string)=>(await c.query<{confidence:number;explanation:string[]}>(`SELECT l.confidence,ARRAY(SELECT jsonb_array_elements_text(a.assessment->'existence'->'explanation')) explanation
  FROM rockdev.leads l JOIN rockdev.lead_assessments a ON a.id=l.assessment_id WHERE l.id=$1`,[lead])).rows[0]!;

describe.skipIf(!file)('regional learning',()=>{
  it('learns from what people found, promotes only through the gates, never from what is not a determination, and goes back in one step',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    // The detector's plan with every cell of the block finished, as the schedule would have left it.
    await c.query(`INSERT INTO rockdev.detection_plans(id,region_id,region_revision,region_title,dataset_id,dataset_key,dataset_title,dataset_kind,edition_id,detector_key,detector_version,settings,grid,
        coordinate_systems,resolution_metres,binding_sha256,extent,runner,state,listed) VALUES($1,$2,'r1','Learning fixture',$3,'hills','Hills','ELEVATION',$4,'terrain-morphology','1','{}',$5,'[]',2,$6,'CELL','BUILT_IN','ACTIVE',true)`,
      [planId,REGION,randomUUID(),randomUUID(),JSON.stringify(grid),'b'.repeat(64)]);
    const finished=new Set<string>();
    const finish=async(xy:[number,number])=>{const cell=cellOf(grid,xy),key=cellKey(cell);if(finished.has(key))return;finished.add(key);
      await c.query(`INSERT INTO rockdev.detection_cells(plan_id,cell_key,input_sha256,footprint,state) VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4),4326),'COMPLETED')`,
        [planId,key,'c'.repeat(64),JSON.stringify({type:'Polygon',coordinates:[cellRing(grid,project,cell)]})]);};
    for(const square of [...test,...validation,...training])for(let i=0;i<60;i++)await finish(spot(square,i));
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await c.query('SET LOCAL ROLE rockdev_api');
    const learning=new RegionalLearning(pool,{enabled:true}),leads=new LeadService(pool),admin=randomUUID();

    // Too little to learn from: nothing is trained, nothing is activated, and the detector's own rules stay in use.
    await populate(c,training[0]!,{real:22,mistakes:12,lookalikes:2});
    expect(await learning.run()).toEqual([{regionId:REGION,detector:DETECTOR,outcome:'NOT_READY'}]);
    expect((await c.query('SELECT 1 FROM rockdev.regional_learning_activations')).rowCount).toBe(0);
    let status=(await learning.status()).scopes.find(scope=>scope.regionId===REGION)!;
    expect(status).toMatchObject({detector:DETECTOR,active:null,paused:false,classes:[{class:'BOULDER',ready:false,missing:['POSITIVES','NEGATIVES','AREAS'],categories:{CONFIRMED:22,FALSE_POSITIVE:14}}]});

    // Two open detections nobody has looked at: one that scores like a real boulder and one that scores like a mistake.
    const likely=await detect(c,{xy:spot(training[1]!,58),score:.8,height:4}),unlikely=await detect(c,{xy:spot(training[1]!,59),score:.2,height:1.2});
    expect((await explanation(c,unlikely))).toMatchObject({confidence:.2,explanation:['SOURCE_SCORE']});

    for(const square of training.slice(1))await populate(c,square,{real:22,mistakes:12,lookalikes:2});
    for(const square of validation)await populate(c,square,{real:22,mistakes:12,lookalikes:2});
    for(const square of test)await populate(c,square,{real:22,mistakes:12,lookalikes:2});

    // What must not teach anything.
    const quiet=test[0]!;
    // An imported map feature a person confirmed is not this detector's detection.
    await found(c,await detect(c,{xy:spot(quiet,40),score:.9,height:4},{kind:'IMPORT',source:'DATASET:learning-fixture:mapped',detector:'feature-import@1'}),'PRESENT');
    // What the catalogue of climbing records or a place's stage says is not a person looking at this thing.
    await found(c,await detect(c,{xy:spot(quiet,41),score:.9,height:4}),'PRESENT','CATALOG_SOURCE');
    await found(c,await detect(c,{xy:spot(quiet,42),score:.9,height:4}),'INCONCLUSIVE');
    // A finding taken back.
    const withdrawn=await detect(c,{xy:spot(quiet,43),score:.9,height:4}),taken=await found(c,withdrawn,'ABSENT');
    await c.query(`INSERT INTO rockdev.lead_finding_withdrawals(finding_id,actor_id,reason) VALUES($1,'user:fixture','Wrong boulder')`,[taken]);
    // A lead closed by a rule because a known place lies inside it: the place being near decides nothing about the thing.
    const contained=await detect(c,{xy:spot(quiet,44),score:.9,height:4});
    await c.query(`INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis) VALUES($1,$2,'ALREADY_KNOWN','AUTOMATIC_CONTAINMENT')`,[randomUUID(),contained]);
    await c.query(`UPDATE rockdev.leads SET resolution='ALREADY_KNOWN' WHERE id=$1`,[contained]);
    // What does teach, each in its own way.
    const busted=await detect(c,{xy:spot(quiet,45),score:.15,height:1});
    const revision=(await c.query<{revision:number}>('SELECT revision FROM rockdev.leads WHERE id=$1',[busted])).rows[0]!.revision;
    await leads.resolveLead(admin,busted,{mutationId:randomUUID(),expectedRevision:revision,resolution:'BUSTED',reason:'Walked the slope: scree only'});
    await found(c,await detect(c,{xy:spot(quiet,46),score:.2,height:1.4}),'WRONG_TARGET','FIELD',{correctTarget:'CLIFF'});
    await found(c,await detect(c,{xy:spot(quiet,47),score:.25,height:1.6}),'UNSUITABLE');
    // Known places on analysed ground: five the detector did not propose, one right beside a detection, one whose
    // position is only approximate, and one on ground that was never analysed.
    const beside=spot(quiet,0),missed=[50,51,52,53,54].map(index=>record('BOULDER',spot(quiet,index)));
    const places=[...missed,record('BOULDER',[beside[0]+10,beside[1]]),record('BOULDER',spot(quiet,55),'APPROXIMATE'),record('BOULDER',[GX*2000-5000,GY*2000-5000]),record('CLIFF',spot(quiet,56))];
    await c.query('RESET ROLE');
    await applyClimbingReplica(c,'0',{consumer:'rockdev-cache',through:'1',hasMore:false,entries:places.map(place=>({id:place.id,revision:1,available:true,aliases:[place.id],record:place}))});
    await c.query('SET LOCAL ROLE rockdev_api');

    status=(await learning.status()).scopes.find(scope=>scope.regionId===REGION)!;
    expect(status.classes[0]).toMatchObject({ready:true,missing:[],
      partitions:{TRAIN:{positives:88,negatives:56,areas:4},VALIDATION:{positives:44,negatives:28,areas:2},TEST:{positives:115,negatives:73,areas:5}},
      categories:{CONFIRMED:242,FALSE_POSITIVE:155,WRONG_CLASS:1,UNSUITABLE:1,MISSED:5}});
    expect(status.undecided).toBe(1);

    // The round: one snapshot, one model, one evaluation that passes every gate, one activation.
    const round=await learning.run();
    expect(round).toEqual([{regionId:REGION,detector:DETECTOR,outcome:'PROMOTED',modelSha256:expect.stringMatching(/^[a-f0-9]{64}$/u)}]);
    const first=round[0]!.modelSha256!;
    const evaluation=(await c.query<{gate_passed:boolean;reason_codes:string[];baseline_model_sha256:string|null;metrics:{current:{byClass:{BOULDER:Record<string,number>}};baseline:{byClass:{BOULDER:Record<string,number>}}}}>(
      'SELECT gate_passed,reason_codes,baseline_model_sha256,metrics FROM rockdev.regional_learning_evaluations')).rows;
    expect(evaluation).toHaveLength(1);
    expect(evaluation[0]).toMatchObject({gate_passed:true,reason_codes:[],baseline_model_sha256:null});
    // Against the detector's own rules, which propose every detection: the same real boulders, far fewer mistakes.
    expect(evaluation[0]!.metrics.baseline.byClass.BOULDER).toMatchObject({truePositives:110,falsePositives:73,falseNegatives:5,missed:5,positiveObjects:115,negativeObjects:73,areas:5});
    expect(evaluation[0]!.metrics.current.byClass.BOULDER).toMatchObject({truePositives:110,falsePositives:10,falseNegatives:5,missed:5});
    expect(evaluation[0]!.metrics.current.byClass.BOULDER!.recall).toBeGreaterThanOrEqual(.85);
    expect(evaluation[0]!.metrics.current.byClass.BOULDER!.negativeSpecificity).toBeGreaterThanOrEqual(.8);
    status=(await learning.status()).scopes.find(scope=>scope.regionId===REGION)!;
    expect(status.active).toMatchObject({modelSha256:first,reason:'AUTOMATIC_QUALITY_GATE_PASSED',datasetSources:[SOURCE]});
    expect(status.evaluations[0]!.metrics.current.byGroup).toHaveLength(5);

    // The model reads its detector's leads again: the likely one stays likely, the unlikely one is said to be under the bar.
    while(await learning.assessWaiting(200)>0);
    expect((await explanation(c,likely)).explanation).toEqual(['MODEL_CALIBRATED_SCORE']);
    const low=await explanation(c,unlikely);
    expect(low.explanation).toEqual(['MODEL_CALIBRATED_SCORE','BELOW_MODEL_BAR']);
    expect(low.confidence).toBeLessThan(.2);
    // Its qualification ends at its region's datasets: the same detector's work from another dataset is left as it is.
    const elsewhere=await detect(c,{xy:spot(training[2]!,57),score:.2,height:1.2},{source:'DATASET:learning-fixture:other-hills'});
    expect((await explanation(c,elsewhere)).explanation).toEqual(['SOURCE_SCORE']);

    // Nothing new: nothing happens, and nothing is written twice.
    expect((await learning.run())[0]!.outcome).toBe('UNCHANGED');
    expect((await c.query('SELECT 1 FROM rockdev.regional_learning_snapshots')).rowCount).toBe(1);

    // The database itself refuses a model that did not pass, whoever asks.
    const snapshot=(await c.query<{id:string}>('SELECT id FROM rockdev.regional_learning_snapshots')).rows[0]!.id;
    const model=(await c.query<{model:Record<string,unknown>}>('SELECT model FROM rockdev.regional_learning_models')).rows[0]!.model;
    const failedSha='f'.repeat(64),failedEvaluation=randomUUID(),secondSha='e'.repeat(64),secondEvaluation=randomUUID();
    for(const [sha,evaluationId,passed] of [[failedSha,failedEvaluation,false],[secondSha,secondEvaluation,true]] as const){
      await c.query('INSERT INTO rockdev.regional_learning_models(model_sha256,region_id,detector,snapshot_id,model) VALUES($1,$2,$3,$4,$5)',[sha,REGION,DETECTOR,snapshot,JSON.stringify(model)]);
      await c.query('INSERT INTO rockdev.regional_learning_evaluations(id,region_id,detector,model_sha256,snapshot_id,baseline_model_sha256,metrics,gate_passed,reason_codes) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',
        [evaluationId,REGION,DETECTOR,sha,snapshot,first,JSON.stringify(evaluation[0]!.metrics),passed,passed?[]:['F2_NOT_IMPROVED']]);
    }
    const activate=(sha:string,evaluationId:string,region=REGION)=>c.query(`INSERT INTO rockdev.regional_learning_activations(id,region_id,detector,model_sha256,evaluation_id,reason) VALUES($1,$2,$3,$4,$5,'AUTOMATIC_QUALITY_GATE_PASSED')`,
      [randomUUID(),region,DETECTOR,sha,evaluationId]);
    for(const attempt of [()=>activate(failedSha,failedEvaluation),()=>activate(failedSha,secondEvaluation),()=>activate(secondSha,secondEvaluation,'another-region')]){
      await c.query('SAVEPOINT refused');
      await expect(attempt()).rejects.toMatchObject({code:'23514'});
      await c.query('ROLLBACK TO SAVEPOINT refused');
    }
    await c.query('SAVEPOINT kept');
    await expect(c.query('UPDATE rockdev.regional_learning_evaluations SET gate_passed=true,reason_codes=$1 WHERE id=$2',[[],failedEvaluation])).rejects.toThrow();
    await c.query('ROLLBACK TO SAVEPOINT kept');
    // A second model that did pass takes over from the first.
    await activate(secondSha,secondEvaluation);

    // Going back: one step to the model before, automatic promotion held, and the same request twice is one rollback.
    const mutationId=randomUUID(),back=await learning.rollback(admin,{mutationId,regionId:REGION,detector:DETECTOR});
    expect(back).toEqual({regionId:REGION,detector:DETECTOR,activeModel:first,paused:true,replayed:false});
    expect(await learning.rollback(admin,{mutationId,regionId:REGION,detector:DETECTOR})).toMatchObject({activeModel:first,replayed:true});
    await expect(learning.rollback(admin,{mutationId,regionId:'another-region',detector:DETECTOR})).rejects.toMatchObject({status:409,code:'learning_mutation_reused'});
    expect((await c.query(`SELECT 1 FROM rockdev.regional_learning_activations WHERE reason='HUMAN_ROLLBACK'`)).rowCount).toBe(1);
    expect((await learning.run())[0]!.outcome).toBe('PAUSED');

    // With promotion running again, findings that make the detector look worse do not unseat what is in use:
    // forty mistakes on test ground that look exactly like real boulders.
    await learning.control(admin,{regionId:REGION,detector:DETECTOR,paused:false});
    for(const [index,square] of test.entries())await populate(c,square,{real:0,mistakes:0,lookalikes:8},60+index);
    const refused=(await learning.run())[0]!;
    expect(refused.outcome).toBe('REFUSED');
    expect(refused.reasonCodes).toEqual(expect.arrayContaining(['BOULDER_NEGATIVE_SPECIFICITY_BELOW_80_PERCENT']));
    status=(await learning.status()).scopes.find(scope=>scope.regionId===REGION)!;
    expect(status.active?.modelSha256).toBe(first);
    expect(status.evaluations[0]).toMatchObject({gatePassed:false,baselineModelSha256:first});

    // Going back once more leaves the detector on its own rules, and its leads say so again.
    expect(await learning.rollback(admin,{mutationId:randomUUID(),regionId:REGION,detector:DETECTOR})).toMatchObject({activeModel:null,paused:true});
    await expect(learning.rollback(admin,{mutationId:randomUUID(),regionId:REGION,detector:DETECTOR})).rejects.toMatchObject({status:409,code:'learning_nothing_to_roll_back'});
    while(await learning.assessWaiting(200)>0);
    expect(await explanation(c,unlikely)).toMatchObject({confidence:.2,explanation:['SOURCE_SCORE']});
    status=(await learning.status()).scopes.find(scope=>scope.regionId===REGION)!;
    expect(status).toMatchObject({active:null,paused:true});
    expect(status.rulesSince).not.toBeNull();
    expect(status.activations.map(row=>row.reason)).toEqual(['HUMAN_ROLLBACK','HUMAN_ROLLBACK','AUTOMATIC_QUALITY_GATE_PASSED','AUTOMATIC_QUALITY_GATE_PASSED']);
    // Every receipt is still there.
    expect((await c.query('SELECT 1 FROM rockdev.regional_learning_evaluations')).rowCount).toBe(4);
    expect((await c.query(`SELECT 1 FROM rockdev.audit_events WHERE action='rockdev.regional-learning.rollback'`)).rowCount).toBe(2);
  }),120_000);
});
