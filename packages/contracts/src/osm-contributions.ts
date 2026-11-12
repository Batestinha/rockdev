import {z} from 'zod';
import {UuidSchema,Sha256Schema,IsoDateTimeSchema} from './common.js';
import {PathSectionMetadataSchema} from './path-evidence.js';
const Id=z.number().int().positive().safe(),Revision=Id;
const Tags=z.record(z.string().min(1).max(255),z.string().max(255)).refine(v=>Object.keys(v).length<=100,'Too many tags');
const Coordinate=z.tuple([z.number().finite().min(-180).max(180),z.number().finite().min(-85).max(85)]);
export const OsmOriginSchema=z.enum(['https://www.openstreetmap.org','https://master.apis.dev.openstreetmap.org']);
export type OsmOrigin=z.infer<typeof OsmOriginSchema>;
const RetainedOrigin=OsmOriginSchema.default('https://www.openstreetmap.org');
export const OsmElementSchema=z.discriminatedUnion('type',[
 z.object({type:z.literal('node'),id:Id,version:Revision,lat:z.number().finite(),lon:z.number().finite(),tags:Tags.optional()}),
 z.object({type:z.literal('way'),id:Id,version:Revision,nodes:z.array(Id).min(2).max(2000),tags:Tags.optional()}),
 z.object({type:z.literal('relation'),id:Id,version:Revision,members:z.array(z.object({type:z.enum(['node','way','relation']),ref:Id,role:z.string().max(255)})).max(32000),tags:Tags.optional()}),
]);
export type OsmElement=z.infer<typeof OsmElementSchema>;
export const OsmPresetSchema=z.enum(['PATH','PARKING','GATE','BARRIER','SIGNPOST','CLIMBING_BOULDER','CLIMBING_CRAG','CLIMBING_SITE','CLIMBING_ROUTE_BOTTOM','ROCK']);
export type OsmPreset=z.infer<typeof OsmPresetSchema>;
export const OsmFeatureSchema=z.object({featureKey:z.string().min(1).max(300),revision:Revision,preset:OsmPresetSchema,
 coordinates:z.array(Coordinate).min(1).max(1900),metadata:PathSectionMetadataSchema}).strict()
 .refine(f=>f.preset==='PATH'?f.coordinates.length>=2:f.coordinates.length===1,'Use a path line or a single surveyed point');
export type OsmFeature=z.infer<typeof OsmFeatureSchema>;
export const OsmReviewInputSchema=z.object({expectedRevision:Revision,comment:z.string().trim().min(10).max(255),
 publicRelease:z.literal(true),target:z.object({type:z.enum(['node','way']),id:Id}).strict().nullable(),
 junctions:z.array(z.object({vertex:z.number().int().nonnegative().max(1899),nodeId:Id}).strict()).max(128),
 tagChanges:z.record(z.string().min(1).max(255),z.string().max(255).nullable()).refine(v=>Object.keys(v).length<=30,'Review at most 30 tag edits'),
}).strict();
export type OsmReviewInput=z.infer<typeof OsmReviewInputSchema>;
export const OsmReviewSchema=z.object({origin:RetainedOrigin,input:OsmReviewInputSchema,baseline:z.array(OsmElementSchema).max(10000),
 fetchedAt:IsoDateTimeSchema,feature:OsmFeatureSchema,approvalSha256:Sha256Schema,diffXml:z.string().max(4000000),sourceRegistry:z.array(z.object({sourceId:z.string(),edition:z.string(),revision:Revision,permission:z.literal('ALLOWED'),permissionReference:z.string()})).max(128)}).strict();
