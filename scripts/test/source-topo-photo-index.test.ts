import {readFileSync} from 'node:fs';
import {describe,it,expect} from 'vitest';
import pg from 'pg';
import {inspectSourceTopoPhotoIndex,runSourceTopoPhotoIndex,SOURCE_TOPO_INDEX_MIGRATION,SOURCE_TOPO_INDEX_CREATE,SOURCE_TOPO_INDEX_DEFINITION,SOURCE_TOPO_INDEX_DROP,verifySourceTopoIndexLedger} from '../source-topo-photo-index.js';
import type {MigrationFile} from '../migration-files.js';
const old={version:'420_prior.sql',sha256:'a'.repeat(64),sql:'',path:''};
const index={...old,version:SOURCE_TOPO_INDEX_MIGRATION,sha256:'b'.repeat(64)};
describe('exact source topo photo index release boundary',()=>{
 it('validates exact predecessor chain and refuses unknown, changed or missing migrations',()=>{
  const files=[old,index] as MigrationFile[];
  expect(verifySourceTopoIndexLedger(files,[old])).toBe(false);
  expect(verifySourceTopoIndexLedger(files,[old,index])).toBe(true);
  expect(()=>verifySourceTopoIndexLedger(files,[index])).toThrow('predecessor_missing');
  expect(()=>verifySourceTopoIndexLedger(files,[{...old,sha256:'wrong'}])).toThrow('ledger_changed');
  expect(()=>verifySourceTopoIndexLedger(files,[old,{...index,version:'422_unknown.sql'}])).toThrow('ledger_changed');
 });
 it('will not drop an applied valid or conflicting index, or silently replace an invalid index',async()=>{
  const valid={name_oid:'123',definition:SOURCE_TOPO_INDEX_DEFINITION,correct_table:true,valid:true,ready:true,live:true};
  const commands:string[]=[];
  let row=valid;
  const db={query:async(sql:string)=>{commands.push(sql);return {rows:[sql.includes('pg_stat_progress')?{busy:false}:row]};}} as unknown as Parameters<typeof runSourceTopoPhotoIndex>[0];
  expect(await runSourceTopoPhotoIndex(db,'build',true)).toMatchObject({changed:false,after:'VALID'});
  await expect(runSourceTopoPhotoIndex(db,'drop-invalid',false)).rejects.toThrow('removal_not_authorized');
  row={...valid,definition:'not the expected index'};
  await expect(runSourceTopoPhotoIndex(db,'build',false)).rejects.toThrow('name_conflict');
  await expect(runSourceTopoPhotoIndex(db,'drop-invalid',false)).rejects.toThrow('name_conflict');
  row={...valid,valid:false};
  await expect(runSourceTopoPhotoIndex(db,'build',false)).rejects.toThrow('invalid_remove_explicitly');
  await expect(runSourceTopoPhotoIndex(db,'drop-invalid',true)).rejects.toThrow('applied_but_not_valid');
  expect(commands).not.toContain(SOURCE_TOPO_INDEX_CREATE);expect(commands).not.toContain(SOURCE_TOPO_INDEX_DROP);
 });
});
const testUrl=process.env.ROCKDEV_SOURCE_TOPO_INDEX_TEST_DATABASE_URL;
it.runIf(Boolean(testUrl))('uses actual PG concurrent prebuild, permits a second ordinary writer, and verifies transactional migration without replacing the index',async()=>{
 // An exact disposable schema-only database supplied by the test operator,
 // not an owner or production DSN.
 const url=new URL(testUrl!);
 expect(url.searchParams.get('host')).toMatch(/source-topo-index-test-/);
 const client=new pg.Client({connectionString:testUrl}),writer=new pg.Client({connectionString:testUrl}),other=new pg.Client({connectionString:testUrl});
 await Promise.all([client.connect(),writer.connect(),other.connect()]);
 try{
  await client.query("CREATE SCHEMA rockdev;CREATE TABLE rockdev.source_topo_imports(id integer PRIMARY KEY,photo_id uuid,source_id text)");
  const migration=readFileSync(new URL('../../db/migrations/'+SOURCE_TOPO_INDEX_MIGRATION,import.meta.url),'utf8');
  await client.query("SET search_path=pg_catalog; INSERT INTO rockdev.source_topo_imports VALUES(1,'00000000-0000-4000-8000-000000000001','fixture')");
  await client.query('BEGIN');
  await expect(client.query(migration)).rejects.toThrow('must be prebuilt CONCURRENTLY');
  await client.query('ROLLBACK');
  expect(await inspectSourceTopoPhotoIndex(client)).toBe('ABSENT');
  await writer.query("BEGIN; INSERT INTO rockdev.source_topo_imports VALUES(2,'00000000-0000-4000-8000-000000000002','fixture')");
  const build=runSourceTopoPhotoIndex(client,'build',false);
  for(let n=0;n<30;n++){
   const result=await other.query("SELECT count(*)::int n FROM pg_stat_progress_create_index WHERE relid='rockdev.source_topo_imports'::regclass");
   if(result.rows[0].n)break;
   await new Promise(r=>setTimeout(r,20));
  }
  await other.query("SET statement_timeout='1s'; INSERT INTO rockdev.source_topo_imports VALUES(3,'00000000-0000-4000-8000-000000000003','writer')");
  await writer.query('COMMIT');
  expect(await build).toMatchObject({before:'ABSENT',after:'VALID',changed:true});
  const oid=(await client.query("SELECT to_regclass('rockdev.source_topo_imports_photo')::oid oid")).rows[0].oid;
  await client.query('BEGIN');await client.query(migration);await client.query('COMMIT');
  expect((await client.query("SELECT to_regclass('rockdev.source_topo_imports_photo')::oid oid")).rows[0].oid).toBe(oid);
  expect(await runSourceTopoPhotoIndex(client,'build',false)).toMatchObject({changed:false,after:'VALID'});
  // Wrong named definition fails the same real migration check, preserving it.
  await client.query('DROP INDEX rockdev.source_topo_imports_photo;CREATE INDEX source_topo_imports_photo ON rockdev.source_topo_imports(source_id)');
  expect(await inspectSourceTopoPhotoIndex(client)).toBe('CONFLICT');
  await client.query('BEGIN');await expect(client.query(migration)).rejects.toThrow('different definition');await client.query('ROLLBACK');
  expect(await inspectSourceTopoPhotoIndex(client)).toBe('CONFLICT');
  // Fresh schema has no rows, normal migration creates and verifies it.
  await client.query('DROP INDEX rockdev.source_topo_imports_photo;TRUNCATE rockdev.source_topo_imports');
  await client.query('BEGIN');await client.query(migration);await client.query('COMMIT');
  expect(await inspectSourceTopoPhotoIndex(client)).toBe('VALID');
 }finally{await writer.query('ROLLBACK').catch(()=>{});await Promise.all([client.end(),writer.end(),other.end()]);}
},15000);
