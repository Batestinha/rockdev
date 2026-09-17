/** Operator-only activation of a reviewed immutable grid packet. No remote fetches. */
import {readFile,stat} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import pg from 'pg';
import {z} from 'zod';
import {GeographicPriorityMetadataSchema} from '@topomare/rockdev-contracts';
const [path,expectedSha]=process.argv.slice(2);
if(!path?.startsWith('/')||!expectedSha?.match(/^[a-f0-9]{64}$/))throw Error('Absolute reviewed packet and expected SHA-256 required');
if((await stat(path)).size>64*1024**2)throw Error('Geographic packet exceeds 64 MiB');
const bytes=await readFile(path),sha=createHash('sha256').update(bytes).digest('hex');if(sha!==expectedSha)throw Error('Reviewed geographic packet changed');
const packet=z.object({metadata:GeographicPriorityMetadataSchema,cells:z.array(z.tuple([
  z.number().int().min(-4000).max(4000),z.number().int().min(-4000).max(4000),z.number().int().min(0).max(2),
  z.number().int().nonnegative().max(1000),z.array(z.enum(['ARRABIDA','SNAC','REN','REFLOA'])).max(4)
])).min(1).max(500000)}).strict().parse(JSON.parse(bytes.toString('utf8')));
const file=process.env.ROCKDEV_DATABASE_URL_FILE;if(!file)throw Error('Operator database URL file required');
const c=new pg.Client({connectionString:(await readFile(file,'utf8')).trim()});await c.connect();
try {
  await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-geographic-plan',0))");
  const previous=(await c.query('SELECT id FROM rockdev.discovery_geographic_plans WHERE sha256=$1',[sha])).rows[0];
  if(previous){
    const changed=await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1 WHERE plan_id IS DISTINCT FROM $1::uuid',[previous.id]);
    if(changed.rowCount)await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
      SELECT actor_user_id,'rockdev.discovery.geographic.order.applied','rockdev.discovery','MAINLAND',$2
      FROM rockdev.discovery_geographic_plans WHERE id=$1`,[previous.id,JSON.stringify({planId:previous.id,sha256:sha,reactivated:true})]);
    await c.query('COMMIT');console.log(JSON.stringify({alreadyImported:true,id:previous.id,reactivated:!!changed.rowCount}));
  }
  else {
    const actor=(await c.query('SELECT actor_user_id FROM rockdev.national_acquisition_plans ORDER BY created_at DESC LIMIT 1')).rows[0]?.actor_user_id;
    if(!actor)throw Error('Configured mainland acquisition owner is required');
    if(!(await c.query('SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries WHERE id=$1',[packet.metadata.mainlandBoundaryId])).rowCount)throw Error('Packet uses an unknown mainland boundary');
    const id=randomUUID();await c.query('INSERT INTO rockdev.discovery_geographic_plans(id,sha256,metadata,actor_user_id) VALUES($1,$2,$3,$4)',[id,sha,JSON.stringify(packet.metadata),actor]);
    for(let i=0;i<packet.cells.length;i+=2000)await c.query(`INSERT INTO rockdev.discovery_geographic_cells(plan_id,cell_x,cell_y,phase,distance_band,regions)
      SELECT $1,(v->>0)::int,(v->>1)::int,(v->>2)::int,(v->>3)::int,ARRAY(SELECT jsonb_array_elements_text(v->4)) FROM jsonb_array_elements($2::jsonb) v`,[id,JSON.stringify(packet.cells.slice(i,i+2000))]);
    const actual=(await c.query('SELECT phase,count(*)::int n FROM rockdev.discovery_geographic_cells WHERE plan_id=$1 GROUP BY phase',[id])).rows;
    if(packet.metadata.phases.some(p=>p.cells!==(actual.find(r=>r.phase===p.phase)?.n??0)))throw Error('Geographic phase counts differ from reviewed metadata');
    await c.query(`INSERT INTO rockdev.discovery_geographic_acquisitions(plan_id,cell_x,cell_y,ordering)
      SELECT DISTINCT ON(x,y) $1::uuid,x,y,jsonb_build_object('planId',$1::text,'phase',g.phase,'band',g.distance_band,'regions',g.regions)
      FROM rockdev.discovery_geographic_cells g
      CROSS JOIN LATERAL generate_series(floor(g.cell_x*512.0/8000)::int,ceil((g.cell_x+1)*512.0/8000)::int-1) x
      CROSS JOIN LATERAL generate_series(floor(g.cell_y*512.0/8000)::int,ceil((g.cell_y+1)*512.0/8000)::int-1) y
      WHERE g.plan_id=$1::uuid ORDER BY x,y,g.phase,g.distance_band,g.cell_x,g.cell_y`,[id]);
    const missing=(await c.query(`SELECT count(*)::int n FROM rockdev.national_acquisition_cells a WHERE NOT EXISTS(
      SELECT 1 FROM rockdev.discovery_geographic_acquisitions g WHERE g.plan_id=$1 AND g.cell_x=a.cell_x AND g.cell_y=a.cell_y)`,[id])).rows[0].n;
    if(missing)throw Error(`Geographic packet omits ${missing} mainland acquisition areas`);
    await c.query('UPDATE rockdev.discovery_geographic_control SET plan_id=$1',[id]);
    await c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail) VALUES($1,'rockdev.discovery.geographic.order.applied','rockdev.discovery','MAINLAND',$2)`,[actor,JSON.stringify({planId:id,sha256:sha,metadata:packet.metadata})]);
    await c.query('COMMIT');console.log(JSON.stringify({applied:true,id,sha256:sha,cells:packet.cells.length,phases:packet.metadata.phases}));
  }
}catch(error){await c.query('ROLLBACK');throw error;}finally{await c.end();}
