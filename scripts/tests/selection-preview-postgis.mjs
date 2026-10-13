// Invoked by a real browser against the task-owned unpublished PostGIS fixture.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.ts';
import {previewScanningDataset,previewOverlayObjects} from '../../services/api/src/rockdev/overlay-service.ts';
import {configureScanningSource,requestScanningSourceRefresh,completeScanningSourceRefresh,commandScanningSelection,scanningSelectionCells} from '../../services/api/src/rockdev/scanning-selection-service.ts';

import {discoveryDigest as hash} from '../../services/api/src/rockdev/discovery-support.ts';
const db=new pg.Client({host:'127.0.0.1',user:'rockdev_owner',database:'rockdev',connectionTimeoutMillis:5000});
let transaction=0;
const pool={query:(...a)=>db.query(...a),connect:async()=>{const name='browser_'+(++transaction);return {query:(sql,p)=>db.query(sql.startsWith('BEGIN')?'SAVEPOINT '+name:sql==='COMMIT'?'RELEASE SAVEPOINT '+name:sql==='ROLLBACK'?'ROLLBACK TO SAVEPOINT '+name:sql,p),release(){}};}};
const checks=[],check=(name,value)=>{checks.push({name,passed:Boolean(value)});assert(value,name);};
await db.connect();
try{
 if(!(await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present){
  for(const role of ['rockdev_api','rockdev_operator','rockdev_map_pack_worker','rockdev_mergin_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker','rockdev_drawpile_export_worker','rockdev_media_retention_worker','rockdev_recording_provider'])await db.query(`CREATE ROLE ${role} NOINHERIT NOSUPERUSER`);
 }
 for(const file of await readMigrationFiles()){
  if((await db.query("SELECT to_regclass('rockdev.schema_migrations') present")).rows[0].present&&(await db.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[file.version])).rowCount)continue;
  await db.query('BEGIN');
  if(file.version.startsWith('236_'))await db.query(await readFile(new URL('./migration-boundary-fixture.sql',import.meta.url),'utf8'));
  await db.query(file.sql);await db.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[file.version,file.sha256]);await db.query('COMMIT');
 }
 await db.query('BEGIN');await db.query("SET LOCAL statement_timeout='20s'");
 const actor=randomUUID(),boundary=randomUUID(),sourceId=randomUUID();
 await db.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
   VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,16384,16384,3763),4326)),$2,$2,$3,clock_timestamp())`,[boundary,hash(boundary),actor]);
 await configureScanningSource(pool,actor,{requestId:randomUUID(),expectedRevision:0,id:sourceId,key:'fixture.preview.'+sourceId,label:'Connected rock patch',
   adapter:{key:'geojson-file',kind:'STRUCTURED_FILE',config:{}},refreshDays:30,enabled:true});
 const snapshotId=randomUUID();
 await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId,expectedRevision:1,reason:'ON_DEMAND'});
 const geometry=(await db.query(`SELECT ST_AsGeoJSON(ST_Transform(ST_Difference(ST_MakeEnvelope(1,1,10239,10239,3763),ST_MakeEnvelope(4095,4095,4609,4609,3763)),4326))::jsonb geometry`)).rows[0].geometry;
 await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'fixture',acquiredAt:new Date().toISOString(),sha256:'a'.repeat(64),
   features:[{id:'patch',name:'Connected rock patch',geometry,properties:{}}],acquisition:{kind:'FILE',name:'patch.geojson',byteSize:1000,sha256:'b'.repeat(64)}});
 const ref={kind:'SOURCE',sourceId,snapshotId,featureId:'patch'},wholeDataset={sourceId,snapshotId};
 const legacy=await previewScanningDataset(db,{objects:[ref]});
 check('legacy-client-keeps-bounded-200-cell-response',legacy.cells.length===200&&legacy.truncated&&legacy.cellCount>200);
 const full=await previewScanningDataset(db,{objects:[ref],cellLimit:5000});
 check('complete-connected-patch-is-previewed',!full.truncated&&full.cells.length===full.cellCount&&full.cellCount===legacy.cellCount);
 check('cell-preview-has-no-duplicates',new Set(full.cells.map(c=>c.x+':'+c.y)).size===full.cellCount);
 check('polygon-hole-is-preserved',!full.cells.some(c=>c.x===8&&c.y===8));
 const whole=await previewScanningDataset(db,{wholeDataset,cellLimit:5000});
 check('whole-dataset-honors-the-same-grid-limit',!whole.truncated&&whole.cells.length===full.cellCount);
 const bounded=await previewScanningDataset(db,{objects:[ref],cellLimit:10});check('large-area-truncation-remains-explicit',bounded.truncated&&bounded.cells.length===10&&bounded.cellCount===full.cellCount);
 const id=randomUUID();let saved=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId:id,name:'Retained source selection'});
 saved=await commandScanningSelection(pool,actor,{action:'ADD_OBJECTS',requestId:randomUUID(),selectionId:id,expectedRevision:saved.selection.revision,objects:[ref]});
 check('all-previewed-cells-are-added-to-one-draft',saved.selection.state==='DRAFT'&&saved.selection.cellCount===full.cellCount);
 const cells=full.cells.slice(1).map(({x,y})=>({x,y}));
 saved=await commandScanningSelection(pool,actor,{action:'REPLACE_CELLS',requestId:randomUUID(),selectionId:id,expectedRevision:saved.selection.revision,cells});
 check('a-dataset-cell-can-be-removed-before-queueing',saved.selection.cellCount===full.cellCount-1&&saved.selection.state==='DRAFT');
 check('geology-and-settlement-rules-stay-mandatory',saved.selection.filters.geology&&saved.selection.filters.settlements);
 check('drawing-color-migration-default-is-pink',(await db.query("SELECT column_default FROM information_schema.columns WHERE table_schema='rockdev' AND table_name='topo_lines' AND column_name='line_color'")).rows[0].column_default.includes('#ff00e3'));
 console.log(JSON.stringify({passed:true,checks,cellCount:full.cellCount}));
}finally{await db.query('ROLLBACK').catch(()=>{});await db.end();}
