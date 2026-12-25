// The detection schedule on what the geographic catalogue really answers. The recording was made by RockExplorer's
// own integration test from its Spain fixture (UTM 30N, metres, a 2 m GeoTIFF, KML and CSV) and its southern fixture
// (a text grid in feet in a zone only the region's configuration defines, on a continental Lambert grid, GeoJSON and
// GPX), with Portugal's provider datasets beside them. Nothing here knows any of those countries.
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {describe,it,expect} from 'vitest';
import {DetectionSchedule,type GeographyCalls} from '../src/rockdev/detection-schedule.js';
import {BUILT_IN_RUNNERS} from '../src/rockdev/detectors/runners.js';
import {runtimeDatabaseFixture as discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const recording=JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/geography-recording.json.gz',import.meta.url))).toString('utf8')) as {answers:Record<string,unknown>};
const asked:string[]=[];
const catalogue:GeographyCalls={async call(operation,args=[]){
  const key=JSON.stringify([operation,args]);asked.push(operation);
  if(!(key in recording.answers))throw new Error('The recording has no answer for '+key);
  return structuredClone(recording.answers[key]);
}};

describe.skipIf(!file)('detection across regions',()=>{
  it('schedules and processes two regions with different projections and units from one catalogue, and leaves provider datasets to their scanner',async()=>discoveryDatabaseFixture(file!,async(c,pool)=>{
    await c.query('SET LOCAL ROLE rockdev_api');
    const schedule=new DetectionSchedule(pool,catalogue,BUILT_IN_RUNNERS,'test-worker');
    // One catalogue, three regions. Every active dataset that names a detector it qualifies for has a plan; who runs it differs.
    expect(await schedule.sync()).toEqual({created:15,superseded:0,stopped:0,resumed:0});
    const plans=(await c.query<{region_id:string;dataset_key:string;detector_key:string;runner:string;grid:{crs:string}}>(
      'SELECT region_id,dataset_key,detector_key,runner,grid FROM rockdev.detection_plans ORDER BY region_id,dataset_key,detector_key')).rows;
    expect(plans.map(plan=>[plan.region_id,plan.dataset_key,plan.detector_key,plan.runner].join(' '))).toEqual([
      'fixture-austral austral-elevation elevation-escarpments BUILT_IN','fixture-austral austral-features feature-import BUILT_IN','fixture-austral austral-tracks feature-import BUILT_IN',
      'fixture-spain spain-elevation elevation-escarpments BUILT_IN','fixture-spain spain-features feature-import BUILT_IN',
      'fixture-spain spain-geology geology-interpretation BUILT_IN','fixture-spain spain-leads feature-import BUILT_IN',
      // Qualifying data with nothing here to run the detector on it: planned, so it shows, and never queued.
      'fixture-spain spain-points lidar-objects UNAVAILABLE','fixture-spain spain-points terrain-morphology UNAVAILABLE',
      // Portugal's datasets are its existing integrations: their scanner stays the one writer.
      'portugal dgt-lidar-points elevation-escarpments LEGACY_SCANNER','portugal dgt-lidar-points lidar-objects LEGACY_SCANNER','portugal dgt-lidar-points terrain-morphology LEGACY_SCANNER',
      'portugal espeleopt-caves feature-import LEGACY_SCANNER','portugal lneg-geology-units geology-interpretation LEGACY_SCANNER','portugal osm-rock-features feature-import LEGACY_SCANNER']);
    // The coarse southern model names no detector and none is planned for it.
    expect(plans.some(plan=>plan.dataset_key==='austral-coarse-elevation')).toBe(false);
    expect(new Set(plans.map(plan=>plan.region_id+' '+plan.grid.crs))).toEqual(new Set(['fixture-austral EPSG:3112','fixture-spain EPSG:25830','portugal EPSG:3763']));
    while(await schedule.list());
    // Someone asks for southern ground first: it is processed before anything else, whichever region was listed first.
    const raised=await schedule.prioritise(randomUUID(),{mutationId:randomUUID(),geometry:{type:'Polygon',coordinates:[[[146.4995,-41.9985],[146.5015,-41.9985],[146.5015,-41.9965],[146.4995,-41.9965],[146.4995,-41.9985]]]},note:''});
    expect(raised.raised).toBeGreaterThanOrEqual(1);
    expect(await schedule.runOne()).toBe('DONE');
    expect((await c.query<{region_id:string;priority:number}>(`SELECT p.region_id,c.priority FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id WHERE c.state='COMPLETED'`)).rows)
      .toEqual([{region_id:'fixture-austral',priority:expect.any(Number)}]);
    for(let rounds=0;;rounds++){const outcome=await schedule.runOne();if(outcome==='IDLE')break;expect(outcome).not.toBe('FAILED');if(rounds>300)throw new Error('The schedule did not settle');}
    const cells=(await c.query<{region_id:string;state:string;n:number}>(`SELECT p.region_id,c.state,count(*)::int n FROM rockdev.detection_cells c JOIN rockdev.detection_plans p ON p.id=c.plan_id GROUP BY 1,2 ORDER BY 1,2`)).rows;
    // Six cells of the southern grid and two of Spain's hold elevation; each import is one piece of work. Nothing is queued for Portugal.
    expect(cells).toEqual([{region_id:'fixture-austral',state:'COMPLETED',n:8},{region_id:'fixture-spain',state:'COMPLETED',n:5}]);
    const leads=(await c.query<{region_id:string;target:string;scope:string;height:number|null;confidence:number|null;x:number;y:number;sources:string[];current:number;geology:{lithologies:string[];suitability:string;explanation:string[]}}>(`
      SELECT l.region_id,l.target,l.scope,l.height_metres height,l.confidence,ST_X(l.location) x,ST_Y(l.location) y,l.sources,(SELECT a.assessment->'geology' FROM rockdev.lead_assessments a WHERE a.id=l.assessment_id) geology,
        (SELECT count(*)::int FROM rockdev.lead_evidence_links k WHERE k.lead_id=l.id AND k.currency='CURRENT') current FROM rockdev.leads l ORDER BY l.region_id,l.target,x`)).rows;
    const of=(region:string,target:string)=>leads.filter(lead=>lead.region_id===region&&lead.target===target);
    // Spain, UTM metres at two metres: the fixture's 18 m wall, measured across its face on a slope, once; the mapped
    // cliff edge of the KML file supports the same lead instead of making another.
    const wall=of('fixture-spain','CLIFF').filter(lead=>lead.height!==null);
    expect(wall).toHaveLength(1);
    expect(wall[0]!.height).toBeGreaterThanOrEqual(18);expect(wall[0]!.height).toBeLessThan(21);
    expect(wall[0]!).toMatchObject({current:2,sources:expect.arrayContaining(['DATASET:fixture-spain:spain-elevation','DATASET:fixture-spain:spain-features'])});
    // Spain's geology file is context, not leads: three units kept, and the wall carries the rock of the unit it stands in,
    // with the suitability the dataset's own mapping states. No lead came from geology.
    expect((await c.query<{name:string;suitability:string}>('SELECT name,suitability FROM rockdev.detection_context ORDER BY source_key')).rows).toEqual([
      {name:'Granito de la sierra',suitability:'FAVOURABLE'},{name:'Arcillas del valle',suitability:'UNFAVOURABLE'},{name:'Cuarcitas',suitability:'FAVOURABLE'}]);
    expect(wall[0]!.geology).toMatchObject({lithologies:['Granito de la sierra'],suitability:'FAVOURABLE'});
    expect(leads.some(lead=>lead.sources.some(source=>source.includes('geology')))).toBe(false);
    // The south has no geology dataset: its leads say so instead of guessing.
    for(const lead of leads.filter(item=>item.region_id==='fixture-austral'))expect(lead.geology).toMatchObject({lithologies:[],suitability:'UNKNOWN',explanation:['NO_GEOLOGY_DATA']});
    // The cave of the KML file and the two rows of the CSV lead list are leads without a detector's confidence.
    expect(of('fixture-spain','CLIFF').filter(lead=>lead.height===null)).toMatchObject([{confidence:null,sources:['DATASET:fixture-spain:spain-features']}]);
    expect(of('fixture-spain','BOULDER')).toMatchObject([{confidence:null,sources:['DATASET:fixture-spain:spain-leads']},{confidence:null,sources:['DATASET:fixture-spain:spain-leads']}]);
    // The south: heights stored in feet in a zone only its configuration defines. The same wall is the same height in
    // metres (read as feet it would be about 60), in each of the three cells that hold a part of it.
    const southern=of('fixture-austral','CLIFF').filter(lead=>lead.height!==null);
    expect(southern).toHaveLength(3);
    for(const lead of southern){expect(lead.height).toBeGreaterThanOrEqual(18);expect(lead.height).toBeLessThan(22);expect(lead.sources).toEqual(['DATASET:fixture-austral:austral-elevation']);}
    // GeoJSON features and GPX waypoints of the lead list arrive as leads too.
    expect(of('fixture-austral','BOULDER')).toHaveLength(4);
    expect(of('fixture-austral','CLIFF').filter(lead=>lead.height===null)).toHaveLength(1);
    // Everything lies where its region is.
    for(const lead of leads){
      if(lead.region_id==='fixture-spain'){expect(lead.x).toBeGreaterThan(-3.51);expect(lead.x).toBeLessThan(-3.49);expect(lead.y).toBeGreaterThan(39.49);expect(lead.y).toBeLessThan(39.51);}
      else{expect(lead.region_id).toBe('fixture-austral');expect(lead.x).toBeGreaterThan(146.49);expect(lead.x).toBeLessThan(146.52);expect(lead.y).toBeGreaterThan(-42.02);expect(lead.y).toBeLessThan(-41.99);}
    }
    // The catalogue was asked only for what was planned: no elevation of the coarse model, no cell of a provider dataset.
    expect(asked.filter(operation=>operation==='catalogue.edition.elevation')).toHaveLength(8);
    // Run again from the start, nothing changes: no plan, no cell, no evidence.
    const evidence=(await c.query('SELECT count(*)::int n FROM rockdev.lead_evidence')).rows[0].n;
    expect(await schedule.sync()).toEqual({created:0,superseded:0,stopped:0,resumed:0});
    expect(await schedule.list()).toBeUndefined();expect(await schedule.runOne()).toBe('IDLE');
    expect((await c.query('SELECT count(*)::int n FROM rockdev.lead_evidence')).rows[0].n).toBe(evidence);
  }),120_000);
});
