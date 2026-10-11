import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe,it,expect} from 'vitest';
import {outdoorLabelPoint} from '../lib/outdoor-label-point.js';
import {classifyOutdoorSequence} from '../build-outdoor-display.js';

describe('outdoor polygon detail',()=>{
  it('places a label inside a concave polygon while excluding its hole',()=>{
    const point=outdoorLabelPoint([[[[0,0],[10,0],[10,10],[0,10],[0,0]],[[3,3],[3,7],[7,7],[7,3],[3,3]]]])!;
    expect(point[0]>0&&point[0]<10&&point[1]>0&&point[1]<10).toBe(true);
    expect(point[0]>3&&point[0]<7&&point[1]>3&&point[1]<7).toBe(false);
  });
  it('includes area POIs and protected-area outlines without turning ordinary woodland into POIs',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-outdoor-sequence-'));
    try{
      const geometry={type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,1],[0,0]]]};
      const properties=[{amenity:'parking'},{natural:'wood'},{boundary:'protected_area',leisure:'nature_reserve'}];
      await writeFile(join(root,'input'),properties.map((p,i)=>JSON.stringify({type:'Feature',id:String(i),properties:p,geometry})).join('\n'));
      const result=await classifyOutdoorSequence(join(root,'input'),join(root,'output'));
      expect(result.counts).toMatchObject({pois:2,landcover:2,boundaries:1});
      const features=(await readFile(join(root,'output'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
      expect(features.find(f=>f.properties.amenity==='parking').geometry.type).toBe('Point');
      expect(features.find(f=>f.tippecanoe.layer==='boundaries').geometry.type).toBe('MultiLineString');
    }finally{await rm(root,{recursive:true,force:true});}
  });
});
