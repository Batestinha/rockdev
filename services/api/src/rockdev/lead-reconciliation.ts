// Reconciliation decides which lead a piece of evidence supports. Order of proof:
//  1. the identity the source itself gives the thing (an OSM element, a grid position), across editions;
//  2. geography: the same target and scope, close enough given both uncertainties, and not something the same
//     source already tells apart;
//  3. otherwise a new lead. Anything in between is kept as a match for a person to decide.
// A dismissed lead absorbs evidence for the same thing: a rescan or a re-import never brings it back as new.
// A climbing place nearby never decides identity; it is offered as a question.
import type {PoolClient} from 'pg';
import {LeadEvidenceInputSchema,assessLead,learningProbability,type LeadAssessmentEvidence,type LeadEvidenceInput,type LearningModel} from '@topomare/rockdev-contracts';
import {discoveryDigest,discoveryUuid} from './discovery-support.js';
import {activeLearningModels} from './learning-models.js';

export class LeadError extends Error{
  constructor(readonly status:number,readonly code:string,message:string,readonly detail:Record<string,unknown>={}){super(message);this.name='LeadError';}
}
export const leadFail=(status:number,code:string,message:string,detail:Record<string,unknown>={}):never=>{throw new LeadError(status,code,message,detail);};
type Db=Pick<PoolClient,'query'>;
export type Reconciled={outcome:'CREATED'|'ATTACHED'|'REPLAYED'|'SUPPRESSED';leadId:string;evidenceId:string;matchIds:string[]};

/** Metres within which two object positions may be the same thing: both uncertainties, an unknown one counting as
 * ten metres, never under five and never over a hundred. */
export const objectTolerance=(a:number|null,b:number|null)=>Math.min(100,Math.max(5,(a??10)+(b??10)));
/** The edition a source's evidence belongs to. Two things one edition lists separately are separate things. */
const lineage=(source:string,binding:Record<string,unknown>)=>`${source}|${String(binding.edition??binding.importSnapshotId??binding.jobId??'')}`;
const lock=(c:Db,key:string)=>c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[key]);

