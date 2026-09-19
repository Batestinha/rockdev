import {describe,expect,it} from 'vitest';
import {LnegSheetLegendVersionSchema,LnegSheetLegendResponseSchema} from '../src/lneg-sheet-legend.js';

const sha='a'.repeat(64);
const version={code:'34-B',version:1,sourcePdfSha256:sha,rights:{expression:'CC BY 4.0',evidenceUrl:'https://example.test/rights',reviewedBy:'Reviewer'},
  reviewedBy:'Geologist',reviewedAt:'2026-09-19T12:00:00Z',sourceSymbolCount:1,entries:[{symbolId:'Q',category:'UNIT',
    originalPt:'Areias',english:'Sands',symbolDescriptionPt:'Amarelo',symbolDescriptionEn:'Yellow',unitId:'Q'}]};
describe('reviewed LNEG sheet legend',()=>{
  it('activates only fully reviewed source symbols with rights evidence',()=>{
    expect(LnegSheetLegendVersionSchema.parse(version).entries).toHaveLength(1);
    expect(LnegSheetLegendVersionSchema.safeParse({...version,sourceSymbolCount:2}).success).toBe(false);
    expect(LnegSheetLegendVersionSchema.safeParse({...version,rights:{...version.rights,expression:''}}).success).toBe(false);
    expect(LnegSheetLegendVersionSchema.safeParse({...version,entries:[version.entries[0],version.entries[0]],sourceSymbolCount:2}).success).toBe(false);
  });
  it('distinguishes catalogued sheet from verified interpretation',()=>{
    expect(LnegSheetLegendResponseSchema.parse({code:'34-B',title:'Folha 34-B',year:1982,
      sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/34-B',
      sourcePdf:'https://geoportal.lneg.pt/download/maps/50k/sheets/34-B.pdf',
      status:'PENDING_REVIEW',legend:null}).status).toBe('PENDING_REVIEW');
    expect(LnegSheetLegendResponseSchema.parse({code:'03-C',title:'Folha 03-C',year:null,
      sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/03-C',
      sourcePdf:null,status:'UNPUBLISHED',legend:null}).status).toBe('UNPUBLISHED');
  });
});
