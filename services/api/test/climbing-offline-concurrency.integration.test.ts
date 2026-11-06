import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import pg from 'pg';
import {it,expect} from 'vitest';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingOffline} from '../src/rockdev/climbing-offline.js';
import {withClimbingActor} from '../src/rockdev/climbing-actor.js';
import type {DatabasePool} from '../src/database.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
it.skipIf(!file)('reads the committed basis after waiting for another workspace to release its field lock',async()=>{
  const url=new URL((await readFile(file!,'utf8')).trim());
  const port=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_PORT;
  if(url.hostname!=='127.0.0.1'||url.pathname!=='/rockdev'||!['55487','55488',port].includes(url.port))
    throw Error('Dedicated discovery PostgreSQL fixture required');
  const pool=new pg.Pool({connectionString:url.toString(),max:3});
  const writer=await pool.connect(),reader=await pool.connect(),id=randomUUID(),actor=randomUUID();
  const record=ClimbingRecordSchema.parse({id,parentId:null,kind:'REGION',revision:1,name:'Concurrent owner workspace',
    description:'',visibility:'PRIVATE',stage:'DEVELOPMENT_STARTED',generated:false,
    spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
  const owner={editorWorkspace:async()=>({revision:'fixture',places:[{record,placeId:id,kind:'REGION'}],problems:[],access:[]})} as unknown as ClimbingClient;
  const service=new ClimbingOffline({query:reader.query.bind(reader),connect:async()=>({query:reader.query.bind(reader),release(){}})} as unknown as DatabasePool,owner);
  let pending:Promise<unknown>|undefined;
  try{
    await writer.query(`INSERT INTO rockdev.collaboration_field_revisions(record_kind,record_id,field_key) VALUES('PLACE',$1,'NAME')`,[id]);
    await writer.query('BEGIN');
    await writer.query('SELECT 1 FROM rockdev.collaboration_field_revisions WHERE record_id=$1 FOR UPDATE',[id]);
    const pid=(await reader.query('SELECT pg_backend_pid() pid')).rows[0].pid;
    pending=withClimbingActor(actor,{kind:'BEARER',token:'isolated-fixture'},()=>service.run(actor,async()=>service.current()!.fieldRevisions));
    void pending.catch(()=>undefined);
    let waiting=false;
    for(let attempt=0;attempt<100;attempt++){
      const state=(await pool.query('SELECT wait_event_type FROM pg_stat_activity WHERE pid=$1',[pid])).rows[0];
      if(state?.wait_event_type==='Lock'){waiting=true;break;}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
    expect(waiting).toBe(true);
    await writer.query(`UPDATE rockdev.collaboration_field_revisions SET revision=2 WHERE record_id=$1`,[id]);
    await writer.query(`INSERT INTO rockdev.climbing_field_bases(record_kind,record_id,field_key,field_revision,canonical_id,canonical_revision,value)
      VALUES('PLACE',$1,'NAME',2,$3,1,$2)`,[id,JSON.stringify(record.name),id]);
    await writer.query('COMMIT');
    expect(await pending).toEqual([{recordKind:'PLACE',recordId:id,fieldKey:'NAME',revision:2}]);
    expect((await writer.query('SELECT count(*)::int count FROM rockdev.climbing_field_bases WHERE record_id=$1',[id])).rows[0].count).toBe(1);
  }finally{
    await writer.query('ROLLBACK');await pending?.catch(()=>undefined);
    writer.release();reader.release();await pool.end();
  }
},15_000);
