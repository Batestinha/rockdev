import {it,expect} from 'vitest';
import {discoveryGridLines,scanCoverageStyle} from '../src/discovery-coverage-layer.js';
it('draws the shared boundary of adjacent cells once, regardless of lifecycle colours',()=>{
  const cells:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[
    {type:'Feature',geometry:{type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1],[0,0]]]},properties:{stage:'SCANNED'}},
    {type:'Feature',geometry:{type:'Polygon',coordinates:[[[1,0],[2,0],[2,1],[1,1],[1,0]]]},properties:{stage:'QUEUED'}},
  ]};
  expect(discoveryGridLines(cells).features).toHaveLength(7);
  cells.features[0]!.properties!.stage='SCANNING';
  expect(discoveryGridLines(cells).features).toHaveLength(7);
});
it('preserves completed, active and queued distinctions while paused or stale',()=>{
  for(const options of [{},{paused:true},{stale:true}]) {
    const styles=(['SCANNED','SCANNING','QUEUED'] as const).map(stage=>scanCoverageStyle(stage,options));
    expect(new Set(styles.map(s=>s.color)).size).toBe(3);
    expect(styles.every(s=>s.opacity>=0.15)).toBe(true);
  }
});
