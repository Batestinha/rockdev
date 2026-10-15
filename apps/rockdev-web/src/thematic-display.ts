import type {OverlayLayer,OverlayLayerState} from '@topomare/rockdev-contracts';
import type {OsmViewport} from './osm-overlay-features.js';
import {initialThematicStatuses,thematicCoordinateCount,thematicPartCount,displayIdentity,THEMATIC_COORDINATE_LIMIT,THEMATIC_FEATURE_LIMIT,
  type ThematicFeature,type ThematicLoadResult} from './thematic-features.js';

/** Retention is scoped to a visible, permitted snapshot, never just a layer ID. */
export function visibleThematicFeatures(features:ThematicFeature[],layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],view:OsmViewport){
  const statuses=initialThematicStatuses(layers,states,view),visible=new Map(layers.filter(layer=>statuses[layer.id]==='LOADING')
    .map(layer=>[layer.id,{snapshotId:layer.snapshotId,displayReleaseId:displayIdentity(layer),opacity:states.find(state=>state.id===layer.id)!.opacity}]));
  const next=features.flatMap(feature=>{
    const layer=feature.layerId?visible.get(feature.layerId):undefined;
    if(!layer||layer.snapshotId!==feature.snapshotId||(feature.displayReleaseId!==undefined&&layer.displayReleaseId!==feature.displayReleaseId))return [];
    return [feature.opacity===layer.opacity?feature:{...feature,opacity:layer.opacity}];
  });
  return next.length===features.length&&next.every((feature,i)=>feature===features[i])?features:next;
}

/** Replace complete layers atomically. A slower or failed sibling keeps its last
 * complete geometry instead of disappearing during each viewport refresh. */
export function updateThematicDisplay(previous:ThematicLoadResult,layers:readonly OverlayLayer[],states:readonly OverlayLayerState[],
  view:OsmViewport,result?:ThematicLoadResult):ThematicLoadResult{
  const retained=visibleThematicFeatures(previous.features,layers,states,view),groups=new Map<string,ThematicFeature[]>();
  for(const feature of retained){const group=groups.get(feature.layerId!)??[];group.push(feature);groups.set(feature.layerId!,group);}
  const initial=initialThematicStatuses(layers,states,view),statuses={...initial};let limited=result?.limited??false;
  const replacements=new Map<string,ThematicFeature[]>();
  for(const layer of layers){
    if(initial[layer.id]!=='LOADING')continue;
    const status=result?.statuses[layer.id];if(!status)continue;statuses[layer.id]=status;
    if(status==='READY'||status==='EMPTY')replacements.set(layer.id,status==='EMPTY'?[]:
      result!.features.filter(feature=>feature.layerId===layer.id&&feature.snapshotId===layer.snapshotId));
  }
  // Evaluate completed siblings together: a shrinking layer can make room for
  // another layer's growing replacement, regardless of catalog order.
  const candidate=layers.flatMap(layer=>replacements.get(layer.id)??groups.get(layer.id)??[]);
  const allFit=candidate.reduce((sum,f)=>sum+thematicPartCount(f),0)<=THEMATIC_FEATURE_LIMIT&&
    candidate.reduce((sum,feature)=>sum+thematicCoordinateCount(feature),0)<=THEMATIC_COORDINATE_LIMIT;
  let count=retained.reduce((n,f)=>n+thematicPartCount(f),0),coordinates=retained.reduce((sum,feature)=>sum+thematicCoordinateCount(feature),0);
  for(const [id,next] of replacements){
    const old=groups.get(id)??[],nextCoordinates=next.reduce((sum,feature)=>sum+thematicCoordinateCount(feature),0),
      oldCoordinates=old.reduce((sum,feature)=>sum+thematicCoordinateCount(feature),0);
    // Old and new viewport cohorts must still share the existing display budget.
    if(!allFit&&(count-old.reduce((n,f)=>n+thematicPartCount(f),0)+next.reduce((n,f)=>n+thematicPartCount(f),0)>THEMATIC_FEATURE_LIMIT||coordinates-oldCoordinates+nextCoordinates>THEMATIC_COORDINATE_LIMIT)){
      limited=true;statuses[id]='ZOOM_IN';continue;
    }
    count+=next.reduce((n,f)=>n+thematicPartCount(f),0)-old.reduce((n,f)=>n+thematicPartCount(f),0);coordinates+=nextCoordinates-oldCoordinates;groups.set(id,next);
  }
  const next=layers.flatMap(layer=>groups.get(layer.id)??[]);
  const features=next.length===previous.features.length&&next.every((feature,i)=>feature===previous.features[i])?previous.features:next;
  return {features,limited,statuses};
}
