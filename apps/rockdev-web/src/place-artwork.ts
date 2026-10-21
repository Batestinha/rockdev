import type {DiscoveryAreaType,DiscoveryMapMarker,RockdevPlaceKind,SearchAreaProspect} from '@topomare/rockdev-contracts';
import {boulderSvg,rockClusterSvg,rockfallReceivingSvg,weatheredBedrockSvg} from './place-artwork-svg.js';

/** One short shared URL per artwork; data URLs only where object URLs are unavailable. */
function artworkUrl(svg:string) {
  if(typeof URL.createObjectURL==='function'&&typeof Blob!=='undefined')
    try{return URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));}catch{/* fall through */}
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
const boulderUrl=artworkUrl(boulderSvg),rockClusterUrl=artworkUrl(rockClusterSvg),
  rockfallReceivingUrl=artworkUrl(rockfallReceivingSvg),weatheredBedrockUrl=artworkUrl(weatheredBedrockSvg);

/**
 * One marker artwork per presented type. Every direct candidate, from any
 * pipeline, is a boulder. A magnifying glass identifies every opportunity;
 * saved development boulders keep their plain artwork.
 */
export type PlaceArtworkKey='BOULDER'|'MACHINE_BOULDER'|DiscoveryAreaType|'MANUAL_SEARCH_AREA';
export const placeArtworkKeys=['BOULDER','MACHINE_BOULDER','COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK','UNCLASSIFIED','MANUAL_SEARCH_AREA'] as const satisfies readonly PlaceArtworkKey[];

export const placeArtworkPresentation:Record<PlaceArtworkKey,{label:string;ring:string;url:string;magnifier:boolean}>={
  BOULDER:{label:'Boulder',ring:'#1766b4',url:boulderUrl,magnifier:false},
  MACHINE_BOULDER:{label:'Boulder',ring:'#1766b4',url:boulderUrl,magnifier:true},
  COMPLEX_CLUSTER:{label:'Rock cluster',ring:'#6b4fbb',url:rockClusterUrl,magnifier:true},
  ROCKFALL_RECEIVING:{label:'Rockfall receiving area',ring:'#b5470b',url:rockfallReceivingUrl,magnifier:true},
  EXPOSED_BEDROCK:{label:'Exposed bedrock',ring:'#2f6f3e',url:weatheredBedrockUrl,magnifier:true},
  UNCLASSIFIED:{label:'Imported search area',ring:'#475569',url:boulderUrl,magnifier:true},
  MANUAL_SEARCH_AREA:{label:'Search area · created by hand',ring:'#475569',url:boulderUrl,magnifier:true},
};

const AREA_KINDS=new Set<string>(['SCOUTING_AREA','CLIFF_TO_APRON']);
/** Candidate areas without a recorded detector predate area types; they show as clusters. */
export function candidateArtwork(candidate:{candidateKind:DiscoveryMapMarker['candidateKind'];areaType?:DiscoveryAreaType|undefined}):PlaceArtworkKey {
  if(!AREA_KINDS.has(candidate.candidateKind))return 'MACHINE_BOULDER';
  return candidate.areaType??(candidate.candidateKind==='CLIFF_TO_APRON'?'ROCKFALL_RECEIVING':'COMPLEX_CLUSTER');
}
/** Saved search areas carry their prospect on the current place contract. */
export const placeProspect=(place:object):SearchAreaProspect|undefined=>(place as {prospect?:SearchAreaProspect}).prospect;
export function placeArtwork(place:{kind:RockdevPlaceKind;prospect?:SearchAreaProspect|undefined}):PlaceArtworkKey|undefined {
  if(place.kind==='BOULDER')return 'BOULDER';
  if(place.kind!=='SEARCH_AREA')return undefined;
  if(!place.prospect||place.prospect.origin==='MANUAL')return 'MANUAL_SEARCH_AREA';
  return place.prospect.areaType??'UNCLASSIFIED';
}

/** Marker geometry in a 40×40 box, shared by the canvas images and the SVG twin. */
export const markerGeometry={plate:{cx:19,cy:18,r:16},art:{cx:19,cy:18.5,width:26,height:24},
  badge:{cx:33,cy:32,r:6},magnifier:{cx:27,cy:12,r:5.5,handle:[[23.1,15.9],[18.5,20.5]] as const}} as const;

const images=new Map<PlaceArtworkKey,HTMLImageElement>();
let loading:Promise<void>|undefined;
/** Decode every artwork once. Markers drawn before this resolves show the plate only. */
export function loadPlaceArtwork():Promise<void> {
  loading??=Promise.all(placeArtworkKeys.map(async key=>{
    const image=new Image();image.decoding='async';image.src=placeArtworkPresentation[key].url;
    await image.decode();images.set(key,image);
  })).then(()=>undefined,error=>{loading=undefined;throw error;});
  return loading;
}
export const placeArtworkLoaded=()=>images.size===placeArtworkKeys.length;
/** Part of renderer image-cache keys, so plates drawn before decoding are replaced. */
export const artworkRevision=()=>placeArtworkLoaded()?'art':'plate';

