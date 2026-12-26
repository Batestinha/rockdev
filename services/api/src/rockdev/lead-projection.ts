// Keeps leads in step with the discovery tables, which stay the writers of scanner output, imports and the outcomes
// recorded through the screens that exist today. Work is bounded: one batch of queued objects per step, one step at
// a time. The first run queues every discovery object in batches; after it, triggers queue what changes.
import type {PoolClient} from 'pg';
import {LeadReconciliationReportSchema,type LeadReconciliationReport} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction,discoveryUuid} from './discovery-support.js';
import {refreshLeads} from './lead-reconciliation.js';
import {VISIBLE_MAP_CANDIDATES} from './discovery-service.js';

type Db=Pick<PoolClient,'query'>;
export type LeadProjectionStep={ran:boolean;queued:number;projected:number;leads:number;remaining:number;reopened:number;migration:null|{id:string;state:string;objects:number}};
type Currency={scanner:string|null;imports:Record<string,{snapshot:string|null;enabled:boolean}>;canaries:string};

async function currentCurrency(c:Db):Promise<Currency>{
  const row=(await c.query<{scanner:string|null;imports:Currency['imports']|null;canaries:string}>(`SELECT rockdev.discovery_current_scanner_revision() scanner,
    (SELECT jsonb_object_agg(p.key,jsonb_build_object('enabled',p.enabled,'snapshot',
        (SELECT a.snapshot_id FROM rockdev.candidate_import_activations a WHERE a.pipeline=p.key ORDER BY a.id DESC LIMIT 1)))
      FROM rockdev.candidate_pipelines p WHERE p.key<>'LIDAR_SCANNER') imports,
    (SELECT count(*)::text||':'||coalesce(max(chosen_at)::text,'') FROM rockdev.discovery_canary_cells WHERE kind='NEGATIVE') canaries`)).rows[0]!;
  return {scanner:row.scanner,imports:row.imports??{},canaries:row.canaries};
}
/** A new scanner revision, import snapshot, source switch or calibration cell changes which evidence is in use
 * without touching any candidate row. Queue the objects whose evidence it concerns. */
async function queueCurrencyChanges(c:Db):Promise<number>{
  const stored=(await c.query<{currency:Partial<Currency>}>('SELECT currency FROM rockdev.lead_projection_state WHERE singleton FOR UPDATE')).rows[0]!.currency;
  const now=await currentCurrency(c);
  if(JSON.stringify(stored)===JSON.stringify(now))return 0;
  let queued=0;
  // Nothing stored yet: the first run queues everything anyway.
  if(stored.imports!==undefined){
    // A calibration cell holds back everything inside it, whatever its source: what is in a cell now, and what was held back before.
    if(stored.canaries!==now.canaries)queued+=(await c.query(`INSERT INTO rockdev.lead_projection_queue(object_id)
      SELECT DISTINCT c.object_id FROM rockdev.discovery_canary_cells canary JOIN rockdev.discovery_candidates c
        ON c.location && ST_Transform(ST_MakeEnvelope(canary.cell_x*512,canary.cell_y*512,(canary.cell_x+1)*512,(canary.cell_y+1)*512,3763),4326)
      WHERE canary.kind='NEGATIVE' AND canary.cell_x=floor(ST_X(ST_Transform(c.location,3763))/512)::int AND canary.cell_y=floor(ST_Y(ST_Transform(c.location,3763))/512)::int
      UNION SELECT c.object_id FROM rockdev.lead_evidence_links k JOIN rockdev.discovery_candidates c ON c.id=k.evidence_id WHERE k.currency='CALIBRATION'`)).rowCount??0;
    if(stored.scanner!==now.scanner)queued+=(await c.query(`INSERT INTO rockdev.lead_projection_queue(object_id)
      SELECT DISTINCT c.object_id FROM rockdev.discovery_candidates c JOIN rockdev.discovery_scan_revision_bindings b ON b.job_id=c.job_id
      WHERE c.pipeline='LIDAR_SCANNER' AND ($3 OR b.revision_id=ANY($1::text[]))
      UNION SELECT l.legacy_object_id FROM rockdev.leads l WHERE l.legacy_object_id IS NOT NULL AND 'LIDAR_SCANNER'=ANY(l.sources) AND l.state='ACTIVE' AND $2`,
      [[stored.scanner,now.scanner].filter((id):id is string=>typeof id==='string'),stored.scanner!==now.scanner,stored.scanner==null||now.scanner==null])).rowCount??0;
    const pipelines=[...new Set([...Object.keys(stored.imports??{}),...Object.keys(now.imports)])]
      .filter(key=>JSON.stringify(stored.imports?.[key])!==JSON.stringify(now.imports[key]));
    for(const key of pipelines){
      const snapshots=[stored.imports?.[key]?.snapshot,now.imports[key]?.snapshot].filter((id):id is string=>typeof id==='string');
      queued+=(await c.query(`INSERT INTO rockdev.lead_projection_queue(object_id)
        SELECT DISTINCT c.object_id FROM rockdev.discovery_candidates c WHERE c.pipeline=$1 AND c.import_snapshot_id=ANY($2::uuid[])`,[key,snapshots])).rowCount??0;
    }
  }
  await c.query('UPDATE rockdev.lead_projection_state SET currency=$1,updated_at=clock_timestamp() WHERE singleton',[JSON.stringify(now)]);
  return queued;
}

