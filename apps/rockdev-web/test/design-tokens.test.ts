import {describe,it,expect} from 'vitest';
import {rockdevPalette} from '../src/design-tokens.js';
function luminance(hex:string){
  const values=[1,3,5].map(offset=>parseInt(hex.slice(offset,offset+2),16)/255)
    .map(value=>value<=.04045?value/12.92:((value+.055)/1.055)**2.4);
  return values[0]!*.2126+values[1]!*.7152+values[2]!*.0722;
}
function contrast(a:string,b:string){const x=luminance(a),y=luminance(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);}
describe('shared visual contrast',()=>{
  for(const [name,palette] of Object.entries(rockdevPalette)){
    it(`${name}: normal and secondary text remain readable on every content surface`,()=>{
      for(const background of [palette.canvas,palette.surface,palette.raised,palette.muted,palette.selected]){
        expect(contrast(palette.text,background)).toBeGreaterThanOrEqual(4.5);
        expect(contrast(palette.secondary,background)).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrast(palette.primaryText,palette.primary)).toBeGreaterThanOrEqual(4.5);
    });
    it(`${name}: input boundaries and focus are distinguishable`,()=>{
      for(const surface of [palette.surface,palette.raised]){
        expect(contrast(palette.controlBorder,surface)).toBeGreaterThanOrEqual(3);
        expect(contrast(palette.focus,surface)).toBeGreaterThanOrEqual(3);
      }
    });
  }
});
