const id='10000000-0000-5000-8000-000000000321',snapshot='20000000-0000-5000-8000-000000000321';
const record={source:'cos2025',featureId:'fixture-class',releaseId:snapshot,acquiredAt:'2026-10-12T12:00:00Z',sourceUrl:'https://example.org/cos',
  properties:{cos25v1_n1_c:'6',cos25v1_n1_l:'Matos',cos25v1_n2_c:'6.1',cos25v1_n2_l:'Matos',cos25v1_n3_c:'6.1.1',cos25v1_n3_l:'Matos',cos25v1_n4_c:'6.1.1.1',cos25v1_n4_l:'Matos'}};
const layer={id,key:'icnf.composite',title:'ICNF',group:'CONSERVATION',color:'#16856f',snapshotId:snapshot,status:'READY',failure:null,selectable:false,
  sourceUrl:'https://example.org/icnf',metadataUrl:null,attribution:'ICNF fixture',license:'Synthetic data',acquiredAt:record.acquiredAt,sourceDate:null,featureCount:2,tiles:'/v1/rockdev/icnf-overlay/'+snapshot+'/tiles/{z}/{x}/{y}.mvt'};
const source={sourceId:id,snapshotId:snapshot,key:'icnf.rnap',title:'RNAP fixture',acquiredAt:record.acquiredAt,sourceUrl:layer.sourceUrl,sourceDate:null,featureCount:2};
export const coordinateReads=[];
export async function coordinateRequestFixture(requestId,request,fulfill){
  const path=new URL(request.url).pathname,body=request.postData?JSON.parse(request.postData):undefined;
  if(path==='/api/v1/rockdev/icnf-overlay')return await fulfill(requestId,{schemaVersion:1,processingVersion:1,expectedSources:18,sources:[source],layer})??true;
  if(path.startsWith('/api/v1/rockdev/icnf-overlay/')&&path.endsWith('.mvt'))return await fulfill(requestId,Buffer.alloc(0),200,'application/vnd.mapbox-vector-tile')??true;
  if(['/api/v1/rockdev/overlays','/api/v2/rockdev/scanning/datasets'].includes(path))return await fulfill(requestId,{schemaVersion:1,layers:[]})??true;
  if(path==='/api/v1/rockdev/land-datasets')return await fulfill(requestId,{schemaVersion:1,sources:[]})??true;
  if(path==='/api/v1/rockdev/icnf-overlay/identify'){
    coordinateReads.push({path,body});return await fulfill(requestId,{schemaVersion:1,releaseId:snapshot,status:'READY',sources:[source],expectedSources:18,nextCursor:null,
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
