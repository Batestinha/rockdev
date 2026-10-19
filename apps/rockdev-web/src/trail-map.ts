import {z} from 'zod';
import {OUTDOOR_DIFFICULTIES,OUTDOOR_NEUTRAL,TrailRecordSchema,pathDifficulty,trailLines,type TrailRecord,type TrailCoordinate} from '@topomare/rockdev-contracts';
import type {ThematicFeature} from './thematic-features.js';
import type {MapHit} from './map-hits.js';
export const TrailMapInfoSchema=TrailRecordSchema.pick({trailId:true,name:true,revision:true,difficulty:true});
export type TrailMapInfo=z.infer<typeof TrailMapInfoSchema>;
export const trailColor=(difficulty:TrailRecord['difficulty'])=>OUTDOOR_DIFFICULTIES.find(d=>`T${d.grade}`===difficulty)?.color??OUTDOOR_NEUTRAL;
export function authoredTrailHit(info:TrailMapInfo,geometry:GeoJSON.Geometry):MapHit{
  return {key:'rockdev-trail:'+info.trailId,kind:'AUTHORED_TRAIL',id:info.trailId,name:info.name??'Unnamed trail',objectType:'Rockdev trail',
    context:'Drawn in Rockdev',geometry,properties:{difficulty:info.difficulty??'Unknown',revision:info.revision}};
}
// Simplify display coordinates only. Stored and editable lines remain exact;
// endpoints and loop closure are retained, with no grid or cell approximation.
export function simplifyTrail(points:TrailCoordinate[],zoom:number):TrailCoordinate[]{
  if(points.length<3)return points;
  const tolerance=360/(512*2**Math.min(22,Math.max(0,zoom))),squared=tolerance*tolerance;
  let work=0;
  const keep=new Set([0,points.length-1]),pending:[[number,number]]|[number,number][]=[[0,points.length-1]];
  while(pending.length){const [start,end]=pending.pop()!,a=points[start]!,b=points[end]!,dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
    let maximum=squared,index=-1;
    for(let i=start+1;i<end;i++){if(++work>points.length*64)return points;const point=points[i]!,t=length?Math.max(0,Math.min(1,((point[0]-a[0])*dx+(point[1]-a[1])*dy)/length)):0;
      const distance=(point[0]-a[0]-t*dx)**2+(point[1]-a[1]-t*dy)**2;
      if(distance>maximum){maximum=distance;index=i;}}
    if(index>=0){keep.add(index);pending.push([start,index],[index,end]);}
  }
  if(points[0]![0]===points.at(-1)![0]&&points[0]![1]===points.at(-1)![1]&&keep.size<4){keep.add(Math.floor((points.length-1)/3));keep.add(Math.floor(2*(points.length-1)/3));}
  return [...keep].sort((a,b)=>a-b).map(i=>points[i]!);
}
export function authoredTrailFeatures(records:readonly TrailRecord[],zoom:number){
  const features:ThematicFeature[]=[];let vertices=0,limited=false;
  for(const record of records){if(record.retiredAt)continue;
   const parts=record.sections?.length?record.sections.flatMap((section,index)=>section.mode==='FREE'&&section.backing!=='OSM'?[{index,coordinates:section.coordinates,difficulty:pathDifficulty([section]).difficulty}]:[]):trailLines(record.geometry).map((coordinates,index)=>({index,coordinates,difficulty:record.difficulty}));
   for(const part of parts){const coordinates=simplifyTrail(part.coordinates,zoom);
    if(vertices+coordinates.length>100_000){limited=true;continue;}vertices+=coordinates.length;
    features.push({key:'rockdev-trail:'+record.trailId+':'+part.index,name:record.name??'Unnamed trail',geometry:{type:'LineString',coordinates},
      authoredTrail:TrailMapInfoSchema.parse({trailId:record.trailId,name:record.name??'Unnamed trail',revision:record.revision,difficulty:part.difficulty}),color:trailColor(part.difficulty),lineWidth:3,opacity:1,highlight:false,stack:32,
      ...(zoom>=15?{label:record.name??'Unnamed trail'}:{})});
   }
  }
  return {features,limited};
}
