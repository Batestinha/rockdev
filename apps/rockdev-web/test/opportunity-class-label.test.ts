import {expect,it} from 'vitest';
import type {DiscoverySources} from '@topomare/rockdev-contracts';
import {opportunityClassLabel} from '../src/opportunity-class-label.js';
import {mapVectorKindGroups,toggleMapVectorGroup} from '../src/map-vector-filter.js';
import {clusterCountLabel} from '../src/opportunity-cluster-images.js';
const source=(key:string,label:string,candidateClasses:string[],enabled=true)=>({key,label,candidateClasses,enabled});
const catalogue=(sources:unknown[])=>({schemaVersion:1,sources} as DiscoverySources);
it('derives class membership from current source metadata, including new and disabled sources',()=>{
  const sources=catalogue([source('ESPELEO_PT','Cave inventory',['MACHINE_BOULDER']),source('OSM_FEATURES','OpenStreetMap',['MACHINE_BOULDER','EXPOSED_BEDROCK']),
    source('LIDAR_SCANNER','Scanner',['MACHINE_BOULDER','COMPLEX_CLUSTER']),source('CUSTOM_1','Survey 2026',['COMPLEX_CLUSTER']),source('CUSTOM_2','Disabled',['MACHINE_BOULDER'],false)]);
  expect(opportunityClassLabel('MACHINE_BOULDER','Boulder',sources).short).toBe('Boulder · LiDAR, OSM, espeleopt');
  expect(opportunityClassLabel('EXPOSED_BEDROCK','Exposed Bedrock',sources).short).toBe('Exposed Bedrock · OSM');
  expect(opportunityClassLabel('COMPLEX_CLUSTER','Rock clusters',sources).short).toBe('Rock clusters · LiDAR, Survey 2026');
  expect(opportunityClassLabel('ROCKFALL_RECEIVING','Rockfall receiving areas',sources).short).toBe('Rockfall receiving areas');
});
it('truncates long lists while retaining every source in the full accessible label',()=>{
  const sources=catalogue(Array.from({length:12},(_,i)=>source('CUSTOM_'+i,'Source '+i,['MACHINE_BOULDER'])));
  const label=opportunityClassLabel('MACHINE_BOULDER','Boulder',sources,30);
  expect(label.short.length).toBeLessThan(42);expect(label.short).toMatch(/\+\d+$/u);
  expect(label.full).toContain('Source 11');expect(label.full).toContain('Source 0');
});
it('keeps imports accessible through the hand-created search-area filter',()=>{
  expect(mapVectorKindGroups.some(g=>g.id==='UNCLASSIFIED')).toBe(false);
  const group=mapVectorKindGroups.find(g=>g.id==='MANUAL_SEARCH_AREA')!;
  expect(group.kinds).toEqual(['UNCLASSIFIED','MANUAL_SEARCH_AREA']);
  expect(toggleMapVectorGroup(['BOULDER'],group.kinds,true)).toEqual(['BOULDER','UNCLASSIFIED','MANUAL_SEARCH_AREA']);
});
it('keeps cluster counts readable at the abbreviation boundaries',()=>{
  expect([2,58,999,1000,1250,10000].map(clusterCountLabel)).toEqual(['2','58','999','1k','1.3k','10k']);
});
