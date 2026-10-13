import {z} from "zod";
export const ROCKDEV_LINE_COLORS=["#2204ff","#bb0000","#ff00e3","#fab500"] as const;
export const RockdevLineColorSchema=z.enum(ROCKDEV_LINE_COLORS);
export type RockdevLineColor=z.infer<typeof RockdevLineColorSchema>;
export const ROCKDEV_DEFAULT_LINE_COLOR:RockdevLineColor="#ff00e3";
