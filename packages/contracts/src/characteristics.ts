// Compatibility export. Rockexplorer owns the definitions and their behavior.
export * from '@topomare/rockexplorer/climbing/characteristics';
import {z} from 'zod';
import {CharacteristicReadValueSchema as OwnerRead,CharacteristicMutationValueSchema as OwnerMutation,
 type CharacteristicReadValue,type CharacteristicMutationValue} from '@topomare/rockexplorer/climbing/characteristics';
// Keep the owner schemas by identity while bounding declaration expansion in
// the nested historical offline envelopes. Validation still runs in the owner.
export const CharacteristicReadValueSchema:z.ZodType<CharacteristicReadValue,z.ZodTypeDef,unknown>=OwnerRead;
export const CharacteristicMutationValueSchema:z.ZodType<CharacteristicMutationValue,z.ZodTypeDef,unknown>=OwnerMutation;