/** Bring the given leads' sortable summaries in line with a fresh assessment. Call after anything changed them. */
export async function assessLeads(c:Db,leadIds:readonly string[]):Promise<number>{
  if(!leadIds.length)return 0;
  const rows=(await c.query<{id:string;target:'BOULDER'|'CLIFF';scope:'OBJECT'|'AREA';area_type:string|null;detector_score:number|null;excluded:boolean;
    exclusion_reasons:string[];uncertainty_metres:number|null;nearest_place_metres:number|null;primary_evidence_id:string|null;basis_sha256:string|null;
    evidence:(LeadAssessmentEvidence&{id:string;region:string|null})[];findings:{determination:string;method:string;observedAt:string}[];geology:{name:string|null;suitability:string|null}[]}>(`
    SELECT l.id,l.target,l.scope,l.area_type,l.detector_score,l.excluded,l.exclusion_reasons,l.uncertainty_metres,l.nearest_place_metres,l.primary_evidence_id,l.basis_sha256,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'kind',e.kind,'source',e.source,'detector',e.detector,'currency',k.currency,'score',e.score,
          'target',e.target,'role',k.role,'summary',e.summary,'qualified',e.legacy_candidate_id IS NOT NULL,'region',e.binding->>'regionId') ORDER BY e.id),'[]'::jsonb)
        FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id WHERE k.lead_id=l.id) evidence,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('determination',f.determination,'method',f.method,'observedAt',f.observed_at)
          ORDER BY f.observed_at DESC,f.recorded_at DESC,f.id DESC),'[]'::jsonb)
        FROM rockdev.lead_family(ARRAY[l.id]) m JOIN rockdev.lead_findings f ON f.lead_id=m.member_id
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_finding_withdrawals w WHERE w.finding_id=f.id)) findings,
      (SELECT coalesce(jsonb_agg(jsonb_build_object('name',x.name,'suitability',x.suitability) ORDER BY x.id),'[]'::jsonb)
        FROM rockdev.detection_context x JOIN rockdev.detection_plans p ON p.id=x.plan_id
        WHERE x.kind='GEOLOGY_UNIT' AND p.state IN ('ACTIVE','PAUSED') AND ST_Intersects(x.geometry,l.location)) geology
    FROM rockdev.leads l WHERE l.id=ANY($1::uuid[]) AND l.assessment_stale ORDER BY l.id FOR UPDATE OF l`,[leadIds])).rows;
  if(!rows.length)return 0;
  const knownPlaces=Boolean((await c.query('SELECT 1 FROM rockdev.lead_known_places LIMIT 1')).rowCount);
  // A regional model in use reads its own detector's scores, on the datasets and classes it is qualified for and nowhere else.
  const models=rows.some(row=>row.evidence.some(item=>item.region&&item.kind==='DETECTION'&&!item.qualified))?await activeLearningModels(c):new Map<string,{sha256:string;model:LearningModel}>();
  const written=rows.map(row=>{
    const applied=new Set<string>();
    const evidence=row.evidence.map(({region,...item})=>{
      const entry=region&&item.kind==='DETECTION'&&!item.qualified&&item.detector?models.get(`${region}|${item.detector}`):undefined;
      if(!entry||!entry.model.datasetSources.includes(item.source)||!entry.model.classes[item.target])return {...item,primary:item.id===row.primary_evidence_id};
      const metrics=(item.summary.metrics&&typeof item.summary.metrics==='object'?item.summary.metrics:{}) as Record<string,unknown>,value=(name:string)=>typeof metrics[name]==='number'?metrics[name] as number:null;
      const probability=learningProbability(entry.model,{class:item.target,detected:true,score:item.score,heightMetres:value('heightMetres'),slopeDegrees:value('faceSlopeDegrees'),areaSquareMetres:value('areaSquareMetres')})!;
      applied.add(entry.sha256);
      return {...item,primary:item.id===row.primary_evidence_id,score:probability,calibration:{modelSha256:entry.sha256,proposed:probability>=entry.model.classes[item.target]!.threshold}};
    });
    const assessment=assessLead({target:row.target,scope:row.scope,areaType:row.area_type,detectorScore:row.detector_score,excluded:row.excluded,
      exclusionReasons:row.exclusion_reasons,uncertaintyMetres:row.uncertainty_metres,nearestPlaceMetres:row.nearest_place_metres,knownPlaces,
      evidence,findings:row.findings,...(row.geology.length?{geologyContext:row.geology}:{})});
    // Context a lead lies in is part of what an assessment was made from, beside its evidence.
    const beside=[...(row.geology.length?[discoveryDigest(row.geology)]:[]),...[...applied].sort()],basis=row.basis_sha256&&beside.length?row.basis_sha256+':'+beside.join(':'):row.basis_sha256;
    return {id:discoveryUuid(`lead-assessment:${row.id}:${assessment.algorithm}:${basis??discoveryDigest(assessment)}`),lead_id:row.id,
      algorithm:assessment.algorithm,assessment,basis_sha256:row.basis_sha256,confidence:assessment.existence.confidence,
      height_metres:assessment.dimensions.heightMetres.value,area_square_metres:assessment.dimensions.areaSquareMetres.value,
      potential:assessment.ranking.potential,accessibility:assessment.accessibility.value,uncertainty:assessment.evidence.uncertainty,rank_default:assessment.ranking.default};
  });
  await c.query(`WITH input AS MATERIALIZED (
      SELECT * FROM jsonb_to_recordset($1::jsonb) x(id uuid,lead_id uuid,algorithm text,assessment jsonb,basis_sha256 text,confidence float8,height_metres float8,
        area_square_metres float8,potential float8,accessibility float8,uncertainty float8,rank_default float8)
    ), kept AS (
      INSERT INTO rockdev.lead_assessments(id,lead_id,algorithm,assessment,basis_sha256)
      SELECT id,lead_id,algorithm,assessment,basis_sha256 FROM input ON CONFLICT(id) DO NOTHING
    ) UPDATE rockdev.leads l SET confidence=i.confidence,height_metres=i.height_metres,area_square_metres=i.area_square_metres,potential=i.potential,
        accessibility=i.accessibility,uncertainty=i.uncertainty,rank_default=i.rank_default,assessment_id=i.id,assessment_stale=false
      FROM input i WHERE l.id=i.lead_id`,[JSON.stringify(written)]);
  return written.length;
}

/** Derive the leads again from what is linked to them, then assess what changed. */
export async function refreshLeads(c:Db,leadIds:readonly string[]){
  if(!leadIds.length)return;
  await c.query('SELECT rockdev.lead_refresh($1::uuid[])',[leadIds]);
  await c.query('SELECT rockdev.lead_refresh_exploration($1::uuid[])',[leadIds]);
  await assessLeads(c,leadIds);
}

