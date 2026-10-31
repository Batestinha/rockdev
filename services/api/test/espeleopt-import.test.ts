import {readFileSync} from 'node:fs';
import {GeographyProfileSchema,geographyContains} from '@topomare/rockdev-contracts';
const profile=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
const contains=(point:readonly [number,number])=>geographyContains(profile.workingArea,point);
import {describe,expect,it} from 'vitest';
import {parseEspeleoPtKml} from '../src/rockdev/espeleopt-import.js';

// Synthetic records in the published export's shape; not copied from the dataset.
const kml=`<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Cavidades e Potenciais</name>
<Folder><name>Cavidades</name>
<Placemark><name>Gruta Exemplo</name><type>cave</type><id_ref>11</id_ref><nome>Gruta Exemplo</nome><sinonimia>Lapa do Teste</sinonimia>
<desenv_3d>120</desenv_3d><desnivel_t/><origem_coord>Fixture</origem_coord><thumb/><Point><coordinates>-8.80000,39.50000,0</coordinates></Point></Placemark>
<Placemark><name>Fora</name><type>cave</type><id_ref>12</id_ref><nome>Fora</nome><Point><coordinates>2.10000,41.40000,0</coordinates></Point></Placemark>
<Placemark><name>Sem coordenadas</name><type>cave</type><id_ref>13</id_ref><nome>Sem coordenadas</nome></Placemark>
<Placemark><name>Gruta Exemplo</name><type>cave</type><id_ref>11</id_ref><nome>Duplicada</nome><Point><coordinates>-8.8,39.5,0</coordinates></Point></Placemark>
</Folder><Folder><name>Potenciais</name>
<Placemark><name>Potencial #4</name><type>hole</type><id_ref>4</id_ref><data_campo>2025-03-23</data_campo><prospetor>Fixture</prospetor><potencial>baixo</potencial><Point><coordinates>-8.75200,39.48420,0</coordinates></Point></Placemark>
</Folder></Document></kml>`;

describe('espeleoPT export',()=>{
  it('maps caves and unexplored prospects to direct boulder leads with their record links',()=>{
    const {records,skipped}=parseEspeleoPtKml(kml,contains);
    expect(skipped).toBe(3);
    expect(records).toEqual([
      {scope:'DIRECT',recordKey:'cave:11',location:{type:'Point',coordinates:[-8.8,39.5]},footprint:null,uncertaintyMetres:25,label:'Gruta Exemplo',
        recordUrl:'https://espeleopt.com/cave.php?id=11',scoreAdjustment:0,details:{developmentMetres:120,alsoKnownAs:'Lapa do Teste',coordinateSource:'Fixture'}},
      {scope:'DIRECT',recordKey:'hole:4',location:{type:'Point',coordinates:[-8.752,39.4842]},footprint:null,uncertaintyMetres:25,label:'Potencial #4',
        recordUrl:null,scoreAdjustment:-.15,details:{prospect:'unexplored',potential:'baixo',fieldVisit:'2025-03-23'}},
    ]);
  });
  it('rejects documents that are not XML',()=>{
    expect(()=>parseEspeleoPtKml('<kml><Document>')).toThrow(/not valid XML/u);
  });
});
