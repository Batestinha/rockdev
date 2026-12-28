import {locateAdministrativeAreas} from '@topomare/rockexplorer/map/administrative-areas';
import {z} from 'zod';

export const geographyRequest=z.object({
  family:z.enum(['boulder','cliff','terrain','boulder,cliff','boulder,terrain','cliff,terrain','boulder,cliff,terrain','busted']),
  branch:z.string().regex(/^(?:region:[a-zA-Z0-9._:-]+|country:[A-Z]{2}\/unknown|unknown)$/u).optional(),
  after:z.string().uuid().optional(),
}).passthrough();
export type LeadPoint={id:string;lng:number;lat:number;kind:'boulder'|'cliff'|'terrain'};
type Identity={country:string|null;region:string|null};
// Cache geography by coordinate only. Every request still selects its own authorized, filtered rows.
const known=new Map<string,Identity>();
export async function groupLeadPoints(rows:LeadPoint[],branch?:string,after?:string){
  const missing=new Map<string,[number,number]>(),snapshot=new Map<string,Identity>();
  const pointKey=(r:LeadPoint)=>r.lng+','+r.lat;
  for(const row of rows){
    const key=pointKey(row),cached=known.get(key);
    if(cached)snapshot.set(key,cached);else missing.set(key,[row.lng,row.lat]);
  }
  const additions=missing.size?await locateAdministrativeAreas(missing):undefined;
  const buckets=new Map<string,Identity & {kind:LeadPoint['kind'];count:number}>();
  const ids:string[]=[];
  for(const row of rows){
    const key=pointKey(row),place=additions?.get(key);
    const at=snapshot.get(key)??{country:place?.country.id??null,region:place?.region?.id??null};
    snapshot.set(key,at);
    const id=at.region??(at.country?at.country+'/unknown':'unknown');
    const k=id+'|'+row.kind;
    const bucket=buckets.get(k)??{...at,kind:row.kind,count:0};
    bucket.count++;buckets.set(k,bucket);
    if(branch===id&&(!after||row.id<after)&&ids.length<51)ids.push(row.id);
  }
  if(known.size+missing.size>120000)known.clear();
  for(const [key,value] of snapshot)known.set(key,value);
  return {groups:[...buckets.values()],ids:ids.slice(0,50),next:ids.length>50?ids[49]:null};
}
