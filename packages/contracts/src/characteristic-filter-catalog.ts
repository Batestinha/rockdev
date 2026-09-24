import { z } from "zod";
import {
  CHARACTERISTIC_DEFINITIONS, CharacteristicKeySchema,
  type CharacteristicKey, type CharacteristicReadValue,
} from "./characteristics.js";

export const CHARACTERISTIC_FILTER_CATALOG_CONTRACT = "topomare.characteristics.filter-catalog.v1" as const;
export type CharacteristicFacet = {
  id: string; label: string; field: string; kind: "stars" | "number";
  comparison: "IN" | "AT_LEAST" | "AT_MOST";
  minimum?: number; maximum?: number; unit?: string;
};

// This is filter metadata, separate from the canonical registry document and its hash.
export const CHARACTERISTIC_FILTER_FACETS = {
  LANDING: [{id:"stars",label:"Stars",field:"stars",kind:"stars",comparison:"IN",minimum:1,maximum:3}],
  HIGHBALL: [{id:"minimumHeight",label:"Minimum known height",field:"heightMetres",kind:"number",comparison:"AT_LEAST",minimum:0.01,maximum:100,unit:"m"}],
  TIDE_DEPENDENT: [{id:"usableHeight",label:"Usable at tide height",field:"maximumUsableHeightMetres",kind:"number",comparison:"AT_LEAST",minimum:0,maximum:20,unit:"m"}],
  APPROACH_DISTANCE: [{id:"stars",label:"Stars",field:"stars",kind:"stars",comparison:"IN",minimum:1,maximum:3},
    {id:"maximumDistance",label:"Maximum distance",field:"distanceMetres",kind:"number",comparison:"AT_MOST",minimum:0.01,maximum:100000,unit:"m"}],
  APPROACH_STEEPNESS: [{id:"stars",label:"Stars",field:"stars",kind:"stars",comparison:"IN",minimum:1,maximum:3}],
  APPROACH_SAFETY: [{id:"stars",label:"Stars",field:"stars",kind:"stars",comparison:"IN",minimum:1,maximum:3}],
} as const satisfies Partial<Record<CharacteristicKey, readonly CharacteristicFacet[]>>;

export function characteristicFilterCatalogEntries<T extends string>(definitions:Record<T,{
  presentation:{label:string;description:string};appliesTo:readonly string[];
}>,facets:Partial<Record<T,readonly CharacteristicFacet[]>>){
  return (Object.keys(definitions) as T[]).map(key=>({key,label:definitions[key].presentation.label,
    description:definitions[key].presentation.description,appliesTo:definitions[key].appliesTo,facets:facets[key]??[]}));
}

export const CHARACTERISTIC_FILTER_CATALOG = {
  schemaVersion:1, contract:CHARACTERISTIC_FILTER_CATALOG_CONTRACT,
  entries:characteristicFilterCatalogEntries(CHARACTERISTIC_DEFINITIONS,CHARACTERISTIC_FILTER_FACETS),
} as const;

export function characteristicFiltersRequireRemoteSubjects(filters:CharacteristicFilterQueryV2):boolean{
  return filters.some(filter=>{
    const applies=CHARACTERISTIC_DEFINITIONS[filter.key].appliesTo as readonly string[];
    return applies.every(scope=>scope==="PROBLEM"||scope==="APPROACH_ROUTE");
  });
}

