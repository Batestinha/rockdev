import {expect,it} from 'vitest';
import {discoverySourceClasses} from '../src/rockdev/discovery-source-classes.js';

it('derives scanner classes from registered detectors without requiring detections or qualification',()=>{
  const source={key:'LIDAR_SCANNER',enabled:true};
  // LiDAR finds rock clusters and cliffs but never bare rock (user, 2026-11-12): Exposed bedrock is OSM's alone.
  expect(discoverySourceClasses(source)).toEqual(['MACHINE_BOULDER','COMPLEX_CLUSTER','ROCKFALL_RECEIVING','MACHINE_CLIFF']);
  expect(discoverySourceClasses(source,['WEATHERED_BEDROCK'])).toEqual([]);
  expect(discoverySourceClasses(source,['COMPLEX_CLUSTERS'])).toEqual(['COMPLEX_CLUSTER']);
  expect(discoverySourceClasses(source,['ISOLATED_RELIEF','HEIGHT_DISCONTINUITIES'])).toEqual(['MACHINE_BOULDER']);
});
it('advertises every importer output before any results, and follows custom mapping changes',()=>{
  expect(discoverySourceClasses({key:'ESPELEO_PT',enabled:true})).toEqual(['MACHINE_BOULDER']);
  expect(discoverySourceClasses({key:'OSM_FEATURES',enabled:true})).toEqual(['MACHINE_BOULDER','EXPOSED_BEDROCK','MACHINE_CLIFF']);
  expect(discoverySourceClasses({key:'CUSTOM_1',enabled:true})).toEqual(['MACHINE_BOULDER','UNCLASSIFIED']);
  expect(discoverySourceClasses({key:'CUSTOM_1',enabled:true,mapping:{areaType:'COMPLEX_CLUSTER'}})).toEqual(['MACHINE_BOULDER','COMPLEX_CLUSTER']);
  expect(discoverySourceClasses({key:'CUSTOM_1',enabled:true,mapping:{areaType:'ROCKFALL_RECEIVING'}})).toEqual(['MACHINE_BOULDER','ROCKFALL_RECEIVING']);
});
it('omits disabled sources without confusing visibility with configured capabilities',()=>{
  for(const key of ['LIDAR_SCANNER','ESPELEO_PT','OSM_FEATURES','CUSTOM_1'])expect(discoverySourceClasses({key,enabled:false})).toEqual([]);
});
