import type {ApproachCoordinate} from '@topomare/rockdev-contracts';

export function approachPreviewLines(features:readonly GeoJSON.Feature[]){
  return features.flatMap(feature=>feature.geometry.type==='LineString'?[{
    points:feature.geometry.coordinates.map(point=>[point[0]!,point[1]!] as ApproachCoordinate),
    mode:feature.properties?.mode,kind:feature.properties?.kind,source:feature.properties?.source,
  }]:[]);
}

/** Sample terrain sparsely; keep every horizontal vertex in the preview. Unsampled heights interpolate
 * between samples for this temporary screen overlay, never changing stored route geometry. */
export function approachPreviewHeights(lines:readonly {points:readonly ApproachCoordinate[]}[],sample:(point:ApproachCoordinate)=>number|undefined,maximum=512){
  if(!Number.isInteger(maximum)||maximum<2||maximum>512)throw Error('Invalid preview height budget');
  const points=lines.flatMap(line=>line.points),heights=new Map<string,number|undefined>(),samples:{index:number;height:number|undefined}[]=[];
  const count=Math.min(maximum,points.length);
  for(let i=0;i<count;i++){
    const index=count===1?0:Math.floor(i*(points.length-1)/(count-1)),point=points[index]!,key=point.join(',');
    if(!heights.has(key)){const height=sample(point);heights.set(key,typeof height==='number'&&Number.isFinite(height)?height:undefined);}
    samples.push({index,height:heights.get(key)});
  }
  let left=0;
  points.forEach((point,index)=>{
    while(left+1<samples.length&&samples[left+1]!.index<index)left++;
    const a=samples[left],b=samples[Math.min(left+1,samples.length-1)];if(!a||!b)return;
    const fraction=a.index===b.index?0:(index-a.index)/(b.index-a.index);
    const height=a.height===undefined?b.height:b.height===undefined?a.height:a.height+fraction*(b.height-a.height);
    if(!heights.has(point.join(',')))heights.set(point.join(','),height);
  });
  return heights;
}
