import {workingAreaContains} from './geography-profile.js';
import {CandidateImportRecordSchema,type CandidateImportRecord} from '@topomare/rockdev-contracts';
import {z} from 'zod';

const Coordinate=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-90).max(90)]);
const Ring=z.array(Coordinate).min(4).max(50_000);
const Line=z.array(Coordinate).min(2).max(50_000);
const Feature=z.object({type:z.literal('Feature'),id:z.string().regex(/^(node|way|relation)\/\d{1,15}$/u),
  properties:z.record(z.string().max(2000)).refine(value=>Object.keys(value).length<=512),
  geometry:z.discriminatedUnion('type',[
    z.object({type:z.literal('Point'),coordinates:Coordinate}).strict(),
    z.object({type:z.literal('MultiPolygon'),coordinates:z.array(z.array(Ring).min(1)).min(1).max(500)}).strict(),
    z.object({type:z.literal('LineString'),coordinates:Line}).strict(),
    z.object({type:z.literal('MultiLineString'),coordinates:z.array(Line).min(1).max(500)}).strict(),
  ])}).strict();

/** Mapped point positions are surveyed or traced, not measured outlines. */
const POINT_UNCERTAINTY_METRES=10;
const MAX_DIRECT_AREA_SQUARE_METRES=100_000;
const BEDROCK_AREA_SQUARE_METRES={minimum:200,maximum:2_000_000};
const LABELS:Record<string,string>={stone:'Pedra',rock:'Rocha',cave_entrance:'Gruta',bare_rock:'Rocha exposta',cliff:'Falésia'};
export const OSM_CANDIDATE_OUTPUTS={direct:{scope:'DIRECT'},bedrock:{scope:'AREA',areaType:'EXPOSED_BEDROCK'},cliff:{scope:'CLIFF'}} as const;
/** A mapped cliff becomes stretches of equal length no longer than this, so a long sea cliff is several leads rather
 * than one marker; a cliff shorter than the minimum is not a lead (user, 2026-11-12: OSM cliffs as cliff opportunities). */
export const CLIFF_STRETCH_METRES={maximum:250,minimum:10} as const;
const KEPT_TAGS=['natural','name','alt_name','ele','height','climbing','sport','rock','geological','description'] as const;

type Point=[number,number];

