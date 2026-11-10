import {randomUUID} from 'node:crypto';
import {TrailRecordSchema,trailOsmStatus,PlacePublicationStatusV1Schema,PublicationPreviewV1Schema,PublicationMutationV1Schema,WorkFeedV1Schema,ROCKDEV_PUBLICATION_V1,ROCKDEV_WORK_FEED_V1,
  type PlacePublicationStatusV1,type PublicationPreviewV1,type PublicationDeliveryState,type PublicationPolicy,type WorkItemV1} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import type {DatabasePool} from '../database.js';
import {ACTIVE_LIFECYCLES,captureNodes,digest,type ProjectionMode} from './catalog-projection.js';

export class PublicationError extends Error{constructor(readonly code:string,readonly status:number,readonly detail:Record<string,unknown>={}){super(code);}}
export type IneligibleReason='RETIRED'|'BUSTED'|'ARCHIVED'|'DELETED'|'QUARANTINED';
export type PublicationAction='APPROVE'|'WITHDRAW';
export const policyFor=(mode:ProjectionMode,automatic=false):PublicationPolicy=>mode==='V2'&&automatic?'STAGE_AUTOMATIC':mode==='V1'?'STAGE_ADVANCED':mode==='PAUSED'?'PAUSED':'EXPLICIT_APPROVAL';
type PlaceRow={id:string;kind:string;name:string;lifecycle:string;aggregate_revision:string;deleted:boolean;archived:boolean;quarantined:boolean;ancestors_retired:boolean};
type Ref={placeId:string;name:string;kind:'REGION'|'AREA'|'SECTOR'|'BOULDER'|'SEARCH_AREA'|'LOW_CLIFF'|'CLIFF_TO_APRON'};

/** Deleted wins over quarantine, archive, bust, then a retired or missing ancestor. */
export function ineligibleReason(p:Pick<PlaceRow,'lifecycle'|'deleted'|'archived'|'quarantined'|'ancestors_retired'>):IneligibleReason|null{
  return p.deleted?'DELETED':p.quarantined?'QUARANTINED':p.archived||p.lifecycle==='ARCHIVED'?'ARCHIVED':p.lifecycle==='BUSTED'?'BUSTED':
    p.ancestors_retired||!ACTIVE_LIFECYCLES.includes(p.lifecycle)?'RETIRED':null;
}
export type DeliveryEvidence={
  /** Whether the current policy wants this place published as a root (v1: advanced stage; v2: approved readiness). */
  targeted:boolean;withdrawn:boolean;
  /** Root membership in the latest receiver-confirmed snapshot. */
  inDelivered:boolean;deliveredNodeRevision:number|null;deliveredClosure:string|null;
  /** Closure digest in the newest captured, undelivered, non-superseded snapshot (null when none is newer than the delivered one). */
  pendingClosure:string|null;currentRevision:number;headFailed:boolean;
};
/** Derives what RockDB has confirmed for one place from retained snapshots and verified receipts only. */
export function deriveDelivery(e:DeliveryEvidence):PublicationDeliveryState{
  if(e.withdrawn)return 'WITHDRAWN';
  if(!e.targeted)return e.inDelivered?'UPDATES_PENDING':'NOT_ENABLED';
  const changed=e.pendingClosure!==null&&e.pendingClosure!==e.deliveredClosure,stale=e.deliveredNodeRevision!==null&&e.currentRevision>e.deliveredNodeRevision;
  const pending=!e.inDelivered||changed||stale;
  if(pending&&e.headFailed)return 'DELIVERY_FAILED';
  return !e.inDelivered?'PENDING_PUBLICATION':pending?'UPDATES_PENDING':'PUBLISHED';
}
/** Replays must match the original request exactly; the actor is part of the request identity. */
export const mutationRequestSha256=(actor:string,placeId:string,action:PublicationAction,expectedRevision:number)=>digest({actor,placeId,action,expectedRevision});

