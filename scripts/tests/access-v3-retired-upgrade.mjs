import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import test from 'node:test';

const image=process.env.ROCKDEV_TEST_POSTGRES_IMAGE;
test('retired access upgrade preserves evidence, rejects other writes and rolls back atomically',
  {skip:!image,timeout:180_000},async t=>{
  assert.match(image,/^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/u);
  const operator=process.env.ROCKDEV_TEST_OPERATOR_IMAGE;
  assert.match(operator??'',/^(?:sha256:[a-f0-9]{64}|[^\s]+@sha256:[a-f0-9]{64})$/u);
  const name='rockdev-access-upgrade-test-'+randomUUID();let container;
  const docker=(args,input)=>{
    const result=spawnSync('docker',args,{input,encoding:'utf8',maxBuffer:16*1024*1024,timeout:120_000});
    assert.equal(result.status,0,result.stderr);return result.stdout.trim();
  };
  const sql=body=>docker(['exec','-i',container,'psql','-X','-q','-t','-A','-v','ON_ERROR_STOP=1',
    '-U','rockdev_owner','-d','rockdev'],body);
  try{
    container=docker(['create','--name',name,'--label','de.topomare.fixture=access-v3-upgrade',
      '--network','none','--memory','1g','--memory-swap','1g','--cpus','1','--pids-limit','128',
      '--tmpfs','/var/lib/postgresql/data:rw,size=512m','--env','POSTGRES_DB=rockdev',
      '--env','POSTGRES_USER=rockdev_owner','--env','POSTGRES_HOST_AUTH_METHOD=trust',image]);
    assert.match(container,/^[a-f0-9]{64}$/u);t.diagnostic(JSON.stringify({container,name,image}));
    docker(['start',container]);
    for(let n=0;n<60;n++){
      const main=spawnSync('docker',['exec',container,'cat','/proc/1/comm'],{encoding:'utf8'});
      const ready=spawnSync('docker',['exec',container,'psql','-X','-U','rockdev_owner','-d','rockdev','-Atqc','SELECT 1'],{encoding:'utf8'});
      if(main.status===0&&main.stdout.trim()==='postgres'&&ready.status===0)break;
      if(n===59)throw Error('Disposable PostgreSQL did not start');await setTimeout(500);
    }
    const roles=['api','operator','media_retention_worker','map_pack_worker','mergin_worker',
      'mergin_attachment_worker','drawpile_worker','drawpile_export_worker','recording_provider'];
    sql(roles.map(role=>`CREATE ROLE rockdev_${role} NOLOGIN NOINHERIT;`).join('\n'));
    // Execute the real migration reader/transaction policy in the pinned
    // development operator; do not depend on host TypeScript support.
    const all=JSON.parse(docker(['run','--rm','--name',name+'-reader','--label','de.topomare.fixture=access-v3-upgrade',
      '--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges',
      '--memory','512m','--memory-swap','512m','--cpus','1','--pids-limit','128','--tmpfs','/tmp:rw,size=64m',
      '--volume',fileURLToPath(new URL('../../db/migrations',import.meta.url))+':/src/db/migrations:ro',
      operator,'--input-type=module','-e',
      "import {readMigrationFiles} from '/src/scripts/migration-files.ts';import {sqlForRunnerTransaction} from '/src/scripts/migration-transaction.ts';"+
      "console.log(JSON.stringify((await readMigrationFiles()).map(m=>({...m,runnerSql:sqlForRunnerTransaction(m.version,m.sql)}))));"]));
    const frontier=all.findIndex(m=>m.version==='26301_discovery_candidate_projection.sql');assert(frontier>0);
    const before=all.slice(0,frontier+1);
    const migrate=m=>`BEGIN;\n${m.runnerSql}\nINSERT INTO rockdev.schema_migrations(version,sha256) VALUES('${m.version}','${m.sha256}');\nCOMMIT;`;
    const boundary=randomUUID();
    // Historical migration 236 requires an existing boundary even in an empty
    // database. This synthetic geometry exists only in this disposable fixture.
    const historicalFixture=`BEGIN;
      INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,status,expected_features,sha256)
        VALUES('${boundary}','ARRABIDA','https://fixture.invalid/access-upgrade-boundary','IMPORTING',1,repeat('a',64));
      INSERT INTO rockdev.discovery_boundary_features(import_id,feature_id,properties,geometry)
        VALUES('${boundary}','fixture','{}',ST_Multi(ST_MakeEnvelope(-9,38,-8,39,4326)));
      INSERT INTO rockdev.discovery_boundary_pages(import_id,page_key,source_url,sha256,identifiers,feature_count,acquired_at)
        VALUES('${boundary}','fixture','https://fixture.invalid/access-upgrade-boundary',repeat('a',64),'["fixture"]',1,clock_timestamp());
      UPDATE rockdev.discovery_boundary_imports SET status='COMPLETE' WHERE id='${boundary}';
      INSERT INTO rockdev.discovery_boundary_snapshots(id,dataset,name,sha256,feature_count,metadata,geometry)
        VALUES('${boundary}','ARRABIDA','Synthetic upgrade prerequisite',repeat('a',64),1,'{}',ST_Multi(ST_MakeEnvelope(-9,38,-8,39,4326)));
      COMMIT;`;
    sql(before.map(m=>(m.version==='236_purge_outside_arrabida_lidar_history.sql'?historicalFixture+'\n':'')+migrate(m)).join('\n'));
    const actor=randomUUID(),parking=randomUUID(),sector=randomUUID(),retired=randomUUID(),active=randomUUID();
    const payload=id=>({approachId:id,parkingId:parking,name:'Retained upgrade fixture',identityRevision:1,membershipRevision:1,
      segments:[{segmentId:'aaaaaaaa-0000-4000-8000-000000000001',revision:4,
        sections:[{mode:'FREE',coordinates:[[-8.52,40],[-8.519,40.001]]}]}],
      paths:[{pathId:'aaaaaaaa-0000-4000-8000-000000000002',entryPointId:'aaaaaaaa-0000-4000-8000-000000000003',
        segmentIds:['aaaaaaaa-0000-4000-8000-000000000001'],geometryRevision:7,distanceMetres:140,
        coordinates:[[-8.52,40],[-8.519,40.001]],notes:'Keep exact notes',characteristics:[{stars:2}]}],
      owners:[{sectorId:sector,pathId:'aaaaaaaa-0000-4000-8000-000000000002',membershipRevision:1}],
      ...(id===retired?{retiredAt:'2026-10-07T00:00:00.000Z'}:{})});
    sql(`SELECT rockdev.activate_hierarchy_epoch_v2(repeat('a',64),repeat('a',64),repeat('a',64),'access-upgrade-fixture','${actor}');
      INSERT INTO rockdev.development_place_containers
        (id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
      VALUES('${sector}','SECTOR',0,'Upgrade fixture','POTENTIAL_UNVISITED',ST_SetSRID(ST_Point(-8.5,40),4326),
        ST_MakeEnvelope(-8.51,39.99,-8.49,40.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT','${actor}');
      INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by)
      VALUES('${parking}','Upgrade parking',ST_SetSRID(ST_Point(-8.52,40),4326),'{"source":"MANUAL"}','${actor}');
      ${[active,retired].map(id=>`INSERT INTO rockdev.shared_approaches
        (id,parking_id,payload,created_by,retired_at,retirement_reason) VALUES('${id}','${parking}',
        '${JSON.stringify(payload(id))}','${actor}',${id===retired?"'2026-10-07T00:00:00Z','Retained history'":'NULL,NULL'});
        INSERT INTO rockdev.shared_approach_owners(approach_id,sector_id,path_id,membership_revision,retired_at)
          VALUES('${id}','${sector}','aaaaaaaa-0000-4000-8000-000000000002',1,${id===retired?"'2026-10-07T00:00:00Z'":'NULL'});
        INSERT INTO rockdev.shared_approach_revisions(approach_id,record_revision,actor_user_id,mutation_id,payload,payload_sha256)
          SELECT id,1,created_by,'${randomUUID()}',payload,rockdev.canonical_json_sha256(payload) FROM rockdev.shared_approaches WHERE id='${id}';
        INSERT INTO rockdev.shared_approach_component_revisions(approach_id,component_kind,component_id,revision,payload,payload_sha256,actor_user_id,mutation_id)
          SELECT id,'GEOMETRY','aaaaaaaa-0000-4000-8000-000000000002',7,payload->'paths'->0,
            rockdev.canonical_json_sha256(payload->'paths'->0),created_by,'${randomUUID()}' FROM rockdev.shared_approaches WHERE id='${id}';`).join('\n')}`);
    const snapshot=()=>JSON.parse(sql(`SELECT json_build_object(
      'current',(SELECT json_agg(to_jsonb(a) ORDER BY id) FROM rockdev.shared_approaches a),
      'owners',(SELECT json_agg(to_jsonb(a) ORDER BY approach_id) FROM rockdev.shared_approach_owners a),
      'history',(SELECT json_agg(to_jsonb(a) ORDER BY approach_id) FROM rockdev.shared_approach_revisions a WHERE record_revision=1),
      'components',(SELECT json_agg(to_jsonb(a) ORDER BY approach_id) FROM rockdev.shared_approach_component_revisions a))`));
    const original=snapshot(),guard=all.find(m=>m.version==='26302_retired_approach_representation_upgrade.sql'),
      conversion=all.find(m=>m.version==='264_entry_free_shared_access_v3.sql');assert(guard&&conversion);
    const split=conversion.sql.indexOf('UPDATE rockdev.shared_approaches approach\n');assert(split>0);
    const update=`UPDATE rockdev.shared_approaches approach SET record_revision=record_revision+1,access_schema_version=3,
      payload=jsonb_set(payload,'{paths}',(SELECT jsonb_agg(p-'entryPointId') FROM jsonb_array_elements(payload->'paths') p),false)
      WHERE id='${retired}'`;
    const mustReject=statement=>`DO $test$ DECLARE rejected boolean:=false; BEGIN
      BEGIN ${statement}; EXCEPTION WHEN raise_exception THEN
        IF SQLERRM<>'shared approach retirement is permanent' THEN RAISE; END IF; rejected:=true;
      END; IF NOT rejected THEN RAISE EXCEPTION 'Retirement guard accepted an invalid write'; END IF; END $test$;`;
    const upgrade=`${guard.sql}\n${conversion.sql.slice(0,split)}
      ${mustReject(update.replace("WHERE id="," ,retired_at=NULL,retirement_reason=NULL WHERE id="))}
      ${mustReject(update.replace("WHERE id="," ,updated_at=updated_at+interval '1 second' WHERE id="))}
      SET LOCAL ROLE rockdev_api; ${mustReject(update)} RESET ROLE;
      ${conversion.sql.slice(split)}
      INSERT INTO rockdev.schema_migrations(version,sha256) VALUES('${guard.version}','${guard.sha256}'),('${conversion.version}','${conversion.sha256}');
      ${mustReject(`UPDATE rockdev.shared_approaches SET record_revision=record_revision+1 WHERE id='${retired}'`)}`;
    sql('BEGIN;\n'+upgrade+'\nROLLBACK;');assert.deepEqual(snapshot(),original);
    assert.equal(sql("SELECT count(*) FROM information_schema.columns WHERE table_schema='rockdev' AND table_name='shared_approaches' AND column_name='access_schema_version'"),'0');
    t.diagnostic('Failed/rolled-back upgrades preserve the original schema, rows and guards');
    sql('BEGIN;\n'+upgrade+'\nCOMMIT;');
    const after=snapshot(),oldRetired=original.current.find(r=>r.id===retired),newRetired=after.current.find(r=>r.id===retired);
    const projected=structuredClone(oldRetired.payload);for(const path of projected.paths)delete path.entryPointId;
    assert.deepEqual(newRetired,{...oldRetired,record_revision:2,access_schema_version:3,payload:projected});
    assert.deepEqual(after.owners,original.owners);assert.deepEqual(after.history,original.history);
    assert.deepEqual(after.components.filter(r=>r.representation_version===2).map(({representation_version,...row})=>row),original.components);
    assert.equal(after.components.filter(r=>r.representation_version===3).length,4);
    sql(all.filter(m=>m.version.localeCompare(conversion.version)>0).map(migrate).join('\n'));
    assert.equal(sql("SELECT tgenabled FROM pg_trigger WHERE tgrelid='rockdev.shared_approaches'::regclass AND tgname='shared_approach_current_revision'"),'O');
    assert.equal(sql('SELECT count(*) FROM rockdev.schema_migrations'),String(all.length));
    t.diagnostic('Both active and retired approaches converted; immutable history and stranded ownership remained exact');
  }finally{
    if(container){
      const actual=JSON.parse(docker(['inspect',container]))[0];assert.equal(actual.Id,container);
      assert.equal(actual.Name,'/'+name);assert.equal(actual.Config.Labels['de.topomare.fixture'],'access-v3-upgrade');
      assert(actual.Mounts.every(m=>m.Type==='tmpfs'));docker(['rm','-f',container]);
      t.diagnostic(JSON.stringify({removedContainer:container,sharedImagePreserved:true}));
    }
  }
});
