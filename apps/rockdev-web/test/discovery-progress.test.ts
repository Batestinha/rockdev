import {describe,it,expect} from 'vitest';
import {DiscoveryProgressSchema,DiscoveryCoveragePropertiesSchema} from '@topomare/rockdev-contracts';
import {discoveryHeadline,scanAreaMessage} from '../src/discovery-progress.js';
import {discoveryCoverageGeoJson} from '../src/discovery-coverage-layer.js';
const counts={total:2,queued:1,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const area=DiscoveryCoveragePropertiesSchema.parse({id:'test',stage:'PARTIAL',paused:false,retrying:0,needsAttention:0,updating:false,
  areas:1,scans:counts,lidar:counts,imagery:{...counts,total:0,queued:0,completed:0},lastCompletedAt:null,retryAt:null,failureCode:null,candidateCount:0,center:[-8,39]});
describe('discovery lifecycle presentation',()=>{
  it('distinguishes missing scans, empty completed results and filters',()=>{
    expect(scanAreaMessage({...area,scans:{...counts,total:0}})).toContain('Not scanned yet');
    expect(scanAreaMessage(area)).toContain('does not establish');
    expect(scanAreaMessage({...area,candidateCount:null})).not.toContain('no current candidates');
    expect(scanAreaMessage({...area,candidateCount:4},0,true)).toContain('filters');
    expect(scanAreaMessage({...area,updating:true,scans:{...counts,completed:0}})).toContain('Completed scans');
  });
  it('does not turn queued work into running activity',()=>{
    const p=DiscoveryProgressSchema.parse({schemaVersion:5,contract:'topomare.rockdev.discovery-progress.v5',generatedAt:'2026-09-16T00:00:00Z',
      paused:false,priority:10,scans:counts,lidar:counts,imagery:counts,acquisition:{total:1,awaiting:1,downloading:0,preparing:0,registered:0,unavailable:0,retrying:0,needsAttention:0},
      lastProgressAt:null,resultsRevision:'1',active:[],recent:[],problems:[],plans:[]});
    expect(discoveryHeadline(p)).toBe('Waiting for a worker');expect(discoveryHeadline({...p,paused:true})).toContain('paused');
    expect(discoveryCoverageGeoJson(undefined,false,true).features).toHaveLength(0);
  });
});
