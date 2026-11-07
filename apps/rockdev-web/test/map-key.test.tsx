import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {MapKey,type MapKeyContent} from '../src/MapKey.js';
import {LanguageProvider} from '../src/language.js';
import {mapVectorKinds,mapVectorStages} from '../src/map-vector-filter.js';
import {publishPreferences} from '../src/workspace-preferences.js';

const content:MapKeyContent={places:true,candidates:true,kinds:mapVectorKinds,stages:mapVectorStages,approaches:true,osmTrails:false,rockdevTrails:false,roads:false,viaFerratas:false,officialRoutes:false,
  outdoor:false,pois:false,rasters:[],scanCoverage:true,containerColors:{REGION:'#A855F7',AREA:'#22D3EE',SECTOR:'#F4511E'},
  onKinds:()=>{},onStages:()=>{},parkingToggle:{checked:true,onChange(){}},approachesToggle:{checked:false,onChange(){}}};
const render=(change:Partial<MapKeyContent>={})=>{publishPreferences({language:'en'});
  return renderToStaticMarkup(createElement(LanguageProvider,{children:createElement(MapKey,{open:true,onOpenChange(){},content:{...content,...change}})}));};

describe('Rockdev map legend',()=>{
  it('builds the shared places and lifecycle sections, with opportunities between them and scan coverage last',()=>{
    const html=render();
    const order=['data-legend-section="places"','data-legend-kind="BOULDER"',"Placed by the guide&#x27;s sketch, not surveyed",'data-legend-kind="SECTOR"','Sector placed only by its sketch','data-artwork="PARKING"','Approach path · Rockdev','Container marker behavior',
      'data-legend-section="opportunities"','Rock cluster','data-legend-section="lifecycle"','Potential · Machine','data-legend-section="scan"'];
    const positions=order.map(label=>html.indexOf(label));
    expect(positions.every(index=>index>=0)).toBe(true);expect(positions).toEqual([...positions].sort((a,b)=>a-b));
    expect(html).toContain('data-container-boundary="SECTOR"');expect(html).toContain('aria-label="Show Parking"');expect(html).toContain('aria-label="Show Boulder"');
    expect(html).not.toContain('Places in development');expect(html).not.toContain('legend-parking-symbol');
  });
  it('leaves opportunities and machine stages out offline, and keeps the places section when candidates are off',()=>{
    const html=render({candidates:false});
    expect(html).not.toContain('data-legend-section="opportunities"');expect(html).not.toContain('Potential · Machine');
    expect(html).toContain('data-legend-section="places"');expect(html).toContain('data-legend-section="lifecycle"');
  });
});
