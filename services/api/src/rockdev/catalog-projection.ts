import {SOURCE_IMPORT_ACTOR} from './source-topo-importer.js';
import {createHash,randomUUID} from 'node:crypto';
import {RockdevCatalogProjectionV1Schema,RockdevCatalogProjectionV2Schema,ProjectionNodeV2Schema,ProjectionReceiptV1Schema,ProjectionReceiptV2Schema,
  ApproachRecordV3Schema,approachConnectorRanges,CharacteristicMutationValueSchema,approachDistanceCharacteristic,canonicalFactsJson,ROCKDEV_CATALOG_PROJECTION_V1,ROCKDEV_CATALOG_PROJECTION_V2,
  type ProjectionNodeV1,type ProjectionNodeV2,type ProjectionApprovalV2} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {catalogTopoPresentation,hasVisibleTopoInk} from './catalog-topo-presentation.js';
export const digest=(v:unknown)=>createHash('sha256').update(canonicalFactsJson(v)).digest('hex');
export const ACTIVE_LIFECYCLES:readonly string[]=['POTENTIAL_UNVISITED','SCOUTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED'];
export type ProjectionMode='V1'|'PAUSED'|'V2';
/** STAGE: v1 advanced-stage roots; APPROVED: v2 readiness roots; explicit ids: a hypothetical root set for previews. */
export type RootSelection='STAGE'|'APPROVED'|'AUTOMATIC'|{placeIds:readonly string[]};
export type Place={id:string;parent_id:string|null;kind:string;name:string;lifecycle:string;geometry:unknown;extent:unknown;aggregate_revision:string;updated_at:Date;source:string;scanner_derived:boolean;retired:boolean};

/** A root's closure includes ancestors, never arbitrary siblings or unfinished descendants. Roots must be active, unretired places. */
export function eligibleClosures(places:readonly Place[],isRoot:(p:Place)=>boolean=p=>p.lifecycle==='DEVELOPMENT_ADVANCED'):Map<string,Set<string>>{
  const byId=new Map(places.map(p=>[p.id,p])),members=new Map<string,Set<string>>();
  for(const root of places.filter(p=>ACTIVE_LIFECYCLES.includes(p.lifecycle)&&!p.retired&&isRoot(p))){
    const chain:string[]=[];let node:Place|undefined=root,valid=true;
    while(node){if(node.retired||chain.includes(node.id)||chain.length>33){valid=false;break;}
      chain.push(node.id);if(node.parent_id&&!byId.has(node.parent_id)){valid=false;break;}node=node.parent_id?byId.get(node.parent_id):undefined;}
    if(valid)for(const id of chain){const roots=members.get(id)??new Set<string>();roots.add(root.id);members.set(id,roots);}
  }
  return members;
}
const seedPredicates=(roots:RootSelection)=>roots==='STAGE'?["lifecycle='DEVELOPMENT_ADVANCED'","standalone_lifecycle='DEVELOPMENT_ADVANCED'"]:
  roots==='AUTOMATIC'?['false',"standalone_lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') AND rockdev.active_boulder_photo_count(id)>0"]:
  roots==='APPROVED'?["id IN(SELECT container_place_id FROM rockdev.place_publication_readiness WHERE state='APPROVED' AND container_place_id IS NOT NULL)",
    "id IN(SELECT boulder_id FROM rockdev.place_publication_readiness WHERE state='APPROVED' AND boulder_id IS NOT NULL)"]:['id=ANY($1::uuid[])','id=ANY($1::uuid[])'];
/** Display extents include automatic/provisional container footprints, just as
 * the Rockdev map does. Reviewed spatial facts and analytical data are unchanged.
 * Captures the projection closure for a root selection. Nodes carry `publication` (null for context); v1 strips it. */
