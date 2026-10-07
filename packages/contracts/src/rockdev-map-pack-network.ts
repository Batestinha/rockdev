import {z} from 'zod';
import {ApproachNetworkBindingSchema,ApproachNetworkManifestSchema} from './approach-network.js';
import {UuidSchema} from './common.js';
export const NationalPackApproachNetworkSchema=z.object({binding:ApproachNetworkBindingSchema,
  manifest:ApproachNetworkManifestSchema,role:z.enum(['CURRENT','RETAINED']),
  shardIds:z.array(z.string().min(1).max(240)).max(256),
}).strict().superRefine((n,ctx)=>{
  if(n.binding.releaseId!==n.manifest.releaseId||new Set(n.shardIds).size!==n.shardIds.length||
    n.shardIds.some(id=>!n.manifest.shards.some(s=>s.shardId===id)))
    ctx.addIssue({code:'custom',message:'Pack network coverage must bind unique shards of its immutable release'});
});
export type NationalPackApproachNetwork=z.infer<typeof NationalPackApproachNetworkSchema>;
export const NationalPackSavedSectorContextSchema=z.object({workspaceContract:z.union([
  z.literal('topomare.rockdev.offline.v13'),z.literal('topomare.rockdev.offline.v14')]),
  sectorIds:z.array(UuidSchema).max(128)}).strict().refine(s=>new Set(s.sectorIds).size===s.sectorIds.length,'Saved sectors must be unique');
// Authored field data and owner contexts live in the encrypted account-bound
// workspace. Portable map archives contain OSM network files and Sector refs.
