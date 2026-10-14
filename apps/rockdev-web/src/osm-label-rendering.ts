import {MAKI_PATHS,OSM_AMENITY_SYMBOLS,OSM_LABEL_LIMIT_3D,osmAmenityKind,osmLabelStyle,osmLabelText} from '@topomare/rockdev-contracts';
import type {OsmSceneFeature} from './osm-overlay-features.js';

export function osmSymbol(p:Record<string,unknown>){return String(p.symbol??OSM_AMENITY_SYMBOLS[osmAmenityKind(p)]??'');}
export function osmMakiSvg(p:Record<string,unknown>):string|undefined{
  const paths=MAKI_PATHS[osmSymbol(p)];if(!paths)return;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="-1 -1 17 17" fill="${osmLabelStyle(p).color}">${paths.map(d=>`<path d="${d}"/>`).join('')}</svg>`;
}
/** Text-only pixels avoid the pin frame and preserve Portuguese diacritics. */
export function osmLabelCanvas(p:Record<string,unknown>):HTMLCanvasElement|undefined{
  const text=osmLabelText(p);if(!text)return;
  const canvas=document.createElement('canvas'),context=canvas.getContext('2d');if(!context)return;
  const style=osmLabelStyle(p),font=`${style.italic?'italic ':''}13px "Noto Sans"`;
  context.font=font;
  const lines=text.slice(0,240).split('\n').flatMap(line=>{
    const words=line.split(/\s+/u),output:string[]=[];let current='';
    for(const word of words){if(current&&context.measureText(current+' '+word).width>220){output.push(current);current=word;}else current=current?current+' '+word:word;}
    if(current)output.push(current);return output;
  }).slice(0,3);
  const width=Math.ceil(Math.max(1,...lines.map(line=>context.measureText(line).width)))+10,height=lines.length*18+8;
  canvas.width=width*2;canvas.height=height*2;context.scale(2,2);context.font=font;context.textAlign='center';context.textBaseline='middle';
  context.lineJoin='round';context.lineWidth=3;context.strokeStyle='#fffdf4';context.fillStyle=style.color;
  lines.forEach((line,i)=>{context.strokeText(line,width/2,13+i*18);context.fillText(line,width/2,13+i*18);});return canvas;
}
export function compareOsmSymbols(a:OsmSceneFeature,b:OsmSceneFeature){
  return Number(a.properties.priority??(a.kind==='POI'?60:30))-Number(b.properties.priority??(b.kind==='POI'?60:30))||a.key.localeCompare(b.key);
}
/** Stable identities and priorities precede renderer limits and screen collision. */
export function selectOsmSymbols(features:OsmSceneFeature[]){
  const geometry=features.filter(f=>f.kind!=='POI'&&f.kind!=='LABEL');
  const symbols=features.filter(f=>f.kind==='POI'||f.kind==='LABEL').sort(compareOsmSymbols);
  // Native 3D collision handling would always hide an address at the exact
  // anchor of its named building/POI. Keep both texts in one upright marker.
  // Only visible address features reach this selector, so the line appears at
  // zoom 18 without changing the parent name's earlier display threshold.
  const anchors=new Map<string,OsmSceneFeature>(),merged=new Map<string,OsmSceneFeature>(),joined=new Set<string>();
  const anchorKey=(f:OsmSceneFeature)=>f.properties.source_id&&f.geometry.type==='Point'
    ?String(f.properties.source_id)+':'+JSON.stringify(f.geometry.coordinates):undefined;
  for(const f of symbols)if(f.properties.label_class!=='address'&&osmLabelText(f.properties)){
    const key=anchorKey(f);if(key&&!anchors.has(key))anchors.set(key,f);
  }
  for(const address of symbols)if(address.properties.label_class==='address'){
    const key=anchorKey(address),parent=key?anchors.get(key):undefined;if(!parent)continue;
    const current=merged.get(parent.key)??parent,text=osmLabelText(address.properties);
    merged.set(parent.key,{...current,properties:{...current.properties,label_text:[osmLabelText(current.properties),text].filter(Boolean).join('\n'),
      address_label_id:address.properties.label_id}});joined.add(address.key);
  }
  const seen=new Set<string>(),deduped:OsmSceneFeature[]=[];
  for(const original of symbols){
    if(joined.has(original.key))continue;
    const feature=merged.get(original.key)??original;
    const g=feature.geometry,p=feature.properties,anchor=g.type==='Point'?g.coordinates:undefined;
    const identity=String(p.label_id??feature.key);
    const role=String(p.label_class??feature.kind);
    const spatial=anchor&&!p.source_id?`${role}:${osmLabelText(p)||osmSymbol(p)}:${anchor[0]!.toFixed(5)}:${anchor[1]!.toFixed(5)}`:identity;
    if(seen.has(identity)||seen.has(spatial))continue;
    seen.add(identity);seen.add(spatial);deduped.push(feature);
  }
  return {features:[...geometry,...deduped.slice(0,OSM_LABEL_LIMIT_3D)],limited:deduped.length>OSM_LABEL_LIMIT_3D};
}