export async function captureNodes(client:PoolClient,roots:RootSelection='STAGE'):Promise<ProjectionNodeV2[]>{
  const [containerSeed,boulderSeed]=seedPredicates(roots),seedIds=typeof roots==='object'?[[...roots.placeIds]]:[];
  const approvals=new Map<string,ProjectionApprovalV2>();
  if(roots==='APPROVED')for(const r of (await client.query(`SELECT place_id,approval_id,approved_revision,approved_at,origin FROM rockdev.place_publication_readiness WHERE state='APPROVED'`)).rows)
    approvals.set(r.place_id,{approvalId:r.approval_id,approvedRevision:Number(r.approved_revision),approvedAt:new Date(r.approved_at).toISOString(),origin:r.origin});
  if(roots==='AUTOMATIC')for(const r of (await client.query(`SELECT DISTINCT ON(boulder_id) boulder_id,id,aggregate_revision,occurred_at FROM rockdev.automatic_publication_decisions ORDER BY boulder_id,occurred_at DESC,id`)).rows)
    approvals.set(r.boulder_id,{approvalId:r.id,approvedRevision:Number(r.aggregate_revision),approvedAt:new Date(r.occurred_at).toISOString(),origin:'STAGE_AUTOMATIC'});
  const places=(await client.query<Place>(`WITH RECURSIVE seeds AS (
    SELECT id,parent_id,kind::text,name,lifecycle::text,ST_AsGeoJSON(label_point)::jsonb geometry,
      ST_AsGeoJSON(footprint)::jsonb extent,
      aggregate_revision,updated_at,source_kind::text source,false scanner_derived,
      (tombstoned_at IS NOT NULL OR catalog_archived_at IS NOT NULL OR lifecycle IN('BUSTED','ARCHIVED') OR rockdev.product_place_is_quarantined(id,NULL)) retired
    FROM rockdev.development_place_containers WHERE ${containerSeed}
    UNION ALL SELECT id,parent_place_id,'BOULDER',name,standalone_lifecycle::text,ST_AsGeoJSON(location)::jsonb,NULL,
      aggregate_revision,updated_at,source_kind::text,(creation_origin='DETECTOR' OR position_source='DETECTOR' OR originating_candidate_id IS NOT NULL),
      (tombstoned_at IS NOT NULL OR archived_at IS NOT NULL OR rockdev.product_place_is_quarantined(NULL,id))
    FROM rockdev.boulders WHERE place_epoch=2 AND ${boulderSeed}
  ), closure AS (
    SELECT * FROM seeds UNION
    SELECT p.id,p.parent_id,p.kind::text,p.name,p.lifecycle::text,ST_AsGeoJSON(p.label_point)::jsonb,
      ST_AsGeoJSON(p.footprint)::jsonb,
      p.aggregate_revision,p.updated_at,p.source_kind::text,false,
      (p.tombstoned_at IS NOT NULL OR p.catalog_archived_at IS NOT NULL OR p.lifecycle IN('BUSTED','ARCHIVED') OR rockdev.product_place_is_quarantined(p.id,NULL))
    FROM rockdev.development_place_containers p JOIN closure child ON child.parent_id=p.id
  ) SELECT * FROM closure ORDER BY id LIMIT 10001`,seedIds)).rows;
  if(places.length>10000)throw new Error('projection_place_limit_exceeded');
  const members=eligibleClosures(places,roots==='STAGE'?undefined:roots==='APPROVED'||roots==='AUTOMATIC'?p=>approvals.has(p.id):p=>seedIds[0]!.includes(p.id)),nodes=new Map<string,ProjectionNodeV2>();
  for(const p of places){const rootIds=members.get(p.id);if(!rootIds)continue;const root=rootIds.has(p.id);
    nodes.set(p.id,ProjectionNodeV2Schema.parse({id:p.id,publication:root?approvals.get(p.id)??null:null,parentId:p.parent_id,kind:p.kind,name:p.name,description:'',lifecycle:p.lifecycle,
      rootIds:[...rootIds].sort(),context:!root,geometry:p.geometry,extent:p.extent,revision:Number(p.aggregate_revision),
      updatedAt:p.updated_at.toISOString(),details:{},media:[],provenance:{source:p.source,scannerDerived:p.scanner_derived}}));}
  const ids=[...nodes.keys()];if(!ids.length)return [];
  const photoOrders=(await client.query(`SELECT o.boulder_id,coalesce(s.photo_ids,o.photo_ids) photo_ids,n.revision numbering_revision,s.numbering_revision presented_revision
    FROM rockdev.boulder_photo_orders o LEFT JOIN rockdev.boulder_numbering_state n ON n.boulder_id=o.boulder_id
    LEFT JOIN rockdev.boulder_presentation_snapshots s ON s.id=n.presentation_id WHERE o.boulder_id=ANY($1::uuid[])`,[ids])).rows;
  for(const order of photoOrders){const node=nodes.get(order.boulder_id);if(node){node.details.photoOrder=order.photo_ids;
    node.details.numberingRevision=Number(order.presented_revision??0);node.details.numberingPending=order.numbering_revision!==order.presented_revision;}}
  const photos=(await client.query(`SELECT s.id submission_id,s.boulder_id,s.captured_at,s.source_kind,p.id,p.deleted_at,
      b.sha256,b.byte_size,b.mime_type,b.purged_at,p.publication_state
    FROM rockdev.photo_submissions s LEFT JOIN rockdev.protected_photos p ON p.submission_id=s.id
      LEFT JOIN rockdev.media_blobs b ON b.id=p.blob_id
    WHERE s.boulder_id=ANY($1::uuid[]) AND s.archived_at IS NULL AND (p.id IS NULL OR (p.deleted_at IS NULL AND p.publication_state='ACTIVE'))
    ORDER BY s.id LIMIT 10001`,[ids])).rows;
  if(photos.length>10000)throw new Error('projection_media_limit_exceeded');
  for(const p of photos){const ready=p.sha256&&!p.purged_at&&Number(p.byte_size)<=64*1024*1024;
    nodes.get(p.boulder_id)!.media.push({id:p.id??p.submission_id,kind:'PHOTO',sha256:ready?p.sha256:null,byteSize:ready?Number(p.byte_size):null,
      mimeType:ready?p.mime_type:null,status:ready?'READY':'PENDING',revisionId:null,attribution:`Rockdev · ${p.source_kind} · ${new Date(p.captured_at).toISOString().slice(0,10)}`});}
  const drawings=(await client.query(`SELECT d.id,d.photo_id,s.boulder_id,r.id revision_id,r.rendered_png_sha256 sha256,r.rendered_png_byte_size byte_size,r.verification_result
    FROM rockdev.drawing_documents d JOIN rockdev.protected_photos p ON p.id=d.photo_id JOIN rockdev.photo_submissions s ON s.id=p.submission_id
    LEFT JOIN rockdev.presented_drawing_revisions presented ON presented.drawing_document_id=d.id
    LEFT JOIN rockdev.drawing_revisions r ON r.id=presented.revision_id AND r.verified
    WHERE s.boulder_id=ANY($1::uuid[]) AND s.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE'
      AND d.archived_at IS NULL AND d.state<>'ARCHIVED' ORDER BY d.id LIMIT 10001`,[ids])).rows;
  if(drawings.length>10000)throw new Error('projection_topo_limit_exceeded');
  for(const order of photoOrders){const node=nodes.get(order.boulder_id);if(node)node.details.mediaOrder=(order.photo_ids as string[]).flatMap(id=>[id,...drawings.filter(d=>d.photo_id===id).map(d=>d.id)]);}

  for(const d of drawings){const visible=hasVisibleTopoInk(d.verification_result);
    const ready=d.sha256&&Number(d.byte_size)<=64*1024*1024&&visible;
    const node=nodes.get(d.boulder_id)!;
    const states=(node.details.topoStates??={}) as Record<string,string>;
    states[d.id]=ready?'READY':d.revision_id&&!visible?'EMPTY':'PENDING';
    nodes.get(d.boulder_id)!.media.push({id:d.id,kind:'TOPO',sha256:ready?d.sha256:null,byteSize:ready?Number(d.byte_size):null,
      mimeType:ready?'image/png':null,status:ready?'READY':'PENDING',revisionId:ready?d.revision_id:null,attribution:'Rockdev · verified drawing revision'});}
  const lines=(await client.query(`SELECT id,drawing_document_id,problem_name,stable_code,grade_system,grade_value,description,metadata_revision,lifecycle_revision
    FROM rockdev.topo_lines WHERE drawing_document_id=ANY($1::uuid[]) AND state='ACTIVE' AND archived_at IS NULL ORDER BY id LIMIT 10001`,[drawings.map(d=>d.id)])).rows;
  if(lines.length>10000)throw new Error('projection_problem_limit_exceeded');
  for(const d of drawings){
    const presentation=catalogTopoPresentation(d,lines);
    if(presentation){const node=nodes.get(d.boulder_id)!;
      const presentations=(node.details.topoPresentations??={}) as Record<string,unknown>;
      presentations[d.id]=presentation;}
  }
  const numberRows=(await client.query<{problem_id:string;number:number}>('SELECT problem_id,number FROM rockdev.current_problem_numbers WHERE problem_id=ANY($1::uuid[])',[lines.map(l=>l.id)])).rows;
  const boulderNumbers=new Map(numberRows.map(r=>[r.problem_id,r.number]));
  for(const l of lines){const d=drawings.find(d=>d.id===l.drawing_document_id)!,parent=nodes.get(d.boulder_id)!;
    nodes.set(l.id,{id:l.id,publication:null,parentId:parent.id,kind:'PROBLEM',name:l.problem_name?.trim()||`Problem ${boulderNumbers.get(l.id)}`,description:l.description??'',lifecycle:null,
      rootIds:parent.rootIds,context:true,geometry:null,extent:null,revision:Math.max(Number(l.metadata_revision),Number(l.lifecycle_revision)),
      updatedAt:parent.updatedAt,details:{number:boulderNumbers.get(l.id),gradeSystem:l.grade_system,gradeValue:l.grade_value,stableCode:l.stable_code,topoId:d.id},media:[],provenance:parent.provenance});}
  const undrawn=(await client.query(`SELECT u.*,n.number FROM rockdev.undrawn_problems u LEFT JOIN rockdev.current_problem_numbers n ON n.problem_id=u.id WHERE coalesce(boulder_id,container_place_id)=ANY($1::uuid[])
    AND archived_at IS NULL AND drawing_document_id IS NULL ORDER BY u.id LIMIT 10001`,[ids])).rows;
  if(undrawn.length>10000)throw Error('projection_problem_limit_exceeded');
  for(const problem of undrawn){const parent=nodes.get(problem.boulder_id??problem.container_place_id)!;
    nodes.set(problem.id,{id:problem.id,publication:null,parentId:parent.id,kind:'PROBLEM',name:problem.name,description:problem.description,lifecycle:null,
      rootIds:parent.rootIds,context:true,geometry:null,extent:null,revision:Number(problem.revision),updatedAt:problem.updated_at.toISOString(),
      details:{...(problem.number?{number:problem.number}:{}),gradeValue:problem.grade,drawingState:'NOT_DRAWN'},media:[],provenance:{...parent.provenance}});
  }
  const approaches=(await client.query(`SELECT a.id,a.payload,a.updated_at FROM rockdev.shared_approaches a
    WHERE a.retired_at IS NULL AND EXISTS(SELECT 1 FROM rockdev.shared_approach_owners o WHERE o.approach_id=a.id
      AND o.sector_id=ANY($1::uuid[]) AND o.retired_at IS NULL) ORDER BY a.id LIMIT 10001`,[ids])).rows;
  if(approaches.length>10000)throw new Error('projection_approach_limit_exceeded');
  const parkingRoots=new Map<string,Set<string>>();
  for(const row of approaches){const a=ApproachRecordV3Schema.parse(row.payload);
    for(const path of a.paths.filter(p=>!p.retiredAt)){const owners=a.owners.filter(o=>!o.retiredAt&&o.pathId===path.pathId&&members.has(o.sectorId));
      const roots=[...new Set(owners.flatMap(o=>[...members.get(o.sectorId)!]))].sort();if(!roots.length)continue;
      if(a.parkingId){const pr=parkingRoots.get(a.parkingId)??new Set<string>();roots.forEach(r=>pr.add(r));parkingRoots.set(a.parkingId,pr);}
      nodes.set(path.pathId,{id:path.pathId,publication:null,parentId:null,kind:'APPROACH',name:a.name||'Approach',description:path.notes,lifecycle:null,rootIds:roots,context:true,
        geometry:{type:'LineString',coordinates:path.coordinates},extent:null,revision:Math.max(path.geometryRevision,path.notesRevision,path.characteristicsRevision,a.membershipRevision,a.identityRevision),
        updatedAt:row.updated_at.toISOString(),details:{connectorRanges:approachConnectorRanges(path.segmentIds.flatMap(id=>a.segments.find(s=>s.segmentId===id)!.sections)),approachId:a.approachId,parkingId:a.parkingId,sectors:owners.map(o=>o.sectorId),distanceMetres:path.distanceMetres,geometryRevision:path.geometryRevision,exposure:path.exposure??null,distanceRating:path.distanceRating??null,
          characteristics:[...path.characteristics.filter(c=>c.status==='ACTIVE'&&c.geometryRevision===path.geometryRevision).map(({key,valueSchemaVersion,value})=>({key,valueSchemaVersion,value,resolution:'DIRECT'})),...(path.distanceMetres>0?[{key:'APPROACH_DISTANCE',valueSchemaVersion:1,resolution:'DERIVED',value:approachDistanceCharacteristic(path.distanceMetres)}]:[])],preferred:owners.some(o=>o.preferred)},media:[],provenance:{source:'ROCKDEV_ACCESS',scannerDerived:false}});
    }
  }
  const parkings=(await client.query(`SELECT p.id,p.name,p.notes,p.capacity,p.provenance,p.aggregate_revision,p.updated_at,
      ST_AsGeoJSON(p.location)::jsonb geometry,array(SELECT place_id FROM rockdev.access_parking_place_links WHERE parking_id=p.id) links
    FROM rockdev.access_parkings p WHERE p.tombstoned_at IS NULL AND (p.id=ANY($2::uuid[]) OR EXISTS(
      SELECT 1 FROM rockdev.access_parking_place_links l WHERE l.parking_id=p.id AND l.place_id=ANY($1::uuid[]))) ORDER BY p.id LIMIT 10001`,[ids,[...parkingRoots.keys()]])).rows;
  if(parkings.length>10000)throw new Error('projection_parking_limit_exceeded');
  for(const p of parkings){const roots=parkingRoots.get(p.id)??new Set<string>();for(const id of p.links)for(const root of members.get(id)??[])roots.add(root);
    nodes.set(p.id,{id:p.id,publication:null,parentId:null,kind:'PARKING',name:p.name,description:p.notes??'',lifecycle:null,rootIds:[...roots].sort(),context:true,geometry:p.geometry,
      extent:null,revision:Number(p.aggregate_revision),updatedAt:p.updated_at.toISOString(),details:{capacity:p.capacity,places:p.links,provenance:p.provenance},media:[],provenance:{source:'ROCKDEV_ACCESS',scannerDerived:false}});}
  // Complete direct values for every published subject, including topo problems.
  // Never inherit a parent's tide/landing assessment onto its descendants.
  const characteristics=(await client.query(`SELECT subject_id,key,value_schema_version,payload FROM rockdev.subject_characteristics
    WHERE status='ACTIVE' AND subject_id=ANY($1::uuid[]) ORDER BY subject_id,key`,[[...nodes.keys()]])).rows;
  for(const c of characteristics){const node=nodes.get(c.subject_id)!;
    const value=CharacteristicMutationValueSchema.parse({key:c.key,valueSchemaVersion:c.value_schema_version,value:c.payload});
    const values=(node.details.characteristics??=[]) as unknown[];values.push({...value,resolution:'DIRECT'});
  }
  const bindings=(await client.query(`SELECT binding.*,coalesce((SELECT jsonb_agg(jsonb_build_object('sourceSystem','CLIMBING_INGEST',
    'sourceId',head.source_id,'observationId',head.observation_id,'revisionId',head.revision_id) ORDER BY head.sequence)
    FROM rockdev.catalog_import_heads head WHERE head.source_id=binding.source_id AND head.source_subject_id=binding.source_subject_id AND head.active),'[]'::jsonb) inputs
    FROM rockdev.catalog_source_bindings binding WHERE record_id=ANY($1::uuid[])`,[[...nodes.keys()]])).rows;
  for(const binding of bindings){const node=nodes.get(binding.record_id)!;
    node.details.sourceBinding={schemaVersion:1,sourceSystem:'CLIMBING_INGEST',sourceId:binding.source_id,sourceSubjectId:binding.source_subject_id,
      sequence:Number(binding.sequence),withdrawn:binding.withdrawn_at!==null,inputs:binding.inputs};
    node.provenance={...node.provenance,scannerDerived:node.provenance.scannerDerived||binding.scanner_derived};
  }
  // An imported place a person later changed credits both its source and Rockdev.
  const bound=bindings.map(binding=>binding.record_id);
  if(bound.length){
    const edited=(await client.query<{id:string}>(`
      SELECT id FROM rockdev.boulders WHERE id=ANY($1::uuid[]) AND last_human_editor_id IS NOT NULL
      UNION SELECT id FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[]) AND last_human_editor_id IS NOT NULL
      UNION SELECT id FROM rockdev.undrawn_problems WHERE id=ANY($1::uuid[]) AND last_editor_id IS NOT NULL AND last_editor_id<>$2::uuid
      UNION SELECT line_id FROM rockdev.topo_line_contributions WHERE line_id=ANY($1::uuid[]) AND NOT source_import`,[bound,SOURCE_IMPORT_ACTOR])).rows;
    for(const {id} of edited){const node=nodes.get(id);if(node)node.provenance={...node.provenance,humanEdited:true};}
  }
  return [...nodes.values()].sort((a,b)=>a.id.localeCompare(b.id));
}
const toV1=(nodes:readonly ProjectionNodeV2[]):ProjectionNodeV1[]=>nodes.map(({publication:_,...n})=>n);
/** The first v2 snapshot names the exact v1 revisions it supersedes after the receiver's confirmed head. */
export function transitionFor(cutoverId:string,confirmedRevision:number,confirmedSha256:string|null,latestRevision:number){
  if(latestRevision<confirmedRevision)throw new Error('projection_confirmed_head_ahead_of_producer');
  if(latestRevision-confirmedRevision>100000)throw new Error('projection_transition_gap_limit_exceeded');
  return {fromContract:ROCKDEV_CATALOG_PROJECTION_V1,cutoverId,confirmedRevision,confirmedSha256,
    skippedRevisions:Array.from({length:latestRevision-confirmedRevision},(_,i)=>confirmedRevision+1+i)};
}
export class CatalogProjectionProducer {
  constructor(private readonly pool:DatabasePool,private readonly origin:string,private readonly token:string){}
  async capture(){const client=await this.pool.connect();try{
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await client.query("SET LOCAL statement_timeout='30s'");
    if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('rockdev.catalog-projection.capture')) locked")).rows[0].locked){await client.query('ROLLBACK');return;}
    const state=(await client.query('SELECT * FROM rockdev.catalog_projection_state WHERE singleton')).rows[0],mode=state.contract_mode as ProjectionMode;
    if(mode==='PAUSED'){await client.query('COMMIT');return;}
    const latest=(await client.query("SELECT revision,sha256,payload->>'contract' contract FROM rockdev.catalog_projection_snapshots ORDER BY revision DESC LIMIT 1")).rows[0];
    const transition=mode==='V2'&&latest?.contract!==ROCKDEV_CATALOG_PROJECTION_V2;
    if(!transition&&state.generation===state.captured_generation&&state.last_captured_at&&Date.now()-new Date(state.last_captured_at).getTime()<300000){await client.query('COMMIT');return;}
    const captured=await captureNodes(client,mode==='V2'?(state.publication_policy==='STAGE_AUTOMATIC'?'AUTOMATIC':'APPROVED'):'STAGE'),nodes=mode==='V2'?captured:toV1(captured),contentHash=digest(nodes);
    if(contentHash!==state.last_content_sha256||transition){
      const sourceId=(await client.query('SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton')).rows[0].source_id;
      const base={sourceId,snapshotId:randomUUID(),revision:latest?Number(latest.revision)+1:1,createdAt:new Date().toISOString()};
      const payload=mode==='V2'?RockdevCatalogProjectionV2Schema.parse({schemaVersion:2,contract:ROCKDEV_CATALOG_PROJECTION_V2,...base,
          previousSha256:transition?state.confirmed_sha256??null:latest.sha256,
          transition:transition?transitionFor(state.cutover_id,Number(state.confirmed_revision),state.confirmed_sha256??null,latest?Number(latest.revision):0):null,nodes})
        :RockdevCatalogProjectionV1Schema.parse({schemaVersion:1,contract:ROCKDEV_CATALOG_PROJECTION_V1,...base,previousSha256:latest?.sha256??null,nodes});
      const serialized=JSON.stringify(payload);if(Buffer.byteLength(serialized)>30*1024*1024)throw new Error('projection_byte_limit_exceeded');
      await client.query('INSERT INTO rockdev.catalog_projection_snapshots(revision,snapshot_id,payload,sha256) VALUES($1,$2,$3::jsonb,$4)',[payload.revision,payload.snapshotId,serialized,digest(payload)]);
      await client.query('SELECT rockdev.index_catalog_projection_snapshot($1)',[payload.revision]);
      await client.query('INSERT INTO rockdev.catalog_projection_outbox(revision) VALUES($1)',[payload.revision]);
    }
    await client.query('UPDATE rockdev.catalog_projection_state SET captured_generation=$1,last_content_sha256=$2,last_captured_at=clock_timestamp() WHERE singleton',[state.generation,contentHash]);
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}}
  async deliver(){const client=await this.pool.connect();try{
    await client.query('BEGIN');
    if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('rockdev.catalog-projection.deliver')) locked")).rows[0].locked){await client.query('ROLLBACK');return;}
    const mode=(await client.query('SELECT contract_mode FROM rockdev.catalog_projection_state WHERE singleton')).rows[0].contract_mode as ProjectionMode;
    if(mode==='PAUSED'){await client.query('COMMIT');return;}
    const row=(await client.query(`SELECT s.payload,s.sha256,o.revision,o.next_attempt_at FROM rockdev.catalog_projection_outbox o JOIN rockdev.catalog_projection_snapshots s USING(revision)
      WHERE delivered_at IS NULL AND superseded_at IS NULL ORDER BY o.revision LIMIT 1 FOR UPDATE OF o`)).rows[0];
    if(row&&new Date(row.next_attempt_at).getTime()<=Date.now())try{
      const v2=mode==='V2';if(v2!==(row.payload.contract===ROCKDEV_CATALOG_PROJECTION_V2))throw new Error('projection_contract_mode_mismatch');
      const p=v2?RockdevCatalogProjectionV2Schema.parse(row.payload):RockdevCatalogProjectionV1Schema.parse(row.payload);
      const response=await fetch(new URL(v2?'/api/v2/rockdev-projections':'/api/v1/rockdev-projections',this.origin),{method:'POST',headers:{authorization:`Bearer ${this.token}`,'content-type':'application/json'},
        body:JSON.stringify(p),redirect:'error',signal:AbortSignal.timeout(60000)});
      if(!response.ok){await response.body?.cancel();throw new Error(`projection_delivery_http_${response.status}`);}
      const body=await response.json(),receipt=v2?ProjectionReceiptV2Schema.parse(body):ProjectionReceiptV1Schema.parse(body);
      if(receipt.sha256!==row.sha256||receipt.snapshotId!==p.snapshotId||receipt.sourceId!==p.sourceId||receipt.revision!==p.revision||receipt.nodeCount!==p.nodes.length||
        ('skippedRevisions' in receipt&&receipt.skippedRevisions!==('transition' in p?p.transition?.skippedRevisions.length??0:0)))throw new Error('projection_receipt_mismatch');
      await client.query('UPDATE rockdev.catalog_projection_outbox SET delivered_at=clock_timestamp(),receipt=$2,last_error=NULL WHERE revision=$1',[row.revision,JSON.stringify(receipt)]);
      await client.query('SELECT rockdev.index_catalog_projection_snapshot($1)',[row.revision]);
    }catch(e){await client.query(`UPDATE rockdev.catalog_projection_outbox SET attempts=attempts+1,last_error=$2,
      next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,5*power(2,least(attempts,9)))::int) WHERE revision=$1`,[row.revision,e instanceof Error?e.message.slice(0,200):'delivery_failed']);}
    await client.query('COMMIT');
  }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}}
}
export function startCatalogProjection(producer:CatalogProjectionProducer,onError:(e:unknown)=>void){
  let pending:Promise<void>|undefined;const run=()=>{if(!pending)pending=(async()=>{await producer.capture();await producer.deliver();})().catch(onError).finally(()=>{pending=undefined;});};
  const timer=setInterval(run,15000);timer.unref();run();return async()=>{clearInterval(timer);await pending;};
}
