import {z} from 'zod';
import {OverlayLayerStateSchema,ROCK_TYPES_OVERLAY_ID,landOverlayDefinition,type OverlayLayer,type OverlayLayerState} from '@topomare/rockdev-contracts';
import type {ThematicFeature} from './thematic-features.js';
export const THEMATIC_STORAGE_KEY='rockdev.thematic-layers.v1';
export const THEMATIC_FILTER_KEY='rockdev.thematic-categories.v1';
export function readThematicStates(storage:Pick<Storage,'getItem'|'setItem'>|undefined,threeD=false):OverlayLayerState[]{
  let states:OverlayLayerState[]=[];
  if(!storage)return states;
  try{states=OverlayLayerStateSchema.array().max(200).parse(JSON.parse(storage.getItem(THEMATIC_STORAGE_KEY)??'[]'));}catch{/* Optional preferences. */}
  if(states.some(s=>s.id===ROCK_TYPES_OVERLAY_ID))return states;
  const keys=threeD?['rockdev-map-underlays-3d-v2','rockdev-map-layers-3d-v1']:['rockdev-map-underlays-v3','rockdev-map-layers-v2','rockdev-map-layers-v1'];
  for(const key of keys){try{
    const raw=storage.getItem(key);if(!raw)continue;const values=z.array(z.object({id:z.string(),visible:z.boolean(),opacity:z.number().min(0).max(1)})).max(32).parse(JSON.parse(raw));
    const rock=values.find(v=>v.id==='lneg-rock-types');if(!rock)continue;
    states=[...states,{id:ROCK_TYPES_OVERLAY_ID,visible:rock.visible,opacity:rock.opacity}];
    storage.setItem(THEMATIC_STORAGE_KEY+':legacy-rocktypes',JSON.stringify({key,raw}));storage.setItem(THEMATIC_STORAGE_KEY,JSON.stringify(states));return states;
  }catch{/* Keep the source keys intact for rollback. */}}
  return states;
}
export type CategoryFilters=Record<string,string[]>;
export function readCategoryFilters(storage:Pick<Storage,'getItem'>|undefined):CategoryFilters{
  try{return z.record(z.array(z.string().max(100)).max(100)).parse(JSON.parse(storage?.getItem(THEMATIC_FILTER_KEY)??'{}'));}catch{return {};}
}
export function selectedCategories(layer:OverlayLayer,filters:CategoryFilters){
  return filters[layer.id]??Object.keys(landOverlayDefinition(layer.key)?.colors??{});
}
export function filterThematicFeatures(features:readonly ThematicFeature[],layers:readonly OverlayLayer[],filters:CategoryFilters,rockTypes:readonly string[]){
  const selected=new Set(rockTypes),land=new Map(layers.filter(l=>landOverlayDefinition(l.key)).map(l=>[l.id,new Set(selectedCategories(l,filters))]));
  return features.filter(f=>f.layerId===ROCK_TYPES_OVERLAY_ID?f.rockTypeIds?.some(id=>selected.has(id)):
    !f.layerId||!land.has(f.layerId)||land.get(f.layerId)!.has(f.category??'UNKNOWN'));
}
export function thematicStack(key:string){return key==='geology.rock-types'?0:key==='land.classification'?1:key==='land.ownership'?2:key==='land.cadastre'?2.5:3;}
export const ICNF_DATASETS_KEY='rockdev.icnf-datasets.v1';
export function readIcnfDatasets(storage:Pick<Storage,'getItem'>|undefined):string[]|undefined{
  try{const raw=storage?.getItem(ICNF_DATASETS_KEY);return raw?z.array(z.string().max(60)).max(32).parse(JSON.parse(raw)):undefined;}catch{return undefined;}
}
export function icnfDatasetKeys(layers:readonly {key:string}[]){return layers.map(l=>l.key).filter(key=>key.startsWith('icnf.')&&key!=='icnf.composite');}
/** ICNF datasets feed the ICNF overlay and are never drawn on their own. Online, rock types
 * filter the geological map; saved areas still draw their rock-type layer. */
export function thematicLayerShown(key:string,online:boolean,selectedDatasets:number){
  if(key==='icnf.composite')return selectedDatasets>0;
  if(key.startsWith('icnf.'))return false;
  return !(online&&key==='geology.rock-types');
}
/** What a control shows, apart from what is drawn: unticking every dataset leaves ICNF on and its list open. */
export function thematicControlShown(key:string,online:boolean){return thematicLayerShown(key,online,1);}
/** All datasets keep the published overlay and its tiles. A subset asks the server to merge only those. */
export function withIcnfDatasets<T extends {key:string;tiles?:string|null}>(layers:readonly T[],selected:readonly string[],total:number):T[]{
  if(!selected.length||selected.length>=total)return [...layers];
  const sources=encodeURIComponent([...selected].sort().join(','));
  return layers.map(layer=>layer.key==='icnf.composite'&&layer.tiles&&!layer.tiles.includes('?')?{...layer,tiles:`${layer.tiles}?sources=${sources}`}:layer);
}
