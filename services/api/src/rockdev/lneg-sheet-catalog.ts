import {LnegSheetCodeSchema,LnegSheetLegendResponseSchema,LnegSheetLegendVersionSchema,
  type LnegSheetLegendResponse,type LnegSheetLegendVersion} from '@topomare/rockdev-contracts';
import {lnegSheetInventory} from './lneg-sheet-inventory.js';
import {lnegReviewedLegends} from './lneg-reviewed-legends.js';

export class LnegSheetCatalog {
  private readonly sheets=new Map<string,LnegSheetLegendResponse>();
  constructor(rawReviewed:readonly unknown[]=lnegReviewedLegends){
    const reviewed=new Map<string,LnegSheetLegendVersion>();
    for(const raw of rawReviewed){
      const version=LnegSheetLegendVersionSchema.parse(raw);
      if(reviewed.has(version.code))throw new Error(`Duplicate active LNEG legend: ${version.code}`);
      reviewed.set(version.code,version);
    }
    for(const sheet of lnegSheetInventory.sheets){
      if(this.sheets.has(sheet.code))throw new Error(`Duplicate LNEG sheet: ${sheet.code}`);
      const legend=reviewed.get(sheet.code)??null;
      if(legend&&!sheet.published)throw new Error(`Unpublished LNEG sheet has a reviewed legend: ${sheet.code}`);
      this.sheets.set(sheet.code,LnegSheetLegendResponseSchema.parse({code:sheet.code,title:sheet.title,year:sheet.year,
        sourcePage:sheet.sourcePage,sourcePdf:sheet.sourcePdf,
        status:!sheet.published?'UNPUBLISHED':legend?'REVIEWED':'PENDING_REVIEW',legend}));
    }
    if(this.sheets.size!==174)throw new Error('LNEG sheet inventory is incomplete');
    for(const code of reviewed.keys())if(!this.sheets.has(code))throw new Error(`Legend has unknown sheet: ${code}`);
  }
  count(){return this.sheets.size;}
  publishedCount(){return [...this.sheets.values()].filter(sheet=>sheet.sourcePdf!==null).length;}
  get(code:string){
    if(!LnegSheetCodeSchema.safeParse(code).success)return undefined;
    return this.sheets.get(code);
  }
  list(){return [...this.sheets.values()].map(({code,title,year,status})=>({code,title,year,status}));}
}
