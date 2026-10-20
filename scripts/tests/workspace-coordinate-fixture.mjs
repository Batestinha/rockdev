import Pbf from 'pbf';
import {LAND_OVERLAYS,LandDatasetStatusV2Schema,DatasetRefreshStatusSchema,OverlayCatalogV2Schema} from '@topomare/rockdev-contracts';
const id='10000000-0000-5000-8000-000000000321',snapshot='20000000-0000-5000-8000-000000000321';
const record={source:'cos2025',featureId:'fixture-class',releaseId:snapshot,acquiredAt:'2026-10-12T12:00:00Z',sourceUrl:'https://example.org/cos',
  properties:{cos25v1_n1_c:'6',cos25v1_n1_l:'Matos',cos25v1_n2_c:'6.1',cos25v1_n2_l:'Matos',cos25v1_n3_c:'6.1.1',cos25v1_n3_l:'Matos',cos25v1_n4_c:'6.1.1.1',cos25v1_n4_l:'Matos'}};
const layer={id,key:'icnf.composite',title:'ICNF',group:'CONSERVATION',color:'#16856f',snapshotId:snapshot,status:'READY',failure:null,selectable:false,
  sourceUrl:'https://example.org/icnf',metadataUrl:null,attribution:'ICNF fixture',license:'Synthetic data',acquiredAt:record.acquiredAt,sourceDate:null,featureCount:2,tiles:'/v1/rockdev/icnf-overlay/'+snapshot+'/tiles/{z}/{x}/{y}.mvt'};
const source={sourceId:id,snapshotId:snapshot,key:'icnf.rnap',title:'RNAP fixture',acquiredAt:record.acquiredAt,sourceUrl:layer.sourceUrl,sourceDate:null,featureCount:2};
const landLayers=Object.values(LAND_OVERLAYS).map(definition=>({...layer,id:definition.id,key:definition.key,title:definition.title,
  tiles:`/v1/rockdev/overlays/${definition.id}/${snapshot}/tiles/{z}/{x}/{y}.mvt`}));
const unavailable={...layer,id:'30000000-0000-5000-8000-000000000321',key:'icnf.zif',title:'Unavailable ZIF',status:'RIGHTS_REVIEW',tiles:null};
// The map reads the v2 display catalogue; land layers carry their source binding and a display release for tiles.
const display='50000000-0000-5000-8000-000000000321';
const v2=(item,bindings)=>({...item,displayReleaseId:item.tiles?display:null,sourceBindings:bindings,geologyRevision:null,
  tiles:item.tiles?`/v2/rockdev/overlays/${item.id}/${display}/tiles/{z}/{x}/{y}.mvt`:null});
// Served only by the coordinates phase; other phases keep their own display catalogue.
export const coordinateOverlayCatalog=OverlayCatalogV2Schema.parse({schemaVersion:2,layers:[
  v2(layer,[{kind:'SOURCE',sourceId:id,snapshotId:snapshot}]),
  ...landLayers.map(item=>v2(item,[{kind:'LAND',key:item.key==='land.ownership'?'ifap-baldios2025':'cos2025',releaseId:snapshot}])),
  v2(unavailable,[])]});
