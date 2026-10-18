import {z} from 'zod';
import {UuidSchema,Sha256Schema,IsoDateTimeSchema} from './common.js';
import {PathNetworkSectionSchema,pathTags,type PathNetworkSection} from './path-network.js';
import {PathOsmOriginSchema,PathTagsSchema} from './path-topology.js';
import {OsmPublishingAccountSchema,OsmElementSchema,osmXmlEscape,type OsmElement} from './osm-contributions.js';
import {canonicalJson} from './canonical-json.js';

export const OsmPathBundleRequestSchema=z.object({mutationId:UuidSchema,sections:z.array(z.object({segmentId:UuidSchema,revision:z.number().int().positive().safe()}).strict()).min(1).max(128)}).strict();
export const OsmPathBundlePrepareSchema=z.object({expectedRevision:z.number().int().positive().safe(),comment:z.string().trim().min(10).max(255),publicRelease:z.literal(true)}).strict();
export const OsmPathBundleBindingSchema=z.object({segmentId:UuidSchema,sectionRevision:z.number().int().positive(),wayRef:z.number().int().safe(),nodeRefs:z.array(z.number().int().safe()).min(2).max(2000)}).strict();
export const OsmPathBundleReviewSchema=z.object({comment:z.string().min(10).max(255),publicRelease:z.literal(true),
 baseline:z.array(OsmElementSchema).max(10000),sections:z.array(PathNetworkSectionSchema).min(1).max(128),
 sourceRegistry:z.array(z.object({sourceId:z.string(),edition:z.string(),revision:z.number().int().positive(),permission:z.literal('ALLOWED'),permissionReference:z.string()}).strict()).max(128),
 fetchedAt:IsoDateTimeSchema,approvalSha256:Sha256Schema,diffXml:z.string().max(4000000),bindings:z.array(OsmPathBundleBindingSchema).max(128),
}).strict();
export const OsmPathBundleSchema=z.object({id:UuidSchema,origin:PathOsmOriginSchema,revision:z.number().int().positive().safe(),
 sections:z.array(z.object({segmentId:UuidSchema,revision:z.number().int().positive().safe()}).strict()).min(1).max(128),
 state:z.enum(['NEEDS_EVIDENCE','READY','APPROVED','PUBLISHING','UNCERTAIN','PUBLISHED','CHANGES_REQUESTED']),issues:z.array(z.string().max(2000)).max(128),
 review:OsmPathBundleReviewSchema.optional(),approvedBy:UuidSchema.optional(),publishedBy:UuidSchema.optional(),publishingAccount:OsmPublishingAccountSchema.optional(),
 changesetId:z.string().regex(/^[1-9]\d*$/u).optional(),attemptId:UuidSchema.optional(),attemptAt:IsoDateTimeSchema.optional(),
 result:z.string().max(4000000).optional(),
}).strict();
export type OsmPathBundle=z.infer<typeof OsmPathBundleSchema>;
const tagsXml=(tags:Record<string,string>)=>Object.entries(PathTagsSchema.parse(tags)).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`<tag k="${osmXmlEscape(k)}" v="${osmXmlEscape(v)}"/>`).join('');
type Way=Extract<OsmElement,{type:'way'}>;
type Node=Extract<OsmElement,{type:'node'}>;
export function osmPathChanges(sections:PathNetworkSection[],baseline:OsmElement[],origin:z.infer<typeof PathOsmOriginSchema>,changeset='0'){
 let next=-1;const nodeRefs=new Map<string,number>(),created=new Map<number,Node>(),modified=new Map<string,OsmElement>(),bindings:z.infer<typeof OsmPathBundleBindingSchema>[]=[],newWays:Way[]=[];
 const lookup=(type:string,id:number)=>baseline.find(e=>e.type===type&&e.id===id);
 const positions=new Map<string,string>();for(const s of sections)for(const [i,id] of s.topology.nodeIds.entries()){
  const position=canonicalJson(s.coordinates[i]);if(positions.has(id)&&positions.get(id)!==position)throw Error('Connected paths disagree about their shared node');positions.set(id,position);
 }
 // Resolve all known OSM identities before allocating any new junction nodes.
 for(const section of sections){const binding=section.topology.osm;if(binding){if(binding.origin!==origin)throw Error('A path belongs to another OSM server');
  const old=lookup('way',binding.wayId);if(!old||old.type!=='way'||old.version!==binding.version)throw Error('OSM changed. Reload this physical path and review your changes.');
  if(binding.nodeIds.length!==section.topology.nodeIds.length)throw Error('OSM node identity coverage differs from this section');
  for(let i=0;i<binding.nodeIds.length;i++){const osmId=binding.nodeIds[i];if(osmId===null)continue;const id=section.topology.nodeIds[i]!,prior=nodeRefs.get(id);
   if(prior!==undefined&&prior!==osmId)throw Error('A junction has conflicting OSM identities');nodeRefs.set(id,osmId!);}}}
 const resolveNodes=(section:PathNetworkSection)=>section.coordinates.map((coordinate,i)=>{
  const uuid=section.topology.nodeIds[i]!,known=nodeRefs.get(uuid);let id=known;
  if(id===undefined){id=next--;nodeRefs.set(uuid,id);created.set(id,{type:'node',id,version:1,lon:coordinate[0],lat:coordinate[1]});}
  else if(id>0){const old=lookup('node',id);if(!old||old.type!=='node')throw Error('A connected OSM node is missing');
   if(Math.abs(old.lon-coordinate[0])>0.00000005||Math.abs(old.lat-coordinate[1])>0.00000005){
    const value:Node={...old,lon:coordinate[0],lat:coordinate[1]},other=modified.get('node:'+id);
    if(other&&canonicalJson(other)!==canonicalJson(value))throw Error('Connected paths disagree about their junction position');modified.set('node:'+id,value);}}
  else{const other=created.get(id)!;if(Math.abs(other.lon-coordinate[0])>1e-10||Math.abs(other.lat-coordinate[1])>1e-10)throw Error('Connected paths disagree about their shared node');}
  return id;
 });
 const groups=new Map<string,PathNetworkSection[]>();for(const s of sections){const key=s.topology.osm?'osm:'+s.topology.osm.wayId:'local:'+s.metadata.segmentId;groups.set(key,[...groups.get(key)??[],s]);}
 const splitWays=new Map<number,Way[]>();
 for(const group of groups.values()){
  const osm=group[0]!.topology.osm,old=osm?lookup('way',osm.wayId) as Way:undefined;let ordered=group;
  if(old){
   const remaining=[...group],result:PathNetworkSection[]=[];let node=old.nodes[0]!;
   // Shared splits preserve original OSM direction, so unrelated directional tags remain valid.
   while(remaining.length){const choices=remaining.filter(s=>s.topology.osm!.nodeIds[0]===node);
    if(choices.length!==1){
     const last=result.at(-1)?.topology.nodeIds.at(-1),localChoices=remaining.filter(s=>s.topology.nodeIds[0]===last);
     if(!last||localChoices.length!==1)throw Error('The complete original OSM way is required. Open this change in an OSM editor.');
     const s=localChoices[0]!;result.push(s);remaining.splice(remaining.indexOf(s),1);node=s.topology.osm!.nodeIds.at(-1)??0;
    }else{const s=choices[0]!;result.push(s);remaining.splice(remaining.indexOf(s),1);node=s.topology.osm!.nodeIds.at(-1)??0;}}
   if(node!==old.nodes.at(-1))throw Error('The edit omits the end of the existing OSM way');ordered=result;
  }
  const ways:Way[]=[];
  for(const section of ordered){const refs=resolveNodes(section),tags=pathTags(section.metadata);if(refs.length>2000)throw Error('Split this section before contributing more than 2000 nodes.');
   const previous=ways.at(-1);let way:Way;
   if(previous&&previous.nodes.at(-1)===refs[0]&&canonicalJson(previous.tags)===canonicalJson(tags)&&previous.nodes.length+refs.length-1<=2000){previous.nodes.push(...refs.slice(1));way=previous;}
   else{way={type:'way',id:old&&!ways.length?old.id:next--,version:old&&!ways.length?old.version:1,nodes:[...refs],tags};ways.push(way);}
   bindings.push({segmentId:section.metadata.segmentId,sectionRevision:section.metadata.revision,wayRef:way.id,nodeRefs:refs});
  }
  for(const way of ways){if(way.id<0)newWays.push(way);else if(!old||canonicalJson(way)!==canonicalJson(old))modified.set('way:'+way.id,way);}
  if(old&&ways.length>1)splitWays.set(old.id,ways);
 }
 for(const element of baseline){if(element.type!=='relation'||!element.members.some(m=>m.type==='way'&&splitWays.has(m.ref)))continue;
  if(element.tags?.type!=='route'||!['foot','hiking'].includes(element.tags.route??''))throw Error('This split affects a complex OSM relation. Continue in an OSM editor.');
  const members=element.members.flatMap((member,index)=>{
   if(member.type!=='way'||!splitWays.has(member.ref))return [member];
   if(!['','forward','backward'].includes(member.role))throw Error('This route role requires an OSM editor');
   const parts=splitWays.get(member.ref)!,original=lookup('way',member.ref) as Way;let reverse=member.role==='backward';
   if(member.role===''){
    const previous=element.members.slice(0,index).reverse().find(m=>m.type==='way'),following=element.members.slice(index+1).find(m=>m.type==='way');
    const neighbor=previous??following;
    if(neighbor){const way=lookup('way',neighbor.ref);if(!way||way.type!=='way')throw Error('Download the adjacent route members before splitting');
     const first=way.nodes.includes(original.nodes[0]!),last=way.nodes.includes(original.nodes.at(-1)!);
     if(first===last)throw Error('Route direction is ambiguous. Continue in an OSM editor.');reverse=previous?last:first;}
   }
   return (reverse?[...parts].reverse():parts).map(part=>({...member,ref:part.id}));
  });modified.set('relation:'+element.id,{...element,members});
 }
 const elementXml=(e:OsmElement,create=false)=>{
  const attr=`id="${e.id}"${create?'':` version="${e.version}"`} changeset="${changeset}"`;
  if(e.type==='node')return `<node ${attr} lat="${e.lat}" lon="${e.lon}">${tagsXml(e.tags??{})}</node>`;
  if(e.type==='way')return `<way ${attr}>${e.nodes.map(ref=>`<nd ref="${ref}"/>`).join('')}${tagsXml(e.tags??{})}</way>`;
  return `<relation ${attr}>${e.members.map(m=>`<member type="${m.type}" ref="${m.ref}" role="${osmXmlEscape(m.role)}"/>`).join('')}${tagsXml(e.tags??{})}</relation>`;
 };
 const create=[...created.values(),...newWays].map(e=>elementXml(e,true)).join(''),modify=[...modified.values()].sort((a,b)=>['node','way','relation'].indexOf(a.type)-['node','way','relation'].indexOf(b.type)).map(e=>elementXml(e)).join('');
 if(!create&&!modify)throw Error('These physical paths already match OSM. There are no changes to publish.');
 return {diffXml:`<osmChange version="0.6" generator="RockDev">${create?`<create>${create}</create>`:''}${modify?`<modify>${modify}</modify>`:''}</osmChange>`,bindings};
}
