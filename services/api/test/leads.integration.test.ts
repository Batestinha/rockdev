import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import pg,{type PoolClient} from 'pg';
import {publishCandidateImport,candidatePipelineSettings,updateCandidatePipeline} from '../src/rockdev/candidate-import-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {consumeAreaOpportunities} from '../src/rockdev/opportunity-consumption.js';
import {reviewOpportunity} from '../src/rockdev/opportunity-review.js';
import {applyClimbingReplica} from '../src/rockdev/climbing-cache.js';
import {LeadProjection} from '../src/rockdev/lead-projection.js';
import {LeadService} from '../src/rockdev/lead-service.js';
import {reconcileEvidence,refreshLeads} from '../src/rockdev/lead-reconciliation.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import type {DatabasePool} from '../src/database.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const view={west:'-10',south:'39',east:'-7',north:'41'};
const at=(east:number,north=0)=>({type:'Point' as const,coordinates:[-8.5+east/85_000,40+north/111_000] as [number,number]});
const square=(east:number,size:number)=>{const a=at(east).coordinates,b=at(east+size,size).coordinates;
  return {type:'Polygon' as const,coordinates:[[[a[0],a[1]],[b[0],a[1]],[b[0],b[1]],[a[0],b[1]],[a[0],a[1]]]]};};
const place=(kind:'BOULDER'|'CLIFF',point=at(0)):ClimbingRecord=>ClimbingRecordSchema.parse({id:randomUUID(),revision:1,kind,name:'Known '+kind.toLowerCase(),description:'',parentId:null,
  stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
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
