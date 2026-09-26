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
export function routeLabelsSvg(labels:readonly RouteLabel[],width:number,height:number):Buffer{
  // The verified composite is also shown as a narrow photo thumbnail. Keep
  // numbers readable there while sizing them from the original photo pixels.
  const size=Math.max(24,Math.min(64,Math.round(Math.min(width,height)*0.075)));
  const placed:Array<[number,number,number,number]>=[];
  const text=labels.map(label=>{
    const value=String(label.number),boxWidth=size*(value.length*0.67+0.45),boxHeight=size*1.2;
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
    return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" font-family="sans-serif" font-weight="bold" font-size="${size}" fill="${fill}" stroke="${stroke}" stroke-width="${Math.max(4,size*0.2)}" stroke-linejoin="round" paint-order="stroke">${value}</text>`;
  }).join('');
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${text}</svg>`);
}
