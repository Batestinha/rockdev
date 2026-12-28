import {geographyRequest,groupLeadPoints,type LeadPoint} from './lead-geography.js';
// Reading and contributing to leads. Reads never return busted, resolved, excluded or superseded leads unless each
// is asked for. Every write answers the same mutation the same way however often it arrives.
import type {PoolClient} from 'pg';
import {LEADS_CONTRACT,LeadConfirmationRequestSchema,LeadSearchedPageSchema,LeadSearchedQuerySchema,LeadDossierSchema,LeadFindingRequestSchema,LeadFindingWithdrawalRequestSchema,LeadMatchDecisionRequestSchema,LeadMergeRequestSchema,LeadResolutionRequestSchema,LeadSearchedRequestSchema,LeadSearchedWithdrawalRequestSchema,
  LeadMutationReceiptSchema,LeadPageSchema,LeadQuerySchema,LeadReportRequestSchema,LeadSplitRequestSchema,LeadAssessmentSchema,
  type DiscoveryCandidate,type LeadDossier,type LeadMutationReceipt,type LeadQuery,type LeadSummary} from '@topomare/rockdev-contracts';
import {ClimbingTransportError,type ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {DiscoveryOriginSchema} from '@topomare/rockexplorer/climbing/discovery-provenance';
import {placeCreationRecord} from '@topomare/rockexplorer/climbing/place-command';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {reviewOpportunity} from './opportunity-review.js';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryTransaction,discoveryUuid} from './discovery-support.js';
import {decideLeadMatch,leadFail,mergeLeads,reconcileEvidence,refreshLeads,splitLead} from './lead-reconciliation.js';

type Db=Pick<PoolClient,'query'>;
type Row=Record<string,unknown>;
const iso=(value:unknown)=>value instanceof Date?value.toISOString():value===null||value===undefined?null:new Date(String(value)).toISOString();
const SUMMARY=`l.id,l.revision,l.target,l.scope,l.area_type,l.state,l.resolution,l.place_id,ST_AsGeoJSON(l.location,7)::jsonb location,l.uncertainty_metres,
  l.sources,l.evidence_count,l.current_evidence_count,l.finding_count,l.last_finding,l.last_finding_at,l.discovery_count,l.excluded,l.exclusion_reasons,
  l.confidence,l.height_metres,l.area_square_metres,l.potential,l.accessibility,l.uncertainty,l.rank_default,l.nearest_place_metres,l.created_at,l.updated_at,l.legacy_object_id,
  l.searched_share,l.searched_square_metres,l.searched_patches,l.exploration_revision,
  (SELECT e.summary->>'label' FROM rockdev.lead_evidence e WHERE e.id=l.primary_evidence_id) label`;
const SHAPE=`(SELECT ST_AsGeoJSON(CASE WHEN ST_IsEmpty(simple) OR GeometryType(simple) NOT IN ('POLYGON','MULTIPOLYGON') THEN l.geometry ELSE simple END,7)::jsonb
  FROM ST_SimplifyPreserveTopology(l.geometry,0.00001) simple) geometry`;
function summary(row:Row):LeadSummary{
  return {id:row.id as string,revision:row.revision as number,target:row.target as LeadSummary['target'],scope:row.scope as LeadSummary['scope'],areaType:(row.area_type as string|null)??null,
    state:row.state as LeadSummary['state'],resolution:row.resolution as LeadSummary['resolution'],placeId:(row.place_id as string|null)??null,
    location:row.location as LeadSummary['location'],...(row.geometry?{geometry:row.geometry as NonNullable<LeadSummary['geometry']>}:{}),
    uncertaintyMetres:(row.uncertainty_metres as number|null)??null,label:(row.label as string|null)??null,sources:row.sources as string[],
    evidenceCount:row.evidence_count as number,currentEvidenceCount:row.current_evidence_count as number,findingCount:row.finding_count as number,
    lastFinding:(row.last_finding as LeadSummary['lastFinding'])??null,lastFindingAt:iso(row.last_finding_at),discoveryCount:row.discovery_count as number,
    searched:{share:(row.searched_share as number|null)??null,squareMetres:(row.searched_square_metres as number|null)??null,patches:row.searched_patches as number},
    explorationRevision:row.exploration_revision as number,
    excluded:row.excluded as boolean,exclusionReasons:row.exclusion_reasons as string[],
    confidence:(row.confidence as number|null)??null,heightMetres:(row.height_metres as number|null)??null,areaSquareMetres:(row.area_square_metres as number|null)??null,
    potential:(row.potential as number|null)??null,accessibility:(row.accessibility as number|null)??null,uncertainty:(row.uncertainty as number|null)??null,
    rank:(row.rank_default as number|null)??null,nearestPlaceMetres:(row.nearest_place_metres as number|null)??null,
    ...(row.distance_metres!==undefined&&row.distance_metres!==null?{distanceMetres:row.distance_metres as number}:{}),
    createdAt:iso(row.created_at)!,updatedAt:iso(row.updated_at)!,legacyObjectId:(row.legacy_object_id as string|null)??null};
}
/** Each order is a number that is larger for what comes first; unknown values sort last. */
const ORDER:Record<LeadQuery['sort'],string>={
  DEFAULT:'coalesce(l.rank_default,-1)',CONFIDENCE:'coalesce(l.confidence,-1)',HEIGHT:'coalesce(l.height_metres,-1)',AREA:'coalesce(l.area_square_metres,-1)',
  POTENTIAL:'coalesce(l.potential,-1)',ACCESSIBILITY:'coalesce(l.accessibility,-1)',UNCERTAINTY:'-coalesce(l.uncertainty,2)',
  NEWEST:'extract(epoch FROM l.created_at)',DISTANCE:'-ST_Distance(l.location::geography,ST_SetSRID(ST_MakePoint($NEAR),4326)::geography)',
};

