import {z} from "zod";

// Keep omission distinct from false so older clients' echoed queries stay unchanged.
export const RockdevIncludeBustedQuerySchema=z.union([
  z.boolean(),z.enum(["true","false"]).transform(value=>value==="true"),
]).optional();

export function shouldIncludeBusted(includeBusted:boolean|undefined,stage?:string|null):boolean{
  return includeBusted===true||stage==="BUSTED";
}
