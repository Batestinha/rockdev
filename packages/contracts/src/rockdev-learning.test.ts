import {describe,expect,it} from 'vitest';
import {evaluateLearningModel,learningPartition,learningProbability,learningProposes,learningReadiness,trainLearningModel,type LearningExample,type LearningPartition} from './rockdev-learning.js';

// Things a detector proposed and people judged: real ones score high, mistakes low, with some overlap in between.
function ground(options:{positives:number;negatives:number;missed?:number;overlap?:number;kind?:'BOULDER'|'CLIFF';partitions?:LearningPartition[];groups?:number}):LearningExample[]{
  const out:LearningExample[]=[],kind=options.kind??'BOULDER',partitions=options.partitions??['TRAIN','VALIDATION','TEST'],groups=options.groups??6;
  for(const partition of partitions){
    const add=(index:number,presence:boolean,detected:boolean,score:number|null,looksReal=presence)=>out.push({id:`${kind}-${partition}-${presence?'p':'n'}-${detected?'d':'m'}-${index}`,class:kind,
      category:!detected?'MISSED':presence?'CONFIRMED':'FALSE_POSITIVE',presence,group:`EPSG:25830:2km:${partition}:${index%groups}`,partition,detected,score,
      heightMetres:detected?(looksReal?3+index%4:1+index%2):null,slopeDegrees:null,areaSquareMetres:null,source:detected?'DATASET:fixture-spain:spain-elevation':null});
    for(let i=0;i<options.positives;i++)add(i,true,true,.55+.4*((i*7)%10)/10);
    // A share of the mistakes scores as high as real things do: no bar removes those.
    for(let i=0;i<options.negatives;i++){const like=i<(options.overlap??0)*options.negatives;add(i,false,true,like?.55+.4*((i*7)%10)/10:.1+.3*((i*3)%10)/10,like);}
    for(let i=0;i<(options.missed??0);i++)add(i,true,false,null);
  }
  return out;
}
const train=(examples:LearningExample[])=>trainLearningModel({regionId:'fixture-spain',detector:'terrain-morphology@1',snapshotSha256:'a'.repeat(64),examples})!;