async function once(c:Db,mutationId:string,operation:string,actor:string,request:unknown,work:()=>Promise<Omit<LeadMutationReceipt,'contract'|'operation'|'replayed'>>):Promise<LeadMutationReceipt>{
  await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',['lead-mutation:'+mutationId]);
  const sha=discoveryDigest({operation,request});
  const prior=(await c.query<{operation:string;request_sha256:string;actor_id:string;response:LeadMutationReceipt}>(
    'SELECT operation,request_sha256,actor_id,response FROM rockdev.lead_mutations WHERE mutation_id=$1',[mutationId])).rows[0];
  if(prior){
    if(prior.operation!==operation||prior.request_sha256!==sha||prior.actor_id!==actor)leadFail(409,'lead_mutation_reused','This mutation identifier was already used for a different request.');
    return LeadMutationReceiptSchema.parse({...prior.response,replayed:true});
  }
  const receipt=LeadMutationReceiptSchema.parse({contract:LEADS_CONTRACT,operation,replayed:false,...await work()});
  await c.query('INSERT INTO rockdev.lead_mutations(mutation_id,operation,request_sha256,actor_id,response) VALUES($1,$2,$3,$4,$5)',[mutationId,operation,sha,actor,JSON.stringify(receipt)]);
  return receipt;
}
const revisionOf=async(c:Db,id:string)=>(await c.query<{revision:number}>('SELECT revision FROM rockdev.leads WHERE id=$1',[id])).rows[0]!.revision;

/** What confirming a lead needs from outside: the owner of climbing places, and the opportunity a lead came from. */
export interface LeadConversion{owner:ClimbingClient;candidate:(candidateId:string)=>Promise<DiscoveryCandidate|null|undefined>}
export class LeadService{
  constructor(private readonly pool:DatabasePool,private readonly conversion?:LeadConversion){}
  private read<T>(work:(c:PoolClient)=>Promise<T>){return discoveryTransaction(this.pool,async c=>{await c.query("SET LOCAL statement_timeout='10s'");return work(c);});}

  private predicates(raw:unknown){
    const q=LeadQuerySchema.parse(raw),values:unknown[]=[],bind=(value:unknown)=>{values.push(value);return '$'+values.length;};
    const where:string[]=[];
    // A view across the antimeridian is two boxes.
    const box=(west:number,east:number)=>`l.location && ST_MakeEnvelope(${bind(west)},${bind(q.south)},${bind(east)},${bind(q.north)},4326)`;
    where.push(q.west<=q.east?box(q.west,q.east):`(${box(q.west,180)} OR ${box(-180,q.east)})`);
    where.push(`l.state=ANY(${bind(q.superseded?['ACTIVE','SUPERSEDED']:['ACTIVE'])}::text[])`);
    where.push(`l.resolution=ANY(${bind(['OPEN',...(q.busted?['BUSTED']:[]),...(q.resolved?['CONFIRMED','ALREADY_KNOWN','COMPLETED']:[])])}::text[])`);
    if(!q.excluded)where.push('NOT l.excluded');
    if(q.target)where.push(`l.target=${bind(q.target)}`);
    if(q.scope)where.push(`l.scope=${bind(q.scope)}`);
    if(q.sources)where.push(`l.sources && ${bind(q.sources)}::text[]`);
    if(q.areaTypes)where.push(`l.area_type=ANY(${bind(q.areaTypes)}::text[])`);
    // A filter on a value keeps out the leads where that value is unknown: they cannot be shown to pass it.
    if(q.minimumConfidence!==undefined)where.push(`l.confidence>=${bind(q.minimumConfidence)}`);
    if(q.minimumHeightMetres!==undefined)where.push(`l.height_metres>=${bind(q.minimumHeightMetres)}`);
    if(q.maximumHeightMetres!==undefined)where.push(`l.height_metres<=${bind(q.maximumHeightMetres)}`);
    if(q.minimumAreaSquareMetres!==undefined)where.push(`l.area_square_metres>=${bind(q.minimumAreaSquareMetres)}`);
    if(q.exploration==='unsearched')where.push('l.last_finding IS NULL AND l.searched_patches=0');
    if(q.exploration==='searched')where.push('(l.last_finding IS NOT NULL OR l.searched_patches>0)');
    if(q.evidence==='several')where.push('cardinality(l.sources)>1');
    else if(q.evidence!=='any')where.push(`EXISTS(SELECT 1 FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id
      WHERE k.lead_id=l.id AND k.currency='CURRENT' AND e.kind=${bind({detected:'DETECTION',imported:'IMPORT',reported:'REPORT'}[q.evidence])})`);
    return {q,where,values,bind};
  }

  /** The same filters as the marker read, before its viewport cap. Only an opened branch needs dossiers. */
  async geography(raw:unknown){
    const {family,branch,after,...filters}=geographyRequest.parse(raw);
    const {q,where,values,bind}=this.predicates(filters);
    if(q.cursor||q.excluded||q.superseded||(!branch&&after))return leadFail(400,'lead_geography_invalid','Choose an active branch.');
    const kind="CASE WHEN l.scope='AREA' THEN 'terrain' WHEN l.target='CLIFF' THEN 'cliff' ELSE 'boulder' END";
    if(family==='busted')where.push("l.resolution='BUSTED'");
    else where.push(`(${kind})=ANY(${bind(family.split(','))}::text[])`);
    const match=where.join(' AND ');
    const rows=await this.read(async c=>(await c.query<LeadPoint>(`SELECT l.id,ST_X(l.location) lng,ST_Y(l.location) lat,${kind} kind
      FROM rockdev.leads l WHERE ${match} ORDER BY l.id DESC LIMIT 100001`,values)).rows);
    if(rows.length>100000)return leadFail(422,'lead_geography_limit','Narrow the search to see geographic counts.');
    const {groups,ids,next}=await groupLeadPoints(rows,branch,after);
    if(!branch)return {groups};
    const leads=ids.length?await this.read(async c=>(await c.query<Row>(`SELECT ${SUMMARY} FROM rockdev.leads l
      WHERE ${match} AND l.id=ANY(${bind(ids)}::uuid[]) ORDER BY l.id DESC`,values)).rows.map(summary)):[];
    return {leads,next};
  }