export class LeadProjection{
  constructor(private readonly pool:DatabasePool,private readonly options:{batch?:number;migrationBatch?:number;highWater?:number;progressiveAreas?:boolean}={}){}
  /** One bounded piece of work. Safe to call from several processes: only one does anything at a time. */
  async step():Promise<LeadProjectionStep>{
    const batch=this.options.batch??200,migrationBatch=this.options.migrationBatch??2000,highWater=this.options.highWater??4000;
    return discoveryTransaction(this.pool,async c=>{
      const idle:LeadProjectionStep={ran:false,queued:0,projected:0,leads:0,remaining:0,reopened:0,migration:null};
      if(!(await c.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('rockdev:lead-projection',0)) locked")).rows[0]!.locked)return idle;
      await c.query("SET LOCAL statement_timeout='120s'");
      let queued=await queueCurrencyChanges(c);
      const size=async()=>Number((await c.query<{n:string}>('SELECT count(DISTINCT object_id) n FROM rockdev.lead_projection_queue')).rows[0]!.n);
      let run=(await c.query<{id:string;cursor:string|null;objects:string}>("SELECT id,cursor,objects FROM rockdev.lead_migration_runs WHERE state='RUNNING' FOR UPDATE")).rows[0];
      let exhausted=false;
      if(run&&await size()<highWater){
        const added=(await c.query<{object_id:string}>(`WITH next AS (SELECT id FROM rockdev.discovery_objects WHERE $1::uuid IS NULL OR id>$1 ORDER BY id LIMIT $2),
          queued AS (INSERT INTO rockdev.lead_projection_queue(object_id) SELECT id FROM next)
          SELECT id object_id FROM next ORDER BY id`,[run.cursor,migrationBatch])).rows;
        queued+=added.length;exhausted=added.length<migrationBatch;
        if(added.length)await c.query('UPDATE rockdev.lead_migration_runs SET cursor=$2,objects=objects+$3,updated_at=clock_timestamp() WHERE id=$1',[run.id,added.at(-1)!.object_id,added.length]);
        run={...run,objects:String(Number(run.objects)+added.length)};
      }
      // Take the oldest entries and every other entry for the same objects. An entry committed after this statement
      // stays queued, so a change made while its object is being projected is picked up by the next step.
      const objects=[...new Set((await c.query<{object_id:string}>(`DELETE FROM rockdev.lead_projection_queue WHERE object_id IN (
        SELECT object_id FROM (SELECT object_id FROM rockdev.lead_projection_queue ORDER BY id LIMIT $1) oldest) RETURNING object_id`,[batch])).rows.map(row=>row.object_id))];
      let leads:string[]=[];
      if(objects.length){
        leads=(await c.query<{leads:string[]}>('SELECT rockdev.lead_project($1::uuid[]) leads',[objects])).rows[0]!.leads;
        await c.query('SELECT rockdev.lead_project_exploration($1::uuid[])',[objects]);
        await refreshLeads(c,leads);
      }
      // Areas that only a first find closed open again, once each, as soon as their receipt has come across.
      let reopened=0;
      if(this.options.progressiveAreas){
        const again=(await c.query<{leads:string[]}>('SELECT rockdev.lead_reopen_first_finds($1) leads',[batch])).rows[0]!.leads;
        await refreshLeads(c,again);reopened=again.length;
      }
      const remaining=await size();
      let state='RUNNING';
      if(run&&exhausted&&remaining===0){
        const report=await leadReconciliationReport(c);
        await c.query('INSERT INTO rockdev.lead_reconciliation_reports(id,run_id,consistent,report) VALUES($1,$2,$3,$4)',
          [discoveryUuid('lead-report:'+run.id),run.id,report.consistent,JSON.stringify(report)]);
        await c.query("UPDATE rockdev.lead_migration_runs SET state='COMPLETED',finished_at=clock_timestamp(),updated_at=clock_timestamp() WHERE id=$1",[run.id]);
        state='COMPLETED';
      }
      return {ran:true,queued,projected:objects.length,leads:leads.length,remaining,reopened,migration:run?{id:run.id,state,objects:Number(run.objects)}:null};
    });
  }
  /** Start the run that brings every discovery object across. Running it again later is harmless: everything it
   * writes is keyed by the identifier of what it copies. */
  async startMigration(actor:string,runId:string){
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:lead-migration-start',0))");
      const running=(await c.query<{id:string}>("SELECT id FROM rockdev.lead_migration_runs WHERE state='RUNNING' OR id=$1",[runId])).rows[0];
      if(running)return {id:running.id,started:false};
      await c.query("INSERT INTO rockdev.lead_migration_runs(id,state,started_by) VALUES($1,'RUNNING',$2)",[runId,actor]);
      return {id:runId,started:true};
    });
  }
  async status(){
    return discoveryTransaction(this.pool,async c=>{
      const runs=(await c.query(`SELECT id,state,objects::float8 objects,started_by "startedBy",started_at "startedAt",finished_at "finishedAt",failure
        FROM rockdev.lead_migration_runs ORDER BY started_at DESC LIMIT 5`)).rows;
      const report=(await c.query<{report:LeadReconciliationReport;created_at:Date}>('SELECT report,created_at FROM rockdev.lead_reconciliation_reports ORDER BY created_at DESC LIMIT 1')).rows[0];
      const pending=(await c.query<{queued:number;stale:number;leads:number}>(`SELECT (SELECT count(DISTINCT object_id)::int FROM rockdev.lead_projection_queue) queued,
        (SELECT count(*)::int FROM rockdev.leads WHERE assessment_stale AND state<>'MERGED') stale,(SELECT count(*)::int FROM rockdev.leads) leads`)).rows[0]!;
      return {contract:'topomare.rockdev.lead-migration.v1' as const,runs,pending,report:report?.report??null};
    });
  }
  /** A fresh report on demand, kept beside the ones the runs produced. */
  async report(){
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SET LOCAL statement_timeout='120s'");
      const report=await leadReconciliationReport(c);
      await c.query('INSERT INTO rockdev.lead_reconciliation_reports(id,consistent,report) VALUES($1,$2,$3)',[discoveryUuid('lead-report:'+report.generatedAt),report.consistent,JSON.stringify(report)]);
      return report;
    });
  }
}

