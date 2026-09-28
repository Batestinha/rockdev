export type RouteLine = {lineId:string;stableCode:string};
export type Rgb = readonly [number,number,number];
export const ROUTE_PALETTE:readonly Rgb[]=[
  [255,255,255],[0,0,0],[255,230,0],[0,255,255],[255,0,255],
];

export function activeRouteNumbers<T extends RouteLine>(lines:readonly T[],activeIds:readonly string[]):Array<{line:T;number:number}>{
  const active=new Set(activeIds);
  return lines.filter(line=>active.has(line.lineId))
    .sort((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}))
    .map((line,index)=>({line,number:index+1}));
}

function channel(value:number):number{
  const normalized=value/255;
  return normalized<=0.04045?normalized/12.92:((normalized+0.055)/1.055)**2.4;
}
function luminance([red,green,blue]:Rgb):number{
  return 0.2126*channel(red)+0.7152*channel(green)+0.0722*channel(blue);
}
export function contrastRatio(left:Rgb,right:Rgb):number{
  const a=luminance(left),b=luminance(right);
  return (Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
}

function backgroundSamples(photo:Uint8Array,mask:Uint8Array|undefined,pixelCount:number):Rgb[]{
  const samples:Rgb[]=[];
  const stride=mask?1:Math.max(1,Math.floor(pixelCount/3000));
  for(let pixel=0;pixel<pixelCount;pixel+=stride){
    if(mask&&mask[pixel]===0)continue;
    const offset=pixel*4;
    samples.push([photo[offset]!,photo[offset+1]!,photo[offset+2]!]);
    if(samples.length>=3000)break;
  }
  return samples;
}

function colorScore(samples:readonly Rgb[],color:Rgb):number{
  const ratios:number[]=[];
  for(const sample of samples)ratios.push(contrastRatio(color,sample));
  if(!ratios.length)return 0;
  ratios.sort((a,b)=>a-b);
  const low=ratios[Math.floor((ratios.length-1)*0.1)]!;
  const median=ratios[Math.floor((ratios.length-1)*0.5)]!;
  return low*0.8+median*0.2;
}

/** Reuse the photo color when it clears the route's local contrast threshold. */
export function chooseRouteColor(photo:Uint8Array,mask:Uint8Array|undefined,width:number,height:number,
  preferred?:Rgb):Rgb{
  const pixelCount=width*height;
  const samples=backgroundSamples(photo,mask,pixelCount);
  if(preferred&&colorScore(samples,preferred)>=3)return preferred;
  let best=ROUTE_PALETTE[0]!,bestScore=-1;
  for(const color of ROUTE_PALETTE){
    const score=colorScore(samples,color);
    if(score>bestScore){best=color;bestScore=score;}
  }
  return best;
}

export function routeBottomAnchor(mask:Uint8Array,width:number,height:number):[number,number]|undefined{
  for(let y=height-1;y>=0;y--){
    let sum=0,count=0;
    for(let x=0;x<width;x++)if(mask[y*width+x]!>0){sum+=x;count++;}
    if(count)return [Math.round(sum/count),y];
  }
  return undefined;
}

export function paintRoute(output:Uint8Array,mask:Uint8Array,width:number,height:number,color:Rgb):void{
  const outline:Rgb=luminance(color)>0.45?[0,0,0]:[255,255,255];
  const blend=(pixel:number,rgb:Rgb,alpha:number)=>{
    const offset=pixel*4,weight=alpha/255;
    for(let channel=0;channel<3;channel++)output[offset+channel]=Math.round(
      output[offset+channel]!*(1-weight)+rgb[channel]!*weight);
    output[offset+3]=255;
  };
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const pixel=y*width+x;if(mask[pixel]===0)continue;
    for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++){
      const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=width||ny>=height||dx*dx+dy*dy>4)continue;
      if(mask[ny*width+nx]===0)blend(ny*width+nx,outline,215);
    }
  }
  for(let pixel=0;pixel<mask.length;pixel++)if(mask[pixel]!>0)blend(pixel,color,mask[pixel]!);
}

