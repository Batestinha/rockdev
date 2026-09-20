/** Explicit development verification using a hash-bound retained Rockdev boundary. */
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {lstat,readFile,writeFile} from 'node:fs/promises';
import {z} from 'zod';
import {UuidSchema,Sha256Schema} from '@topomare/rockdev-contracts';
import {createDatabasePool} from '../../services/api/src/database.js';
import {NationalAcquisitionService} from '../../services/api/src/rockdev/national-acquisition-service.js';
const [path,expected]=process.argv.slice(2),file=process.env.ROCKDEV_DATABASE_URL_FILE;
assert(path&&path.startsWith('/')&&file&&expected?.match(/^[a-f0-9]{64}$/u));
const url=new URL((await readFile(file,'utf8')).trim());
assert(url.hostname==='127.0.0.1'&&url.port==='55488'&&url.pathname==='/rockdev_scanning_retained_20260920','Own retained-source test database required');
const info=await lstat(path);assert(info.isFile()&&!info.isSymbolicLink()&&info.size<16*1024**2);
const bytes=await readFile(path);assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
// A reviewed national boundary has more vertices than an interactive drawn area.
// The exact retained file is bounded above and never accepted by a public route.
const point=z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]);
const retainedArea=z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(z.array(point).min(4).max(200000)).min(1).max(1000)).min(1).max(2000)}).strict();
const boundary=z.object({id:UuidSchema,mutation_id:UuidSchema,boundary:retainedArea,
  source_sha256:Sha256Schema,request_sha256:Sha256Schema,reviewed_by:UuidSchema,reviewed_at:z.string()}).strict().parse(JSON.parse(bytes.toString('utf8')));
const db=createDatabasePool(url.toString());
try{
  const start=performance.now();
  await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$2,ST_Multi(ST_GeomFromGeoJSON($3)),$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [boundary.id,boundary.mutation_id,JSON.stringify(boundary.boundary),boundary.source_sha256,boundary.request_sha256,boundary.reviewed_by,boundary.reviewed_at]);
  const grid=(await db.query('SELECT cells,recipe FROM rockdev.scanning_mainland_grid_snapshots WHERE boundary_id=$1',[boundary.id])).rows[0]!;
  assert(grid.cells>100_000&&grid.cells<1_000_000);
  // This creates acquisition metadata in the isolated fixture. No provider
  // request, download or worker claim is performed by this verification script.
  const actor=(await db.query('SELECT actor_user_id id FROM rockdev.national_acquisition_plans ORDER BY created_at LIMIT 1')).rows[0]?.id??randomUUID();
  const acquisition=await new NationalAcquisitionService(db).start(actor,{boundaryId:boundary.id,
    configuration:{maximumQueuedCells:24,maximumDownloadBytes:1073741824}});
  const proof={boundaryId:boundary.id,sourceSha256:boundary.source_sha256,grid,acquisition,actor,elapsedMs:Math.round(performance.now()-start)};
  await writeFile(path+'.scanning-proof.json',JSON.stringify(proof,null,2));console.log(JSON.stringify(proof));
}finally{await db.end();}
