import {createHash,randomUUID} from 'node:crypto';
import {PrepareReviewedPlaceV1Schema,ReviewedPlaceDraftV1Schema,ApproveReviewedPlaceV1Schema,
  ReviewedPlaceStatusV1Schema,RockdevReviewedFactsV1Schema,RockdevReviewSealRequestV1Schema,RockdevReviewSealV1Schema,
  SourceSpatialObservationV1Schema,ReviewedFactRevisionV1Schema,reviewedFactHashInput,canonicalFactsJson,UuidSchema,
  type ReviewedFactRevisionV1,type SourceSpatialObservationV1} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import type {ReviewedFactBoundary} from './reviewed-fact-boundary.js';

export const reviewedFactDigest=(v:unknown)=>createHash('sha256').update(canonicalFactsJson(v)).digest('hex');
export class ReviewedFactsError extends Error {constructor(readonly code:string,readonly status=409){super(code);}}
type RelatedFact={key:string;subjectId:string;subjectKind:string;field:string;value:unknown};
type PlaceSnapshot={id:string;kind:string;parentId:string|null;name:string;revision:number;geometryRevision:number;
  location:unknown;extent:unknown;positionSource:string|null;horizontalUncertaintyMetres?:number|null;stage?:string;
  scannerDerived:boolean;sourceInputs?:ReviewedFactRevisionV1["derivation"]["inputs"];characteristics:unknown[];related:RelatedFact[];retired:boolean;
  /** Present only where roped climbing changes the historical bouldering value. */
  disciplines?:string[]};
const fail=(code:string,status=409):never=>{throw new ReviewedFactsError(code,status);};
function spatial(place:PlaceSnapshot):SourceSpatialObservationV1|null{
  if(!place.location)return null;
  return SourceSpatialObservationV1Schema.parse({schemaVersion:1,contract:'source.spatial-observation.v1',
    subject:{sourceSubjectId:place.id,kind:place.kind,parentSourceSubjectId:place.parentId},
    role:['boulder'].includes(place.kind)?'subject_position':place.kind==='parking'?'parking':'area_reference',
    raw:{basis:'source_geometry',coordinateText:null,geometryText:JSON.stringify(place.location),precisionText:null,
      uncertaintyText:place.horizontalUncertaintyMetres==null?null:`Recorded horizontal uncertainty: ${place.horizontalUncertaintyMetres} metres`,extentText:place.extent?JSON.stringify(place.extent):null,relativeLocation:null,
      crs:'EPSG:4326',datum:'WGS84',axisOrder:'longitude_latitude'},
    normalized:{crs:'EPSG:4326',geometry:place.location},sourcePrecision:null,
    positionalUncertainty:place.horizontalUncertaintyMetres==null?null:{horizontalMetres:place.horizontalUncertaintyMetres,confidenceLevel:null,method:'Retained field position measurement'},extent:place.extent,
    normalization:{recipeVersion:'rockdev-reviewed-place-v1',software:'rockdev',softwareVersion:'1',operation:'Identity transform from stored EPSG:4326 geometry',grids:[],warnings:[]},
    unknownReasons:{crs:null,datum:null,axisOrder:null,normalization:null,sourcePrecision:'Stored coordinate digits do not establish measurement precision',
      positionalUncertainty:place.horizontalUncertaintyMetres==null?'No measured horizontal uncertainty recorded':null,extent:place.extent?null:'No human-curated field extent; automatic outlines are not field boundaries'}});
}
type Descendant={kind:string;protection:string|null;pitches:number};
const DISCIPLINE_ORDER=['bouldering','sport','trad','multipitch'];
/** Disciplines a place's own climbs establish: problems and boulders are
 * bouldering, routes are sport, trad or both from their protection, and a
 * route with more than one pitch is also multi-pitch. Undefined keeps the
 * historical bouldering value, so places without routes never re-seal. An
 * empty list means routes whose protection nobody recorded: no discipline is
 * asserted rather than a false bouldering one. */
