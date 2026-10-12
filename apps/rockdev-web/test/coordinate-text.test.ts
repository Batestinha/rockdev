import {describe,it,expect} from 'vitest';
import {formatCoordinateLines,parseCoordinateLines} from '../src/coordinate-text.js';

describe('human route coordinates',()=>{
  it('converts latitude-first text to geographic geometry without changing precision',()=>{
    const points:[number,number][]=[[-9.4201007,38.6952001],[120.1234567,-35.7654321],[0,0]];
    expect(formatCoordinateLines(points)).toBe('38.6952001, -9.4201007\n-35.7654321, 120.1234567\n0, 0');
    expect(parseCoordinateLines(formatCoordinateLines(points))).toEqual(points);
    expect(parseCoordinateLines('38.44, -9.10')).toEqual([[-9.1,38.44]]);
  });
  it('handles whitespace, empty optional input and world boundaries',()=>{
    expect(parseCoordinateLines(undefined)).toEqual([]);
    expect(parseCoordinateLines(' \n ')).toEqual([]);
    expect(parseCoordinateLines('90, 180\r\n\n -90, -180 ')).toEqual([[180,90],[-180,-90]]);
  });
  it.each(['120, 38','38, 181','-91, 0','38,',' , -9','1, 2, 3','NaN, 2','Infinity, 2'])
    ('rejects invalid latitude-first text without guessing the order: %s',text=>{
      expect(()=>parseCoordinateLines(text)).toThrow('Route point 1 must be latitude, longitude');
    });
});
