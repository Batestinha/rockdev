import {describe,expect,it} from 'vitest';
import {lifecyclePresentation,candidatePresentation} from '../src/presentation-registry.js';
import {tagInk} from '../src/AccessibleTag.js';

function luminance(color:string){
  const rgb=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16)/255)
    .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4);
  return .2126*rgb[0]!+.7152*rgb[1]!+.0722*rgb[2]!;
}
describe('readable stage tag text',()=>{
  it('meets normal-text contrast for every current and retained stage color',()=>{
    for(const {color} of [...Object.values(lifecyclePresentation),...Object.values(candidatePresentation)]){
      const ink=tagInk(color)!;
      const [lo,hi]=[luminance(color),luminance(ink)].sort((a,b)=>a-b);
      expect((hi!+.05)/(lo!+.05),color).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('keeps Ant preset colors under the shared theme',()=>{
    expect(tagInk('green')).toBeUndefined();
  });
});
