/** Run the maximum admitted training snapshot and ranking batch under a cgroup. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {NationalDetectorProfileSchema,NationalTrainingWorkSchema,NationalModelReceiptSchema,NationalRankingWorkSchema,type NationalModelReceipt} from '@topomare/rockdev-contracts';
import {NationalDetectorWorker} from '../../services/terrain-detector-worker/src/national-worker.js';
import {nationalDigest} from '../../services/api/src/rockdev/national-detector-service.js';
const root=resolve('../rockdev-national-artifacts'),output=root+'/learning-memory-'+Date.now().toString(36);
await mkdir(output,{mode:0o700});
const bootstrap=JSON.parse(await readFile(root+'/national-bootstrap.json','utf8'));
const profile=NationalDetectorProfileSchema.parse(bootstrap.profile);
const items=Array.from({length:2000},(_,i)=>{
  const truth=i%4!==0,channels=Object.fromEntries(['slope','roughness','localRelief','curvature'].map(k=>[k,Array(256).fill(truth?.9:.05)]));
  return {exampleId:randomUUID(),evidenceSha256:'a'.repeat(64),sourceKind:'CANDIDATE_LABEL',truth,spatialBlock:`EPSG:3763:${i}:0`,
    partition:i%3===0?'HOLDOUT':'TRAIN',featureSha256:nationalDigest(channels),channels};
});
const snapshot={schemaVersion:1,contract:'topomare.rockdev.national-training-snapshot.v1',snapshotId:randomUUID(),profile,
  profileSha256:nationalDigest(profile),cutoffAt:new Date().toISOString(),items};
const work=NationalTrainingWorkSchema.parse({snapshot,snapshotSha256:nationalDigest(snapshot),leaseId:randomUUID()});
let receipt:NationalModelReceipt|undefined,ranked=false;
globalThis.fetch=(async(input,init)=>{
  assert(String(input).startsWith('http://fixture.invalid/'),'memory fixture must never contact a provider');
  const action=String(input).split('/').at(-1),body=JSON.parse(String(init?.body));let result:unknown;
  if(action==='training-claim')result=work;
  else if(action==='heartbeat')result={active:true};
  else if(action==='training-publish'){receipt=NationalModelReceiptSchema.parse(body.receipt);result={};}
  else if(action==='claim'&&receipt)result=NationalRankingWorkSchema.parse({snapshotId:snapshot.snapshotId,leaseId:randomUUID(),model:receipt.model,
    modelSha256:receipt.modelSha256,candidates:items.slice(0,32).map(item=>({candidateId:item.exampleId,featureSha256:item.featureSha256,channels:item.channels}))});
  else if(action==='publish'){assert.equal(body.results.length,32);ranked=true;result={};}
  else throw Error(`unexpected fixture action ${action}`);
  return new Response(JSON.stringify(result),{headers:{'content-type':'application/json'}});
}) as typeof fetch;
const worker=new NationalDetectorWorker({dataRoot:output,pythonExecutable:resolve('../rockdev-national-python/bin/python'),
  cliffGeneratorScript:resolve('scripts/generate-cliff-toe-candidates.py'),manualExtractorScript:resolve('scripts/extract-manual-boulder-features.py'),
  extractorImageDigest:'sha256:'+'a'.repeat(64),apiOrigin:'http://fixture.invalid',importToken:'development-fixture',pollMilliseconds:1000,detectorGenerationEnabled:true});
assert(await worker.runLearning('training'));assert(receipt);assert(await worker.runRanking());assert(ranked);
const report={passed:true,trainingItems:2000,rankingBatch:32,holdout:receipt.holdout,output};
await writeFile(process.env.ROCKDEV_LEARNING_MEMORY_REPORT??root+'/map-fixes-learning-memory.json',JSON.stringify(report,null,2)+'\n',{mode:0o600});console.log(JSON.stringify(report));
