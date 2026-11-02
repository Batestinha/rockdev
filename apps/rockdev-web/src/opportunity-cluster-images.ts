import type {ExpressionSpecification,Map as MapLibreMap} from 'maplibre-gl';
import {candidateClusterColors} from './presentation-registry.js';
const prefix='rockdev-opportunity-cluster:';
export const clusterImageExpression:ExpressionSpecification=['concat',prefix,['to-string',['get','point_count']],':',
  ['case',['>',['coalesce',['get','selectedCount'],0],0],'1','0']];
export const clusterCountLabel=(count:number)=>count<1000?String(count):count<10000?(Math.round(count/100)/10)+'k':Math.round(count/1000)+'k';
export function clusterImage(count:number,selected:boolean){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=132;
  const context=canvas.getContext('2d',{willReadFrequently:true})!;context.scale(2,2);
  const radius=count>=100?27:count>=25?21:16;
  context.beginPath();context.arc(33,33,radius,0,Math.PI*2);
  context.fillStyle=candidateClusterColors[count>=100?2:count>=25?1:0];context.fill();
  context.strokeStyle=selected?'#102a43':'#ffffff';context.lineWidth=selected?4:2;context.stroke();
  context.font='14px sans-serif';context.textAlign='center';context.textBaseline='middle';context.fillStyle='#102a43';
  context.fillText(clusterCountLabel(count),33,33.5);
  return context.getImageData(0,0,132,132);
}
/** A circle and its count form one sprite, so zoom/fade updates cannot leave
 * independent labels over another circle. Digits use the local canvas font. */
export function installOpportunityClusterImages(map:MapLibreMap){
  const owned=new Set<string>();
  const missing=({id}:{id:string})=>{
    if(!id.startsWith(prefix)||map.hasImage(id))return;
    const match=/^(\d{1,9}):([01])$/u.exec(id.slice(prefix.length));if(!match||Number(match[1])<2)return;
    map.addImage(id,clusterImage(Number(match[1]),match[2]==='1'),{pixelRatio:2});owned.add(id);
  };
  const prune=()=>{
    if(owned.size<=512||!map.getSource('rockdev-detector-candidates'))return;
    const used=new Set(map.querySourceFeatures('rockdev-detector-candidates').filter(f=>f.properties.point_count)
      .map(f=>prefix+f.properties.point_count+':'+(Number(f.properties.selectedCount)>0?'1':'0')));
    for(const id of owned){if(owned.size<=256)break;if(!used.has(id)){if(map.hasImage(id))map.removeImage(id);owned.delete(id);}}
  };
  map.on('styleimagemissing',missing);map.on('idle',prune);
  return()=>{map.off('styleimagemissing',missing);map.off('idle',prune);};
}