export function derivedDisciplines(descendants:readonly Descendant[]):string[]|undefined{
  const found=new Set<string>();let routes=false;
  for(const climb of descendants){
    if(['BOULDER','PROBLEM'].includes(climb.kind))found.add('bouldering');
    if(climb.kind!=='ROUTE')continue;routes=true;
    if(climb.protection==='SPORT'||climb.protection==='MIXED')found.add('sport');
    if(climb.protection==='TRAD'||climb.protection==='MIXED')found.add('trad');
    if(climb.pitches>1)found.add('multipitch');
  }
  if(!routes)return undefined;
  const disciplines=DISCIPLINE_ORDER.filter(value=>found.has(value));
  return disciplines.length===1&&disciplines[0]==='bouldering'?undefined:disciplines;
}
export function placeFactValues(place:PlaceSnapshot):Map<string,unknown>{
  // A cliff is roped terrain: until its routes state a protection it asserts no
  // discipline, never the historical bouldering value.
  const disciplines=place.disciplines??(place.kind==='cliff'?[]:['bouldering']);
  const values=new Map<string,unknown>([['name',place.name],...(disciplines.length?[['climbing_discipline',{disciplines}] as [string,unknown]]:[])]);
  if(place.stage&&place.stage!=='POTENTIAL_UNVISITED')values.set('development_stage',place.stage);
  if(place.parentId)values.set('subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:place.parentId});
  const location=spatial(place);if(location)values.set('spatial_observation',location);
  for(const item of place.characteristics){const c=item as {key:string};values.set(`characteristic:${c.key}`,item);}
  return values;
}
export class ReviewedFactsService {
  constructor(private readonly pool:DatabasePool,private readonly boundary?:ReviewedFactBoundary){}
  private async place(client:PoolClient,id:string):Promise<PlaceSnapshot>{
    const result=(await client.query(`SELECT id,lower(kind::text) AS kind,parent_id,name,aggregate_revision,geometry_revision,
      ST_AsGeoJSON(label_point)::jsonb AS location,CASE WHEN footprint_mode='CURATED' THEN ST_AsGeoJSON(footprint)::jsonb END AS extent,
      'AREA_REFERENCE'::text AS position_source,false AS scanner_derived,(tombstoned_at IS NOT NULL OR lifecycle::text IN ('BUSTED','ARCHIVED')) AS retired,
      lifecycle::text AS stage,NULL::double precision AS horizontal_uncertainty_metres
      FROM rockdev.development_place_containers WHERE id=$1 AND NOT rockdev.product_place_is_quarantined(id,NULL)
      UNION ALL SELECT id,lower(rockdev.current_physical_kind(feature_kind::text)),parent_place_id,name,aggregate_revision,geometry_revision,ST_AsGeoJSON(location)::jsonb,NULL,
      position_source::text,(originating_candidate_id IS NOT NULL OR position_source='DETECTOR' OR creation_origin='DETECTOR' OR EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews review WHERE review.place_id=b.id)),
      (tombstoned_at IS NOT NULL OR archived_at IS NOT NULL OR coalesce(standalone_lifecycle::text,'POTENTIAL_UNVISITED') IN ('BUSTED','ARCHIVED')),
      coalesce(standalone_lifecycle::text,'POTENTIAL_UNVISITED'),
      (SELECT e.horizontal_uncertainty_metres FROM rockdev.physical_place_position_evidence e
        WHERE e.place_id=b.id AND e.geometry_revision=b.geometry_revision AND ST_Equals(e.location,b.location)) FROM rockdev.boulders b
      WHERE id=$1 AND place_epoch=2 AND NOT rockdev.product_place_is_quarantined(NULL,id)`,[id])).rows[0];
    if(!result)fail('place_not_found',404);
    const characteristics=(await client.query(`SELECT key,value_schema_version AS "valueSchemaVersion",payload,source,
      observer_user_id AS "observerUserId",observed_at AS "observedAt" FROM rockdev.subject_characteristics
      WHERE (container_place_id=$1 OR boulder_id=$1) AND status='ACTIVE' ORDER BY key LIMIT 100`,[id])).rows
      .map(c=>({...c,observedAt:new Date(c.observedAt).toISOString()}));
    const related:RelatedFact[]=[];
    if(['boulder'].includes(result.kind)){
      const lines=(await client.query(`SELECT line.id,line.drawing_document_id,line.problem_name,line.stable_code,line.grade_system,line.grade_value,line.description,
        line.metadata_revision,line.lifecycle_revision FROM rockdev.topo_lines line
        JOIN rockdev.drawing_documents doc ON doc.id=line.drawing_document_id JOIN rockdev.protected_photos photo ON photo.id=doc.photo_id
        JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        WHERE submission.boulder_id=$1 AND line.state='ACTIVE' AND line.archived_at IS NULL AND doc.archived_at IS NULL AND photo.deleted_at IS NULL
        ORDER BY line.id LIMIT 51`,[id])).rows;
      if(lines.length>50)fail('review_snapshot_too_large');
      for(const line of lines){
        related.push({key:`problem:${line.id}`,subjectId:line.id,subjectKind:'problem',field:'climbing_problem',value:{name:line.problem_name,
          stableCode:line.stable_code,gradeSystem:line.grade_system,gradeValue:line.grade_value,description:line.description,
          topoSourceId:line.drawing_document_id,metadataRevision:Number(line.metadata_revision),lifecycleRevision:Number(line.lifecycle_revision)}});
        related.push({key:`problem-parent:${line.id}`,subjectId:line.id,subjectKind:'problem',field:'subject_relation',value:{schemaVersion:1,
          contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:id}});
      }
      const topos=(await client.query(`SELECT doc.id,doc.photo_id,doc.lifecycle_revision,photo.canonical_pixel_sha256 AS sha256 FROM rockdev.drawing_documents doc
        JOIN rockdev.protected_photos photo ON photo.id=doc.photo_id JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
        WHERE submission.boulder_id=$1 AND doc.archived_at IS NULL AND photo.deleted_at IS NULL ORDER BY doc.id LIMIT 51`,[id])).rows;
      if(topos.length>50)fail('review_snapshot_too_large');
      for(const topo of topos)related.push({key:`topo:${topo.id}`,subjectId:topo.id,subjectKind:'topo',field:'protected_source_reference',
        value:{producer:'ROCKDEV',topoSourceId:topo.id,photoSourceId:topo.photo_id,photoCanonicalPixelSha256:topo.sha256,
          lifecycleRevision:Number(topo.lifecycle_revision),access:'PROTECTED_SOURCE_REFERENCE',boulderSourceId:id}});
    }
    if(['area','sector'].includes(result.kind)){
      const parkings=(await client.query(`SELECT p.id,p.name,p.notes,p.provenance,p.aggregate_revision,ST_AsGeoJSON(p.location)::jsonb location
        FROM rockdev.access_parkings p JOIN rockdev.access_parking_place_links link ON link.parking_id=p.id
        WHERE link.place_id=$1 AND p.tombstoned_at IS NULL ORDER BY p.id LIMIT 41`,[id])).rows;
      if(parkings.length>40)fail('review_snapshot_too_large');
      for(const parking of parkings){
        related.push({key:`parking:${parking.id}`,subjectId:parking.id,subjectKind:'parking',field:'access_context',value:{name:parking.name,
          notes:parking.notes,provenance:parking.provenance,placeSourceId:id,revision:Number(parking.aggregate_revision)}});
        const observed=spatial({id:parking.id,kind:'parking',parentId:id,name:parking.name,revision:Number(parking.aggregate_revision),geometryRevision:1,
          location:parking.location,extent:null,positionSource:'RECORDED_ACCESS',scannerDerived:false,characteristics:[],related:[],retired:false});
        if(observed)related.push({key:`parking-position:${parking.id}`,subjectId:parking.id,subjectKind:'parking',field:'spatial_observation',value:observed});
      }
    }
    let disciplines:string[]|undefined;
    if(!['boulder'].includes(result.kind)){
      // The shared owner holds the climbs; its cache has every current place
      // under the same identity. Archived and busted climbs establish nothing.
      const rows=(await client.query<{kind:string;protection:string|null;pitches:number}>(`WITH RECURSIVE tree AS (
          SELECT id,record FROM rockdev.climbing_cache WHERE available AND record->>'parentId'=$1::text
          UNION ALL SELECT child.id,child.record FROM rockdev.climbing_cache child JOIN tree ON child.record->>'parentId'=tree.id
          WHERE child.available)
        SELECT record->>'kind' AS kind,record->'roped'->>'protectionStyle' AS protection,
          greatest(jsonb_array_length(coalesce(record->'route'->'pitchIds','[]'::jsonb)),coalesce((record->'route'->>'statedPitchCount')::int,0)) AS pitches
        FROM tree WHERE record->>'kind' IN ('BOULDER','PROBLEM','ROUTE') AND record->>'stage' NOT IN ('ARCHIVED','BUSTED') LIMIT 50001`,[id])).rows;
      if(rows.length>50_000)fail('review_snapshot_too_large');
      disciplines=derivedDisciplines(rows.map(row=>({...row,pitches:Number(row.pitches)})));
    }
    const revision=Number(result.aggregate_revision),geometryRevision=Number(result.geometry_revision);
    if(!Number.isSafeInteger(revision)||!Number.isSafeInteger(geometryRevision))fail('place_revision_out_of_range');
    const source=(await client.query(`SELECT binding.scanner_derived,head.source_id,head.observation_id,head.revision_id
      FROM rockdev.catalog_source_bindings binding LEFT JOIN rockdev.catalog_import_heads head
        ON head.source_id=binding.source_id AND head.source_subject_id=binding.source_subject_id AND head.active
      WHERE binding.record_id=$1 ORDER BY head.sequence LIMIT 101`,[id])).rows;
    if(source.length>100)fail('source_lineage_limit_exceeded');
    const sourceInputs=source.filter(r=>r.revision_id).map(r=>({sourceSystem:'CLIMBING_INGEST' as const,sourceId:r.source_id,observationId:r.observation_id,revisionId:r.revision_id}));
    return {sourceInputs,id,kind:result.kind==='search_area'?'place':result.kind,parentId:result.parent_id,name:result.name,revision,geometryRevision,location:result.location,
      stage:result.stage,horizontalUncertaintyMetres:result.horizontal_uncertainty_metres??null,
      extent:result.kind==='search_area'?null:result.extent??null,positionSource:result.position_source,scannerDerived:result.scanner_derived===true||result.kind==='search_area'||source.some(r=>r.scanner_derived),characteristics,related,retired:result.retired,
      ...(disciplines?{disciplines}:{})};
  }
  private draft(row:{id:string;place_id:string;place_revision:string|number;snapshot_sha256:string;payload_sha256:string;payload:unknown;prepared_at:Date|string}){return ReviewedPlaceDraftV1Schema.parse({schemaVersion:1,contract:'rockdev.reviewed-place-draft.v1',
    snapshotId:row.id,placeId:row.place_id,placeRevision:Number(row.place_revision),snapshotSha256:row.snapshot_sha256,
    payloadSha256:row.payload_sha256,payload:row.payload,preparedAt:new Date(row.prepared_at).toISOString()});}
  async prepare(actor:string,placeId:string,raw:unknown){
    UuidSchema.parse(actor);UuidSchema.parse(placeId);const request=PrepareReviewedPlaceV1Schema.parse(raw);
    const requestHash=reviewedFactDigest({actor,placeId,request}),client=await this.pool.connect();
    try{
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');await client.query("SET LOCAL statement_timeout='10s'");
      const existing=(await client.query('SELECT * FROM rockdev.reviewed_fact_drafts WHERE mutation_id=$1',[request.mutationId])).rows[0];
      if(existing){if(existing.request_sha256!==requestHash)fail('review_idempotency_conflict');await client.query('COMMIT');return this.draft(existing);}
      const place=await this.place(client,placeId);if(place.revision!==request.expectedAggregateRevision)fail('place_changed_since_review');
      if(place.retired&&!request.withdraw)fail('retired_place_requires_withdrawal');
      const previous=(await client.query('SELECT observation_id,fact FROM rockdev.reviewed_fact_heads WHERE place_id=$1',[placeId])).rows;
      const sourceId=(await client.query('SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton')).rows[0].source_id;
      const values=new Map<string,RelatedFact>(request.withdraw?[]:[...placeFactValues(place)].map(([key,value])=>[key,{key,field:key,value,subjectId:placeId,subjectKind:place.kind}]));
      if(!request.withdraw)for(const item of place.related)values.set(item.key,item);
      const snapshotId=randomUUID(),sourceHash=reviewedFactDigest(place);
      const facts:ReviewedFactRevisionV1[]=[];
      const old=new Map<string,ReviewedFactRevisionV1>(previous.map(r=>[r.observation_id.slice(placeId.length+1),ReviewedFactRevisionV1Schema.parse(r.fact)]));
      for(const key of new Set([...values.keys(),...old.keys()])){
        const before=old.get(key),definition=values.get(key),operation=definition?'upsert':'retract',value=definition?.value??null,field=definition?.field??before!.field;
        const scannerDerived=Boolean(place.scannerDerived||before?.derivation.scannerDerived);
        if(before&&before.operation===operation&&reviewedFactDigest(before.value)===reviewedFactDigest(value)&&
          before.visibility===request.visibility&&before.derivation.scannerDerived===scannerDerived&&reviewedFactDigest(before.derivation.inputs)===reviewedFactDigest(place.sourceInputs??[]))continue;
        const unsigned={sourceSubjectId:definition?.subjectId??before!.sourceSubjectId,subjectKind:definition?.subjectKind??before!.subjectKind,observationId:`${placeId}:${key}`,revisionId:randomUUID(),
          revision:(before?.revision??0)+1,previousRevisionId:before?.revisionId??null,sourceVersionId:snapshotId,operation,field,value,
          retractionReason:operation==='retract'?(request.reason??'Removed from the place during human review'):null,
          visibility:request.visibility,uncertain:scannerDerived,verificationNote:scannerDerived?'Human reviewed; original scanner lineage retained':null,
          derivation:{origin:scannerDerived?'SCANNER':place.sourceInputs?.length?'CATALOG':'FIELD',recipe:'rockdev-reviewed-place-v1',inputs:place.sourceInputs??[],scannerDerived},
          citation:{sourceDocumentId:snapshotId,pageId:snapshotId,pageNumber:0,sourceText:`Reviewed Rockdev place: ${place.name}`,imageUrl:null,
            locator:{placeId,aggregateRevision:place.revision,geometryRevision:place.geometryRevision,positionSource:place.positionSource},evidenceSha256:sourceHash}};
        const hash=reviewedFactDigest(unsigned);
        facts.push(ReviewedFactRevisionV1Schema.parse({...unsigned,factSha256:hash,approval:{id:randomUUID(),actorUserId:actor,
          documentId:snapshotId,factSha256:hash,evidenceSha256:sourceHash,kind:'field_review'}}));
      }
      if(!facts.length)fail('no_reviewed_fact_changes');
      const payload=RockdevReviewedFactsV1Schema.parse({schemaVersion:1,contract:'rockdev.reviewed-facts.v1',sourceSystem:'ROCKDEV',
        sourceId,sourceDocumentId:snapshotId,ingestionRunId:snapshotId,sourceSha256:sourceHash,idempotencyKey:request.mutationId,submittedByUserId:actor,facts});
      if(Buffer.byteLength(JSON.stringify(payload))>1_900_000)fail('review_snapshot_too_large');
      const row=(await client.query(`INSERT INTO rockdev.reviewed_fact_drafts(id,mutation_id,request_sha256,place_id,place_revision,
        snapshot_sha256,source_snapshot,payload_sha256,payload,prepared_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [snapshotId,request.mutationId,requestHash,placeId,place.revision,sourceHash,JSON.stringify(place),reviewedFactDigest(payload),JSON.stringify(payload),actor])).rows[0];
      await client.query('COMMIT');return this.draft(row);
    }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}
  }
  async approve(actor:string,snapshotId:string,raw:unknown){
    UuidSchema.parse(snapshotId);const request=ApproveReviewedPlaceV1Schema.parse(raw),client=await this.pool.connect();
    if(!this.boundary){client.release();fail('reviewed_delivery_not_configured',503);}
    try{
      await this.boundary!.verify(request.authorization);
      await client.query('BEGIN');await client.query("SET LOCAL statement_timeout='10s'");
      // Serialize approval revisions and outbox order. Preparation does not
      // reserve a head; stale drafts must be explicitly reviewed again.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('rockdev.reviewed-facts.v1'))");
      const row=(await client.query('SELECT * FROM rockdev.reviewed_fact_drafts WHERE id=$1',[snapshotId])).rows[0];
      if(!row)fail('review_snapshot_not_found',404);
      const payload=RockdevReviewedFactsV1Schema.parse(row.payload),authorization=request.authorization;
      if(row.prepared_by!==actor||authorization.approvingUserId!==actor||authorization.payloadSha256!==row.payload_sha256||
        authorization.idempotencyKey!==payload.idempotencyKey||request.expectedPayloadSha256!==row.payload_sha256)
        fail('review_authorization_mismatch');
      const existing=(await client.query('SELECT authorization_id FROM rockdev.reviewed_fact_approvals WHERE snapshot_id=$1',[snapshotId])).rows[0];
      if(existing){if(existing.authorization_id!==authorization.id)fail('review_authorization_mismatch');await client.query('COMMIT');return this.status(row.place_id);}
      const current=await this.place(client,row.place_id);
      if(reviewedFactDigest(current)!==row.snapshot_sha256)fail('place_changed_since_review');
      for(const fact of payload.facts){
        const head=(await client.query('SELECT fact FROM rockdev.reviewed_fact_heads WHERE observation_id=$1',[fact.observationId])).rows[0];
        if((head?.fact.revisionId??null)!==fact.previousRevisionId)fail('review_predecessor_changed');
        if(reviewedFactDigest(reviewedFactHashInput(fact))!==fact.factSha256)fail('review_snapshot_integrity_failed');
      }
      await client.query(`INSERT INTO rockdev.reviewed_fact_approvals(snapshot_id,authorization_id,approving_user_id,authorization_evidence)
        VALUES($1,$2,$3,$4)`,[snapshotId,authorization.id,actor,JSON.stringify(authorization)]);
      for(const fact of payload.facts)await client.query(`INSERT INTO rockdev.reviewed_fact_heads(observation_id,place_id,snapshot_id,fact)
        VALUES($1,$2,$3,$4) ON CONFLICT(observation_id) DO UPDATE SET snapshot_id=excluded.snapshot_id,fact=excluded.fact`,
        [fact.observationId,row.place_id,snapshotId,JSON.stringify(fact)]);
      await client.query(`INSERT INTO rockdev.reviewed_place_shares(place_id,last_snapshot_id) VALUES($1,$2)
        ON CONFLICT(place_id) DO UPDATE SET last_snapshot_id=excluded.last_snapshot_id`,[row.place_id,snapshotId]);
      await client.query('INSERT INTO rockdev.reviewed_fact_outbox(snapshot_id) VALUES($1)',[snapshotId]);
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'reviewed_facts.approved','place',$2,$3)`,[actor,row.place_id,JSON.stringify({snapshotId,payloadSha256:row.payload_sha256,authorizationId:authorization.id})]);
      await client.query('COMMIT');return this.status(row.place_id);
    }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}
  }
  async status(placeId:string){
    UuidSchema.parse(placeId);const client=await this.pool.connect();
    try{
      const place=await this.place(client,placeId);
      const row=(await client.query(`SELECT d.*,a.approved_at,o.attempts,o.last_error,o.receipt,o.delivered_at,
          EXISTS(SELECT 1 FROM rockdev.reviewed_fact_heads h WHERE h.place_id=s.place_id AND h.fact->>'operation'='upsert') active_facts
        FROM rockdev.reviewed_place_shares s JOIN rockdev.reviewed_fact_drafts d ON d.id=s.last_snapshot_id
        JOIN rockdev.reviewed_fact_approvals a ON a.snapshot_id=d.id JOIN rockdev.reviewed_fact_outbox o ON o.snapshot_id=d.id
        WHERE s.place_id=$1`,[placeId])).rows[0];
      return ReviewedPlaceStatusV1Schema.parse({schemaVersion:1,contract:'rockdev.reviewed-place-status.v1',placeId,shared:Boolean(row?.active_facts),
        reviewedAt:row?new Date(row.approved_at).toISOString():null,reviewedRevision:row?Number(row.place_revision):null,
        changedSinceReview:row?reviewedFactDigest(place)!==row.snapshot_sha256:false,
        delivery:!row?'UNSHARED':row.delivered_at?'DELIVERED':row.attempts?'RETRYING':'PENDING',lastError:row?.last_error??null,receipt:row?.receipt??null});
    }finally{client.release();}
  }
  async proof(raw:unknown){
    const q=RockdevReviewSealRequestV1Schema.parse(raw);
    const row=(await this.pool.query(`SELECT d.*,a.authorization_id,a.approving_user_id FROM rockdev.reviewed_fact_drafts d
      JOIN rockdev.reviewed_fact_approvals a ON a.snapshot_id=d.id WHERE a.authorization_id=$1 AND d.payload_sha256=$2 AND d.mutation_id=$3`,
      [q.authorizationId,q.payloadSha256,q.idempotencyKey])).rows[0];
    if(!row)fail('reviewed_snapshot_not_found',404);
    const payload=RockdevReviewedFactsV1Schema.parse(row.payload);
    if(reviewedFactDigest(payload)!==q.payloadSha256||reviewedFactDigest(row.source_snapshot)!==payload.sourceSha256)fail('review_snapshot_integrity_failed');
    const unsigned={...q,contract:'rockdev.review-seal.v1',sourceId:payload.sourceId,sourceDocumentId:payload.sourceDocumentId,
      sourceSha256:payload.sourceSha256,approvingUserId:row.approving_user_id,factCount:payload.facts.length,
      generatedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+60000).toISOString()};
    return RockdevReviewSealV1Schema.parse({...unsigned,evidenceSha256:reviewedFactDigest(unsigned)});
  }
  async deliverOne(){
    if(!this.boundary)return false;const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('rockdev.reviewed-facts.outbox')) AS locked")).rows[0].locked){await client.query('ROLLBACK');return false;}
      // Block a successor only behind the same place's undelivered predecessor;
      // an unavailable place must not stall every other publication.
      const row=(await client.query(`SELECT o.sequence,d.payload,d.payload_sha256,a.authorization_id FROM rockdev.reviewed_fact_outbox o
        JOIN rockdev.reviewed_fact_drafts d ON d.id=o.snapshot_id JOIN rockdev.reviewed_fact_approvals a ON a.snapshot_id=o.snapshot_id
        WHERE o.delivered_at IS NULL AND o.next_attempt_at<=clock_timestamp() AND NOT EXISTS(
          SELECT 1 FROM rockdev.reviewed_fact_outbox p JOIN rockdev.reviewed_fact_drafts pd ON pd.id=p.snapshot_id
          WHERE p.delivered_at IS NULL AND p.sequence<o.sequence AND pd.place_id=d.place_id)
        ORDER BY o.sequence LIMIT 1 FOR UPDATE OF o SKIP LOCKED`)).rows[0];
      if(!row){await client.query('COMMIT');return false;}
      try{
        const payload=RockdevReviewedFactsV1Schema.parse(row.payload),receipt=await this.boundary.deliver(row.authorization_id,payload);
        if(receipt.payloadSha256!==row.payload_sha256||receipt.idempotencyKey!==payload.idempotencyKey||
          reviewedFactDigest([...receipt.revisionIds].sort())!==reviewedFactDigest(payload.facts.map(f=>f.revisionId).sort()))throw new Error('reviewed_delivery_receipt_mismatch');
        await client.query('UPDATE rockdev.reviewed_fact_outbox SET delivered_at=clock_timestamp(),receipt=$2,last_error=NULL WHERE sequence=$1',[row.sequence,JSON.stringify(receipt)]);
      }catch(error){await client.query(`UPDATE rockdev.reviewed_fact_outbox SET attempts=attempts+1,last_error=$2,
        next_attempt_at=clock_timestamp()+make_interval(secs=>least(3600,10*power(2,least(attempts,8)))::int) WHERE sequence=$1`,
        [row.sequence,error instanceof Error?error.message.slice(0,240):'reviewed_delivery_failed']);}
      await client.query('COMMIT');return true;
    }catch(e){await client.query('ROLLBACK').catch(()=>undefined);throw e;}finally{client.release();}
  }
}
export function startReviewedFactsWorker(service:ReviewedFactsService,onError:(e:unknown)=>void){
  let pending:Promise<unknown>|undefined;const timer=setInterval(()=>{if(!pending)pending=service.deliverOne().catch(onError).finally(()=>{pending=undefined;});},5000);
  timer.unref();return async()=>{clearInterval(timer);await pending;};
}