export type RouteLabel={number:number;anchor:[number,number];color:Rgb};
// Stroke numerals make verified previews independent of runtime font packages.
// Coordinates use a 60 by 100 em and leave a 12 unit gap between digits.
const NUMERAL_PATHS:Readonly<Record<string,string>>={
  '0':'M30 6 C14 6 7 19 7 50 C7 81 14 94 30 94 C46 94 53 81 53 50 C53 19 46 6 30 6 Z',
  '1':'M13 24 L30 6 L30 94 M12 94 H49',
  '2':'M7 27 C7 0 53 0 53 27 C53 45 39 52 26 64 L7 83 V94 H53',
  '3':'M8 15 C22 0 53 3 53 26 C53 41 42 49 27 49 M27 49 C43 49 54 58 54 73 C54 97 21 103 7 86',
  '4':'M43 94 V6 L6 67 H55',
  '5':'M52 6 H10 L7 47 C25 37 53 43 53 69 C53 95 24 105 7 87',
  '6':'M50 13 C23 -2 7 19 7 58 C7 85 16 94 31 94 C46 94 53 84 53 69 C53 49 24 39 8 57',
  '7':'M6 6 H54 L20 94',
  '8':'M30 6 C2 6 3 43 30 49 C2 55 0 94 30 94 C60 94 58 55 30 49 C57 43 58 6 30 6 Z',
  '9':'M10 87 C37 103 53 81 53 42 C53 15 44 6 29 6 C14 6 7 16 7 31 C7 51 36 61 52 43',
};
export function routeLabelsSvg(labels:readonly RouteLabel[],width:number,height:number):Buffer{
  // The verified composite is also shown as a narrow photo thumbnail. Keep
  // numbers readable there while sizing them from the original photo pixels.
  const size=Math.max(28,Math.round(Math.min(width,height)*0.1));
  const placed:Array<[number,number,number,number]>=[];
  const text=labels.map(label=>{
    if(!Number.isSafeInteger(label.number)||label.number<1)throw new Error('Invalid route number');
    const value=String(label.number),boxWidth=size*(value.length*0.72+0.12),boxHeight=size*1.12;
    const [ax,ay]=label.anchor;
    const candidates:[[number,number],[number,number],[number,number],[number,number]]=[
      [ax+size*0.45,ay],[ax-boxWidth-size*0.45,ay],
      [ax-boxWidth/2,ay-boxHeight-size*0.3],[ax-boxWidth/2,ay+boxHeight+size*0.3],
    ];
    const fits=(x:number,y:number)=>placed.every(([left,top,right,bottom])=>
      x>right+3||x+boxWidth<left-3||y-boxHeight>bottom+3||y<top-3);
    let [x,y]=candidates.find(([cx,cy])=>cx>=2&&cx+boxWidth<=width-2&&cy>=boxHeight+2&&cy<=height-2&&fits(cx,cy))
      ??candidates[0]!;
    x=Math.max(2,Math.min(width-boxWidth-2,x));y=Math.max(boxHeight+2,Math.min(height-2,y));
    placed.push([x,y-boxHeight,x+boxWidth,y]);
    const fill=`rgb(${label.color.join(',')})`;
    const stroke=luminance(label.color)>0.45?'#000':'#fff';
    const digits=[...value].map((digit,index)=>{
      const path=NUMERAL_PATHS[digit]!;
      // Two passes preserve the outline in SVG renderers without paint-order.
      return `<g transform="translate(${index*72+6} 0)"><path d="${path}" stroke="${stroke}" stroke-width="24"/><path d="${path}" stroke="${fill}" stroke-width="12"/></g>`;
    }).join('');
    return `<g transform="translate(${x.toFixed(1)} ${(y-size).toFixed(1)}) scale(${size/100})" fill="none" stroke-linecap="round" stroke-linejoin="round"><title>Problem ${value}</title>${digits}</g>`;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`);
}
