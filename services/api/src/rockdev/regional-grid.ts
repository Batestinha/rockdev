// The metric grid the scanner's cells are keyed on. It belongs to a regional configuration (RockExplorer Geography's
// dataset catalogue) and is stored once bound; no query carries a national grid of its own.
import type {GeographyClient} from '@topomare/geography-client';
import {ProcessingGridSchema} from '@topomare/geography-contracts';
import {z} from 'zod';
import type {DatabasePool} from '../database.js';
import {discoveryFail,type DiscoveryDatabase} from './discovery-support.js';

/** The integration a regional configuration names for the provider this scanner reads. */
export const SCANNER_INTEGRATION='rockdev.dgt-lidar';
export type ScannerGrid=Readonly<{regionId:string;revision:string|null;crs:string;srid:number;cell:number;acquisitionCell:number;territory:string;surveyName:string}>;
const Row=z.object({region_id:z.string(),configuration_revision:z.string().nullable(),crs:z.string().regex(/^EPSG:[0-9]{4,6}$/u),srid:z.number().int().min(1024).max(998999),
  cell_size_metres:z.number().int().min(16).max(100000),acquisition_cell_metres:z.number().int().min(16).max(1000000),territory:z.string(),survey_name:z.string()});
let cached:{grid:ScannerGrid|null;at:number}|undefined;
/** For tests, and after a binding changes in this process. */
export const forgetScannerGrid=()=>{cached=undefined;};
export async function readScannerGrid(db:DiscoveryDatabase):Promise<ScannerGrid|null>{
  if(cached&&Date.now()-cached.at<60_000)return cached.grid;
  const row=(await db.query('SELECT region_id,configuration_revision,crs,srid,cell_size_metres,acquisition_cell_metres,territory,survey_name FROM rockdev.regional_scanner_bindings WHERE singleton')).rows[0];
  const parsed=row?Row.parse(row):null;
  const grid=parsed?Object.freeze({regionId:parsed.region_id,revision:parsed.configuration_revision,crs:parsed.crs,srid:parsed.srid,cell:parsed.cell_size_metres,
    acquisitionCell:parsed.acquisition_cell_metres,territory:parsed.territory,surveyName:parsed.survey_name}):null;
  cached={grid,at:Date.now()};return grid;
}
export async function scannerGrid(db:DiscoveryDatabase):Promise<ScannerGrid>{
  return await readScannerGrid(db)??discoveryFail('region_not_configured','No regional configuration provides a scanning grid on this installation');
}
/** SQL fragments on a grid. Its numbers are validated integers, so they are written into the statement: the planner
 * then sees constants, as it did when they were literals. */
export function gridSql(grid:ScannerGrid){
  const {srid,cell}=grid;
  if(!Number.isInteger(srid)||!Number.isInteger(cell)||srid<1024||cell<16)throw Error('Invalid scanner grid');
  return {
    srid,cell,half:cell/2,
    /** A geometry expression in WGS 84, in the grid's own system. */
    native:(geometry:string)=>`ST_Transform(${geometry},${srid})`,
    /** The square of the cell whose column and row the two expressions give, in the grid's own system. */
    envelope:(x:string,y:string,margin=0)=>margin
      ?`ST_MakeEnvelope(${x}*${cell}-${margin},${y}*${cell}-${margin},(${x}+1)*${cell}+${margin},(${y}+1)*${cell}+${margin},${srid})`
      :`ST_MakeEnvelope(${x}*${cell},${y}*${cell},(${x}+1)*${cell},(${y}+1)*${cell},${srid})`,
    /** The same square as GeoJSON in WGS 84. */
    geoJson:(x:string,y:string)=>`ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope(${x}*${cell},${y}*${cell},(${x}+1)*${cell},(${y}+1)*${cell},${srid}),4326))::jsonb`,
    bounds:(x:string,y:string)=>`jsonb_build_array(${x}*${cell},${y}*${cell},(${x}+1)*${cell},(${y}+1)*${cell})`,
    id:(x:string,y:string)=>`concat('${cell}:',${x},':',${y})`,
    /** The four numbers of one cell, for code that works outside the database. */
    box:(cellAt:{x:number;y:number}):[number,number,number,number]=>[cellAt.x*cell,cellAt.y*cell,(cellAt.x+1)*cell,(cellAt.y+1)*cell],
  };
}
const Region=z.object({id:z.string(),revision:z.string(),grid:ProcessingGridSchema,
  providers:z.array(z.object({key:z.string(),integration:z.string().optional(),configuration:z.record(z.unknown()).optional()}).passthrough())}).passthrough();
const Scanner=z.object({acquisitionCellMetres:z.number().int().positive(),territory:z.string().regex(/^[A-Z][A-Z0-9_]{1,62}$/u),surveyName:z.string().min(1).max(120)}).passthrough();
export type BindingOutcome={state:'BOUND'|'UNCHANGED'|'KEPT'|'NONE';detail?:string};
/** Takes the scanner grid from the installed regional configuration that names this scanner's provider. Stored cells
 * keep the grid they were made on: a configuration with another grid is reported and not applied. */
