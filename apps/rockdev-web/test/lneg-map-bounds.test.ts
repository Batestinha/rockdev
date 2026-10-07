import {describe,it,expect} from 'vitest';
import {canListLnegMaps} from '../src/lneg-map-api.js';
describe('bounded geology legend queries',()=>{
  it('accepts regional views including fractional Google zoom metadata',()=>{
    const viewport={west:-9.2,south:38.2,east:-8.9,north:38.8,zoom:14.3};
    expect(canListLnegMaps(viewport)).toBe(true);
  });
  it('does not send an over-wide Google or world viewport to the bounded API',()=>{
    expect(canListLnegMaps({west:-40,south:15,east:15,north:65})).toBe(false);
    expect(canListLnegMaps({west:-180,south:-85,east:180,north:85})).toBe(false);
    expect(canListLnegMaps({west:NaN,south:38,east:-8,north:39})).toBe(false);
  });
});
