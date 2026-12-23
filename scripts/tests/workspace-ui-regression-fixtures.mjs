import assert from 'node:assert/strict';
export {currentScanningStatus,currentSelectionCells,currentScanningMutation} from './workspace-current-scanning-fixture.mjs';
import sharp from 'sharp';
import Pbf from 'pbf';
import {ROCK_TYPES_OVERLAY_ID,OverlayCatalogV2Schema} from '@topomare/rockdev-contracts';
import {ROCK_TYPE_TAXONOMY_VERSION,RockTypeTileV1Schema,MapLayerDescriptorSchema,
  ScanningPlanSchema,ScanningPlanStatusSchema,ScanningManualRequestSchema,ScanningManualOrderRequestSchema,ScanningManualAmendRequestSchema} from '@topomare/rockdev-contracts';

export const regressionId=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const displayRelease=regressionId(501),geologyRelease=regressionId(502);
export const currentRockOverlayCatalog=OverlayCatalogV2Schema.parse({schemaVersion:2,layers:[{
  id:ROCK_TYPES_OVERLAY_ID,key:'geology.rock-types',title:'Rock types',group:'CUSTOM',color:'#b7a594',snapshotId:geologyRelease,
  displayReleaseId:displayRelease,sourceBindings:[{kind:'GEOLOGY',releaseId:geologyRelease,revision:'7'}],geologyRevision:'7',
  status:'READY',failure:null,selectable:true,sourceUrl:'https://browser-fixture.invalid/geology',metadataUrl:null,
  attribution:'Local regression geology',license:'Synthetic data',acquiredAt:'2026-10-06T00:00:00.000Z',sourceDate:null,featureCount:1,
  tiles:`/v2/rockdev/overlays/${ROCK_TYPES_OVERLAY_ID}/${displayRelease}/tiles/{z}/{x}/{y}.mvt`,
}]});
function geologyTile(sourceLayer){
const vector=new Pbf();vector.writeMessage(3,(_,layer)=>{
  layer.writeStringField(1,sourceLayer);layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
  for(const key of ['rockTypeIds','kind','name','color'])layer.writeStringField(3,key);
  for(const value of [',granite,','fill','Fixture granite','#ea2357'])layer.writeMessage(4,(_,item)=>item.writeStringField(1,value),null);
  layer.writeMessage(2,(_,feature)=>{feature.writeVarintField(1,1);feature.writePackedVarint(2,[0,0,1,1,2,2,3,3]);feature.writeVarintField(3,3);
    feature.writePackedVarint(4,[9,0,0,26,8192,0,0,8192,8191,0,15]);},null);
},null);
return Buffer.from(vector.finish());
}
export const currentRockVectorTile=geologyTile('objects');
export const geologyUnitsTile=geologyTile('units');
export const rockTypeLayer=MapLayerDescriptorSchema.parse({id:'lneg-rock-types',title:'Rock types',kind:'GEOLOGY',modality:null,
  revision:'7',availability:'READY',minimumZoom:8,maximumZoom:15,tiles:'rocktypes://live/{z}/{x}/{y}?revision=7',
  legend:[],sources:[],sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
  provider:{title:'Synthetic lithology',attribution:'Local regression fixture',url:'https://browser-fixture.invalid/geology',note:'No external provider data.'}});
const rgba=Buffer.alloc(256*256*4);
for(let offset=0;offset<rgba.length;offset+=4){rgba[offset]=1;rgba[offset+3]=255;}
const indexPng=(await sharp(rgba,{raw:{width:256,height:256,channels:4}}).png().toBuffer()).toString('base64');
export const rockTypePacket=(z,x,y)=>RockTypeTileV1Schema.parse({schemaVersion:1,contract:'topomare.rockdev.rock-type-tile.v1',
  taxonomyVersion:ROCK_TYPE_TAXONOMY_VERSION,z,x,y,observedAt:'2026-10-06T00:00:00Z',sourceDigest:'a'.repeat(64),indexPng,
  dictionary:[{units:[{collectionId:'fixture-50k',featureId:'1',scale:50000,name:'Fixture granite',lithology:'Granite',age:null}],typeIds:['granite'],mixed:false}]});