export async function bindScannerGrid(pool:DatabasePool,geography:GeographyClient):Promise<BindingOutcome>{
  const answer=z.object({regions:z.array(z.unknown())}).passthrough().parse(await geography.call('catalogue.regions'));
  const found=answer.regions.map(region=>Region.safeParse(region)).flatMap(parsed=>parsed.success?[parsed.data]:[])
    .flatMap(region=>region.providers.filter(provider=>provider.integration===SCANNER_INTEGRATION).map(provider=>({region,scanner:Scanner.safeParse(provider.configuration?.scanner)})));
  const usable=found.filter(entry=>entry.scanner.success);
  if(usable.length!==1)return {state:'NONE',detail:found.length?`${found.length} regional configurations name this scanner; exactly one must, with its scanner settings`:'No regional configuration names this scanner'};
  const {region,scanner}=usable[0]!,settings=scanner.data!,epsg=/^EPSG:([0-9]{4,6})$/u.exec(region.grid.crs);
  if(!epsg||region.grid.originX!==0||region.grid.originY!==0||!Number.isInteger(region.grid.cellSizeMetres))
    return {state:'NONE',detail:'The scanner needs a whole-metre grid at the origin of an EPSG coordinate system'};
  const next={region:region.id,revision:region.revision,crs:region.grid.crs,srid:Number(epsg[1]),cell:region.grid.cellSizeMetres,acquisition:settings.acquisitionCellMetres,territory:settings.territory,survey:settings.surveyName};
  const c=await pool.connect();
  try{
    await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:regional-scanner-binding',0))");
    if(!(await c.query('SELECT 1 FROM public.spatial_ref_sys WHERE srid=$1',[next.srid])).rows[0]){await c.query('ROLLBACK');return {state:'NONE',detail:`The database does not know ${next.crs}`};}
    // The scanner's own tables are typed for one coordinate system; a region on another cannot use this scanner.
    const storage=(await c.query<{srid:number}>("SELECT srid FROM public.geometry_columns WHERE f_table_schema='rockdev' AND f_table_name='scanning_mainland_fragments' AND f_geometry_column='geometry'")).rows[0]?.srid;
    if(storage&&storage!==next.srid){await c.query('ROLLBACK');return {state:'NONE',detail:`This scanner stores its geometry in EPSG:${storage}; ${region.id} works in ${next.crs}`};}
    const old=(await c.query('SELECT region_id,configuration_revision,srid,cell_size_metres,acquisition_cell_metres,territory,survey_name FROM rockdev.regional_scanner_bindings WHERE singleton FOR UPDATE')).rows[0];
    if(old&&old.region_id===next.region&&old.configuration_revision===next.revision&&old.srid===next.srid&&old.cell_size_metres===next.cell&&old.acquisition_cell_metres===next.acquisition
      &&old.territory===next.territory&&old.survey_name===next.survey){await c.query('COMMIT');return {state:'UNCHANGED'};}
    if(old&&(old.srid!==next.srid||old.cell_size_metres!==next.cell||old.acquisition_cell_metres!==next.acquisition)){
      const cells=(await c.query('SELECT EXISTS(SELECT 1 FROM rockdev.national_acquisition_cells) OR EXISTS(SELECT 1 FROM rockdev.scanning_manual_cells) held')).rows[0]!.held;
      if(cells){await c.query('COMMIT');return {state:'KEPT',detail:`Scanned cells exist on EPSG:${old.srid} at ${old.cell_size_metres} m; ${region.id} ${region.revision} asks for ${next.crs} at ${next.cell} m`};}
    }
    await c.query(`INSERT INTO rockdev.regional_scanner_bindings(singleton,region_id,configuration_revision,crs,srid,cell_size_metres,acquisition_cell_metres,territory,survey_name,origin)
      VALUES(true,$1,$2,$3,$4,$5,$6,$7,$8,'REGIONAL_CONFIGURATION') ON CONFLICT(singleton) DO UPDATE SET region_id=excluded.region_id,configuration_revision=excluded.configuration_revision,
        crs=excluded.crs,srid=excluded.srid,cell_size_metres=excluded.cell_size_metres,acquisition_cell_metres=excluded.acquisition_cell_metres,territory=excluded.territory,
        survey_name=excluded.survey_name,origin=excluded.origin,bound_at=clock_timestamp()`,[next.region,next.revision,next.crs,next.srid,next.cell,next.acquisition,next.territory,next.survey]);
    await c.query(`INSERT INTO rockdev.audit_events(actor_service,action,target_type,target_id,detail) VALUES('rockdev.geography','rockdev.scanner_grid.bound','rockdev.geography',$1,$2::jsonb)`,
      [next.region,JSON.stringify(next)]);
    await c.query('COMMIT');forgetScannerGrid();return {state:'BOUND'};
  }catch(error){await c.query('ROLLBACK').catch(()=>{});throw error;}finally{c.release();}
}