const metres=([x1,y1]:Point,[x2,y2]:Point)=>{const ky=110_540,kx=111_320*Math.cos((y1+y2)/2*Math.PI/180);return Math.hypot((x2-x1)*kx,(y2-y1)*ky);};
const round=([x,y]:Point):Point=>[Math.round(x*1e7)/1e7,Math.round(y*1e7)/1e7];
/** Equal stretches of a cliff line, each no longer than CLIFF_STRETCH_METRES.maximum, with the point halfway along each. */
export function cliffStretches(raw:readonly Point[]):{line:Point[];middle:Point}[]{
  const line=raw.filter((p,i)=>i===0||p[0]!==raw[i-1]![0]||p[1]!==raw[i-1]![1]);
  const lengths=line.slice(1).map((p,i)=>metres(line[i]!,p)),total=lengths.reduce((a,b)=>a+b,0);
  if(line.length<2||total<CLIFF_STRETCH_METRES.minimum)return [];
  const count=Math.ceil(total/CLIFF_STRETCH_METRES.maximum),target=total/count;
  const at=(distance:number):Point=>{let walked=0;
    for(let i=0;i<lengths.length;i++){const l=lengths[i]!;if(walked+l>=distance||i===lengths.length-1){const t=l?Math.min(1,(distance-walked)/l):0;
      const [x1,y1]=line[i]!,[x2,y2]=line[i+1]!;return round([x1+(x2-x1)*t,y1+(y2-y1)*t]);}walked+=l;}
    return round(line[line.length-1]!);};
  const stretches:{line:Point[];middle:Point}[]=[];
  for(let n=0;n<count;n++){
    const from=n*target,to=(n+1)*target,points:Point[]=[at(from)];let walked=0;
    for(let i=0;i<lengths.length;i++){walked+=lengths[i]!;if(walked>from&&walked<to)points.push(round(line[i+1]!));}
    points.push(at(to));
    stretches.push({line:points,middle:at((from+to)/2)});
  }
  return stretches;
}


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
function osmCandidateRecord(line:string,contains=workingAreaContains):CandidateImportRecord|CandidateImportRecord[]|Skip|null {
  if(!line.trim())return null;
  let json:unknown;try{json=JSON.parse(line);}catch{return 'invalid';}
  const parsed=Feature.safeParse(json);
  if(!parsed.success)return 'invalid';
  const feature=parsed.data,tags=feature.properties,natural=tags.natural??'';
  if(!LABELS[natural])return 'tag';
  const details=Object.fromEntries(KEPT_TAGS.flatMap(key=>tags[key]?[[key,tags[key]!.slice(0,300)]]:[]));
  const common={recordKey:feature.id,label:(tags.name??LABELS[natural]!).slice(0,200),recordUrl:`https://www.openstreetmap.org/${feature.id}`,scoreAdjustment:0,details};
  if(natural==='cliff'){
    // Cliffs are lines (the face on the right-hand side); a relation's outline arrives as its rings.
    const geometry=feature.geometry,lines=geometry.type==='LineString'?[geometry.coordinates]:geometry.type==='MultiLineString'?geometry.coordinates:
      geometry.type==='MultiPolygon'?geometry.coordinates.flatMap(polygon=>polygon.slice(0,1)):[];
    if(!lines.length)return 'tag';
    const stretches=lines.flatMap(part=>cliffStretches(part as Point[]));
    if(!stretches.length)return 'size';
    const kept=stretches.map((stretch,index)=>({stretch,index})).filter(({stretch})=>contains(stretch.middle));
    if(!kept.length)return 'territory';
    return kept.map(({stretch,index})=>CandidateImportRecordSchema.parse({...common,recordKey:`${feature.id}#${index}`,...OSM_CANDIDATE_OUTPUTS.cliff,
      location:{type:'Point',coordinates:stretch.middle},line:{type:'LineString',coordinates:stretch.line}}));
  }
  if(feature.geometry.type==='LineString'||feature.geometry.type==='MultiLineString')return 'tag';
  if(feature.geometry.type==='Point'){
    if(natural==='bare_rock')return 'tag';
    if(!contains(feature.geometry.coordinates))return 'territory';
    return CandidateImportRecordSchema.parse({...common,...OSM_CANDIDATE_OUTPUTS.direct,location:feature.geometry,footprint:null,uncertaintyMetres:POINT_UNCERTAINTY_METRES});
  }
  if(natural==='cave_entrance')return 'tag';
  const polygons=feature.geometry.coordinates as Point[][][];
  const polygon=polygons.reduce((best,next)=>polygonArea(next)>polygonArea(best)?next:best);
  const area=polygonArea(polygon),location=labelPoint(polygon);
  if(!contains(location))return 'territory';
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
export function osmCandidateRecordStream(lines:Iterable<string>|AsyncIterable<string>,contains=workingAreaContains) {
  const skipped:OsmCandidateConversion['skipped']={territory:0,size:0,tag:0,invalid:0},keys=new Set<string>();
  async function* records(){
    for await(const line of lines){
      const result=osmCandidateRecord(line,contains);
      if(result===null)continue;
      if(typeof result==='string'){skipped[result]++;continue;}
      for(const record of Array.isArray(result)?result:[result]){
        if(keys.has(record.recordKey)){skipped.invalid++;continue;}
        keys.add(record.recordKey);yield record;
      }
    }
  }
  return {records:records(),skipped};
}

/** Convert extracted OSM features held in memory. */
export function osmCandidateRecords(lines:Iterable<string>,contains=workingAreaContains):OsmCandidateConversion {
  const records:CandidateImportRecord[]=[],skipped={territory:0,size:0,tag:0,invalid:0},keys=new Set<string>();
  for(const line of lines){
    const result=osmCandidateRecord(line,contains);
    if(result===null)continue;
    if(typeof result==='string'){skipped[result]++;continue;}
    for(const record of Array.isArray(result)?result:[result]){
      if(keys.has(record.recordKey)){skipped.invalid++;continue;}
      keys.add(record.recordKey);records.push(record);
    }
  }
  return {records,skipped};
}
