import {DOMParser} from '@xmldom/xmldom';
import {z} from 'zod';
import {OsmElementSchema,OsmOriginSchema,type OsmOrigin,type OsmElement,type OsmFeature,type OsmReviewInput,osmXmlEscape} from '@topomare/rockdev-contracts';
export function osmOrigin(value:string){return OsmOriginSchema.parse(value);}
export function parseOsmXml(value:string){
 if(value.length>4_000_000||/<!DOCTYPE|<!ENTITY/iu.test(value))throw Error('Unsupported OpenStreetMap XML.');
 return new DOMParser({onError:()=>{throw Error('OpenStreetMap returned invalid XML.');}}).parseFromString(value,'application/xml');
}
export function diffResult(value:string,expected:string){const doc=parseOsmXml(value),plan=parseOsmXml(expected);
 if(doc.documentElement?.tagName!=='diffResult')throw Error('The upload acknowledgement is invalid.');
 const result:Array<{type:string;oldId:number;id:number;version:number}>=[];
 for(const type of ['node','way','relation'])for(const node of Array.from(doc.getElementsByTagName(type))){
  // A deleted element is acknowledged with its old identity only.
  const oldId=Number(node.getAttribute('old_id')),deleted=!node.hasAttribute('new_id'),id=deleted?oldId:Number(node.getAttribute('new_id')),version=deleted?0:Number(node.getAttribute('new_version'));
  if(!Number.isSafeInteger(oldId)||!Number.isSafeInteger(id)||id<1||!Number.isSafeInteger(version)||!deleted&&version<1)throw Error('Invalid upload element mapping.');
  result.push({type,oldId,id,version});
 }
 const planned=['node','way','relation'].flatMap(type=>Array.from(plan.getElementsByTagName(type)).map(n=>({type,oldId:Number(n.getAttribute('id'))})));
 if(planned.length!==result.length||planned.some(p=>result.filter(r=>r.type===p.type&&r.oldId===p.oldId).length!==1))throw Error('The upload acknowledgement does not match the reviewed changes.');
 return result;
}
export class OsmApiError extends Error{constructor(readonly status:number){super(`OpenStreetMap request failed (${status}).`);}}
export class OsmClient{
 readonly origin:OsmOrigin;
 constructor(origin:string,private fetcher:typeof fetch=fetch){this.origin=osmOrigin(origin);}
 async request(path:string,method='GET',body?:string,token?:string):Promise<string>{
  if(!path.startsWith('/api/0.6/'))throw Error('Invalid OSM API path.');
  const r=await this.fetcher(this.origin+path,{method,redirect:'error',signal:AbortSignal.timeout(30000),headers:{accept:path.includes('.json')?'application/json':'application/xml',
   'user-agent':'RockDev OSM editor/1.0',...(body!==undefined?{'content-type':'text/xml; charset=utf-8'}:{}),...(token?{authorization:'Bearer '+token}:{})},...(body!==undefined?{body}:{})});
  if(!r.ok){await r.body?.cancel();throw new OsmApiError(r.status);}
  const reader=r.body?.getReader();if(!reader)return '';const parts:Uint8Array[]=[];let length=0;
  try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>4_000_000)throw Error('This OSM area is too large. Review a smaller section.');parts.push(part.value);}}
  finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}return Buffer.concat(parts).toString('utf8');
 }
 async snapshot(feature:OsmFeature,input:OsmReviewInput){
  const x=feature.coordinates.map(p=>p[0]),y=feature.coordinates.map(p=>p[1]),bounds=[Math.min(...x)-.001,Math.min(...y)-.001,Math.max(...x)+.001,Math.max(...y)+.001];
  if((bounds[2]!-bounds[0]!)*(bounds[3]!-bounds[1]!)>.0025)throw Error('Split this contribution into a smaller review area.');
  const read=async(path:string)=>z.object({elements:z.array(OsmElementSchema).max(10000)}).parse(JSON.parse(await this.request(path))).elements;
  const elements=await read('/api/0.6/map.json?bbox='+bounds.join(','));
  if(input.target){const {type,id}=input.target;elements.push(...await read(`/api/0.6/${type}/${id}${type==='way'?'/full':''}.json`));
   elements.push(...await read(`/api/0.6/${type}/${id}/relations.json`));}
  const unique=new Map<string,OsmElement>();for(const e of elements){const key=e.type+':'+e.id,previous=unique.get(key);if(previous&&previous.version!==e.version)throw Error('OSM changed during the download. Refresh the review.');unique.set(key,e);}
  return [...unique.values()].sort((a,b)=>a.type.localeCompare(b.type)||a.id-b.id);
 }
 async createChangeset(token:string,comment:string,source:string,attemptId:string){
  const body=`<osm><changeset><tag k="created_by" v="RockDev 1.0"/><tag k="comment" v="${osmXmlEscape(comment)}"/><tag k="source" v="${osmXmlEscape(source.slice(0,255))}"/><tag k="rockdev:upload" v="${attemptId}"/></changeset></osm>`;
  const id=(await this.request('/api/0.6/changeset/create','PUT',body,token)).trim();if(!/^[1-9]\d*$/u.test(id))throw Error('OSM returned no changeset identity.');return id;
 }
}
/** Compare a lost-ack changeset to the exact retained request, without retrying.
 * Ambiguous coincident creations fail closed instead of guessing identities. */
