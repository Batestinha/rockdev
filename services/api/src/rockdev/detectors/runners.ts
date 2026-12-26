// The detectors and importers this service runs itself. Each takes what the geographic catalogue serves for one
// piece of work and returns what it found in longitude and latitude; the schedule turns that into evidence.
import {cellWindow,detector as definitionOf,ownsPoint,parseCellKey} from '@topomare/geography-contracts';
import {z} from 'zod';
import {DetectionRefusal,type ContextUnit,type DetectedThing,type DetectorJob,type DetectorResult,type DetectorRunner} from '../detection-schedule.js';
import {ESCARPMENT_DEFAULTS,PROMINENCE_DEFAULTS,STEEP_GROUND_DEFAULTS,escarpments,prominences,steepGround,type ElevationGrid,type TerrainFeature} from './terrain.js';

const Window=z.object({width:z.number().int().nonnegative(),height:z.number().int().nonnegative(),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),
  resolutionMetres:z.number().positive(),validFraction:z.number(),values:z.string()}).passthrough();
const clamp=(value:number,low:number,high:number)=>Math.min(high,Math.max(low,value));
/** A region's settings for a detector, over its defaults: only known, positive numbers are taken. */
const numbers=<T extends object>(defaults:T,given:Record<string,unknown>):T=>{
  const out={...defaults} as Record<string,number>;
  for(const key of Object.keys(defaults)){const value=given[key];if(typeof value==='number'&&Number.isFinite(value)&&value>0)out[key]=value;}
  return out as T;
};
const RASTERS=['GEOTIFF','COG','ASCII_GRID'];

/** One cell's elevation, at the finest resolution the data has that still fits one window. */
async function elevation(job:DetectorJob):Promise<ElevationGrid|undefined>{
  const definition=definitionOf(job.plan.detector_key)!,[west,south,east,north]=cellWindow(job.grid,parseCellKey(job.cellKey));
  const fits=Math.ceil(Math.max(east-west,north-south)/1090*100)/100,resolution=Math.max(job.plan.resolution_metres??1,fits,0.1);
  if(definition.maximumResolutionMetres!==null&&resolution>definition.maximumResolutionMetres)
    throw new DetectionRefusal('cell_too_large',`A cell of this region's grid cannot be read finely enough for ${definition.title}. The region needs smaller processing cells.`);
  const window=Window.parse(await job.geography.call('catalogue.edition.elevation',[job.plan.edition_id,job.cellKey,resolution]));
  if(!window.width||!window.height||window.validFraction<=0)return undefined;
  const bytes=Buffer.from(window.values,'base64'),values=new Float32Array(window.width*window.height);
  if(bytes.length!==values.length*4)throw new Error('The elevation window is not the size it says');
  for(let index=0;index<values.length;index++)values[index]=bytes.readFloatLE(index*4);
  return {width:window.width,height:window.height,values,resolutionMetres:window.resolutionMetres,bounds:window.bounds};
}
function terrainRunner(key:string,version:string,find:(grid:ElevationGrid,settings:Record<string,unknown>)=>TerrainFeature[],
  describe:(feature:TerrainFeature,grid:ElevationGrid)=>Pick<DetectedThing,'target'|'scope'|'score'|'summary'>&{snapMetres:number}):DetectorRunner{
  return {key,version,accepts:edition=>edition.capabilities.includes('ELEVATION')&&RASTERS.includes(edition.format),
    async run(job):Promise<DetectorResult>{
      const grid=await elevation(job);
      if(!grid)return {outcome:'NO_DATA',things:[],statistics:{validFraction:0}};
      const cell=parseCellKey(job.cellKey),found=find(grid,job.plan.settings),lonLat=([x,y]:[number,number])=>job.project.inverse([x,y]).map(value=>Math.round(value*1e7)/1e7);
      // A cell reads its margin so that things on its edge are seen whole; each belongs to the one cell that holds its centre.
      const own=found.filter(feature=>ownsPoint(job.grid,cell,feature.centre));
      let valid=0;for(const value of grid.values)if(!Number.isNaN(value))valid++;
      const things=own.map((feature):DetectedThing=>{
        const {snapMetres,...described}=describe(feature,grid);
        return {...described,kind:'DETECTION',uncertaintyMetres:grid.resolutionMetres,geometry:{type:'Polygon',coordinates:[feature.outline.map(lonLat)]},
          sourceKey:`${key}:${job.grid.crs}:${Math.round(feature.centre[0]/snapMetres)}_${Math.round(feature.centre[1]/snapMetres)}`};
      });
      return {outcome:things.length?'COMPLETED':'EMPTY',things,statistics:{resolutionMetres:grid.resolutionMetres,pixels:grid.width*grid.height,validFraction:Math.round(valid/grid.values.length*1000)/1000,
        seen:found.length,owned:own.length}};
    }};
}
const flagsFor=(grid:ElevationGrid,extra:string[]=[])=>[...extra,...(grid.resolutionMetres>0.5?['SOURCE_RESOLUTION_LIMITS_SMALL_OBJECTS']:[]),'DETERMINISTIC_TERRAIN_RULE'];

