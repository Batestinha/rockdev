import "../src/ui.css";
// Native production renderer/style with exact, verified archive subsets.
// There is no provider SDK, runtime admission, or synthetic terrain geometry.
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import maplibregl from 'maplibre-gl';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {PlaceMap} from '../src/PlaceMap.js';
import {LanguageProvider} from '../src/language.js';
import {TOPO_CONTOUR_SOURCE} from '../src/map-presentation.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../src/styles.css';

const input=(window as unknown as {ownedTopographicInput:{catalog:RockdevMapCatalog}}).ownedTopographicInput;
const state={map:undefined as maplibregl.Map|undefined,errors:[] as string[]};
Object.assign(window,{ownedTopographic:state});
const originalAddControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){
  if(state.map!==this){state.map=this;this.on('error',event=>state.errors.push(String(event.error).slice(0,500)));}
  return originalAddControl.apply(this,args);
};
function Fixture(){
  const [mode,setMode]=useState('topographic');
  return <><nav aria-label="Owned asset verification">
    {['topographic','hillshade','plain'].map(value=><button key={value} data-mode={value} onClick={()=>setMode(value)}>{value}</button>)}
  </nav><PlaceMap hierarchyPlaces={[]} mapCatalog={input.catalog} baseSourceId="portugal-vector"
    overlaySourceIds={mode==='topographic'?[TOPO_CONTOUR_SOURCE]:[]} hillshadeEnabled={mode!=='plain'}
    terrainEnabled={false} terrainTool="NONE" coordinatePicking={false} onSelect={()=>undefined} onCoordinatePick={()=>undefined}
    namesEnabled={false} roadsEnabled={false} poisEnabled={false} buildingsEnabled={false}
    cameraRequest={{center:[-7.6137,40.3215],zoom:13,bearing:0,revision:1}}/>
  </>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);
