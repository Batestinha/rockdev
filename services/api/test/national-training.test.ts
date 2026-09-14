import {randomUUID} from "node:crypto";
import {describe,it,expect} from "vitest";
import {nationalTrainingReady,nationalPartition,nationalModelMetrics} from "../src/rockdev/national-training-service.js";
import {nationalDigest} from "../src/rockdev/national-detector-service.js";
import {RockdevCompactCnnModelSchema,type NationalTrainingSnapshot} from "@topomare/rockdev-contracts";
const channels=(value:number)=>Object.fromEntries(["slope","roughness","localRelief","curvature"].map(k=>[k,Array(256).fill(value)])) as NationalTrainingSnapshot["items"][number]["channels"];
const model=RockdevCompactCnnModelSchema.parse({schemaVersion:1,contract:"topomare.rockdev.terrain-cnn.v1",modelVersion:"isolated-gate",
  inputSize:16,channelOrder:["slope","roughness","localRelief","curvature"],filters:Array.from({length:8},()=>({bias:0,kernels:Object.fromEntries(["slope","roughness","localRelief","curvature"].map(k=>[k,Array(9).fill(0)]))})),denseWeights:Array(8).fill(0),denseBias:10});
const items=Array.from({length:600},(_,index)=>{const truth=index%4!==0,spatialBlock=`EPSG:3763:${index}:0`,c=channels(truth?1:0);
  return {exampleId:randomUUID(),evidenceSha256:"a".repeat(64),sourceKind:"CANDIDATE_LABEL" as const,truth,spatialBlock,
    partition:nationalPartition(spatialBlock),featureSha256:nationalDigest(c),channels:c};});
describe("national spatial training gates",()=>{
  it("keeps a whole native CRS block on one side and requires both classes on both sides",()=>{
    expect(nationalTrainingReady(items)).toBe(true);
    expect(nationalTrainingReady(items.slice(0,299))).toBe(false);
    expect(nationalTrainingReady(items.map(i=>({...i,partition:"TRAIN"})))).toBe(false);
    expect(nationalTrainingReady(items.map(i=>({...i,truth:true})))).toBe(false);
    const blocks=new Map<string,Set<string>>();for(const i of [...items,...items]){const set=blocks.get(i.spatialBlock)??new Set();set.add(i.partition);blocks.set(i.spatialBlock,set);}
    expect([...blocks.values()].every(s=>s.size===1)).toBe(true);
  });
  it("recomputes confusion counts from model bytes and held-out channels",()=>{
    const actual=nationalModelMetrics(model,items);
    expect(actual.precision).toBe(1);expect(actual.predictedPositives).toBeGreaterThanOrEqual(100);
    expect(actual.truePositive).toBe(items.filter(i=>i.partition==="HOLDOUT"&&i.truth).length);
    expect(actual.falsePositive).toBe(0);expect(actual.falseNegative).toBe(0);
    expect(nationalModelMetrics({...model,denseBias:-10},items).predictedPositives).toBe(0);
  });
});