/** Escarpments and steep faces from elevation: cliff leads with the drop across the face as their height. */
export const escarpmentRunner=terrainRunner('elevation-escarpments','1.0',(grid,settings)=>escarpments(grid,numbers(ESCARPMENT_DEFAULTS,settings)),(feature,grid)=>({
  target:'CLIFF',scope:'OBJECT',snapMetres:Math.max(10,grid.resolutionMetres*2),
  // Higher and steeper faces are more surely faces; coarse pixels blur both, so they count for less.
  score:Math.round(clamp(0.3+0.3*Math.min(1,(feature.metrics.heightMetres??0)/20)+0.2*clamp(((feature.metrics.faceSlopeDegrees??30)-30)/30,0,1),0,0.8)*(grid.resolutionMetres>2?0.85:1)*100)/100,
  summary:{metrics:{heightMetres:feature.metrics.heightMetres,areaSquareMetres:feature.metrics.areaSquareMetres,faceSlopeDegrees:feature.metrics.faceSlopeDegrees,lengthMetres:feature.metrics.lengthMetres},
    measurementStatus:{height:'ESTIMATED',extent:'ESTIMATED'},reviewFlags:flagsFor(grid,grid.resolutionMetres>2?['HEIGHT_LIMITED_BY_SOURCE_RESOLUTION']:[]),resolutionMetres:grid.resolutionMetres}}));
/** Isolated rises from fine elevation: boulder leads. Elevation does not say whether a rise is rock, a ruin or a tree. */
export const morphologyRunner=terrainRunner('terrain-morphology','1.0',(grid,settings)=>prominences(grid,numbers(PROMINENCE_DEFAULTS,settings)),(feature,grid)=>({
  target:'BOULDER',scope:'OBJECT',snapMetres:Math.max(4,grid.resolutionMetres*2),
  score:Math.round(clamp(0.25+0.3*Math.min(1,((feature.metrics.heightMetres??0)-1.5)/3),0,0.55)*100)/100,
  summary:{metrics:{heightMetres:feature.metrics.heightMetres,areaSquareMetres:feature.metrics.areaSquareMetres},measurementStatus:{height:'ESTIMATED',extent:'ESTIMATED',base:'UNRESOLVED'},
    reviewFlags:flagsFor(grid,['SURFACE_TYPE_UNKNOWN']),resolutionMetres:grid.resolutionMetres}}));
/** Steep ground from elevation: terrain worth searching. No confidence is claimed for an area. */
export const exposedRockRunner=terrainRunner('exposed-rock','1.0',(grid,settings)=>steepGround(grid,numbers(STEEP_GROUND_DEFAULTS,settings)),(feature,grid)=>({
  target:'BOULDER',scope:'AREA',snapMetres:Math.max(50,grid.resolutionMetres*4),score:null,
  summary:{areaType:'EXPOSED_BEDROCK',metrics:{areaSquareMetres:feature.metrics.areaSquareMetres,faceSlopeDegrees:feature.metrics.faceSlopeDegrees},measurementStatus:{extent:'ESTIMATED'},
    reviewFlags:flagsFor(grid,['ROCK_NOT_OBSERVED_STEEPNESS_ONLY']),resolutionMetres:grid.resolutionMetres}}));

const Features=z.object({next:z.number().int().nullable(),features:z.array(z.object({ordinal:z.number().int(),sourceKey:z.string(),class:z.string(),suitability:z.string().nullable(),name:z.string().nullable(),
  properties:z.record(z.unknown()),geometry:z.object({type:z.string(),coordinates:z.unknown()}).passthrough()}))}).passthrough();
type Position=[number,number];
const metres=(a:Position,b:Position)=>{const rad=Math.PI/180,x=(b[0]-a[0])*rad*Math.cos((a[1]+b[1])/2*rad),y=(b[1]-a[1])*rad;return Math.hypot(x,y)*6_371_008.8;};
/** What a mapped feature can say about climbing, by its class. Context (geology, barriers, access) is not a lead. */
const LEADS:Record<string,{target:'BOULDER'|'CLIFF';area:boolean}>={BOULDER:{target:'BOULDER',area:false},ROCK_OUTCROP:{target:'BOULDER',area:false},SCREE:{target:'BOULDER',area:true},ROCK_AREA:{target:'BOULDER',area:true},
  CLIFF:{target:'CLIFF',area:false},QUARRY:{target:'CLIFF',area:false},CAVE:{target:'CLIFF',area:false}};
/**
 * Mapped features and imported lead lists become evidence. A feature keeps the identity its source gives it, so a new
 * edition of the same source supports the same lead instead of making another.
 */
