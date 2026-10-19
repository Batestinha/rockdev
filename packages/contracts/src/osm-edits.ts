import {z} from 'zod';
import {UuidSchema,Sha256Schema,IsoDateTimeSchema} from './common.js';
import {PathSourceSchema} from './path-evidence.js';
import {PathOsmOriginSchema} from './path-topology.js';
import {OsmElementSchema,OsmPublishingAccountSchema,osmXmlEscape,type OsmElement} from './osm-contributions.js';

const Id=z.number().int().positive().safe();
const Coordinate=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
const Key=z.string().min(1).max(255).regex(/^[^\s=]+$/u,'Tag keys cannot contain spaces or =');
export const OsmObjectRefSchema=z.object({type:z.enum(['node','way']),id:Id}).strict();
export type OsmObjectRef=z.infer<typeof OsmObjectRefSchema>;
/** What a RockDev contribution relates to, so places and parkings can show their OSM link. */
export const OsmSubjectSchema=z.object({kind:z.enum(['PLACE','PARKING','TRAIL']),id:UuidSchema}).strict();
export type OsmSubject=z.infer<typeof OsmSubjectSchema>;
/** A way's new node list: existing nodes (optionally moved) and new nodes, in order. */
export const OsmWayNodeSchema=z.union([z.object({ref:Id,coordinate:Coordinate.optional()}).strict(),z.object({coordinate:Coordinate}).strict()]);
export const OsmEditRequestSchema=z.object({mutationId:UuidSchema,kind:z.enum(['MODIFY','DELETE']),
  element:OsmObjectRefSchema.extend({baselineVersion:Id}).strict(),
  tagChanges:z.record(Key,z.string().max(255).nullable()).refine(v=>Object.keys(v).length<=60,'Change at most 60 tags at once'),
  geometry:z.object({position:Coordinate.optional(),nodes:z.array(OsmWayNodeSchema).min(2).max(2000).optional()}).strict().optional(),
  sources:z.array(PathSourceSchema).min(1).max(16),notes:z.string().max(2000),subject:OsmSubjectSchema.optional(),
}).strict().superRefine((v,ctx)=>{
  if(v.kind==='DELETE'&&(Object.keys(v.tagChanges).length||v.geometry))ctx.addIssue({code:'custom',message:'A deletion changes nothing else'});
  if(v.geometry?.position&&v.element.type!=='node')ctx.addIssue({code:'custom',message:'Only a node has a single position'});
  if(v.geometry?.nodes&&v.element.type!=='way')ctx.addIssue({code:'custom',message:'Only a way has a node list'});
  if(v.kind==='MODIFY'&&!Object.keys(v.tagChanges).length&&!v.geometry)ctx.addIssue({code:'custom',message:'Change at least one tag or the geometry'});
});
export type OsmEditRequest=z.infer<typeof OsmEditRequestSchema>;
export const OsmEditPrepareSchema=z.object({expectedRevision:Id,comment:z.string().trim().min(10).max(255),publicRelease:z.literal(true)}).strict();
export const OsmEditReviewSchema=z.object({comment:z.string().min(10).max(255),baseline:z.array(OsmElementSchema).max(10000),diffXml:z.string().max(4_000_000),
  sourceRegistry:z.array(z.object({sourceId:z.string(),edition:z.string(),revision:Id,permission:z.literal('ALLOWED'),permissionReference:z.string()}).strict()).max(64),
  fetchedAt:IsoDateTimeSchema,approvalSha256:Sha256Schema}).strict();
export const OsmObjectEditSchema=z.object({id:UuidSchema,origin:PathOsmOriginSchema,revision:Id,request:OsmEditRequestSchema,title:z.string().max(300),
  state:z.enum(['READY','CHANGES_REQUESTED','APPROVED','PUBLISHING','UNCERTAIN','PUBLISHED']),issues:z.array(z.string().max(2000)).max(32),
  createdBy:UuidSchema,review:OsmEditReviewSchema.optional(),approvedBy:UuidSchema.optional(),publishedBy:UuidSchema.optional(),
  publishingAccount:OsmPublishingAccountSchema.optional(),changesetId:z.string().regex(/^[1-9]\d*$/u).optional(),attemptId:UuidSchema.optional(),
  attemptAt:IsoDateTimeSchema.optional(),result:z.string().max(4_000_000).optional(),
  publishedObject:z.object({type:z.enum(['node','way']),id:Id,version:Id.nullable()}).strict().optional()}).strict();
export type OsmObjectEdit=z.infer<typeof OsmObjectEditSchema>;
/** A readable name for an OSM object: its name, else its main feature tag. */
export function osmObjectTitle(element:Pick<OsmElement,'type'|'id'|'tags'>):string{
  const t=element.tags??{},kind=['highway','amenity','tourism','natural','barrier','sport','leisure','shop','man_made'].find(k=>t[k]);
  return `${t.name??(kind?`${kind}=${t[kind]}`:element.type)} · ${element.type} ${element.id}`.slice(0,300);
}

