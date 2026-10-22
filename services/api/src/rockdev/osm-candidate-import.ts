import {CandidateImportRecordSchema,type CandidateImportRecord} from '@topomare/rockdev-contracts';
import {z} from 'zod';

const Coordinate=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-90).max(90)]);
const Ring=z.array(Coordinate).min(4).max(50_000);
const Feature=z.object({type:z.literal('Feature'),id:z.string().regex(/^(node|way|relation)\/\d{1,15}$/u),
  properties:z.record(z.string().max(2000)).refine(value=>Object.keys(value).length<=512),
  geometry:z.discriminatedUnion('type',[
    z.object({type:z.literal('Point'),coordinates:Coordinate}).strict(),
    z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(Ring).min(1)).min(1).max(500)}).strict(),
  ])}).strict();

/** Mapped point positions are surveyed or traced, not measured outlines. */
const POINT_UNCERTAINTY_METRES=10;
const MAX_DIRECT_AREA_SQUARE_METRES=100_000;
const BEDROCK_AREA_SQUARE_METRES={minimum:200,maximum:2_000_000};
const LABELS:Record<string,string>={stone:'Pedra',rock:'Rocha',cave_entrance:'Gruta',bare_rock:'Rocha exposta'};
export const OSM_CANDIDATE_OUTPUTS={direct:{scope:'DIRECT'},bedrock:{scope:'AREA',areaType:'EXPOSED_BEDROCK'}} as const;
const KEPT_TAGS=['natural','name','alt_name','ele','height','climbing','sport','rock','geological','description'] as const;

type Point=[number,number];
const inPortugal=([lng,lat]:Point)=>(lng>=-10&&lng<=-6&&lat>=36.7&&lat<=42.4)||
  (lng>=-17.5&&lng<=-15.5&&lat>=29.3&&lat<=33.3)||(lng>=-31.5&&lng<=-24.5&&lat>=36.5&&lat<=40);

/** Planar area of a lon/lat ring in square metres, projected at its own latitude. */
function ringArea(ring:readonly Point[]) {
  const latitude=ring.reduce((sum,[,lat])=>sum+lat,0)/ring.length,kx=111_320*Math.cos(latitude*Math.PI/180),ky=110_540;
  let twice=0;
  for(let i=0;i<ring.length-1;i++){const [x1,y1]=ring[i]!,[x2,y2]=ring[i+1]!;twice+=x1*kx*y2*ky-x2*kx*y1*ky;}
  return Math.abs(twice)/2;
}
const polygonArea=(polygon:readonly (readonly Point[])[])=>Math.max(0,ringArea(polygon[0]!)-polygon.slice(1).reduce((sum,hole)=>sum+ringArea(hole),0));
function insideRing([x,y]:Point,ring:readonly Point[]) {
  let inside=false;
  for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [xi,yi]=ring[i]!,[xj,yj]=ring[j]!;
    if((yi>y)!==(yj>y)&&x<(xj-xi)*(y-yi)/(yj-yi)+xi)inside=!inside;}
  return inside;
}
/** A representative point inside the polygon: its vertex centroid when that lies inside, else an outer vertex. */
function labelPoint(polygon:readonly (readonly Point[])[]):Point {
  const outer=polygon[0]!,n=outer.length-1;
  const centroid:Point=[outer.slice(0,n).reduce((s,[x])=>s+x,0)/n,outer.slice(0,n).reduce((s,[,y])=>s+y,0)/n];
  return insideRing(centroid,outer)&&!polygon.slice(1).some(hole=>insideRing(centroid,hole))?centroid:outer[0]!;
}

export type OsmCandidateConversion={records:CandidateImportRecord[];skipped:Record<'territory'|'size'|'tag'|'invalid',number>};
type Skip=keyof OsmCandidateConversion['skipped'];

/** Convert one extracted OSM feature line into a candidate record, or say why it is not one. */
function osmCandidateRecord(line:string):CandidateImportRecord|Skip|null {
  if(!line.trim())return null;
  let json:unknown;try{json=JSON.parse(line);}catch{return 'invalid';}
  const parsed=Feature.safeParse(json);
  if(!parsed.success)return 'invalid';
  const feature=parsed.data,tags=feature.properties,natural=tags.natural??'';
  if(!LABELS[natural])return 'tag';
  const details=Object.fromEntries(KEPT_TAGS.flatMap(key=>tags[key]?[[key,tags[key]!.slice(0,300)]]:[]));
  const common={recordKey:feature.id,label:(tags.name??LABELS[natural]!).slice(0,200),recordUrl:`https://www.openstreetmap.org/${feature.id}`,scoreAdjustment:0,details};
  if(feature.geometry.type==='Point'){
    if(natural==='bare_rock')return 'tag';
    if(!inPortugal(feature.geometry.coordinates))return 'territory';
    return CandidateImportRecordSchema.parse({...common,...OSM_CANDIDATE_OUTPUTS.direct,location:feature.geometry,footprint:null,uncertaintyMetres:POINT_UNCERTAINTY_METRES});
  }
  if(natural==='cave_entrance')return 'tag';
  const polygons=feature.geometry.coordinates as Point[][][];
  const polygon=polygons.reduce((best,next)=>polygonArea(next)>polygonArea(best)?next:best);
  const area=polygonArea(polygon),location=labelPoint(polygon);
  if(!inPortugal(location))return 'territory';
  const footprint={type:'Polygon',coordinates:polygon};
  if(natural==='bare_rock'){
    if(area<BEDROCK_AREA_SQUARE_METRES.minimum||area>BEDROCK_AREA_SQUARE_METRES.maximum)return 'size';
    return CandidateImportRecordSchema.parse({...common,...OSM_CANDIDATE_OUTPUTS.bedrock,location:{type:'Point',coordinates:location},footprint});
  }
  if(area<1||area>MAX_DIRECT_AREA_SQUARE_METRES)return 'size';
  return CandidateImportRecordSchema.parse({...common,...OSM_CANDIDATE_OUTPUTS.direct,location:{type:'Point',coordinates:location},footprint,uncertaintyMetres:POINT_UNCERTAINTY_METRES});
}

/**
 * Stream extracted OSM features as candidate records. Unnamed features are kept; OSM identity is the record key,
 * and a repeated identity keeps its first record. `skipped` fills in as the stream is read.
 */
export function osmCandidateRecordStream(lines:Iterable<string>|AsyncIterable<string>) {
  const skipped:OsmCandidateConversion['skipped']={territory:0,size:0,tag:0,invalid:0},keys=new Set<string>();
  async function* records(){
    for await(const line of lines){
      const result=osmCandidateRecord(line);
      if(result===null)continue;
      if(typeof result==='string'){skipped[result]++;continue;}
      if(keys.has(result.recordKey)){skipped.invalid++;continue;}
      keys.add(result.recordKey);yield result;
    }
  }
  return {records:records(),skipped};
}

/** Convert extracted OSM features held in memory. */
export function osmCandidateRecords(lines:Iterable<string>):OsmCandidateConversion {
  const records:CandidateImportRecord[]=[],skipped={territory:0,size:0,tag:0,invalid:0},keys=new Set<string>();
  for(const line of lines){
    const result=osmCandidateRecord(line);
    if(result===null)continue;
    if(typeof result==='string'){skipped[result]++;continue;}
    if(keys.has(result.recordKey)){skipped.invalid++;continue;}
    keys.add(result.recordKey);records.push(result);
  }
  return {records,skipped};
}
