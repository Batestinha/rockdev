import {describe,expect,it} from 'vitest';
import {LEGEND_SYMBOL_SIZE,MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '../src/place-artwork.js';
import {legendArtworkBadge,machineCandidateBadge,humanPotentialBadge} from '../src/MapVectorSymbol.js';
import {candidateStatusPresentation,lifecyclePresentation} from '../src/presentation-registry.js';

describe('marker sizes',()=>{
  it('matches the legend at every map zoom and keeps selected markers 20% larger',()=>{
    expect([8,11,13,15,16,18,20].map(zoom=>markerDisplaySize(zoom))).toEqual(Array(7).fill(LEGEND_SYMBOL_SIZE));
    expect([11,18].map(zoom=>markerDisplaySize(zoom,true))).toEqual(Array(2).fill(Math.round(LEGEND_SYMBOL_SIZE*1.2)));
  });
  it('draws marker images large enough that no displayed size upscales them much',()=>{
    expect(markerDisplaySize(22,true)/MARKER_IMAGE_CSS_PIXELS).toBeLessThan(1.05);
    expect(LEGEND_SYMBOL_SIZE).toBe(64);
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
