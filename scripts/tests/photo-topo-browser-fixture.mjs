// Local-only protected-media and Drawpile boundary. The browser runs the real UI.
import { randomUUID } from 'node:crypto';
import { deriveTopoLayerLabel, RockdevLineCreateRequestSchema, RockdevPlaceMediaResponseV4Schema,
  RockdevProblemCreateRequestV2Schema, RockdevProblemMutationResponseV2Schema, RockdevEditorLaunchResponseSchema,
  RockdevTopoStartResponseSchema } from '@topomare/rockdev-contracts';
import {RockdevEditorPresentationSchema,RockdevPlaceMediaResponseV5Schema,RockdevProblemCreateRequestV3Schema} from '@topomare/rockdev-contracts';
export const fixtureSession = '01arz3ndektsv4rrffq69g5fav';
const time = '2026-09-18T12:00:00.000Z';
export function photoTopoFixture(fulfill, base, raster, {workflowEntry}={}) {
  const places = new Map(), uploads = new Map(), photos = new Map(), documents = new Map();
  const writes = [], launches=new Map();
  const capabilities={canAddProblem:true,canEditProblem:true,canOpenEditor:true,canArchiveProblem:true,
    canRestoreProblem:true,canArchiveTopo:true,canRestoreTopo:true,canSubmitToCatalog:false};
  let lostCompletion = false;
  function problemPlace(id) {
    if (!id) return;
    for (const {record,placeId} of photos.values()) {
      const line=record.drawing?.lines.find(item=>item.id===id);
      if (line) return {placeId:id,kind:'PROBLEM',name:line.problemName??`Problem ${line.stableCode}`,
        parentPlaceId:placeId,aggregateRevision:1,lifecycle:'DEVELOPMENT_STARTED',updatedAt:time};
    }
  }
  return { places, writes, problemPlace, async handle(requestId, request) {
    const path = new URL(request.url).pathname;
    if (path === '/api/v1/rockdev/problems/without-drawing') { await fulfill(requestId,{problems:[]}); return true; }
    if (path === '/__photo_fixture__/image') { await fulfill(requestId, raster, 200, 'image/png'); return true; }
    if (path === '/drawpile/') { await fulfill(requestId, Buffer.from('<p>Local Drawpile boundary</p>'), 200, 'text/html'); return true; }
    let match = path.match(/^\/api\/v[67]\/rockdev\/places\/([^/]+)\/media$/u);
    if (match && places.has(match[1])) {
      const place = places.get(match[1]);
      for (const doc of documents.values()) {
        doc.reads++;
        if (doc.reads > 1) { doc.record.state = 'ACTIVE'; doc.record.drawpileSessionUlid = fixtureSession; }
        if (doc.reads > 3) for (const line of doc.record.lines) line.drawpileLayerId = 42;
        if (doc.record.latestExport && doc.reads > 5) Object.assign(doc.record.latestExport, {state:'SUCCEEDED',publicationState:'RECEIPTED'});
      }
      const media=RockdevPlaceMediaResponseV4Schema.parse({schemaVersion:4,contract:'topomare.rockdev.place-media.v4',
        placeId:place.placeId,scopeKind:'BOULDER',acceptsNewBoulderMedia:place.lifecycle !== 'BUSTED',
        capabilities:{canAddBoulder:false,canAddPhoto:true,canDrawTopo:true,canCurateCatalog:false},
        boulders:[{id:place.placeId,parentPlaceId:null,name:place.name,source:'DIRECT',createdAt:time,
          characteristics:[],archivedTopoCount:0,
          photos:[...photos.values()].filter(photo=>photo.placeId===place.placeId).map(photo=>({
            id:photo.record.id,source:'DIRECT',capturedAt:photo.record.capturedAt,
            uploadedByCurrentUser:true,canDelete:photo.record.canDelete,canStartTopo:photo.record.canStartTopo,
            canAddProblem:true,hasTopo:!!photo.record.drawing?.lines.length,previewKind:'PHOTO',
            ...(photo.record.drawing?{drawing:{id:photo.record.drawing.id,state:photo.record.drawing.state,
              archiveState:'ACTIVE',previewUpdating:false,archivedProblemCount:0,catalogState:'NOT_LINKED',
              capabilities,problems:photo.record.drawing.lines.map(line=>({id:line.id,stableCode:line.stableCode,
                presentationName:line.problemName??`Problem ${line.stableCode}`,problemName:line.problemName,
                // The legacy shape needs text; v7 drafts keep their real (possibly empty) description below.
                description:line.description||'Draft',lineDrawn:false,characteristics:[],metadataRevision:1,
                archiveState:'ACTIVE',layerReady:true,editorLease:{state:'AVAILABLE'},catalogState:'NOT_LINKED',capabilities}))}}:{}),
          }))}]});
      const current=path.startsWith('/api/v7/')?RockdevPlaceMediaResponseV5Schema.parse({...media,schemaVersion:5,contract:'topomare.rockdev.place-media.v5',
        boulders:media.boulders.map(boulder=>({...boulder,photos:boulder.photos.map(photo=>({...photo,...(photo.drawing?{drawing:{...photo.drawing,
          completedProblemCount:0,draftProblemCount:photo.drawing.problems.length,
          problems:photo.drawing.problems.map(({lineDrawn:_lineDrawn,...problem})=>({...problem,description:[...photos.values()].flatMap(item=>item.record.drawing?.lines??[]).find(line=>line.id===problem.id)?.description??'',complete:false,drawingStatus:{state:'UNKNOWN',revision:null}}))}}:{}),}))}))}):media;
      await fulfill(requestId,current);return true;
    }
    match = path.match(/^\/api\/v1\/rockdev\/boulders\/([^/]+)\/photo-uploads$/u);
    if (match && request.method === 'POST') {
      const body = JSON.parse(request.postData); writes.push({path,body});
      let upload = [...uploads.values()].find(item => item.body.mutationId === body.mutationId);
      if (!upload) { upload = {id:randomUUID(),photoId:randomUUID(),body,placeId:match[1]}; uploads.set(upload.id,upload); }
      await fulfill(requestId,{uploadId:upload.id,stagedObjectKey:`staged/${upload.id}`,uploadMethod:'PUT',requiredHeaders:{},
        uploadUrl:`${base}/__photo_fixture__/upload/${upload.id}`,expiresAt:'2099-09-18T12:00:00.000Z'}); return true;
    }
    match = path.match(/^\/__photo_fixture__\/upload\/([^/]+)$/u);
    if (match && request.method === 'PUT') { writes.push({path}); uploads.get(match[1]).uploaded=true; await fulfill(requestId,{}); return true; }
    match = path.match(/^\/api\/v1\/rockdev\/photo-uploads\/([^/]+)\/complete$/u);
    if (match && request.method === 'POST') {
      writes.push({path}); const upload=uploads.get(match[1]);
      if (!upload.uploaded) throw Error('Completion before bytes');
      if (!photos.has(upload.photoId)) photos.set(upload.photoId,{placeId:upload.placeId,record:{id:upload.photoId,source:'DIRECT',
        blobSha256:upload.body.sha256,canonicalPixelSha256:'c'.repeat(64),mimeType:upload.body.mimeType,width:upload.body.width,height:upload.body.height,
        capturedAt:time,frozen:false,uploadedByCurrentUser:true,canDelete:true,canStartTopo:true}});
      if (!lostCompletion) { lostCompletion=true; await fulfill(requestId,{message:'Fixture completion response lost'},503); return true; }
      await fulfill(requestId,{uploadId:upload.id,photoId:upload.photoId,blobSha256:upload.body.sha256,completedAt:time}); return true;
    }
    match = path.match(/^\/api\/v1\/rockdev\/photos\/([^/]+)\/read-authorization$/u);
    if (match) { await fulfill(requestId,{sha256:photos.get(match[1]).record.blobSha256,url:`${base}/__photo_fixture__/image`,expiresAt:'2099-09-18T12:00:00.000Z'}); return true; }
    match = path.match(/^\/api\/v[67]\/rockdev\/photos\/([^/]+)\/preview-authorization$/u);
    if (match) { await fulfill(requestId,{photoId:match[1],previewKind:'PHOTO',sha256:photos.get(match[1]).record.blobSha256,
      url:`${base}/__photo_fixture__/image`,expiresAt:'2099-09-18T12:00:00.000Z'}); return true; }
    match = path.match(/^\/api\/v[67]\/rockdev\/photos\/([^/]+)\/problems$/u);
    if (match && request.method === 'POST') {
      const body=(path.startsWith('/api/v7/')?RockdevProblemCreateRequestV3Schema:RockdevProblemCreateRequestV2Schema).parse(JSON.parse(request.postData));writes.push({path,body});
      const photo=photos.get(match[1]).record,id=randomUUID(),drawingId=randomUUID();
      if(!photo.drawing){photo.drawing={id:drawingId,state:'PENDING_PROVISION',lines:[]};
        documents.set(drawingId,{record:photo.drawing,reads:0});}
      const stableCode=`R${String(photo.drawing.lines.length+1).padStart(3,'0')}`;
      photo.drawing.lines.push({id,stableCode,problemName:body.problemName,description:body.description});
      photo.canDelete=false;photo.canStartTopo=false;
      await fulfill(requestId,RockdevProblemMutationResponseV2Schema.parse({problemId:id,stableCode,
        presentationName:body.problemName??`Problem ${stableCode}`,metadataRevision:1,replayed:false}));return true;
    }
    // The open editor refreshes problem colours every few seconds.
    match = path.match(/^\/api\/v[67]\/rockdev\/editor-launches\/([^/]+)\/presentation$/u);
    if (match && request.method === 'GET' && launches.has(match[1])) {
      const problemId=launches.get(match[1]),doc=[...documents.values()].find(item=>item.record.lines.some(line=>line.id===problemId));
      const line=doc?.record.lines.find(line=>line.id===problemId);if(!line)throw Error('Editor presentation names an unknown problem');
      await fulfill(requestId,RockdevEditorPresentationSchema.parse({schemaVersion:1,contract:'topomare.rockdev.editor-presentation.v1',launchId:match[1],
        targetProblemId:problemId,layers:[{problemId,layerId:42,stableCode:line.stableCode,presentationName:line.problemName??`Problem ${line.stableCode}`}]}));return true;
    }
    match = path.match(/^\/api\/v6\/rockdev\/topo-problems\/([^/]+)\/editor-launches$/u);
    if (match && request.method === 'POST') {
      const body=JSON.parse(request.postData);writes.push({path,body});
      const doc=[...documents.values()].find(item=>item.record.lines.some(line=>line.id===match[1]));
      if(!doc)throw Error('Editor launch did not name a saved problem');
      const launchId=randomUUID();launches.set(launchId,match[1]);
      const line=doc.record.lines.find(line=>line.id===match[1]);
      const parameters=new URLSearchParams({session:fixtureSession,launch:launchId,problem:match[1],code:line.stableCode,layer:'42'});
      await fulfill(requestId,RockdevEditorLaunchResponseSchema.parse({launchId,problemId:match[1],
        drawingDocumentId:doc.record.id,expiresAt:'2099-09-18T12:00:00.000Z',
        editorUrl:workflowEntry?`${workflowEntry}?${parameters}`:`${base}/drawpile.html?session=${fixtureSession}`,preset:{color:'#ff334e',opacity:1,
          widthPixels:12,dashPaintWidths:3,dashGapWidths:2,eraserWidthMultiplier:2}}));return true;
    }
    match = path.match(/^\/api\/v6\/rockdev\/topo-problems\/([^/]+)\/editor-done$/u);
    if(workflowEntry&&match&&request.method==='POST'){
      const body=JSON.parse(request.postData);
      if(launches.get(body.launchId)!==match[1])throw Error('Editor finish must release its own scoped launch');
      writes.push({path,body});launches.delete(body.launchId);
      await fulfill(requestId,{problemId:match[1],released:true,revisionRequested:true});return true;
    }
    match = path.match(/^\/api\/v1\/rockdev\/photos\/([^/]+)\/topo$/u);
    if (match && request.method === 'POST') {
      writes.push({path,body:JSON.parse(request.postData)});
      const photo=photos.get(match[1]).record,id=randomUUID();
      photo.frozen=true;photo.canDelete=false;photo.canStartTopo=false;
      photo.drawing={id,state:'PENDING_PROVISION',canRequestExport:true,lines:[]};documents.set(id,{record:photo.drawing,reads:0});
      await fulfill(requestId,RockdevTopoStartResponseSchema.parse({drawingDocumentId:id,created:true,photoBlobSha256:photo.blobSha256,
        backgroundPixelSha256:photo.canonicalPixelSha256,provisioningIdempotencyKey:id,bootstrapContractSha256:'b'.repeat(64),state:'PENDING_PROVISION',
        bootstrapContract:{schemaVersion:2,drawingDocumentId:id,photoId:photo.id,backgroundBlobId:randomUUID(),backgroundBlobSha256:photo.blobSha256,
          backgroundPixelSha256:photo.canonicalPixelSha256,sessionAlias:'topo-'+id.replaceAll('-','').slice(0,19),adminDescription:'fixture',
          adminDescriptionSha256:'a'.repeat(64),resetThreshold:0,photoLayer:{role:'PHOTO',position:'BOTTOM',writePolicy:'OPERATOR_ONLY',locked:true},
          routeLayerPolicy:'AUTHENTICATED_ROUTE_BRUSH_ONLY',annotationPolicy:'REJECT_AT_EXPORT',putImagePolicy:'OPERATOR_ONLY'}})); return true;
    }
    match = path.match(/^\/api\/v1\/rockdev\/drawing-documents\/([^/]+)\/lines$/u);
    if (match && request.method === 'POST') {
      const body=RockdevLineCreateRequestSchema.parse(JSON.parse(request.postData));writes.push({path,body}); const doc=documents.get(match[1]);
      const line={id:body.mutationId,semanticLayerId:randomUUID(),stableCode:'R001',label:deriveTopoLayerLabel(body.problemName),problemName:body.problemName,description:body.description,state:'ACTIVE'};
      doc.record.lines.push(line);
      await fulfill(requestId,{lineId:line.id,stableCode:line.stableCode,semanticLayerId:line.semanticLayerId,replayed:false});return true;
    }
    match = path.match(/^\/api\/v1\/rockdev\/drawing-documents\/([^/]+)\/exports$/u);
    if (match && request.method === 'POST') {
      writes.push({path});const doc=documents.get(match[1]),exportJobId=randomUUID();
      doc.record.canRequestExport=false;doc.reads=4;
      doc.record.latestExport={exportJobId,state:'QUEUED',publicationState:'NOT_READY',requestedAt:time};
      await fulfill(requestId,{...doc.record.latestExport,drawingDocumentId:match[1],replayed:false});return true;
    }
    return false;
  }};
}