const FilterItemSchema=z.object({key:CharacteristicKeySchema,facetId:z.string().min(1).max(40).optional(),value:z.unknown().optional()}).strict();
export const CharacteristicFilterQueryV2Schema=z.array(FilterItemSchema).max(32).superRefine((filters,context)=>{
  const seen=new Set<string>();
  filters.forEach((filter,index)=>{
    const identity=`${filter.key}:${filter.facetId??"presence"}`;
    if(seen.has(identity))context.addIssue({code:"custom",path:[index],message:"duplicate characteristic filter"});
    seen.add(identity);
    if(!filter.facetId){if(filter.value!==undefined)context.addIssue({code:"custom",path:[index,"value"],message:"presence has no value"});return;}
    const facet=(CHARACTERISTIC_FILTER_FACETS[filter.key] as readonly CharacteristicFacet[]|undefined)?.find(item=>item.id===filter.facetId);
    if(!facet){context.addIssue({code:"custom",path:[index,"facetId"],message:"unknown characteristic facet"});return;}
    if(facet.kind==="stars"){
      if(!Array.isArray(filter.value)||filter.value.length<1||filter.value.length>3||
        new Set(filter.value).size!==filter.value.length||filter.value.some(value=>!Number.isInteger(value)||value<1||value>3))
        context.addIssue({code:"custom",path:[index,"value"],message:"select one to three distinct stars"});
    }else if(typeof filter.value!=="number"||!Number.isFinite(filter.value)||filter.value<(facet.minimum??-Infinity)||filter.value>(facet.maximum??Infinity))
      context.addIssue({code:"custom",path:[index,"value"],message:"numeric refinement is outside its range"});
  });
});
export type CharacteristicFilterQueryV2=z.infer<typeof CharacteristicFilterQueryV2Schema>;
export const CharacteristicFilterQueryParameterV2Schema=z.preprocess(value=>{
  if(value===undefined||value===null||value==="")return [];
  if(typeof value!=="string")return value;
  try{return JSON.parse(value) as unknown;}catch{return value;}
},CharacteristicFilterQueryV2Schema);

export function matchesCharacteristicValue(value:CharacteristicReadValue,filters:CharacteristicFilterQueryV2):boolean{
  return filters.every(filter=>{
    if(value.key!==filter.key)return false;
    if(!filter.facetId)return true;
    const facet=(CHARACTERISTIC_FILTER_FACETS[filter.key] as readonly CharacteristicFacet[]|undefined)?.find(item=>item.id===filter.facetId);
    if(!facet)return false;
    const measured=(value.value as Record<string,unknown>)[facet.field];
    if(typeof measured!=="number")return false;
    if(facet.comparison==="IN")return (filter.value as number[]).includes(measured);
    return facet.comparison==="AT_LEAST"?measured>=(filter.value as number):measured<=(filter.value as number);
  });
}

export function matchesCharacteristicPath(input:{
  places:readonly (readonly CharacteristicReadValue[])[];
  problems:readonly (readonly CharacteristicReadValue[])[];
  approaches:readonly (readonly CharacteristicReadValue[])[];
},filters:CharacteristicFilterQueryV2):boolean{
  const scoped={place:[] as CharacteristicFilterQueryV2,problem:[] as CharacteristicFilterQueryV2,
    both:[] as CharacteristicFilterQueryV2,approach:[] as CharacteristicFilterQueryV2};
  for(const filter of filters){
    const applies=CHARACTERISTIC_DEFINITIONS[filter.key].appliesTo as readonly string[];
    if(applies.includes("APPROACH_ROUTE"))scoped.approach.push(filter);
    else if(applies.includes("PROBLEM")&&applies.some(kind=>["AREA","SECTOR","BOULDER"].includes(kind)))scoped.both.push(filter);
    else if(applies.includes("PROBLEM"))scoped.problem.push(filter);
    else scoped.place.push(filter);
  }
  const match=(values:readonly CharacteristicReadValue[],required:CharacteristicFilterQueryV2)=>
    required.every(filter=>values.some(value=>matchesCharacteristicValue(value,required.filter(item=>item.key===filter.key))));
  const placeMatches=(filter:CharacteristicFilterQueryV2[number])=>input.places.some(values=>
    match(values,filters.filter(item=>item.key===filter.key)));
  const problemMatches=(values:readonly CharacteristicReadValue[])=>match(values,scoped.problem)&&
    scoped.both.every(filter=>placeMatches(filter)||match(values,scoped.both.filter(item=>item.key===filter.key)));
  return scoped.place.every(placeMatches)&&
    (scoped.problem.length||scoped.both.some(filter=>!placeMatches(filter))?input.problems.some(problemMatches):true)&&
    (scoped.approach.length===0||input.approaches.some(values=>match(values,scoped.approach)));
}
