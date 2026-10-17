import {z} from 'zod';
/** Unknown names are absent facts, never generated place names. */
export const OptionalPathNameSchema=z.string().trim().max(240).nullable().optional().transform(value=>value||null);
export const PatchPathNameSchema=z.string().trim().max(240).nullable().transform(value=>value||null).optional();
export function pathDisplayName(name:string|null|undefined,kind:'trail'|'approach',id?:string):string{
  return name||`${kind==='trail'?'Unnamed trail':'Unnamed approach'}${id?' · '+id.slice(0,8):''}`;
}
