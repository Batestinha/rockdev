import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {ExplorerProvider} from '@topomare/rockexplorer';
import type {DiscoverySources} from '@topomare/rockdev-contracts';
import {MapKey,type MapKeyContent} from '../src/MapKey.js';
import {LanguageProvider,useLanguage} from '../src/language.js';
import {mapVectorKinds,mapVectorStages} from '../src/map-vector-filter.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const content:MapKeyContent={places:true,candidates:true,kinds:mapVectorKinds,stages:mapVectorStages,approaches:true,osmTrails:false,rockdevTrails:false,roads:false,viaFerratas:false,officialRoutes:false,
  outdoor:false,pois:false,rasters:[],scanCoverage:true,containerColors:{REGION:'#A855F7',AREA:'#22D3EE',SECTOR:'#F4511E'},
  onKinds:()=>{},onStages:()=>{},parkingToggle:{checked:true,onChange(){}},approachesToggle:{checked:false,onChange(){}}};
const sources={schemaVersion:1,sources:[{key:'LIDAR_SCANNER',label:'Scanner',enabled:true,candidateClasses:['MACHINE_CLIFF']}]} as DiscoverySources;
function LocalizedKey({change}:{change:Partial<MapKeyContent>}){
  const {t,dateLocale}=useLanguage();
  return createElement(ExplorerProvider,{t,locale:dateLocale,children:createElement(MapKey,{open:true,onOpenChange(){},content:{...content,sources,...change}})});
}
const render=(change:Partial<MapKeyContent>={},language:'en'|'pt'='en')=>{publishPreferences({language});
  return renderToStaticMarkup(createElement(LanguageProvider,{children:createElement(LocalizedKey,{change})}));};

describe('Rockdev map legend',()=>{
  it('offers independent negative-lead toggles and no successful or archived visibility control',()=>{
    const html=render({bustedSearchAreas:{checked:false,onChange(){}},bustedOpportunities:{checked:true,onChange(){}}});
    expect(html).toContain('aria-label="Show busted search areas"');expect(html).toContain('aria-label="Show busted opportunities"');
    for(const artwork of ['BOULDER_SEARCH_AREA','CLIFF_SEARCH_AREA','MACHINE_BOULDER','MACHINE_CLIFF'])expect(html).toContain(`data-artwork="${artwork}" data-role="${artwork.endsWith('SEARCH_AREA')?'SEARCH':'OPPORTUNITY'}" data-busted="true"`);
    expect(html).not.toContain('Show successfully consumed');expect(html).not.toContain('Show Archived');
  });
  it('builds the shared places and lifecycle sections, with opportunities between them and scan coverage last',()=>{
    const html=render();
    const order=['data-legend-section="places"','data-legend-kind="BOULDER"','data-legend-kind="CLIFF"','data-artwork="CLIFF"','data-legend-kind="CLIMBING_FACILITY"','data-legend-kind="SECTOR"','data-artwork="PARKING"','Approach path · Rockdev','data-legend-rings="true"','Container marker behavior',
      'data-legend-section="search-areas"','Boulder search area','data-legend-section="opportunities"','Rock cluster','data-legend-section="lifecycle"','data-legend-section="scan"'];
    const positions=order.map(label=>html.indexOf(label));
    expect(positions.every(index=>index>=0)).toBe(true);expect(positions).toEqual([...positions].sort((a,b)=>a-b));
    expect(html).toContain('data-container-boundary="SECTOR"');expect(html).toContain('aria-label="Show Parking"');expect(html).toContain('aria-label="Show Boulder"');
    expect(html).not.toContain('Places in development');expect(html).not.toContain('legend-parking-symbol');
    // The machine stage is Opportunities and Scouted is gone (user, 2026-11-12).
    const lifecycle=html.slice(html.indexOf('data-legend-section="lifecycle"'),html.indexOf('data-legend-section="scan"'));
    expect(lifecycle).not.toContain('Opportunities');expect(lifecycle).not.toContain('Busted');expect(lifecycle).not.toContain('Archived');expect(lifecycle).toContain('>Early<');
    for(const retired of ['Potential · Machine','Potential · Human','Scouted'])expect(html).not.toContain(retired);
  });
  it('leaves opportunities and machine stages out offline, and keeps the places section when candidates are off',()=>{
    const html=render({candidates:false});
    expect(html).not.toContain('data-legend-section="opportunities"');expect(html).not.toContain('data-legend-section="search-areas"');
    expect(html.slice(html.indexOf('data-legend-section="lifecycle"'))).not.toContain('Opportunities');
    expect(html).toContain('data-legend-section="places"');expect(html).toContain('data-legend-section="lifecycle"');
  });
  it.each(['en','pt'] as const)('shows the cliff and protection icons in %s even when cliff markers are filtered out or offline',language=>{
    for(const candidates of [true,false]){
      const html=render({candidates,kinds:mapVectorKinds.filter(kind=>kind!=='CLIFF')},language);
      expect(html).toContain('data-artwork="CLIFF"');
      expect(html).toContain('data-discipline="UNKNOWN"');
      for(const discipline of ['BOULDERING','SPORT','TRAD'])expect(html).toContain(`data-discipline-icon="${discipline}"`);
      for(const label of language==='pt'?['Falésia','Escalada desportiva','Escalada clássica','Proteção não registada']:['Cliff','Sport climbing','Traditional climbing','Protection not recorded'])expect(html).toContain(label);
      expect(html).toContain(language==='pt'?'aria-label="Mostrar Falésia"':'aria-label="Show Cliff"');
    }
  });
  it('translates the full cliff opportunity label and evidence explanation into Portuguese',()=>{
    const html=render({},'pt');
    expect(html).toContain('Falésia · LiDAR');expect(html).not.toContain('Cliff');
    expect(html).toContain('Ajuda: Falésia · LiDAR');expect(html).not.toContain('Candidatos de falésia');
    expect(html).not.toContain('A qualidade da rocha, a proteção e os acessos exigem verificação no terreno.');expect(html).not.toContain('raise its ranking');
  });
});
