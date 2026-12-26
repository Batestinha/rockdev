// Deterministic terrain analysis on an elevation grid. The grid is always the same thing — square pixels in metres on
// the region's own projection, heights in metres — so nothing here knows a country, a projection or a file format.
// These are geometric rules, not trained models: every result says what was measured and what the source's
// resolution could not show.

export interface ElevationGrid{
  width:number;height:number;
  /** Metres, row 0 at the north edge; NaN where there is no data. */
  values:Float32Array;
  resolutionMetres:number;
  /** West, south, east, north in grid metres. */
  bounds:[number,number,number,number];
}
export interface TerrainFeature{
  /** Grid metres. The feature's representative point, always on the feature itself. */
  centre:[number,number];
  /** A closed ring in grid metres following the pixels the feature occupies. */
  outline:[number,number][];
  metrics:{heightMetres:number|null;areaSquareMetres:number;lengthMetres:number;faceSlopeDegrees:number|null;maximumSlopeDegrees:number|null};
  pixels:number;
}
const DEGREES=180/Math.PI;

/** Steepness in degrees from central differences; one-sided at the edge of the data, NaN where the pixel has none. */
export function slopeDegrees(grid:ElevationGrid):Float32Array{
  const {width,height,values,resolutionMetres:size}=grid,out=new Float32Array(width*height).fill(Number.NaN);
  const at=(x:number,y:number)=>x<0||y<0||x>=width||y>=height?Number.NaN:values[y*width+x]!;
  const gradient=(low:number,centre:number,high:number)=>!Number.isNaN(low)&&!Number.isNaN(high)?(high-low)/(2*size):!Number.isNaN(high)?(high-centre)/size:!Number.isNaN(low)?(centre-low)/size:0;
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const centre=values[y*width+x]!;
    if(Number.isNaN(centre))continue;
    out[y*width+x]=Math.atan(Math.hypot(gradient(at(x-1,y),centre,at(x+1,y)),gradient(at(x,y+1),centre,at(x,y-1))))*DEGREES;
  }
  return out;
}

