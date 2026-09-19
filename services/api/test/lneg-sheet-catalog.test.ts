import {describe,expect,it} from 'vitest';
import {LnegSheetCatalog} from '../src/rockdev/lneg-sheet-catalog.js';

describe('LNEG sheet catalog',()=>{
  it('tracks published and unpublished mainland sheets including combined sheets',()=>{
    const catalog=new LnegSheetCatalog();
    expect(catalog.count()).toBe(174);
    expect(catalog.publishedCount()).toBe(136);
    expect(catalog.get('25-CD_29-A')?.sourcePdf).toContain('25-CD_29-A.pdf');
    expect(catalog.get('44-CD')?.status).toBe('PENDING_REVIEW');
    expect(catalog.get('03-C')).toMatchObject({status:'UNPUBLISHED',sourcePdf:null,legend:null});
    expect(catalog.get('34-B')?.legend).toBeNull();
    expect(catalog.get('bad')).toBeUndefined();
  });
});
