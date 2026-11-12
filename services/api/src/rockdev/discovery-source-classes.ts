import {SCANNER_DETECTORS,discoveryGeoJsonOutputs,type DiscoveryAreaType,type DiscoverySources} from '@topomare/rockdev-contracts';
import {scannerAreaType} from './discovery-candidate-support.js';
import {ESPELEO_PT_CANDIDATE_OUTPUT} from './espeleopt-import.js';
import {OSM_CANDIDATE_OUTPUTS} from './osm-candidate-import.js';

const LIDAR_CANNOT_FIND=new Set<string>(['WEATHERED_BEDROCK']);
type CandidateClass=NonNullable<DiscoverySources['sources'][number]['candidateClasses']>[number];
const outputClass=(output:{scope:'DIRECT'}|{scope:'CLIFF'}|{scope:'AREA';areaType:DiscoveryAreaType}):CandidateClass=>
  output.scope==='DIRECT'?'MACHINE_BOULDER':output.scope==='CLIFF'?'MACHINE_CLIFF':output.areaType;

/** A source advertises its configured capabilities, independently of detections,
 * imports and detector qualification. Publication admission remains separate. */
export function discoverySourceClasses(source:{key:string;enabled:boolean;mapping?:unknown},
  detectors:readonly (typeof SCANNER_DETECTORS)[number][]=SCANNER_DETECTORS):CandidateClass[]{
  if(!source.enabled)return [];
  // LiDAR cannot find bare rock: exposed bedrock bears no morphological difference from other terrain (user,
  // 2026-11-12), so the dormant WEATHERED_BEDROCK detector is never advertised as an Exposed bedrock source.
  // Exposed bedrock comes from OpenStreetMap only. LiDAR does find rock clusters and cliffs.
  if(source.key==='LIDAR_SCANNER')return [...new Set(detectors.filter(detector=>!LIDAR_CANNOT_FIND.has(detector)).map(detector=>
    detector==='CLIFF_FACES'?'MACHINE_CLIFF':scannerAreaType({kind:'SCOUTING_AREA',detectionEvidence:{detectors:[detector]}})??'MACHINE_BOULDER'))];
  const outputs=source.key==='ESPELEO_PT'?[ESPELEO_PT_CANDIDATE_OUTPUT]:source.key==='OSM_FEATURES'?Object.values(OSM_CANDIDATE_OUTPUTS):
    source.key.startsWith('CUSTOM_')?Object.values(discoveryGeoJsonOutputs(source.mapping??{})):[];
  return [...new Set(outputs.map(outputClass))];
}
