import {OSM_LABEL_SCHEMA,type OutdoorVectorSourceV1} from '@topomare/rockdev-contracts';
import {openPersistentPmtiles} from './offline-pmtiles.js';
const known=new Map<string,boolean>(),pending=new Map<string,Promise<boolean>>();
const geographic=new Map<string,boolean>();
const key=(source:OutdoorVectorSourceV1)=>`${source.archiveUrl}:${source.sourceVersion}`;
export function hasOsmLabels(source:OutdoorVectorSourceV1){return known.get(key(source))??source.labelSchema===OSM_LABEL_SCHEMA;}
export function hasCanonicalGeographicLabels(source:OutdoorVectorSourceV1){return geographic.get(key(source))===true;}
export function inspectOsmLabels(source:OutdoorVectorSourceV1):Promise<boolean>{
  const identity=key(source),previous=pending.get(identity);if(previous)return previous;
  const request=openPersistentPmtiles(source.archiveUrl,source.sourceVersion).getMetadata().then(raw=>{
    const metadata=raw as {name?:string;description?:string;vector_layers?:{id:string}[]};
    const layers=metadata.vector_layers;
    const capable=metadata.name===OSM_LABEL_SCHEMA||Array.isArray(layers)&&layers.some(layer=>layer.id==='label_points'||layer.id==='label_lines');
    let policy=0;try{policy=Number(JSON.parse(metadata.description??'{}').labelPolicyVersion??0);}catch{/* Legacy human-readable descriptions remain supported. */}
    geographic.set(identity,capable&&policy>=2);
    known.set(identity,capable);if(known.size>128){const oldest=known.keys().next().value!;known.delete(oldest);pending.delete(oldest);geographic.delete(oldest);}return capable;
  }).catch(error=>{pending.delete(identity);throw error;});pending.set(identity,request);return request;
}