  async query(raw:unknown){
    const {q,where,values,bind}=this.predicates(raw);
    const near=q.nearLongitude!==undefined?`${bind(q.nearLongitude)},${bind(q.nearLatitude)}`:null;
    const key=ORDER[q.sort].replace('$NEAR',near??'0,0');
    if(q.cursor){
      let after:[number,string];
      try{after=JSON.parse(Buffer.from(q.cursor,'base64url').toString('utf8')) as [number,string];if(typeof after[0]!=='number'||typeof after[1]!=='string')throw Error();}
      catch{return leadFail(400,'lead_cursor_invalid','This page marker is not valid.');}
      where.push(`(${key},l.id)<(${bind(after[0])}::float8,${bind(after[1])}::uuid)`);
    }
    return this.read(async c=>{
      const rows=(await c.query<Row>(`SELECT ${SUMMARY}${q.shapes?','+SHAPE:''},(${key})::float8 sort_key
        ${near?`,ST_Distance(l.location::geography,ST_SetSRID(ST_MakePoint(${near}),4326)::geography) distance_metres`:''}
        FROM rockdev.leads l WHERE ${where.join(' AND ')} ORDER BY ${key} DESC,l.id DESC LIMIT ${bind(q.limit+1)}`,values)).rows;
      const page=rows.slice(0,q.limit),last=page.at(-1);
      return LeadPageSchema.parse({contract:LEADS_CONTRACT,leads:page.map(summary),
        nextCursor:rows.length>q.limit&&last?Buffer.from(JSON.stringify([last.sort_key,last.id])).toString('base64url'):null});
    });
  }

  /** The lead an older link means: a lead, a discovery object or a discovery candidate. */
  async resolve(c:Db,id:string):Promise<string|undefined>{
    return (await c.query<{id:string}>(`SELECT rockdev.lead_current(x.id) id FROM (
      SELECT id FROM rockdev.leads WHERE id=$1
      UNION ALL SELECT k.lead_id FROM rockdev.lead_evidence e JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id WHERE e.id=$1 OR e.legacy_candidate_id=$1
      UNION ALL SELECT id FROM rockdev.leads WHERE legacy_object_id=$1) x LIMIT 1`,[id])).rows[0]?.id;
  }

  async dossier(requested:string):Promise<LeadDossier|undefined>{
    return this.read(async c=>{
      const id=await this.resolve(c,requested);
      if(!id)return undefined;
      const lead=(await c.query<Row>(`SELECT ${SUMMARY},${SHAPE},l.assessment_id FROM rockdev.leads l WHERE l.id=$1`,[id])).rows[0]!;
      const family=`(SELECT member_id FROM rockdev.lead_family(ARRAY[$1::uuid]))`;
      const assessment=(await c.query<{assessment:unknown}>('SELECT assessment FROM rockdev.lead_assessments WHERE id=$1',[lead.assessment_id])).rows[0]?.assessment;
      const history=(await c.query<Row>(`SELECT id,algorithm,created_at,CASE WHEN legacy_table IS NULL THEN jsonb_build_object('confidence',assessment#>'{existence,confidence}',
          'rank',assessment#>'{ranking,default}','unknown',assessment->'unknown') ELSE assessment-'contract' END summary
        FROM rockdev.lead_assessments WHERE lead_id IN ${family} ORDER BY created_at DESC,id DESC LIMIT 40`,[id])).rows;
      const evidence=(await c.query<Row>(`SELECT e.id,e.kind,e.source,e.detector,e.source_key,e.content_sha256,k.role,k.currency,e.target,e.scope,
          ST_AsGeoJSON(e.location,7)::jsonb location,e.uncertainty_metres,e.score,e.summary,e.binding,e.recorded_at,e.legacy_candidate_id
        FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id WHERE k.lead_id=$1
        ORDER BY (k.currency='CURRENT') DESC,e.recorded_at DESC,e.id LIMIT 200`,[id])).rows;
      const findings=(await c.query<Row>(`SELECT f.id,f.determination,f.method,f.actor_id,f.observed_at,f.recorded_at,f.detail,
          EXISTS(SELECT 1 FROM rockdev.lead_finding_withdrawals w WHERE w.finding_id=f.id) withdrawn
        FROM rockdev.lead_findings f WHERE f.lead_id IN ${family} ORDER BY f.observed_at DESC,f.recorded_at DESC,f.id LIMIT 200`,[id])).rows;
      const resolutions=(await c.query<Row>(`SELECT r.id,r.resolution,r.basis,r.place_id,r.place_kind,r.actor_id,r.recorded_at,r.detail,r.source_key
        FROM rockdev.lead_resolutions r WHERE r.lead_id IN ${family} ORDER BY r.recorded_at DESC,r.id DESC LIMIT 100`,[id])).rows;
      const retired=new Set(resolutions.filter(row=>row.basis==='MATCH_RETIRED').map(row=>row.source_key));
      const counted=resolutions.filter(row=>row.basis!=='MATCH_RETIRED'&&!(row.basis==='AUTOMATIC_CONTAINMENT'&&retired.has(row.source_key)));
      const discoveries=(await c.query<Row>(`SELECT DISTINCT ON(d.place_id) d.place_id,d.place_kind,d.recorded_at,d.source
        FROM rockdev.lead_discoveries d WHERE d.lead_id IN ${family} ORDER BY d.place_id,d.recorded_at LIMIT 500`,[id])).rows;
      const patches=(await c.query<Row>(`SELECT p.id,p.whole,ST_AsGeoJSON(p.geometry,7)::jsonb geometry,p.actor_id,p.searched_at,p.recorded_at,p.lead_revision,
          p.exploration_revision,p.note,EXISTS(SELECT 1 FROM rockdev.lead_searched_withdrawals w WHERE w.patch_id=p.id) withdrawn
        FROM rockdev.lead_searched_patches p WHERE p.lead_id IN ${family} ORDER BY p.recorded_at DESC,p.id LIMIT 400`,[id])).rows;
      const identity=(await c.query<Row>(`SELECT kind,related_lead_ids,evidence_ids,actor_id,recorded_at,detail FROM rockdev.lead_identity_events
        WHERE lead_id IN ${family} ORDER BY id LIMIT 200`,[id])).rows;
      const matches=(await c.query<Row>(`SELECT id,lead_id,other_lead_id,place_id,basis,distance_metres,overlap,state,decided_by,decided_at,created_at
        FROM rockdev.lead_matches WHERE lead_id IN ${family} OR other_lead_id IN ${family} ORDER BY (state='PENDING') DESC,created_at DESC,id LIMIT 100`,[id])).rows;
      const leads=(await c.query<Row>(`SELECT n.id,n.target,n.scope,n.resolution,n.confidence,ST_Distance(n.location::geography,l.location::geography) distance
        FROM rockdev.leads l JOIN rockdev.leads n ON n.id<>l.id AND n.state='ACTIVE' AND ST_DWithin(n.location::geography,l.location::geography,500)
        WHERE l.id=$1 ORDER BY distance,n.id LIMIT 12`,[id])).rows;
      const places=(await c.query<Row>(`SELECT k.id,k.kind,k.name,ST_Distance(k.location::geography,l.location::geography) distance
        FROM rockdev.leads l JOIN rockdev.lead_known_places k ON ST_DWithin(k.location::geography,l.location::geography,2000)
        WHERE l.id=$1 ORDER BY distance,k.id LIMIT 12`,[id])).rows;
      const note=(detail:unknown)=>{const text=(detail as {note?:unknown;observation?:{note?:unknown}}|null)?.note??(detail as {observation?:{note?:unknown}}|null)?.observation?.note;
        return typeof text==='string'&&text.length?text:null;};
      return LeadDossierSchema.parse({contract:LEADS_CONTRACT,lead:summary(lead),requestedId:requested===id?null:requested,
        assessment:assessment?LeadAssessmentSchema.parse(assessment):null,
        assessmentHistory:history.map(row=>({id:row.id,algorithm:row.algorithm,createdAt:iso(row.created_at),summary:row.summary??{}})),
        evidence:evidence.map(row=>({id:row.id,kind:row.kind,source:row.source,detector:row.detector??null,sourceKey:row.source_key??null,contentSha256:row.content_sha256,
          role:row.role,currency:row.currency,target:row.target,scope:row.scope,location:row.location,uncertaintyMetres:row.uncertainty_metres??null,score:row.score??null,
          summary:row.summary,binding:row.binding,recordedAt:iso(row.recorded_at),legacyCandidateId:row.legacy_candidate_id??null})),
        findings:findings.map(row=>({id:row.id,determination:row.determination,method:row.method,actor:row.actor_id,observedAt:iso(row.observed_at),recordedAt:iso(row.recorded_at),
          note:note(row.detail),withdrawn:row.withdrawn,detail:row.detail})),
        resolutions:resolutions.map(row=>({id:row.id,resolution:row.resolution,basis:row.basis,placeId:row.place_id??null,placeKind:row.place_kind??null,actor:row.actor_id??null,
          recordedAt:iso(row.recorded_at),inForce:row===counted[0],detail:row.detail})),
        discoveries:discoveries.map(row=>({placeId:row.place_id,placeKind:row.place_kind,recordedAt:iso(row.recorded_at),source:row.source})),
        exploration:exploration(lead,discoveries.length),
        searchedGround:patches.map(row=>({id:row.id,whole:row.whole,geometry:row.geometry??null,actor:row.actor_id,searchedAt:iso(row.searched_at),recordedAt:iso(row.recorded_at),
          leadRevision:row.lead_revision,explorationRevision:row.exploration_revision,note:row.note,withdrawn:row.withdrawn})),
        identity:identity.map(row=>({kind:row.kind,relatedLeadIds:row.related_lead_ids,evidenceIds:row.evidence_ids,actor:row.actor_id??null,recordedAt:iso(row.recorded_at),detail:row.detail})),
        matches:matches.map(matchOf),
        nearby:{leads:leads.map(row=>({id:row.id,target:row.target,scope:row.scope,resolution:row.resolution,distanceMetres:row.distance,confidence:row.confidence??null})),
          places:places.map(row=>({id:row.id,kind:row.kind,name:row.name??null,distanceMetres:row.distance}))}});
    });
  }