/** Groups of touching pixels (sides only, so an outline never pinches through a corner). */
function components(mask:Uint8Array,width:number,height:number):number[][]{
  const seen=new Uint8Array(mask.length),groups:number[][]=[];
  for(let start=0;start<mask.length;start++){
    if(!mask[start]||seen[start])continue;
    const group=[start];seen[start]=1;
    for(let index=0;index<group.length;index++){
      const pixel=group[index]!,x=pixel%width,y=(pixel-x)/width;
      for(const next of [x>0?pixel-1:-1,x<width-1?pixel+1:-1,y>0?pixel-width:-1,y<height-1?pixel+width:-1])
        if(next>=0&&mask[next]&&!seen[next]){seen[next]=1;group.push(next);}
    }
    groups.push(group);
  }
  return groups;
}
/** The outer boundary of a group of pixels, as a ring of pixel corners. */
function trace(group:readonly number[],width:number):[number,number][]{
  const inside=new Set(group),edges=new Map<number,number[]>(),stride=width+1;
  const add=(fromX:number,fromY:number,toX:number,toY:number)=>{const from=fromY*stride+fromX,list=edges.get(from);if(list)list.push(toY*stride+toX);else edges.set(from,[toY*stride+toX]);};
  for(const pixel of group){
    const x=pixel%width,y=(pixel-x)/width;
    // Clockwise around each pixel (rows grow southwards), keeping only sides that face outside.
    if(!inside.has(pixel-width))add(x,y,x+1,y);
    if(x===width-1||!inside.has(pixel+1))add(x+1,y,x+1,y+1);
    if(!inside.has(pixel+width))add(x+1,y+1,x,y+1);
    if(x===0||!inside.has(pixel-1))add(x,y+1,x,y);
  }
  let best:[number,number][]=[],bestArea=0;
  for(const [start,list] of edges){
    while(list.length){
      const ring:[number,number][]=[];let from=start,previous=-1,guard=0;
      for(;;){
        const next=edges.get(from);
        if(!next?.length||guard++>4_000_000)break;
        // Where two boundaries meet at a corner, keep to the same pixel: take the sharpest turn available.
        let pick=0;
        if(next.length>1&&previous>=0){
          const dx=(from%stride)-(previous%stride),dy=Math.floor(from/stride)-Math.floor(previous/stride);
          let bestTurn=-Infinity;
          next.forEach((to,index)=>{const ex=(to%stride)-(from%stride),ey=Math.floor(to/stride)-Math.floor(from/stride),turn=dx*ey-dy*ex;if(turn>bestTurn){bestTurn=turn;pick=index;}});
        }
        const to=next.splice(pick,1)[0]!;
        ring.push([from%stride,Math.floor(from/stride)]);previous=from;from=to;
        if(from===start)break;
      }
      if(ring.length<4)continue;
      let area=0;
      for(let index=0;index<ring.length;index++){const a=ring[index]!,b=ring[(index+1)%ring.length]!;area+=a[0]*b[1]-b[0]*a[1];}
      if(Math.abs(area)>bestArea){bestArea=Math.abs(area);best=ring;}
    }
  }
  // Corners in the middle of a straight side say nothing.
  const kept=best.filter((point,index)=>{const before=best[(index+best.length-1)%best.length]!,after=best[(index+1)%best.length]!;return (point[0]-before[0])*(after[1]-point[1])!==(point[1]-before[1])*(after[0]-point[0]);});
  if(kept.length)kept.push(kept[0]!);
  return kept;
}
function describe(grid:ElevationGrid,group:readonly number[]){
  const {width,resolutionMetres:size,bounds}=grid;
  let sumX=0,sumY=0;
  for(const pixel of group){sumX+=pixel%width;sumY+=Math.floor(pixel/width);}
  const meanX=sumX/group.length,meanY=sumY/group.length;
  let xx=0,yy=0,xy=0,nearest=group[0]!,nearestDistance=Infinity;
  for(const pixel of group){
    const dx=pixel%width-meanX,dy=Math.floor(pixel/width)-meanY,distance=dx*dx+dy*dy;
    xx+=dx*dx;yy+=dy*dy;xy+=dx*dy;
    if(distance<nearestDistance){nearestDistance=distance;nearest=pixel;}
  }
  // Length along the direction the pixels spread most.
  const angle=0.5*Math.atan2(2*xy,xx-yy),cos=Math.cos(angle),sin=Math.sin(angle);
  let low=Infinity,high=-Infinity;
  for(const pixel of group){const along=(pixel%width-meanX)*cos+(Math.floor(pixel/width)-meanY)*sin;low=Math.min(low,along);high=Math.max(high,along);}
  const toGrid=([x,y]:[number,number]):[number,number]=>[bounds[0]+x*size,bounds[3]-y*size];
  return {centre:toGrid([nearest%width+0.5,Math.floor(nearest/width)+0.5]),outline:trace(group,width).map(toGrid),lengthMetres:(high-low+1)*size,areaSquareMetres:group.length*size*size};
}
const percentile=(values:number[],share:number)=>{const sorted=values.sort((a,b)=>a-b);return sorted[Math.min(sorted.length-1,Math.floor(sorted.length*share))]!;};

export interface EscarpmentSettings{minimumHeightMetres:number;minimumSlopeDegrees:number;minimumLengthMetres:number}
export const ESCARPMENT_DEFAULTS:EscarpmentSettings={minimumHeightMetres:6,minimumSlopeDegrees:45,minimumLengthMetres:10};
/**
 * The steepness that marks a face at this pixel size. A wall of the minimum height shows as a gentler slope the
 * coarser the pixels are, so the threshold follows the resolution — never below 30°, where ordinary hillsides begin.
 */
export const faceThreshold=(settings:EscarpmentSettings,resolutionMetres:number)=>
  Math.max(30,Math.min(settings.minimumSlopeDegrees,Math.atan(settings.minimumHeightMetres/(2*resolutionMetres))*DEGREES));