const counts=async(c:Db,sql:string,values:unknown[]=[])=>{
  const row=(await c.query<Record<string,string|number|null>>(sql,values)).rows[0]??{};
  return Object.fromEntries(Object.entries(row).map(([key,value])=>[key,Number(value??0)]));
};
/** Compares what the discovery tables hold with what the lead tables hold for the same things: counts of sources
 * and identities, what is shown as open, the outcomes recorded, the geometry, and where each piece came from. */
export async function leadReconciliationReport(c:Db):Promise<LeadReconciliationReport>{
  const source=await counts(c,`SELECT (SELECT count(*) FROM rockdev.discovery_objects) objects,(SELECT count(*) FROM rockdev.discovery_candidates) candidates,
    (SELECT count(*) FROM rockdev.discovery_observations) observations,
    (SELECT count(*) FROM rockdev.catalog_source_observation_withdrawals) "observationWithdrawals",
    (SELECT count(*) FROM rockdev.opportunity_consumptions) consumptions,
    (SELECT count(*) FROM rockdev.opportunity_consumptions WHERE outcome='BUSTED') "bustedConsumptions",
    (SELECT count(*) FROM rockdev.opportunity_consumptions WHERE outcome='SUCCEEDED' AND scope='DIRECT') "directConversions",
    (SELECT count(*) FROM rockdev.opportunity_consumptions WHERE outcome='SUCCEEDED' AND scope='AREA') "areaFirstFinds",
    (SELECT count(*) FROM rockdev.area_discoveries) "areaDiscoveries",
    (SELECT count(*) FROM rockdev.opportunity_provenance_outbox) "discoveryOrigins",
    (SELECT count(*) FROM rockdev.discovery_place_reviews) "placeReviews",(SELECT count(*) FROM rockdev.cliff_candidate_reviews) "cliffReviews",
    (SELECT count(*) FROM rockdev.discovery_boulder_links) "placeLinks",(SELECT count(*) FROM rockdev.discovery_objects WHERE boulder_id IS NOT NULL) "humanFinds",
    (SELECT count(*) FROM rockdev.discovery_place_matches) "automaticMatches",(SELECT count(*) FROM rockdev.discovery_place_match_retirements) "retiredMatches",
    (SELECT count(DISTINCT object_id) FROM rockdev.discovery_candidate_removals) "removedObjects",
    (SELECT count(*) FROM rockdev.discovery_context_assessments) "contextAssessments",(SELECT count(*) FROM rockdev.discovery_object_assessments) "objectAssessments",
    (SELECT count(*) FROM rockdev.candidate_import_snapshots) "importSnapshots",(SELECT count(*) FROM rockdev.discovery_scanner_revisions) "scannerRevisions",
    (SELECT count(*) FROM rockdev.discovery_jobs WHERE kind='SCAN') "scanJobs"`);
  const identities=await counts(c,`SELECT count(*) leads,count(legacy_object_id) "migratedLeads",count(*) FILTER(WHERE legacy_object_id IS NULL) "nativeLeads",
    count(*) FILTER(WHERE state='MERGED') "mergedLeads",count(*) FILTER(WHERE split_from IS NOT NULL) "splitLeads",
    (SELECT count(*) FROM rockdev.lead_evidence) evidence,(SELECT count(*) FROM rockdev.lead_evidence WHERE legacy_candidate_id IS NOT NULL) "migratedEvidence",
    (SELECT count(*) FROM rockdev.lead_evidence_links) "linkedEvidence",
    (SELECT count(*) FROM rockdev.lead_findings) findings,(SELECT count(*) FROM rockdev.lead_findings WHERE legacy_observation_id IS NOT NULL) "migratedFindings",
    (SELECT count(*) FROM rockdev.lead_finding_withdrawals w JOIN rockdev.lead_findings f ON f.id=w.finding_id WHERE f.legacy_observation_id IS NOT NULL) "migratedWithdrawals",
    (SELECT count(*) FROM rockdev.lead_assessments WHERE legacy_table='discovery_context_assessments') "contextAssessments",
    (SELECT count(*) FROM rockdev.lead_assessments WHERE legacy_table='discovery_object_assessments') "objectAssessments",
    (SELECT count(*) FROM rockdev.lead_assessments WHERE legacy_table IS NULL) "leadAssessments",
    (SELECT count(*) FROM rockdev.lead_dataset_editions WHERE kind='IMPORT') "importEditions",
    (SELECT count(*) FROM rockdev.lead_detector_registrations WHERE kind='DETECTOR') "detectorVersions",
    (SELECT count(*) FROM rockdev.lead_processing_history) "processingHistory"
    FROM rockdev.leads`);
  const active=await counts(c,`SELECT count(*) FILTER(WHERE state='ACTIVE') "activeLeads",count(*) FILTER(WHERE state='SUPERSEDED') "supersededLeads",
    count(*) FILTER(WHERE state='REMOVED') "removedLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND resolution='OPEN' AND NOT excluded) "openLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND resolution='OPEN' AND excluded) "openExcludedLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND resolution='OPEN' AND scope='OBJECT' AND target='BOULDER') "openBoulderLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND resolution='OPEN' AND scope='OBJECT' AND target='CLIFF') "openCliffLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND resolution='OPEN' AND scope='AREA') "openAreaLeads",
    count(*) FILTER(WHERE state='ACTIVE' AND current_evidence_count>1) "leadsWithSeveralCurrentEvidence"
    FROM rockdev.leads`);
  const outcomes=await counts(c,`SELECT count(*) FILTER(WHERE resolution='BUSTED') "bustedLeads",count(*) FILTER(WHERE resolution='CONFIRMED') "confirmedLeads",
    count(*) FILTER(WHERE resolution='ALREADY_KNOWN') "alreadyKnownLeads",count(*) FILTER(WHERE resolution='COMPLETED') "completedLeads",
    (SELECT count(*) FROM rockdev.lead_resolutions) receipts,
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='opportunity_consumptions') "consumptionReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='opportunity_consumptions' AND resolution='BUSTED') "bustedReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='opportunity_consumptions' AND basis='CONVERSION') "conversionReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='opportunity_consumptions' AND basis='FIRST_FIND') "firstFindReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table IN ('discovery_place_reviews','cliff_candidate_reviews')) "reviewReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='discovery_boulder_links') "linkReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='discovery_objects') "humanFindReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='discovery_place_matches') "automaticMatchReceipts",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table='discovery_place_match_retirements') "retiredMatchReceipts",
    (SELECT count(*) FROM rockdev.lead_discoveries WHERE source='opportunity_provenance_outbox') "discoveryOrigins",
    (SELECT count(*) FROM rockdev.lead_discoveries WHERE source='area_discoveries') "areaDiscoveries",
    (SELECT count(*) FROM rockdev.area_discoveries d WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_discoveries k
      WHERE k.lead_id=rockdev.lead_current(d.object_id) AND k.place_id=d.place_id)) "areaDiscoveriesNotKept",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE basis='PROGRESSIVE_REOPEN') "reopenedFirstFinds",
    (SELECT count(*) FROM rockdev.lead_first_finds_to_reopen()) "firstFindsStillClosed",
    (SELECT count(*) FROM rockdev.lead_resolutions WHERE source_table IS NULL AND basis IN ('EXPLICIT','REOPENED')) "explicitResolutions",
    (SELECT count(*) FROM rockdev.leads l JOIN rockdev.opportunity_outcomes o ON o.object_id=l.legacy_object_id
      WHERE l.state<>'MERGED' AND l.resolution='OPEN' AND o.outcome IS NOT NULL) "openLeadsClosedOnTheMap",
    (SELECT count(*) FROM rockdev.leads l LEFT JOIN rockdev.opportunity_outcomes o ON o.object_id=l.legacy_object_id
      WHERE l.state<>'MERGED' AND l.legacy_object_id IS NOT NULL AND l.resolution='COMPLETED' AND o.outcome IS DISTINCT FROM 'SUCCEEDED') "completedLeadsOpenOnTheMap",
    (SELECT count(*) FROM rockdev.lead_searched_patches p WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_searched_withdrawals w WHERE w.patch_id=p.id)) "searchedPatches",
    (SELECT count(*) FROM rockdev.leads WHERE searched_share IS NOT NULL AND state<>'MERGED') "leadsWithSearchedGround",
    (SELECT count(*) FROM rockdev.lead_matches WHERE state='PENDING') "pendingMatches",
    (SELECT count(*) FROM rockdev.lead_identity_events WHERE kind='REMOVED') "removalEvents"
    FROM rockdev.leads`);
  const geography=await counts(c,`SELECT count(*) FILTER(WHERE NOT ST_IsValid(geometry)) "invalidGeometries",
    count(*) FILTER(WHERE GeometryType(geometry)='POINT') points,count(*) FILTER(WHERE GeometryType(geometry)='POLYGON') polygons,
    count(*) FILTER(WHERE GeometryType(geometry)='MULTIPOLYGON') multipolygons,
    count(*) FILTER(WHERE NOT (ST_X(location) BETWEEN -180 AND 180 AND ST_Y(location) BETWEEN -90 AND 90)) "locationsOutOfRange",
    count(*) FILTER(WHERE scope='AREA' AND GeometryType(geometry)='POINT' AND state='ACTIVE') "activeAreasWithoutBoundary",
    count(*) FILTER(WHERE GeometryType(geometry)<>'POINT' AND NOT ST_DWithin(geometry::geography,location::geography,5)) "locationsOffTheirShape",
    count(*) FILTER(WHERE uncertainty_metres IS NULL) "positionUncertaintyUnknown"
    FROM rockdev.leads WHERE state<>'MERGED'`);
  const provenance=await counts(c,`SELECT
    (SELECT count(*) FROM rockdev.lead_evidence e WHERE NOT EXISTS(SELECT 1 FROM rockdev.lead_evidence_links k WHERE k.evidence_id=e.id)) "evidenceWithoutLead",
    (SELECT count(*) FROM rockdev.leads l WHERE l.state='ACTIVE' AND NOT EXISTS(SELECT 1 FROM rockdev.lead_evidence_links k WHERE k.lead_id=l.id AND k.currency='CURRENT')) "activeLeadsWithoutCurrentEvidence",
    (SELECT count(*) FROM rockdev.leads l WHERE l.state='ACTIVE' AND EXISTS(SELECT 1 FROM rockdev.lead_identity_events e WHERE e.lead_id=l.id AND e.kind='REMOVED')) "removedLeadsShownActive",
    (SELECT count(*) FROM rockdev.leads l WHERE l.state NOT IN ('MERGED') AND NOT EXISTS(SELECT 1 FROM rockdev.lead_identity_events e WHERE e.lead_id=l.id AND e.kind IN ('CREATED','SPLIT_FROM'))) "leadsWithoutOrigin",
    (SELECT count(*) FROM rockdev.leads l WHERE l.resolution IN ('CONFIRMED','ALREADY_KNOWN') AND l.place_id IS NULL) "resolvedLeadsWithoutPlace",
    (SELECT count(*) FROM rockdev.lead_evidence_links k JOIN rockdev.leads l ON l.id=k.lead_id WHERE l.state='MERGED') "evidenceLeftOnMergedLeads",
    (SELECT count(*) FROM rockdev.lead_evidence_links WHERE currency='CURRENT') "currentEvidence",
    (SELECT count(*) FROM rockdev.lead_evidence_links WHERE currency='SUPERSEDED') "supersededEvidence",
    (SELECT count(*) FROM rockdev.lead_evidence_links WHERE currency='REMOVED') "removedEvidence",
    (SELECT count(*) FROM rockdev.lead_evidence_links WHERE currency IN ('DISABLED','CALIBRATION')) "withheldEvidence"`);
  // What the opportunity map shows today, by its own rule, against the migrated leads in the same condition.
  const shown=await counts(c,`WITH legacy AS MATERIALIZED (
      SELECT DISTINCT object_id FROM rockdev.discovery_candidates WHERE ${VISIBLE_MAP_CANDIDATES}
    ), leads AS MATERIALIZED (
      SELECT legacy_object_id object_id FROM rockdev.leads l WHERE legacy_object_id IS NOT NULL AND resolution IN ('OPEN','BUSTED')
        AND EXISTS(SELECT 1 FROM rockdev.lead_evidence_links k JOIN rockdev.lead_evidence e ON e.id=k.evidence_id JOIN rockdev.discovery_candidates c ON c.id=e.legacy_candidate_id
          WHERE c.object_id=l.legacy_object_id AND k.currency='CURRENT')
    ) SELECT (SELECT count(*) FROM legacy) legacy,(SELECT count(*) FROM leads) leads,
      (SELECT count(*) FROM legacy WHERE object_id NOT IN (SELECT object_id FROM leads)) "onlyLegacy",
      (SELECT count(*) FROM leads WHERE object_id NOT IN (SELECT object_id FROM legacy)) "onlyLeads"`);
  const pending=await counts(c,`SELECT (SELECT count(DISTINCT object_id) FROM rockdev.lead_projection_queue) queued,(SELECT count(*) FROM rockdev.leads WHERE assessment_stale AND state<>'MERGED') stale`);
  const check=(name:string,expected:number,actual:number)=>({name,expected,actual,agrees:expected===actual});
  const checks=[
    check('Every discovery object has a lead',source.objects!,identities.migratedLeads!),
    check('Every candidate is evidence',source.candidates!,identities.migratedEvidence!),
    check('All evidence supports a lead',identities.evidence!,identities.linkedEvidence!),
    check('Every observation is a finding',source.observations!,identities.migratedFindings!),
    check('Every withdrawn observation is a withdrawn finding',source.observationWithdrawals!,identities.migratedWithdrawals!),
    check('Every context assessment is kept as history',source.contextAssessments!,identities.contextAssessments!),
    check('Every object assessment is kept as history',source.objectAssessments!,identities.objectAssessments!),
    check('Every consumption left a receipt',source.consumptions!,outcomes.consumptionReceipts!),
    check('Every busted opportunity is a busted receipt',source.bustedConsumptions!,outcomes.bustedReceipts!),
    check('Every direct conversion is a confirmation receipt',source.directConversions!,outcomes.conversionReceipts!),
    check('Every area first find is a receipt',source.areaFirstFinds!,outcomes.firstFindReceipts!),
    check('Every review left a receipt',source.placeReviews!+source.cliffReviews!,outcomes.reviewReceipts!),
    check('Every place link left a receipt',source.placeLinks!,outcomes.linkReceipts!),
    check('Every human find left a receipt',source.humanFinds!,outcomes.humanFindReceipts!),
    check('Every automatic match left a receipt',source.automaticMatches!,outcomes.automaticMatchReceipts!),
    check('Every retired match left a receipt',source.retiredMatches!,outcomes.retiredMatchReceipts!),
    check('Every discovery origin is kept',source.discoveryOrigins!,outcomes.discoveryOrigins!),
    check('Every removal is recorded',source.removedObjects!,outcomes.removalEvents!),
    check('Every find inside an open area is kept',0,outcomes.areaDiscoveriesNotKept!),
    check('No open lead is closed on the opportunity map',0,outcomes.openLeadsClosedOnTheMap!),
    check('No completed lead is open on the opportunity map',0,outcomes.completedLeadsOpenOnTheMap!),
    check('Every import snapshot is a dataset edition',source.importSnapshots!,identities.importEditions!),
    check('Every scanner revision is a detector version',source.scannerRevisions!,identities.detectorVersions!),
    check('Every scan job is processing history',source.scanJobs!,identities.processingHistory!),
    check('Shown opportunities and open or busted leads are the same set (only shown today)',0,shown.onlyLegacy!),
    check('Shown opportunities and open or busted leads are the same set (only as leads)',0,shown.onlyLeads!),
    check('No removed lead is active',0,provenance.removedLeadsShownActive!),
    check('No evidence without a lead',0,provenance.evidenceWithoutLead!),
    check('No active lead without evidence in use',0,provenance.activeLeadsWithoutCurrentEvidence!),
    check('No lead without an origin',0,provenance.leadsWithoutOrigin!),
    check('No resolved lead without its place',0,provenance.resolvedLeadsWithoutPlace!),
    check('No evidence left on a merged lead',0,provenance.evidenceLeftOnMergedLeads!),
    check('No invalid geometry',0,geography.invalidGeometries!),
    check('No location out of range',0,geography.locationsOutOfRange!),
  ];
  return LeadReconciliationReportSchema.parse({contract:'topomare.rockdev.lead-reconciliation-report.v1',generatedAt:new Date().toISOString(),
    consistent:checks.every(item=>item.agrees)&&pending.queued===0&&pending.stale===0,
    source,identities,active:{...active,shownOpportunities:shown.legacy!,shownAsLeads:shown.leads!},outcomes,geography,provenance,checks,
    pending:{queued:pending.queued!,stale:pending.stale!}});
}

/** Runs steps in the background, pausing between them so the map stays responsive while leads catch up. */
export function startLeadProjection(projection:LeadProjection,onError:(error:unknown)=>void,pause={busy:1500,idle:15000}){
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,pending:Promise<void>|undefined;
  const run=async()=>{
    let busy=false;
    try{const step=await projection.step();busy=step.ran&&(step.remaining>0||step.reopened>0||step.migration?.state==='RUNNING');}
    catch(error){onError(error);}
    if(!stopped){timer=setTimeout(()=>{pending=run();},busy?pause.busy:pause.idle);timer.unref();}
  };
  pending=run();
  return async()=>{stopped=true;if(timer)clearTimeout(timer);await pending;};
}
