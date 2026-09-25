import {describe,expect,it} from 'vitest';
import {LnegLegendsRequestSchema} from '@topomare/rockdev-contracts';

describe('geology legend URL bounds',()=>{
  it('accepts numeric query strings and rejects inverted or oversized views',()=>{
    expect(LnegLegendsRequestSchema.parse({west:'-8.6',south:'39.9',east:'-8.4',north:'40.1',zoom:'12',page:'2'}))
      .toMatchObject({west:-8.6,south:39.9,east:-8.4,north:40.1,zoom:12,page:2});
    expect(LnegLegendsRequestSchema.safeParse({west:'-8.4',south:'39.9',east:'-8.6',north:'40.1'}).success)
      .toBe(false);
    expect(LnegLegendsRequestSchema.safeParse({west:'-180',south:'-85',east:'180',north:'85'}).success)
      .toBe(false);
  });
});