export function reconcileOsmXml(expected:string,download:string){
 const plan=parseOsmXml(expected),actual=parseOsmXml(download);
 if(actual.documentElement?.tagName!=='osmChange')throw Error('Invalid changeset download.');
 const rows=(doc:ReturnType<typeof parseOsmXml>)=>['node','way','relation'].flatMap(type=>Array.from(doc.getElementsByTagName(type)).map(n=>({type,id:Number(n.getAttribute('id')),version:Number(n.getAttribute('version')),
  lat:n.getAttribute('lat'),lon:n.getAttribute('lon'),nodes:Array.from(n.getElementsByTagName('nd')).map(r=>Number(r.getAttribute('ref'))),
  members:Array.from(n.getElementsByTagName('member')).map(m=>({type:m.getAttribute('type'),ref:Number(m.getAttribute('ref')),role:m.getAttribute('role')})),
  tags:Object.fromEntries(Array.from(n.getElementsByTagName('tag')).map(t=>[t.getAttribute('k')!,t.getAttribute('v')!])),action:n.parentNode?.nodeName})));
 const wanted=rows(plan),got=rows(actual),mapping=new Map<number,number>(),used=new Set<string>(),result:Array<{type:string;oldId:number;id:number;version:number}>=[];
 if(wanted.length!==got.length)throw Error('This changeset does not exactly match the retained upload. Keep it for manual reconciliation.');
 for(const row of wanted){const options=got.filter(g=>g.type===row.type&&!used.has(g.type+g.id)&&g.action===row.action&&(row.id>0?row.id===g.id&&g.version===row.version+1:g.version===1)&&(row.action==='delete'||
   JSON.stringify(Object.entries(row.tags).sort())===JSON.stringify(Object.entries(g.tags).sort())&&
   (row.type==='node'?Math.abs(Number(row.lat)-Number(g.lat))<.0000001&&Math.abs(Number(row.lon)-Number(g.lon))<.0000001:
     row.type==='way'?JSON.stringify(row.nodes.map(id=>id<0?mapping.get(id):id))===JSON.stringify(g.nodes):
     JSON.stringify(row.members.map(m=>({...m,ref:m.ref<0?mapping.get(m.ref):m.ref})))===JSON.stringify(g.members))));
  if(options.length!==1)throw Error('The retained upload has an ambiguous outcome. No changes will be retried.');
  const match=options[0]!;used.add(match.type+match.id);mapping.set(row.id,match.id);result.push({type:row.type,oldId:row.id,id:match.id,version:match.version});
 }
 return result;
}
