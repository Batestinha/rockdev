type Coordinate=[number,number];
type Polygon=Coordinate[][];

/** A scanline interior point, excluding holes; no extra geometry dependency. */
export function outdoorLabelPoint(polygons:Polygon[]):Coordinate|undefined {
  let best:{point:Coordinate;span:number}|undefined;
  for(const rings of polygons){
    const outer=rings[0];if(!outer?.length)continue;
    let south=90,north=-90;
    for(const [,y] of outer){south=Math.min(south,y);north=Math.max(north,y);}
    if(south===north)continue;
    const y=south+(north-south)*0.500123;
    const crossings:number[]=[];
    for(const ring of rings)for(let i=1;i<ring.length;i++){
      const a=ring[i-1]!,b=ring[i]!;
      if((a[1]>y)!==(b[1]>y))crossings.push(a[0]+(y-a[1])*(b[0]-a[0])/(b[1]-a[1]));
    }
    crossings.sort((a,b)=>a-b);
    for(let i=0;i+1<crossings.length;i+=2){const west=crossings[i]!,east=crossings[i+1]!,span=east-west;
      if(span>0&&(!best||span>best.span))best={point:[(west+east)/2,y],span};
    }
  }
  return best?.point;
}
