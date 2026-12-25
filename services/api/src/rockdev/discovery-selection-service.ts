import {PriorityCellSchema,PrioritySelectionGeometrySchema,PrioritySelectionResultSchema,PrioritySelectionPreviewSchema,
  type PriorityCell} from '@topomare/rockdev-contracts';
import {z} from 'zod';
import type {DiscoveryDatabase} from './discovery-support.js';
import {discoveryFail} from './discovery-support.js';
import {scanningInputs,policyMaskForCell} from './scanning-plan-service.js';
import {manualBatchForEdit,prepareManualEditCells} from './scanning-manual-edit-service.js';
import {selectionCellCtes} from './scanning-selection-geometry.js';
import {gridSql,scannerGrid} from './regional-grid.js';

const pending="state IN ('WAITING_DATA','QUEUED','RUNNING','WAITING_PUBLICATION','PUBLISHING','NEEDS_ATTENTION')";
export async function resolvePrioritySelection(db:DiscoveryDatabase,raw:unknown) {
  const manual=z.object({manualRequestId:z.string().uuid()}).strict().safeParse(raw);
  const grid=await scannerGrid(db),sql=gridSql(grid);
  if(manual.success){
    await manualBatchForEdit(db,manual.data.manualRequestId);
    const cells=(await db.query(`SELECT cell_x x,cell_y y,${sql.id('cell_x','cell_y')} id,
      ${sql.geoJson('cell_x','cell_y')} geometry
      FROM rockdev.scanning_manual_cells WHERE request_id=$1 ORDER BY cell_x,cell_y`,[manual.data.manualRequestId])).rows;
    return PrioritySelectionResultSchema.parse({count:cells.length,limit:null,oversized:false,cells});
  }
  const input=PrioritySelectionGeometrySchema.parse(raw),point='point' in input;
  const geometry=point?{type:'Point',coordinates:input.point}:input.geometry;
  if(JSON.stringify(geometry).length>32000)discoveryFail('selection_geometry_bound','Choose a simpler selection');
  const bounds=(await db.query(`SELECT ST_IsValid(g) valid,ST_IsEmpty(g) empty
    FROM (SELECT ST_SetSRID(ST_GeomFromGeoJSON($1),4326) g) q`,[JSON.stringify(geometry)])).rows[0]!;
  if(!bounds.valid||bounds.empty)discoveryFail('selection_geometry','Choose a valid selection');
  const requested=`requested AS MATERIALIZED (
    SELECT ${sql.native('ST_SetSRID(ST_GeomFromGeoJSON($1),4326)')} geometry)`;
  const pointCells=`land AS MATERIALIZED (
    SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1
  ), cells AS (
    SELECT grid.i cell_x,grid.j cell_y
    FROM requested r CROSS JOIN land CROSS JOIN LATERAL ST_SquareGrid(${sql.cell},r.geometry) grid
    WHERE grid.i=floor(ST_X(r.geometry)/${sql.cell}) AND grid.j=floor(ST_Y(r.geometry)/${sql.cell}) AND EXISTS(
      SELECT 1 FROM rockdev.scanning_mainland_fragments f WHERE f.boundary_id=land.id
        AND f.geometry && r.geometry AND ST_Covers(f.geometry,r.geometry)
        AND ST_Relate(grid.geom,f.geometry,'T********'))
  )`;
  const rows=(await db.query(`WITH ${requested},${point?pointCells:selectionCellCtes(grid)}
    SELECT cell_x x,cell_y y,${sql.id('cell_x','cell_y')} id,
      ${sql.geoJson('cell_x','cell_y')} geometry
    FROM cells ORDER BY cell_x,cell_y`,[JSON.stringify(geometry)])).rows;
  return PrioritySelectionResultSchema.parse({count:rows.length,limit:null,oversized:false,cells:rows});
}

export async function previewPrioritySelection(db:DiscoveryDatabase,raw:unknown) {
  const input=z.union([z.array(PriorityCellSchema),z.object({manualRequestId:z.string().uuid(),cells:z.array(PriorityCellSchema)}).strict()]).parse(raw);
  const manual=Array.isArray(input)?undefined:await manualBatchForEdit(db,input.manualRequestId),cells=Array.isArray(input)?input:input.cells;
  if(new Set(cells.map(c=>`${c.x}:${c.y}`)).size!==cells.length)discoveryFail('scan_cells_duplicate','Select each cell once');
  const inputs=manual?.inputs??await scanningInputs(db),grid=await scannerGrid(db),sql=gridSql(grid);
  if(inputs){
    const pendingCount=Number((await db.query("SELECT count(*) n FROM rockdev.scanning_manual_cells WHERE state IN ('PENDING','BLOCKED')")).rows[0]!.n)
      -(manual?.cells.filter(c=>['PENDING','BLOCKED'].includes(c.state)).length??0);
    const edited=manual?await prepareManualEditCells(db,manual,cells):undefined;
    const rows=[];
    for(const cell of cells){
      const prepared=edited?.find(c=>c.cell_x===cell.x&&c.cell_y===cell.y);
      const mask=prepared?.mask??await policyMaskForCell(db,sql.box(cell),grid.crs,sql.half,inputs);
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
    return PrioritySelectionPreviewSchema.parse({pending:pendingCount,additional,limit:null,canSubmit:true,cells:rows});
  }
  const pendingCount=Number((await db.query(`SELECT count(*) n FROM rockdev.discovery_manual_scan_cells WHERE ${pending}`)).rows[0]!.n);
  const rows=[];let additional=0;
  const statuses=(await db.query(`SELECT selected.x,selected.y,rockdev.discovery_cell_status(selected.x,selected.y) status,
    EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells a WHERE selected.x*${sql.cell}<(a.cell_x+1)*${grid.acquisitionCell} AND (selected.x+1)*${sql.cell}>a.cell_x*${grid.acquisitionCell}
      AND selected.y*${sql.cell}<(a.cell_y+1)*${grid.acquisitionCell} AND (selected.y+1)*${sql.cell}>a.cell_y*${grid.acquisitionCell}) inside,
    EXISTS(SELECT 1 FROM rockdev.discovery_manual_scan_cells WHERE cell_x=selected.x AND cell_y=selected.y AND ${pending}) pending
    FROM jsonb_to_recordset($1::jsonb) AS selected(x int,y int)`,[JSON.stringify(cells)])).rows;
  for(const row of statuses) {
    const cell={x:row.x as number,y:row.y as number};
    if(!row.inside)discoveryFail('scan_cell_outside_survey',`Choose cells within the survey of ${grid.surveyName}`);
    const state=row.status.state;
    const needs=state==='WAITING_DATA'?'DOWNLOAD':['QUEUED','RUNNING'].includes(state)?'SCAN':
      ['WAITING_PUBLICATION','PUBLISHING'].includes(state)?'PUBLICATION':state==='READY'?'READY':state==='NEEDS_ATTENTION'?'ATTENTION':'EXCLUDED';
    if(!row.pending&&!['READY','SKIPPED','NO_DATA'].includes(state))additional++;
    rows.push({...cell,status:row.status,needs});
  }
  return PrioritySelectionPreviewSchema.parse({pending:pendingCount,additional,limit:null,canSubmit:true,cells:rows});
}
