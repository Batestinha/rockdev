import type {ExpressionSpecification,Map as MapLibreMap} from 'maplibre-gl';
import {ROCK_TYPE_LEAVES,landOverlayDefinition,type OverlayLayerV2,type OverlayLayerState} from '@topomare/rockdev-contracts';
import type {ThematicLayerStatus} from './thematic-features.js';
import {MIXED_ROCK_COLOR,rockPatternPixels} from './rock-type-pattern.js';
import {thematicStack} from './thematic-preferences.js';

export type NativeThematicLayer={layer:OverlayLayerV2;state:OverlayLayerState;categories:readonly string[];rockTypes:readonly string[]};
export type NativeThematicReport={statuses:Record<string,ThematicLayerStatus>;categories:Record<string,string[]>;filteredEmpty:Record<string,boolean>};
const prefix='rockdev-native-thematic:',patternPrefix='rockdev-native-rock-stripes:';
const suffixes=['-fill','-mixed','-line','-points'] as const;
const sourceId=(item:NativeThematicLayer,retry:number)=>`${prefix}${item.layer.id}:${item.layer.displayReleaseId}:${retry}`;

export function nativeThematicMatches(item:NativeThematicLayer,properties:Record<string,unknown>){
  if(item.layer.key==='geology.rock-types')return String(properties.rockTypeIds??'').split(',').some(id=>item.rockTypes.includes(id));
  return !landOverlayDefinition(item.layer.key)||item.categories.includes(String(properties.category??'UNKNOWN'));
}
export function nativeThematicFilter(item:NativeThematicLayer):ExpressionSpecification{
  if(item.layer.key==='geology.rock-types')return item.rockTypes.length?['any',...item.rockTypes.map(id=>
    ['in',','+id+',',['concat',',',['coalesce',['get','rockTypeIds'],''],',']] as ExpressionSpecification)]:['literal',false];
  return landOverlayDefinition(item.layer.key)?['in',['coalesce',['get','category'],'UNKNOWN'],['literal',[...item.categories]]]:['literal',true];
}
function categoryColors(property:string,entries:readonly (readonly [string,string])[],fallback:string):ExpressionSpecification|string{
  const first=entries[0];if(!first)return fallback;
  return ['match',['get',property],first[0],first[1],...entries.slice(1).flat(),fallback];
}
export function nativeThematicColor(item:NativeThematicLayer):ExpressionSpecification|string{
  if(item.layer.key==='geology.rock-types')return categoryColors('rockTypeIds',ROCK_TYPE_LEAVES.map(t=>[t.id,t.color??'#969b99']),MIXED_ROCK_COLOR);
  const land=landOverlayDefinition(item.layer.key);
  return land?categoryColors('category',Object.entries(land.colors),land.colors.UNKNOWN):item.layer.color;
}

/** MapLibre owns tile cancellation, worker decoding, GPU buffers and reuse.
 * React only updates visibility/style; camera movement never rebuilds GeoJSON. */