/** Escarpments and steep faces: connected steep ground whose drop across the face reaches the minimum height. */
export function escarpments(grid:ElevationGrid,settings:EscarpmentSettings=ESCARPMENT_DEFAULTS):TerrainFeature[]{
  const {width,height,values,resolutionMetres:size}=grid,slope=slopeDegrees(grid),threshold=faceThreshold(settings,size),mask=new Uint8Array(width*height);
  for(let index=0;index<mask.length;index++)mask[index]=slope[index]!>=threshold?1:0;
  const found:TerrainFeature[]=[];
  for(const group of components(mask,width,height)){
    const shape=describe(grid,group);
    if(shape.lengthMetres<Math.max(settings.minimumLengthMetres,2*size))continue;
    // The drop across the face: around each of its pixels, as far as the face is wide.
    const reach=Math.min(8,Math.ceil(group.length/Math.max(1,shape.lengthMetres/size)/2)+1),drops:number[]=[];
    let slopeSum=0,steepest=0;
    for(const pixel of group){
      const x=pixel%width,y=(pixel-x)/width;let low=Infinity,high=-Infinity;
      for(let dy=-reach;dy<=reach;dy++)for(let dx=-reach;dx<=reach;dx++){
        const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=width||ny>=height)continue;
        const value=values[ny*width+nx]!;if(Number.isNaN(value))continue;
        low=Math.min(low,value);high=Math.max(high,value);
      }
      drops.push(high-low);slopeSum+=slope[pixel]!;steepest=Math.max(steepest,slope[pixel]!);
    }
    const drop=percentile(drops,0.9);
    if(drop<settings.minimumHeightMetres)continue;
    found.push({centre:shape.centre,outline:shape.outline,pixels:group.length,metrics:{heightMetres:Math.round(drop*10)/10,areaSquareMetres:shape.areaSquareMetres,
      lengthMetres:Math.round(shape.lengthMetres*10)/10,faceSlopeDegrees:Math.round(slopeSum/group.length*10)/10,maximumSlopeDegrees:Math.round(steepest*10)/10}});
  }
  return found;
}

/** A minimum or maximum over a round window, ignoring pixels without data. Round, so that a broad knoll leaves no slivers at its rim. */
function windowed(values:Float32Array,width:number,height:number,radius:number,pick:(a:number,b:number)=>number):Float32Array{
  const offsets:[number,number][]=[];
  for(let dy=-radius;dy<=radius;dy++)for(let dx=-radius;dx<=radius;dx++)if(dx*dx+dy*dy<=radius*radius)offsets.push([dx,dy]);
  const out=new Float32Array(values.length).fill(Number.NaN);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    let best=Number.NaN;
    for(const [dx,dy] of offsets){
      const nx=x+dx,ny=y+dy;if(nx<0||ny<0||nx>=width||ny>=height)continue;
      const value=values[ny*width+nx]!;if(Number.isNaN(value))continue;
      best=Number.isNaN(best)?value:pick(best,value);
    }
    out[y*width+x]=best;
  }
  return out;
}
/**
 * Grow a lowered surface back up under the real one until it meets it (reconstruction by dilation). Whatever the
 * window fitted into anywhere is restored whole, rim and all; only what it fitted into nowhere stays removed.
 */
function rebuilt(marker:Float32Array,mask:Float32Array,width:number,height:number):Float32Array{
  const out=Float32Array.from(marker);
  for(let round=0;round<64;round++){
    let changed=false;
    const visit=(index:number,neighbours:number[])=>{
      const limit=mask[index]!;if(Number.isNaN(limit))return;
      let best=out[index]!;
      for(const neighbour of neighbours){const value=out[neighbour]!;if(value>best)best=value;}
      if(best>limit)best=limit;
      if(best>out[index]!+1e-4){out[index]=best;changed=true;}
    };
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const index=y*width+x,near:number[]=[];
      if(x>0)near.push(index-1);
      if(y>0){near.push(index-width);if(x>0)near.push(index-width-1);if(x<width-1)near.push(index-width+1);}
      visit(index,near);
    }
    for(let y=height-1;y>=0;y--)for(let x=width-1;x>=0;x--){
      const index=y*width+x,near:number[]=[];
      if(x<width-1)near.push(index+1);
      if(y<height-1){near.push(index+width);if(x>0)near.push(index+width-1);if(x<width-1)near.push(index+width+1);}
      visit(index,near);
    }
    if(!changed)break;
  }
  return out;
}
export interface ProminenceSettings{minimumHeightMetres:number;maximumHeightMetres:number;maximumAreaSquareMetres:number;maximumWidthMetres:number}
export const PROMINENCE_DEFAULTS:ProminenceSettings={minimumHeightMetres:1.5,maximumHeightMetres:12,maximumAreaSquareMetres:625,maximumWidthMetres:16};
/**
 * Isolated rises: what stands above the surface that remains when everything narrower than the widest boulder is
 * removed (a morphological opening by reconstruction). A slope, a terrace edge, a knoll or a cliff top is not narrow
 * and leaves nothing. The height reported is above the highest ground that touches the rise — on a slope, its uphill
 * side — so it is never more than what stands there.
 */
