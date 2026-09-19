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
it('uses unique solid stage colors and outlines without engine-specific patterns',()=>{
  const stages=['AWAITING_DATA','DOWNLOADING','VALIDATING','PREPARING','QUEUED','SCANNING','WAITING_PUBLICATION','PUBLISHING','PARTIAL','READY','SKIPPED','NO_COVERAGE'] as const;
  const styles=stages.map(stage=>scanCoverageStyle(stage));
  expect(new Set(styles.map(style=>style.color)).size).toBe(stages.length);
  expect(styles.every(style=>!('pattern' in style)&&!('dashed' in style)&&style.borderWidth>=1.5)).toBe(true);
  expect(scanCoverageStyle('READY',{needsAttention:1}).borderColor).toBe('#dc2626');
  expect(scanCoverageStyle('READY',{retrying:1}).borderColor).toBe('#c66a0a');
});
it('keeps commonly confused queue and processing states in separate colour families',()=>{
  expect(scanCoverageStyle('READY').color).toBe('#15803d');
  expect(scanCoverageStyle('PARTIAL').color).toBe('#ea580c');
  expect(scanCoverageStyle('QUEUED').color).toBe('#2563eb');
  expect(scanCoverageStyle('WAITING_PUBLICATION').color).toBe('#eab308');
  expect(scanCoverageStyle('SCANNING').color).toBe('#c026d3');
});
