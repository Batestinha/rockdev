import {PriorityCellSchema,PrioritySelectionGeometrySchema,PrioritySelectionResultSchema,PrioritySelectionPreviewSchema,
  type PriorityCell} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import type {DiscoveryDatabase} from './discovery-support.js';
import {discoveryFail} from './discovery-support.js';
import {scanningInputs,policyMaskForCell} from './scanning-plan-service.js';
import {manualBatchForEdit,prepareManualEditCells} from './scanning-manual-edit-service.js';

const pending="state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')";
export async function resolvePrioritySelection(db:DiscoveryDatabase,raw:unknown) {
  const manual=z.object({manualRequestId:z.string().uuid()}).strict().safeParse(raw);
  if(manual.success){
    await manualBatchForEdit(db,manual.data.manualRequestId);
    const cells=(await db.query(`SELECT cell_x x,cell_y y,concat('512:',cell_x,':',cell_y) id,
      ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(cell_x*512,cell_y*512,(cell_x+1)*512,(cell_y+1)*512,3763),4326))::jsonb geometry
      FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x,cell_y LIMIT 100`,[manual.data.manualRequestId])).rows;
    return PrioritySelectionResultSchema.parse({count:cells.length,limit:100,oversized:false,cells});
  }
  const input=PrioritySelectionGeometrySchema.parse(raw),point='point' in input;
  const geometry=point?{type:'Point',coordinates:input.point}:input.geometry;
  if(JSON.stringify(geometry).length>32000)discoveryFail('selection_geometry_bound','Choose a simpler selection');
  const bounds=(await db.query(`SELECT ST_IsValid(g) valid,ST_IsEmpty(g) empty,
    (floor(ST_XMax(g)/512)-floor(ST_XMin(g)/512)+1)*(floor(ST_YMax(g)/512)-floor(ST_YMin(g)/512)+1) cells
    FROM (SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3763) g) q`,[JSON.stringify(geometry)])).rows[0]!;
  if(!bounds.valid||bounds.empty)discoveryFail('selection_geometry','Choose a valid selection');
  if(Number(bounds.cells)>10000)discoveryFail('selection_geometry_bound','This selection exceeds 100 cells. Zoom in or draw a smaller rectangle.');
  const rows=(await db.query(`WITH q AS (SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3763) g),
    cells AS (SELECT grid.i x,grid.j y,grid.geom FROM q CROSS JOIN LATERAL ST_SquareGrid(512,q.g) grid
      WHERE CASE WHEN $2 THEN grid.i=floor(ST_X(q.g)/512) AND grid.j=floor(ST_Y(q.g)/512)
        ELSE ST_Relate(grid.geom,q.g,'T********') END),
    land AS (SELECT ST_Transform(boundary,3763) g FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)
    SELECT c.x,c.y,concat('512:',c.x,':',c.y) id,ST_AsGeoJSON(ST_Transform(c.geom,4326))::jsonb geometry FROM cells c
    WHERE EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a
      WHERE c.x*512<(a.cell_x+1)*8000 AND (c.x+1)*512>a.cell_x*8000 AND c.y*512<(a.cell_y+1)*8000 AND (c.y+1)*512>a.cell_y*8000)
      AND EXISTS(SELECT 1 FROM land WHERE ST_Relate(c.geom,land.g,'T********')) ORDER BY c.x,c.y`,[JSON.stringify(geometry),point])).rows;
  return PrioritySelectionResultSchema.parse({count:rows.length,limit:100,oversized:rows.length>100,cells:rows.length>100?[]:rows});
}

