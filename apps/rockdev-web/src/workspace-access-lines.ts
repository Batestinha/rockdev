import type {RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import {orderedAccessLines,accessPassageMarkers,readApproachPassages,type ExplorerPassageMarker} from '@topomare/rockexplorer';
import {approachOverlayPieces,approachOverlaySignature} from './approach-sector-clip.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';

type AccessLine=WorkspaceAccessOverlay['lines'][number];

/** The approach lines of the loaded sectors' access. Whether a walk is preferred is the owner's decision alone: `owner.preferred`
 * is Rockexplorer's shownPreferred of the owner's approachPreference. A sector the owner left without a preferred walk draws
 * none; Rockdev ranks nothing itself (11-20). An obsolete path (awaiting an update from its producer) is never preferred.
 * Draw order is core's (orderedAccessLines: obsolete first, preferred last), so every renderer here (2D, Cesium, Google)
 * paints the preferred walk on top where walks share a stretch. */
/** `name` titles a walk: a plain fallback for an unnamed one, or core 2.8.2's approachDisplayName ("Aproximação desde <parking>",
 * the producer's placeholder "Approach" counted as no name) given the walk's own name and its start parking's. */
export function workspaceAccessLines(values:readonly RockdevAccessPlaceResponseV3[],
  name:string|((approachName:string|null|undefined,parkingName:string|undefined)=>string)):AccessLine[]{
  const lines=new Map<string,AccessLine>();
  for(const access of values){const sectorId=access.placeId;
    const parkingName=(id:string|null|undefined)=>id?access.parkings.find(parking=>parking.parkingId===id)?.name??undefined:undefined;
    for(const approach of access.approaches.filter(value=>!value.retiredAt))for(const owner of approach.owners.filter(value=>value.sectorId===sectorId&&!value.retiredAt)){
      const path=approach.paths.find(value=>value.pathId===owner.pathId&&!value.retiredAt);if(!path)continue;
      const obsolete=Boolean(path.obsolete),preferred=!obsolete&&owner.preferred,unverifiedName=approach.unverifiedName===true;
      const choice={sectorId,approachId:approach.approachId,pathId:path.pathId,name:typeof name==='string'?approach.name??name:name(approach.name,parkingName(approach.parkingId)),preferred,preferenceTier:owner.preferenceTier};
      // The shared owner resolver handles start, cut and adopted joins once. Presentation only slices
      // its exact result at retained part boundaries, keeping shared-route selection and dash semantics.
      // A walk whose owner terminal stops short of the sector (2.5.1) is labelled on its last piece only.
      const short=path.terminal?.outcome==='UNREACHED'&&typeof path.terminal.gapMetres==='number'?path.terminal.gapMetres:undefined;
      const pieces=approachOverlayPieces(approach,path);
      pieces.forEach((piece,index)=>{
        const signature=approachOverlaySignature(piece),retained=lines.get(signature),endsShort=index===pieces.length-1?short:undefined;
        if(retained){retained.preferred||=preferred;retained.obsolete&&=obsolete;retained.unverifiedName&&=unverifiedName;if(endsShort!==undefined)retained.endsShortMetres=endsShort;
          if(!retained.choices.some(value=>value.approachId===choice.approachId&&value.pathId===choice.pathId&&value.sectorId===choice.sectorId))retained.choices.push(choice);}
        else lines.set(signature,{lineId:`access-line-${approach.approachId}-${path.pathId}-${sectorId}-${index}`,...piece,preferred,obsolete,unverifiedName,
          ...(endsShort!==undefined?{endsShortMetres:endsShort}:{}),choices:[choice]});
      });
    }
  }
  return orderedAccessLines([...lines.values()]);
}

/** The technical passages of the loaded sectors' walks (core 2.8.1): a marker at each, with a dashed drop to its bottom,
 * hidden with an obsolete walk. A passage shared by two sectors' views is marked once. */
export function workspacePassageMarkers(values:readonly RockdevAccessPlaceResponseV3[]):ExplorerPassageMarker[]{
  const markers=new Map<string,ExplorerPassageMarker>();
  for(const access of values)for(const approach of access.approaches.filter(value=>!value.retiredAt))
    for(const path of approach.paths.filter(value=>!value.retiredAt))
      for(const marker of accessPassageMarkers(readApproachPassages(path.passages),{obsolete:Boolean(path.obsolete)}))
        if(!markers.has(marker.id))markers.set(marker.id,marker);
  return [...markers.values()];
}
