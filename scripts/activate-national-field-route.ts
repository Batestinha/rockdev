import {nationalOperatorBytes as bytes} from './lib/national-operator-inputs.js';
import {z} from 'zod';
import {createDatabasePool} from '../services/api/src/database.js';
import {nationalUuid} from '../services/api/src/rockdev/national-detector-service.js';
import {MerginProvisioningManifestSchema} from './lib/mergin-provisioning.js';
if(process.argv.length!==4||process.argv[2]!=='--manifest'||!process.argv[3]?.startsWith('/'))throw new Error('usage: activate-national-field-route.ts --manifest /absolute/manifest');
const manifest=MerginProvisioningManifestSchema.parse(JSON.parse((await bytes(process.argv[3],1024**2,true)).toString('utf8')));
const actor=manifest.accounts.find(a=>a.state==='active')?.topomareUserId;if(!actor)throw new Error('active field operator is required');
const credential=z.object({databaseUrl:z.string().min(1).max(4096)}).strict().parse(JSON.parse((await bytes(manifest.databaseCredentialFile,8192,true)).toString('utf8')));
const pool=createDatabasePool(credential.databaseUrl),c=await pool.connect();try{
  await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:field-project-route',0))");
  const template=(await c.query<{manifest_sha256:string;native_version:number}>(`SELECT p.manifest_sha256,p.native_version FROM rockdev.field_template_publications p
    JOIN rockdev.mergin_projects project ON project.id=p.project_id
    WHERE p.project_id='rockdev-field-v3' AND project.enabled AND EXISTS(SELECT 1 FROM rockdev.intake_batches b
      WHERE b.project_id=p.project_id AND b.project_version=p.native_version AND b.field_schema_version='rockdev-field-v3'
        AND b.finalized_at IS NOT NULL AND b.quarantined_count=0)`)).rows[0];
  if(!template)throw new Error('field-v3 template needs finalized native intake before route activation');
  const id=nationalUuid('national-field-route:'+template.manifest_sha256);
  if(!(await c.query('SELECT id FROM rockdev.field_project_route_events WHERE id=$1',[id])).rowCount){
    await c.query("SELECT rockdev.record_field_project_route($1,'rockdev-field-v2','rockdev-field-v2',false,$2,$3)",[
      nationalUuid(id+':retain-old-reader'),actor,'National field-v3 cutover; retained v2 field work remains readable and reconcilable']);
    // The existing database function independently requires every active-place
    // projection to be applied. A failure rolls back both route changes.
    await c.query("SELECT rockdev.record_field_project_route($1,'rockdev-field-v3','rockdev-field-v3',true,$2,$3)",[
      id,actor,'National field-v3 template and active-place projection backfill verified']);
  }
  await c.query('COMMIT');console.log(JSON.stringify({projectId:'rockdev-field-v3',routeEventId:id,nativeVersion:template.native_version}));
}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();await pool.end();}
