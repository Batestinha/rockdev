import {z} from 'zod';
import {ClimbingRecordSchema as OwnerRecord,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
/** The same owner validator, with a named output type so nested offline
 * envelopes do not duplicate its full Zod implementation in declarations. */
export const ClimbingRecordSchema:z.ZodType<ClimbingRecord,z.ZodTypeDef,unknown>=OwnerRecord;
