import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import type {PriorityRule} from '@topomare/rockdev-contracts';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {requestManualDiscoveryScans} from '../src/rockdev/discovery-scan-controls.js';
import {resolvePrioritySelection,previewPrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {previewPriorityRules,advancePriorityEvaluation,applyPriorityRules,priorityRulesStatus,freezeAcquisitionPriority,importPriorityRegion} from '../src/rockdev/discovery-priority-service.js';
const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,image=`sha256:${'f'.repeat(64)}`;
async function polygon(c:PoolClient,b:number[]) {return (await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',b)).rows[0]!.g;}
async function survey(c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0],bounds=[0,0,16000,8000]) {
  const actor=randomUUID(),id=randomUUID(),g=await polygon(c,bounds),sha=discoveryDigest(g);
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[id,JSON.stringify(g),sha,actor]);
  await new NationalAcquisitionService(pool).start(actor,{boundaryId:id,configuration:{maximumQueuedCells:1,maximumDownloadBytes:1024**3}});
  await c.query("UPDATE rockdev.national_processing_control SET paused=false WHERE territory='MAINLAND'");
  return actor;
}
async function source(c:PoolClient,service:DiscoveryService,b=[0,0,512,512],priority=0) {
  const sourceId=randomUUID();await service.register({source:{sourceId,sourceVersion:'fixture',nativeCrs:'EPSG:3763',resolutionMetres:.5,analysisAllowed:true,license:'Fixture',attribution:'Fixture',
    assets:[{fileName:'fixture.tif',sha256:discoveryDigest(b),byteSize:100,metricBounds:b}]},geography:await polygon(c,b),modality:'LIDAR',territory:'MAINLAND',priority},null);
  return (await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN' AND payload->'terrain'->'source'->>'sourceId'=$1 ORDER BY queued_at,id",[sourceId])).rows;
}
function service(pool:ConstructorParameters<typeof DiscoveryService>[0]) {const s=new DiscoveryService(pool,{imageDigest:image});vi.spyOn(s.learning,'schedule').mockResolvedValue({} as never);return s;}
async function evaluateRules(c:PoolClient,pool:ConstructorParameters<typeof DiscoveryService>[0],actor:string,rules:PriorityRule[]) {
  const revision=(await previewPriorityRules(pool,actor,{requestId:randomUUID(),expectedRevision:0,rules})).revision;
  const s=service(pool),work=await s.claim();expect(work?.kind).toBe('REFRESH_PRIORITIES');if(work?.kind!=='REFRESH_PRIORITIES')throw Error('Expected evaluation');
  let result;do{result=await advancePriorityEvaluation(pool,{jobId:work.jobId,leaseId:work.leaseId});
    await s.heartbeat(work.jobId,work.leaseId,{stage:'PRIORITY_RULES',completedSteps:result.evaluated,totalSteps:Math.max(1,result.total)});
  }while(!result.complete);
  await s.publish({jobId:work.jobId,leaseId:work.leaseId,workSha256:work.workSha256,receipt:{schemaVersion:1,contract:'topomare.rockdev.priority-evaluation.v1',status:'COMPLETED',
    revision,evaluated:result.evaluated,total:result.total,imageDigest:image,resources:{wallSeconds:1,peakRssMiB:100,cpuThreads:1}}});
  await applyPriorityRules(pool,actor,{revision,expectedRevision:0});return revision;
}
describe.skipIf(!file)('priority lifecycle, selection and rule scheduling',()=>{
  it.skipIf(!process.env.ROCKDEV_PROGRESS_BOUNDARY_FIXTURE)('evaluates the mainland grid in resumable bounded batches',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),boundary=randomUUID(),geometry=JSON.parse(await readFile(process.env.ROCKDEV_PROGRESS_BOUNDARY_FIXTURE!,'utf8')),hash=discoveryDigest(geometry);
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_GeomFromGeoJSON($2)),$3,$3,$4,clock_timestamp())`,[boundary,JSON.stringify(geometry),hash,actor]);
      await new NationalAcquisitionService(pool).start(actor,{boundaryId:boundary,configuration:{maximumQueuedCells:25,maximumDownloadBytes:1024**3}});
      const started=performance.now();
      const revision=await evaluateRules(c,pool,actor,[{id:randomUUID(),name:'Available data',enabled:true,adjustment:10,match:'ALL',conditions:[{kind:'DATA_READY',value:true}]}]);
      const status=await priorityRulesStatus(pool,revision);expect(status.evaluation.total).toBeGreaterThan(300000);expect(status.evaluation.evaluated).toBe(status.evaluation.total);
      console.log(JSON.stringify({mainlandPriorityMilliseconds:Math.round(performance.now()-started),cells:status.evaluation.total}));
    });
  },600000);
  it('orders manual requests before park, classified areas and outward bands, preserving retry progress',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,8192,1024]),plan=randomUUID(),s=service(pool);
      await c.query("INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,'{}',$3)",[plan,discoveryDigest(plan),actor]);
      for(const [x,phase,band] of [[0,2,2],[1,1,0],[2,0,0],[3,2,1],[4,2,3]])
        await c.query("INSERT INTO rockdev.discovery_geographic_cells VALUES($1,$2,0,$3,$4,'{}')",[plan,x,phase,band]);
      await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[plan]);
      const jobs=[...await source(c,s,[0,0,512,512],100),...await source(c,s,[512,0,2560,512])];
      const byX=(x:number)=>jobs.find(j=>j.payload.terrain.cell.bounds[0]===x*512)!;
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY'");
      await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:4,y:0}]});
      const manual=await s.claim('foreground');expect(manual?.jobId).toBe(byX(4).id);
      await c.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE id=$1",[manual!.jobId]);
      const park=await s.claim();expect(park?.jobId).toBe(byX(2).id);
      expect((await c.query('SELECT decision FROM rockdev.discovery_priority_job_decisions WHERE job_id=$1',[park!.jobId])).rows[0].decision.geographic).toMatchObject({phase:0,band:0});
      // Backoff on unfinished park work permits useful classified-area work.
      await c.query("UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL,retry_after=clock_timestamp()+interval '1 hour' WHERE id=$1",[park!.jobId]);
      const classified=await s.claim();expect(classified?.jobId).toBe(byX(1).id);
      await c.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE id=$1",[classified!.jobId]);
      const outward=await s.claim();expect(outward?.jobId).toBe(byX(3).id);
      await c.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE id=$1",[outward!.jobId]);
      await c.query('UPDATE rockdev.discovery_jobs SET retry_after=clock_timestamp() WHERE id=$1',[park!.jobId]);
      expect((await s.claim())?.jobId).toBe(park!.jobId);
    });
  },60000);
  it('admits a park download ahead of a lower geographic backlog without promoting neighbouring scan cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,24000,8000]),plan=randomUUID(),s=service(pool);
      await c.query("INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,'{}',$3)",[plan,discoveryDigest(plan),actor]);
      await c.query("INSERT INTO rockdev.discovery_geographic_cells VALUES($1,16,0,0,0,'{ARRABIDA}'),($1,17,0,1,0,'{SNAC}')",[plan]);
      for(const [x,phase] of [[0,2],[1,0],[2,1]])await c.query('INSERT INTO rockdev.discovery_geographic_acquisitions VALUES($1,$2,0,$3)',[plan,x,{planId:plan,phase,band:0,regions:[]}]);
      await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[plan]);
      await source(c,s,[0,0,7680,4096],100);
      const previews:number[][]=[];
      const dgt={requestPreview:async(_actor:string,input:{mutationId:string;geometry:unknown},cell:{x:number;y:number})=>{
        previews.push([cell.x,cell.y]);const id=randomUUID();
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
          VALUES($1,$2,$3,$4,ST_GeomFromGeoJSON($5),'["MDT_50CM","ORTOS_2025"]')`,[id,input.mutationId,actor,discoveryDigest(input),JSON.stringify(input.geometry)]);
        return {previewId:id};}};
      const acquisition=new NationalAcquisitionService(pool,dgt as never);
      expect(await acquisition.pending()).toBe(true);await acquisition.advance();expect(previews).toEqual([[1,0]]);
      const frozen=(await c.query('SELECT cell_x,decision FROM rockdev.discovery_priority_acquisition_cells WHERE cell_y=0 AND cell_x IN (16,17) ORDER BY cell_x')).rows;
      expect(frozen.map(r=>r.decision.geographic.phase)).toEqual([0,1]);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='COMPLETED' WHERE cell_x=1 AND cell_y=0");
      const [park,neighbour]=await source(c,s,[8192,0,9216,512]);
      const ordered=[park,neighbour].sort((a,b)=>a.payload.terrain.cell.bounds[0]-b.payload.terrain.cell.bounds[0]);
      expect(await acquisition.pending()).toBe(false);
      expect((await s.claim())?.jobId).toBe(ordered[0].id);
      await c.query("UPDATE rockdev.discovery_jobs SET state='SKIPPED',lease_id=NULL,lease_until=NULL WHERE id=$1",[ordered[0].id]);
      expect((await s.claim())?.jobId).toBe(ordered[1].id);
    });
  },60000);
  it('keeps a mainland-sized geographic admission check within the host read deadline',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,320000,320000]),plan=randomUUID();
      await c.query("INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,'{}',$3)",[plan,discoveryDigest(plan),actor]);
      await c.query("INSERT INTO rockdev.discovery_geographic_cells VALUES($1,14,7,0,0,'{ARRABIDA}')",[plan]);
      // Reproduce the production failure: a national grid and an unanalyzed
      // singleton control row, not just a national acquisition table.
      await c.query(`INSERT INTO rockdev.discovery_geographic_cells
        SELECT $1::uuid,x,y,2,100,'{}' FROM generate_series(0,599) x CROSS JOIN generate_series(0,599) y
        WHERE (x,y)<>(14,7)`,[plan]);
      await c.query(`INSERT INTO rockdev.discovery_geographic_acquisitions
        SELECT $1::uuid,cell_x,cell_y,jsonb_build_object('planId',$1::text,'phase',CASE WHEN cell_x=0 AND cell_y=0 THEN 0 ELSE 1 END,'band',0,'regions','[]'::jsonb)
        FROM rockdev.national_acquisition_cells`,[plan]);
      await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[plan]);
      await source(c,service(pool),[0,0,7680,4096]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.national_acquisition_cells')).rows[0].n).toBeGreaterThan(1500);
      await c.query('SET LOCAL statement_timeout=1500');
      expect(await new NationalAcquisitionService(pool).pending()).toBe(false);
    });
  },120000);
  it('uses measured geological proportions and real boundary shapes, preserving Unknown inputs',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool),snapshot=randomUUID();
      await c.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata,active)
        VALUES($1,$1,'fixture',$2,'{"scaleDenominator":50000}',true)`,[snapshot,discoveryDigest(snapshot)]);
      for(const [name,bounds] of [['granite',[0,0,307,512]],['clay',[307,0,512,512]]] as const)
        await c.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
          VALUES($1,$2,ST_Multi(ST_GeomFromGeoJSON($3)),$4)`,[snapshot,name,JSON.stringify(await polygon(c,[...bounds])),{normalized:{representativeLithology:name}}]);
      const rule:PriorityRule={id:randomUUID(),name:'Granite',enabled:true,adjustment:30,match:'ALL',conditions:[{kind:'GEOLOGY',field:'LITHOLOGY',value:'granite',minimumPercent:50}]};
      const evaluate=async(x:number,y:number,rules:PriorityRule[]) => (await c.query('SELECT rockdev.discovery_priority_evaluate($1,$2,$3) d',[x,y,JSON.stringify(rules)])).rows[0]!.d;
      expect(await evaluate(0,0,[rule])).toMatchObject({score:30,unknownRules:[]});
      expect(await evaluate(0,0,[{...rule,conditions:[{...rule.conditions[0] as Extract<PriorityRule['conditions'][number],{kind:'GEOLOGY'}>,minimumPercent:70}]}])).toMatchObject({score:0,unknownRules:[]});
      expect(await evaluate(1,0,[rule])).toMatchObject({score:0,unknownRules:[rule.id]});
      const shape=(await c.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_GeomFromText('POLYGON((0 0,1024 0,1024 512,512 512,512 1024,0 1024,0 0))',3763),4326))::jsonb g`)).rows[0].g;
      const region=await importPriorityRegion(pool,actor,{name:'L-shaped district',source:'Synthetic fixture',geometry:shape});
      const boundaryRule:PriorityRule={...rule,id:randomUUID(),conditions:[{kind:'ADMIN_AREA',snapshotId:region.id,featureId:region.id,name:region.name}]};
      expect(await evaluate(0,1,[boundaryRule])).toMatchObject({score:30});expect(await evaluate(1,1,[boundaryRule])).toMatchObject({score:0,unknownRules:[]});
      const unknown:PriorityRule['conditions'][number]={kind:'TERRAIN',metric:'SLOPE',minimum:0,maximum:30};
      expect(await evaluate(0,0,[{...rule,match:'ANY',conditions:[unknown,...rule.conditions]}])).toMatchObject({score:30,unknownRules:[]});
      expect(await evaluate(0,0,[{...rule,conditions:[unknown,...rule.conditions]}])).toMatchObject({score:0,unknownRules:[rule.id]});
    });
  });
  it('resolves the native grid without coverage features or a cell cap and previews terminal cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await survey(c,pool);const g=await polygon(c,[1,1,1023,1023]);
      const selection=await resolvePrioritySelection(pool,{geometry:g});expect(selection.cells.map(c=>`${c.x}:${c.y}`)).toEqual(['0:0','0:1','1:0','1:1']);
      const point=(await c.query('SELECT ST_X(g) x,ST_Y(g) y FROM (SELECT ST_Transform(ST_SetSRID(ST_Point(512,256),3763),4326) g) q')).rows[0]!;
      expect((await resolvePrioritySelection(pool,{point:[point.x,point.y]})).cells).toHaveLength(1);
      const large=await resolvePrioritySelection(pool,{geometry:await polygon(c,[1,1,15999,7999])});expect(large.oversized).toBe(false);expect(large.limit).toBeNull();expect(large.cells).toHaveLength(large.count);expect(large.count).toBeGreaterThan(100);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY'");
      expect((await previewPrioritySelection(pool,[{x:0,y:0}])).cells[0]).toMatchObject({needs:'EXCLUDED',status:{state:'NO_DATA'}});
    });
  });
  it('promotes a missing-data request over the automatic backlog without waiting for it to drain',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool),s=service(pool);await source(c,s,[0,0,7680,4096],100);
      expect(Number((await c.query("SELECT count(*) n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.n)).toBeGreaterThan(100);
      await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:20,y:1}]});
      const previews:number[][]=[];
      const dgt={requestPreview:async(_actor:string,input:{mutationId:string;geometry:unknown},cell:{x:number;y:number})=>{
        previews.push([cell.x,cell.y]);const id=randomUUID();
        await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys)
          VALUES($1,$2,$3,$4,ST_GeomFromGeoJSON($5),'["MDT_50CM","ORTOS_2025"]')`,[id,input.mutationId,actor,discoveryDigest(input),JSON.stringify(input.geometry)]);
        return {previewId:id};}};
      const acquisition=new NationalAcquisitionService(pool,dgt as never);
      expect(await acquisition.pending()).toBe(true);await acquisition.advance();expect(previews).toEqual([[1,0]]);
    });
  });
  it.each(['manual','automatic-aged','automatic-geographic'])('retains publication priority after scan completion and takes other work during retry backoff (%s)',async(mode)=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool),s=service(pool);await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY'");
      await source(c,s,mode==='manual'?[512,0,8192,8192]:[512,0,1024,512],mode==='manual'?100:50);
      let [scan]=await source(c,s,[0,0,512,512],mode==='manual'?0:50);
      if(mode==='automatic-aged')for(const original of (await c.query("SELECT * FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows){
        const payload={...original.payload,configuration:{...original.payload.configuration,fixtureAgeRun:true}},hash=discoveryDigest({kind:'SCAN',payload}),id=randomUUID();
        await c.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED' WHERE id=$1",[original.id]);
        await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,queued_at)
          VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',50,clock_timestamp()-interval '2 hours')`,[id,hash,payload]);
        if(original.id===scan.id)scan={...original,id,payload};
      }
      if(mode==='automatic-geographic'){
        const plan=randomUUID();await c.query("INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,'{}',$3)",[plan,discoveryDigest(plan),actor]);
        await c.query("INSERT INTO rockdev.discovery_geographic_cells VALUES($1,0,0,0,0,'{ARRABIDA}'),($1,1,0,1,0,'{SNAC}')",[plan]);
        await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[plan]);
      }
      const artifact={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:100,mediaType:'image/tiff'};
      await c.query("UPDATE rockdev.discovery_jobs SET state='COMPLETED',completed_at=clock_timestamp() WHERE id=$1",[scan.id]);
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,true)',[randomUUID(),scan.id,discoveryDigest(artifact),{artifacts:[artifact],imageDigest:image}]);
      const before=Number((await c.query("SELECT count(*) n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.n);
      if(mode==='manual')await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:0,y:0}]});
      expect((await previewPrioritySelection(pool,[{x:0,y:0}])).cells[0]?.status.state).toBe('WAITING_PUBLICATION');
      expect(Number((await c.query("SELECT count(*) n FROM rockdev.discovery_jobs WHERE kind='SCAN'")).rows[0]!.n)).toBe(before);
      const publication=await s.claim(mode==='manual'?'foreground':'background');expect(publication?.kind).toBe('PUBLISH_MAP_LAYERS');if(publication?.kind!=='PUBLISH_MAP_LAYERS')throw Error('Expected selected publication');
      expect(publication.payload.scanJobId).toBe(scan.id);
      expect((await previewPrioritySelection(pool,[{x:0,y:0}])).cells[0]?.status.state).toBe('PUBLISHING');
      await s.failed(publication.jobId,publication.leaseId,'FIXTURE_PUBLICATION_RETRY');
      const next=await s.claim();expect(next?.kind).toBe('SCAN');
      expect((await previewPrioritySelection(pool,[{x:0,y:0}])).cells[0]?.status).toMatchObject({state:'WAITING_PUBLICATION',reason:'FIXTURE_PUBLICATION_RETRY'});
      await c.query("UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL WHERE id=$1",[next!.jobId]);
      await c.query("UPDATE rockdev.discovery_jobs SET retry_after='epoch' WHERE id=$1",[publication.jobId]);
      expect((await s.claim(mode==='manual'?'foreground':'background'))?.jobId).toBe(publication.jobId);
    });
  },15_000);
  it.each(['same','higher','retry','incompatible','older-request'])('uses an efficient continuation only when eligible and priority permits (%s)',async(mode)=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool);await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY'");const s=service(pool);
      const [fresh]=await source(c,s,[512,0,1024,512],mode==='higher'?100:50),[partial]=await source(c,s,[0,0,512,512],50);
      const checkpoint={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:100,mediaType:'application/json'};
      await c.query('UPDATE rockdev.discovery_jobs SET checkpoint=$2,retry_after=CASE WHEN $3 THEN clock_timestamp()+interval \'1 hour\' ELSE retry_after END WHERE id=$1',[partial.id,checkpoint,mode==='retry']);
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,false)',[randomUUID(),partial.id,discoveryDigest(checkpoint),{checkpoint,imageDigest:mode==='incompatible'?`sha256:${'b'.repeat(64)}`:image}]);
      if(mode==='older-request'){
        await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:1,y:0}]});
        await requestManualDiscoveryScans(pool,actor,{requestId:randomUUID(),cells:[{x:0,y:0}]});
      }
      expect((await s.claim(mode==='older-request'?'foreground':'background'))?.jobId).toBe(mode==='same'?partial.id:fresh.id);
    });
  });
  it('previews rules without changing priority, propagates the winning area score without promoting neighbours, and freezes started work',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,8192,1024]);const s=service(pool),jobs=await source(c,s,[0,0,1536,512]);
      const target=jobs.find(j=>j.payload.terrain.cell.bounds[0]===512)!,other=jobs.find(j=>j.payload.terrain.cell.bounds[0]===0)!;
      const rules:PriorityRule[]=[{id:randomUUID(),name:'Chosen area',enabled:true,adjustment:80,match:'ALL',conditions:[{kind:'AREA',name:'Cell 1',geometry:await polygon(c,[513,1,1023,511])}]},
        {id:randomUUID(),name:'Unknown terrain',enabled:true,adjustment:100,match:'ALL',conditions:[{kind:'TERRAIN',metric:'SLOPE',minimum:10,maximum:30}]}];
      await c.query('SET LOCAL ROLE rockdev_api');
      const revision=await evaluateRules(c,pool,actor,rules),status=await priorityRulesStatus(pool,revision);
      expect(status.evaluation.unknown).toBeGreaterThan(0);expect(status.matches.find(m=>m.id===rules[0]!.id)?.matched).toBe(1);
      const scores=(await c.query('SELECT id,rockdev.discovery_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=ANY($1::uuid[])',[[target.id,other.id]])).rows;
      expect(scores.find(r=>r.id===target.id)?.p.score).toBe(80);expect(scores.find(r=>r.id===other.id)?.p.score).toBe(0);
      const area=(await c.query('SELECT a.id,rockdev.discovery_acquisition_priority(a) p FROM rockdev.national_acquisition_cells a WHERE cell_x=0 AND cell_y=0')).rows[0]!;
      expect(area.p.score).toBe(80);await freezeAcquisitionPriority(pool,area.id);
      await c.query("UPDATE rockdev.national_acquisition_cells SET state='EMPTY'");
      expect((await s.claim())?.jobId).toBe(target.id);
      await c.query('UPDATE rockdev.discovery_priority_control SET effective_revision=0');
      expect((await c.query('SELECT rockdev.discovery_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=$1',[target.id])).rows[0]!.p).toMatchObject({score:80,frozen:true});
      expect((await c.query('SELECT rockdev.discovery_acquisition_priority(a) p FROM rockdev.national_acquisition_cells a WHERE id=$1',[area.id])).rows[0]!.p.score).toBe(80);
    });
  },60000);
  it('refreshes data availability rules when a new source registers',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,1024,1024]);
      await evaluateRules(c,pool,actor,[{id:randomUUID(),name:'Data available',enabled:true,adjustment:25,match:'ALL',conditions:[{kind:'DATA_READY',value:true}]}]);
      const [job]=await source(c,service(pool));
      expect((await c.query('SELECT rockdev.discovery_job_priority(j) p FROM rockdev.discovery_jobs j WHERE id=$1',[job.id])).rows[0].p).toMatchObject({score:25,source:'RULES',frozen:false});
    });
  });
});
