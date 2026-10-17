import {discoveryScanConfiguration} from './discovery-scan-policy.js';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import {PriorityRulesSaveSchema,RockdevGeoJsonAreaSchema,UuidSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

export async function priorityRulesStatus(db:DiscoveryDatabase,previewRevision?:number) {
  const control=(await db.query('SELECT current_revision::int,effective_revision::int FROM rockdev.discovery_priority_control')).rows[0]!;
  const revision=previewRevision??control.current_revision;
  const rules=(await db.query('SELECT rules FROM rockdev.discovery_priority_rule_sets WHERE revision=$1',[revision])).rows[0]?.rules??[];
  const stats=(await db.query(`SELECT (SELECT count(*)::int FROM rockdev.discovery_priority_grid) total,
    count(*)::int evaluated,count(*) FILTER(WHERE score<>0)::int affected,count(*) FILTER(WHERE jsonb_array_length(unknown_rules)>0)::int unknown
    FROM rockdev.discovery_priority_scores WHERE revision=$1`,[revision])).rows[0]!;
  const job=(await db.query(`SELECT id,state,failure_code "failureCode",CASE WHEN failure_code IS NOT NULL THEN retry_after END "retryAt"
    FROM rockdev.discovery_jobs WHERE kind='REFRESH_PRIORITIES' AND payload->>'revision'=$1 ORDER BY queued_at DESC LIMIT 1`,[String(revision)])).rows[0];
  const examples=(await db.query(`SELECT s.cell_x x,s.cell_y y,s.score,s.reasons,s.unknown_rules "unknownRules",ST_AsGeoJSON(g.geometry)::jsonb geometry,
    jsonb_build_array(ST_X(ST_Centroid(g.geometry)),ST_Y(ST_Centroid(g.geometry))) center
    FROM rockdev.discovery_priority_scores s JOIN rockdev.discovery_priority_grid g USING(cell_x,cell_y)
    WHERE s.revision=$1 AND (s.score<>0 OR jsonb_array_length(s.unknown_rules)>0)
    ORDER BY s.score DESC,s.cell_x,s.cell_y LIMIT 100`,[revision])).rows;
  const matches=(await db.query(`SELECT r.id,count(*) FILTER(WHERE s.matched_rules ? r.id)::int matched,
    count(*) FILTER(WHERE s.unknown_rules ? r.id)::int unknown FROM (SELECT value->>'id' id FROM jsonb_array_elements($2::jsonb)) r
    LEFT JOIN rockdev.discovery_priority_scores s ON s.revision=$1 GROUP BY r.id`,[revision,JSON.stringify(rules)])).rows;
  const geography=(await db.query('SELECT p.id,p.metadata FROM rockdev.discovery_geographic_control c JOIN rockdev.discovery_geographic_plans p ON p.id=c.plan_id')).rows[0];
  return {currentRevision:control.current_revision,effectiveRevision:control.effective_revision,revision,rules,
    ...(geography?{geography:{id:geography.id,...geography.metadata}}:{}),
    evaluation:{...stats,complete:revision===0||job?.state==='COMPLETED',job:job?{...job,retryAt:job.retryAt?.toISOString()??null}:null},examples,matches};
}

export async function previewPriorityRules(pool:DatabasePool,actor:string,raw:unknown) {
  const request=PriorityRulesSaveSchema.parse(raw),sha=discoveryDigest({actor,request});
  return discoveryTransaction(pool,async c=>{
    await rejectLegacyPriorityChange(c);
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-priority-rules',0))");
    const previous=(await c.query('SELECT revision::int,request_sha256 FROM rockdev.discovery_priority_rule_sets WHERE request_id=$1',[request.requestId])).rows[0];
    if(previous){if(previous.request_sha256!==sha)discoveryFail('priority_request_conflict','This request identifies another rule preview');return {revision:previous.revision};}
    for(const rule of request.rules)for(const condition of rule.conditions){
      if(condition.kind==='AREA') {
        const g=(await c.query(`SELECT ST_IsValid(g) valid,ST_IsEmpty(g) empty FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) q`,[JSON.stringify(condition.geometry)])).rows[0]!;
        if(!g.valid||g.empty)discoveryFail('priority_rule_area','Choose a valid nonempty area');
      }
      if(condition.kind==='ADMIN_AREA'&&!(await c.query('SELECT 1 FROM rockdev.discovery_priority_regions WHERE id=$1',[condition.snapshotId])).rowCount)
        discoveryFail('priority_boundary_missing','Import the administrative boundary before using it in a rule');
    }
    const revision=(await c.query(`INSERT INTO rockdev.discovery_priority_rule_sets(request_id,request_sha256,rules,actor_user_id,inputs_key)
      VALUES($1,$2,$3,$4,rockdev.discovery_priority_inputs($5)) RETURNING revision::int`,[request.requestId,sha,JSON.stringify(request.rules),actor,discoveryDigest(discoveryScanConfiguration)])).rows[0]!.revision as number;
    const payload={revision},hash=discoveryDigest({kind:'REFRESH_PRIORITIES',payload});
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,'REFRESH_PRIORITIES',$3,$2,'MAINLAND',100) ON CONFLICT DO NOTHING`,[discoveryUuid(hash),hash,JSON.stringify(payload)]);
    return {revision};
  });
}

export async function applyPriorityRules(pool:DatabasePool,actor:string,raw:unknown) {
  const input=z.object({revision:z.number().int().positive(),expectedRevision:z.number().int().nonnegative()}).strict().parse(raw);
  return discoveryTransaction(pool,async c=>{
    await rejectLegacyPriorityChange(c);
    const current=(await c.query('SELECT current_revision::int FROM rockdev.discovery_priority_control FOR UPDATE')).rows[0]!.current_revision;
    if(current===input.revision)return {recorded:true,revision:current};
    if(current!==input.expectedRevision)discoveryFail('priority_revision_conflict','The rules changed. Reload before applying this preview.');
    const complete=(await c.query(`SELECT 1 FROM rockdev.discovery_jobs WHERE kind='REFRESH_PRIORITIES'
      AND payload->>'revision'=$1 AND state='COMPLETED'`,[String(input.revision)])).rowCount;
    if(!complete)discoveryFail('priority_preview_pending','Wait for the rule preview to finish before applying it');
    const cached=(await c.query(`SELECT count(*)=(SELECT count(*) FROM rockdev.discovery_priority_grid) complete
      FROM rockdev.discovery_priority_scores WHERE revision=$1`,[input.revision])).rows[0]!.complete;
    if(!cached)discoveryFail('priority_preview_expired','This preview is no longer complete. Preview the rules again before applying.');
    const valid=(await c.query('SELECT inputs_key=rockdev.discovery_priority_inputs($2) valid FROM rockdev.discovery_priority_rule_sets WHERE revision=$1',[input.revision,discoveryDigest(discoveryScanConfiguration)])).rows[0]?.valid;
    if(!valid)discoveryFail('priority_inputs_changed','The reference data changed. Preview the rules again before applying.');
    await c.query('UPDATE rockdev.discovery_priority_control SET current_revision=$1,effective_revision=$1,inputs_key=(SELECT inputs_key FROM rockdev.discovery_priority_rule_sets WHERE revision=$1)',[input.revision]);
    await cancelObsoleteAutomaticEvaluations(c);
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      VALUES($1,'rockdev.discovery.priority.rules.applied','rockdev.discovery','MAINLAND',$2)`,[actor,JSON.stringify(input)]);
    return {recorded:true,revision:input.revision};
  });
}

