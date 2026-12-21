import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
// Actual map gestures, selection hook and authoring panel. Requests are served
// by the isolated browser harness; no production accounts or datasets are used.
import {useState} from 'react';
import {createRoot} from 'react-dom/client';

import maplibregl from 'maplibre-gl';
import {PlaceMap} from '../src/PlaceMap.js';
import {ScanningDatasetsAdminPanel} from '../src/ScanningDatasetsAdminPanel.js';
import type {OverlayLayer,OverlayLayerState,OverlayObjectPreview} from '@topomare/rockdev-contracts';
import {overlayPreviewFeatures} from '../src/thematic-features.js';
import {ManualScanningSelectionsPanel} from '../src/ManualScanningSelectionsPanel.js';
import type {OverlayPickerContext} from '../src/OverlayObjectPicker.js';
import {usePrioritySelection} from '../src/use-priority-selection.js';
import {LanguageProvider} from '../src/language.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';

const fixture={map:undefined as maplibregl.Map|undefined,count:0,selecting:false,changed:0,picked:[] as string[],errors:[] as string[]};
Object.assign(window,{selectionFixture:fixture});
const addControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){
  if(fixture.map!==this){fixture.map=this;this.on('error',event=>fixture.errors.push(String(event.error)));}
  return addControl.apply(this,args);
};
const layers=[{id:'c1650c29-c844-4d3a-8e72-1f6809f95ed0',title:'Custom administrative package',snapshotId:'1da6aaef-13bc-4127-a782-59d94fcbcd71',selectable:true}] as OverlayLayer[];
function Fixture(){
  const [states,setStates]=useState<OverlayLayerState[]>([]),[picking,setPicking]=useState(false);
  const [objectPreview,setObjectPreview]=useState<OverlayObjectPreview>();
  const [coordinate,setCoordinate]=useState<OverlayPickerContext['coordinate']>();
  const [selecting,setSelecting]=useState(false),selection=usePrioritySelection(true,undefined,false);
  fixture.count=selection.cells.length;fixture.selecting=selecting;
  return <AppearanceProvider app="fixture" theme={"dark"}><main className="selection-browser-fixture">
    <div className="fixture-map"><PlaceMap hierarchyPlaces={[]} overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE"
      namesEnabled={false} poisEnabled={false} online={false} onSelect={()=>undefined} thematicFeatures={overlayPreviewFeatures(objectPreview)}
      cameraRequest={{center:[-9.09,38.44],zoom:12,bearing:0,revision:1}}
      inspectCoordinate={picking} onInspectCoordinate={(point,input)=>setCoordinate(current=>({point,revision:(current?.revision??0)+1,...(input?{input}:{})}))}
      selectingScanCells={selecting} selectedScanCellIds={selection.cells.map(cell=>cell.id)} prioritySelection={selection.displayCells}
      selectionMode={selection.mode} onSelectionGesture={gesture=>void selection.gesture(gesture)}/></div>
    <aside><ManualScanningSelectionsPanel online canAdmin selecting={selecting} selection={selection}
      onSelecting={value=>{setSelecting(value);if(value)setPicking(false);}} onChanged={()=>fixture.changed++} objects={{layers,states,picking,onPicking:value=>{setPicking(value);if(value)setSelecting(false);},geologyVisible:true,geologyRevision:'1',...(coordinate?{coordinate}:{}),
        onPreview:preview=>{setObjectPreview(preview);fixture.picked=preview?.objects.map(item=>item.ref.kind==='SOURCE'?item.ref.featureId:'geology')??[];},onLocate:()=>{},onEnableLayer:id=>setStates([{id,visible:true,opacity:.18}])}}/>
      <details><summary>Administration datasets</summary><ScanningDatasetsAdminPanel online active onChanged={()=>{}}/></details></aside>
  </main></AppearanceProvider>;
}
const style=document.createElement('style');style.textContent=`
  body{margin:0;background:#102018}.selection-browser-fixture{display:grid;grid-template-columns:minmax(0,1fr) 460px;height:100vh;gap:8px}
  .fixture-map{min-width:0;height:100%}.fixture-map .site-map-surface{height:100%}.fixture-map .maplibregl-map{height:100%;min-height:0}
  aside{overflow:auto;padding:8px}.manual-selection-editor{display:grid;gap:8px;margin:12px 0}
  @media(max-width:600px){.selection-browser-fixture{display:flex;flex-direction:column}.fixture-map{height:40vh;flex:none}aside{flex:1;min-height:0}}
`;document.head.append(style);publishPreferences({language:'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);