  async matches(state:'PENDING'|'SAME'|'DIFFERENT'|'OBSOLETE',limit=100){
    return this.read(async c=>({contract:LEADS_CONTRACT,matches:(await c.query<Row>(`SELECT id,lead_id,other_lead_id,place_id,basis,distance_metres,overlap,state,decided_by,decided_at,created_at
      FROM rockdev.lead_matches WHERE state=$1 ORDER BY created_at,id LIMIT $2`,[state,Math.min(500,Math.max(1,limit))])).rows.map(matchOf)}));
  }

  /** A person reports something seen or ground worth a look. It is reconciled like any other evidence. */
  async report(actor:string,raw:unknown){
    const request=LeadReportRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'report',actorId,request,async()=>{
      const result=await reconcileEvidence(c,{id:discoveryUuid('lead-report:'+request.mutationId),kind:'REPORT',source:'HUMAN_REPORT',detector:null,sourceKey:null,
        contentSha256:discoveryDigest({actor,request}),binding:{},target:request.target,scope:request.scope,geometry:request.geometry,
        uncertaintyMetres:request.uncertaintyMetres,score:null,summary:{certainty:request.certainty,...(request.note?{note:request.note}:{})},payload:null,
        actorId,recordedAt:request.observedAt??new Date().toISOString(),regionId:null});
      return {leadId:result.leadId,revision:await revisionOf(c,result.leadId),...(result.outcome==='CREATED'?{createdLeadId:result.leadId}:{}),matchIds:result.matchIds};
    }));
  }

  /** What someone found. Inconclusive, inaccessible and partial visits are history; nothing here closes a lead. */
  async recordFinding(actor:string,requested:string,raw:unknown){
    const request=LeadFindingRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'finding',actorId,{requested,request},async()=>{
      const id=await this.resolve(c,requested);
      if(!id)return leadFail(404,'lead_not_found','This lead does not exist.');
      const lead=(await c.query<{revision:number;state:string}>('SELECT revision,state FROM rockdev.leads WHERE id=$1 FOR UPDATE',[id])).rows[0]!;
      if(lead.state==='REMOVED')leadFail(409,'lead_removed','This lead was removed.');
      if(request.expectedRevision!==undefined&&request.expectedRevision!==lead.revision)
        leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
      const findingId=discoveryUuid('lead-finding:'+request.mutationId);
      await c.query(`INSERT INTO rockdev.lead_findings(id,lead_id,determination,method,actor_id,observed_at,geometry,detail,mutation_id)
        VALUES($1,$2,$3,$4,$5,$6,CASE WHEN $7::text IS NULL THEN NULL ELSE ST_SetSRID(ST_GeomFromGeoJSON($7),4326) END,$8,$9)`,
        [findingId,id,request.determination,request.method,actorId,request.observedAt??new Date().toISOString(),request.geometry?JSON.stringify(request.geometry):null,
          JSON.stringify({...(request.note?{note:request.note}:{}),...(request.correctTarget?{correctTarget:request.correctTarget}:{})}),request.mutationId]);
      await refreshLeads(c,[id]);
      return {leadId:id,revision:await revisionOf(c,id),findingId};
    }));
  }

  /** Only the person who recorded a finding takes it back. It stays in the history, marked withdrawn. */
  async withdrawFinding(actor:string,findingId:string,raw:unknown){
    const request=LeadFindingWithdrawalRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'finding.withdraw',actorId,{findingId,request},async()=>{
      const finding=(await c.query<{lead_id:string;actor_id:string}>('SELECT lead_id,actor_id FROM rockdev.lead_findings WHERE id=$1',[findingId])).rows[0];
      if(!finding)return leadFail(404,'lead_finding_not_found','This finding does not exist.');
      if(finding.actor_id!==actorId)leadFail(403,'lead_finding_not_yours','Only the person who recorded a finding can withdraw it.');
      await c.query('INSERT INTO rockdev.lead_finding_withdrawals(finding_id,reason,actor_id) VALUES($1,$2,$3) ON CONFLICT(finding_id) DO NOTHING',[findingId,request.reason,actorId]);
      const id=(await c.query<{id:string}>('SELECT rockdev.lead_current($1) id',[finding.lead_id])).rows[0]!.id;
      await refreshLeads(c,[id]);
      return {leadId:id,revision:await revisionOf(c,id),findingId};
    }));
  }

  /** Ground someone looked at, drawn or the whole area. Nothing else establishes searched ground: not a find, not a
   * GPS track, not a visit. Recording it closes nothing. */
  async recordSearched(actor:string,requested:string,raw:unknown){
    const request=LeadSearchedRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'searched',actorId,{requested,request},async()=>{
      const id=await this.resolve(c,requested);
      if(!id)return leadFail(404,'lead_not_found','This lead does not exist.');
      const lead=(await c.query<{revision:number;state:string;resolution:string;exploration_revision:number;shape:string}>(
        'SELECT revision,state,resolution,exploration_revision,GeometryType(geometry) shape FROM rockdev.leads WHERE id=$1 FOR UPDATE',[id])).rows[0]!;
      if(lead.state==='REMOVED')leadFail(409,'lead_removed','This lead was removed.');
      if(request.expectedRevision!==undefined&&request.expectedRevision!==lead.revision)
        leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
      if(lead.shape==='POINT')leadFail(409,'lead_has_no_area','Searched ground is recorded on a lead that has a boundary.');
      if(lead.resolution!=='OPEN')leadFail(409,'lead_not_open','This lead is closed. Open it again before recording searched ground.',{resolution:lead.resolution});
      if((await c.query('SELECT 1 FROM rockdev.lead_searched_patches WHERE id=$1',[request.patchId])).rowCount)
        leadFail(409,'lead_patch_exists','This patch was already recorded.');
      const drawn=request.geometry?JSON.stringify(request.geometry):null;
      if(drawn){
        const shape=(await c.query<{empty:boolean;touches:boolean}>(`WITH patch AS (SELECT ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($2),4326)),3) geometry)
          SELECT ST_IsEmpty(patch.geometry) empty,ST_Intersects(patch.geometry,l.geometry) touches FROM patch,rockdev.leads l WHERE l.id=$1`,[id,drawn])).rows[0]!;
        if(shape.empty)leadFail(400,'lead_patch_invalid','This patch encloses no ground.');
        if(!shape.touches)leadFail(409,'lead_patch_outside','This patch lies outside the lead.');
      }
      await c.query(`INSERT INTO rockdev.lead_searched_patches(id,lead_id,whole,geometry,actor_id,searched_at,lead_revision,exploration_revision,note,mutation_id)
        VALUES($1,$2,$3,CASE WHEN $4::text IS NULL THEN NULL ELSE ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($4),4326)),3)) END,$5,$6,$7,$8,$9,$10)`,
        [request.patchId,id,request.whole,drawn,actorId,request.searchedAt??new Date().toISOString(),lead.revision,lead.exploration_revision,request.note,request.mutationId]);
      await refreshLeads(c,[id]);
      return {leadId:id,revision:await revisionOf(c,id),patchId:request.patchId};
    }));
  }

  /** Only the person who recorded a patch takes it back. It stays in the history, marked withdrawn. */
  async withdrawSearched(actor:string,patchId:string,raw:unknown){
    const request=LeadSearchedWithdrawalRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'searched.withdraw',actorId,{patchId,request},async()=>{
      const patch=(await c.query<{lead_id:string;actor_id:string}>('SELECT lead_id,actor_id FROM rockdev.lead_searched_patches WHERE id=$1',[patchId])).rows[0];
      if(!patch)return leadFail(404,'lead_patch_not_found','This searched patch does not exist.');
      if(patch.actor_id!==actorId)leadFail(403,'lead_patch_not_yours','Only the person who recorded searched ground can withdraw it.');
      const id=(await c.query<{id:string}>('SELECT rockdev.lead_current($1) id',[patch.lead_id])).rows[0]!.id;
      await c.query('SELECT 1 FROM rockdev.leads WHERE id=$1 FOR UPDATE',[id]);
      await c.query('INSERT INTO rockdev.lead_searched_withdrawals(patch_id,reason,actor_id,mutation_id) VALUES($1,$2,$3,$4) ON CONFLICT(patch_id) DO NOTHING',
        [patchId,request.reason,actorId,request.mutationId]);
      await refreshLeads(c,[id]);
      return {leadId:id,revision:await revisionOf(c,id),patchId};
    }));
  }

  /** Completing an area, busting a lead and opening a completed area again. Each is a decision someone makes and
   * signs: a find never completes an area, and no climbing place is made for a bust. A bust is final. */
  async resolveLead(actor:string,requested:string,raw:unknown){
    const request=LeadResolutionRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'resolution',actorId,{requested,request},async()=>{
      const id=await this.resolve(c,requested);
      if(!id)return leadFail(404,'lead_not_found','This lead does not exist.');
      const lead=(await c.query<{revision:number;state:string;resolution:string;scope:string;exploration_revision:number}>(
        'SELECT revision,state,resolution,scope,exploration_revision FROM rockdev.leads WHERE id=$1 FOR UPDATE',[id])).rows[0]!;
      if(lead.state==='REMOVED')leadFail(409,'lead_removed','This lead was removed.');
      if(request.expectedRevision!==lead.revision)leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
      if(request.resolution==='OPEN'){
        if(lead.resolution==='BUSTED')leadFail(409,'lead_busted','A busted lead stays busted.');
        if(lead.resolution!=='COMPLETED')leadFail(409,'lead_not_completed','Only a completed area is opened again.',{resolution:lead.resolution});
      }else{
        if(lead.resolution!=='OPEN')leadFail(409,'lead_not_open','This lead is already closed.',{resolution:lead.resolution});
        if(request.resolution==='COMPLETED'&&lead.scope!=='AREA')leadFail(409,'lead_not_an_area','Only an area is completed. A single object is confirmed or busted.');
      }
      const inForce=(await c.query<{id:string}>(`SELECT r.id FROM rockdev.lead_resolutions r WHERE r.lead_id IN (SELECT member_id FROM rockdev.lead_family(ARRAY[$1::uuid]))
        AND r.basis<>'MATCH_RETIRED' ORDER BY r.recorded_at DESC,r.id DESC LIMIT 1`,[id])).rows[0]?.id??null;
      const resolutionId=discoveryUuid('lead-resolution:'+request.mutationId);
      await c.query(`INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,actor_id,mutation_id,supersedes,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [resolutionId,id,request.resolution,request.resolution==='OPEN'?'REOPENED':'EXPLICIT',actorId,request.mutationId,inForce,
          JSON.stringify({...(request.reason?{reason:request.reason}:{}),explorationRevision:lead.exploration_revision})]);
      await refreshLeads(c,[id]);
      return {leadId:id,revision:await revisionOf(c,id),resolutionId};
    }));
  }

  /** Ground recorded as searched on leads in view. Withdrawn patches are history and are not drawn. */
  async searchedGround(raw:unknown){
    const query=LeadSearchedQuerySchema.parse(raw);
    return this.read(async c=>{
      const rows=(await c.query<Row>(`SELECT p.id,p.lead_id,p.whole,p.searched_at,
          ST_AsGeoJSON(CASE WHEN p.whole THEN ST_SimplifyPreserveTopology(l.geometry,0.00001) ELSE p.geometry END,7)::jsonb geometry
        FROM rockdev.lead_searched_patches p JOIN rockdev.leads l ON l.id=p.lead_id
        WHERE l.state='ACTIVE' AND GeometryType(l.geometry)<>'POINT' AND l.geometry && ${query.west<=query.east?'ST_MakeEnvelope($1,$2,$3,$4,4326)':
          'ST_Collect(ST_MakeEnvelope($1,$2,180,$4,4326),ST_MakeEnvelope(-180,$2,$3,$4,4326))'}
          AND NOT EXISTS(SELECT 1 FROM rockdev.lead_searched_withdrawals w WHERE w.patch_id=p.id)
        ORDER BY p.recorded_at DESC,p.id LIMIT $5`,[query.west,query.south,query.east,query.north,query.limit+1])).rows;
      return LeadSearchedPageSchema.parse({contract:LEADS_CONTRACT,limited:rows.length>query.limit,
        patches:rows.slice(0,query.limit).map(row=>({id:row.id,leadId:row.lead_id,whole:row.whole,geometry:row.geometry,searchedAt:iso(row.searched_at)}))});
    });
  }

  /**
   * A person confirms a single object: a new climbing place at the lead's position, or the place the catalogue
   * already has. The owner of climbing places creates the place; nothing here writes a climbing record.
   * A lead that came from an opportunity is converted by the opportunity's own writer, so there is one writer for
   * that outcome while both screens exist. A lead people reported has no opportunity, and its receipt is written here.
   */
  async confirm(actor:string,credential:string,requested:string,raw:unknown):Promise<LeadMutationReceipt>{
    const request=LeadConfirmationRequestSchema.parse(raw),actorId='user:'+actor,conversion=this.conversion;
    if(!conversion)return leadFail(503,'climbing_unavailable','Climbing places cannot be reached right now.');
    const {owner}=conversion;
    const before=await discoveryTransaction(this.pool,async c=>{
      const id=await this.resolve(c,requested);
      if(!id)return leadFail(404,'lead_not_found','This lead does not exist.');
      const prior=(await c.query<{response:LeadMutationReceipt}>("SELECT response FROM rockdev.lead_mutations WHERE mutation_id=$1 AND operation='confirm'",[request.mutationId])).rows[0];
      const lead=(await c.query<{id:string;revision:number;state:string;resolution:string;target:'BOULDER'|'CLIFF';scope:string;legacy_object_id:string|null;
        location:{type:'Point';coordinates:[number,number]};uncertainty_metres:number|null;place_id:string|null}>(
        `SELECT id,revision,state,resolution,target,scope,legacy_object_id,ST_AsGeoJSON(location,7)::jsonb location,uncertainty_metres,place_id FROM rockdev.leads WHERE id=$1`,[id])).rows[0]!;
      const evidence=(await c.query<{id:string;legacy_candidate_id:string|null}>(`SELECT e.id,e.legacy_candidate_id FROM rockdev.lead_evidence e
        JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id WHERE k.lead_id=$1 AND k.currency='CURRENT'`,[id])).rows;
      const effective=lead.legacy_object_id?(await c.query<{id:string}>('SELECT id FROM rockdev.discovery_effective_candidate_read(ARRAY[$1::uuid])',[lead.legacy_object_id])).rows[0]?.id??null:null;
      // What the opportunity's writer already holds for this object: an attempt whose answer was lost is taken up
      // where it stopped, with the evidence it was started with.
      const consumed=lead.legacy_object_id?(await c.query<{request_id:string;outcome:string;place_id:string|null}>(
        'SELECT request_id,outcome,place_id FROM rockdev.opportunity_consumptions WHERE object_id=$1',[lead.legacy_object_id])).rows[0]:undefined;
      const intent=lead.legacy_object_id?(await c.query<{request_id:string;evidence:DiscoveryCandidate}>(
        'SELECT request_id,evidence FROM rockdev.opportunity_conversion_intents WHERE object_id=$1',[lead.legacy_object_id])).rows[0]:undefined;
      return {lead,evidence,effective,consumed,intent,replay:Boolean(prior)};
    });
    const {lead}=before,id=lead.id;
    if(!before.replay){
      if(lead.state!=='ACTIVE')leadFail(409,'lead_removed','This lead is no longer in use.');
      if(lead.revision!==request.expectedRevision)leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
      if(lead.resolution!=='OPEN')leadFail(409,'lead_not_open','This lead is already closed.',{resolution:lead.resolution});
      if(lead.scope!=='OBJECT')leadFail(409,'lead_not_an_object','An area stays open: add the places found inside it.');
      const known=new Set(before.evidence.map(row=>row.id));
      if(request.evidenceIds.some(evidenceId=>!known.has(evidenceId)))leadFail(409,'lead_evidence_not_in_use','Some of the chosen evidence is not in use for this lead.');
    }
    const evidenceIds=request.evidenceIds.length?request.evidenceIds:before.evidence.map(row=>row.id);
    const carried={evidenceIds,location:lead.location,uncertaintyMetres:lead.uncertainty_metres,...(request.note?{note:request.note}:{})};
    const place=request.place;
    try{
      if(place.mode==='LINK'){
        const known=await owner.editorRecord(credential,place.placeId);
        if(known.kind!==lead.target||known.stage==='ARCHIVED')leadFail(409,'lead_place_mismatch',`Choose a ${lead.target==='CLIFF'?'cliff':'boulder'} that is still in the catalogue.`);
        return await discoveryTransaction(this.pool,c=>once(c,request.mutationId,'confirm',actorId,{id,request},async()=>{
          await this.close(c,id,request.expectedRevision,'ALREADY_KNOWN','LINK',known.id,lead.target,actorId,request.mutationId,{...carried,linkedBy:'PERSON'});
          return {leadId:id,revision:await revisionOf(c,id),placeId:known.id,placeCreated:false};
        }));
      }
      if(lead.legacy_object_id){
        let placeId=before.consumed?.request_id===request.mutationId&&before.consumed.outcome==='SUCCEEDED'?before.consumed.place_id:null;
        if(!placeId){
          const candidate=before.intent?.request_id===request.mutationId?before.intent.evidence:before.effective?await conversion.candidate(before.effective):null;
          if(!candidate)return leadFail(409,'lead_evidence_unavailable','The evidence behind this lead is not available. It cannot be confirmed from here.');
          const created=await reviewOpportunity(this.pool,owner,credential,actor,candidate,{requestId:request.mutationId,
            expectedObservationRevision:candidate.observationRevision,name:place.name,lifecycle:'DEVELOPMENT_STARTED',...(place.parentId?{parentId:place.parentId}:{})});
          if(!('place' in created))return leadFail(409,'lead_not_open','This lead is already closed.');
          placeId=created.place.placeId;
        }
        const made=placeId;
        return await discoveryTransaction(this.pool,c=>once(c,request.mutationId,'confirm',actorId,{id,request},async()=>{
          // The opportunity's receipt is brought across now, so the lead reads as confirmed in the same answer.
          await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:lead-projection',0))");
          const leads=(await c.query<{leads:string[]}>('SELECT rockdev.lead_project($1::uuid[]) leads',[[lead.legacy_object_id]])).rows[0]!.leads;
          await refreshLeads(c,leads);
          return {leadId:id,revision:await revisionOf(c,id),placeId:made,placeCreated:true};
        }));
      }
      const placeId=discoveryUuid('lead-place:'+id);
      let record:ClimbingRecord;
      if(lead.target==='CLIFF'){
        if(!place.parentId)return leadFail(400,'cliff_sector_required','A cliff is created inside a sector. Choose the sector.');
        const parent=await owner.editorRecord(credential,place.parentId);
        if(parent.kind!=='SECTOR'||parent.stage==='ARCHIVED')return leadFail(400,'cliff_sector_required','A cliff is created inside a sector. Choose the sector.');
        record=ropedCreationRecord(placeId,'CLIFF',parent.id,place.name);
        record.spatial={point:lead.location,footprint:null,precision:'APPROXIMATE',horizontalUncertaintyMetres:null,evidenceIds:[]};
      }else record=placeCreationRecord({operation:'CREATE_PLACE',id:placeId,kind:'BOULDER',name:place.name,description:'',parentId:null,expectedParentRevision:null,
        position:lead.location,horizontalUncertaintyMetres:null,method:'MANUAL',observedAt:null,radiusMetres:null});
      // The place's identity comes from the lead, so a second attempt after a lost answer finds what the first one made.
      const existing=await owner.editorRecord(credential,placeId).catch(error=>{if(error instanceof ClimbingTransportError&&error.status===404)return null;throw error;});
      if(!existing)await owner.batch(credential,{mutationId:request.mutationId,reason:`Confirm reported ${lead.target.toLowerCase()} lead ${id}`,commands:[{operation:'CREATE',record}]});
      const receipt=await discoveryTransaction(this.pool,c=>once(c,request.mutationId,'confirm',actorId,{id,request},async()=>{
        const resolutionId=await this.close(c,id,request.expectedRevision,'CONFIRMED','CONVERSION',placeId,lead.target,actorId,request.mutationId,{...carried,name:place.name});
        const origin=DiscoveryOriginSchema.parse({leadId:id,leadKind:'OPPORTUNITY',scope:'DIRECT',target:lead.target,outcome:'SUCCEEDED',sourceOwner:'ROCKDEV',
          consumedAt:new Date().toISOString(),pipeline:'HUMAN_REPORT',title:'Lead reported by a person'});
        await c.query(`INSERT INTO rockdev.lead_discoveries(lead_id,place_id,place_kind,origin,source) VALUES($1,$2,$3,$4,'lead_confirmation') ON CONFLICT DO NOTHING`,
          [id,placeId,lead.target,JSON.stringify({...origin,resolutionId,...carried})]);
        await c.query('INSERT INTO rockdev.lead_origin_outbox(lead_id,place_id,origin) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[id,placeId,JSON.stringify(origin)]);
        await refreshLeads(c,[id]);
        return {leadId:id,revision:await revisionOf(c,id),placeId,placeCreated:true,resolutionId};
      }));
      // Best effort now; what is not delivered here goes with the next round of the outbox.
      await discoveryTransaction(this.pool,c=>deliverLeadOrigins(c,owner)).catch(()=>undefined);
      return receipt;
    }catch(error){
      if(error instanceof ClimbingTransportError)return leadFail(error.status>=400&&error.status<600?error.status:502,error.code,error.detail??'The climbing catalogue did not accept this.',
        error.reason?{reason:error.reason}:{});
      throw error;
    }
  }
  /** One closing receipt on a lead, written under its lock after checking that it is still open. */
  private async close(c:Db,id:string,expectedRevision:number,resolution:'CONFIRMED'|'ALREADY_KNOWN',basis:'CONVERSION'|'LINK',placeId:string,placeKind:string,
    actorId:string,mutationId:string,detail:Record<string,unknown>){
    const lead=(await c.query<{revision:number;state:string;resolution:string}>('SELECT revision,state,resolution FROM rockdev.leads WHERE id=$1 FOR UPDATE',[id])).rows[0]!;
    if(lead.state!=='ACTIVE')leadFail(409,'lead_removed','This lead is no longer in use.');
    if(lead.resolution!=='OPEN')leadFail(409,'lead_not_open','This lead is already closed.',{resolution:lead.resolution});
    if(lead.revision!==expectedRevision)leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
    const inForce=(await c.query<{id:string}>(`SELECT r.id FROM rockdev.lead_resolutions r WHERE r.lead_id IN (SELECT member_id FROM rockdev.lead_family(ARRAY[$1::uuid]))
      AND r.basis<>'MATCH_RETIRED' ORDER BY r.recorded_at DESC,r.id DESC LIMIT 1`,[id])).rows[0]?.id??null;
    const resolutionId=discoveryUuid('lead-resolution:'+mutationId);
    await c.query(`INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,place_id,place_kind,actor_id,mutation_id,supersedes,detail) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [resolutionId,id,resolution,basis,placeId,placeKind,actorId,mutationId,inForce,JSON.stringify(detail)]);
    await refreshLeads(c,[id]);
    return resolutionId;
  }

  async merge(actor:string,id:string,raw:unknown){
    const request=LeadMergeRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'merge',actorId,{id,request},()=>
      mergeLeads(c,id,request.expectedRevision,request.others,actorId,request.mutationId,request.reason)));
  }
  async split(actor:string,id:string,raw:unknown){
    const request=LeadSplitRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'split',actorId,{id,request},()=>
      splitLead(c,id,request.expectedRevision,request.evidenceIds,actorId,request.mutationId,request.reason)));
  }
  async decideMatch(actor:string,matchId:string,raw:unknown){
    const request=LeadMatchDecisionRequestSchema.parse(raw),actorId='user:'+actor;
    return discoveryTransaction(this.pool,c=>once(c,request.mutationId,'match.decide',actorId,{matchId,request},async()=>
      ({...await decideLeadMatch(c,matchId,request.decision,actorId,request.mutationId,request.reason),matchIds:[matchId]})));
  }
}
/** Hand each confirmed lead's origin to its place. Delivery is repeated until the owner has it. */
export async function deliverLeadOrigins(c:Db,owner:ClimbingClient){
  const pending=(await c.query<{lead_id:string;place_id:string;origin:unknown}>('SELECT lead_id,place_id,origin FROM rockdev.lead_origin_outbox WHERE delivered_at IS NULL ORDER BY recorded_at LIMIT 25')).rows;
  for(const row of pending){
    await owner.attachDiscoveryOrigins({placeId:row.place_id,origins:[row.origin]});
    await c.query('UPDATE rockdev.lead_origin_outbox SET delivered_at=clock_timestamp() WHERE lead_id=$1 AND place_id=$2 AND delivered_at IS NULL',[row.lead_id,row.place_id]);
  }
}
/** Data coverage and detector processing coverage belong to the datasets and the detectors. Until they are measured
 * for a lead's shape they are stated as unknown; they are never guessed from the lead having been detected. */
function exploration(lead:Row,discoveries:number){
  const unknown={share:null,status:'UNKNOWN' as const,basis:null},area=(lead.geometry as {type?:string}|null)?.type!=='Point';
  const share=(lead.searched_share as number|null)??null;
  return {revision:lead.exploration_revision as number,dataCoverage:unknown,processingCoverage:unknown,
    searched:{share:area?share:null,status:!area?'NOT_APPLICABLE' as const:share===null?'UNKNOWN' as const:'MEASURED' as const,
      basis:area&&share!==null?'Ground recorded as searched by people':null,
      squareMetres:(lead.searched_square_metres as number|null)??null,patches:lead.searched_patches as number},
    discoveries};
}
function matchOf(row:Row){
  return {id:row.id,leadId:row.lead_id,otherLeadId:row.other_lead_id??null,placeId:row.place_id??null,basis:row.basis,distanceMetres:row.distance_metres??null,
    overlap:row.overlap??null,state:row.state,decidedBy:row.decided_by??null,decidedAt:iso(row.decided_at),createdAt:iso(row.created_at)};
}