export async function advancePriorityEvaluation(pool:DatabasePool,raw:unknown) {
  const input=z.object({jobId:UuidSchema,leaseId:UuidSchema}).strict().parse(raw);
  return discoveryTransaction(pool,async c=>{
    await c.query('SET LOCAL statement_timeout=15000');
    const job=(await c.query(`SELECT payload FROM rockdev.discovery_jobs WHERE id=$1 AND lease_id=$2 AND kind='REFRESH_PRIORITIES'
      AND state='RUNNING' AND lease_until>clock_timestamp() FOR UPDATE`,[input.jobId,input.leaseId])).rows[0];
    if(!job)discoveryFail('lease_lost','Priority evaluation lease is no longer active');
    const revision=Number(job.payload.revision);
    const rules=(await c.query('SELECT rules FROM rockdev.discovery_priority_rule_sets WHERE revision=$1',[revision])).rows[0]?.rules;
    if(!rules)discoveryFail('priority_rules_missing','The issued rule revision is unavailable');
    const boundary=(await c.query('SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1')).rows[0];
    const control=(await c.query('SELECT seed_boundary_id FROM rockdev.discovery_priority_control FOR UPDATE')).rows[0]!;
    let seeded=true;
    const planActive=(await c.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL')).rowCount;
    if(!planActive&&boundary&&control.seed_boundary_id!==boundary.id){
      const areas=(await c.query(`SELECT id FROM rockdev.national_acquisition_cells a
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.discovery_priority_seed_areas s WHERE s.boundary_id=$1 AND s.cell_id=a.id)
        ORDER BY a.cell_y DESC,a.cell_x LIMIT 16`,[boundary.id])).rows.map(r=>r.id as string);
      if(areas.length){
        await c.query(`WITH land AS MATERIALIZED (SELECT ST_Transform(boundary,3763) g FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1),
          areas AS MATERIALIZED (SELECT a.cell_x,a.cell_y,ST_Intersection(land.g,ST_MakeEnvelope(
            floor(a.cell_x*8000.0/512)*512,floor(a.cell_y*8000.0/512)*512,
            ceil((a.cell_x+1)*8000.0/512)*512,ceil((a.cell_y+1)*8000.0/512)*512,3763)) g
            FROM rockdev.national_acquisition_cells a,land WHERE a.id=ANY($2::uuid[]))
          INSERT INTO rockdev.discovery_priority_grid(cell_x,cell_y,geometry)
          SELECT DISTINCT ON(grid.i,grid.j) grid.i,grid.j,ST_Transform(grid.geom,4326) FROM areas a
          CROSS JOIN LATERAL ST_SquareGrid(512,ST_MakeEnvelope(a.cell_x*8000,a.cell_y*8000,(a.cell_x+1)*8000,(a.cell_y+1)*8000,3763)) grid
          WHERE ST_Relate(grid.geom,a.g,'T********') ON CONFLICT DO NOTHING`,[boundary.id,areas]);
        await c.query('INSERT INTO rockdev.discovery_priority_seed_areas(boundary_id,cell_id) SELECT $1,unnest($2::uuid[]) ON CONFLICT DO NOTHING',[boundary.id,areas]);
      }
      seeded=areas.length<16;
      if(seeded)await c.query('UPDATE rockdev.discovery_priority_control SET seed_boundary_id=$1',[boundary.id]);
    }
    if(!seeded){
      const grid=(await c.query(`SELECT (SELECT count(*)::int FROM rockdev.discovery_priority_grid) total,
        (SELECT count(*)::int FROM rockdev.discovery_priority_seed_areas WHERE boundary_id=$1) done,
        (SELECT count(*)::int FROM rockdev.national_acquisition_cells) areas`,[boundary!.id])).rows[0]!;
      return {revision,total:grid.total as number,evaluated:0,complete:false,
        progress:{stage:'PRIORITY_GRID' as const,completedSteps:grid.done as number,totalSteps:Math.max(1,grid.areas as number)}};
    }
    // A preview is immutable and inactive while evaluated. With the grid complete,
    // its score rows form a prefix, so resume by key instead of rechecking that prefix.
    const count=(await c.query(`WITH batch AS MATERIALIZED (SELECT g.* FROM rockdev.discovery_priority_grid g
      WHERE (g.cell_x,g.cell_y)>(coalesce((SELECT cell_x FROM rockdev.discovery_priority_scores WHERE revision=$1 ORDER BY cell_x DESC,cell_y DESC LIMIT 1),-2147483648),
        coalesce((SELECT cell_y FROM rockdev.discovery_priority_scores WHERE revision=$1 ORDER BY cell_x DESC,cell_y DESC LIMIT 1),-2147483648))
      ORDER BY g.cell_x,g.cell_y LIMIT 512),evaluated AS MATERIALIZED (
      SELECT cell_x,cell_y,rockdev.discovery_priority_evaluate(cell_x,cell_y,$2::jsonb) d FROM batch)
      INSERT INTO rockdev.discovery_priority_scores(revision,cell_x,cell_y,score,reasons,unknown_rules,matched_rules)
      SELECT $1,cell_x,cell_y,(d->>'score')::int,d->'reasons',d->'unknownRules',d->'matchedRules' FROM evaluated ON CONFLICT DO NOTHING`,[revision,JSON.stringify(rules)])).rowCount??0;
    const stats=(await c.query(`SELECT (SELECT count(*)::int FROM rockdev.discovery_priority_grid) total,
      count(*)::int evaluated FROM rockdev.discovery_priority_scores WHERE revision=$1`,[revision])).rows[0]!;
    const complete=seeded&&(count<512||stats.total===stats.evaluated);
    if(complete)await cacheAcquisitionScores(c,revision);
    return {revision,total:stats.total as number,evaluated:stats.evaluated as number,complete,
      progress:{stage:'PRIORITY_RULES' as const,completedSteps:stats.evaluated as number,totalSteps:Math.max(1,stats.total as number)}};
  });
}

export async function freezeAcquisitionPriority(db:DiscoveryDatabase,cellId:string) {
  if((await db.query('SELECT 1 WHERE rockdev.scanning_manual_only()')).rowCount){
    await db.query(`INSERT INTO rockdev.scanning_selection_admissions(selection_id,batch_id,selection_revision,acquisition_cell_id,decision)
      SELECT link.selection_id,link.batch_id,link.selection_revision,a.id,
        jsonb_build_object('selectionName',s.name,'selectionRevision',s.revision,'queuePosition',s.queue_position,'inputs',b.inputs)
      FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_selections s ON s.id=link.selection_id
      JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id JOIN rockdev.national_acquisition_cells a ON a.id=$1
      WHERE link.active AND rockdev.scanning_manual_ready(b.id) AND rockdev.scanning_acquisition_allowed(a.cell_x,a.cell_y,a.plan_id)
      ON CONFLICT DO NOTHING`,[cellId]);return;
  }
  const active=(await db.query<{execution_id:string}>("SELECT execution_id FROM rockdev.scanning_control WHERE execution_id IS NOT NULL")).rows[0];
  if(active){
    const decision=(await db.query(`SELECT jsonb_build_object('ordering',rockdev.discovery_geographic_acquisition_order(a),
      'manualRequestIds',coalesce((SELECT jsonb_agg(m.request_id ORDER BY m.request_id) FROM rockdev.scanning_manual_cells m
        JOIN rockdev.scanning_manual_batches b ON b.id=m.request_id WHERE b.inputs->>'acquisitionPlanId'=a.plan_id::text
        AND m.state IN ('PENDING','BLOCKED') AND m.cell_x*512<(a.cell_x+1)*8000 AND (m.cell_x+1)*512>a.cell_x*8000
        AND m.cell_y*512<(a.cell_y+1)*8000 AND (m.cell_y+1)*512>a.cell_y*8000),'[]')) decision
      FROM rockdev.national_acquisition_cells a WHERE a.id=$1`,[cellId])).rows[0]?.decision;
    if(decision)await db.query(`INSERT INTO rockdev.scanning_acquisition_decisions(acquisition_cell_id,execution_id,decision_sha256,decision)
      VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,[cellId,active.execution_id,discoveryDigest(decision),JSON.stringify(decision)]);
    return;
  }
  await db.query(`INSERT INTO rockdev.discovery_priority_acquisition_cells(acquisition_cell_id,cell_x,cell_y,decision)
    SELECT a.id,x,y,jsonb_build_object('score',coalesce(s.score,0),'reasons',coalesce(s.reasons,'[]'),'revision',p.effective_revision,'frozen',true,'geographic',rockdev.discovery_geographic_cell_order(x,y))
    FROM rockdev.national_acquisition_cells a CROSS JOIN rockdev.discovery_priority_control p
    CROSS JOIN LATERAL generate_series(floor(a.cell_x*8000.0/512)::int,ceil((a.cell_x+1)*8000.0/512)::int-1) x
    CROSS JOIN LATERAL generate_series(floor(a.cell_y*8000.0/512)::int,ceil((a.cell_y+1)*8000.0/512)::int-1) y
    LEFT JOIN rockdev.discovery_priority_scores s ON s.revision=p.effective_revision AND s.cell_x=x AND s.cell_y=y
    WHERE a.id=$1 ON CONFLICT DO NOTHING`,[cellId]);
}
export async function freezeJobPriority(db:DiscoveryDatabase,jobId:string) {
  await db.query(`INSERT INTO rockdev.catalog_scouting_job_context(job_id,decision)
    SELECT id,rockdev.catalog_scouting_job_priority(j) FROM rockdev.discovery_jobs j
    WHERE id=$1 AND kind='SCAN' ON CONFLICT DO NOTHING`,[jobId]);
  if((await db.query('SELECT 1 WHERE rockdev.scanning_manual_only()')).rowCount){
    await db.query(`INSERT INTO rockdev.scanning_selection_admissions(selection_id,batch_id,selection_revision,job_id,decision)
      SELECT link.selection_id,link.batch_id,link.selection_revision,j.id,
        jsonb_build_object('selectionName',s.name,'selectionRevision',s.revision,'queuePosition',s.queue_position,'inputs',b.inputs,'workSha256',j.work_sha256)
      FROM rockdev.scanning_selection_batches link JOIN rockdev.scanning_selections s ON s.id=link.selection_id
      JOIN rockdev.scanning_manual_batches b ON b.id=link.batch_id JOIN rockdev.discovery_jobs j ON j.id=$1
      WHERE link.active AND rockdev.scanning_manual_ready(b.id) AND j.territory='MAINLAND' AND j.kind IN ('SCAN','REGISTER_SOURCE')
        AND rockdev.scanning_job_selected(j) ON CONFLICT DO NOTHING`,[jobId]);return;
  }
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL')).rowCount)return;
  await db.query(`INSERT INTO rockdev.discovery_priority_job_decisions(job_id,decision)
    SELECT id,rockdev.discovery_job_priority(j)||jsonb_build_object('frozen',true,'geographic',rockdev.discovery_geographic_job_order(j)) FROM rockdev.discovery_jobs j
    WHERE id=$1 AND kind<>'REFRESH_PRIORITIES' ON CONFLICT DO NOTHING`,[jobId]);
}
export async function refreshCellPriority(db:DiscoveryDatabase,x:number,y:number) {
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return;
  await db.query(`WITH v AS MATERIALIZED (SELECT p.effective_revision revision,
    rockdev.discovery_priority_evaluate($1,$2,r.rules) d FROM rockdev.discovery_priority_control p
    JOIN rockdev.discovery_priority_rule_sets r ON r.revision=p.effective_revision)
    INSERT INTO rockdev.discovery_priority_scores(revision,cell_x,cell_y,score,reasons,unknown_rules,matched_rules)
    SELECT revision,$1,$2,(d->>'score')::int,d->'reasons',d->'unknownRules',d->'matchedRules' FROM v
    ON CONFLICT(revision,cell_x,cell_y) DO UPDATE SET score=excluded.score,reasons=excluded.reasons,
      unknown_rules=excluded.unknown_rules,matched_rules=excluded.matched_rules,evaluated_at=clock_timestamp()`,[x,y]);
}
export async function hasDynamicPriorityRules(db:DiscoveryDatabase) {
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return false;
  return Boolean((await db.query(`SELECT 1 FROM rockdev.discovery_priority_control p
    JOIN rockdev.discovery_priority_rule_sets r ON r.revision=p.effective_revision,
    jsonb_array_elements(r.rules) rule,jsonb_array_elements(rule->'conditions') condition
    WHERE (rule->>'enabled')::boolean AND condition->>'kind' IN ('DATA_READY','COVERAGE') LIMIT 1`)).rowCount);
}

export async function priorityRegions(db:DiscoveryDatabase) {
  return (await db.query('SELECT id,name,source,sha256 FROM rockdev.discovery_priority_regions ORDER BY name,id LIMIT 500')).rows;
}
export async function importPriorityRegion(pool:DatabasePool,actor:string,raw:unknown) {
  const input=z.object({name:z.string().trim().min(1).max(160),source:z.string().trim().min(1).max(1000),geometry:RockdevGeoJsonAreaSchema}).strict().parse(raw);
  if(JSON.stringify(input.geometry).length>2*1024**2)discoveryFail('priority_region_bound','Choose a boundary smaller than 2 MB');
  return discoveryTransaction(pool,async c=>{
    const valid=(await c.query(`SELECT ST_IsValid(g) AND NOT ST_IsEmpty(g) AND ST_XMin(g)>=-180 AND ST_XMax(g)<=180
      AND ST_YMin(g)>=-85 AND ST_YMax(g)<=85 valid FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) q`,[JSON.stringify(input.geometry)])).rows[0]!.valid;
    if(!valid)discoveryFail('priority_region_geometry','The boundary must be a valid geographic polygon');
    const id=randomUUID();await c.query(`INSERT INTO rockdev.discovery_priority_regions(id,name,source,sha256,geometry,actor_user_id)
      VALUES($1,$2,$3,$4,ST_Multi(ST_SetSRID(ST_GeomFromGeoJSON($5),4326)),$6)`,[id,input.name,input.source,discoveryDigest(input),JSON.stringify(input.geometry),actor]);
    return {id,name:input.name};
  });
}

async function cacheAcquisitionScores(db:DiscoveryDatabase,revision:number) {
  await db.query(`INSERT INTO rockdev.discovery_priority_acquisition_scores(revision,cell_id,decision)
    SELECT DISTINCT ON(a.id) $1,a.id,jsonb_build_object('score',s.score,'reasons',s.reasons,'revision',$1::bigint,'frozen',false)
    FROM rockdev.discovery_priority_scores s
    CROSS JOIN LATERAL generate_series(floor(s.cell_x*512.0/8000)::int,ceil((s.cell_x+1)*512.0/8000)::int-1) x
    CROSS JOIN LATERAL generate_series(floor(s.cell_y*512.0/8000)::int,ceil((s.cell_y+1)*512.0/8000)::int-1) y
    JOIN rockdev.national_acquisition_cells a ON a.cell_x=x AND a.cell_y=y WHERE s.revision=$1
    ORDER BY a.id,s.score DESC,s.cell_x,s.cell_y ON CONFLICT(revision,cell_id) DO UPDATE SET decision=excluded.decision`,[revision]);
}
export async function pendingPriorityInputRefresh(db:DiscoveryDatabase) {
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return false;
  return Boolean((await db.query(`SELECT 1 FROM rockdev.discovery_priority_control p
    JOIN rockdev.discovery_priority_rule_sets r ON r.revision=p.current_revision
    WHERE EXISTS(SELECT 1 FROM jsonb_array_elements(r.rules) q WHERE (q->>'enabled')::boolean)
      AND p.inputs_key IS DISTINCT FROM rockdev.discovery_priority_inputs($1) LIMIT 1`,[discoveryDigest(discoveryScanConfiguration)])).rowCount);
}
export async function queuePriorityInputRefresh(pool:DatabasePool) {
  if(!await pendingPriorityInputRefresh(pool))return;
  await discoveryTransaction(pool,async c=>{
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-priority-rules',0))");
    if(!await pendingPriorityInputRefresh(c))return;
    const current=(await c.query(`SELECT r.*,rockdev.discovery_priority_inputs($1) next_key FROM rockdev.discovery_priority_control p
      JOIN rockdev.discovery_priority_rule_sets r ON r.revision=p.current_revision`,[discoveryDigest(discoveryScanConfiguration)])).rows[0]!;
    const request={cause:'REFERENCE_DATA_CHANGED',previousRevision:current.revision,inputs:current.next_key},hash=discoveryDigest(request);
    const revision=(await c.query(`INSERT INTO rockdev.discovery_priority_rule_sets(request_id,request_sha256,rules,actor_user_id,inputs_key,automatic)
      VALUES($1,$2,$3,$4,$5,true) RETURNING revision::int`,[discoveryUuid(hash),hash,JSON.stringify(current.rules),current.actor_user_id,current.next_key])).rows[0]!.revision;
    const payload={revision},key=discoveryDigest({kind:'REFRESH_PRIORITIES',payload});
    await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
      VALUES($1,$2,'REFRESH_PRIORITIES',$3,$2,'MAINLAND',100) ON CONFLICT DO NOTHING`,[discoveryUuid(key),key,JSON.stringify(payload)]);
    await c.query('UPDATE rockdev.discovery_priority_control SET current_revision=$1,inputs_key=$2',[revision,current.next_key]);
    await cancelObsoleteAutomaticEvaluations(c);
  });
}
export async function finishPriorityEvaluation(db:DiscoveryDatabase,revision:number) {
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)return;
  await db.query(`UPDATE rockdev.discovery_priority_control p SET effective_revision=$1 FROM rockdev.discovery_priority_rule_sets r
    WHERE r.revision=$1 AND r.automatic AND p.current_revision=$1`,[revision]);
}
async function rejectLegacyPriorityChange(db:DiscoveryDatabase){
  await db.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
  if((await db.query('SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL OR rockdev.scanning_manual_only()')).rowCount)
    discoveryFail('scanning_plan_retired','Use persistent manual selections to choose cells and queue order');
}
async function cancelObsoleteAutomaticEvaluations(db:DiscoveryDatabase) {
  await db.query(`UPDATE rockdev.discovery_jobs j SET state='CANCELLED',failure_code='PRIORITY_INPUTS_SUPERSEDED',lease_id=NULL,lease_until=NULL
    FROM rockdev.discovery_priority_rule_sets r,rockdev.discovery_priority_control p WHERE j.kind='REFRESH_PRIORITIES'
    AND j.payload->>'revision'=r.revision::text AND r.automatic AND r.revision NOT IN(p.current_revision,p.effective_revision)
    AND j.state IN ('QUEUED','RUNNING') AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())`);
}