export const featureImportRunner:DetectorRunner={key:'feature-import',version:'1.0',
  accepts:edition=>edition.format!=='PROVIDER'&&['POINT_FEATURES','LINE_FEATURES','AREA_FEATURES','LEAD_IMPORT'].some(capability=>edition.capabilities.includes(capability)),
  async run(job):Promise<DetectorResult>{
    const after=typeof job.progress?.after==='number'?job.progress.after:-1,things:DetectedThing[]=[];
    let cursor:number|null=after,read=0,context=0,pages=0;
    while(cursor!==null&&pages<4){
      const page=Features.parse(await job.geography.call('catalogue.edition.features',[job.plan.edition_id,cursor,500]));pages++;
      for(const feature of page.features){
        read++;
        // In a list of leads every row is a lead; elsewhere only what the mapping classed as rock is.
        const rule=LEADS[feature.class]??(job.plan.dataset_kind==='LEADS'?{target:'BOULDER' as const,area:false}:undefined);
        if(!rule){context++;continue;}
        const type=feature.geometry.type,area=type==='Polygon'||type==='MultiPolygon';
        let geometry:DetectedThing['geometry'],uncertainty:number|null=null;
        if(type==='Point')geometry={type:'Point',coordinates:feature.geometry.coordinates};
        else if(area)geometry={type,coordinates:feature.geometry.coordinates};
        else if(type==='LineString'||type==='MultiLineString'){
          // A line (a mapped cliff edge) is kept as its middle vertex, with half its length as the uncertainty of where along it.
          const line=(type==='LineString'?feature.geometry.coordinates:(feature.geometry.coordinates as Position[][])[0]) as Position[];
          if(!line?.length){context++;continue;}
          let length=0;for(let index=1;index<line.length;index++)length+=metres(line[index-1]!,line[index]!);
          geometry={type:'Point',coordinates:line[Math.floor(line.length/2)]};uncertainty=Math.min(5000,Math.round(length/2));
        }else{context++;continue;}
        const properties=Object.fromEntries(Object.entries(feature.properties).filter(([,value])=>['string','number','boolean'].includes(typeof value)).slice(0,12).map(([name,value])=>[name.slice(0,60),typeof value==='string'?value.slice(0,200):value]));
        things.push({kind:'IMPORT',sourceKey:feature.sourceKey,target:rule.target,scope:rule.area&&area?'AREA':'OBJECT',geometry,uncertaintyMetres:uncertainty,score:null,
          summary:{label:feature.name,class:feature.class,...(feature.suitability?{suitability:feature.suitability}:{}),properties}});
      }
      cursor=page.next;
    }
    return {outcome:things.length?'COMPLETED':'EMPTY',things,statistics:{read,context},...(cursor===null?{}:{continueFrom:{after:cursor}})};
  }};
/**
 * Mapped geology becomes context: each unit with its name and, where the dataset's mapping gives one, its suitability.
 * It proposes no lead. A lead inside a unit shows the unit's rock in its assessment.
 */
export const geologyRunner:DetectorRunner={key:'geology-interpretation',version:'1.0',
  accepts:edition=>edition.format!=='PROVIDER'&&edition.capabilities.includes('GEOLOGY_UNITS'),
  async run(job):Promise<DetectorResult>{
    const after=typeof job.progress?.after==='number'?job.progress.after:-1,context:ContextUnit[]=[];
    let cursor:number|null=after,read=0,other=0,pages=0;
    while(cursor!==null&&pages<2){
      const page=Features.parse(await job.geography.call('catalogue.edition.features',[job.plan.edition_id,cursor,500]));pages++;
      for(const feature of page.features){
        read++;
        const type=feature.geometry.type;
        if(feature.class!=='GEOLOGY_UNIT'||(type!=='Polygon'&&type!=='MultiPolygon')){other++;continue;}
        const lithology=['lithology','litologia','rock','rock_type','descricao','description'].map(name=>feature.properties[name]).find((value):value is string=>typeof value==='string'&&value.trim().length>0);
        context.push({kind:'GEOLOGY_UNIT',sourceKey:feature.sourceKey,name:(feature.name??lithology??null)?.trim().slice(0,240)||null,suitability:feature.suitability,
          properties:Object.fromEntries(Object.entries(feature.properties).filter(([,value])=>['string','number','boolean'].includes(typeof value)).slice(0,12).map(([name,value])=>[name.slice(0,60),typeof value==='string'?value.slice(0,200):value])),
          geometry:{type,coordinates:feature.geometry.coordinates}});
      }
      cursor=page.next;
    }
    return {outcome:context.length?'COMPLETED':'EMPTY',things:[],context,statistics:{read,other},...(cursor===null?{}:{continueFrom:{after:cursor}})};
  }};
export const BUILT_IN_RUNNERS:readonly DetectorRunner[]=[escarpmentRunner,morphologyRunner,exposedRockRunner,featureImportRunner,geologyRunner];
