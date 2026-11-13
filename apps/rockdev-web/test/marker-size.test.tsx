import {describe,expect,it} from 'vitest';
import {LEGEND_SYMBOL_SIZE,MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '../src/place-artwork.js';
import {renderToStaticMarkup} from 'react-dom/server';
import {MapVectorSymbol} from '../src/MapVectorSymbol.js';

describe('marker sizes',()=>{
  it('matches the legend at every map zoom and keeps selected markers 20% larger',()=>{
    expect([8,11,13,15,16,18,20].map(zoom=>markerDisplaySize(zoom))).toEqual(Array(7).fill(LEGEND_SYMBOL_SIZE));
    expect([11,18].map(zoom=>markerDisplaySize(zoom,true))).toEqual(Array(2).fill(Math.round(LEGEND_SYMBOL_SIZE*1.2)));
  });
  it('draws marker images large enough that no displayed size upscales them much',()=>{
    expect(markerDisplaySize(22,true)/MARKER_IMAGE_CSS_PIXELS).toBeLessThan(1.05);
    expect(LEGEND_SYMBOL_SIZE).toBe(44);
  });
});

describe('legend badges',()=>{
  it('badges every opportunity and keeps search areas without badges (user, 2026-11-13)',()=>{
    for(const kind of ['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA'] as const)
      expect(renderToStaticMarkup(<MapVectorSymbol kind={kind}/>)).not.toContain('<text');
    for(const kind of ['COMPLEX_CLUSTER','ROCKFALL_RECEIVING','EXPOSED_BEDROCK','MACHINE_BOULDER','MACHINE_CLIFF'] as const){
      const html=renderToStaticMarkup(<MapVectorSymbol kind={kind}/>);
      expect(html).toContain('data-badge="opportunity"');expect(html).toContain('>?</text>');
    }
    expect(renderToStaticMarkup(<MapVectorSymbol kind="BOULDER_SEARCH_AREA"/>)).toContain('data-role="SEARCH"');
    expect(renderToStaticMarkup(<MapVectorSymbol kind="EXPOSED_BEDROCK"/>)).toContain('data-role="OPPORTUNITY"');
  });
});
