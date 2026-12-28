import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import pg,{type PoolClient} from 'pg';
import {publishCandidateImport,candidatePipelineSettings,updateCandidatePipeline} from '../src/rockdev/candidate-import-service.js';
import {DiscoveryService,VISIBLE_MAP_CANDIDATES} from '../src/rockdev/discovery-service.js';
import {consumeAreaOpportunities,deliverOpportunityProvenance} from '../src/rockdev/opportunity-consumption.js';
import {reviewOpportunity} from '../src/rockdev/opportunity-review.js';
import {applyClimbingReplica} from '../src/rockdev/climbing-cache.js';
import {LeadProjection} from '../src/rockdev/lead-projection.js';
import {LeadService,deliverLeadOrigins} from '../src/rockdev/lead-service.js';
import {reconcileEvidence,refreshLeads} from '../src/rockdev/lead-reconciliation.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {runtimeDatabaseFixture as discoveryDatabaseFixture} from './discovery-database-fixture.js';
import type {DatabasePool} from '../src/database.js';
import {ClimbingTransportError,type ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const view={west:'-10',south:'39',east:'-7',north:'41'};
const at=(east:number,north=0)=>({type:'Point' as const,coordinates:[-8.5+east/85_000,40+north/111_000] as [number,number]});
const square=(east:number,size:number)=>{const a=at(east).coordinates,b=at(east+size,size).coordinates;
  return {type:'Polygon' as const,coordinates:[[[a[0],a[1]],[b[0],a[1]],[b[0],b[1]],[a[0],b[1]],[a[0],a[1]]]]};};
const place=(kind:'BOULDER'|'CLIFF',point=at(0)):ClimbingRecord=>ClimbingRecordSchema.parse({id:randomUUID(),revision:1,kind,name:'Known '+kind.toLowerCase(),description:'',parentId:null,
  stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
const rect=(west:number,south:number,east:number,north:number)=>{const a=at(west,south).coordinates,b=at(east,north).coordinates;
  return {type:'Polygon' as const,coordinates:[[[a[0],a[1]],[b[0],a[1]],[b[0],b[1]],[a[0],b[1]],[a[0],a[1]]]]};};
const direct=(recordKey:string,location=at(0))=>({scope:'DIRECT',recordKey,location,footprint:null,uncertaintyMetres:10,label:'Rock '+recordKey,recordUrl:null,scoreAdjustment:0,details:{}});
const area=(recordKey:string,footprint=square(-50,100))=>({scope:'AREA',recordKey,areaType:'EXPOSED_BEDROCK',location:at(0),footprint,label:'Bedrock '+recordKey,recordUrl:null,scoreAdjustment:0,details:{}});
async function publish(c:PoolClient,pool:DatabasePool,sha:string,records:unknown[],pipeline='OSM_FEATURES'){
  const settings=(await candidatePipelineSettings(c)).pipelines.find(p=>p.key===pipeline)!;
  if(!settings.enabled)await updateCandidatePipeline(pool,randomUUID(),{key:pipeline,expectedRevision:settings.revision,enabled:true});
  await publishCandidateImport(pool,{contract:'topomare.rockdev.candidate-import.v1',pipeline,sourceSha256:sha.repeat(64),sourceUrl:null,fetchedAt:new Date().toISOString(),records},randomUUID());
}
/** Run the projection until nothing is queued. */
async function settle(projection:LeadProjection){
  for(let turn=0;turn<50;turn++){const step=await projection.step();if(step.ran&&step.remaining===0&&step.migration?.state!=='RUNNING')return step;}
  throw Error('The projection did not settle');
}
const evidence=(over:Record<string,unknown>)=>({id:randomUUID(),kind:'IMPORT',source:'FIXTURE_FEATURES',detector:'feature-import',sourceKey:null,contentSha256:discoveryDigest(over),
  binding:{edition:'one'},target:'BOULDER',scope:'OBJECT',geometry:at(0),uncertaintyMetres:5,score:0.4,summary:{},payload:null,actorId:null,recordedAt:new Date().toISOString(),regionId:'fixture',...over});
const leadRow=async(c:PoolClient,id:string)=>(await c.query('SELECT * FROM rockdev.leads WHERE id=$1',[id])).rows[0];

describe.skipIf(!file)('leads',()=>{
  it('brings discovery objects, candidates and outcomes across once, and agrees with what the opportunity map shows',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[direct('one'),direct('two',at(400)),area('bedrock'),
      {scope:'CLIFF',recordKey:'cliff',location:at(900),line:{type:'LineString',coordinates:[at(890).coordinates,at(910).coordinates]},label:'Cliff',recordUrl:null,scoreAdjustment:0,details:{}}]);
    const objects=(await c.query('SELECT id,initial_kind FROM rockdev.discovery_objects ORDER BY initial_kind')).rows;
    expect(objects).toHaveLength(4);
    // The triggers queued every object the import created.
    expect((await c.query('SELECT count(DISTINCT object_id)::int n FROM rockdev.lead_projection_queue')).rows[0].n).toBe(4);
    await c.query('SET LOCAL ROLE rockdev_api');
    const projection=new LeadProjection(pool,{batch:3,migrationBatch:2}),run=randomUUID();
    expect(await projection.startMigration('user:test',run)).toEqual({id:run,started:true});
    expect(await projection.startMigration('user:test',randomUUID())).toEqual({id:run,started:false});
    expect((await settle(projection)).migration).toMatchObject({id:run,state:'COMPLETED',objects:4});
    const leads=(await c.query('SELECT id,legacy_object_id,target,scope,area_type,state,resolution,sources,evidence_count,current_evidence_count,GeometryType(geometry) shape,assessment_stale,confidence,rank_default FROM rockdev.leads ORDER BY target,scope,id')).rows;
    expect(leads.map(l=>[l.target,l.scope,l.shape,l.state,l.resolution])).toEqual([
      ['BOULDER','AREA','POLYGON','ACTIVE','OPEN'],['BOULDER','OBJECT','POINT','ACTIVE','OPEN'],['BOULDER','OBJECT','POINT','ACTIVE','OPEN'],['CLIFF','OBJECT','POINT','ACTIVE','OPEN']]);
    expect(leads.every(l=>l.id===l.legacy_object_id&&l.sources.join()==='OSM_FEATURES'&&l.evidence_count===1&&l.current_evidence_count===1&&!l.assessment_stale&&l.confidence>0&&l.rank_default>0)).toBe(true);
    expect(leads[0].area_type).toBe('EXPOSED_BEDROCK');
    // Evidence keeps the candidate's identity, the source's own key and its content hash; nothing large is copied.
    const rows=(await c.query(`SELECT e.id,e.source_key,e.content_sha256,e.kind,e.payload,e.geometry,c.id candidate FROM rockdev.lead_evidence e JOIN rockdev.discovery_candidates c ON c.id=e.legacy_candidate_id ORDER BY e.source_key`)).rows;
    expect(rows.map(r=>r.source_key)).toEqual(['OSM_FEATURES:bedrock','OSM_FEATURES:cliff','OSM_FEATURES:one','OSM_FEATURES:two']);
    expect(rows.every(r=>r.id===r.candidate&&r.kind==='IMPORT'&&r.content_sha256==='a'.repeat(64)&&r.payload===null&&r.geometry===null)).toBe(true);
    const report=(await projection.status()).report!;
    expect(report.checks.filter(check=>!check.agrees)).toEqual([]);
    expect(report).toMatchObject({consistent:true,pending:{queued:0,stale:0},source:{objects:4,candidates:4},identities:{leads:4,migratedEvidence:4,importEditions:1},active:{openLeads:4,shownOpportunities:4,shownAsLeads:4}});
    // Running everything again changes nothing.
    const before=(await c.query(`SELECT (SELECT count(*) FROM rockdev.lead_evidence)::int e,(SELECT count(*) FROM rockdev.lead_assessments)::int a,(SELECT count(*) FROM rockdev.lead_identity_events)::int i,(SELECT sum(revision) FROM rockdev.leads)::int r`)).rows[0];
    expect(await projection.startMigration('user:test',randomUUID())).toMatchObject({started:true});
    await settle(projection);
    expect((await c.query(`SELECT (SELECT count(*) FROM rockdev.lead_evidence)::int e,(SELECT count(*) FROM rockdev.lead_assessments)::int a,(SELECT count(*) FROM rockdev.lead_identity_events)::int i,(SELECT sum(revision) FROM rockdev.leads)::int r`)).rows[0]).toEqual(before);
    const service=new LeadService(pool),page=await service.query(view);
    expect(page.leads).toHaveLength(4);expect(page.nextCursor).toBeNull();
    const params={...view,family:'boulder,cliff,terrain'};
    const totals=await service.geography(params);
    expect(totals.groups?.reduce((sum,g)=>sum+g.count,0)).toBe(4);
    expect(totals.leads).toBeUndefined();
    const branch=await service.geography({...params,branch:totals.groups![0]!.region});
    expect(branch.leads?.map(l=>l.id).sort()).toEqual(page.leads.map(l=>l.id).sort());
    expect(page.leads.every(lead=>lead.accessibility===null&&lead.uncertaintyMetres===null&&lead.heightMetres===null)).toBe(true);
    // An old link that names the candidate or the object opens the same lead.
    const dossier=(await service.dossier(rows[2].candidate))!;
    expect(dossier.lead.label).toBe('Rock one');expect(dossier.requestedId).toBe(rows[2].candidate);
    expect(dossier.assessment).toMatchObject({existence:{basis:'SOURCE'},accessibility:{value:null},unknown:expect.arrayContaining(['height','accessibility','position'])});
    expect(dossier.evidence).toMatchObject([{kind:'IMPORT',source:'OSM_FEATURES',currency:'CURRENT',legacyCandidateId:rows[2].candidate}]);
    expect(dossier.identity).toMatchObject([{kind:'CREATED',actor:'service:lead-projection'}]);
    expect(dossier.nearby.leads.length).toBeGreaterThan(0);
  }));

  it('keeps busted, converted and first-find outcomes, hides them by default, and never revives them through a re-import',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[direct('bust'),direct('keep',at(400)),area('bedrock')]);
    const projection=new LeadProjection(pool),service=new LeadService(pool),discovery=new DiscoveryService(pool);
    await settle(projection);
    const candidateOf=async(key:string)=>(await c.query('SELECT id,object_id FROM rockdev.discovery_candidates WHERE source_record_key=$1 ORDER BY created_at DESC LIMIT 1',[key])).rows[0];
    const bust=await candidateOf('bust'),bedrock=await candidateOf('bedrock'),candidate=(await discovery.candidate(bust.id,true))!;
    await reviewOpportunity(pool,{batch:vi.fn()} as unknown as ClimbingClient,'credential',randomUUID(),candidate,{requestId:randomUUID(),outcome:'BUSTED',expectedObservationRevision:candidate.observationRevision});
    const found=place('BOULDER');
    await consumeAreaOpportunities(c,found,true,true,new Date().toISOString());
    await settle(projection);
    expect(await leadRow(c,bust.object_id)).toMatchObject({resolution:'BUSTED',state:'ACTIVE',place_id:null});
    expect(await leadRow(c,bedrock.object_id)).toMatchObject({resolution:'COMPLETED',discovery_count:1});
    expect((await c.query('SELECT resolution,basis,source_table FROM rockdev.lead_resolutions ORDER BY basis')).rows).toEqual([
      {resolution:'BUSTED',basis:'EXPLICIT',source_table:'opportunity_consumptions'},{resolution:'COMPLETED',basis:'FIRST_FIND',source_table:'opportunity_consumptions'}]);
    expect((await c.query('SELECT place_id,place_kind,source FROM rockdev.lead_discoveries')).rows).toEqual([{place_id:found.id,place_kind:'BOULDER',source:'opportunity_provenance_outbox'}]);
    // Default reads show neither; each is asked for by name.
    expect((await service.query(view)).leads.map(l=>l.label)).toEqual(['Rock keep']);
    expect((await service.query({...view,busted:'true'})).leads.map(l=>l.resolution).sort()).toEqual(['BUSTED','OPEN']);
    expect((await service.query({...view,resolved:'true'})).leads.map(l=>l.resolution).sort()).toEqual(['COMPLETED','OPEN']);
    const busted=await service.geography({...view,busted:'true',family:'busted'});
    expect(busted.groups?.reduce((n,g)=>n+g.count,0)).toBe(1);
    expect((await service.geography({...view,family:'boulder'})).groups?.reduce((n,g)=>n+g.count,0)).toBe(1);
    // A new edition of the source lists the same things again.
    await publish(c,pool,'b',[direct('bust'),direct('keep',at(400)),area('bedrock'),direct('new',at(800))]);
    await settle(projection);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.leads')).rows[0].n).toBe(4);
    expect(await leadRow(c,bust.object_id)).toMatchObject({resolution:'BUSTED',state:'ACTIVE',evidence_count:2,current_evidence_count:1});
    expect((await c.query('SELECT k.currency,count(*)::int n FROM rockdev.lead_evidence_links k GROUP BY 1 ORDER BY 1')).rows).toEqual([{currency:'CURRENT',n:4},{currency:'SUPERSEDED',n:3}]);
    expect((await service.query(view)).leads.map(l=>l.label).sort()).toEqual(['Rock keep','Rock new']);
    const report=await projection.report();
    expect(report.checks.filter(check=>!check.agrees)).toEqual([]);
    expect(report).toMatchObject({consistent:true,outcomes:{bustedLeads:1,completedLeads:1,discoveryOrigins:1},identities:{importEditions:2},provenance:{supersededEvidence:3}});
    // Switching the source off supersedes nothing and deletes nothing: its leads simply stop being in use.
    const settings=(await candidatePipelineSettings(c)).pipelines.find(p=>p.key==='OSM_FEATURES')!;
    await updateCandidatePipeline(pool,randomUUID(),{key:'OSM_FEATURES',expectedRevision:settings.revision,enabled:false});
    await settle(projection);
    expect((await c.query('SELECT state,count(*)::int n FROM rockdev.leads GROUP BY 1')).rows).toEqual([{state:'SUPERSEDED',n:4}]);
    expect((await service.query(view)).leads).toEqual([]);
    expect((await service.query({...view,superseded:'true'})).leads).toHaveLength(2);
    expect((await projection.report()).checks.filter(check=>!check.agrees)).toEqual([]);
  }));

  it('never makes two writers of the discovery tables wait for each other over the same object',async()=>{
    // Two open transactions queue the same object. Neither may wait: the queue is the only thing the triggers touch.
    const url=(await readFile(file!,'utf8')).trim(),first=new pg.Client({connectionString:url}),second=new pg.Client({connectionString:url}),object=randomUUID();
    await first.connect();await second.connect();
    try{
      for(const client of [first,second]){await client.query('BEGIN');await client.query("SET LOCAL lock_timeout='1s'");}
      await first.query('INSERT INTO rockdev.lead_projection_queue(object_id) VALUES($1)',[object]);
      await second.query('INSERT INTO rockdev.lead_projection_queue(object_id) VALUES($1)',[object]);
      await first.query('INSERT INTO rockdev.lead_projection_queue(object_id) VALUES($1)',[object]);
      expect((await second.query('SELECT count(*)::int n FROM rockdev.lead_projection_queue WHERE object_id=$1',[object])).rows[0].n).toBe(1);
    }finally{await first.query('ROLLBACK').catch(()=>undefined);await second.query('ROLLBACK').catch(()=>undefined);await first.end();await second.end();}
  });
  it('holds back whatever lies in a scanner calibration cell, like the opportunity map, and releases it with the cell',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[direct('inside'),direct('outside',at(5000))]);
    const projection=new LeadProjection(pool),service=new LeadService(pool);
    await settle(projection);
    expect((await service.query(view)).leads.map(l=>l.label).sort()).toEqual(['Rock inside','Rock outside']);
    const cell=(await c.query<{x:number;y:number}>(`SELECT floor(ST_X(p)/512)::int x,floor(ST_Y(p)/512)::int y FROM (SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3763) p) q`,[JSON.stringify(at(0))])).rows[0]!;
    await c.query(`INSERT INTO rockdev.discovery_canary_cells(cell_x,cell_y,kind,note) VALUES($1,$2,'NEGATIVE','fixture')`,[cell.x,cell.y]);
    await settle(projection);
    expect((await service.query(view)).leads.map(l=>l.label)).toEqual(['Rock outside']);
    expect((await c.query(`SELECT k.currency,l.state FROM rockdev.lead_evidence_links k JOIN rockdev.leads l ON l.id=k.lead_id JOIN rockdev.lead_evidence e ON e.id=k.evidence_id
      WHERE e.summary->>'label'='Rock inside'`)).rows).toEqual([{currency:'CALIBRATION',state:'SUPERSEDED'}]);
    expect((await projection.report()).checks.filter(check=>!check.agrees)).toEqual([]);
    await c.query('DELETE FROM rockdev.discovery_canary_cells');
    await settle(projection);
    expect((await service.query(view)).leads.map(l=>l.label).sort()).toEqual(['Rock inside','Rock outside']);
    expect((await projection.report()).consistent).toBe(true);
  }));
  it('records findings as history: an inconclusive visit closes nothing, an absence excludes without busting, a replay writes nothing twice',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[direct('one')]);
    const projection=new LeadProjection(pool),service=new LeadService(pool),actor=randomUUID();
    await settle(projection);
    await c.query('SET LOCAL ROLE rockdev_api');
    const lead=(await service.query(view)).leads[0]!,request={mutationId:randomUUID(),expectedRevision:lead.revision,determination:'INCONCLUSIVE',method:'FIELD',note:'Thick gorse, could not get close'};
    const receipt=await service.recordFinding(actor,lead.id,request);
    expect(receipt).toMatchObject({operation:'finding',leadId:lead.id,replayed:false,revision:lead.revision+1});
    expect(await service.recordFinding(actor,lead.id,request)).toEqual({...receipt,replayed:true});
    await expect(service.recordFinding(actor,lead.id,{...request,note:'Different'})).rejects.toMatchObject({status:409,code:'lead_mutation_reused'});
    await expect(service.recordFinding(randomUUID(),lead.id,request)).rejects.toMatchObject({status:409,code:'lead_mutation_reused'});
    await expect(service.recordFinding(actor,lead.id,{...request,mutationId:randomUUID(),expectedRevision:lead.revision})).rejects.toMatchObject({status:409,code:'lead_changed',detail:{revision:lead.revision+1}});
    let dossier=(await service.dossier(lead.id))!;
    expect(dossier.lead).toMatchObject({resolution:'OPEN',findingCount:1,lastFinding:'INCONCLUSIVE',excluded:false});
    expect(dossier.findings).toMatchObject([{determination:'INCONCLUSIVE',method:'FIELD',actor:'user:'+actor,note:'Thick gorse, could not get close',withdrawn:false}]);
    expect(dossier.assessment!.existence.basis).toBe('SOURCE');
    await service.recordFinding(actor,lead.id,{mutationId:randomUUID(),determination:'INACCESSIBLE',method:'FIELD',note:'Fenced'});
    expect((await service.query({...view,exploration:'searched'})).leads).toHaveLength(1);
    expect((await service.query({...view,exploration:'unsearched'})).leads).toHaveLength(0);
    // Someone gets there and finds nothing. The lead is out of the default view, still open, and can be busted explicitly later.
    const absent=await service.recordFinding(actor,lead.id,{mutationId:randomUUID(),determination:'ABSENT',method:'FIELD',observedAt:new Date(Date.now()+1000).toISOString()});
    dossier=(await service.dossier(lead.id))!;
    expect(dossier.lead).toMatchObject({resolution:'OPEN',excluded:true,lastFinding:'ABSENT',findingCount:3,exclusionReasons:['HUMAN_RECORDED_ABSENCE']});
    expect(dossier.assessment).toMatchObject({existence:{confidence:0.03,basis:'FIELD_FINDING'},ranking:{default:0}});
    expect((await service.query(view)).leads).toEqual([]);
    expect((await service.query({...view,excluded:'true'})).leads).toHaveLength(1);
    await expect(service.withdrawFinding(randomUUID(),absent.findingId!,{mutationId:randomUUID(),reason:'Not mine'})).rejects.toMatchObject({status:403});
    await service.withdrawFinding(actor,absent.findingId!,{mutationId:randomUUID(),reason:'Wrong boulder'});
    dossier=(await service.dossier(lead.id))!;
    expect(dossier.lead).toMatchObject({excluded:false,lastFinding:'INACCESSIBLE',findingCount:2});
    expect(dossier.findings.find(f=>f.id===absent.findingId)).toMatchObject({withdrawn:true});
    expect(dossier.assessmentHistory.length).toBeGreaterThanOrEqual(3);
    await c.query('RESET ROLE');
    // The old model keeps writing its own observations; they arrive as findings too.
    expect((await c.query('SELECT count(*)::int n FROM rockdev.lead_findings WHERE legacy_observation_id IS NOT NULL')).rows[0].n).toBe(0);
  }));

  it('reconciles reports by ground, keeps unclear cases for a person, and merges and splits with the history kept',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const service=new LeadService(pool),ann=randomUUID(),ben=randomUUID();
    await c.query('SET LOCAL ROLE rockdev_api');
    const report=(point:{type:'Point';coordinates:[number,number]},extra:Record<string,unknown>={})=>({mutationId:randomUUID(),target:'BOULDER',scope:'OBJECT',geometry:point,uncertaintyMetres:5,certainty:'SEEN',note:'Big block above the track',...extra});
    const first=await service.report(ann,report(at(0)));
    expect(first).toMatchObject({operation:'report',replayed:false,createdLeadId:first.leadId,matchIds:[]});
    // The same block seen by someone else two metres off is the same lead; a cliff at the same spot is not.
    const second=await service.report(ben,report(at(2)));
    expect(second).toMatchObject({leadId:first.leadId});expect(second.createdLeadId).toBeUndefined();
    expect((await service.report(ben,report(at(1),{target:'CLIFF'}))).createdLeadId).toBeDefined();
    // Eight metres off is within both uncertainties but not clearly the same: a new lead and a question.
    const third=await service.report(ben,report(at(8)));
    expect(third.createdLeadId).toBe(third.leadId);expect(third.matchIds).toHaveLength(1);
    let dossier=(await service.dossier(first.leadId))!;
    expect(dossier.lead).toMatchObject({evidenceCount:2,sources:['HUMAN_REPORT'],confidence:0.8,uncertaintyMetres:5});
    expect(dossier.matches).toMatchObject([{state:'PENDING',basis:'PROXIMITY',otherLeadId:first.leadId,leadId:third.leadId}]);
    expect((await service.matches('PENDING')).matches).toHaveLength(1);
    // A person decides they are the same: the older identity continues, the other resolves to it.
    const decided=await service.decideMatch(ann,third.matchIds![0]!,{mutationId:randomUUID(),decision:'SAME',reason:'Same block from two sides'});
    expect(decided.leadId).toBe(first.leadId);
    await expect(service.decideMatch(ann,third.matchIds![0]!,{mutationId:randomUUID(),decision:'DIFFERENT'})).rejects.toMatchObject({status:409,code:'lead_match_decided'});
    dossier=(await service.dossier(third.leadId))!;
    expect(dossier.requestedId).toBe(third.leadId);
    expect(dossier.lead).toMatchObject({id:first.leadId,evidenceCount:3,state:'ACTIVE'});
    expect(dossier.identity.map(e=>e.kind)).toEqual(expect.arrayContaining(['CREATED','MERGED','ABSORBED']));
    expect(await leadRow(c,third.leadId)).toMatchObject({state:'MERGED',merged_into:first.leadId});
    expect((await service.query(view)).leads.filter(l=>l.target==='BOULDER')).toHaveLength(1);
    // A finding recorded against the merged identity lands on the lead it continues as.
    expect((await service.recordFinding(ben,third.leadId,{mutationId:randomUUID(),determination:'PARTIAL',method:'FIELD',note:'North side only'})).leadId).toBe(first.leadId);
    // On second thoughts the far report was another block: its evidence becomes a lead of its own again.
    const far=dossier.evidence.find(e=>Math.abs(e.location.coordinates[0]-at(8).coordinates[0])<1e-6)!;
    const stale=dossier.lead.revision;
    await expect(service.split(ann,first.leadId,{mutationId:randomUUID(),expectedRevision:stale,evidenceIds:[far.id],reason:'Two blocks'})).rejects.toMatchObject({status:409,code:'lead_changed'});
    const current=(await service.dossier(first.leadId))!.lead.revision;
    await expect(service.split(ann,first.leadId,{mutationId:randomUUID(),expectedRevision:current,evidenceIds:dossier.evidence.map(e=>e.id),reason:'All'})).rejects.toMatchObject({code:'lead_split_empty'});
    const split=await service.split(ann,first.leadId,{mutationId:randomUUID(),expectedRevision:current,evidenceIds:[far.id],reason:'Two blocks'});
    expect(split.createdLeadId).toBeDefined();
    const apart=(await service.dossier(split.createdLeadId!))!;
    expect(apart.lead).toMatchObject({evidenceCount:1,state:'ACTIVE',resolution:'OPEN'});
    expect(apart.identity.map(e=>e.kind)).toEqual(['SPLIT_FROM']);
    expect(apart.matches).toMatchObject([{state:'DIFFERENT',decidedBy:'user:'+ann}]);
    expect((await service.dossier(first.leadId))!.lead).toMatchObject({evidenceCount:2,findingCount:1});
    await expect(service.merge(ann,first.leadId,{mutationId:randomUUID(),expectedRevision:1,others:[{id:split.createdLeadId!,expectedRevision:1}],reason:'x'})).rejects.toMatchObject({code:'lead_changed'});
    const cliff=(await service.query({...view,target:'CLIFF'})).leads[0]!,lead=(await service.dossier(first.leadId))!.lead;
    await expect(service.merge(ann,first.leadId,{mutationId:randomUUID(),expectedRevision:lead.revision,others:[{id:cliff.id,expectedRevision:cliff.revision}],reason:'x'})).rejects.toMatchObject({code:'lead_merge_incompatible'});
    await c.query('RESET ROLE');
    const report2=await new LeadProjection(pool).report();
    expect(report2.checks.filter(check=>!check.agrees)).toEqual([]);
    expect(report2.identities).toMatchObject({nativeLeads:4,mergedLeads:1,splitLeads:1});
  }));

  it('matches a source\'s own identity before any distance, keeps one edition\'s separate things separate, and never revives a dismissed lead',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await c.query('SET LOCAL ROLE rockdev_api');
    const one=await reconcileEvidence(c,evidence({sourceKey:'FIXTURE:rock/1',geometry:at(0)}));
    expect(one.outcome).toBe('CREATED');
    // The next edition moved the feature three hundred metres. It is still rock/1.
    const moved=evidence({sourceKey:'FIXTURE:rock/1',geometry:at(300),binding:{edition:'two'}});
    expect(await reconcileEvidence(c,moved)).toMatchObject({outcome:'ATTACHED',leadId:one.leadId});
    expect(await reconcileEvidence(c,moved)).toMatchObject({outcome:'REPLAYED',leadId:one.leadId});
    await expect(reconcileEvidence(c,{...moved,contentSha256:'f'.repeat(64)})).rejects.toMatchObject({status:409,code:'lead_evidence_reused'});
    expect(await leadRow(c,one.leadId)).toMatchObject({evidence_count:2,current_evidence_count:2});
    // Two things the same edition lists three metres apart are two things.
    const pair=[await reconcileEvidence(c,evidence({sourceKey:'FIXTURE:rock/7',geometry:at(1000),binding:{edition:'two'}})),
      await reconcileEvidence(c,evidence({sourceKey:'FIXTURE:rock/8',geometry:at(1003),binding:{edition:'two'}}))];
    expect(pair.map(r=>r.outcome)).toEqual(['CREATED','CREATED']);expect(pair[0]!.leadId).not.toBe(pair[1]!.leadId);
    // Another source seeing something between the two cannot tell which: a new lead with two questions.
    const between=await reconcileEvidence(c,evidence({source:'OTHER_SURVEY',detector:'survey',geometry:at(1001.5),binding:{edition:'x'}}));
    expect(between).toMatchObject({outcome:'CREATED'});expect(between.matchIds).toHaveLength(2);
    // Another source clearly on one of them supports it.
    const clear=await reconcileEvidence(c,evidence({source:'OTHER_SURVEY',detector:'survey',geometry:at(2000),binding:{edition:'x'}}));
    expect(await reconcileEvidence(c,evidence({source:'THIRD_SURVEY',detector:'survey',geometry:at(2001),binding:{edition:'y'}}))).toMatchObject({outcome:'ATTACHED',leadId:clear.leadId});
    expect(await leadRow(c,clear.leadId)).toMatchObject({sources:['OTHER_SURVEY','THIRD_SURVEY'],current_evidence_count:2});
    const combined=(await new LeadService(pool).dossier(clear.leadId))!;
    expect(combined.assessment).toMatchObject({existence:{confidence:0.64,explanation:['INDEPENDENT_SOURCES_COMBINED']},evidence:{independentSources:2}});
    // A busted lead takes in what a later scan finds on the same ground and stays busted.
    await c.query(`INSERT INTO rockdev.lead_resolutions(id,lead_id,resolution,basis,actor_id) VALUES($1,$2,'BUSTED','EXPLICIT','user:test')`,[randomUUID(),clear.leadId]);
    await c.query('UPDATE rockdev.leads SET basis_sha256=NULL WHERE id=$1',[clear.leadId]);await refreshLeads(c,[clear.leadId]);
    expect(await reconcileEvidence(c,evidence({source:'LATER_SCAN',detector:'scan',geometry:at(2000.5),binding:{edition:'z'}}))).toMatchObject({outcome:'SUPPRESSED',leadId:clear.leadId});
    expect(await leadRow(c,clear.leadId)).toMatchObject({resolution:'BUSTED',evidence_count:3});
    // Areas: nearly the same boundary is the same area; a partial overlap is a question; elsewhere is new.
    const areaOf=(over:Record<string,unknown>)=>evidence({scope:'AREA',uncertaintyMetres:null,...over});
    const ground=await reconcileEvidence(c,areaOf({geometry:square(5000,200)}));
    expect(await reconcileEvidence(c,areaOf({source:'OTHER_SURVEY',geometry:square(5005,200),binding:{edition:'x'}}))).toMatchObject({outcome:'ATTACHED',leadId:ground.leadId});
    const partial=await reconcileEvidence(c,areaOf({source:'OTHER_SURVEY',geometry:square(5120,200),binding:{edition:'x2'}}));
    expect(partial).toMatchObject({outcome:'CREATED'});expect(partial.matchIds).toHaveLength(1);
    expect(await reconcileEvidence(c,areaOf({source:'OTHER_SURVEY',geometry:square(9000,200),binding:{edition:'x3'}}))).toMatchObject({outcome:'CREATED',matchIds:[]});
    await expect(reconcileEvidence(c,areaOf({geometry:{type:'Polygon',coordinates:[[[0,0],[1,1],[1,0],[0,1],[0,0]]]}}))).rejects.toMatchObject({status:400,code:'lead_geometry_invalid'});
  }));

  it('offers a nearby climbing place as a question and never as the answer',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    const known=place('BOULDER',at(3)),sector=ClimbingRecordSchema.parse({...place('BOULDER',at(600)),kind:'SECTOR',name:'Known sector'});
    await c.query('UPDATE rockdev.climbing_cache_state SET configured=true');
    await applyClimbingReplica(c,'0',{consumer:'rockdev-cache',through:'1',hasMore:false,entries:[known,sector].map(record=>({id:record.id,revision:1,available:true,aliases:[record.id],record}))});
    expect((await c.query('SELECT kind,name FROM rockdev.lead_known_places ORDER BY kind')).rows).toEqual([{kind:'BOULDER',name:'Known boulder'},{kind:'SECTOR',name:'Known sector'}]);
    await c.query('SET LOCAL ROLE rockdev_api');
    const service=new LeadService(pool),actor=randomUUID();
    const reported=await service.report(actor,{mutationId:randomUUID(),target:'BOULDER',scope:'OBJECT',geometry:at(0),uncertaintyMetres:5,certainty:'SUSPECTED'});
    let dossier=(await service.dossier(reported.leadId))!;
    expect(dossier.lead).toMatchObject({resolution:'OPEN',placeId:null,confidence:0.4});
    expect(dossier.matches).toMatchObject([{basis:'NEARBY_PLACE',placeId:known.id,state:'PENDING'}]);
    expect(dossier.assessment!.novelty.explanation).toEqual(['KNOWN_PLACE_VERY_CLOSE_NOT_ASSUMED_SAME']);
    expect(dossier.nearby.places.map(p=>p.kind)).toEqual(['BOULDER','SECTOR']);
    await service.decideMatch(actor,dossier.matches[0]!.id,{mutationId:randomUUID(),decision:'SAME',reason:'It is the known boulder'});
    dossier=(await service.dossier(reported.leadId))!;
    expect(dossier.lead).toMatchObject({resolution:'ALREADY_KNOWN',placeId:known.id});
    expect(dossier.resolutions).toMatchObject([{resolution:'ALREADY_KNOWN',basis:'MATCH_DECIDED',placeId:known.id,placeKind:'BOULDER',inForce:true}]);
    expect((await service.query(view)).leads).toEqual([]);
    await c.query('RESET ROLE');
    // The place is archived by its owner: it stops counting as known climbing.
    await applyClimbingReplica(c,'1',{consumer:'rockdev-cache',through:'2',hasMore:false,entries:[{id:known.id,revision:2,available:true,aliases:[known.id],record:{...known,revision:2,stage:'ARCHIVED'}}]});
    expect((await c.query('SELECT kind FROM rockdev.lead_known_places')).rows).toEqual([{kind:'SECTOR'}]);
  }));

  it('opens first-find closures again once, keeps an area open through every find, measures searched ground, and completes, busts and reopens only when told',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[area('first'),{...area('second',rect(1000,0,1100,100)),location:at(1050,50)},direct('rock',at(3000))]);
    const before=new LeadProjection(pool),service=new LeadService(pool),discovery=new DiscoveryService(pool);
    await settle(before);
    const candidateOf=async(key:string)=>(await c.query('SELECT id,object_id FROM rockdev.discovery_candidates WHERE source_record_key=$1 ORDER BY created_at DESC LIMIT 1',[key])).rows[0];
    const first=(await candidateOf('first')).object_id as string,second=(await candidateOf('second')).object_id as string,rock=(await candidateOf('rock')).object_id as string;
    const shown=async()=>(await c.query(`SELECT DISTINCT object_id FROM rockdev.discovery_candidates WHERE ${VISIBLE_MAP_CANDIDATES}`)).rows.map(row=>row.object_id as string);
    const count=async(table:string)=>(await c.query(`SELECT count(*)::int n FROM rockdev.${table}`)).rows[0].n as number;
    const now=()=>new Date().toISOString();
    // The rule so far: the first find closes the area and takes it off the map.
    await consumeAreaOpportunities(c,place('BOULDER',at(0,50)),true,true,now());
    await settle(before);
    expect(await leadRow(c,first)).toMatchObject({resolution:'COMPLETED',discovery_count:1,searched_share:null,searched_patches:0,exploration_revision:1});
    expect(await shown()).not.toContain(first);

    // Progressive exploration opens it again, once, and keeps the receipt that closed it.
    const projection=new LeadProjection(pool,{progressiveAreas:true});
    expect((await projection.step()).reopened).toBe(1);
    expect((await projection.step()).reopened).toBe(0);
    expect(await leadRow(c,first)).toMatchObject({resolution:'OPEN',discovery_count:1,searched_share:null,exploration_revision:2,assessment_stale:false});
    expect((await c.query('SELECT resolution,basis,supersedes IS NOT NULL follows,detail ? \'consumptionRequestId\' linked FROM rockdev.lead_resolutions WHERE lead_id=$1 ORDER BY recorded_at',[first])).rows).toEqual([
      {resolution:'COMPLETED',basis:'FIRST_FIND',follows:false,linked:false},{resolution:'OPEN',basis:'PROGRESSIVE_REOPEN',follows:true,linked:true}]);
    expect(await count('opportunity_consumptions')).toBe(1);
    expect((await c.query('SELECT outcome,basis FROM rockdev.opportunity_outcomes WHERE object_id=$1',[first])).rows).toEqual([{outcome:null,basis:'LEAD_RESOLUTION'}]);
    expect(await shown()).toContain(first);

    // Further finds are discoveries of the area they lie in. None closes anything, and a repeat adds nothing.
    const two=place('BOULDER',at(10,60)),three=place('BOULDER',at(-20,20)),elsewhere=place('BOULDER',at(1050,50)),outside=place('BOULDER',at(500,50));
    for(const found of [two,three,elsewhere,outside,two])await consumeAreaOpportunities(c,found,true,true,now(),true);
    await settle(projection);
    expect(await count('opportunity_consumptions')).toBe(1);expect(await count('area_discoveries')).toBe(3);
    expect(await leadRow(c,first)).toMatchObject({resolution:'OPEN',discovery_count:3,searched_share:null});
    expect(await leadRow(c,second)).toMatchObject({resolution:'OPEN',discovery_count:1,searched_share:null});
    expect((await shown()).filter(id=>id===first||id===second)).toHaveLength(2);
    await c.query('SAVEPOINT kept');
    await expect(c.query('UPDATE rockdev.area_discoveries SET place_id=\'other\'')).rejects.toThrow('kept as it was recorded');
    await c.query('ROLLBACK TO SAVEPOINT kept');
    // Every found place is told where it came from, once.
    const attach=vi.fn(async()=>({}));
    await deliverOpportunityProvenance(c,{attachDiscoveryOrigins:attach} as unknown as ClimbingClient);
    await deliverOpportunityProvenance(c,{attachDiscoveryOrigins:attach} as unknown as ClimbingClient);
    expect(attach).toHaveBeenCalledTimes(4);
    expect(attach.mock.calls.map(call=>(call as unknown as [{placeId:string;origins:{leadId:string;scope:string}[]}])[0]).filter(sent=>sent.placeId===elsewhere.id)).toMatchObject([{origins:[{leadId:second,scope:'AREA'}]}]);

    // Three finds, and still nobody has said how much ground was looked at.
    expect((await service.dossier(first))!.exploration).toEqual({revision:2,dataCoverage:{share:null,status:'UNKNOWN',basis:null},processingCoverage:{share:null,status:'UNKNOWN',basis:null},
      searched:{share:null,status:'UNKNOWN',basis:null,squareMetres:null,patches:0},discoveries:3});
    const person=randomUUID(),other=randomUUID(),west=randomUUID(),middle=randomUUID(),whole=randomUUID();
    const searched=(id:string,body:Record<string,unknown>,who=person)=>service.recordSearched(who,id,{mutationId:randomUUID(),...body});
    const share=async(id:string)=>(await leadRow(c,id)).searched_share as number|null;
    // The western half.
    const sent={mutationId:randomUUID(),patchId:west,whole:false,geometry:rect(-50,0,0,100),searchedAt:'2026-12-20T10:00:00.000Z'};
    expect(await service.recordSearched(person,first,sent)).toMatchObject({replayed:false,patchId:west,leadId:first});
    expect(await share(first)).toBeCloseTo(0.5,3);
    // A second patch that overlaps the first and hangs out over the boundary: the overlap counts once, the overhang not at all.
    await searched(first,{patchId:middle,whole:false,geometry:rect(-25,-80,25,100)});
    expect(await share(first)).toBeCloseTo(0.75,3);
    expect(await service.recordSearched(person,first,sent)).toMatchObject({replayed:true,patchId:west});
    expect(await count('lead_searched_patches')).toBe(2);
    expect(await leadRow(c,first)).toMatchObject({searched_patches:2,resolution:'OPEN',discovery_count:3});
    await expect(searched(first,{patchId:randomUUID(),whole:false,geometry:rect(400,0,450,50)})).rejects.toMatchObject({status:409,code:'lead_patch_outside'});
    await expect(searched(first,{patchId:west,whole:true})).rejects.toMatchObject({status:409,code:'lead_patch_exists'});
    await expect(searched(rock,{patchId:randomUUID(),whole:true})).rejects.toMatchObject({status:409,code:'lead_has_no_area'});
    await expect(service.recordSearched(person,first,{mutationId:randomUUID(),patchId:randomUUID(),whole:true,geometry:rect(0,0,1,1)})).rejects.toThrow();
    const dossier=(await service.dossier(first))!;
    expect(dossier.exploration.searched).toMatchObject({status:'MEASURED',patches:2});expect(dossier.exploration.searched.share).toBeCloseTo(0.75,3);
    expect(dossier.searchedGround.map(patch=>[patch.id,patch.whole,patch.withdrawn,patch.explorationRevision,patch.actor])).toEqual(
      expect.arrayContaining([[west,false,false,2,'user:'+person],[middle,false,false,2,'user:'+person]]));
    expect(dossier.lead.searched.squareMetres!/dossier.lead.areaSquareMetres!).toBeGreaterThan(0);
    // Reads tell searched from unsearched ground.
    expect((await service.query({...view,exploration:'searched'})).leads.map(l=>l.id)).toEqual([first]);
    expect((await service.query({...view,exploration:'unsearched'})).leads.map(l=>l.id).sort()).toEqual([second,rock].sort());
    // Only the person who recorded a patch takes it back; it stays in the history.
    await expect(service.withdrawSearched(other,middle,{mutationId:randomUUID()})).rejects.toMatchObject({status:403,code:'lead_patch_not_yours'});
    await service.withdrawSearched(person,middle,{mutationId:randomUUID(),reason:'Drawn on the wrong slope'});
    expect(await share(first)).toBeCloseTo(0.5,3);
    expect((await service.dossier(first))!.searchedGround.find(patch=>patch.id===middle)).toMatchObject({withdrawn:true});
    await searched(second,{patchId:whole,whole:true},other);
    expect(await leadRow(c,second)).toMatchObject({searched_share:1,searched_patches:1,resolution:'OPEN'});

    // Completing is a decision, with the revision the person saw.
    const resolve=(id:string,resolution:string,revision:number,reason='')=>service.resolveLead(person,id,{mutationId:randomUUID(),expectedRevision:revision,resolution,reason});
    const revision=async(id:string)=>(await leadRow(c,id)).revision as number;
    await expect(resolve(first,'COMPLETED',1)).rejects.toMatchObject({status:409,code:'lead_changed'});
    await expect(resolve(rock,'COMPLETED',await revision(rock))).rejects.toMatchObject({status:409,code:'lead_not_an_area'});
    await expect(resolve(first,'OPEN',await revision(first))).rejects.toMatchObject({status:409,code:'lead_not_completed'});
    const completed=await resolve(first,'COMPLETED',await revision(first),'Walked all of it');
    expect(completed).toMatchObject({replayed:false,leadId:first});expect(completed.resolutionId).toBeTruthy();
    expect(await leadRow(c,first)).toMatchObject({resolution:'COMPLETED',discovery_count:3,searched_patches:1});
    expect(await shown()).not.toContain(first);
    // A completed area records no further finds and no further searched ground until someone opens it again.
    await consumeAreaOpportunities(c,place('BOULDER',at(30,30)),true,true,now(),true);
    expect(await count('area_discoveries')).toBe(3);
    await expect(searched(first,{patchId:randomUUID(),whole:true})).rejects.toMatchObject({status:409,code:'lead_not_open'});
    await resolve(first,'OPEN',await revision(first));
    expect(await leadRow(c,first)).toMatchObject({resolution:'OPEN',exploration_revision:3,discovery_count:3,searched_patches:1});
    expect(await shown()).toContain(first);

    // Busting records the negative outcome on the lead: no climbing place, no consumption, and no way back.
    const places=await count('climbing_cache');
    await resolve(second,'BUSTED',await revision(second),'Loose blocks, nothing to climb');
    expect(await leadRow(c,second)).toMatchObject({resolution:'BUSTED',discovery_count:1,searched_share:1,place_id:null});
    expect(await count('climbing_cache')).toBe(places);expect(await count('opportunity_consumptions')).toBe(1);
    expect((await c.query('SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=$1',[second])).rows).toEqual([{outcome:'BUSTED'}]);
    await expect(resolve(second,'OPEN',await revision(second))).rejects.toMatchObject({status:409,code:'lead_busted'});
    await expect(resolve(second,'BUSTED',await revision(second))).rejects.toMatchObject({status:409,code:'lead_not_open'});
    await consumeAreaOpportunities(c,place('BOULDER',at(1060,40)),true,true,now(),true);
    expect(await count('area_discoveries')).toBe(3);
    // The old screens read the same outcome, and the two busted switches are independent of each other.
    expect((await discovery.candidate((await candidateOf('second')).id,true))).toMatchObject({status:'BUSTED'});
    expect((await service.query(view)).leads.map(l=>l.id).sort()).toEqual([first,rock].sort());
    expect((await service.query({...view,busted:'true'})).leads.filter(l=>l.resolution==='BUSTED').map(l=>l.id)).toEqual([second]);
    await resolve(rock,'BUSTED',await revision(rock));
    expect((await service.query({...view,busted:'true',scope:'OBJECT'})).leads.map(l=>[l.id,l.resolution])).toEqual([[rock,'BUSTED']]);

    // Nothing is left to reopen, a later run changes nothing, and the leads agree with the opportunity map.
    expect((await projection.step()).reopened).toBe(0);
    await settle(projection);
    const report=await projection.report();
    expect(report.checks.filter(check=>!check.agrees)).toEqual([]);
    expect(report).toMatchObject({consistent:true,source:{areaFirstFinds:1,areaDiscoveries:3},
      outcomes:{reopenedFirstFinds:1,firstFindsStillClosed:0,areaDiscoveries:3,areaDiscoveriesNotKept:0,explicitResolutions:4,searchedPatches:2,leadsWithSearchedGround:2}});
    expect((await c.query('SELECT count(*)::int n FROM rockdev.lead_resolutions WHERE basis=\'PROGRESSIVE_REOPEN\'')).rows[0].n).toBe(1);
  }));

  it('confirms a single object as a new place or as a known one, through the owner of climbing places, once',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await publish(c,pool,'a',[direct('detected',at(2000)),{...area('bedrock',square(4000,100)),location:at(4050,50)}]);
    const projection=new LeadProjection(pool),discovery=new DiscoveryService(pool);
    await settle(projection);
    const records=new Map<string,ClimbingRecord>(),known=place('BOULDER',at(900)),cliff=place('CLIFF',at(950)),origins:unknown[]=[];
    records.set(known.id,known);records.set(cliff.id,cliff);
    const batch=vi.fn(async(_credential:string,request:{commands:{record:ClimbingRecord}[]})=>{const record=request.commands[0]!.record;records.set(record.id,record);return {records:[record],sequence:'1',replayed:false};});
    const editorRecord=vi.fn(async(_credential:string,id:string)=>{const record=records.get(id);if(!record)throw new ClimbingTransportError(404,'not_found');return record;});
    const editorPlace=vi.fn(async(_credential:string,id:string)=>({place:new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([...records.values()].map(record=>({record,updatedAt:new Date().toISOString()})),new Map(),'1')).place(id)}));
    const attachDiscoveryOrigins=vi.fn(async(input:unknown)=>{origins.push(input);});
    const owner={batch,editorRecord,editorPlace,attachDiscoveryOrigins} as unknown as ClimbingClient;
    const service=new LeadService(pool,{owner,candidate:id=>discovery.candidate(id,true)}),ann=randomUUID();
    await c.query('SET LOCAL ROLE rockdev_api');
    const report=(east:number,extra:Record<string,unknown>={})=>({mutationId:randomUUID(),target:'BOULDER',scope:'OBJECT',geometry:at(east),uncertaintyMetres:5,certainty:'SEEN',note:'Block by the path',...extra});
    const refused=async(work:Promise<unknown>,code:string)=>expect(await work.then(()=>null,error=>error.code)).toBe(code);

    // A lead a person reported: the place is made by the owner, at the lead's position, and is told where it came from.
    const seen=await service.report(ann,report(0)),evidenceId=(await c.query('SELECT evidence_id FROM rockdev.lead_evidence_links WHERE lead_id=$1',[seen.leadId])).rows[0].evidence_id;
    const confirmation={mutationId:randomUUID(),expectedRevision:seen.revision,place:{mode:'CREATE',name:'Bloco do Caminho'},evidenceIds:[evidenceId],note:'Solid granite'};
    await refused(service.confirm(ann,'credential',seen.leadId,{...confirmation,expectedRevision:seen.revision+1}),'lead_changed');
    await refused(service.confirm(ann,'credential',seen.leadId,{...confirmation,evidenceIds:[randomUUID()]}),'lead_evidence_not_in_use');
    expect(batch).not.toHaveBeenCalled();
    const confirmed=await service.confirm(ann,'credential',seen.leadId,confirmation);
    expect(confirmed).toMatchObject({operation:'confirm',replayed:false,leadId:seen.leadId,placeCreated:true});
    const made=records.get(confirmed.placeId!)!;
    expect(made).toMatchObject({kind:'BOULDER',name:'Bloco do Caminho',spatial:{point:at(0)}});
    expect(await leadRow(c,seen.leadId)).toMatchObject({resolution:'CONFIRMED',place_id:made.id,discovery_count:1});
    expect((await c.query('SELECT resolution,basis,place_id,place_kind,detail FROM rockdev.lead_resolutions WHERE lead_id=$1',[seen.leadId])).rows).toEqual([
      {resolution:'CONFIRMED',basis:'CONVERSION',place_id:made.id,place_kind:'BOULDER',detail:expect.objectContaining({evidenceIds:[evidenceId],note:'Solid granite',name:'Bloco do Caminho'})}]);
    expect(origins).toEqual([{placeId:made.id,origins:[expect.objectContaining({leadId:seen.leadId,leadKind:'OPPORTUNITY',scope:'DIRECT',target:'BOULDER',outcome:'SUCCEEDED',sourceOwner:'ROCKDEV',pipeline:'HUMAN_REPORT'})]}]);
    expect((await c.query('SELECT delivered_at IS NOT NULL delivered FROM rockdev.lead_origin_outbox')).rows).toEqual([{delivered:true}]);
    // The same request again answers the same and makes nothing; a different one finds the lead closed.
    expect(await service.confirm(ann,'credential',seen.leadId,confirmation)).toMatchObject({replayed:true,placeId:made.id});
    expect(batch).toHaveBeenCalledTimes(1);expect(origins).toHaveLength(1);
    await refused(service.confirm(ann,'credential',seen.leadId,{...confirmation,mutationId:randomUUID(),expectedRevision:confirmed.revision}),'lead_not_open');
    // An answer lost after the owner made the place: the second attempt finds the place and finishes the receipt.
    const lost=await service.report(ann,report(300)),lostRequest={mutationId:randomUUID(),expectedRevision:lost.revision,place:{mode:'CREATE',name:'Bloco Perdido'}};
    attachDiscoveryOrigins.mockRejectedValueOnce(new Error('owner away'));
    const lostReceipt=await service.confirm(ann,'credential',lost.leadId,lostRequest);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.lead_origin_outbox WHERE delivered_at IS NULL')).rows[0].n).toBe(1);
    await deliverLeadOrigins(c,owner);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.lead_origin_outbox WHERE delivered_at IS NULL')).rows[0].n).toBe(0);
    expect(origins.at(-1)).toMatchObject({placeId:lostReceipt.placeId});

    // The catalogue already has it: only a person says so, and only for a place of the same kind.
    const same=await service.report(ann,report(600)),link={mutationId:randomUUID(),expectedRevision:same.revision,place:{mode:'LINK',placeId:known.id}};
    await refused(service.confirm(ann,'credential',same.leadId,{...link,place:{mode:'LINK',placeId:cliff.id}}),'lead_place_mismatch');
    await refused(service.confirm(ann,'credential',same.leadId,{...link,place:{mode:'LINK',placeId:randomUUID()}}),'not_found');
    expect(await service.confirm(ann,'credential',same.leadId,link)).toMatchObject({placeId:known.id,placeCreated:false,replayed:false});
    expect(await leadRow(c,same.leadId)).toMatchObject({resolution:'ALREADY_KNOWN',place_id:known.id});
    expect((await c.query("SELECT basis,detail->>'linkedBy' by FROM rockdev.lead_resolutions WHERE lead_id=$1",[same.leadId])).rows).toEqual([{basis:'LINK',by:'PERSON'}]);
    expect(batch).toHaveBeenCalledTimes(2);

    // A lead that came from an opportunity is converted by the opportunity's writer: one consumption, one place.
    const detected=(await c.query("SELECT l.id,l.revision,l.legacy_object_id FROM rockdev.leads l WHERE l.legacy_object_id IS NOT NULL AND l.scope='OBJECT'")).rows[0];
    const convert={mutationId:randomUUID(),expectedRevision:detected.revision,place:{mode:'CREATE',name:'Detected block'}};
    const converted=await service.confirm(ann,'credential',detected.id,convert);
    expect(converted).toMatchObject({placeCreated:true,replayed:false});
    expect((await c.query('SELECT outcome,place_id,request_id FROM rockdev.opportunity_consumptions WHERE object_id=$1',[detected.legacy_object_id])).rows).toEqual([{outcome:'SUCCEEDED',place_id:converted.placeId,request_id:convert.mutationId}]);
    expect(await leadRow(c,detected.id)).toMatchObject({resolution:'CONFIRMED',place_id:converted.placeId});
    expect((await c.query('SELECT basis,source_table FROM rockdev.lead_resolutions WHERE lead_id=$1',[detected.id])).rows).toEqual([{basis:'CONVERSION',source_table:'opportunity_consumptions'}]);
    expect(await service.confirm(ann,'credential',detected.id,convert)).toMatchObject({replayed:true,placeId:converted.placeId});
    expect(batch).toHaveBeenCalledTimes(3);
    // The opportunity map no longer offers it.
    expect((await discovery.candidate((await c.query('SELECT id FROM rockdev.discovery_candidates WHERE object_id=$1',[detected.legacy_object_id])).rows[0].id,true))?.candidateId).toBeDefined();
    expect((await service.query(view)).leads.map(l=>l.id)).not.toContain(detected.id);

    // An area is never confirmed, and without the owner nothing is.
    const bedrock=(await c.query("SELECT id,revision FROM rockdev.leads WHERE scope='AREA'")).rows[0];
    await refused(service.confirm(ann,'credential',bedrock.id,{mutationId:randomUUID(),expectedRevision:bedrock.revision,place:{mode:'CREATE',name:'No'}}),'lead_not_an_object');
    await refused(new LeadService(pool).confirm(ann,'credential',bedrock.id,{mutationId:randomUUID(),expectedRevision:bedrock.revision,place:{mode:'CREATE',name:'No'}}),'climbing_unavailable');

    // Searched ground comes back as shapes for the map; a withdrawn patch does not.
    const whole=randomUUID(),part=randomUUID();
    const first=await service.recordSearched(ann,bedrock.id,{mutationId:randomUUID(),patchId:part,whole:false,geometry:square(4000,50),note:''});
    await service.recordSearched(ann,bedrock.id,{mutationId:randomUUID(),patchId:whole,whole:true,note:''});
    const box={west:'-10',south:'39',east:'-7',north:'41'};
    expect((await service.searchedGround(box)).patches.map(p=>[p.id,p.whole,p.geometry.type]).sort()).toEqual([[part,false,'MultiPolygon'],[whole,true,'Polygon']].sort());
    await service.withdrawSearched(ann,part,{mutationId:randomUUID(),reason:''});
    expect((await service.searchedGround(box)).patches.map(p=>p.id)).toEqual([whole]);
    expect((await service.searchedGround({west:'10',south:'39',east:'11',north:'41'})).patches).toEqual([]);
    expect(first.patchId).toBe(part);
    expect((await projection.report()).checks.filter(check=>!check.agrees)).toEqual([]);
  }));

  it('sorts by each offered order with unknown values last, and pages without repeating or skipping',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await c.query('SET LOCAL ROLE rockdev_api');
    const detection=(east:number,score:number,height:number|null)=>evidence({kind:'DETECTION',source:'FIXTURE_LIDAR',detector:'object',geometry:at(east),score,binding:{edition:'e'+east},
      summary:height===null?{}:{metrics:{heightMetres:height,areaSquareMetres:height*4,faceSlopeDegrees:70}}});
    for(const [east,score,height] of [[0,0.9,2.5],[500,0.5,5],[1000,0.7,null],[1500,0.3,8]] as const)await reconcileEvidence(c,detection(east,score,height));
    const service=new LeadService(pool),order=async(extra:Record<string,string>)=>(await service.query({...view,...extra})).leads.map(l=>Math.round((l.location.coordinates[0]+8.5)*85_000));
    expect(await order({sort:'CONFIDENCE'})).toEqual([0,1000,500,1500]);
    expect(await order({sort:'HEIGHT'})).toEqual([1500,500,0,1000]);
    expect(await order({sort:'AREA'})).toEqual([1500,500,0,1000]);
    // Least uncertain first: the detection that measured nothing comes last.
    expect((await order({sort:'UNCERTAINTY'})).at(-1)).toBe(1000);
    expect(await order({sort:'DISTANCE',nearLongitude:String(at(1400).coordinates[0]),nearLatitude:'40'})).toEqual([1500,1000,500,0]);
    expect(await order({sort:'DEFAULT'})).toHaveLength(4);expect((await order({sort:'POTENTIAL'}))[0]).toBe(0);
    expect(await order({minimumHeightMetres:'4'})).toHaveLength(2);
    expect(await order({evidence:'detected'})).toHaveLength(4);expect(await order({evidence:'imported'})).toHaveLength(0);
    expect(await order({sources:'FIXTURE_LIDAR',target:'BOULDER',scope:'OBJECT'})).toHaveLength(4);expect(await order({sources:'OSM_FEATURES'})).toHaveLength(0);
    const seen:string[]=[];let cursor:string|null|undefined;
    do{const page=await service.query({...view,sort:'CONFIDENCE',limit:'3',...(cursor?{cursor}:{})});seen.push(...page.leads.map(l=>l.id));cursor=page.nextCursor;}while(cursor);
    expect(new Set(seen).size).toBe(4);expect(seen).toHaveLength(4);
    await expect(service.query({...view,cursor:'nonsense'})).rejects.toMatchObject({status:400,code:'lead_cursor_invalid'});
    // A view across the antimeridian still finds what is in it.
    expect((await service.query({west:'170',south:'39',east:'-7',north:'41'})).leads).toHaveLength(4);
    expect((await service.query({west:'170',south:'39',east:'-9',north:'41'})).leads).toHaveLength(0);
  }));
});
