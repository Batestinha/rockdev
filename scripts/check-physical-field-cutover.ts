import pg from 'pg';
import {nationalOperatorBytes} from './lib/national-operator-inputs.js';

// Read-only, before migrations and once more after ingress/workers have stopped.
// Native writers must already be quiesced and all devices synchronized. This
// cannot inspect unsubmitted drafts on a disconnected device.
const file=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!file)throw new Error('ROCKDEV_DATABASE_URL_FILE is required');
const connectionString=(await nationalOperatorBytes(file,4096,true)).toString('utf8').trim();
const client=new pg.Client({connectionString,connectionTimeoutMillis:5000,application_name:'rockdev-physical-field-cutover'});
try {
  await client.connect();
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout='15s'");
  const {rows}=await client.query(`SELECT jsonb_build_object(
    'activePhysicalPlaces',(SELECT count(*) FROM rockdev.boulders WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL),
    'activeGroupsOrSearchAreas',(SELECT count(*) FROM rockdev.development_place_containers WHERE tombstoned_at IS NULL),
    'pendingOldBatches',(SELECT count(*) FROM rockdev.offline_sync_batches WHERE sync_schema_version<>5 AND submission_state<>'CANCELLED' AND stage NOT IN ('APPLIED','QUARANTINED','FAILED')),
    'pendingOldIntake',(SELECT count(*) FROM rockdev.intake_batches WHERE field_schema_version<>'rockdev-field-v4' AND finalized_at IS NULL),
    'pendingOldPolls',(SELECT count(*) FROM rockdev.mergin_poll_attempts a JOIN rockdev.mergin_projects p ON p.id=a.project_id WHERE p.field_schema_version<>'rockdev-field-v4' AND a.finalized_at IS NULL),
    'pendingOldAttachments',(SELECT count(*) FROM rockdev.mergin_attachment_imports a JOIN rockdev.mergin_projects p ON p.id=a.local_project_id WHERE p.field_schema_version<>'rockdev-field-v4' AND a.state NOT IN ('COMPLETED','QUARANTINED')),
    'pendingOldProjections',(SELECT count(*) FROM rockdev.field_projection_work w JOIN rockdev.field_projection_intents i ON i.id=w.intent_id WHERE i.field_schema_version<>'rockdev-field-v4' AND w.status NOT IN ('APPLIED','BLOCKED')),
    'pendingOldCommands',(SELECT count(*) FROM rockdev.place_mergin_commands c JOIN rockdev.current_place_mergin_command_status s ON s.command_id=c.id WHERE c.field_schema_version<>'rockdev-field-v4' AND s.status IN ('queued','publishing','committed'))
  ) AS facts`);
  const facts=rows[0]!.facts as Record<string,number>;
  const blockers=Object.entries(facts).filter(([,count])=>count!==0).map(([key])=>key);
  await client.query('COMMIT');
  process.stdout.write(JSON.stringify({ready:blockers.length===0,facts,blockers})+'\n');
  if(blockers.length)process.exitCode=1;
} finally {await client.end();}