const counts={total:10,resolved:0,scanned:0,skipped:0,unavailable:0,blocked:0,partial:0,excludedSquareMetres:0};
const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Regression plan',origin:[-9.09,38.44],manual:{},requiredModalities:['LIDAR'],
  stages:[1,2].map(n=>({id:regressionId(n),parentId:null,name:`Automatic stage ${n}`,kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}}))});
let generation=1;
let firstEditConflict=true;
const batches=[41,42].map((n,i)=>({...counts,id:regressionId(n),createdAt:`2026-10-06T09:2${i}:00Z`,completedAt:null,
  pauseAfterCompletion:false,afterStageId:null,queuePosition:i}));
batches.push({...counts,id:regressionId(43),total:12,resolved:12,unavailable:12,createdAt:'2026-10-06T09:29:00Z',completedAt:'2026-10-06T09:29:01Z',
  pauseAfterCompletion:false,afterStageId:null,queuePosition:2,cells:[{x:-164,y:-266,state:'UNAVAILABLE',reason:'VERIFIED_NO_USABLE_DATA'}]});
export const regressionScanningStatus=()=>ScanningPlanStatusSchema.parse({schemaVersion:1,executionId:regressionId(10),revision:1,paused:false,pauseGeneration:0,manualOrderGeneration:generation,
  preview:{revision:1,plan,state:'READY',total:20,evaluated:20,assigned:20,overlaps:0,unresolved:0,partial:0,fullyExcluded:0,excludedSquareMetres:0,sha256:'a'.repeat(64),failure:null},
  stages:plan.stages.map((s,i)=>({...counts,id:s.id,name:s.name,kind:s.kind,parentId:s.parentId,ordinal:i,enabled:s.enabled,pauseAfterCompletion:s.pauseAfterCompletion,state:i?'WAITING':'ACTIVE',completedAt:null})),diagnostics:[],manualBatches:batches});
export function regressionManualRequest(raw){
  if(raw.action==='EDIT'||raw.action==='REMOVE'){
    const body=ScanningManualAmendRequestSchema.parse(raw),batch=batches.find(b=>b.id===body.manualRequestId);assert(batch&&!batch.withdrawnAt);
    if(body.action==='EDIT'&&firstEditConflict){firstEditConflict=false;generation++;return {error:'manual_edit_conflict',message:'The plan or manual queue changed. Refresh before editing. Your draft is retained.'};}
    assert.equal(body.expectedGeneration,generation);assert.equal(body.expectedRevision,1);generation++;
    if(body.action==='EDIT')batches.push({...batch,id:body.requestId,total:body.cells.length,createdAt:'2026-10-06T10:05:00Z',completedAt:null,
      pauseAfterCompletion:body.pauseAfterCompletion??batch.pauseAfterCompletion,cells:body.cells.map(c=>({...c,state:'PENDING',reason:null}))});
    batch.completedAt??='2026-10-06T10:05:00Z';batch.withdrawnAt='2026-10-06T10:05:00Z';batch.replacementRequestId=body.action==='EDIT'?body.requestId:null;
    return {action:body.action,manualRequestId:batch.id,replacementRequestId:batch.replacementRequestId,preservedCompletedWork:true};
  }
  if(raw.action==='REORDER'){
    const body=ScanningManualOrderRequestSchema.parse(raw);assert.equal(body.expectedRevision,1);assert.equal(body.expectedGeneration,generation);
    assert.deepEqual(body.order.map(v=>v.manualRequestId).sort(),batches.filter(b=>!b.completedAt).map(b=>b.id).sort());
    for(const [position,item] of body.order.entries()){const batch=batches.find(b=>b.id===item.manualRequestId);assert(batch);batch.afterStageId=item.afterStageId;batch.queuePosition=position;}
    return {manualOrderGeneration:++generation,order:body.order};
  }
  const body=ScanningManualRequestSchema.parse(raw);assert.equal(batches.some(b=>b.id===body.requestId),false);
  batches.push({...counts,id:body.requestId,total:body.cells.length,createdAt:'2026-10-06T10:00:00Z',completedAt:null,pauseAfterCompletion:body.pauseAfterCompletion??true,
    afterStageId:body.afterStageId??null,queuePosition:batches.length,cells:body.cells.map(c=>({...c,state:'PENDING',reason:null}))});generation++;
  return {requestId:body.requestId,requested:body.cells.length};
}
export function regressionBatchCells(id){const batch=batches.find(b=>b.id===id);assert(batch&&!batch.withdrawnAt);return batch.cells;}
