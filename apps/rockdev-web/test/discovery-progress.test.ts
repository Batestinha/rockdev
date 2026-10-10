import {describe,it,expect} from 'vitest';
import {discoveryCoverageStage,DiscoveryProgressSchema,DiscoveryScanCoveragePropertiesSchema} from '@topomare/rockdev-contracts';
import {discoveryHeadline,scanAreaMessage,scanFailure} from '../src/discovery-progress.js';
import {discoveryCoverageGeoJson} from '../src/discovery-coverage-layer.js';
const counts={total:2,queued:1,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const area=DiscoveryScanCoveragePropertiesSchema.parse({id:'test',stage:'PARTIAL',paused:false,retrying:0,needsAttention:0,updating:false,
  areas:1,scans:counts,lidar:counts,imagery:{...counts,total:0,queued:0,completed:0},lastCompletedAt:null,retryAt:null,failureCode:null,cellAreaSquareMetres:262144,sourceCoverage:{lidar:{measuredAreaSquareMetres:262144,validAreaSquareMetres:131072,processedAreaSquareMetres:65536,sourceRevisions:[],sourcesTruncated:false},imagery:{measuredAreaSquareMetres:0,validAreaSquareMetres:null,processedAreaSquareMetres:null,sourceRevisions:[],sourcesTruncated:false}},center:[-8,39]});
describe('discovery lifecycle presentation',()=>{
  it('distinguishes download worker, dependency and provider failures without promising an unscheduled retry',()=>{
    expect(scanFailure('internal_failure')).toContain('administrator must review');
    expect(scanFailure('dependency_identity_http_503')).toContain('service required');
    expect(scanFailure('provider_timeout')).toContain('reached reliably');
    expect(scanFailure('invalid_response')).toContain('expected format');
    for(const code of ['internal_failure','dependency_platform_http_503','provider_timeout','dgt_failed'])
      expect(scanFailure(code)).not.toContain('resume automatically');
  });
  it('keeps unmeasured source area unknown and candidate facts separate',()=>{
    expect(scanAreaMessage({...area,scans:{...counts,total:0}})).toContain('Not scanned yet');
    expect(scanAreaMessage(area)).toContain('field confirmation');
    expect(discoveryCoverageStage(area,'LIDAR')).toBe('PARTIAL');
    const done={...area,lidar:{...counts,queued:0},sourceCoverage:{...area.sourceCoverage,lidar:{...area.sourceCoverage.lidar,processedAreaSquareMetres:131072}}};
    expect(discoveryCoverageStage(done,'LIDAR')).toBe('PARTIAL');
    expect(discoveryCoverageStage({...done,sourceCoverage:{...done.sourceCoverage,lidar:{...done.sourceCoverage.lidar,
      validAreaSquareMetres:262144,processedAreaSquareMetres:262144}}},'LIDAR')).toBe('READY');
    expect(discoveryCoverageStage(done,'COMBINED')).toBe('PARTIAL');
    expect(discoveryCoverageStage({...done,sourceCoverage:{...done.sourceCoverage,lidar:{...done.sourceCoverage.lidar,validAreaSquareMetres:0,processedAreaSquareMetres:0}}},'LIDAR')).toBe('NO_COVERAGE');
  });
  it('reports layers ready after publication even when the source has nodata holes',()=>{
    const finished={...area,lidar:{...counts,total:1,queued:0},sourceCoverage:{...area.sourceCoverage,lidar:{...area.sourceCoverage.lidar,processedAreaSquareMetres:131072}}};
    expect(discoveryCoverageStage(finished)).toBe('READY');
    expect(discoveryCoverageStage({...finished,awaitingData:true})).toBe('PARTIAL');
    expect(discoveryCoverageStage({...finished,publications:{...finished.publications,lidar:{pending:1,running:0}}})).toBe('WAITING_PUBLICATION');
    expect(discoveryCoverageStage({...finished,publications:{...finished.publications,lidar:{pending:1,running:1}}})).toBe('PUBLISHING');
  });
  it('does not turn queued work into running activity',()=>{
    const p=DiscoveryProgressSchema.parse({schemaVersion:5,contract:'topomare.rockdev.discovery-progress.v5',generatedAt:'2026-09-16T00:00:00Z',
      paused:false,priority:10,scans:counts,lidar:counts,imagery:counts,acquisition:{total:1,awaiting:1,downloading:0,preparing:0,registered:0,unavailable:0,retrying:0,needsAttention:0},
      lastProgressAt:null,resultsRevision:'1',active:[],recent:[],problems:[],plans:[]});
    expect(discoveryHeadline(p)).toBe('Waiting for a worker');expect(discoveryHeadline({...p,paused:true})).toContain('paused');
    expect(discoveryHeadline({...p,automaticProgressionPaused:true})).toBe('Automatic progression paused');
    expect(DiscoveryProgressSchema.parse({...p,schemaVersion:6,contract:'topomare.rockdev.discovery-progress.v6',automaticProgressionPaused:true}).automaticProgressionPaused).toBe(true);
    expect(discoveryCoverageGeoJson(undefined,false,true).features).toHaveLength(0);
  });
  it('shows a current download over earlier processed results in every source view',()=>{
    const downloading={...area,stage:'DOWNLOADING' as const};
    for(const mode of ['COMBINED','LIDAR','VISUAL'] as const)expect(discoveryCoverageStage(downloading,mode)).toBe('DOWNLOADING');
    expect(discoveryCoverageStage({...downloading,stage:'VALIDATING'})).toBe('VALIDATING');
    expect(scanAreaMessage({...downloading,stage:'AWAITING_DATA'})).toContain('have not arrived');
    expect(scanAreaMessage({...downloading,stage:'PREPARING'})).toContain('files are downloaded');
  });
});
