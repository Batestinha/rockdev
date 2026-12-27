import {describe,expect,it} from 'vitest';
import {LEGEND_SYMBOL_SIZE,MARKER_IMAGE_CSS_PIXELS,markerDisplaySize} from '../src/place-artwork.js';
import {renderToStaticMarkup} from 'react-dom/server';
import {MapVectorSymbol} from '../src/MapVectorSymbol.js';

describe('marker sizes',()=>{
  it('grows to the legend size and keeps selected markers 20% larger',()=>{
    for(const [zoom,size] of [[7,32],[8,32],[9,34],[10,36],[13,40],[14,42],[15,44],[20,44]] as const){
      expect(markerDisplaySize(zoom)).toBe(size);
      expect(markerDisplaySize(zoom,true)).toBeCloseTo(size*1.2);
    }
    expect(markerDisplaySize(15)).toBe(LEGEND_SYMBOL_SIZE);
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
      expect(html.match(/data-badge="lead"/g)).toHaveLength(1);
      expect(html).not.toContain('data-badge="status"');
    }
    expect(renderToStaticMarkup(<MapVectorSymbol kind="BOULDER_SEARCH_AREA"/>)).toContain('data-role="SEARCH"');
    expect(renderToStaticMarkup(<MapVectorSymbol kind="EXPOSED_BEDROCK"/>)).toContain('data-role="OPPORTUNITY"');
  });
});
