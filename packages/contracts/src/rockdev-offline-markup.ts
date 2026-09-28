import {z} from "zod";
import {Sha256Schema} from "./common.js";

export const ROCKDEV_OFFLINE_MARKUP_CONTRACT="topomare.rockdev.offline-markup.v1" as const;
export const ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS=20_000_000;
export const ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS=200_000;
export const RockdevOfflineMarkupPointV1Schema=z.object({
  x:z.number().finite().min(0).max(1),y:z.number().finite().min(0).max(1),
}).strict();
export const RockdevOfflineMarkupStrokeV1Schema=z.object({
  colour:z.enum(["RED","BLUE","GREEN","YELLOW"]),
  widthFraction:z.number().finite().min(0.001).max(0.05),
  points:z.array(RockdevOfflineMarkupPointV1Schema).min(1).max(1024),
}).strict();

/** Image coordinates are fractions of the decoded, oriented image, independent
 * of the editor's display size. The file identity remains bound to the photo. */
export const RockdevOfflineMarkupV1Schema=z.object({
  schemaVersion:z.literal(1),contract:z.literal(ROCKDEV_OFFLINE_MARKUP_CONTRACT),
  image:z.object({sha256:Sha256Schema,width:z.number().int().min(1).max(20_000),
    height:z.number().int().min(1).max(20_000)}).strict(),
  strokes:z.array(RockdevOfflineMarkupStrokeV1Schema).min(1).max(8),
}).strict().superRefine((markup,context)=>{
  if(markup.image.width*markup.image.height>ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS)
    context.addIssue({code:"custom",path:["image"],message:"Drawings require a photo of at most 20 megapixels"});
  if(markup.strokes.reduce((sum,stroke)=>sum+stroke.points.length,0)>1024)
    context.addIssue({code:"custom",path:["strokes"],message:"A markup may contain at most 1024 points"});
  if(offlineMarkupDabCount(markup)>ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS)
    context.addIssue({code:"custom",path:["strokes"],message:"Markup exceeds the native replay point budget. Undo a stroke to shorten the drawing."});
});
export type RockdevOfflineMarkupV1=z.infer<typeof RockdevOfflineMarkupV1Schema>;
export type RockdevOfflineMarkupStrokeV1=z.infer<typeof RockdevOfflineMarkupStrokeV1Schema>;

/** Match the brush spacing used by the native encoder before retaining work. */
function offlineMarkupDabCount(markup:{image:{width:number;height:number};strokes:RockdevOfflineMarkupStrokeV1[]}):number{
  let count=0;
  for(const stroke of markup.strokes){
    const diameter=Math.max(3,Math.min(256,Math.round(stroke.widthFraction*Math.min(markup.image.width,markup.image.height))));
    let previous:{x:number;y:number}|undefined;
    for(const point of stroke.points){
      const next={x:Math.round(point.x*(markup.image.width-1)),y:Math.round(point.y*(markup.image.height-1))};
      count+=previous?Math.ceil(Math.hypot(next.x-previous.x,next.y-previous.y)/Math.max(1,diameter/3)):1;
      if(count>ROCKDEV_OFFLINE_MARKUP_MAXIMUM_DABS)return count;
      previous=next;
    }
  }
  return count;
}

export const ROCKDEV_MARKUP_COLOURS={RED:"#e53935",BLUE:"#1565c0",GREEN:"#2e7d32",YELLOW:"#fdd835"} as const;