export function prominences(grid:ElevationGrid,settings:ProminenceSettings=PROMINENCE_DEFAULTS):TerrainFeature[]{
  const {width,height,values,resolutionMetres:size}=grid,radius=Math.max(1,Math.ceil(settings.maximumWidthMetres/2/size));
  const opened=rebuilt(windowed(windowed(values,width,height,radius,Math.min),width,height,radius,Math.max),values,width,height),mask=new Uint8Array(width*height),rise=new Float32Array(width*height);
  for(let index=0;index<mask.length;index++){rise[index]=values[index]!-opened[index]!;mask[index]=rise[index]!>=settings.minimumHeightMetres?1:0;}
  const found:TerrainFeature[]=[];
  for(const group of components(mask,width,height)){
    // Something cut by the edge of the window is seen whole from the neighbouring cell.
    if(group.some(pixel=>{const x=pixel%width,y=(pixel-x)/width;return x===0||y===0||x===width-1||y===height-1||Number.isNaN(values[pixel-1]!)||Number.isNaN(values[pixel+1]!)||Number.isNaN(values[pixel-width]!)||Number.isNaN(values[pixel+width]!);}))continue;
    const shape=describe(grid,group);let top=group[0]!;
    for(const pixel of group)if(rise[pixel]!>rise[top]!)top=pixel;
    if(shape.areaSquareMetres>settings.maximumAreaSquareMetres||rise[top]!>settings.maximumHeightMetres)continue;
    found.push({centre:[grid.bounds[0]+(top%width+0.5)*size,grid.bounds[3]-(Math.floor(top/width)+0.5)*size],outline:shape.outline,pixels:group.length,
      metrics:{heightMetres:Math.round(rise[top]!*10)/10,areaSquareMetres:shape.areaSquareMetres,lengthMetres:Math.round(shape.lengthMetres*10)/10,faceSlopeDegrees:null,maximumSlopeDegrees:null}});
  }
  return found;
}

export interface SteepGroundSettings{minimumSlopeDegrees:number;minimumAreaSquareMetres:number;maximumAreaSquareMetres:number}
export const STEEP_GROUND_DEFAULTS:SteepGroundSettings={minimumSlopeDegrees:28,minimumAreaSquareMetres:900,maximumAreaSquareMetres:4_000_000};
/**
 * Ground steep enough that soil rarely stays on it. Elevation cannot see rock; this marks where it is worth looking,
 * and says no more than that.
 */
export function steepGround(grid:ElevationGrid,settings:SteepGroundSettings=STEEP_GROUND_DEFAULTS):TerrainFeature[]{
  const {width,height}=grid,slope=slopeDegrees(grid),mask=new Uint8Array(width*height);
  for(let index=0;index<mask.length;index++)mask[index]=slope[index]!>=settings.minimumSlopeDegrees?1:0;
  const found:TerrainFeature[]=[];
  for(const group of components(mask,width,height)){
    const shape=describe(grid,group);
    if(shape.areaSquareMetres<settings.minimumAreaSquareMetres||shape.areaSquareMetres>settings.maximumAreaSquareMetres)continue;
    let slopeSum=0,steepest=0;
    for(const pixel of group){slopeSum+=slope[pixel]!;steepest=Math.max(steepest,slope[pixel]!);}
    found.push({centre:shape.centre,outline:shape.outline,pixels:group.length,metrics:{heightMetres:null,areaSquareMetres:shape.areaSquareMetres,lengthMetres:Math.round(shape.lengthMetres*10)/10,
      faceSlopeDegrees:Math.round(slopeSum/group.length*10)/10,maximumSlopeDegrees:Math.round(steepest*10)/10}});
  }
  return found;
}
