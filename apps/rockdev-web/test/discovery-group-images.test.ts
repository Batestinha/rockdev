import {MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '../src/place-artwork.js';
import {describe,expect,it} from 'vitest';
import {DISCOVERY_CLUSTER_LAYERS,DISCOVERY_CLUSTER_SOURCES,discoveryClusterFamily,discoveryClusterIconSize} from '../src/discovery-group-images.js';
import {SEARCH_AREA_HIT_LAYER_IDS,DETECTOR_CANDIDATE_HIT_LAYER_IDS} from '../src/site-map-policy.js';

describe('discovery clusters (user, 2026-11-13)',()=>{
  it('keeps search areas and opportunities in separate sources, layers and hit lists',()=>{
    expect(DISCOVERY_CLUSTER_SOURCES.SEARCH_AREA).not.toBe(DISCOVERY_CLUSTER_SOURCES.OPPORTUNITY);
    expect(discoveryClusterFamily('rockdev-search-areas')).toBe('SEARCH_AREA');
    expect(discoveryClusterFamily('rockdev-detector-candidates')).toBe('OPPORTUNITY');
    expect(discoveryClusterFamily('rockdev-places')).toBeUndefined();
    expect(Object.values(DISCOVERY_CLUSTER_LAYERS)).toEqual(['rockdev-search-area-clusters','rockdev-detector-clusters']);
    expect(SEARCH_AREA_HIT_LAYER_IDS.some(id=>(DETECTOR_CANDIDATE_HIT_LAYER_IDS as readonly string[]).includes(id))).toBe(false);
  });
  it('draws clusters at the place marker size whatever their selection',()=>{
    expect(JSON.stringify(discoveryClusterIconSize)).not.toContain('selected');
    const stops=(discoveryClusterIconSize as unknown[]).slice(3) as number[];
    expect(stops.filter((_,i)=>i%2===0)).toEqual([8,15]);
    for(let i=0;i<stops.length;i+=2)expect(stops[i+1]!*MARKER_IMAGE_CSS_PIXELS).toBeCloseTo(markerDisplaySize(stops[i]!),5);
  });
});
