import {describe,expect,it,vi} from 'vitest';
import {loadLnegSheetLegend} from '../src/lneg-sheet-legend-api.js';

describe('LNEG sheet legend API',()=>{
  it('loads a catalogued sheet and preserves pending review status',async()=>{
    const sheet={code:'34-B',title:'Folha 34-B',year:1982,
      sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/34-B',
      sourcePdf:'https://geoportal.lneg.pt/download/maps/50k/sheets/34-B.pdf',status:'PENDING_REVIEW',legend:null};
    const request=vi.fn(async()=>new Response(JSON.stringify(sheet),{status:200}));
    expect(await loadLnegSheetLegend('34-B',undefined,request)).toEqual(sheet);
    expect(request).toHaveBeenCalledWith('/v4/rockdev/geology/sheets/34-B/legend',expect.any(Object));
    await expect(loadLnegSheetLegend('../secret',undefined,request)).rejects.toThrow();
    expect(request).toHaveBeenCalledTimes(1);
  });
});
