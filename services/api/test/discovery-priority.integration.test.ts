import {queueNativeFixture} from './native-scanner-fixture.js';
import {selectFixtureCells} from './scanning-selection-fixture.js';
import {commandScanningSelection,prepareScanningSelectionBatch} from '../src/rockdev/scanning-selection-service.js';
import {randomUUID} from 'node:crypto';
import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import type {PriorityRule} from '@topomare/rockdev-contracts';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {NationalAcquisitionService} from '../src/rockdev/national-acquisition-service.js';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {resolvePrioritySelection,previewPrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {previewPriorityRules,importPriorityRegion} from '../src/rockdev/discovery-priority-service.js';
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
function service(pool:ConstructorParameters<typeof DiscoveryService>[0]) {const s=new DiscoveryService(pool,{imageDigest:image});vi.spyOn(s.learning,'schedule').mockResolvedValue({} as never);return s;}
describe.skipIf(!file)('explicit selection priority and retained rule evidence',()=>{
  it('bounds preparation of a large explicit selection and rejects retired automatic rule evaluation',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,32768,8192]),id=randomUUID();
      let r=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:'Large selected grid',kind:'FRESH',filters:{geology:true,settlements:true}});
      r=await commandScanningSelection(pool,actor,{action:'ADD_GEOMETRY',requestId:randomUUID(),selectionId:id,expectedRevision:r.selection.revision,geometry:await polygon(c,[1,1,32767,8191])});
      expect(r.selection.cellCount).toBe(1024);
      r=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId:id,expectedRevision:r.selection.revision});
      expect(await prepareScanningSelectionBatch(c,64)).toBe(64);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_manual_cells WHERE request_id=$1',[r.selection.activeBatchId])).rows[0].n).toBe(64);
      await expect(previewPriorityRules(pool,actor,{requestId:randomUUID(),expectedRevision:0,rules:[]})).rejects.toMatchObject({code:'scanning_plan_retired'});
      expect((await c.query("SELECT id FROM rockdev.discovery_jobs WHERE kind='REFRESH_PRIORITIES'")).rows).toEqual([]);
    });
  },60000);
  it('keeps explicit selection order above retained geographic scores and rejects job reprioritization',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const s=service(pool),{jobs,selection}=await queueNativeFixture(c,pool,s,[0,0,1024,512]),actor=randomUUID();
      await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:selection.id,expectedRevision:selection.revision});
      const first=await selectFixtureCells(c,pool,actor,[{x:1,y:0}]);await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
      const earlier=jobs.find(j=>j.payload.terrain.cell.bounds[0]===0)!;
      await c.query('SAVEPOINT immutable_priority');
      await expect(c.query('UPDATE rockdev.discovery_jobs SET priority=1000 WHERE id=$1',[earlier.id])).rejects.toThrow('discovery job identity and completed work are immutable');
      await c.query('ROLLBACK TO SAVEPOINT immutable_priority');
      const plan=randomUUID();await c.query("INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,'{}',$3)",[plan,discoveryDigest(plan),actor]);
      await c.query("INSERT INTO rockdev.discovery_geographic_cells VALUES($1,0,0,0,0,'{HISTORICAL_PRIORITY}')",[plan]);
      await c.query('SAVEPOINT retired_geographic_priority');
      await expect(c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[plan])).rejects.toThrow('scanning_selection_upgrade_required');
      await c.query('ROLLBACK TO SAVEPOINT retired_geographic_priority');
      const claimed=await s.claim('foreground');expect(claimed?.kind).toBe('SCAN');if(claimed?.kind!=='SCAN')throw Error('Expected selected work');
      expect(claimed.payload.terrain!.cell.bounds).toEqual([512,0,1024,512]);
      expect((await c.query('SELECT selection_id FROM rockdev.scanning_selection_admissions WHERE job_id=$1',[claimed.jobId])).rows[0].selection_id).toBe(first.id);
    });
  },60000);
  it('admits only the explicitly selected acquisition area and does not promote adjacent scan cells',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,24000,8000]);await selectFixtureCells(c,pool,actor,[{x:17,y:0}]);
      expect((await c.query('SELECT cell_x FROM rockdev.national_acquisition_cells WHERE rockdev.scanning_acquisition_allowed(cell_x,cell_y,plan_id) ORDER BY cell_x')).rows).toEqual([{cell_x:1}]);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(16,0) adjacent,rockdev.scanning_cell_allowed(17,0) selected')).rows[0]).toEqual({adjacent:false,selected:true});
      const requests:number[]=[];const acquisition=new NationalAcquisitionService(pool,{requestPreview:async(subject:string,input:{mutationId:string;geometry:unknown},cell:{x:number})=>{
        expect(subject).toBe(actor);requests.push(cell.x);const id=randomUUID();await c.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests(id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys) VALUES($1,$2,$3,$4,ST_GeomFromGeoJSON($5),'["MDT_50CM"]')`,[id,input.mutationId,actor,discoveryDigest(input),JSON.stringify(input.geometry)]);return {previewId:id};
      }} as never);await acquisition.advance();expect(requests).toEqual([1]);
    });
  });
  it('bounds admission reads in a national historical backlog without consulting retired geographic priorities',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool,[0,0,320000,320000]);await selectFixtureCells(c,pool,actor,[{x:17,y:1}]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.national_acquisition_cells')).rows[0].n).toBeGreaterThan(1500);
      await c.query('SET LOCAL statement_timeout=1500');expect(await new NationalAcquisitionService(pool).pending()).toBe(true);
    });
  },120000);
  it('leaves a high-priority unselected backlog untouched when selected data must be acquired',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=await survey(c,pool);await selectFixtureCells(c,pool,actor,[{x:20,y:1}]);
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
        SELECT gen_random_uuid(),encode(sha256(i::text::bytea),'hex'),'SCAN','{"terrain":{"source":{"sourceId":"retained-unselected"},"cell":{"bounds":[0,0,512,512]}},"configuration":{}}',encode(sha256(i::text::bytea),'hex'),'MAINLAND',1000 FROM generate_series(1,128) i`);
      const before=(await c.query('SELECT id,state FROM rockdev.discovery_jobs ORDER BY id')).rows;
      expect(await new NationalAcquisitionService(pool).pending()).toBe(true);
      expect((await c.query('SELECT rockdev.scanning_acquisition_allowed(1,0) selected,rockdev.scanning_acquisition_allowed(0,0) unselected')).rows[0]).toEqual({selected:true,unselected:false});
      expect((await c.query('SELECT id,state FROM rockdev.discovery_jobs ORDER BY id')).rows).toEqual(before);
    });
  });
  it.each(['high-priority','aged','geographic'])('cannot reactivate a retired raster publication using %s priority',async mode=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const s=service(pool),{jobs}=await queueNativeFixture(c,pool,s),id=randomUUID();
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority,queued_at)
        VALUES($1,$2,'PUBLISH_MAP_LAYERS',$3,$2,'MAINLAND',1000,clock_timestamp()-interval '30 days')`,[id,discoveryDigest(id),{scanJobId:jobs[0]!.id,fixturePriority:mode}]);
      expect((await s.claim('foreground'))?.kind).toBe('SCAN');
      expect((await c.query('SELECT state,failure_code FROM rockdev.discovery_jobs WHERE id=$1',[id])).rows[0]).toEqual({state:'CANCELLED',failure_code:'SCANNER_POLICY_REPLACED'});
    });
  },60000);
  it.each(['same','higher','retry','incompatible','older-request'])('resumes a native checkpoint only when admission, backoff and executable identity permit (%s)',async mode=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const s=service(pool),{jobs,selection}=await queueNativeFixture(c,pool,s,[0,0,1024,512]),actor=randomUUID();
      const partial=jobs.find(j=>j.payload.terrain.cell.bounds[0]===0)!,fresh=jobs.find(j=>j.payload.terrain.cell.bounds[0]===512)!;
      const checkpoint={key:`discovery/artifacts/sha256/aa/${'a'.repeat(64)}`,sha256:'a'.repeat(64),byteSize:100,mediaType:'application/json'};
      await c.query("UPDATE rockdev.discovery_jobs SET checkpoint=$2,retry_after=CASE WHEN $3 THEN clock_timestamp()+interval '1 hour' ELSE retry_after END WHERE id=$1",[partial.id,checkpoint,mode==='retry']);
      if(mode==='higher'){
        await c.query('SAVEPOINT immutable_priority');
        await expect(c.query('UPDATE rockdev.discovery_jobs SET priority=1000 WHERE id=$1',[fresh.id])).rejects.toThrow('discovery job identity and completed work are immutable');
        await c.query('ROLLBACK TO SAVEPOINT immutable_priority');
      }
      await c.query('INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,false)',[randomUUID(),partial.id,discoveryDigest(checkpoint),{checkpoint,imageDigest:mode==='incompatible'?`sha256:${'b'.repeat(64)}`:image}]);
      if(mode==='older-request'){
        await commandScanningSelection(pool,actor,{action:'CANCEL',requestId:randomUUID(),selectionId:selection.id,expectedRevision:selection.revision});
        await selectFixtureCells(c,pool,actor,[{x:1,y:0}]);await selectFixtureCells(c,pool,actor,[{x:0,y:0}]);
      }
      const work=await s.claim('foreground');expect(work?.kind).toBe('SCAN');if(work?.kind!=='SCAN')throw Error('Expected native scan');
      if(mode==='retry'||mode==='older-request')expect(work.payload.terrain!.cell.bounds[0]).toBe(512);
      else if(mode==='incompatible')expect(work).not.toHaveProperty('checkpoint');
      else {expect(work.jobId).toBe(partial.id);expect(work.checkpoint).toEqual(checkpoint);}
      expect((await c.query('SELECT receipt FROM rockdev.discovery_receipts WHERE job_id=$1',[partial.id])).rows).toHaveLength(1);
    });
  },60000);
  it('rejects retired rule writes atomically and keeps selected admission evidence frozen',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const s=service(pool),{selection}=await queueNativeFixture(c,pool,s),actor=randomUUID(),work=await s.claim('foreground');
      const before=(await c.query('SELECT to_jsonb(a) receipt FROM rockdev.scanning_selection_admissions a WHERE job_id=$1',[work!.jobId])).rows;
      await expect(previewPriorityRules(pool,actor,{requestId:randomUUID(),expectedRevision:0,rules:[{id:randomUUID(),name:'Obsolete boost',enabled:true,adjustment:80,match:'ALL',conditions:[{kind:'DATA_READY',value:true}]}]})).rejects.toMatchObject({code:'scanning_plan_retired'});
      expect((await c.query('SELECT to_jsonb(a) receipt FROM rockdev.scanning_selection_admissions a WHERE job_id=$1',[work!.jobId])).rows).toEqual(before);
      expect(before[0].receipt.selection_id).toBe(selection.id);
    });
  },60000);
  it('does not expand admission when additional source data arrives',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const s=service(pool),{source:manifest}=await queueNativeFixture(c,pool,s);
      const input={source:{...manifest,sourceId:randomUUID(),assets:[{...manifest.assets[0],metricBounds:[512,0,1024,512]}]},geography:await polygon(c,[512,0,1024,512]),modality:'LIDAR',territory:'MAINLAND',priority:100};
      expect((await s.register(input,null)).queued).toBe(0);
      expect((await c.query('SELECT rockdev.scanning_cell_allowed(1,0) allowed')).rows[0].allowed).toBe(false);
    });
  },60000);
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
});
