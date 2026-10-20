import {z} from 'zod';
import {PathNetworkPageSchema,PathNetworkSectionSchema,PathNetworkEditSchema,PathNetworkOwnerSchema,PathOsmOriginSchema,type PathNetworkSection,type PathNetworkEdit,type ApproachCoordinate} from '@topomare/rockdev-contracts';
import {osmRequest} from './osm-api.js';
export async function listSharedPaths(near?:ApproachCoordinate){
 const q=new URLSearchParams({limit:'100'});if(near)q.set('bbox',[near[0]-.01,near[1]-.01,near[0]+.01,near[1]+.01].join(','));
 return PathNetworkPageSchema.parse(await osmRequest('path-network?'+q));
}
/** One current section with the live trails and approaches using it; replacement children (after a split) are not part of the section. */
export async function loadSharedPathEntry(id:string){
 const {children:_children,owners,...section}=z.object({children:z.array(z.string()).optional(),owners:z.array(PathNetworkOwnerSchema).max(16).optional()}).passthrough()
  .parse(await osmRequest('path-network/'+id));
 return {section:PathNetworkSectionSchema.parse(section),owners:owners??[]};
}
export async function loadSharedPath(id:string){return (await loadSharedPathEntry(id)).section;}
export async function editSharedPaths(input:PathNetworkEdit){return z.object({mutationId:z.string().uuid(),sections:z.array(PathNetworkSectionSchema)}).parse(await osmRequest('path-network/edits',PathNetworkEditSchema.parse(input)));}
export async function saveSharedFacts(section:PathNetworkSection){
 return (await editSharedPaths({mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),replacements:[],upserts:[{expectedRevision:section.metadata.revision,
  metadata:{...section.metadata,revision:section.metadata.revision+1},coordinates:section.coordinates,topology:section.topology}]})).sections[0]!;
}
export async function nearbyOsmPaths(near:ApproachCoordinate){const bbox=[near[0]-.003,near[1]-.003,near[0]+.003,near[1]+.003].join(',');
 return z.object({origin:PathOsmOriginSchema,ways:z.array(z.object({id:z.number().int().positive(),tags:z.record(z.string())}))}).parse(await osmRequest('path-network/osm-nearby?bbox='+bbox));}
export async function importOsmPath(origin:z.infer<typeof PathOsmOriginSchema>,wayId:number){return PathNetworkSectionSchema.parse(await osmRequest('path-network/import-osm',{mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),origin,wayId}));}
