export type RouteLine = {lineId:string;stableCode:string;start?:readonly [number,number]|undefined};
export type Rgb = readonly [number,number,number];
export const ROUTE_PALETTE:readonly Rgb[]=[
  [34,4,255],[187,0,0],[255,0,227],[250,181,0],
];

export function activeRouteNumbers<T extends RouteLine>(lines:readonly T[],activeIds:readonly string[]):Array<{line:T;number:number}>{
  const active=new Set(activeIds);
  return lines.filter(line=>active.has(line.lineId))
    .sort((a,b)=>(a.start?.[0]??Infinity)-(b.start?.[0]??Infinity)||
      a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true})||a.lineId.localeCompare(b.lineId))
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

export const DEFAULT_ROUTE_COLOR:Rgb=[255,0,227];
/** Retained canonical strokes used reserved red; display them in the default pink.
 * Contributor-selected RGB and alpha never depend on the photograph. */
export function routeInkColor(red:number,green:number,blue:number):Rgb {
  return red>245&&green>=40&&green<=65&&blue>=65&&blue<=90
    ?DEFAULT_ROUTE_COLOR:[red,green,blue];
}

/** Composite retained layers in their native stacking order. */
export function blendRouteInk(ink:Uint8Array,pixel:number,color:Rgb,alpha:number):void {
  if(!alpha)return;
  const offset=pixel*4,a=alpha/255,b=ink[offset+3]!/255,out=a+b*(1-a);
  for(let c=0;c<3;c++)ink[offset+c]=Math.round((color[c]!*a+ink[offset+c]!*b*(1-a))/out);
  ink[offset+3]=Math.round(out*255);
}

export function routeBottomAnchor(mask:Uint8Array,width:number,height:number):[number,number]|undefined{
  for(let y=height-1;y>=0;y--){
    let sum=0,count=0;
    for(let x=0;x<width;x++)if(mask[y*width+x]!>0){sum+=x;count++;}
    if(count){const average=sum/count;let chosen=-1,best=Infinity;
      for(let x=0;x<width;x++)if(mask[y*width+x]!>0&&Math.abs(x-average)<best){chosen=x;best=Math.abs(x-average);}
      return [chosen,y];}
  }
  return undefined;
}

export function paintRoute(output:Uint8Array,mask:Uint8Array,width:number,height:number,color:Rgb|Uint8Array):void{
  const perPixel=color instanceof Uint8Array;
  const outline:Rgb=luminance(perPixel?DEFAULT_ROUTE_COLOR:color)>0.45?[0,0,0]:[255,255,255];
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
  for(let pixel=0;pixel<mask.length;pixel++)if(mask[pixel]!>0)blend(pixel,perPixel?[color[pixel*4]!,color[pixel*4+1]!,color[pixel*4+2]!]:color,mask[pixel]!);
}

/** `text` is a guide's printed label ("2'") drawn instead of the number. */
export type RouteLabel={number:number;text?:string|undefined;anchor:[number,number];color:Rgb;ink?:readonly (readonly [number,number])[]};
const labelText=(label:RouteLabel)=>{
  if(label.text===undefined)return String(label.number);
  if(!/^[0-9]{1,4}'{0,2}$/u.test(label.text))throw new Error('Invalid printed label');
  return label.text;
};
/** A bounded sample of real ink; never retain another full-resolution mask per route. */
export function sampleRouteInk(mask:Uint8Array,width:number,height:number):Array<[number,number]>{
  const samples:Array<[number,number]>=[];let stride=1,seen=0;
  for(let y=height-1;y>=0;y--){let sum=0,count=0;
    for(let x=0;x<width;x++)if(mask[y*width+x]!>0){sum+=x;count++;}
    if(!count)continue;
    if(seen++%stride===0){const average=sum/count;let nearest=-1,distance=Infinity;
      for(let x=0;x<width;x++)if(mask[y*width+x]!>0&&Math.abs(x-average)<distance){nearest=x;distance=Math.abs(x-average);}
      samples.push([nearest,y]);
      if(samples.length>=512){for(let i=samples.length-1;i>=0;i--)if(i%2)samples.splice(i,1);stride*=2;}
    }
  }
  return samples;
}
type Box=readonly [number,number,number,number];
export function placeRouteLabels(labels:readonly RouteLabel[],width:number,height:number){
  const size=Math.max(28,Math.round(Math.min(width,height)*0.1))/3,placed:Box[]=[];
  const gap=(box:Box,ink:readonly (readonly [number,number])[])=>ink.reduce((best,[x,y])=>Math.min(best,
    Math.hypot(Math.max(box[0]-x,0,x-box[2]),Math.max(box[1]-y,0,y-box[3]))),Infinity);
  return labels.map(label=>{
    if(!Number.isSafeInteger(label.number)||label.number<1)throw new Error('Invalid route number');
    const value=labelText(label),boxWidth=size*(value.length*0.72+0.12),boxHeight=size*1.12;
    const own=label.ink?.length?label.ink:[label.anchor];
    // Nearby routes dominate placement. Bound dense topos independently of image size.
    const other=labels.filter(peer=>peer!==label).map(peer=>({peer,distance:gap([label.anchor[0],label.anchor[1],label.anchor[0],label.anchor[1]],peer.ink??[peer.anchor])}))
      .sort((a,b)=>a.distance-b.distance).slice(0,16).flatMap(({peer})=>{const ink=peer.ink?.length?peer.ink:[peer.anchor];return [peer.anchor,...ink.filter((_,i)=>i%Math.max(1,Math.ceil(ink.length/32))===0)];});
    const candidates=[label.anchor,...own.filter((_,i)=>i%Math.max(1,Math.ceil(own.length/24))===0)];
    let best:{x:number;y:number;box:Box;score:number}|undefined;
    for(const [ax,ay] of candidates)for(const distance of [0.2,0.5,1]){
      const offset=size*distance;
      for(const [cx,cy] of [[ax+offset,ay],[ax-boxWidth-offset,ay],[ax-boxWidth/2,ay-offset],[ax-boxWidth/2,ay+boxHeight+offset]]){
        const x=Math.max(2,Math.min(width-boxWidth-2,cx!)),y=Math.max(boxHeight+2,Math.min(height-2,cy!));
        const box:Box=[x,y-boxHeight,x+boxWidth,y],ownGap=gap(box,own),otherGap=gap(box,other);
        const collisions=placed.filter(([l,t,r,b])=>x<=r+3&&x+boxWidth>=l-3&&y>=t-3&&y-boxHeight<=b+3).length;
        const inkHits=ownGap<size*0.12||otherGap<size*0.12;
        const wrongLine=otherGap<ownGap+size*0.12;
        const score=collisions*1e12+Number(inkHits)*1e9+Number(wrongLine)*1e6+
          Math.hypot(ax-label.anchor[0],ay-label.anchor[1])*10+ownGap+distance;
        if(!best||score<best.score)best={x,y,box,score};
      }
    }
    placed.push(best!.box);return {...label,x:best!.x,y:best!.y,size,box:best!.box};
  });
}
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
  "'":'M22 4 L14 32',
};
export function routeLabelsSvg(labels:readonly RouteLabel[],width:number,height:number):Buffer{
  // Keep the label in photo coordinates so every preview displays the same
  // placement. Presentation v2 uses one third of the previous dimensions.
  const text=placeRouteLabels(labels,width,height).map(label=>{
    const {x,y,size}=label,value=labelText(label);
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