export class NativeThematicLayers {
  private layers:readonly NativeThematicLayer[]=[];
  private retry=0;
  private owned=new Map<string,string>();
  private images=new Set<string>();
  private failed=new Set<string>();
  private timer:ReturnType<typeof setTimeout>|undefined;
  private lastReport='';
  private notify:(report:NativeThematicReport)=>void=()=>{};
  constructor(private readonly map:MapLibreMap,private readonly origin=window.location.origin){
    map.on('styleimagemissing',this.imageMissing);
    map.on('sourcedata',this.sourceChanged);
    map.on('sourcedataloading',this.sourceLoading);
    map.on('error',this.sourceError);
    map.on('moveend',this.scheduleReport);
    map.on('idle',this.scheduleReport);
  }
  private imageMissing=(event:{id:string})=>{
    if(!event.id.startsWith(patternPrefix)||this.map.hasImage(event.id))return;
    const ids=event.id.slice(patternPrefix.length).split(',');
    if(!ids.length||ids.some(id=>!ROCK_TYPE_LEAVES.some(t=>t.id===id)))return;
    this.map.addImage(event.id,rockPatternPixels(ids));this.images.add(event.id);
  };
  private sourceChanged=(event:{sourceId?:string})=>{if(event.sourceId?.startsWith(prefix))this.scheduleReport();};
  private sourceLoading=(event:{sourceId?:string})=>{
    if(event.sourceId?.startsWith(prefix)){this.failed.delete(event.sourceId);this.scheduleReport();}
  };
  private sourceError=(event:{sourceId?:string})=>{
    if(event.sourceId?.startsWith(prefix)){this.failed.add(event.sourceId);this.scheduleReport();}
  };
  private scheduleReport=()=>{
    // Several tiles can finish in one frame. Read properties once, never their
    // lazy GeoJSON geometry, to keep category legends and filter feedback live.
    if(this.timer===undefined)this.timer=setTimeout(()=>{this.timer=undefined;this.report();},150);
  };
  private report(){
    const report:NativeThematicReport={statuses:{},categories:{},filteredEmpty:{}};
    for(const item of this.layers){
      const id=sourceId(item,this.retry);if(!this.map.getSource(id))continue;
      const features=this.map.querySourceFeatures(id,{sourceLayer:'objects'});
      report.categories[item.layer.id]=[...new Set(features.map(f=>String(f.properties.category??'UNKNOWN')))].sort();
      report.filteredEmpty[item.layer.id]=features.length>0&&!features.some(f=>nativeThematicMatches(item,f.properties));
      report.statuses[item.layer.id]=this.failed.has(id)?'ERROR':!this.map.isSourceLoaded(id)?'LOADING':features.length?'READY':'EMPTY';
    }
    const key=JSON.stringify(report);if(key!==this.lastReport){this.lastReport=key;this.notify(report);}
  }
  update(layers:readonly NativeThematicLayer[],retry:number,notify:(report:NativeThematicReport)=>void){
    this.layers=layers;this.retry=retry;this.notify=notify;
    const desired=new Set(layers.map(item=>sourceId(item,retry)));
    for(const id of this.owned.keys())if(!desired.has(id))this.remove(id);
    const before=this.map.getStyle().layers.find(l=>l.id.startsWith('rockdev-thematic')||!l.id.startsWith(prefix)&&!l.id.startsWith('rockdev-raster-')&&
      (l.id.startsWith('rockdev-outdoor:')&&l.type==='line'||l.id.startsWith('rockdev-overlay:')||l.id.startsWith('rockdev-place')||l.id.startsWith('rockdev-detector')||l.id.includes('annotation')||l.type==='symbol'))?.id;
    for(const item of [...layers].sort((a,b)=>thematicStack(a.layer.key)-thematicStack(b.layer.key))){
      const id=sourceId(item,retry),signature=JSON.stringify(item);
      if(this.owned.get(id)===signature)continue;
      if(!this.map.getSource(id)){
        // Same-origin API cookies retain the ordinary rockdev.view gate. A
        // display release is immutable, and the API rechecks publication access.
        this.map.addSource(id,{type:'vector',tiles:[this.origin+'/api'+item.layer.tiles+'?budget=500000'],minzoom:0,maxzoom:18});
      }
      const selected=nativeThematicFilter(item),color=nativeThematicColor(item);
      const fill:ExpressionSpecification=['all',selected,['==',['geometry-type'],'Polygon'],['!=',['get','mixed'],true]];
      const mixed:ExpressionSpecification=['all',selected,['==',['geometry-type'],'Polygon'],['==',['get','mixed'],true]];
      const line:ExpressionSpecification=['all',selected,['==',['geometry-type'],'LineString']];
      const points:ExpressionSpecification=['all',selected,['==',['geometry-type'],'Point']];
      if(!this.map.getLayer(id+'-fill')){
        // Fill parts share quantized edges. Stroking/antialiasing each subdivided
        // polygon would expose processing cells and tile clipping rectangles.
        this.map.addLayer({id:id+'-fill',type:'fill',source:id,'source-layer':'objects',filter:fill,
          paint:{'fill-color':color,'fill-opacity':item.state.opacity,'fill-antialias':false}},before);
        this.map.addLayer({id:id+'-mixed',type:'fill',source:id,'source-layer':'objects',filter:mixed,
          paint:{'fill-pattern':['concat',patternPrefix,['get','rockTypeIds']],'fill-opacity':item.state.opacity,'fill-antialias':false}},before);
        this.map.addLayer({id:id+'-line',type:'line',source:id,'source-layer':'objects',filter:line,
          paint:{'line-color':color,'line-width':1.5,'line-opacity':.85}},before);
        this.map.addLayer({id:id+'-points',type:'circle',source:id,'source-layer':'objects',filter:points,
          paint:{'circle-color':color,'circle-radius':5,'circle-stroke-color':'#ffffff','circle-stroke-width':1}},before);
      }else{
        for(const [suffix,filter] of [['-fill',fill],['-mixed',mixed],['-line',line],['-points',points]] as const)this.map.setFilter(id+suffix,filter);
        this.map.setPaintProperty(id+'-fill','fill-opacity',item.state.opacity);
        this.map.setPaintProperty(id+'-mixed','fill-opacity',item.state.opacity);
      }
      this.owned.set(id,signature);
    }
    // Reestablish category order when enabling a lower layer after an upper one.
    for(const item of [...layers].sort((a,b)=>thematicStack(a.layer.key)-thematicStack(b.layer.key)))
      for(const suffix of suffixes)this.map.moveLayer(sourceId(item,retry)+suffix,before);
    this.scheduleReport();
  }
  private remove(id:string){
    for(const suffix of suffixes)if(this.map.getLayer(id+suffix))this.map.removeLayer(id+suffix);
    if(this.map.getSource(id))this.map.removeSource(id);this.owned.delete(id);this.failed.delete(id);
  }
  dispose(){
    clearTimeout(this.timer);this.map.off('styleimagemissing',this.imageMissing);this.map.off('sourcedata',this.sourceChanged);
    this.map.off('sourcedataloading',this.sourceLoading);this.map.off('error',this.sourceError);
    this.map.off('moveend',this.scheduleReport);this.map.off('idle',this.scheduleReport);
    if(this.map.getStyle()){
      for(const id of this.owned.keys())this.remove(id);
      for(const id of this.images)if(this.map.hasImage(id))this.map.removeImage(id);
    }
  }
}