export async function previewPrioritySelection(db:DiscoveryDatabase,raw:unknown) {
  const input=z.union([z.array(PriorityCellSchema).max(100),z.object({manualRequestId:z.string().uuid(),cells:z.array(PriorityCellSchema).max(100)}).strict()]).parse(raw);
  const manual=Array.isArray(input)?undefined:await manualBatchForEdit(db,input.manualRequestId),cells=Array.isArray(input)?input:input.cells;
  if(new Set(cells.map(c=>`${c.x}:${c.y}`)).size!==cells.length)discoveryFail('scan_cells_duplicate','Select each cell once');
  const inputs=manual?.inputs??await scanningInputs(db);
  if(inputs){
    const pendingCount=Number((await db.query("SELECT count(*) n FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')")).rows[0]!.n)
      -(manual?.cells.filter(c=>['PENDING','BLOCKED'].includes(c.state)).length??0);
    const edited=manual?await prepareManualEditCells(db,manual,cells):undefined;
    const rows=[];
    for(const cell of cells){
      const prepared=edited?.find(c=>c.cell_x===cell.x&&c.cell_y===cell.y);
      const mask=prepared?.mask??await policyMaskForCell(db,[cell.x*512,cell.y*512,(cell.x+1)*512,(cell.y+1)*512],'EPSG:3763',256,inputs);
      const detail=prepared?{...prepared.detail,state:prepared.state,reason:prepared.reason}:(await db.query('SELECT rockdev.scanning_cell_resolution($1,$2,$3,$4) d',
        [cell.x,cell.y,JSON.stringify(inputs),JSON.stringify(mask)])).rows[0]!.d;
      const state=detail.state==='SCANNED'?'READY':detail.state==='SKIPPED'?'SKIPPED':detail.state==='UNAVAILABLE'?'NO_DATA':
        detail.state==='BLOCKED'?'NEEDS_ATTENTION':['SOURCE_REGISTRATION_PENDING','REQUIRED_INPUT_UNRESOLVED'].includes(detail.reason)?'WAITING_DATA':
          detail.reason==='MAP_PUBLICATION_PENDING'?'WAITING_PUBLICATION':'QUEUED';
      const needs=state==='WAITING_DATA'?'DOWNLOAD':state==='QUEUED'?'SCAN':state==='WAITING_PUBLICATION'?'PUBLICATION':
        state==='READY'?'READY':state==='NEEDS_ATTENTION'?'ATTENTION':'EXCLUDED';
      rows.push({...cell,status:{state,reason:detail.reason??null,retryAt:null,published:detail.published??0,publicationTotal:detail.requiredScans??0},needs});
    }
    const additional=edited?edited.filter(c=>['PENDING','BLOCKED'].includes(c.state)).length:cells.length;
    return PrioritySelectionPreviewSchema.parse({pending:pendingCount,additional,limit:100,canSubmit:pendingCount+additional<=100,cells:rows});
  }
  const pendingCount=Number((await db.query(`SELECT count(*) n FROM rockdev.discovery_manual_scan_cells WHERE ${pending}`)).rows[0]!.n);
  const rows=[];let additional=0;
  const statuses=(await db.query(`SELECT selected.x,selected.y,rockdev.discovery_cell_status(selected.x,selected.y) status,
    EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE selected.x*512<(a.cell_x+1)*8000 AND (selected.x+1)*512>a.cell_x*8000
      AND selected.y*512<(a.cell_y+1)*8000 AND (selected.y+1)*512>a.cell_y*8000) inside,
    EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_cells WHERE cell_x=selected.x AND cell_y=selected.y AND ${pending}) pending
    FROM jsonb_to_recordset($1::jsonb) AS selected(x int,y int)`,[JSON.stringify(cells)])).rows;
  for(const row of statuses) {
    const cell={x:row.x as number,y:row.y as number};
    if(!row.inside)discoveryFail('scan_cell_outside_survey','Choose cells within the mainland survey');
    const state=row.status.state;
    const needs=state==='WAITING_DATA'?'DOWNLOAD':['QUEUED','RUNNING'].includes(state)?'SCAN':
      ['WAITING_PUBLICATION','PUBLISHING'].includes(state)?'PUBLICATION':state==='READY'?'READY':state==='NEEDS_ATTENTION'?'ATTENTION':'EXCLUDED';
    if(!row.pending&&!['READY','SKIPPED','NO_DATA'].includes(state))additional++;
    rows.push({...cell,status:row.status,needs});
  }
  return PrioritySelectionPreviewSchema.parse({pending:pendingCount,additional,limit:100,canSubmit:pendingCount+additional<=100,cells:rows});
}
