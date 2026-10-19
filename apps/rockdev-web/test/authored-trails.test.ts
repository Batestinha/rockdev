import {describe,it,expect} from 'vitest';
import {createTrailRecord,trailGeometryFromSections,TrailCreateRequestSchema,RockdevOfflineSyncBatchV12Schema,trailOperationRequest,type ApproachSection} from '@topomare/rockdev-contracts';
import {newTrailDraft,trailAdd,trailMove,trailRemove,trailUndo,trailRedo,changeTrailDrawing,trailDrawingCoordinates,nearestTrailBranch,nearestTrailVertex,touchingTrails} from '../src/trail-drawing.js';
import {trailJournalRecords,projectTrailOperation} from '../src/offline-trails.js';
import {authoredTrailFeatures,authoredTrailHit,trailColor} from '../src/trail-map.js';
import {googleUnsupportedReason} from '../src/map-renderer-policy.js';
import type {RockdevOfflineQueueEntry} from '../src/offline-storage.js';
const actor=crypto.randomUUID(),id=crypto.randomUUID(),at='2026-10-16T12:00:00.000Z';
const fields={name:'Ridge loop',notes:'Drawn independently',difficulty:'T5' as const,geometry:{type:'LineString' as const,coordinates:[[-9,38],[-8.99,38.01],[-9.01,38.01],[-9,38]] as [number,number][]}};
const record=createTrailRecord(actor,id,fields,at);
describe('independent free-drawn trails',()=>{
 it('renders grades per section and hides verified OSM portions without changing the saved trail',()=>{
  const part=(grade:'hiking'|'mountain_hiking',offset:number):ApproachSection=>({mode:'FREE',coordinates:fields.geometry.coordinates.slice(offset,offset+2),path:{schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'PHYSICAL_PATH',sources:[],evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{sacScale:grade},derivedFrom:[]}});
  const first=part('hiking',0),second=part('mountain_hiking',1),withSections={...record,sections:[first,second]};
  const rendered=authoredTrailFeatures([withSections],17).features;
  expect(rendered.map(f=>f.color)).toEqual([trailColor('T1'),trailColor('T2')]);
  expect(rendered.map(f=>f.authoredTrail!.trailId)).toEqual([id,id]);
  if(first.mode!=='FREE')throw Error();
  const promoted={...withSections,sections:[{...first,backing:'OSM' as const},second]};
  expect(authoredTrailFeatures([promoted],17).features).toHaveLength(1);
  expect(promoted.sections[0]!.coordinates).toEqual(first.coordinates);
 });
 it('retains loops and crossings, rejects network evidence and invalid geometry',()=>{
  const request={...fields,trailId:id,mutationId:crypto.randomUUID(),observedAt:at};
  expect(TrailCreateRequestSchema.parse(request).geometry).toEqual(fields.geometry);
  expect(TrailCreateRequestSchema.safeParse({...request,networkRevision:'osm'}).success).toBe(false);
  expect(TrailCreateRequestSchema.safeParse({...request,geometry:{type:'LineString',coordinates:[[0,0],[0,0]]}}).success).toBe(false);
  expect(TrailCreateRequestSchema.safeParse({...request,geometry:{type:'LineString',coordinates:[[0,0],[NaN,2]]}}).success).toBe(false);
 });
 it('moves either endpoint, inserts points, and restores a closed loop with undo/redo',()=>{
  const draft=newTrailDraft(record);expect(draft.history.present.closed).toBe(true);
  const moved=trailMove(draft.history,0,[-9.02,38]);
  expect(trailDrawingCoordinates(moved.present)[0]).toEqual([-9.02,38]);
  expect(trailDrawingCoordinates(moved.present).at(-1)).toEqual([-9.02,38]);
  expect(trailUndo(moved).present).toEqual(draft.history.present);
  expect(trailRedo(trailUndo(moved)).present).toEqual(moved.present);
  const opened=changeTrailDrawing(moved,d=>{d.closed=false;});
  const end=trailMove(opened,2,[-8.9,38.02]);expect(trailDrawingCoordinates(end.present).at(-1)).toEqual([-8.9,38.02]);
  const reduced=trailRemove(draft.history,2);expect(reduced.present.closed).toBe(false);
  expect(trailAdd(newTrailDraft().history,[-9,38]).present.coordinates).toHaveLength(1);
 });
 it('keeps original offline base, chain and complete full-resolution geometry',()=>{
  const op={kind:'TRAIL_UPDATE' as const,operationId:crypto.randomUUID(),observedAt:at,trailId:id,expectedRevision:1,base:record,...fields,name:'Edited ridge'};
  const batch=RockdevOfflineSyncBatchV12Schema.parse({schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:crypto.randomUUID(),deviceId:crypto.randomUUID(),createdAt:at,operations:[op]});
  expect(trailOperationRequest(op)).not.toHaveProperty('base');
  expect(RockdevOfflineSyncBatchV12Schema.safeParse({...batch,operations:[{...op,base:{...record,revision:2}}]}).success).toBe(false);
  const entry={batch:{...batch,accountId:actor,sequence:1,submissionState:'NEVER_ATTEMPTED',objects:[]},submissionState:'NEVER_ATTEMPTED',attempts:0} as RockdevOfflineQueueEntry;
  const local=trailJournalRecords([record],[entry],actor)[0]!;expect(local.status).toBe('LOCAL');expect(local.record.name).toBe('Edited ridge');expect(local.record.revision).toBe(2);
  expect(trailJournalRecords([record],[entry],crypto.randomUUID())[0]!.record).toEqual(record);
  const projected=projectTrailOperation(actor,op);expect(projected.geometry).toEqual(record.geometry);
  const before=JSON.stringify(projected);authoredTrailFeatures([projected],5);expect(JSON.stringify(projected)).toBe(before);
 });
 it('selects an authored trail with its own identity and falls back only for editing in Google',()=>{
  const rendered=authoredTrailFeatures([record],17).features[0]!;expect(rendered.authoredTrail?.trailId).toBe(id);
  expect(authoredTrailHit(rendered.authoredTrail!,rendered.geometry).kind).toBe('AUTHORED_TRAIL');
  expect(googleUnsupportedReason({})).toBeUndefined();
  expect(googleUnsupportedReason({trailDraft:{data:{type:'FeatureCollection',features:[]},vertices:[],onDrag:()=>undefined}})).toMatch(/MapLibre/);
 });
});

