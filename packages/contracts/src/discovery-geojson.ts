import {z} from 'zod';
import {CandidateImportRecordSchema,type CandidateImportRecord} from './candidate-imports.js';
import {DiscoveryImportMappingSchema} from './discovery-sources.js';

const featureSchema=z.object({type:z.literal('Feature'),id:z.union([z.string(),z.number().int().safe()]).optional(),
  geometry:z.object({type:z.enum(['Point','Polygon']),coordinates:z.unknown()}).strict(),properties:z.record(z.unknown()).nullable()});
const documentSchema=z.object({type:z.literal('FeatureCollection'),features:z.array(z.unknown()).max(200_000),
  numberMatched:z.number().optional(),numberReturned:z.number().optional(),exceededTransferLimit:z.boolean().optional(),
  links:z.array(z.object({rel:z.string()})).optional()});
/** Configured outputs, including when the imported snapshot is empty. */
export function discoveryGeoJsonOutputs(rawMapping:unknown){
  const mapping=DiscoveryImportMappingSchema.parse(rawMapping);
  return {Point:{scope:'DIRECT' as const},Polygon:{scope:'AREA' as const,areaType:mapping.areaType}};
}
/** Same conversion for the browser preview and authoritative worker validation. */
export function discoveryGeoJson(raw:unknown,rawMapping:unknown){
  const document=documentSchema.parse(raw),mapping=DiscoveryImportMappingSchema.parse(rawMapping);
  const outputs=discoveryGeoJsonOutputs(mapping);
  if(document.exceededTransferLimit||document.links?.some(l=>l.rel==='next')||
    document.numberMatched!==undefined&&document.numberMatched!==document.features.length||
    document.numberReturned!==undefined&&document.numberReturned!==document.features.length)throw Error('Upload a complete GeoJSON snapshot.');
  const records:CandidateImportRecord[]=[],errors:string[]=[],ids=new Set<string>();let invalid=0;
  for(const [index,raw] of document.features.entries())try{
    const feature=featureSchema.parse(raw),properties=feature.properties??{};
    const id=mapping.idField?properties[mapping.idField]:feature.id??properties.id;
    if(!(typeof id==='string'&&id.trim()||typeof id==='number'&&Number.isSafeInteger(id)))throw Error('Choose a stable ID field.');
    const recordKey=String(id);if(ids.has(recordKey))throw Error('Duplicate record ID: '+recordKey);ids.add(recordKey);
    const name=mapping.nameField?properties[mapping.nameField]:properties.name??recordKey;
    if(typeof name!=='string'&&typeof name!=='number')throw Error('The name field must contain text.');
    const common={recordKey,label:String(name),recordUrl:null,scoreAdjustment:0,details:{}};
    const geometry=feature.geometry;
    records.push(CandidateImportRecordSchema.parse(geometry.type==='Point'?{...common,...outputs.Point,location:geometry,footprint:null,uncertaintyMetres:10}:
      {...common,...outputs.Polygon,footprint:geometry,
        location:{type:'Point',coordinates:(geometry.coordinates as number[][][])?.[0]?.[0]}}));
  }catch(error){invalid++;if(errors.length<100)errors.push(`Feature ${index+1}: ${error instanceof z.ZodError?'Use a valid Point or Polygon with a unique ID and WGS84 coordinates.':error instanceof Error?error.message:'Invalid feature.'}`);}
  return {records,invalid,errors,total:document.features.length};
}
