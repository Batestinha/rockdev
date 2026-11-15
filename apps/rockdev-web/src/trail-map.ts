import {OUTDOOR_NEUTRAL} from '@topomare/rockexplorer/map/vocabulary';
import {OUTDOOR_DIFFICULTIES} from '@topomare/rockexplorer/map/vocabulary';
import {simplifyTrail} from '@topomare/rockexplorer/map/simplify-trail';
import {MAP_OBJECT_ZOOMS} from '@topomare/rockexplorer/map/zoom-levels';
export {simplifyTrail} from '@topomare/rockexplorer/map/simplify-trail';
import {z} from 'zod';
import {TrailRecordSchema,pathDifficulty,trailLines,type TrailRecord,type TrailCoordinate} from '@topomare/rockdev-contracts';
import type {ThematicFeature} from './thematic-features.js';
import type {MapHit} from './map-hits.js';
export const TrailMapInfoSchema=TrailRecordSchema.pick({trailId:true,name:true,revision:true,difficulty:true});
export type TrailMapInfo=z.infer<typeof TrailMapInfoSchema>;
export const trailColor=(difficulty:TrailRecord['difficulty'])=>OUTDOOR_DIFFICULTIES.find(d=>`T${d.grade}`===difficulty)?.color??OUTDOOR_NEUTRAL;
export function authoredTrailHit(info:TrailMapInfo,geometry:GeoJSON.Geometry):MapHit{
  return {key:'rockdev-trail:'+info.trailId,kind:'AUTHORED_TRAIL',id:info.trailId,name:info.name??'Unnamed trail',objectType:'Rockdev trail',
    context:'Drawn in Rockdev',geometry,properties:{difficulty:info.difficulty??'Unknown',revision:info.revision}};
}
export function authoredTrailFeatures(records:readonly TrailRecord[],zoom:number){
  const features:ThematicFeature[]=[];let vertices=0,limited=false;
  for(const record of records){if(record.retiredAt)continue;
   const parts=record.sections?.length?record.sections.flatMap((section,index)=>section.mode==='FREE'&&section.backing!=='OSM'?[{index,coordinates:section.coordinates,difficulty:pathDifficulty([section]).difficulty}]:[]):trailLines(record.geometry).map((coordinates,index)=>({index,coordinates,difficulty:record.difficulty}));
   for(const part of parts){const coordinates=simplifyTrail(part.coordinates,zoom);
    if(vertices+coordinates.length>100_000){limited=true;continue;}vertices+=coordinates.length;
    features.push({key:'rockdev-trail:'+record.trailId+':'+part.index,name:record.name??'Unnamed trail',geometry:{type:'LineString',coordinates},
      authoredTrail:TrailMapInfoSchema.parse({trailId:record.trailId,name:record.name??'Unnamed trail',revision:record.revision,difficulty:part.difficulty}),color:trailColor(part.difficulty),lineWidth:3,opacity:1,highlight:false,stack:32,
      ...(zoom>=MAP_OBJECT_ZOOMS.trailNames?{label:record.name??'Unnamed trail'}:{})});
   }
  }
  return {features,limited};
}