describe('joining and separating branches',()=>{
 const section=(points:[number,number][]):ApproachSection=>({mode:'FREE',coordinates:points,path:{schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]}});
 const trail=(sections:ApproachSection[])=>createTrailRecord(actor,crypto.randomUUID(),{name:'T',notes:'',difficulty:null,sections,geometry:trailGeometryFromSections(sections)},at);
 it('finds trails within joining distance and ignores distant ones',()=>{
  const main=trail([section([[-9,38],[-9,38.002]])]),branch=trail([section([[-8.999999,38.001],[-8.998,38.001]])]),far=trail([section([[-8.9,38],[-8.9,38.001]])]);
  expect(touchingTrails(main,[main,branch,far]).map(r=>r.trailId)).toEqual([branch.trailId]);
  expect(touchingTrails(branch,[main,far]).map(r=>r.trailId)).toEqual([main.trailId]);
 });
 it('starts a branch on the line itself, preferring an existing vertex within 3 m',()=>{
  const main=trail([section([[-9,38],[-9,38.002]])]);
  const onLine=nearestTrailVertex(main,[-8.9999,38.001])!;expect(onLine[0]).toBeCloseTo(-9,9);expect(onLine[1]).toBeCloseTo(38.001,9);
  expect(nearestTrailVertex(main,[-8.99999,38.00001])).toEqual([-9,38]);
  expect(nearestTrailVertex(main,[-8.9,38.001])).toBeUndefined();
 });
 it('picks the whole branch run nearest to a tap',()=>{
  const a=section([[-9,38],[-9,38.001]]),b=section([[-9,38.001],[-9,38.002]]),c=section([[-9,38.001],[-8.998,38.001]]),record=trail([a,b,c]);
  const id=(s:ApproachSection)=>s.mode==='FREE'?s.path!.segmentId:'';
  expect(nearestTrailBranch(record,[-8.9985,38.0011])).toEqual([id(c)]);
  expect(nearestTrailBranch(record,[-9.0001,38.0005])).toEqual([id(a),id(b)]);
 });
});
