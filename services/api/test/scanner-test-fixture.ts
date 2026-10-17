import pg,{type PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
export async function scannerFixture(run:(client:PoolClient,db:DatabasePool)=>Promise<void>){
  const url=process.env.ROCKDEV_TEST_DATABASE_URL;
  if(!url||new URL(url).pathname!=='/rockdev_scanner_unattended')throw Error('Use the isolated scanner unattended database');
  const pool=new pg.Pool({connectionString:url,max:1}),client=await pool.connect();let serial=0;const stack:string[]=[];
  const scoped={query:async(sql:string,args?:unknown[])=>{
    if(/^BEGIN(?:\s|$)/u.test(sql)){const name=`scanner_${++serial}`;stack.push(name);return client.query(`SAVEPOINT ${name}`);}
    if(sql==='COMMIT')return client.query(`RELEASE SAVEPOINT ${stack.pop()!}`);
    if(sql==='ROLLBACK')return client.query(`ROLLBACK TO SAVEPOINT ${stack.pop()!}`);
    return client.query(sql,args);
  },release:()=>{}} as unknown as PoolClient;
  try{await client.query('BEGIN');await run(client,{query:client.query.bind(client),connect:async()=>scoped} as unknown as DatabasePool);}
  finally{await client.query('ROLLBACK');client.release();await pool.end();}
}