type Nearby={id:string;resolution:string;state:string;distance:number;overlap:number|null;union_share:number|null;uncertainty_metres:number|null;lineages:string[]|null;last_finding:string|null};
const dismissed=(lead:{resolution:string;state:string})=>lead.resolution==='BUSTED'||lead.state==='REMOVED';

export async function reconcileEvidence(c:Db,raw:unknown):Promise<Reconciled>{
  const input:LeadEvidenceInput=LeadEvidenceInputSchema.parse(raw),shape=JSON.stringify(input.geometry);
  const point=(await c.query<{point:string;valid:boolean}>(`SELECT ST_AsGeoJSON(ST_PointOnSurface(g)) point,ST_IsValid(g) valid
    FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) x`,[shape])).rows[0]!;
  if(!point.valid)leadFail(400,'lead_geometry_invalid','The geometry crosses itself or is otherwise not valid.');
  const [longitude,latitude]=(JSON.parse(point.point) as {coordinates:[number,number]}).coordinates;
  // One reconciliation at a time for a source identity and for a patch of ground.
  if(input.sourceKey)await lock(c,'lead-source:'+input.sourceKey);
  await lock(c,`lead-ground:${Math.floor(longitude*50)}:${Math.floor(latitude*50)}`);
  const prior=(await c.query<{content_sha256:string;lead_id:string}>(`SELECT e.content_sha256,rockdev.lead_current(k.lead_id) lead_id
    FROM rockdev.lead_evidence e JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id WHERE e.id=$1`,[input.id])).rows[0];
  if(prior){
    if(prior.content_sha256!==input.contentSha256)leadFail(409,'lead_evidence_reused','This evidence identifier already holds different content.');
    return {outcome:'REPLAYED',leadId:prior.lead_id,evidenceId:input.id,matchIds:[]};
  }
  const insertEvidence=()=>c.query(`INSERT INTO rockdev.lead_evidence(id,kind,source,detector,source_key,content_sha256,binding,target,scope,location,geometry,
      uncertainty_metres,score,summary,payload,actor_id,recorded_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,ST_SetSRID(ST_GeomFromGeoJSON($10),4326),ST_SetSRID(ST_GeomFromGeoJSON($11),4326),$12,$13,$14,$15,$16,$17)`,
    [input.id,input.kind,input.source,input.detector,input.sourceKey,input.contentSha256,JSON.stringify(input.binding),input.target,input.scope,point.point,shape,
      input.uncertaintyMetres,input.score,JSON.stringify(input.summary),input.payload?JSON.stringify(input.payload):null,input.actorId,input.recordedAt]);
  const attach=async(lead:{id:string;resolution:string;state:string},reason:string):Promise<Reconciled>=>{
    await insertEvidence();
    await c.query(`INSERT INTO rockdev.lead_evidence_links(evidence_id,lead_id,currency,origin) VALUES($1,$2,$3,$4)`,
      [input.id,lead.id,lead.state==='REMOVED'?'REMOVED':'CURRENT',input.kind==='REPORT'?'REPORT':'RECONCILED']);
    await c.query(`INSERT INTO rockdev.lead_identity_events(kind,lead_id,evidence_ids,actor_id,detail) VALUES('EVIDENCE_ATTACHED',$1,$2,$3,$4)`,
      [lead.id,[input.id],input.actorId??'service:lead-reconciliation',JSON.stringify({reason,source:input.source})]);
    await refreshLeads(c,[lead.id]);
    return {outcome:dismissed(lead)?'SUPPRESSED':'ATTACHED',leadId:lead.id,evidenceId:input.id,matchIds:[]};
  };
  // 1. The source's own identity for the thing, whatever edition it came in.
  if(input.sourceKey){
    const same=(await c.query<{id:string;resolution:string;state:string}>(`SELECT l.id,l.resolution,l.state FROM rockdev.lead_evidence e
      JOIN rockdev.lead_evidence_links k ON k.evidence_id=e.id JOIN rockdev.leads l ON l.id=rockdev.lead_current(k.lead_id)
      WHERE e.source_key=$1 ORDER BY e.recorded_at DESC,e.id DESC LIMIT 1`,[input.sourceKey])).rows[0];
    if(same)return attach(same,'SOURCE_KEY');
  }
  // 2. Geography, among leads of the same target and scope.
  const nearby=(await c.query<Nearby>(input.scope==='OBJECT'?`
    WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) shape,ST_SetSRID(ST_GeomFromGeoJSON($2),4326) point)
    SELECT l.id,l.resolution,l.state,l.uncertainty_metres,l.last_finding,ST_Distance(l.location::geography,g.point::geography) distance,
      CASE WHEN GeometryType(l.geometry)<>'POINT' AND GeometryType(g.shape)<>'POINT' AND ST_Intersects(l.geometry,g.shape)
        THEN ST_Area(ST_Intersection(l.geometry,g.shape)::geography)/nullif(least(ST_Area(l.geometry::geography),ST_Area(g.shape::geography)),0) END overlap,
      NULL::float8 union_share,
      (SELECT array_agg(DISTINCT e.source||'|'||coalesce(e.binding->>'edition',e.binding->>'importSnapshotId',e.binding->>'jobId',''))
        FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id WHERE k.lead_id=l.id AND k.currency='CURRENT') lineages
    FROM rockdev.leads l,g WHERE l.target=$3 AND l.scope='OBJECT' AND l.state<>'MERGED'
      AND ST_DWithin(l.location::geography,g.point::geography,100)
    ORDER BY distance,l.id LIMIT 33`:`
    WITH g AS (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) shape,ST_SetSRID(ST_GeomFromGeoJSON($2),4326) point)
    SELECT l.id,l.resolution,l.state,l.uncertainty_metres,l.last_finding,ST_Distance(l.location::geography,g.point::geography) distance,
      ST_Area(ST_Intersection(l.geometry,g.shape)::geography)/nullif(least(ST_Area(l.geometry::geography),ST_Area(g.shape::geography)),0) overlap,
      ST_Area(ST_Intersection(l.geometry,g.shape)::geography)/nullif(ST_Area(ST_Union(l.geometry,g.shape)::geography),0) union_share,
      (SELECT array_agg(DISTINCT e.source||'|'||coalesce(e.binding->>'edition',e.binding->>'importSnapshotId',e.binding->>'jobId',''))
        FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id WHERE k.lead_id=l.id AND k.currency='CURRENT') lineages
    FROM rockdev.leads l,g WHERE l.target=$3 AND l.scope='AREA' AND l.state<>'MERGED' AND GeometryType(l.geometry)<>'POINT'
      AND l.geometry && g.shape AND ST_Intersects(l.geometry,g.shape)
    ORDER BY overlap DESC NULLS LAST,l.id LIMIT 33`,[shape,point.point,input.target])).rows;
  if(nearby.length>32)leadFail(409,'lead_reconciliation_too_dense','Too many leads overlap this evidence to reconcile it automatically.');
  const own=lineage(input.source,input.binding);
  const strong:Nearby[]=[],possible:Nearby[]=[];
  for(const lead of nearby){
    // What this very edition of the source lists separately stays separate.
    if(input.kind!=='REPORT'&&lead.lineages?.includes(own))continue;
    if(input.scope==='OBJECT'){
      const tolerance=objectTolerance(lead.uncertainty_metres,input.uncertaintyMetres);
      if(lead.distance<=tolerance/2||(lead.overlap??0)>=0.5)strong.push(lead);
      else if(lead.distance<=tolerance||(lead.overlap??0)>0)possible.push(lead);
    }else if((lead.overlap??0)>=0.8&&(lead.union_share??0)>=0.5)strong.push(lead);
    else if((lead.overlap??0)>=0.2)possible.push(lead);
  }
  const open=strong.filter(lead=>!dismissed(lead)),closed=strong.filter(dismissed);
  if(!open.length&&closed.length===1&&!possible.length)return attach(closed[0]!,'DISMISSED_SAME_GROUND');
  if(open.length===1&&!closed.length&&!possible.length)return attach(open[0]!,input.scope==='OBJECT'?'PROXIMITY':'OVERLAP');
  // 3. A new lead. Whatever it might be the same as is kept for a person to decide.
  const leadId=discoveryUuid('lead:'+input.id);
  await c.query(`INSERT INTO rockdev.leads(id,target,scope,geometry,location,uncertainty_metres,region_id,state)
    VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4),4326),ST_SetSRID(ST_GeomFromGeoJSON($5),4326),$6,$7,'ACTIVE')`,
    [leadId,input.target,input.scope,shape,point.point,input.uncertaintyMetres,input.regionId]);
  await insertEvidence();
  await c.query(`INSERT INTO rockdev.lead_evidence_links(evidence_id,lead_id,currency,origin) VALUES($1,$2,'CURRENT',$3)`,[input.id,leadId,input.kind==='REPORT'?'REPORT':'RECONCILED']);
  await c.query(`INSERT INTO rockdev.lead_identity_events(kind,lead_id,evidence_ids,actor_id,detail) VALUES('CREATED',$1,$2,$3,$4)`,
    [leadId,[input.id],input.actorId??'service:lead-reconciliation',JSON.stringify({source:input.source,kind:input.kind})]);
  const matchIds:string[]=[];
  for(const lead of [...strong,...possible]){
    const id=discoveryUuid(`lead-match:${[leadId,lead.id].sort().join(':')}`);
    await c.query(`INSERT INTO rockdev.lead_matches(id,lead_id,other_lead_id,basis,distance_metres,overlap) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [id,leadId,lead.id,input.scope==='OBJECT'?'PROXIMITY':'OVERLAP',lead.distance,lead.overlap]);
    matchIds.push(id);
  }
  if(input.scope==='OBJECT'){
    const places=(await c.query<{id:string;distance:number}>(`SELECT k.id,ST_Distance(k.location::geography,ST_SetSRID(ST_GeomFromGeoJSON($1),4326)::geography) distance
      FROM rockdev.lead_known_places k WHERE k.kind=$2 AND ST_DWithin(k.location::geography,ST_SetSRID(ST_GeomFromGeoJSON($1),4326)::geography,$3)
      ORDER BY distance,k.id LIMIT 4`,[point.point,input.target,objectTolerance(null,input.uncertaintyMetres)])).rows;
    for(const place of places){
      const id=discoveryUuid(`lead-match:${leadId}:place:${place.id}`);
      await c.query(`INSERT INTO rockdev.lead_matches(id,lead_id,place_id,basis,distance_metres) VALUES($1,$2,$3,'NEARBY_PLACE',$4) ON CONFLICT DO NOTHING`,[id,leadId,place.id,place.distance]);
      matchIds.push(id);
    }
  }
  await refreshLeads(c,[leadId]);
  return {outcome:'CREATED',leadId,evidenceId:input.id,matchIds};
}

type Locked={id:string;revision:number;target:string;scope:string;state:string;created_at:Date};
async function lockLeads(c:Db,ids:readonly string[]):Promise<Map<string,Locked>>{
  const rows=(await c.query<Locked>('SELECT id,revision,target,scope,state,created_at FROM rockdev.leads WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE',[ids])).rows;
  return new Map(rows.map(row=>[row.id,row]));
}
const expectRevision=(lead:Locked|undefined,expected:number|undefined,id:string):Locked=>{
  if(!lead)return leadFail(404,'lead_not_found','This lead does not exist.',{leadId:id});
  if(lead.state==='MERGED')return leadFail(409,'lead_merged','This lead was merged into another one.',{leadId:id});
  if(expected!==undefined&&lead.revision!==expected)return leadFail(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:lead.revision});
  return lead;
};

/** The others continue as the survivor. Their findings, outcomes and history stay theirs and are read with it. */
export async function mergeLeads(c:Db,survivorId:string,expectedRevision:number|undefined,others:readonly {id:string;expectedRevision?:number}[],actor:string,mutationId:string,reason:string){
  if(others.some(other=>other.id===survivorId)||new Set(others.map(other=>other.id)).size!==others.length)leadFail(400,'lead_merge_invalid','A lead cannot be merged with itself.');
  const locked=await lockLeads(c,[survivorId,...others.map(other=>other.id)]),survivor=expectRevision(locked.get(survivorId),expectedRevision,survivorId);
  if(survivor.state==='REMOVED')leadFail(409,'lead_removed','A removed lead cannot take others in.',{leadId:survivorId});
  for(const other of others){
    const lead=expectRevision(locked.get(other.id),other.expectedRevision,other.id);
    if(lead.target!==survivor.target||lead.scope!==survivor.scope)
      leadFail(409,'lead_merge_incompatible','Only leads with the same target and scope can be the same thing.',{leadId:other.id});
  }
  const ids=others.map(other=>other.id);
  const moved=(await c.query<{evidence_id:string}>(`UPDATE rockdev.lead_evidence_links SET lead_id=$1,origin='MERGE',linked_at=clock_timestamp()
    WHERE lead_id=ANY($2::uuid[]) RETURNING evidence_id`,[survivorId,ids])).rows.map(row=>row.evidence_id);
  await c.query(`UPDATE rockdev.leads SET state='MERGED',merged_into=$1,revision=revision+1,updated_at=clock_timestamp(),assessment_stale=false WHERE id=ANY($2::uuid[])`,[survivorId,ids]);
  await c.query(`INSERT INTO rockdev.lead_identity_events(kind,lead_id,related_lead_ids,evidence_ids,actor_id,mutation_id,detail) VALUES('MERGED',$1,$2,$3,$4,$5,$6)`,
    [survivorId,ids,moved,actor,mutationId,JSON.stringify({reason})]);
  await c.query(`INSERT INTO rockdev.lead_identity_events(kind,lead_id,related_lead_ids,actor_id,mutation_id,detail)
    SELECT 'ABSORBED',id,ARRAY[$1::uuid],$3,$4,$5 FROM unnest($2::uuid[]) id`,[survivorId,ids,actor,mutationId,JSON.stringify({reason})]);
  // Whatever was open between them is answered; what pointed at an absorbed lead now points at the survivor.
  await c.query(`UPDATE rockdev.lead_matches SET state='SAME',decided_by=$3,decided_at=clock_timestamp()
    WHERE state='PENDING' AND other_lead_id IS NOT NULL AND lead_id=ANY($2::uuid[]||$1::uuid) AND other_lead_id=ANY($2::uuid[]||$1::uuid)`,[survivorId,ids,actor]);
  await c.query(`UPDATE rockdev.leads SET basis_sha256=NULL WHERE id=$1`,[survivorId]);
  await refreshLeads(c,[survivorId]);
  return {leadId:survivorId,revision:(await c.query<{revision:number}>('SELECT revision FROM rockdev.leads WHERE id=$1',[survivorId])).rows[0]!.revision};
}

/** Part of a lead's evidence becomes a lead of its own. Both keep the history of having been one. */
export async function splitLead(c:Db,leadId:string,expectedRevision:number|undefined,evidenceIds:readonly string[],actor:string,mutationId:string,reason:string){
  const parent=expectRevision((await lockLeads(c,[leadId])).get(leadId),expectedRevision,leadId);
  const links=(await c.query<{evidence_id:string;target:string;scope:string;location:string;geometry:string|null;uncertainty_metres:number|null}>(`
    SELECT k.evidence_id,e.target,e.scope,ST_AsGeoJSON(e.location) location,ST_AsGeoJSON(e.geometry) geometry,e.uncertainty_metres
    FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id WHERE k.lead_id=$1 ORDER BY e.recorded_at DESC,e.id FOR UPDATE OF k`,[leadId])).rows;
  const wanted=new Set(evidenceIds),taken=links.filter(link=>wanted.has(link.evidence_id));
  if(taken.length!==wanted.size)leadFail(409,'lead_split_evidence','Some of that evidence does not belong to this lead.',{leadId});
  if(taken.length===links.length)leadFail(409,'lead_split_empty','A split leaves evidence on both sides.',{leadId});
  const first=taken[0]!,createdLeadId=discoveryUuid('lead-split:'+mutationId);
  await c.query(`INSERT INTO rockdev.leads(id,target,scope,geometry,location,uncertainty_metres,state,split_from)
    VALUES($1,$2,$3,ST_SetSRID(ST_GeomFromGeoJSON($4),4326),ST_SetSRID(ST_GeomFromGeoJSON($5),4326),$6,$7,$8)`,
    [createdLeadId,first.target,first.scope,first.geometry??first.location,first.location,first.uncertainty_metres,parent.state==='REMOVED'?'REMOVED':'ACTIVE',leadId]);
  await c.query(`UPDATE rockdev.lead_evidence_links SET lead_id=$1,origin='SPLIT',linked_at=clock_timestamp() WHERE evidence_id=ANY($2::uuid[])`,[createdLeadId,[...wanted]]);
  await c.query(`INSERT INTO rockdev.lead_identity_events(kind,lead_id,related_lead_ids,evidence_ids,actor_id,mutation_id,detail) VALUES
    ('SPLIT',$1,ARRAY[$2::uuid],$3,$4,$5,$6),('SPLIT_FROM',$2,ARRAY[$1::uuid],$3,$4,$5,$6)`,[leadId,createdLeadId,[...wanted],actor,mutationId,JSON.stringify({reason})]);
  // Decided: these two are different things. Reconciliation will not offer to join them again.
  await c.query(`INSERT INTO rockdev.lead_matches(id,lead_id,other_lead_id,basis,state,decided_by,decided_at,mutation_id)
    VALUES($1,$2,$3,'PROXIMITY','DIFFERENT',$4,clock_timestamp(),$5) ON CONFLICT DO NOTHING`,
    [discoveryUuid(`lead-match:${[leadId,createdLeadId].sort().join(':')}`),leadId,createdLeadId,actor,mutationId]);
  await refreshLeads(c,[leadId,createdLeadId]);
  return {leadId,createdLeadId,revision:(await c.query<{revision:number}>('SELECT revision FROM rockdev.leads WHERE id=$1',[leadId])).rows[0]!.revision};
}

/** A person's answer to "are these the same thing?". Same lead: they merge, the older identity continuing. Same
 * place: the lead is already known. Different: recorded, and an automatic match of the old model is undone. */
export async function decideLeadMatch(c:Db,matchId:string,decision:'SAME'|'DIFFERENT',actor:string,mutationId:string,reason:string){
  const match=(await c.query<{id:string;lead_id:string;other_lead_id:string|null;place_id:string|null;basis:string;state:string}>(
    'SELECT id,lead_id,other_lead_id,place_id,basis,state FROM rockdev.lead_matches WHERE id=$1 FOR UPDATE',[matchId])).rows[0];
  if(!match)return leadFail(404,'lead_match_not_found','This match does not exist.');
  if(match.state!=='PENDING')return leadFail(409,'lead_match_decided','This match is already settled.',{state:match.state});
  const leadId=(await c.query<{id:string}>('SELECT rockdev.lead_current($1) id',[match.lead_id])).rows[0]!.id;
  await c.query(`UPDATE rockdev.lead_matches SET state=$2,decided_by=$3,decided_at=clock_timestamp(),mutation_id=$4 WHERE id=$1`,[matchId,decision,actor,mutationId]);
  if(match.other_lead_id&&decision==='SAME'){
    const otherId=(await c.query<{id:string}>('SELECT rockdev.lead_current($1) id',[match.other_lead_id])).rows[0]!.id;
    if(otherId!==leadId){
      const pair=await lockLeads(c,[leadId,otherId]),a=pair.get(leadId)!,b=pair.get(otherId)!;
      const [survivor,absorbed]=a.created_at<=b.created_at?[a,b]:[b,a];
      return mergeLeads(c,survivor.id,undefined,[{id:absorbed.id}],actor,mutationId,reason||'Decided to be the same thing');
    }
  }
  const lead=(await c.query<{legacy_object_id:string|null}>('SELECT legacy_object_id FROM rockdev.leads WHERE id=$1 FOR UPDATE',[leadId])).rows[0]!;
  if(match.place_id&&decision==='SAME'){
    const kind=(await c.query<{kind:string}>('SELECT kind FROM rockdev.lead_known_places WHERE id=$1',[match.place_id])).rows[0]?.kind;
    await c.query(`INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,place_id,place_kind,actor_id,mutation_id,detail)
      VALUES($1,$2,'ALREADY_KNOWN','MATCH_DECIDED',$3,$4,$5,$6,$7)`,
      [discoveryUuid('lead-resolution:'+mutationId),leadId,match.place_id,kind==='BOULDER'||kind==='CLIFF'?kind:null,actor,mutationId,JSON.stringify({matchId,reason})]);
  }else if(match.place_id&&match.basis==='LEGACY_AUTOMATIC_MATCH'&&lead.legacy_object_id){
    // The old model's own writer takes the automatic match back; the projection then reopens the lead.
    await c.query('SELECT rockdev.retire_discovery_place_match($1,$2)',[lead.legacy_object_id,(reason||'A person decided these are different things').slice(0,400)]);
    await c.query('SELECT rockdev.lead_project(ARRAY[$1::uuid])',[lead.legacy_object_id]);
  }
  await c.query(`UPDATE rockdev.leads SET basis_sha256=NULL WHERE id=$1`,[leadId]);
  await refreshLeads(c,[leadId]);
  return {leadId,revision:(await c.query<{revision:number}>('SELECT revision FROM rockdev.leads WHERE id=$1',[leadId])).rows[0]!.revision};
}