const PLACE_SQL=`WITH RECURSIVE target AS (
    SELECT id,kind::text kind,name,lifecycle::text lifecycle,parent_id,aggregate_revision,tombstoned_at IS NOT NULL deleted,false archived,
      rockdev.product_place_is_quarantined(id,NULL) quarantined FROM rockdev.development_place_containers WHERE id=$1
    UNION ALL SELECT id,feature_kind,name,standalone_lifecycle::text,parent_place_id,aggregate_revision,tombstoned_at IS NOT NULL,archived_at IS NOT NULL,
      rockdev.product_place_is_quarantined(NULL,id) FROM rockdev.boulders WHERE id=$1 AND place_epoch=2
  ), chain(id,parent_id,retired,depth) AS (
    SELECT p.id,p.parent_id,(p.tombstoned_at IS NOT NULL OR p.lifecycle IN('BUSTED','ARCHIVED')),1 FROM rockdev.development_place_containers p JOIN target t ON t.parent_id=p.id
    UNION ALL SELECT p.id,p.parent_id,(p.tombstoned_at IS NOT NULL OR p.lifecycle IN('BUSTED','ARCHIVED')),c.depth+1
    FROM rockdev.development_place_containers p JOIN chain c ON c.parent_id=p.id WHERE c.depth<34
  ) SELECT t.id,t.kind,t.name,t.lifecycle,t.aggregate_revision,t.deleted,t.archived,t.quarantined,
    (coalesce(bool_or(c.retired),false) OR count(c.id)>33 OR (t.parent_id IS NOT NULL AND count(c.id)=0)
      OR EXISTS(SELECT 1 FROM chain x WHERE x.parent_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM chain y WHERE y.id=x.parent_id))) ancestors_retired,
    coalesce(array_agg(c.id ORDER BY c.depth) FILTER(WHERE c.id IS NOT NULL),'{}') ancestor_ids
  FROM target t LEFT JOIN chain c ON true GROUP BY t.id,t.kind,t.name,t.lifecycle,t.aggregate_revision,t.deleted,t.archived,t.quarantined,t.parent_id`;
const READINESS_SQL=`SELECT state,revision,approval_id,approved_revision,approved_by,approved_at,withdrawn_by,withdrawn_at,origin FROM rockdev.place_publication_readiness WHERE place_id=$1`;
const iso=(v:unknown)=>v?new Date(v as string).toISOString():null;