const legacy={...layer,id:'40000000-0000-5000-8000-000000000321',key:'legacy.ARRABIDA',title:'Parque Natural da Arrábida'};
function landTile(category){
  const p=new Pbf();p.writeMessage(3,(_,l)=>{
    l.writeStringField(1,'objects');l.writeVarintField(5,4096);l.writeVarintField(15,2);
    l.writeStringField(3,'category');l.writeStringField(3,'kind');
    for(const value of [category,'fill'])l.writeMessage(4,(_,v)=>v.writeStringField(1,value),null);
    l.writeMessage(2,(_,f)=>{f.writeVarintField(1,1);f.writePackedVarint(2,[0,0,1,1]);f.writeVarintField(3,3);
      f.writePackedVarint(4,[9,1024,1024,26,6144,0,0,6144,6143,0,15]);},null);
  },null);return Buffer.from(p.finish());
}
export const coordinateReads=[];
export const landTileReads=[],landTileModes={classification:'ready',ownership:'ready'};
export async function coordinateRequestFixture(requestId,request,fulfill){
  const path=new URL(request.url).pathname;
  const readsBody=['/api/v1/rockdev/icnf-overlay/identify','/api/v1/rockdev/land-context','/api/v1/rockdev/cadastral-context','/api/v5/rockdev/geology/context'].includes(path);
  const body=readsBody&&request.postData?JSON.parse(request.postData):undefined;
  if(path==='/api/v1/rockdev/icnf-overlay')return await fulfill(requestId,{schemaVersion:1,processingVersion:2,expectedSources:15,sources:[source],layer})??true;
  if(path.startsWith('/api/v1/rockdev/icnf-overlay/')&&path.endsWith('.mvt'))return await fulfill(requestId,Buffer.alloc(0),200,'application/vnd.mapbox-vector-tile')??true;
  if(path.startsWith('/api/v2/rockdev/overlays/'+id+'/')&&path.endsWith('.mvt'))return await fulfill(requestId,Buffer.alloc(0),200,'application/vnd.mapbox-vector-tile')??true;
  if(/^\/api\/v[12]\/rockdev\/overlays\/.+\.mvt$/u.test(path)&&Object.values(LAND_OVERLAYS).some(definition=>path.includes(definition.id))){
    const kind=path.includes(LAND_OVERLAYS.classification.id)?'classification':'ownership',zoom=Number(path.split('/tiles/')[1].split('/')[0]);
    landTileReads.push({kind,zoom});
    if(zoom<LAND_OVERLAYS[kind].minimumZoom)throw Error('Land tile requested below available detail');
    const mode=landTileModes[kind];
    return await fulfill(requestId,mode==='ready'?landTile(kind==='classification'?'6':'COMMUNAL'):Buffer.alloc(0),mode==='error'?503:200,'application/vnd.mapbox-vector-tile')??true;
  }
  if(path==='/api/v1/rockdev/overlays')return await fulfill(requestId,{schemaVersion:1,layers:[...landLayers,unavailable]})??true;
  if(path==='/api/v2/rockdev/scanning/datasets')return await fulfill(requestId,{schemaVersion:1,layers:[legacy,unavailable]})??true;
  if(path==='/api/v1/rockdev/land-datasets')return await fulfill(requestId,{schemaVersion:1,sources:[]})??true;
  if(request.method==='GET'&&path==='/api/v2/rockdev/land-datasets')return await fulfill(requestId,LandDatasetStatusV2Schema.parse({schemaVersion:2,sources:[]}))??true;
  if(request.method==='GET'&&path==='/api/v1/rockdev/dataset-refresh')return await fulfill(requestId,DatasetRefreshStatusSchema.parse({schemaVersion:1,sources:[]}))??true;
  if(path==='/api/v1/rockdev/icnf-overlay/identify'){
    coordinateReads.push({path,body});return await fulfill(requestId,{schemaVersion:1,releaseId:snapshot,status:'READY',sources:[source],expectedSources:15,nextCursor:null,
      items:[{ref:{kind:'SOURCE',sourceId:id,snapshotId:snapshot,featureId:'one'},name:'Fixture protected area',layerTitle:'RNAP fixture',designation:'National park',selectable:true,bounds:[-10,37,-7,42],acquiredAt:record.acquiredAt,sourceUrl:layer.sourceUrl,properties:{designation:'National park',original:'Preserved'}}]})??true;
  }
  if(path==='/api/v1/rockdev/land-context'){
    coordinateReads.push({path,body});return await fulfill(requestId,{schemaVersion:1,classification:{status:'READY',records:[record],estimate:'LIKELY',ruleVersion:1,message:null},
      ownership:{status:'READY',category:'STATE',message:null,evidence:[{...record,source:'icnf.refloa-rf',properties:{FIRST_PROPRIEDA:'Domínio privado do Estado'},category:'STATE',rawValue:'Domínio privado do Estado'}]}})??true;
  }
  if(path==='/api/v1/rockdev/cadastral-context'){
    coordinateReads.push({path,body});return await fulfill(requestId,{schemaVersion:1,status:'READY',observedAt:record.acquiredAt,sourceUrl:'https://example.org/cadastre',viewerUrl:'https://example.org/snic',message:null,parcels:[{reference:'parcel-123',properties:{boundary:'only'}}]})??true;
  }
  if(path==='/api/v5/rockdev/geology/context')coordinateReads.push({path,body});
  return false;
}