export const OsmPublishingAccountSchema=z.object({mode:z.literal('SHARED'),osmUserId:z.string().regex(/^[1-9]\d*$/u)}).strict();
export const OsmCandidateSchema=z.object({id:UuidSchema,origin:RetainedOrigin,revision:Revision,feature:OsmFeatureSchema,
 state:z.enum(['NEEDS_EVIDENCE','READY','CHANGES_REQUESTED','APPROVED','PUBLISHING','UNCERTAIN','PUBLISHED']),
 publishedObject:z.object({origin:RetainedOrigin,type:z.enum(['node','way']),id:Id,version:Revision,changesetId:z.string().regex(/^[1-9]\d*$/u)}).strict().optional(),
 issues:z.array(z.string().max(2000)).max(100),review:OsmReviewSchema.optional(),changesetId:z.string().regex(/^[1-9]\d*$/u).optional(),
 attemptId:UuidSchema.optional(),attemptAt:IsoDateTimeSchema.optional(),result:z.string().max(4000000).optional(),approvedBy:UuidSchema.optional(),publishedBy:UuidSchema.optional(),publishingAccount:OsmPublishingAccountSchema.optional(),
 /** The RockDev place or parking this point describes. */subject:z.object({kind:z.enum(['PLACE','PARKING','TRAIL']),id:UuidSchema}).strict().optional(),
}).strict().refine(v=>(!v.review||v.review.origin===v.origin)&&(!v.publishedObject||v.publishedObject.origin===v.origin),'The review and linked object must belong to the contribution’s OSM server.');
export type OsmCandidate=z.infer<typeof OsmCandidateSchema>;
export function osmFeatureTags(feature:OsmFeature):Record<string,string>{
 const a=feature.metadata.attributes,tags:Record<string,string>={};
 if(feature.preset==='PATH'){
  if(a.highway)tags.highway=a.highway;
  if(a.surface)tags.surface=a.surface;if(a.widthMetres)tags.width=String(a.widthMetres);
  if(a.trailVisibility)tags.trail_visibility=a.trailVisibility;if(a.sacScale)tags.sac_scale=a.sacScale;
  if(a.access)tags.access=a.access;if(a.foot)tags.foot=a.foot;if(a.steps)tags.step_count=String(a.steps);
 }else Object.assign(tags,({PARKING:{amenity:'parking'},GATE:{barrier:'gate'},BARRIER:{barrier:'block'},SIGNPOST:{tourism:'information',information:'guidepost'},
  CLIMBING_BOULDER:{natural:'stone',sport:'climbing',climbing:'boulder'},CLIMBING_CRAG:{sport:'climbing',climbing:'crag'},CLIMBING_SITE:{sport:'climbing',climbing:'site'},CLIMBING_ROUTE_BOTTOM:{sport:'climbing',climbing:'route_bottom'},ROCK:{natural:'stone'}} as Record<string,Record<string,string>>)[feature.preset]);
 if(a.realName)tags.name=a.realName;return tags;
}
const xml=(s:string)=>s.replace(/[&<>"']/gu,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]!));
export const osmXmlEscape=xml;
/** Existing geometry and unrelated tags are preserved on targeted corrections.
 * New physical connections require explicit, reviewed node identities. */
export function buildOsmDiff(feature:OsmFeature,input:OsmReviewInput,baseline:OsmElement[],changeset='0'):string{
 const target=input.target?baseline.find(e=>e.type===input.target!.type&&e.id===input.target!.id):undefined;
 if(input.target&&!target)throw Error('The selected OSM object is unavailable. Refresh the review.');
 if(target&&((feature.preset==='PATH')!==(target.type==='way')))throw Error('Choose an OSM object of the same physical type.');
 const tags={...(target?.tags??{}),...osmFeatureTags(feature)};
 for(const [k,v] of Object.entries(input.tagChanges)){if(v===null)delete tags[k];else tags[k]=v;}
 const tagXml=Object.entries(Tags.parse(tags)).sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>`<tag k="${xml(k)}" v="${xml(v)}"/>`).join('');
 if(target){if(input.junctions.length)throw Error('Existing object corrections preserve topology. Review connections as a separate edit.');
  const element=target.type==='way'?`<way id="${target.id}" version="${target.version}" changeset="${changeset}">${target.nodes.map(ref=>`<nd ref="${ref}"/>`).join('')}${tagXml}</way>`:
   target.type==='node'?`<node id="${target.id}" version="${target.version}" changeset="${changeset}" lat="${target.lat}" lon="${target.lon}">${tagXml}</node>`:'';
  return `<osmChange version="0.6" generator="RockDev"><modify>${element}</modify></osmChange>`;
 }
 if(new Set(input.junctions.map(j=>j.vertex)).size!==input.junctions.length)throw Error('Choose only one junction for each point.');
 if(feature.preset!=='PATH'&&input.junctions.length)throw Error('Select the existing node as the target to add facts to it.');
 let next=-1;const nodes:string[]=[],refs:number[]=[];
 for(let i=0;i<feature.coordinates.length;i++){
  const point=feature.coordinates[i]!,junction=input.junctions.find(j=>j.vertex===i);
  if(junction){const node=baseline.find(e=>e.type==='node'&&e.id===junction.nodeId);if(!node||node.type!=='node')throw Error('The confirmed junction is unavailable.');
   // The review displays the exact resulting endpoint; never equate nearby nodes.
   const distance=Math.hypot(node.lon-point[0],node.lat-point[1]);if(distance>.0005)throw Error('The junction is too far from the selected point.');refs.push(node.id);continue;}
  if(i===feature.coordinates.length-1&&i>1&&point[0]===feature.coordinates[0]![0]&&point[1]===feature.coordinates[0]![1]){refs.push(refs[0]!);continue;}
  const id=next--;refs.push(id);nodes.push(`<node id="${id}" changeset="${changeset}" lat="${point[1]}" lon="${point[0]}">${feature.preset==='PATH'?'':tagXml}</node>`);
 }
 if(input.junctions.some(j=>j.vertex>=feature.coordinates.length))throw Error('The junction refers to a missing point.');
 const way=feature.preset==='PATH'?`<way id="${next}" changeset="${changeset}">${refs.map(ref=>`<nd ref="${ref}"/>`).join('')}${tagXml}</way>`:'';
 return `<osmChange version="0.6" generator="RockDev"><create>${nodes.join('')}${way}</create></osmChange>`;
}
