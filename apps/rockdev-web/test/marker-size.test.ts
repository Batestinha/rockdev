import {describe,expect,it} from 'vitest';
import {LEGEND_SYMBOL_SIZE,MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '../src/place-artwork.js';
import {legendArtworkBadge,machineCandidateBadge,humanPotentialBadge} from '../src/MapVectorSymbol.js';
import {candidateStatusPresentation,lifecyclePresentation} from '../src/presentation-registry.js';

describe('marker sizes',()=>{
  it('draws Rockdev markers 20% larger, shrinking to the detail size, with selected markers larger again',()=>{
    expect([8,11,13,15,16,18,20].map(zoom=>markerDisplaySize(zoom))).toEqual([53,53,47,42,40,34,34]);
    expect([11,18].map(zoom=>markerDisplaySize(zoom,true))).toEqual([64,41]);
  });
  it('draws marker images large enough that no displayed size upscales them much',()=>{
    expect(markerDisplaySize(22,true)/MARKER_IMAGE_CSS_PIXELS).toBeLessThan(1.26);
    expect(LEGEND_SYMBOL_SIZE).toBe(48);
  });
});

describe('legend badges',()=>{
  it('marks candidate area types as machine candidates and hand-drawn search areas as human places',()=>{
    for(const artwork of ['COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK'] as const)
      expect(legendArtworkBadge(artwork)).toEqual(machineCandidateBadge);
    expect(machineCandidateBadge.color).toBe(candidateStatusPresentation.UNREVIEWED.color);
    expect(legendArtworkBadge('MANUAL_SEARCH_AREA')).toEqual(humanPotentialBadge);
    expect(humanPotentialBadge.color).toBe(lifecyclePresentation.POTENTIAL_UNVISITED.color);
    expect(legendArtworkBadge('BOULDER')).toBeUndefined();
  });
});
