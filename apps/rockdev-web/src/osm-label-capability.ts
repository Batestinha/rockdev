import type {OutdoorVectorSource} from '@topomare/rockexplorer/map/presentation-types';
import {rememberOsmLabelCapabilities} from '@topomare/rockexplorer/map/osm-label-capability';
export {hasOsmLabels,hasCanonicalGeographicLabels} from '@topomare/rockexplorer/map/osm-label-capability';
import {openPersistentPmtiles} from './offline-pmtiles.js';
const pending=new Map<string,Promise<boolean>>();
const key=(source:OutdoorVectorSource)=>`${source.archiveUrl}:${source.sourceVersion}`;
export function inspectOsmLabels(source:OutdoorVectorSource):Promise<boolean>{
  const identity=key(source),previous=pending.get(identity);if(previous)return previous;
  const request=openPersistentPmtiles(source.archiveUrl,source.sourceVersion).getMetadata().then(raw=>{
    return rememberOsmLabelCapabilities(source,raw);
  }).catch(error=>{pending.delete(identity);throw error;});pending.set(identity,request);if(pending.size>128)pending.delete(pending.keys().next().value!);return request;
}
