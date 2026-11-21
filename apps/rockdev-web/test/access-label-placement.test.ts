import {describe,expect,it} from 'vitest';
import {LABEL_CLEARANCE_METRES,labelledAccessLines} from '../src/access-label-placement.js';

// 11-21 browser check: two "Acesso Ponta Atlântica" labels drew on top of each other in 3D (Cesium has no symbol collision).
const line=(lineId:string,lon:number,name:string,rank=1)=>({lineId,name,rank,coordinates:[[lon,38.44],[lon+0.0002,38.4402],[lon+0.0004,38.4404]] as [number,number][]});
describe('one 3D label per access name nearby',()=>{
  it('leaves out a same-named label within the clearance, keeping the better-ranked walk\'s',()=>{
    const lines=[line('obsolete',-9.4,'Acesso Ponta Atlântica',2),line('preferred',-9.4005,'Acesso Ponta Atlântica',0)];
    expect([...labelledAccessLines(lines,l=>l.name,l=>l.rank)]).toEqual(['preferred']);
  });
  it('labels different names, and the same name far apart',()=>{
    const far=-9.4+LABEL_CLEARANCE_METRES*2/(111_320*Math.cos(38.44*Math.PI/180));
    const lines=[line('a',-9.4,'Acesso Ponta Atlântica'),line('b',-9.4001,'Acesso Praia'),line('c',far,'Acesso Ponta Atlântica')];
    expect([...labelledAccessLines(lines,l=>l.name,l=>l.rank)].sort()).toEqual(['a','b','c']);
  });
  it('labels nothing for a line with no points or no name',()=>{
    expect(labelledAccessLines([{lineId:'x',coordinates:[]}],()=>'Acesso',()=>0).size).toBe(0);
    expect(labelledAccessLines([line('y',-9.4,'')],l=>l.name,()=>0).size).toBe(0);
  });
});
