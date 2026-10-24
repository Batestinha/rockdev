import {readFileSync} from 'node:fs';
import {GeographyProfileSchema,geographyContains} from '@topomare/rockdev-contracts';
const profile=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
const contains=(point:readonly [number,number])=>geographyContains(profile.workingArea,point);
import {describe,expect,it} from 'vitest';
import {osmCandidateRecords} from '../src/rockdev/osm-candidate-import.js';

const square=(lng:number,lat:number,degrees:number)=>[[[lng,lat],[lng+degrees,lat],[lng+degrees,lat+degrees],[lng,lat+degrees],[lng,lat]]];
const line=(id:string,properties:Record<string,string>,geometry:unknown)=>JSON.stringify({type:'Feature',id,properties,geometry});

describe('OSM rock and cave candidates',()=>{
  it('presents stones, rocks and cave entrances as boulder leads and bare rock as exposed bedrock',()=>{
    const {records,skipped}=osmCandidateRecords([
      line('node/1',{natural:'stone',name:'Pedra Bolideira'},{type:'Point',coordinates:[-7.6,41.7]}),
      line('node/2',{natural:'cave_entrance'},{type:'Point',coordinates:[-8.8,39.5]}),
      line('way/3',{natural:'rock'},{type:'MultiPolygon',coordinates:[square(-8.1,40.1,.0002)]}),
      line('way/4',{natural:'bare_rock'},{type:'MultiPolygon',coordinates:[square(-8.2,40.2,.002)]}),
      line('way/5',{natural:'bare_rock'},{type:'MultiPolygon',coordinates:[square(-8.3,40.3,.00005)]}),
      line('node/6',{natural:'stone'},{type:'Point',coordinates:[2.1,41.4]}),
      line('node/7',{natural:'peak'},{type:'Point',coordinates:[-8,40]}),
      '',
    ],contains);
    expect(records.map(r=>[r.recordKey,r.scope,r.label,r.scope==='AREA'?r.areaType:null])).toEqual([
      ['node/1','DIRECT','Pedra Bolideira',null],['node/2','DIRECT','Gruta',null],['way/3','DIRECT','Rocha',null],['way/4','AREA','Rocha exposta','EXPOSED_BEDROCK']]);
    expect(records[0]).toMatchObject({recordUrl:'https://www.openstreetmap.org/node/1',footprint:null,uncertaintyMetres:10,details:{natural:'stone',name:'Pedra Bolideira'}});
    expect(records[2]!.footprint?.type).toBe('Polygon');
    expect(skipped).toEqual({territory:1,size:1,tag:1,invalid:0});
  });
});
