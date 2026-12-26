// The detection schedule against a real database, with a stand-in for the geographic catalogue that serves two
// regions on different grids: plans follow the catalogue, cells are processed once, a new edition reprocesses only
// what changed, dismissed leads stay dismissed, and priorities, pauses and limits do what they say and no more.
import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {cellBounds,cellKey,cellOf,cellWindow,cellsCovering,parseCellKey,projector,resolveCoordinateSystem,type ProcessingGrid} from '@topomare/geography-contracts';
import {DetectionSchedule,type GeographyCalls} from '../src/rockdev/detection-schedule.js';
import {BUILT_IN_RUNNERS} from '../src/rockdev/detectors/runners.js';
import {LeadService} from '../src/rockdev/lead-service.js';
import {runtimeDatabaseFixture as discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
/** A hillside with a wall across it and three boulders, 400 m square. */
const ground=(x:number,y:number,boulders=true)=>600+0.08*x+(y>180?18:0)+(boulders?(Math.hypot(x-120,y-90)<4?3:0)+(Math.hypot(x-260,y-140)<3?2.4:0)+(Math.hypot(x-60,y-300)<5?4:0):0);
const rights={eligible:true,reasons:[]};
interface Region{id:string;title:string;grid:ProcessingGrid;origin:[number,number];side:number}
const regionOf=(id:string,title:string,crs:string,cell:number,overlap:number,lonLat:[number,number],side=400):Region=>{
  const project=projector(resolveCoordinateSystem(crs)!),[x,y]=project.forward(lonLat).map(Math.round) as [number,number];
  return {id,title,grid:{crs,cellSizeMetres:cell,originX:0,originY:0,overlapMetres:overlap},origin:[x,y],side};
};
const north=regionOf('north','Northern fixture','EPSG:25830',500,25,[-3.5,39.5]),south=regionOf('south','Southern fixture','EPSG:3112',400,20,[146.5,-42],1200);
const ids={northElevation:randomUUID(),northCoarse:randomUUID(),northFeatures:randomUUID(),northPoints:randomUUID(),southElevation:randomUUID(),provider:randomUUID()};
/** The stand-in catalogue. Editions, what each cell reads and the ground itself can be changed between steps. */
function catalogue(){
  const state={editions:{[ids.northElevation]:randomUUID(),[ids.northCoarse]:randomUUID(),[ids.northFeatures]:randomUUID(),[ids.northPoints]:randomUUID(),[ids.southElevation]:randomUUID(),[ids.provider]:randomUUID()} as Record<string,string>,
    changed:new Set<string>(),boulders:true,features:true,paused:new Set<string>(),calls:[] as string[],fail:0};
  const regionOfEdition=(edition:string)=>state.editions[ids.southElevation]===edition?south:north;
  const project=(region:Region)=>projector(resolveCoordinateSystem(region.grid.crs)!);
  const outline=(region:Region)=>{const [x,y]=region.origin,p=project(region),s=region.side;return [[[[x,y],[x+s,y],[x+s,y+s],[x,y+s],[x,y]].map(point=>p.inverse(point as [number,number]))]] as [number,number][][][];};
  const dataset=(id:string,key:string,kind:string,format:string,resolution:number|null,capabilities:string[],detectors:string[])=>({id,key,kind,title:key,state:state.paused.has(id)?'PAUSED':'ACTIVE',revision:1,detectors,
    edition:{editionId:state.editions[id]!,format,resolutionMetres:resolution,capabilities,processing:rights}});
  const calls:GeographyCalls={async call(operation,args=[]){
    state.calls.push(operation);
    if(operation==='catalogue.regions')return {regions:[north,south].map(region=>{
      const p=project(region),[x,y]=region.origin,[w,s]=p.inverse([x,y]),[e,n]=p.inverse([x+region.side,y+region.side]);
      return {id:region.id,revision:region.id+'-1',state:'ACTIVE',title:region.title,bounds:[w,s,e,n],grid:region.grid,coordinateSystems:[],
        detectors:['lidar-objects','elevation-escarpments','terrain-morphology','exposed-rock','feature-import'].filter(key=>region===north||key!=='lidar-objects').map(key=>({key,enabled:true,settings:{}}))};
    })};
    if(operation==='catalogue.datasets')return {datasets:args[0]==='north'?[
      dataset(ids.northElevation,'north-elevation','ELEVATION','GEOTIFF',2,['ELEVATION'],['elevation-escarpments','terrain-morphology']),
      // Coarse elevation named for a fine detector all the same: it must not be planned.
      dataset(ids.northCoarse,'north-coarse','ELEVATION','GEOTIFF',30,['ELEVATION'],['elevation-escarpments']),
      dataset(ids.northFeatures,'north-features','FEATURES','KML',null,['POINT_FEATURES','LINE_FEATURES','AREA_FEATURES'],['feature-import']),
      dataset(ids.northPoints,'north-points','POINT_CLOUD','LAS',0.5,['POINT_CLOUD','GROUND_CLASSIFICATION'],['lidar-objects']),
      dataset(ids.provider,'north-provider','FEATURES','PROVIDER',null,['POINT_FEATURES'],['feature-import'])]
      :[dataset(ids.southElevation,'south-elevation','ELEVATION','ASCII_GRID',5,['ELEVATION'],['elevation-escarpments','exposed-rock'])]};
    if(operation==='catalogue.edition.cells'){
      const region=regionOfEdition(String(args[0])),{cells}=cellsCovering(region.grid,project(region),outline(region)),start=Number(args[1]??0),limit=Math.min(Number(args[2]??5000),region===south?5:5000);
      const page=cells.slice(start,start+limit).map(cell=>({key:cellKey(cell),input:(state.changed.has(cellKey(cell))?'changed-':'same-')+cellKey(cell)}));
      return {total:cells.length,cells:page,next:start+page.length<cells.length?start+page.length:null};
    }
    if(operation==='catalogue.edition.elevation'){
      if(state.fail-->0)throw new Error('The catalogue did not answer');
      const region=regionOfEdition(String(args[0])),size=Number(args[2]),[west,southEdge,east,northEdge]=cellWindow(region.grid,parseCellKey(String(args[1])));
      const width=Math.round((east-west)/size),height=Math.round((northEdge-southEdge)/size),bytes=Buffer.alloc(width*height*4);let valid=0;
      for(let row=0;row<height;row++)for(let column=0;column<width;column++){
        const x=west+(column+0.5)*size-region.origin[0],y=northEdge-(row+0.5)*size-region.origin[1],inside=x>=0&&y>=0&&x<region.side&&y<region.side;
        // The southern ground is the same hillside three times as large.
        bytes.writeFloatLE(inside?(region===south?ground(x/3,y/3,false):ground(x,y,state.boulders)):Number.NaN,(row*width+column)*4);if(inside)valid++;
      }
      return {width,height,bounds:[west,southEdge,east,northEdge],resolutionMetres:size,validFraction:valid/(width*height),values:bytes.toString('base64')};
    }
    if(operation==='catalogue.edition.features'){
      const p=project(north),at=(x:number,y:number)=>p.inverse([north.origin[0]+x,north.origin[1]+y]).map(value=>Math.round(value*1e7)/1e7);
      const all=[{sourceKey:'cueva-1',class:'CAVE',name:'Cueva del Agua',geometry:{type:'Point',coordinates:at(80,60)}},
        {sourceKey:'pared-1',class:'CLIFF',name:'Pared del cortado',geometry:{type:'LineString',coordinates:[at(0,182),at(200,184),at(400,181)]}},
        {sourceKey:'canchal-1',class:'SCREE',name:'Canchal',geometry:{type:'Polygon',coordinates:[[at(300,300),at(380,300),at(380,380),at(300,380),at(300,300)]]}},
        {sourceKey:'camino-1',class:'ACCESS',name:'Camino',geometry:{type:'LineString',coordinates:[at(0,0),at(50,50)]}},
        ...(state.features?[{sourceKey:'bloque-1',class:'BOULDER',name:'Bloque del collado',geometry:{type:'Point',coordinates:at(120,91)}}]:[])]
        .map((feature,ordinal)=>({ordinal,suitability:null,properties:{note:'fixture',nested:{ignored:true}},...feature}));
      const after=Number(args[1]??-1),page=all.filter(feature=>feature.ordinal>after).slice(0,2);
      return {features:page,next:page.length&&page.at(-1)!.ordinal<all.length-1?page.at(-1)!.ordinal:null};
    }
    throw new Error('Unexpected call '+operation);
  }};
  return {state,calls};
}
const drain=async(schedule:DetectionSchedule)=>{let rounds=0;for(;;){const listed=await schedule.list();const outcome=await schedule.runOne();if(!listed&&outcome==='IDLE')return rounds;if(++rounds>400)throw new Error('The schedule did not settle');}};

describe.skipIf(!file)('detection schedule',()=>{
  it('plans from the catalogue, processes every cell once on two grids, and reprocesses only what a new edition changed',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await c.query('SET LOCAL ROLE rockdev_api');
    const {state,calls}=catalogue(),schedule=new DetectionSchedule(pool,calls,BUILT_IN_RUNNERS,'test-worker'),person=randomUUID();
    const plans=async()=>(await c.query<{id:string;dataset_key:string;detector_key:string;runner:string;state:string;extent:string;listed:boolean;supersedes:string|null}>(
      'SELECT id,dataset_key,detector_key,runner,state,extent,listed,supersedes FROM rockdev.detection_plans ORDER BY dataset_key,detector_key,created_at')).rows;
    const cells=async(where='true')=>(await c.query<{plan_id:string;cell_key:string;state:string;carried_from:string|null;generation:number;priority:number}>(
      `SELECT plan_id,cell_key,state,carried_from,generation,priority FROM rockdev.detection_cells WHERE ${where} ORDER BY id`)).rows;
    const leads=async(where='true')=>(await c.query<{id:string;target:string;scope:string;resolution:string;area_type:string|null;height_metres:number|null;confidence:number|null;revision:number;current:number;x:number;y:number}>(
      `SELECT l.id,l.target,l.scope,l.resolution,l.area_type,l.height_metres,l.confidence,l.revision,
        (SELECT count(*)::int FROM rockdev.lead_evidence_links k WHERE k.lead_id=l.id AND k.currency='CURRENT') current,ST_X(l.location) x,ST_Y(l.location) y
       FROM rockdev.leads l WHERE ${where} ORDER BY l.target,l.scope,ST_X(l.location)`)).rows;
    // Activating datasets is all that happened; the schedule finds its work itself.
    expect(await schedule.sync()).toEqual({created:7,superseded:0,stopped:0,resumed:0});
    expect(await schedule.sync()).toEqual({created:0,superseded:0,stopped:0,resumed:0});
    expect((await plans()).map(plan=>[plan.dataset_key,plan.detector_key,plan.runner,plan.extent])).toEqual([
      ['north-elevation','elevation-escarpments','BUILT_IN','CELL'],['north-elevation','terrain-morphology','BUILT_IN','CELL'],
      // Mapped features are imported here; a provider dataset stays with the national scanner; nothing in this service reads point clouds.
      ['north-features','feature-import','BUILT_IN','EDITION'],['north-points','lidar-objects','UNAVAILABLE','CELL'],['north-provider','feature-import','LEGACY_SCANNER','EDITION'],
      ['south-elevation','elevation-escarpments','BUILT_IN','CELL'],['south-elevation','exposed-rock','BUILT_IN','CELL']]);
    await drain(schedule);
    const done=await cells();
    expect(done.every(cell=>cell.state==='COMPLETED')).toBe(true);
    expect((await c.query('SELECT count(*)::int n FROM rockdev.detection_receipts')).rows[0].n).toBe(done.length);
    expect((await plans()).filter(plan=>plan.runner==='BUILT_IN').every(plan=>plan.listed)).toBe(true);
    // Nothing here reads point clouds: no queue is made that would never move.
    expect((await c.query("SELECT count(*)::int n FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id WHERE p.runner='UNAVAILABLE'")).rows[0].n).toBe(0);
    // North: the three boulders, each once, although cells overlap; heights as measured from the ground beside them.
    const boulders=await leads("l.target='BOULDER' AND l.scope='OBJECT' AND l.region_id='north'");
    expect(boulders.map(lead=>lead.height_metres)).toEqual(expect.arrayContaining([3.8,2.8,2.2]));
    // The mapped boulder at the same spot supports the detected one instead of standing beside it.
    expect(boulders).toHaveLength(3);
    expect(boulders.find(lead=>lead.height_metres===2.8)!.current).toBe(2);
    const project=projector(resolveCoordinateSystem('EPSG:25830')!),where=(lead:{x:number;y:number})=>{const [x,y]=project.forward([lead.x,lead.y]);return [Math.round((x-north.origin[0])/10)*10,Math.round((y-north.origin[1])/10)*10];};
    expect(boulders.map(where).sort((a,b)=>a[0]!-b[0]!)).toEqual([[60,300],[120,90],[260,140]]);
    // The wall, as each cell that holds part of it sees it, with its eighteen metres; the cave and the mapped cliff edge beside it.
    const cliffs=await leads("l.target='CLIFF' AND l.region_id='north'");
    expect(cliffs.filter(lead=>lead.height_metres!==null).every(lead=>lead.height_metres!>=18&&lead.height_metres!<22)).toBe(true);
    expect(cliffs.filter(lead=>lead.height_metres!==null).length).toBeGreaterThanOrEqual(1);
    expect(cliffs.some(lead=>lead.height_metres===null&&where(lead)[0]===80)).toBe(true);
    // Scree is ground to search; a path is context and makes no lead.
    expect(await leads("l.scope='AREA' AND l.region_id='north'")).toMatchObject([{target:'BOULDER',confidence:null}]);
    const receipt=(await c.query<{statistics:Record<string,number>;outcome:string}>("SELECT r.statistics,r.outcome FROM rockdev.detection_receipts r WHERE r.cell_key='EDITION'")).rows[0]!;
    expect(receipt).toMatchObject({outcome:'COMPLETED',statistics:{read:5,context:1,found:4}});
    // South, on another grid and at five metres: the wall is found, and steep ground is marked without a confidence.
    const southern=await leads("l.region_id='south'");
    expect(southern.filter(lead=>lead.target==='CLIFF').length).toBeGreaterThanOrEqual(1);
    expect(southern.filter(lead=>lead.target==='CLIFF').every(lead=>lead.height_metres!>=18)).toBe(true);
    expect(southern.filter(lead=>lead.scope==='AREA').every(lead=>lead.area_type==='EXPOSED_BEDROCK'&&lead.confidence===null)).toBe(true);
    expect(southern.every(lead=>lead.x>146&&lead.x<147&&lead.y<-41&&lead.y>-43)).toBe(true);
    const total=(await leads()).length,evidence=async()=>(await c.query('SELECT count(*)::int n FROM rockdev.lead_evidence')).rows[0].n as number,before=await evidence();

    // Someone busts a boulder. Whatever is processed again later, it stays busted.
    const busted=boulders.find(lead=>lead.height_metres===2.2)!;
    await new LeadService(pool).resolveLead(person,busted.id,{mutationId:randomUUID(),expectedRevision:busted.revision,resolution:'BUSTED',reason:'A stack of pallets'});
    // Explicit reprocessing runs every cell again and changes nothing: the same evidence, the same leads.
    const morphology=(await plans()).find(plan=>plan.detector_key==='terrain-morphology')!;
    await c.query('RESET ROLE');await c.query('SET LOCAL ROLE rockdev_api');
    const mutation=randomUUID();
    await schedule.planAction(person,morphology.id,{mutationId:mutation,action:'REPROCESS'});
    await schedule.planAction(person,morphology.id,{mutationId:mutation,action:'REPROCESS'});
    expect((await cells(`plan_id='${morphology.id}'`)).every(cell=>cell.state==='WAITING'&&cell.generation===2)).toBe(true);
    await drain(schedule);
    expect((await cells(`plan_id='${morphology.id}'`)).every(cell=>cell.state==='COMPLETED'&&cell.generation===2)).toBe(true);
    expect(await evidence()).toBe(before);expect((await leads()).length).toBe(total);
    expect((await leads(`l.id='${busted.id}'`))[0]).toMatchObject({resolution:'BUSTED'});

    // A new edition in which one cell's input changed: the ground there lost its boulders, and a mapped boulder was removed.
    const changedCell=cellKey(cellOf(north.grid,[north.origin[0]+120,north.origin[1]+90]));
    state.editions[ids.northElevation]=randomUUID();state.editions[ids.northFeatures]=randomUUID();state.changed.add(changedCell);state.boulders=false;state.features=false;
    state.calls.length=0;
    expect(await schedule.sync()).toEqual({created:3,superseded:3,stopped:0,resumed:0});
    await drain(schedule);
    const next=(await plans()).filter(plan=>plan.state==='ACTIVE'&&plan.dataset_key==='north-elevation');
    for(const plan of next){
      const own=await cells(`plan_id='${plan.id}'`);
      expect(own.every(cell=>cell.state==='COMPLETED')).toBe(true);
      // Only the changed cell was read again; the others carry the result they had.
      expect(own.filter(cell=>cell.carried_from===null).map(cell=>cell.cell_key)).toEqual([changedCell]);
    }
    expect(state.calls.filter(call=>call==='catalogue.edition.elevation')).toHaveLength(2);
    // The boulders of that cell are no longer supported by current evidence; nothing was deleted, and the one that was busted stays busted.
    const after=await leads("l.target='BOULDER' AND l.scope='OBJECT' AND l.region_id='north'");
    expect(after).toHaveLength(3);
    const inChanged=after.filter(lead=>{const [x,y]=project.forward([lead.x,lead.y]);return cellKey(cellOf(north.grid,[x,y]))===changedCell;});
    expect(inChanged.length).toBeGreaterThanOrEqual(1);expect(inChanged.every(lead=>lead.current===0)).toBe(true);
    expect((await leads(`l.id='${busted.id}'`))[0]).toMatchObject({resolution:'BUSTED'});
    expect((await c.query("SELECT count(*)::int n FROM rockdev.lead_evidence_links WHERE currency='SUPERSEDED'")).rows[0].n).toBeGreaterThanOrEqual(2);
    expect(await evidence()).toBeGreaterThan(before);
    // The plan before is history: superseded, its receipts intact.
    expect((await plans()).filter(plan=>plan.state==='SUPERSEDED')).toHaveLength(3);

    // A dataset that is paused in the catalogue stops its plans; resumed, they continue as they were.
    state.paused.add(ids.southElevation);
    expect(await schedule.sync()).toMatchObject({stopped:2,created:0});
    state.paused.delete(ids.southElevation);
    expect(await schedule.sync()).toMatchObject({resumed:2,created:0});
    expect((await cells("state<>'COMPLETED'"))).toEqual([]);
  }),120_000);

  it('lets people put ground first without creating work, and administrators pause, limit and cancel',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await c.query('SET LOCAL ROLE rockdev_api');
    const {state,calls}=catalogue(),schedule=new DetectionSchedule(pool,calls,BUILT_IN_RUNNERS,'test-worker'),person=randomUUID(),admin=randomUUID();
    await schedule.sync();
    while(await schedule.list());
    const p=projector(resolveCoordinateSystem(south.grid.crs)!),box=(x0:number,y0:number,x1:number,y1:number)=>({type:'Polygon' as const,
      coordinates:[[[x0,y0],[x1,y0],[x1,y1],[x0,y1],[x0,y0]].map(([x,y])=>p.inverse([south.origin[0]+x!,south.origin[1]+y!]))]});
    const southCells=async()=>(await c.query<{cell_key:string;state:string;priority:number;detector_key:string}>(`SELECT c.cell_key,c.state,c.priority,p.detector_key FROM rockdev.detection_cells c
      JOIN rockdev.detection_plans p ON p.id=c.plan_id WHERE p.region_id='south' ORDER BY c.id`)).rows;
    const all=await southCells(),count=all.length;
    expect(count).toBeGreaterThanOrEqual(18);
    // What can be analysed here, and why some of it cannot.
    // The inside of one cell in the middle of the ground, and later a larger piece around it.
    const [cw,cs,ce,cn]=cellBounds(south.grid,cellOf(south.grid,[south.origin[0]+600,south.origin[1]+600])).map((value,index)=>value-south.origin[index%2]!) as [number,number,number,number];
    const area=box(cw+100,cs+100,ce-100,cn-100),overview=await schedule.overview({geometry:area});
    expect(overview.regions).toEqual([{id:'south',title:'Southern fixture'}]);
    const by=(key:string)=>overview.detectors.find(detector=>detector.key===key)!;
    expect(by('elevation-escarpments')).toMatchObject({state:'WAITING',datasets:[{title:'south-elevation',eligible:true,plan:{cells:{waiting:1,completed:0}}}]});
    expect(by('terrain-morphology')).toMatchObject({state:'INSUFFICIENT_QUALITY',datasets:[{eligible:false,reason:'TOO_COARSE',plan:null}]});
    expect(by('feature-import')).toMatchObject({state:'UNAVAILABLE_DATA',datasets:[]});
    expect(overview.detectors.some(detector=>detector.key==='lidar-objects')).toBe(false);
    expect(overview.remaining).toMatchObject({cells:2,completed:0});expect(overview.remaining.seconds).toBeGreaterThan(0);
    // One cell of ground, two detectors: two waiting cells go first. Asking twice changes nothing more.
    const mutation=randomUUID(),raised=await schedule.prioritise(person,{mutationId:mutation,geometry:area,note:'Going there on Saturday'});
    expect(raised).toMatchObject({raised:2,replayed:false,completed:0});
    expect(await schedule.prioritise(person,{mutationId:mutation,geometry:area,note:'Going there on Saturday'})).toMatchObject({raised:2,replayed:true});
    await expect(schedule.prioritise(person,{mutationId:mutation,geometry:box(0,0,10,10),note:''})).rejects.toMatchObject({code:'detection_mutation_reused'});
    expect((await southCells()).length).toBe(count);
    const first=(await southCells()).filter(cell=>cell.priority>0);
    expect(first).toHaveLength(2);
    // A later request ranks behind the earlier one; ground both name keeps the earlier place.
    const second=await schedule.prioritise(randomUUID(),{mutationId:randomUUID(),geometry:box(cw-100,cs-100,ce+100,cn+100),note:''});
    expect(second.raised).toBeGreaterThanOrEqual(1);expect(second.alreadyAhead).toBe(2);
    const ranked=(await southCells()).filter(cell=>cell.priority>0);
    expect(Math.min(...first.map(cell=>cell.priority))).toBeGreaterThan(Math.max(...ranked.filter(cell=>!first.some(one=>one.cell_key===cell.cell_key)).map(cell=>cell.priority)));
    // Far too much ground is refused rather than quietly reordering a whole country.
    await expect(schedule.prioritise(person,{mutationId:randomUUID(),geometry:{type:'Polygon',coordinates:[[[140,-44],[150,-44],[150,-38],[140,-38],[140,-44]]]},note:''})).rejects.toMatchObject({code:'detection_area_too_large'});
    // Paused: nothing runs, whatever its priority.
    const controls=(await schedule.plans()).controls;
    await schedule.setControls(admin,{expectedRevision:controls.revision,paused:true,cellsPerHour:240});
    expect(await schedule.runOne()).toBe('IDLE');
    await expect(schedule.setControls(admin,{expectedRevision:controls.revision,paused:false,cellsPerHour:2})).rejects.toMatchObject({code:'detection_controls_changed'});
    // Two cells an hour: the two that were put first are the two that run.
    await schedule.setControls(admin,{expectedRevision:controls.revision+1,paused:false,cellsPerHour:2});
    expect([await schedule.runOne(),await schedule.runOne(),await schedule.runOne()]).toEqual(['DONE','DONE','IDLE']);
    expect((await southCells()).filter(cell=>cell.state==='COMPLETED').map(cell=>cell.cell_key).sort()).toEqual(first.map(cell=>cell.cell_key).sort());
    expect((await schedule.overview({geometry:area})).remaining).toMatchObject({cells:0,completed:2});
    expect(by('elevation-escarpments').key).toBe('elevation-escarpments');
    // The map sees the cells with how they stand.
    const view=await schedule.coverage({west:'146',south:'-43',east:'147',north:'-41'});
    expect(view.limited).toBe(false);expect(view.cells.length).toBe(count/2);
    expect(view.cells.filter(cell=>cell.state==='COMPLETED')).toHaveLength(1);
    expect(view.cells.filter(cell=>cell.prioritised).length).toBeGreaterThanOrEqual(1);
    expect(view.cells[0]!.geometry).toMatchObject({type:'Polygon'});
    // A catalogue that does not answer is tried again; three times, and the cell is marked failed with the reason.
    await schedule.setControls(admin,{expectedRevision:controls.revision+2,paused:false,cellsPerHour:1000});
    state.fail=3;
    expect([await schedule.runOne(),await schedule.runOne(),await schedule.runOne()]).toEqual(['FAILED','FAILED','FAILED']);
    const failed=(await c.query<{failure:string;attempts:number}>("SELECT failure,attempts FROM rockdev.detection_cells WHERE state='FAILED'")).rows;
    expect(failed).toEqual([{failure:'The catalogue did not answer',attempts:3}]);
    // Work whose holder vanished returns to the queue by itself.
    expect(await schedule.runOne()).toBe('DONE');
    await c.query("UPDATE rockdev.detection_cells SET state='RUNNING',leased_by='gone',leased_until=clock_timestamp()-interval '1 minute',attempts=1 WHERE id=(SELECT id FROM rockdev.detection_cells WHERE state='WAITING' ORDER BY id LIMIT 1)");
    expect(await schedule.runOne()).toBe('DONE');
    expect((await c.query("SELECT count(*)::int n FROM rockdev.detection_cells WHERE state='RUNNING'")).rows[0].n).toBe(0);
    // Cancelling keeps what is finished and stops the rest; the catalogue does not bring it back; an administrator does.
    const plan=(await schedule.plans()).plans.find(item=>item.detector.key==='exposed-rock')!,finished=plan.cells.completed;
    // A plan names the source its dataset's evidence carries, so a list of leads can be narrowed to that dataset.
    expect(plan.source).toMatch(/^DATASET:[A-Za-z0-9_.:-]+$/u);
    const named=(await c.query<{source:string}>("SELECT DISTINCT e.source FROM rockdev.lead_evidence e WHERE e.binding->>'planId'=$1",[plan.id])).rows.map(row=>row.source);
    for(const source of named)expect(source).toBe(plan.source);
    // A plan nothing here can run gives no leads and names no source.
    for(const other of (await schedule.plans()).plans)expect('source' in other).toBe(other.runner!=='UNAVAILABLE');
    const cancelled=await schedule.planAction(admin,plan.id,{mutationId:randomUUID(),action:'CANCEL'});
    expect(cancelled.plans.find(item=>item.id===plan.id)).toMatchObject({state:'CANCELLED',stoppedBy:'ADMINISTRATOR',cells:{completed:finished,waiting:0}});
    expect(await schedule.sync()).toEqual({created:0,superseded:0,stopped:0,resumed:0});
    await expect(schedule.planAction(admin,plan.id,{mutationId:randomUUID(),action:'PAUSE'})).rejects.toMatchObject({code:'detection_plan_state'});
    const resumed=await schedule.planAction(admin,plan.id,{mutationId:randomUUID(),action:'RESUME'});
    expect(resumed.plans.find(item=>item.id===plan.id)).toMatchObject({state:'ACTIVE',stoppedBy:null});
    expect(resumed.plans.find(item=>item.id===plan.id)!.cells.waiting).toBeGreaterThan(0);
    // The national scanner's plan is listed and left to its own controls.
    const legacy=resumed.plans.find(item=>item.runner==='LEGACY_SCANNER')!;
    await expect(schedule.planAction(admin,legacy.id,{mutationId:randomUUID(),action:'PAUSE'})).rejects.toMatchObject({code:'detection_plan_legacy'});
    // Every decision is on record.
    expect((await c.query<{kind:string}>("SELECT DISTINCT kind FROM rockdev.detection_events ORDER BY kind")).rows.map(row=>row.kind))
      .toEqual(['CONTROLS_CHANGED','PLAN_CANCELLED','PLAN_CREATED','PLAN_RESUMED','PRIORITY_RAISED']);
  }),120_000);
});
