import {describe,expect,it} from 'vitest';
import {candidateImportSources} from '../src/rockdev/discovery-candidate-support.js';

const espeleo={pipeline:'ESPELEO_PT',label:'Lapa do Lobo',recordUrl:'https://espeleopt.com/cave.php?id=11',attribution:'espeleoPT',details:{name:'Lapa do Lobo'}};
const osm={pipeline:'OSM_FEATURES',label:'Lapa do Lobo',recordUrl:null,attribution:'© OpenStreetMap contributors (ODbL)',details:{natural:'cave_entrance'}};

describe('candidate import sources',()=>{
  it('keeps one current record for every pipeline on the object',()=>{
    expect(candidateImportSources([
      {id:'espeleo',origin:espeleo},
      {id:'osm',origin:osm},
      {id:'again',origin:espeleo},
      {id:'broken',origin:{pipeline:'OSM_FEATURES'}},
    ])).toEqual([
      {candidateId:'espeleo',origin:espeleo},
      {candidateId:'osm',origin:osm},
    ]);
  });
});
