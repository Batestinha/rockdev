import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {pathPromotionStates} from './path-promotion-service.js';
type Db=Pick<PoolClient,'query'>;
const OPEN=new Set(['NEEDS_EVIDENCE','READY','CHANGES_REQUESTED','APPROVED','PUBLISHING','UNCERTAIN']);
const PRESETS:Record<string,string>={PARKING:'Parking',GATE:'Gate',BARRIER:'Barrier',SIGNPOST:'Signpost',CLIMBING_BOULDER:'Boulder',
  CLIMBING_CRAG:'Crag',CLIMBING_SITE:'Climbing site',CLIMBING_ROUTE_BOTTOM:'Route start',ROCK:'Rock',PATH:'Path'};
/** One list over path bundles, surveyed points and edits of existing OSM objects. */
export async function listOsmContributions(db:Db,origin:string,actor:string,raw:unknown){
  const query=C.OsmContributionQuerySchema.parse(raw),items:C.OsmContributionSummary[]=[];let limited=false;
  const bundles=(await db.query<{payload:unknown;updated_at:Date;created_by:string|null;trail_id:string|null;trail_name:string|null;touched:boolean}>(`
    SELECT b.payload,b.updated_at,(SELECT e.actor_user_id FROM rockdev.osm_change_bundle_events e WHERE e.bundle_id=b.id ORDER BY e.sequence LIMIT 1) created_by,
      t.id trail_id,coalesce(nullif(t.payload->>'name',''),(SELECT n.generated_name FROM rockdev.automatic_path_names n WHERE n.kind='TRAIL' AND n.record_id=t.id)) trail_name,
      EXISTS(SELECT 1 FROM rockdev.osm_change_bundle_events e WHERE e.bundle_id=b.id AND e.actor_user_id=$2) touched
    FROM rockdev.osm_change_bundles b LEFT JOIN LATERAL (SELECT t.id,t.payload FROM rockdev.authored_trails t
      WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(coalesce(t.payload->'sections','[]')) s JOIN jsonb_array_elements(b.payload->'sections') r ON s->'path'->>'segmentId'=r->>'segmentId')
      ORDER BY t.retired_at NULLS FIRST,t.id LIMIT 1) t ON true
    WHERE b.origin=$1 ORDER BY b.updated_at DESC LIMIT 101`,[origin,actor])).rows;
  const candidates=(await db.query<{payload:unknown;updated_at:Date;created_by:string|null;touched:boolean}>(`
    SELECT c.payload,c.updated_at,(SELECT e.actor_user_id FROM rockdev.osm_candidate_events e WHERE e.candidate_id=c.id ORDER BY e.sequence LIMIT 1) created_by,
      EXISTS(SELECT 1 FROM rockdev.osm_candidate_events e WHERE e.candidate_id=c.id AND e.actor_user_id=$2) touched
    FROM rockdev.osm_candidates c WHERE coalesce(c.payload->>'origin','https://www.openstreetmap.org')=$1 ORDER BY c.updated_at DESC LIMIT 101`,[origin,actor])).rows;
  const edits=(await db.query<{payload:unknown;updated_at:Date;touched:boolean}>(`
    SELECT x.payload,x.updated_at,EXISTS(SELECT 1 FROM rockdev.osm_object_edit_events e WHERE e.edit_id=x.id AND e.actor_user_id=$2) touched
    FROM rockdev.osm_object_edits x WHERE x.origin=$1 ORDER BY x.updated_at DESC LIMIT 101`,[origin,actor])).rows;
  if(bundles.length>100||candidates.length>100||edits.length>100)limited=true;
  const wanted=(state:string,touched:boolean)=>query.view==='all'||query.view==='mine'&&touched||query.view==='review'&&OPEN.has(state)||query.view==='published'&&state==='PUBLISHED';
  for(const row of bundles.slice(0,100)){const v=C.OsmPathBundleSchema.parse(row.payload);if(!wanted(v.state,row.touched))continue;
    let verification:C.OsmContributionSummary['verification']=null;
    if(v.state==='PUBLISHED'){const states=await pathPromotionStates(db,v.sections.map(s=>s.segmentId)),all=v.sections.map(s=>states.get(s.segmentId));
      verification=all.every(s=>s?.backing==='OSM')?'VERIFIED':all.some(s=>s?.networkIssue)?'CHANGED':'PENDING';}
    items.push({kind:'PATH_BUNDLE',id:v.id,title:(row.trail_name??'Path contribution')+(v.sections.length>1?` · ${v.sections.length} sections`:''),state:v.state,
      updatedAt:row.updated_at.toISOString(),createdBy:row.created_by,subject:row.trail_id?{kind:'TRAIL',id:row.trail_id}:null,verification,
      osmUrl:v.changesetId?`${v.origin}/changeset/${v.changesetId}`:null});}
  for(const row of candidates.slice(0,100)){const v=C.OsmCandidateSchema.parse(row.payload);if(!wanted(v.state,row.touched))continue;
    items.push({kind:'POINT',id:v.id,title:v.feature.metadata.attributes.realName??PRESETS[v.feature.preset]??v.feature.preset,state:v.state,
      updatedAt:row.updated_at.toISOString(),createdBy:row.created_by,subject:v.subject??null,verification:null,
      osmUrl:v.publishedObject?`${v.publishedObject.origin}/${v.publishedObject.type}/${v.publishedObject.id}`:null});}
  for(const row of edits.slice(0,100)){const v=C.OsmObjectEditSchema.parse(row.payload);if(!wanted(v.state,row.touched))continue;
    items.push({kind:'EDIT',id:v.id,title:v.title,state:v.state,updatedAt:row.updated_at.toISOString(),createdBy:v.createdBy,subject:v.request.subject??null,verification:null,
      osmUrl:v.request.kind==='DELETE'&&v.state==='PUBLISHED'?null:`${v.origin}/${v.request.element.type}/${v.request.element.id}`});}
  const filtered=query.subjectId?items.filter(i=>i.subject?.id===query.subjectId):items;
  filtered.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
  return C.OsmContributionListSchema.parse({items:filtered.slice(0,300),limited:limited||filtered.length>300});
}