/** Fit the artwork's aspect ratio inside the plate's art box. */
export function artworkBox(width:number,height:number) {
  const box=markerGeometry.art,scale=Math.min(box.width/width,box.height/height);
  const w=width*scale,h=height*scale;
  return {x:box.cx-w/2,y:box.cy-h/2,width:w,height:h};
}

/** Marker bitmaps are drawn at six times the 40-unit geometry and registered at pixel ratio 2 (120 CSS px), so they stay sharp up to the largest selected size. */
export const MARKER_IMAGE_PIXELS=240;
export const MARKER_IMAGE_CSS_PIXELS=MARKER_IMAGE_PIXELS/2;
export const MARKER_IMAGE_SCALE=MARKER_IMAGE_PIXELS/40;
/** Legend, filter, search-result and panel symbols share one size. Larger rows wrap labels on phones. */
export const LEGEND_SYMBOL_SIZE=48;
/**
 * Displayed marker size in CSS px: 44 at region zoom, where dense clusters would collide,
 * growing through zoom 18, where a single boulder is read up close. Selected markers are 20% larger.
 */
export const MARKER_SIZE={regionZoom:11,region:44,detailZoom:18,detail:96,selectedScale:1.2} as const;
/** Size at a whole zoom level, for renderers that rebuild markers when it changes. */
export function markerDisplaySize(zoom:number,selected=false) {
  const {regionZoom,region,detailZoom,detail,selectedScale}=MARKER_SIZE;
  const t=Math.min(1,Math.max(0,(Math.round(zoom)-regionZoom)/(detailZoom-regionZoom)));
  return Math.round((region+(detail-region)*t)*(selected?selectedScale:1));
}

export function drawStageBadge(context:CanvasRenderingContext2D,badge:{color:string;glyph:string;ink:string}) {
  const {cx,cy,r}=markerGeometry.badge;
  context.save();context.shadowColor='transparent';
  context.beginPath();context.arc(cx,cy,r,0,Math.PI*2);
  context.fillStyle=badge.color;context.fill();context.strokeStyle='#ffffff';context.lineWidth=1.8;context.stroke();
  context.fillStyle=badge.ink;context.font='bold 10px sans-serif';context.textAlign='center';context.textBaseline='middle';
  context.fillText(badge.glyph,cx,cy+.5);
  context.restore();
}

function drawMagnifier(context:CanvasRenderingContext2D) {
  const {cx,cy,r,handle}=markerGeometry.magnifier;
  context.save();context.lineCap='round';
  context.beginPath();context.moveTo(...handle[0]);context.lineTo(...handle[1]);
  context.strokeStyle='#ffffff';context.lineWidth=4.2;context.stroke();
  context.strokeStyle='#102a43';context.lineWidth=2.4;context.stroke();
  context.beginPath();context.arc(cx,cy,r,0,Math.PI*2);
  context.fillStyle='rgba(255,255,255,.55)';context.fill();
  context.strokeStyle='#ffffff';context.lineWidth=3.6;context.stroke();
  context.strokeStyle='#102a43';context.lineWidth=2;context.stroke();
  context.restore();
}

/** 120×120 bitmap of the 40-unit geometry, used by MapLibre, Google 3D and Cesium. */
export function placeMarkerImage(key:PlaceArtworkKey,badge?:{color:string;glyph:string;ink:string}):ImageData {
  const canvas=document.createElement('canvas');canvas.width=MARKER_IMAGE_PIXELS;canvas.height=MARKER_IMAGE_PIXELS;
  const context=canvas.getContext('2d',{willReadFrequently:true});
  if(!context)throw new Error('Browser cannot draw place markers');
  context.scale(MARKER_IMAGE_SCALE,MARKER_IMAGE_SCALE);
  const presentation=placeArtworkPresentation[key],{cx,cy,r}=markerGeometry.plate;
  context.save();
  context.shadowColor='rgba(16,42,67,.45)';context.shadowBlur=2.5;context.shadowOffsetY=1;
  context.beginPath();context.arc(cx,cy,r,0,Math.PI*2);context.fillStyle='#ffffff';context.fill();
  context.restore();
  const image=images.get(key);
  if(image){
    const box=artworkBox(image.naturalWidth||image.width,image.naturalHeight||image.height);
    context.save();context.beginPath();context.arc(cx,cy,r-1.6,0,Math.PI*2);context.clip();
    context.drawImage(image,box.x,box.y,box.width,box.height);context.restore();
  }
  context.beginPath();context.arc(cx,cy,r-1.25,0,Math.PI*2);
  context.strokeStyle=presentation.ring;context.lineWidth=2.5;context.stroke();
  if(presentation.magnifier)drawMagnifier(context);
  if(badge)drawStageBadge(context,badge);
  const pixels=context.getImageData(0,0,MARKER_IMAGE_PIXELS,MARKER_IMAGE_PIXELS);
  // Always return a distinct buffer; MapLibre may retain and mutate its view.
  return new ImageData(new Uint8ClampedArray(pixels.data),MARKER_IMAGE_PIXELS,MARKER_IMAGE_PIXELS);
}
