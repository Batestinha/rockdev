import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {isolatedDatabaseUrl} from '../../../scripts/lib/backend-integration.mjs';
import {afterAll,beforeAll,beforeEach,describe,expect,it,vi} from 'vitest';
import {SourceTopoImporter} from '../src/rockdev/source-topo-importer.js';

const url=process.env.ROCKDEV_TOPO_QUEUE_TEST_DATABASE_URL;
describe.skipIf(!url)('source topo queue admission against PostgreSQL',()=>{
 let pool:pg.Pool;
 let ownsSchema=false;
 beforeAll(async()=>{
  if(url!=='postgres://postgres@127.0.0.1/rockdev_topo_queue_test'&&url!==isolatedDatabaseUrl().href)throw Error('isolated topo queue database required');
  pool=new pg.Pool({connectionString:url,max:1});
  // Only the queue's durable tables are needed. Photo and native drawing
  // services are replaced at the external-work boundary, never the SQL filter.
  await pool.query(`CREATE SCHEMA rockdev;
   CREATE TABLE rockdev.source_topo_imports(id uuid PRIMARY KEY,boulder_id uuid,source_id uuid,source_page int,image_sha256 text,
    image_mime_type text,image_width int,image_height int,image_bytes bytea,upload_mutation_id uuid,
    upload_id uuid,photo_id uuid,created_at timestamptz,state text,failure_code text,completed_at timestamptz);
   CREATE TABLE rockdev.climbing_cache(id text,aliases text[],available boolean,record jsonb);
   CREATE TABLE rockdev.climbing_cache_state(singleton boolean,ready boolean,refreshed_at timestamptz);
   CREATE TABLE rockdev.audit_events(actor_service text,action text,target_type text,target_id text,detail jsonb);
   CREATE TABLE rockdev.drawing_documents(photo_id uuid,state text);
   CREATE TABLE rockdev.source_topo_import_lines(import_id uuid,contribution_id uuid);
   CREATE TABLE rockdev.topo_line_contributions(id uuid,state text);`);
  ownsSchema=true;
 });
 beforeEach(async()=>{
  await pool.query(`TRUNCATE rockdev.source_topo_imports,rockdev.climbing_cache,rockdev.climbing_cache_state,rockdev.audit_events;
   INSERT INTO rockdev.climbing_cache_state VALUES(true,true,clock_timestamp());`);
 });
 afterAll(async()=>{if(pool){try{if(ownsSchema)await pool.query('DROP SCHEMA rockdev CASCADE');}finally{await pool.end();}}});
 async function queued(available:boolean,ordinal:number,alias=false){
  const id=randomUUID(),rock=randomUUID();
  await pool.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,state,created_at)
   VALUES($1,$2,'PENDING','2026-11-01'::timestamptz+$3*interval '1 second')`,[id,rock,ordinal]);
  await pool.query(`INSERT INTO rockdev.climbing_cache VALUES($1,$2,$3,$4)`,
   [alias?randomUUID():rock,alias?[rock]:[],available,JSON.stringify({kind:'CLIFF',stage:available?'DEVELOPMENT_ADVANCED':'ARCHIVED'})]);
  return {id,rock};
 }
 function worker(advance:(row:{id:string})=>Promise<void>){
  const importer=new SourceTopoImporter(pool as never,{climbing:{}} as never,{} as never,
   {controlOrigin:'https://fixture.invalid',rockdevOrigin:'https://fixture.invalid'});
  vi.spyOn(importer as unknown as {advance:(row:{id:string})=>Promise<void>},'advance').mockImplementation(advance);
  return importer;
 }
 it('admits a current cliff beyond five archived imports and preserves those retained jobs',async()=>{
  for(let i=0;i<5;i++)await queued(false,i);
  const current=await queued(true,6,true),advance=vi.fn(async(_row:{id:string})=>undefined);
  await worker(advance).tick();
  expect(advance.mock.calls.map(([row])=>(row as {id:string}).id)).toEqual([current.id]);
  expect((await pool.query("SELECT count(*)::int n FROM rockdev.source_topo_imports WHERE state='PENDING'")).rows[0].n).toBe(6);
 });
 it('retires an import whose archived holder\'s source page another import applied, and polls it no more (11-20)',async()=>{
  const source=randomUUID(),old=await queued(false,0),parked=await queued(false,1),applied=randomUUID();
  await pool.query("UPDATE rockdev.source_topo_imports SET source_id=$1,source_page=7 WHERE id=ANY($2::uuid[])",[source,[old.id,parked.id]]);
  await pool.query("UPDATE rockdev.source_topo_imports SET source_page=8 WHERE id=$1",[parked.id]);
  await pool.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,state,created_at,completed_at)
   VALUES($1,$2,$3,7,'APPLIED','2026-11-02','2026-11-02')`,[applied,randomUUID(),source]);
  const advance=vi.fn(async(_row:{id:string})=>undefined);
  await worker(advance).tick();
  const rows=(await pool.query("SELECT id,state,failure_code FROM rockdev.source_topo_imports WHERE id=ANY($1::uuid[]) ORDER BY created_at",[[old.id,parked.id]])).rows;
  expect(rows).toEqual([{id:old.id,state:'FAILED',failure_code:'superseded_by_redelivery'},{id:parked.id,state:'PENDING',failure_code:null}]);
  const audit=(await pool.query("SELECT target_id,detail FROM rockdev.audit_events WHERE action='source_topo_import.superseded'")).rows;
  expect(audit).toEqual([{target_id:old.id,detail:{reason:'holder_archived_source_page_applied_elsewhere',appliedImportId:applied}}]);
  // A later tick neither advances nor re-audits it: it is no longer polled.
  await worker(advance).tick();
  expect(advance).not.toHaveBeenCalled();
  expect((await pool.query("SELECT count(*)::int n FROM rockdev.audit_events WHERE action='source_topo_import.superseded'")).rows[0].n).toBe(1);
 });
 it('keeps a superseded-looking import parked through a cache gap',async()=>{
  const source=randomUUID(),old=await queued(false,0);
  await pool.query("UPDATE rockdev.source_topo_imports SET source_id=$1,source_page=3 WHERE id=$2",[source,old.id]);
  await pool.query(`INSERT INTO rockdev.source_topo_imports(id,boulder_id,source_id,source_page,state,created_at) VALUES($1,$2,$3,3,'APPLIED','2026-11-02')`,[randomUUID(),randomUUID(),source]);
  await pool.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
  await worker(vi.fn(async()=>undefined)).tick();
  expect((await pool.query("SELECT state FROM rockdev.source_topo_imports WHERE id=$1",[old.id])).rows[0].state).toBe('PENDING');
 });
 it('waits for a fresh owner cache',async()=>{
  await queued(true,0);
  await pool.query("UPDATE rockdev.climbing_cache_state SET refreshed_at=clock_timestamp()-interval '2 minutes'");
  const advance=vi.fn(async()=>undefined);await worker(advance).tick();expect(advance).not.toHaveBeenCalled();
 });
 it('continues the admitted batch after a transport failure and reports that failure',async()=>{
  const first=await queued(true,0),second=await queued(true,1),failure=Error('retained transport failure');
  const visited:string[]=[];
  const importer=worker(async row=>{visited.push(row.id);if(row.id===first.id)throw failure;});
  await expect(importer.tick()).rejects.toBe(failure);
  expect(visited).toEqual([first.id,second.id]);
  expect((await pool.query("SELECT count(*)::int n FROM rockdev.source_topo_imports WHERE state='PENDING'")).rows[0].n).toBe(2);
 });
});
