import type {ClientBase} from 'pg';
import type {MigrationFile} from './migration-files.js';

export const SOURCE_TOPO_INDEX_MIGRATION='421_source_topo_import_photo_index.sql';
export const SOURCE_TOPO_INDEX_DEFINITION='CREATE INDEX source_topo_imports_photo ON rockdev.source_topo_imports USING btree (photo_id) WHERE (photo_id IS NOT NULL)';
export const SOURCE_TOPO_INDEX_CREATE='CREATE INDEX CONCURRENTLY IF NOT EXISTS source_topo_imports_photo ON rockdev.source_topo_imports(photo_id) WHERE photo_id IS NOT NULL';
export const SOURCE_TOPO_INDEX_DROP='DROP INDEX CONCURRENTLY IF EXISTS rockdev.source_topo_imports_photo';
type Executor=Pick<ClientBase,'query'>;
export type SourceTopoIndexState='ABSENT'|'VALID'|'INVALID_MATCHING'|'CONFLICT';
export type SourceTopoIndexMode='plan'|'build'|'drop-invalid';

/** Uses exact immutable migration preconditions, never just max(version). */
export function verifySourceTopoIndexLedger(expected:readonly MigrationFile[],actual:readonly {version:string;sha256:string}[]){
  const index=expected.findIndex(m=>m.version===SOURCE_TOPO_INDEX_MIGRATION);
  if(index<1)throw Error('source_topo_index_migration_missing');
  const required=expected.slice(0,index+1);
  const known=new Map(required.map(m=>[m.version,m.sha256]));
  const applied=new Map(actual.map(r=>[r.version,r.sha256]));
  if(applied.size!==actual.length||actual.some(r=>known.get(r.version)!==r.sha256))throw Error('source_topo_index_ledger_changed');
  if(required.slice(0,-1).some(m=>applied.get(m.version)!==m.sha256))throw Error('source_topo_index_predecessor_missing');
  return applied.has(SOURCE_TOPO_INDEX_MIGRATION);
}
export async function inspectSourceTopoPhotoIndex(client:Executor):Promise<SourceTopoIndexState>{
  const rows=(await client.query<{name_oid:string|null;definition:string|null;correct_table:boolean|null;valid:boolean|null;ready:boolean|null;live:boolean|null}>(`
    SELECT x.oid::text name_oid,
      CASE WHEN i.indexrelid IS NOT NULL THEN pg_get_indexdef(i.indexrelid) END definition,
      i.indrelid=to_regclass('rockdev.source_topo_imports') correct_table,
      i.indisvalid valid,i.indisready ready,i.indislive live
    FROM (SELECT to_regclass('rockdev.source_topo_imports_photo') oid) x
    LEFT JOIN pg_index i ON i.indexrelid=x.oid`)).rows;
  const row=rows[0];
  if(!row)throw Error('source_topo_index_catalog_unavailable');
  if(row.name_oid===null)return 'ABSENT';
  if(!row.correct_table||!(row.definition===SOURCE_TOPO_INDEX_DEFINITION||
      row.definition===SOURCE_TOPO_INDEX_DEFINITION.replace('ON rockdev.','ON ')))return 'CONFLICT';
  return row.valid&&row.ready&&row.live?'VALID':'INVALID_MATCHING';
}
async function indexWorkActive(client:Executor){
  return (await client.query<{busy:boolean}>("SELECT EXISTS(SELECT 1 FROM pg_stat_progress_create_index WHERE relid=to_regclass('rockdev.source_topo_imports') OR index_relid=to_regclass('rockdev.source_topo_imports_photo')) busy")).rows[0]?.busy;
}
/** The caller owns the same session advisory lock as the migration runner.
 * These CREATE/DROP commands must run as standalone autocommit statements. */
export async function runSourceTopoPhotoIndex(client:Executor,mode:SourceTopoIndexMode,applied:boolean){
  const before=await inspectSourceTopoPhotoIndex(client);
  if(applied&&before!=='VALID')throw Error('source_topo_index_applied_but_not_valid');
  if(mode==='plan')return {before,after:before,ledgerApplied:applied,changed:false};
  if(before==='CONFLICT')throw Error('source_topo_index_name_conflict');
  if(mode==='build'){
    if(before==='INVALID_MATCHING')throw Error('source_topo_index_invalid_remove_explicitly');
    if(before==='VALID')return {before,after:before,ledgerApplied:applied,changed:false};
    if(applied)throw Error('source_topo_index_applied_but_not_valid');
    if(await indexWorkActive(client))throw Error('source_topo_index_build_in_progress');
    await client.query(SOURCE_TOPO_INDEX_CREATE);
    const after=await inspectSourceTopoPhotoIndex(client);
    if(after!=='VALID')throw Error('source_topo_index_build_not_valid');
    return {before,after,ledgerApplied:applied,changed:true};
  }
  // No automatic cleanup of valid, unknown, or previously recorded indexes.
  if(applied||before!=='INVALID_MATCHING')throw Error('source_topo_index_invalid_removal_not_authorized');
  if(await indexWorkActive(client))throw Error('source_topo_index_build_in_progress');
  await client.query(SOURCE_TOPO_INDEX_DROP);
  const after=await inspectSourceTopoPhotoIndex(client);
  if(after!=='ABSENT')throw Error('source_topo_index_removal_not_confirmed');
  return {before,after,ledgerApplied:applied,changed:true};
}