export class PlacePublicationService{
  constructor(private readonly pool:DatabasePool){}
  private async read<T>(work:(c:PoolClient)=>Promise<T>):Promise<T>{const c=await this.pool.connect();try{
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');await c.query("SET LOCAL statement_timeout='10s'");const r=await work(c);await c.query('COMMIT');return r;
  }catch(e){await c.query('ROLLBACK').catch(()=>undefined);throw e;}finally{c.release();}}
  private async place(c:PoolClient,placeId:string){
    const p=(await c.query<PlaceRow&{ancestor_ids:string[]}>(PLACE_SQL,[placeId])).rows[0];
    // Read access matches place detail: quarantined places are not readable.
    if(!p||p.quarantined)throw new PublicationError('place_not_found',404);return p;
  }
  private async refs(c:PoolClient,ids:readonly string[]):Promise<Ref[]>{if(!ids.length)return [];
    const rows=(await c.query<{id:string;name:string;kind:Ref['kind']}>(`SELECT id,name,kind::text kind FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[])
      UNION ALL SELECT id,name,feature_kind FROM rockdev.boulders WHERE id=ANY($1::uuid[])`,[ids])).rows,byId=new Map(rows.map(r=>[r.id,r]));
    return ids.flatMap(id=>{const r=byId.get(id);return r?[{placeId:r.id,name:r.name.slice(0,500),kind:r.kind}]:[];});
  }
  private async members(c:PoolClient,revision:number|null,placeId:string){if(revision===null)return null;
    const row=(await c.query(`SELECT (SELECT row_to_json(m) FROM rockdev.catalog_projection_snapshot_members m WHERE m.revision=$1 AND m.node_id=$2) node,
      (SELECT string_agg(node_sha256,',' ORDER BY node_id) FROM rockdev.catalog_projection_snapshot_members WHERE revision=$1 AND $2=ANY(root_ids)) closure,
      EXISTS(SELECT 1 FROM rockdev.catalog_projection_snapshot_members WHERE revision=$1) indexed`,[revision,placeId])).rows[0];
    return row as {node:{context:boolean;root_ids:string[];node_revision:number;pending_media:number}|null;closure:string|null;indexed:boolean};
  }
  async status(placeId:string,canChange:boolean):Promise<PlacePublicationStatusV1>{return this.read(c=>this.statusWith(c,placeId,canChange));}
  async statusWith(c:PoolClient,placeId:string,canChange:boolean):Promise<PlacePublicationStatusV1>{
    const p=await this.place(c,placeId);let r=(await c.query(READINESS_SQL,[placeId])).rows[0];
    const state=(await c.query('SELECT contract_mode,publication_policy FROM rockdev.catalog_projection_state WHERE singleton')).rows[0],mode=state.contract_mode as ProjectionMode;
    const automatic=mode==='V2'&&state.publication_policy==='STAGE_AUTOMATIC';
    if(automatic){const decision=(await c.query(`SELECT a.id,a.aggregate_revision,a.occurred_at FROM rockdev.automatic_publication_decisions a JOIN rockdev.boulders b ON b.id=a.boulder_id
      WHERE a.boulder_id=$1 AND b.standalone_lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED') AND rockdev.active_boulder_photo_count(b.id)>0
      ORDER BY a.occurred_at DESC,a.id LIMIT 1`,[placeId])).rows[0];
      r=decision?{state:'APPROVED',revision:Number(decision.aggregate_revision),approval_id:decision.id,approved_revision:decision.aggregate_revision,approved_at:decision.occurred_at,origin:'STAGE_AUTOMATIC'}:undefined;}

    const q=(await c.query(`SELECT (SELECT row_to_json(d) FROM (SELECT revision,delivered_at,receipt FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NOT NULL ORDER BY revision DESC LIMIT 1) d) delivered,
      (SELECT revision FROM rockdev.catalog_projection_outbox WHERE superseded_at IS NULL ORDER BY revision DESC LIMIT 1) latest,
      (SELECT row_to_json(h) FROM (SELECT revision,attempts,last_error FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL AND superseded_at IS NULL ORDER BY revision LIMIT 1) h) head,
      (SELECT source_id FROM rockdev.fact_producer_identity WHERE singleton) source_id`)).rows[0];
    const deliveredRevision=q.delivered?Number(q.delivered.revision):null,latestRevision=q.latest===null?null:Number(q.latest);
    const pendingRevision=latestRevision!==null&&latestRevision!==deliveredRevision?latestRevision:null;
    const d=await this.members(c,deliveredRevision,placeId),l=await this.members(c,pendingRevision,placeId);
    if((d&&!d.indexed)||(l&&!l.indexed))throw new PublicationError('projection_index_missing',503);
    const reason=ineligibleReason(p),inDelivered=Boolean(d?.node&&!d.node.context),explicit=mode==='V2';
    const headFailed=Boolean(q.head&&q.head.attempts>0&&q.head.last_error);
    const delivery=deriveDelivery({targeted:reason===null&&(explicit?r?.state==='APPROVED':p.lifecycle==='DEVELOPMENT_ADVANCED'),withdrawn:explicit&&r?.state==='WITHDRAWN',
      inDelivered,deliveredNodeRevision:inDelivered?Number(d!.node!.node_revision):null,deliveredClosure:d?.closure??null,pendingClosure:l?(l.closure??''):null,
      currentRevision:Number(p.aggregate_revision),headFailed});
    const contextFor=await this.refs(c,(d?.node?.root_ids??[]).filter(id=>id!==placeId).slice(0,100));
    return PlacePublicationStatusV1Schema.parse({contract:ROCKDEV_PUBLICATION_V1,placeId,
      readiness:{state:r?.state??'NOT_ENABLED',revision:r?Number(r.revision):0,approvalId:r?.approval_id??null,approvedRevision:r?Number(r.approved_revision):null,
        approvedBy:r?.approved_by??null,approvedAt:iso(r?.approved_at),withdrawnBy:r?.withdrawn_by??null,withdrawnAt:iso(r?.withdrawn_at),origin:r?.origin??null},
      delivery,policy:policyFor(mode,automatic),contextFor,eligible:reason===null&&(!automatic||r?.state==='APPROVED'),ineligibleReason:reason,
      lastConfirmedAt:inDelivered?iso(q.delivered.receipt?.receivedAt??q.delivered.delivered_at):null,
      lastError:delivery==='DELIVERY_FAILED'?String(q.head.last_error).slice(0,200):null,
      pendingMedia:Number((l?.node??d?.node)?.pending_media??0),
      rockdbItemId:inDelivered?`rockdev:${q.source_id}:${placeId}`:null,canChange:canChange&&!automatic});
  }
  async preview(placeId:string,action:PublicationAction):Promise<PublicationPreviewV1>{return this.read(async c=>{
    await this.requireManualPolicy(c);
    const p=await this.place(c,placeId),r=(await c.query(READINESS_SQL,[placeId])).rows[0];
    const nodes=await captureNodes(c,{placeIds:[placeId]}),root=nodes.find(n=>n.id===placeId);
    const descendants=(await c.query(`WITH RECURSIVE tree(id,depth) AS (SELECT id,1 FROM rockdev.development_place_containers WHERE parent_id=$1 AND tombstoned_at IS NULL
        UNION ALL SELECT p.id,t.depth+1 FROM rockdev.development_place_containers p JOIN tree t ON p.parent_id=t.id WHERE p.tombstoned_at IS NULL AND t.depth<33)
      SELECT count(*)::int count FROM (SELECT id FROM tree UNION ALL SELECT b.id FROM rockdev.boulders b WHERE b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL
        AND (b.parent_place_id=$1 OR b.parent_place_id IN(SELECT id FROM tree)) LIMIT 100001) d
      WHERE NOT EXISTS(SELECT 1 FROM rockdev.place_publication_readiness r WHERE r.place_id=d.id AND r.state='APPROVED')`,[placeId])).rows[0].count;
    // Shared context stays published while another approved, eligible place still needs it.
    const retained=action==='WITHDRAW'?(await c.query<{id:string}>(`WITH RECURSIVE others(id,parent_id,depth) AS (
        SELECT c.id,c.parent_id,0 FROM rockdev.place_publication_readiness r JOIN rockdev.development_place_containers c ON c.id=r.container_place_id
          WHERE r.state='APPROVED' AND r.place_id<>$1 AND c.tombstoned_at IS NULL AND c.lifecycle NOT IN('BUSTED','ARCHIVED')
        UNION ALL SELECT b.id,b.parent_place_id,0 FROM rockdev.place_publication_readiness r JOIN rockdev.boulders b ON b.id=r.boulder_id
          WHERE r.state='APPROVED' AND r.place_id<>$1 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.standalone_lifecycle NOT IN('BUSTED','ARCHIVED')
        UNION SELECT p.id,p.parent_id,o.depth+1 FROM rockdev.development_place_containers p JOIN others o ON o.parent_id=p.id WHERE o.depth<33
      ) SELECT DISTINCT o.id FROM others o WHERE o.depth>0 AND o.id=ANY($2::uuid[])`,[placeId,[placeId,...p.ancestor_ids]])).rows.map(x=>x.id):[];
    const chain=[placeId,...p.ancestor_ids],[place,...parents]=await this.refs(c,chain);
    return PublicationPreviewV1Schema.parse({contract:ROCKDEV_PUBLICATION_V1,placeId,action,readinessRevision:r?Number(r.revision):0,place,parents:parents.slice(0,40),
      photos:root?.media.filter(m=>m.kind==='PHOTO').length??0,topos:root?.media.filter(m=>m.kind==='TOPO').length??0,
      problems:nodes.filter(n=>n.kind==='PROBLEM').length,approaches:nodes.filter(n=>n.kind==='APPROACH').length,parkings:nodes.filter(n=>n.kind==='PARKING').length,
      excludedDescendants:descendants,retainedContext:chain.filter(id=>retained.includes(id)).length?await this.refs(c,chain.filter(id=>retained.includes(id)).slice(0,100)):[]});
  });}
  private async requireManualPolicy(c:PoolClient){
    const state=(await c.query('SELECT publication_policy FROM rockdev.catalog_projection_state WHERE singleton')).rows[0];
    if(state.publication_policy==='STAGE_AUTOMATIC')throw new PublicationError('publication_is_automatic',409);
  }
  /** Curator-only. Idempotent by key, optimistic by readiness revision, audited per change. */
  async mutate(actor:string,placeId:string,action:PublicationAction,input:unknown):Promise<PlacePublicationStatusV1>{
    const body=PublicationMutationV1Schema.parse(input),requestSha256=mutationRequestSha256(actor,placeId,action,body.expectedRevision);
    const c=await this.pool.connect();try{
      await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='10s'");
      await c.query("SELECT pg_advisory_xact_lock(hashtext('rockdev.place-publication-key:'||$1))",[body.idempotencyKey]);
      const prior=(await c.query('SELECT request_sha256,response FROM rockdev.place_publication_mutations WHERE idempotency_key=$1',[body.idempotencyKey])).rows[0];
      if(prior){await c.query('ROLLBACK');if(prior.request_sha256!==requestSha256)throw new PublicationError('idempotency_key_reused',409);return PlacePublicationStatusV1Schema.parse(prior.response);}
      await this.requireManualPolicy(c);
      await c.query("SELECT pg_advisory_xact_lock(hashtext('rockdev.place-publication:'||$1))",[placeId]);
      const p=await this.place(c,placeId),r=(await c.query(`${READINESS_SQL} FOR UPDATE`,[placeId])).rows[0],current=r?Number(r.revision):0;
      if(body.expectedRevision!==current)throw new PublicationError('stale_revision',409,{currentRevision:current});
      const isContainer=(await c.query('SELECT 1 FROM rockdev.development_place_containers WHERE id=$1',[placeId])).rowCount===1,next=current+1;
      if(action==='APPROVE'&&r?.state!=='APPROVED'){
        const reason=ineligibleReason(p);if(reason)throw new PublicationError('place_not_eligible',409,{reason});
        const approvalId=randomUUID();
        await c.query(`INSERT INTO rockdev.place_publication_readiness(place_id,container_place_id,boulder_id,state,approval_id,approved_revision,approved_by,approved_at,origin,revision)
          VALUES($1,$2,$3,'APPROVED',$4,$5,$6,clock_timestamp(),'CURATOR',$7) ON CONFLICT(place_id) DO UPDATE SET state='APPROVED',approval_id=EXCLUDED.approval_id,
          approved_revision=EXCLUDED.approved_revision,approved_by=EXCLUDED.approved_by,approved_at=EXCLUDED.approved_at,origin='CURATOR',withdrawn_by=NULL,withdrawn_at=NULL,
          revision=EXCLUDED.revision,updated_at=clock_timestamp()`,[placeId,isContainer?placeId:null,isContainer?null:placeId,approvalId,p.aggregate_revision,actor,next]);
        await c.query(`INSERT INTO rockdev.place_publication_events(id,place_id,revision,action,approval_id,approved_revision,origin,actor_user_id,idempotency_key)
          VALUES($1,$2,$3,'APPROVED',$4,$5,'CURATOR',$6,$7)`,[randomUUID(),placeId,next,approvalId,p.aggregate_revision,actor,body.idempotencyKey]);
      }else if(action==='WITHDRAW'&&r?.state==='APPROVED'){
        await c.query(`UPDATE rockdev.place_publication_readiness SET state='WITHDRAWN',withdrawn_by=$2,withdrawn_at=clock_timestamp(),revision=$3,updated_at=clock_timestamp() WHERE place_id=$1`,[placeId,actor,next]);
        await c.query(`INSERT INTO rockdev.place_publication_events(id,place_id,revision,action,approval_id,approved_revision,origin,actor_user_id,idempotency_key)
          VALUES($1,$2,$3,'WITHDRAWN',$4,$5,$6,$7,$8)`,[randomUUID(),placeId,next,r.approval_id,r.approved_revision,r.origin,actor,body.idempotencyKey]);
      }
      const status=await this.statusWith(c,placeId,true);
      await c.query('INSERT INTO rockdev.place_publication_mutations(idempotency_key,actor_user_id,place_id,action,request_sha256,response) VALUES($1,$2,$3,$4,$5,$6::jsonb)',
        [body.idempotencyKey,actor,placeId,action,requestSha256,JSON.stringify(status)]);
      await c.query('COMMIT');return status;
    }catch(e){await c.query('ROLLBACK').catch(()=>undefined);throw e;}finally{c.release();}
  }
  /** Bounded, permission-filtered work items from existing domain records. */
  async workFeed(actor:string,can:{photo:boolean;topo:boolean;curate:boolean;admin:boolean},workspace?:Awaited<ReturnType<ClimbingClient['editorWorkspace']>>){return this.read(async c=>{
    const per=40,items:WorkItemV1[]=[];let limited=false;
    const resume=(r:Partial<WorkItemV1['resume']>):WorkItemV1['resume']=>({panel:null,place:null,tab:null,pathView:null,photo:null,problem:null,candidate:null,...r});
    const take=<T>(rows:T[])=>{if(rows.length>per){limited=true;return rows.slice(0,per);}return rows;};
    const ownerPlaces=workspace?new Map(workspace.places.map(place=>[place.placeId,place])):undefined;
    const aliases=new Map<string,string>();
    if(ownerPlaces){
      for(const id of ownerPlaces.keys())aliases.set(id,id);
      for(const row of (await c.query('SELECT id,aliases FROM rockdev.climbing_cache WHERE id=ANY($1::text[])',[[...ownerPlaces.keys()]])).rows)
        for(const alias of row.aliases)aliases.set(alias,row.id);
      const recent=(await c.query(`SELECT id,owner_provenance->>'occurredAt' AS occurred_at FROM rockdev.climbing_cache
        WHERE id=ANY($1::text[]) AND owner_provenance->>'actor'=$2 ORDER BY owner_provenance->>'occurredAt' DESC LIMIT $3`,
        [[...ownerPlaces.keys()],actor,per+1])).rows;
      for(const row of take(recent)){
        const place=ownerPlaces.get(row.id)!;
        items.push({id:'edit:'+place.placeId,kind:'RECENT_EDIT',status:'RECENT',title:place.name.slice(0,500),
          detail:'You edited this place',updatedAt:row.occurred_at,resume:resume({place:place.placeId,tab:'overview'})});
        if(can.photo&&place.kind==='BOULDER'&&!['ARCHIVED','BUSTED'].includes(place.lifecycle)&&!place.record.media.some(media=>media.kind==='PHOTO'&&media.status!=='ARCHIVED'))
          items.push({id:'photos:'+place.placeId,kind:'NEEDS_PHOTOS',status:'NEEDS_ATTENTION',title:place.name.slice(0,500),
            detail:'No photos yet',updatedAt:row.occurred_at,resume:resume({place:place.placeId,tab:'media'})});
      }
    }
    const visible=`tombstoned_at IS NULL`;
    if(!workspace)for(const r of take((await c.query(`SELECT * FROM (SELECT id,name,kind::text kind,last_human_edit_at at FROM rockdev.development_place_containers
        WHERE last_human_editor_id=$1 AND ${visible} AND NOT rockdev.product_place_is_quarantined(id,NULL) ORDER BY last_human_edit_at DESC LIMIT $2) a
      UNION ALL SELECT * FROM (SELECT id,name,feature_kind,last_human_edit_at FROM rockdev.boulders WHERE last_human_editor_id=$1 AND place_epoch=2 AND ${visible}
        AND NOT rockdev.product_place_is_quarantined(NULL,id) ORDER BY last_human_edit_at DESC LIMIT $2) b ORDER BY at DESC LIMIT $2`,[actor,per+1])).rows))
      items.push({id:`edit:${r.id}`,kind:'RECENT_EDIT',status:'RECENT',title:r.name.slice(0,500),detail:`You edited this ${String(r.kind).toLowerCase().replace(/_/gu,' ')}`,
        updatedAt:new Date(r.at).toISOString(),resume:resume({place:r.id,tab:'overview'})});
    if(can.photo&&!workspace)for(const r of take((await c.query(`SELECT * FROM (SELECT b.id,b.name,b.feature_kind kind,b.last_human_edit_at at FROM rockdev.boulders b
        WHERE b.last_human_editor_id=$1 AND b.place_epoch=2 AND b.tombstoned_at IS NULL AND b.archived_at IS NULL AND b.standalone_lifecycle::text=ANY($3::text[])
          AND NOT rockdev.product_place_is_quarantined(NULL,b.id) AND NOT EXISTS(SELECT 1 FROM rockdev.photo_submissions s JOIN rockdev.protected_photos p ON p.submission_id=s.id
            WHERE s.boulder_id=b.id AND s.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE') ORDER BY b.last_human_edit_at DESC LIMIT $2) b
      UNION ALL SELECT * FROM (SELECT c.id,c.name,c.kind::text,c.last_human_edit_at FROM rockdev.development_place_containers c
        WHERE c.last_human_editor_id=$1 AND c.kind='SECTOR' AND c.tombstoned_at IS NULL AND c.lifecycle::text=ANY($3::text[]) AND NOT rockdev.product_place_is_quarantined(c.id,NULL)
          AND NOT EXISTS(SELECT 1 FROM rockdev.boulders b JOIN rockdev.photo_submissions s ON s.boulder_id=b.id JOIN rockdev.protected_photos p ON p.submission_id=s.id
            WHERE b.parent_place_id=c.id AND b.tombstoned_at IS NULL AND s.archived_at IS NULL AND p.deleted_at IS NULL AND p.publication_state='ACTIVE')
        ORDER BY c.last_human_edit_at DESC LIMIT $2) s ORDER BY at DESC LIMIT $2`,[actor,per+1,ACTIVE_LIFECYCLES])).rows))
      items.push({id:`photos:${r.id}`,kind:'NEEDS_PHOTOS',status:'NEEDS_ATTENTION',title:r.name.slice(0,500),detail:'No photos yet',updatedAt:new Date(r.at).toISOString(),resume:resume({place:r.id,tab:'media'})});
    if(can.topo)for(const r of take((await c.query(`SELECT l.id,coalesce(nullif(l.problem_name,''),'Problem '||coalesce(numbers.number,1)::text) name,l.created_at,s.boulder_id,p.id photo_id,
        btrim(coalesce(l.description,''))='' no_description,
        coalesce((v.verification_result->'activeLinePixelCounts'->>l.id::text)::bigint,0)=0 no_drawing
      FROM rockdev.topo_lines l LEFT JOIN rockdev.current_problem_numbers numbers ON numbers.problem_id=l.id JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id JOIN rockdev.protected_photos p ON p.id=d.photo_id
        JOIN rockdev.photo_submissions s ON s.id=p.submission_id JOIN rockdev.media_boulders b ON b.id=s.boulder_id
        LEFT JOIN rockdev.drawing_revisions v ON v.id=d.latest_verified_revision_id
      WHERE l.created_by=$1 AND ($3::text[] IS NULL OR l.canonical_problem_id=ANY($3)) AND l.state='ACTIVE' AND l.archived_at IS NULL AND d.state IN('PENDING_PROVISION','ACTIVE') AND d.archived_at IS NULL AND p.deleted_at IS NULL
        AND s.archived_at IS NULL AND b.tombstoned_at IS NULL AND NOT rockdev.product_place_is_quarantined(NULL,b.id)
        AND (btrim(coalesce(l.description,''))='' OR coalesce((v.verification_result->'activeLinePixelCounts'->>l.id::text)::bigint,0)=0)
      ORDER BY l.created_at DESC LIMIT $2`,[actor,per+1,workspace?.problems.map(p=>p.record.id)??null])).rows))
      items.push({id:`topo:${r.id}`,kind:'INCOMPLETE_TOPO',status:'NEEDS_ATTENTION',title:String(r.name).slice(0,500),
        detail:[r.no_description&&'Add a description',r.no_drawing&&'Draw or verify the line'].filter(Boolean).join(' · '),updatedAt:new Date(r.created_at).toISOString(),
        resume:resume({place:r.boulder_id,tab:'media',photo:r.photo_id,problem:r.id})});
    if(can.topo)for(const r of take((await c.query(`SELECT o.id,o.aggregate_id,o.created_at,o.attempts,o.last_error,s.boulder_id,p.id photo_id
      FROM rockdev.outbox o JOIN rockdev.drawing_documents d ON d.id=o.aggregate_id JOIN rockdev.protected_photos p ON p.id=d.photo_id
        JOIN rockdev.photo_submissions s ON s.id=p.submission_id
      WHERE ($3::text[] IS NULL OR s.boulder_id::text=ANY($3)) AND o.delivered_at IS NULL AND o.settled_at IS NULL AND o.topic='drawing.revision.reconcile' AND o.payload->>'requestedBy'=$1::text ORDER BY o.id DESC LIMIT $2`,[actor,per+1,workspace?[...aliases.keys()]:null])).rows))
      items.push({id:`drawing:${r.id}`,kind:'DRAWING_VERIFICATION',status:r.attempts>0&&r.last_error?'NEEDS_ATTENTION':'RUNNING',title:'Drawing verification',
        detail:r.attempts>0&&r.last_error?'Verification is retrying':'Verifying the latest drawing',updatedAt:new Date(r.created_at).toISOString(),
        resume:resume({place:r.boulder_id,tab:'media',photo:r.photo_id})});
    if(can.curate){
      const osmStatus=(s:string)=>['NEEDS_EVIDENCE','CHANGES_REQUESTED','UNCERTAIN'].includes(s)?'NEEDS_ATTENTION' as const:s==='PUBLISHING'?'RUNNING' as const:'RECENT' as const;
      for(const r of take((await c.query(`SELECT * FROM (SELECT 'candidate' origin,c.id,c.state,c.updated_at,coalesce(c.payload->>'name',c.feature_key) name FROM rockdev.osm_candidates c
          WHERE c.state<>'PUBLISHED' AND c.id IN(SELECT candidate_id FROM rockdev.osm_candidate_events WHERE actor_user_id=$1) ORDER BY c.updated_at DESC LIMIT $2) a
        UNION ALL SELECT * FROM (SELECT 'bundle',b.id,b.payload->>'state',b.updated_at,coalesce(b.payload->>'name','Path contribution') FROM rockdev.osm_change_bundles b
          WHERE b.payload->>'state'<>'PUBLISHED' AND b.id IN(SELECT bundle_id FROM rockdev.osm_change_bundle_events WHERE actor_user_id=$1) ORDER BY b.updated_at DESC LIMIT $2) b
        ORDER BY updated_at DESC LIMIT $2`,[actor,per+1])).rows))
        items.push({id:`osm-${r.origin}:${r.id}`,kind:'OSM_CONTRIBUTION',status:osmStatus(r.state),title:String(r.name).slice(0,500),
          detail:`OpenStreetMap contribution · ${String(r.state).toLowerCase().replace(/_/gu,' ')}`,updatedAt:new Date(r.updated_at).toISOString(),
          resume:resume({panel:'osm',candidate:r.id})});
      // Trails you drew that could go to OpenStreetMap once their details are complete.
      for(const r of take((await c.query<{id:string;payload:unknown;name:string|null;updated_at:string}>(`SELECT t.id,t.payload,coalesce(nullif(t.payload->>'name',''),
          (SELECT n.generated_name FROM rockdev.automatic_path_names n WHERE n.kind='TRAIL' AND n.record_id=t.id)) name,t.payload->>'updatedAt' updated_at
        FROM rockdev.authored_trails t WHERE t.retired_at IS NULL AND t.payload->>'createdBy'=$1::text AND t.payload ? 'sections'
        ORDER BY t.payload->>'updatedAt' DESC LIMIT $2`,[actor,per+1])).rows)){
        const record=TrailRecordSchema.parse(r.payload),osm=trailOsmStatus(record.sections,[]);
        if(osm.ready||!osm.missing.length||!['ROCKDEV','MIXED'].includes(osm.status))continue;
        items.push({id:`osm-details:${r.id}`,kind:'OSM_DETAILS_MISSING',status:'RECENT',title:String(r.name??'Trail').slice(0,500),
          detail:`${osm.missing.length} section${osm.missing.length===1?'':'s'} need details for OpenStreetMap`,updatedAt:new Date(r.updated_at).toISOString(),
          resume:resume({panel:'paths',pathView:'trails',trail:r.id})});}
      const state=(await c.query('SELECT contract_mode,publication_policy FROM rockdev.catalog_projection_state WHERE singleton')).rows[0];
      const head=(await c.query('SELECT revision,attempts,last_error,next_attempt_at FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NULL AND superseded_at IS NULL ORDER BY revision LIMIT 1')).rows[0];
      if(!workspace&&state.contract_mode==='V2'&&head?.attempts>0&&head.last_error)for(const r of take((await c.query(`WITH d AS (SELECT max(revision) revision FROM rockdev.catalog_projection_outbox WHERE delivered_at IS NOT NULL),
          l AS (SELECT max(revision) revision FROM rockdev.catalog_projection_outbox WHERE superseded_at IS NULL),
          roots AS (
            SELECT place_id,container_place_id,boulder_id,updated_at FROM rockdev.place_publication_readiness WHERE state='APPROVED' AND $2=false
            UNION ALL
            SELECT d.boulder_id,NULL::uuid,d.boulder_id,max(d.occurred_at)
              FROM rockdev.automatic_publication_decisions d JOIN rockdev.boulders b ON b.id=d.boulder_id
              WHERE $2=true AND b.archived_at IS NULL AND b.tombstoned_at IS NULL
                AND b.standalone_lifecycle IN('DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED')
              GROUP BY d.boulder_id
          )
        SELECT r.place_id,r.updated_at,coalesce(c.name,b.name) name FROM roots r
          LEFT JOIN rockdev.development_place_containers c ON c.id=r.container_place_id LEFT JOIN rockdev.boulders b ON b.id=r.boulder_id
          LEFT JOIN rockdev.catalog_projection_snapshot_members dm ON dm.revision=(SELECT revision FROM d) AND dm.node_id=r.place_id
          LEFT JOIN rockdev.catalog_projection_snapshot_members lm ON lm.revision=(SELECT revision FROM l) AND lm.node_id=r.place_id
        WHERE coalesce(c.tombstoned_at,b.tombstoned_at) IS NULL AND (dm.node_id IS NULL OR dm.context OR lm.node_sha256 IS DISTINCT FROM dm.node_sha256)
        ORDER BY r.updated_at DESC LIMIT $1`,[per+1,state.publication_policy==='STAGE_AUTOMATIC'])).rows))
        items.push({id:`publication:${r.place_id}`,kind:'PUBLICATION',status:'NEEDS_ATTENTION',title:String(r.name).slice(0,500),
          detail:`RockDB delivery failed: ${String(head.last_error).slice(0,200)}`,updatedAt:new Date(r.updated_at).toISOString(),resume:resume({place:r.place_id,tab:'rockdb'})});
    }
    if(can.admin)for(const r of take((await c.query(`SELECT id,name,state,updated_at,queue_paused,blocked FROM rockdev.scanning_request_progress
        WHERE actor_user_id=$1 AND state NOT IN('DRAFT','COMPLETED','CANCELLED') ORDER BY updated_at DESC LIMIT $2`,[actor,per+1])).rows))
      items.push({id:`scan:${r.id}`,kind:'SCAN',status:r.queue_paused||Number(r.blocked)>0?'NEEDS_ATTENTION':'RUNNING',title:String(r.name).slice(0,500),
        detail:r.queue_paused?'Scan queue is paused':Number(r.blocked)>0?`${r.blocked} cells blocked`:'Scanning',updatedAt:new Date(r.updated_at).toISOString(),resume:resume({panel:'discovery'})});
    if(workspace)for(let index=items.length-1;index>=0;index--){
      const item=items[index]!;if(!item.resume.place)continue;
      const canonical=aliases.get(item.resume.place);
      if(!canonical){items.splice(index,1);continue;}
      item.resume.place=canonical;
    }
    items.sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
    if(items.length>200)limited=true;
    return WorkFeedV1Schema.parse({contract:ROCKDEV_WORK_FEED_V1,generatedAt:new Date().toISOString(),items:items.slice(0,200),limited});
  });}
}
