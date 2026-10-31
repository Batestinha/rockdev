import pg from 'pg';
import {privateDatabase} from './lib/dataset-refresh-pipeline.js';
const path=process.env.ROCKDEV_DATABASE_URL_FILE;
if(!path)throw Error('Rockdev database capability required');
const pool=new pg.Pool({connectionString:await privateDatabase(path),max:1}),client=await pool.connect();
try{
 await client.query('BEGIN');
 const active=await client.query(`SELECT 1 FROM rockdev.dataset_refresh_schedules WHERE key NOT IN ('orthophotos','lidar') AND claim_until>clock_timestamp()
 UNION ALL SELECT 1 FROM rockdev.land_data_sources WHERE claim_until>clock_timestamp() LIMIT 1`);
 if(active.rowCount)throw Error('An active producer geography claim must finish before handoff');
 const schedules=await client.query(`UPDATE rockdev.dataset_refresh_schedules SET enabled=false,claim_token=NULL,claim_until=NULL,claimed_generation=NULL,
 deferred_reason='Common geography is owned by Rockexplorer' WHERE key NOT IN ('orthophotos','lidar') AND enabled RETURNING key`);
 const land=await client.query('UPDATE rockdev.land_data_sources SET enabled=false WHERE enabled RETURNING key');
 await client.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.geography','rockdev.geography.handed_off','rockdev.geography','rockexplorer',$1::jsonb)`,[JSON.stringify({schedules:schedules.rows,land:land.rows})]);
 await client.query('COMMIT');console.info(JSON.stringify({fenced:true,schedules:schedules.rows,land:land.rows,privateDatasetsRetained:['orthophotos','lidar']}));
}catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();await pool.end();}