type Node=Extract<OsmElement,{type:'node'}>;type Way=Extract<OsmElement,{type:'way'}>;
const tagXml=(tags:Record<string,string>)=>Object.entries(tags).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`<tag k="${osmXmlEscape(k)}" v="${osmXmlEscape(v)}"/>`).join('');
const nodeXml=(n:Node,changeset:string,create=false)=>`<node id="${n.id}"${create?'':` version="${n.version}"`} changeset="${changeset}" lat="${n.lat}" lon="${n.lon}">${tagXml(n.tags??{})}</node>`;
const wayXml=(w:Way,changeset:string)=>`<way id="${w.id}" version="${w.version}" changeset="${changeset}">${w.nodes.map(r=>`<nd ref="${r}"/>`).join('')}${tagXml(w.tags??{})}</way>`;
const moved=(a:Node,b:readonly number[])=>Math.abs(a.lon-b[0]!)>5e-8||Math.abs(a.lat-b[1]!)>5e-8;
/** The exact osmChange for an edit of one existing object. The baseline holds the object, its nodes, the ways
 * using affected nodes and the relations using the object; anything that cannot be changed safely is refused. */
export function buildOsmEditDiff(request:OsmEditRequest,baseline:readonly OsmElement[],changeset='0'){
  const find=<T extends OsmElement['type']>(type:T,id:number)=>baseline.find(e=>e.type===type&&e.id===id) as Extract<OsmElement,{type:T}>|undefined;
  const target=find(request.element.type,request.element.id);
  if(!target)throw Error('The OSM object is unavailable. It may have been deleted.');
  if(target.version!==request.element.baselineVersion)throw Error('This object changed on OpenStreetMap since you opened it. Review the current version and edit again.');
  const parents=(type:'node'|'way',id:number)=>baseline.filter(e=>e.type==='relation'&&e.members.some(m=>m.type===type&&m.ref===id));
  const usedBy=(node:number,except:number)=>baseline.filter(e=>e.type==='way'&&e.id!==except&&e.nodes.includes(node));
  const create:string[]=[],modify:string[]=[],remove:string[]=[];
  const tags={...target.tags??{}};for(const [k,v] of Object.entries(request.tagChanges)){if(v===null||v==='')delete tags[k];else tags[k]=v;}
  if(request.kind==='DELETE'){
    if(parents(target.type,target.id).length)throw Error('This object belongs to an OSM relation. Delete it in an OSM editor.');
    if(target.type==='node'){if(usedBy(target.id,-1).length)throw Error('This node is part of a way. Remove it from the way instead.');remove.push(nodeXml(target,changeset));}
    else{const way=target as Way;remove.push(wayXml(way,changeset));
      for(const ref of [...new Set(way.nodes)]){const node=find('node',ref);if(!node)throw Error('Download the complete way before deleting it.');
        if(!Object.keys(node.tags??{}).length&&!usedBy(ref,way.id).length&&!parents('node',ref).length)remove.push(nodeXml(node,changeset));}}
  }else if(target.type==='node'){const node=target as Node,position=request.geometry?.position;
    modify.push(nodeXml({...node,tags,...(position?{lon:position[0],lat:position[1]}:{})},changeset));
  }else{const way=target as Way;let nodes=way.nodes,next=-1;
    if(request.geometry?.nodes){nodes=[];
      for(const entry of request.geometry.nodes){
        if('ref' in entry){const node=find('node',entry.ref);if(!node||!way.nodes.includes(entry.ref))throw Error('Keep or move only nodes of this way.');
          if(entry.coordinate&&moved(node,entry.coordinate))modify.push(nodeXml({...node,lon:entry.coordinate[0],lat:entry.coordinate[1]},changeset));nodes.push(entry.ref);}
        else{const id=next--;create.push(nodeXml({type:'node',id,version:1,lon:entry.coordinate[0],lat:entry.coordinate[1]},changeset,true));nodes.push(id);}}
      for(const ref of new Set(way.nodes))if(!nodes.includes(ref)){const node=find('node',ref);if(!node)throw Error('Download the complete way before removing nodes.');
        // A removed node disappears only when nothing else needs it.
        if(!Object.keys(node.tags??{}).length&&!usedBy(ref,way.id).length&&!parents('node',ref).length)remove.push(nodeXml(node,changeset));}
      if(way.nodes[0]===way.nodes.at(-1)&&nodes[0]!==nodes.at(-1))throw Error('Keep a closed way closed.');}
    modify.push(wayXml({...way,nodes,tags},changeset));
  }
  if(request.kind==='MODIFY'&&!create.length&&modify.length===1&&modify[0]===(target.type==='node'?nodeXml(target as Node,changeset):wayXml(target as Way,changeset)))
    throw Error('These changes already match OpenStreetMap.');
  return `<osmChange version="0.6" generator="RockDev">${create.length?`<create>${create.join('')}</create>`:''}${modify.length?`<modify>${modify.join('')}</modify>`:''}${remove.length?`<delete>${remove.join('')}</delete>`:''}</osmChange>`;
}

/** One list over every kind of OpenStreetMap contribution. */
export const OsmContributionSummarySchema=z.object({kind:z.enum(['PATH_BUNDLE','POINT','EDIT']),id:UuidSchema,title:z.string().max(500),
  state:z.string().max(40),updatedAt:IsoDateTimeSchema,createdBy:UuidSchema.nullable(),subject:OsmSubjectSchema.nullable(),
  /** After publication: whether the latest successful map refresh contains the change. */
  verification:z.enum(['VERIFIED','PENDING','MISSING','CHANGED']).nullable(),osmUrl:z.string().url().max(500).nullable()}).strict();
export type OsmContributionSummary=z.infer<typeof OsmContributionSummarySchema>;
export const OsmContributionQuerySchema=z.object({view:z.enum(['mine','review','published','all']).default('all'),
  subjectId:UuidSchema.optional()}).strict();
export const OsmContributionListSchema=z.object({items:z.array(OsmContributionSummarySchema).max(300),limited:z.boolean()}).strict();
