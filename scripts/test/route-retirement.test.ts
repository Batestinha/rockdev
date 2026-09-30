import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import {RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema} from '@topomare/rockdev-contracts';
import {prepareTrailRoutingRetirement} from '../prepare-trail-routing-retirement.js';

const previous=RockdevGeospatialDeploymentV4Schema.parse(JSON.parse(await readFile(
  new URL('../tests/discovery-geospatial-fixture.json',import.meta.url),'utf8')));
describe('append-only trail graph retirement',()=>{
  it('keeps trails and signed source evidence while removing graph bindings',()=>{
    const result=prepareTrailRoutingRetirement(previous,'2026-09-30T01:00:00Z');
    expect(RockdevGeospatialDeploymentV5Schema.parse(result)).toEqual(result);
    expect(result.catalog.sources.some(source=>source.role==='TRAIL_OVERLAY')).toBe(true);
    expect(result.catalog.trailRoutingGraph).toBeUndefined();
    expect(result.retiredArtifacts.length).toBeGreaterThan(0);
    expect(result.artifacts.some(artifact=>result.retiredArtifacts.some(old=>old.artifactId===artifact.artifactId))).toBe(false);
    expect(RockdevGeospatialDeploymentV5Schema.safeParse({...result,retiredArtifacts:[]}).success).toBe(false);
  });
});