describe('regional learning',()=>{
  it('groups ground the same way in every projection, keeps neighbours apart and holds the borders back',()=>{
    expect(learningPartition('EPSG:3763',1000,1000)).toEqual({group:'EPSG:3763:2km:0:0',partition:'TEST'});
    expect(learningPartition('EPSG:3112',-3000,5000)).toEqual({group:'EPSG:3112:2km:-2:2',partition:'TRAIN'});
    expect(learningPartition('EPSG:25830',2050,1000).partition).toBe('BUFFER');
    const seen=new Set<string>();
    for(let gx=-6;gx<6;gx++)for(let gy=-6;gy<6;gy++){
      const own=learningPartition('X',gx*2000+1000,gy*2000+1000).partition;seen.add(own);
      if(own==='TRAIN')continue;
      for(const [dx,dy] of [[1,0],[0,1],[1,1],[1,-1]])expect(learningPartition('X',(gx+dx!)*2000+1000,(gy+dy!)*2000+1000).partition).not.toBe(own);
    }
    expect([...seen].sort()).toEqual(['TEST','TRAIN','VALIDATION']);
  });
  it('trains nothing before a class has enough judged detections on enough training ground, and says what is missing',()=>{
    expect(learningReadiness(ground({positives:49,negatives:50}),'BOULDER')).toMatchObject({ready:false,missing:['POSITIVES']});
    expect(learningReadiness(ground({positives:60,negatives:60,groups:2}),'BOULDER')).toMatchObject({ready:false,missing:['AREAS']});
    // Things the detector never proposed are not training material for its calibration.
    expect(learningReadiness(ground({positives:10,negatives:60,missed:80}),'BOULDER')).toMatchObject({ready:false,missing:['POSITIVES']});
    expect(trainLearningModel({regionId:'r',detector:'d@1',snapshotSha256:'a'.repeat(64),examples:ground({positives:49,negatives:50})})).toBeNull();
  });
  it('is the same model for the same examples, qualified for the datasets it saw',()=>{
    const examples=ground({positives:120,negatives:120}),model=train(examples);
    expect(train([...examples].reverse().sort((a,b)=>a.id<b.id?-1:1))).toEqual(train([...examples].sort((a,b)=>a.id<b.id?-1:1)));
    expect(model.datasetSources).toEqual(['DATASET:fixture-spain:spain-elevation']);
    expect(Object.keys(model.classes)).toEqual(['BOULDER']);
    const real=examples.find(item=>item.presence&&item.detected)!,mistake=examples.find(item=>!item.presence)!;
    expect(learningProbability(model,real)!).toBeGreaterThan(learningProbability(model,mistake)!);
    expect(learningProbability(model,{...real,detected:false})).toBeNull();
    // Another class stays with the detector's rules: everything detected is proposed.
    expect(learningProposes(model,{...mistake,class:'CLIFF'})).toBe(true);
  });
  it('passes a model that removes mistakes without losing real things',()=>{
    const examples=ground({positives:120,negatives:120,missed:6}),model=train(examples),result=evaluateLearningModel({model,baseline:null,examples});
    expect(result.reasonCodes).toEqual([]);
    expect(result.gatePassed).toBe(true);
    const now=result.metrics.current.byClass.BOULDER!,before=result.metrics.baseline.byClass.BOULDER!;
    // The detector's own rules propose every mistake; the model none of the clear ones, and it keeps every real thing.
    expect(before).toMatchObject({truePositives:120,falsePositives:120,falseNegatives:6,missed:6,falsePositiveRate:1});
    expect(now).toMatchObject({truePositives:120,falsePositives:0,falseNegatives:6,positiveObjects:126,negativeObjects:120,areas:6});
    expect(now.byCategory).toMatchObject({CONFIRMED:120,FALSE_POSITIVE:120,MISSED:6});
    expect(result.metrics.current.byGroup).toHaveLength(6);
  });
  it('refuses on each gate by name',()=>{
    const reasons=(examples:LearningExample[],model=train(examples),baseline:ReturnType<typeof train>|null=null)=>evaluateLearningModel({model,baseline,examples}).reasonCodes;
    // Fewer than 100 held-out positives.
    expect(reasons([...ground({positives:120,negatives:120,partitions:['TRAIN','VALIDATION']}),...ground({positives:99,negatives:120,partitions:['TEST']})])).toContain('BOULDER_INSUFFICIENT_HELD_OUT_COVERAGE');
    // Enough positives on fewer than five squares of ground.
    expect(reasons([...ground({positives:120,negatives:120,partitions:['TRAIN','VALIDATION']}),...ground({positives:120,negatives:120,partitions:['TEST'],groups:4})])).toContain('BOULDER_INSUFFICIENT_HELD_OUT_COVERAGE');
    expect(reasons([...ground({positives:120,negatives:120,partitions:['TRAIN','VALIDATION']}),...ground({positives:120,negatives:49,partitions:['TEST']})])).toContain('BOULDER_INSUFFICIENT_HELD_OUT_NEGATIVES');
    // A fifth of everything real was never detected: no calibration brings it back.
    expect(reasons(ground({positives:100,negatives:120,missed:25}))).toEqual(expect.arrayContaining(['BOULDER_RECALL_BELOW_85_PERCENT']));
    // Mistakes that score like real things stay: too few are told apart.
    const blurred=ground({positives:120,negatives:300,overlap:.5}),codes=reasons(blurred);
    expect(codes).toEqual(expect.arrayContaining(['BOULDER_NEGATIVE_SPECIFICITY_BELOW_80_PERCENT','BOULDER_PRECISION_BELOW_60_PERCENT']));
    // A model that is no better than the one in use does not replace it.
    const examples=ground({positives:120,negatives:120}),model=train(examples);
    expect(reasons(examples,model,model)).toEqual(['F2_NOT_IMPROVED']);
    // A bar that drops real things the rules kept is a recall regression, whatever it gains elsewhere.
    const strict={...model,classes:{BOULDER:{...model.classes.BOULDER!,threshold:.999999}}};
    expect(reasons(examples,strict)).toEqual(expect.arrayContaining(['BOULDER_RECALL_REGRESSION','OVERALL_RECALL_REGRESSION']));
  });
  it('judges each class on its own',()=>{
    const examples=[...ground({positives:120,negatives:120}),...ground({positives:120,negatives:120,kind:'CLIFF',partitions:['TRAIN','VALIDATION']}),...ground({positives:30,negatives:120,kind:'CLIFF',partitions:['TEST']})];
    const model=train(examples),result=evaluateLearningModel({model,baseline:null,examples});
    expect(Object.keys(model.classes).sort()).toEqual(['BOULDER','CLIFF']);
    expect(result.gatePassed).toBe(false);
    expect(result.reasonCodes).toEqual(['CLIFF_INSUFFICIENT_HELD_OUT_COVERAGE']);
  });
});
