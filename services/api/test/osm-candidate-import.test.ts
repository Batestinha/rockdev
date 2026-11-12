import {readFileSync} from 'node:fs';
import {GeographyProfileSchema,geographyContains} from '@topomare/rockdev-contracts';
const profile=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
const contains=(point:readonly [number,number])=>geographyContains(profile.workingArea,point);
import {describe,expect,it} from 'vitest';
import {CLIFF_STRETCH_METRES,cliffStretches,osmCandidateRecords} from '../src/rockdev/osm-candidate-import.js';
import {discoverySourceClasses} from '../src/rockdev/discovery-source-classes.js';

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
  it('turns mapped cliffs into cliff opportunities: equal stretches of at most 250 m, each at its middle (user, 2026-11-12)',()=>{
    // About 1 km of sea cliff near Cabo da Roca, a 60 m road cut, a 5 m scrap, a relation outline and one in Spain.
    const coast=[[-9.5005,38.7804],[-9.5005,38.7894]],cut=[[-9.4,38.8],[-9.4,38.80054]];
    const {records,skipped}=osmCandidateRecords([
      line('way/10',{natural:'cliff',name:'Falésia do Cabo'},{type:'LineString',coordinates:coast}),
      line('way/11',{natural:'cliff',height:'12'},{type:'LineString',coordinates:cut}),
      line('way/12',{natural:'cliff'},{type:'LineString',coordinates:[[-9.3,38.7],[-9.3,38.70004]]}),
      line('relation/13',{natural:'cliff'},{type:'MultiLineString',coordinates:[[[-8.9,38.5],[-8.9,38.5009]]]}),
      line('way/14',{natural:'cliff'},{type:'LineString',coordinates:[[2.1,41.4],[2.1,41.401]]}),
      line('node/15',{natural:'cliff'},{type:'Point',coordinates:[-8,40]}),
    ],contains);
    const coastal=records.filter(r=>r.recordKey.startsWith('way/10#'));
    expect(coastal).toHaveLength(4);
    expect(coastal.every(r=>r.scope==='CLIFF'&&r.label==='Falésia do Cabo'&&r.recordUrl==='https://www.openstreetmap.org/way/10')).toBe(true);
    expect(records.find(r=>r.recordKey==='way/11#0')).toMatchObject({scope:'CLIFF',label:'Falésia',details:{natural:'cliff',height:'12'}});
    expect(records.some(r=>r.recordKey==='relation/13#0')).toBe(true);
    expect(records.some(r=>r.recordKey.startsWith('way/12')||r.recordKey.startsWith('way/14'))).toBe(false);
    expect(skipped).toEqual({territory:1,size:1,tag:1,invalid:0});
    // Each stretch starts where the last ended, stays within the bound, and its point lies on it.
    const stretches=cliffStretches(coast as [number,number][]);
    expect(stretches).toHaveLength(4);
    expect(stretches[0]!.line[0]).toEqual([-9.5005,38.7804]);expect(stretches.at(-1)!.line.at(-1)).toEqual([-9.5005,38.7894]);
    for(let i=1;i<stretches.length;i++)expect(stretches[i]!.line[0]).toEqual(stretches[i-1]!.line.at(-1));
    const length=(l:[number,number][])=>Math.abs(l.at(-1)![1]-l[0]![1])*110_540;
    expect(stretches.every(s=>length(s.line)<=CLIFF_STRETCH_METRES.maximum+1&&s.middle[0]===-9.5005)).toBe(true);
  });
  it('advertises cliffs among the OpenStreetMap source classes',()=>{
    expect(discoverySourceClasses({key:'OSM_FEATURES',enabled:true})).toEqual(expect.arrayContaining(['MACHINE_BOULDER','EXPOSED_BEDROCK','MACHINE_CLIFF']));
  });
});
