import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {prepareActiveMerginLedgerFixture,finalizeMerginLedgerFixture,prepareMerginAccessRetirementLedgerFixture} from './mergin-provisioning-ledger-fixture.js';
import {mapDigest} from '@topomare/rockdev-map-delivery';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)('physical field after active client retirement',()=>{
  it('upgrades the real retired fence, admits current operator and worker work, and closes old routes without admitting old clients',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),provider='physical-retirement-fixture',secret='secret://fixture/'+actor;
      const historical=await readFile(new URL('../../../db/migrations/121_current_workflow_cutover.sql',import.meta.url),'utf8');
      const start=historical.indexOf('CREATE OR REPLACE FUNCTION rockdev.guard_active_client_write()');
      await c.query(historical.slice(start,historical.indexOf('DO $$ BEGIN\n IF EXISTS',start)));
      await c.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-physical-field-fixture',$2::uuid) WHERE NOT EXISTS (SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
      await c.query("SELECT rockdev.retire_legacy_detector_epoch(0,0,$1,'Isolated physical field retirement fixture')",[actor]);
      const register=async(project:string,account:boolean)=>{
        const upstream=randomUUID();
        const ledger=await prepareActiveMerginLedgerFixture(pool,{providerNamespace:provider,workspaceName:'topomare',actorUserId:actor,
          accounts:[{userId:actor,upstreamUserId:101,credentialSecretRef:secret}],
          projects:[{projectId:project,upstreamProjectId:upstream,projectPath:'topomare/'+project,fieldSchemaVersion:project,creatorUpstreamUserId:101,
            memberships:[{userId:actor,upstreamUserId:101,role:'writer'}]}]});
        if(account)await c.query('SELECT rockdev.apply_mergin_account_projection($1,$2,101,$3,$1,$4)',[actor,provider,secret,ledger.accountCreateOperations.get(actor)]);
        else await c.query('SELECT rockdev.finalize_mergin_provisioning_reassertion($1,$2)',[ledger.accountCreateOperations.get(actor),actor]);
        const create=()=>c.query('SELECT rockdev.register_mergin_project($1,$2,$3,$4,$1,$5,$6,false)',[project,provider,upstream,'topomare/'+project,actor,ledger.projectCreateOperations.get(project)]);
        const finish=async()=>{
          await c.query("SELECT rockdev.apply_mergin_project_membership($1,$2,101,'writer',$2,$3)",[project,actor,ledger.membershipGrantOperations.get(project+':'+actor)]);
          await c.query('SELECT rockdev.activate_mergin_project($1,$2)',[project,actor]);await finalizeMerginLedgerFixture(pool,ledger.runId,actor);
          await c.query("SELECT rockdev.record_field_project_route($1,$2,$2,true,$3,'Isolated field fixture')",[randomUUID(),project,actor]);
        };
        return {create,finish,upstream};
      };
      await c.query('SET LOCAL ROLE rockdev_operator');
      const old=await register('rockdev-field-v3',true);await old.create();await old.finish();
      await c.query('RESET ROLE');
      const native={schemaVersion:1,provenanceKind:'MERGIN_NATIVE_EMPTY_V0',providerNamespace:provider,upstreamProjectId:old.upstream,
        projectPath:'topomare/rockdev-field-v3',projectVersion:0,versionManifestSha256:'b'.repeat(64),merginAuthor:'tm-'+actor.replaceAll('-',''),changes:[]};
      await c.query(`INSERT INTO rockdev.intake_batches(project_id,project_version,field_schema_version,changeset_sha256,version_manifest_sha256,
        mergin_author,actor_user_id,payload,outcome,provenance_kind,change_count,applied_count,quarantined_count)
        VALUES('rockdev-field-v3',0,'rockdev-field-v3',$1,$2,$3,$4,$5,'APPLIED','MERGIN_NATIVE_EMPTY_V0',0,0,0)`,[mapDigest(native),native.versionManifestSha256,native.merginAuthor,actor,native]);
      await c.query("UPDATE rockdev.intake_batches SET finalized_at=clock_timestamp() WHERE project_id='rockdev-field-v3' AND project_version=0");
      await c.query("UPDATE rockdev.mergin_projects SET last_reconciled_version=0 WHERE id='rockdev-field-v3'");
      // The owner inserted this batch; finish its deferred checks before changing roles.
      await c.query('SET CONSTRAINTS ALL IMMEDIATE');
      await c.query('SET CONSTRAINTS ALL DEFERRED');
      await c.query('SET LOCAL ROLE rockdev_operator');
      const evidence={schemaVersion:1,contract:'topomare.rockdev.active-client-retirement.v1',ingressClosed:true,browserQueuesAcknowledged:true,
        backupManifestSha256:'a'.repeat(64),drainedWorkEvidenceSha256:'a'.repeat(64),acceptedFieldV3EvidenceSha256:'a'.repeat(64),
        rejectedRetiredFieldsEvidenceSha256:'a'.repeat(64),releaseManifestSha256:'a'.repeat(64)};
      const retirement=randomUUID();
      await c.query('SELECT rockdev.activate_active_client_retirement($1,$2,$3,$4)',[retirement,actor,'Isolated active retirement',evidence]);
      const current=await register('rockdev-field-v4',false);
      await c.query('SAVEPOINT old_guard');await expect(current.create()).rejects.toThrow(/retired Rockdev client write/);await c.query('ROLLBACK TO SAVEPOINT old_guard');
      await c.query('RESET ROLE');
      await c.query(await readFile(new URL('../../../db/migrations/146_physical_field_client_guard.sql',import.meta.url),'utf8'));
      expect((await c.query('SELECT retirement_id FROM rockdev.active_client_retirement_fence')).rows[0].retirement_id).toBe(retirement);
      await c.query('SET LOCAL ROLE rockdev_operator');await current.create();await current.finish();
      const retirementLedger=await prepareMerginAccessRetirementLedgerFixture(pool,{providerNamespace:provider,workspaceName:'topomare',actorUserId:actor,
        userId:actor,upstreamUserId:101,credentialSecretRef:secret,accountReason:'Isolated unused account retirement intent',
        projectId:'rockdev-field-v3',projectName:'rockdev-field-v3',fieldSchemaVersion:'rockdev-field-v3',membershipRole:'writer',
        membershipReason:'Physical field fixture cutover',upstreamProjectId:old.upstream});
      await c.query("SELECT rockdev.revoke_mergin_project_membership('rockdev-field-v3',$1,$1,'Physical field fixture cutover',$2)",[actor,retirementLedger.membershipRevokeOperationId]);
      await c.query("SELECT rockdev.disable_mergin_project('rockdev-field-v3',$1,'Physical field fixture cutover')",[actor]);
      await c.query("SELECT rockdev.record_field_project_route($1,'rockdev-field-v3','rockdev-field-v3',false,$2,'Physical field fixture cutover')",[randomUUID(),actor]);
      await c.query('RESET ROLE');
      expect((await c.query("SELECT enabled FROM rockdev.mergin_projects WHERE id='rockdev-field-v3'")).rows[0].enabled).toBe(false);
      expect((await c.query("SELECT active FROM rockdev.mergin_project_memberships WHERE project_id='rockdev-field-v3'")).rows[0].active).toBe(false);
      expect((await c.query("SELECT accepts_new_work FROM rockdev.current_field_project_route WHERE project_id='rockdev-field-v3'")).rows[0].accepts_new_work).toBe(false);
      await c.query('CREATE TABLE rockdev.physical_guard_fixture(field_schema_version text,sync_schema_version integer,project_id text)');
      const denied=async(sql:string,values:unknown[])=>{
        await c.query('SAVEPOINT denied_guard');await expect(c.query(sql,values)).rejects.toThrow(/retired Rockdev client write/);await c.query('ROLLBACK TO SAVEPOINT denied_guard');
      };
      for(const [column,argumentsSql,accepted,retired] of [
        ['field_schema_version',"'FIELD_SCHEMA'",['rockdev-field-v4'],['rockdev-field-v1','rockdev-field-v2','rockdev-field-v3','unknown',null]],
        ['sync_schema_version',"'SYNC'",[5],[1,2,3,4,null]],
        ['project_id',"'PROJECT','project_id'",['rockdev-field-v4'],['rockdev-field-v3']],
      ] as const){
        await c.query(`CREATE TRIGGER fixture_guard BEFORE INSERT OR UPDATE OR DELETE ON rockdev.physical_guard_fixture FOR EACH ROW EXECUTE FUNCTION rockdev.guard_active_client_write(${argumentsSql})`);
        for(const version of accepted)await c.query(`INSERT INTO rockdev.physical_guard_fixture(${column}) VALUES($1)`,[version]);
        for(const version of retired)await denied(`INSERT INTO rockdev.physical_guard_fixture(${column}) VALUES($1)`,[version]);
        await c.query('DELETE FROM rockdev.physical_guard_fixture');await c.query('DROP TRIGGER fixture_guard ON rockdev.physical_guard_fixture');
      }
      await denied("INSERT INTO rockdev.intake_batches(field_schema_version) VALUES('rockdev-field-v3')",[]);
      await c.query('SAVEPOINT immutable_fence');await expect(c.query('UPDATE rockdev.active_client_retirement_fence SET retirement_id=NULL')).rejects.toThrow(/cannot be reset/);await c.query('ROLLBACK TO SAVEPOINT immutable_fence');
    });
  });
});
