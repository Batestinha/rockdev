import "../src/ui.css";
import { Button } from "@topomare/ui";
import { AppearanceProvider } from "@topomare/ui";
import oldTelpark from './fixtures/telpark-california.json';
import promenade from './fixtures/telpark-west-promenade.json';
const telpark=new URLSearchParams(location.search).has('promenade')?promenade:oldTelpark;
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
// Isolated regression fixture: the actual map and editors, with no live account.
import {useMemo,useState} from 'react';
import {createRoot} from 'react-dom/client';

import maplibregl from 'maplibre-gl';
import type {ApproachCoordinate,ApproachSection} from '@topomare/rockdev-contracts';
import {snapApproach} from '@topomare/rockdev-contracts';
import {PlaceDetailContent} from '../src/WorkspacePanel.js';
import type {ApproachDrawingHistory} from '../src/approach-drawing.js';
import {PlaceMap} from '../src/PlaceMap.js';
import {ApproachMap} from '../src/ApproachMap.js';
import {ApproachDrawingEditor} from '../src/ApproachDrawingEditor.js';
import {ApproachEditorSurface,WorkspaceApproachMapContext,type WorkspaceAccessOverlay} from '../src/workspace-approach-map.js';
import type {WorkspaceMapEditing} from '../src/workspace-map-editing.js';
import type {MapCamera} from '../src/map-view-policy.js';
import {LanguageProvider} from '../src/language.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';

const center:ApproachCoordinate=[-9.09,38.44];
const fixture={map:undefined as maplibregl.Map|undefined,maps:0,errors:[] as string[],saved:[] as ApproachSection[][],
  telpark,point:undefined as ApproachCoordinate|undefined,editing:false,parkingClicks:[] as string[],pathClicks:[] as string[][],
  history:undefined as ApproachDrawingHistory|undefined,visibleChildren:0,snap:snapApproach,
  overlaySector:'sector-a',activate:(_active:boolean)=>{},refresh:()=>{},handoff:(_camera:MapCamera)=>{}};
const rememberHistory=(history:ApproachDrawingHistory)=>{fixture.history=history;};
Object.assign(window,{accessFixture:fixture});
const addControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){
  if(fixture.map!==this){fixture.maps++;fixture.map=this;this.on('error',event=>fixture.errors.push(String(event.error)));}
  return addControl.apply(this,args);
};
function Fixture(){
  const [,refresh]=useState(0);fixture.refresh=()=>refresh(n=>n+1);
  const [active,setActive]=useState(true),[camera,setCamera]=useState({center,zoom:17,bearing:0,revision:1});
  const [visibleChildren,setVisibleChildren]=useState(0);fixture.visibleChildren=visibleChildren;
  fixture.activate=setActive;fixture.handoff=value=>setCamera(previous=>({...value,revision:previous.revision+1}));
  const [mapEditing,setMapEditing]=useState<WorkspaceMapEditing>(),[tool,setTool]=useState<'parking'|'path'|'telpark'>();
  const [point,setPoint]=useState<ApproachCoordinate>(),[saved,setSaved]=useState<ApproachSection[]>([]),[sector,setSector]=useState<'a'|'b'|'none'>('a'),
    [fitRevision,setFitRevision]=useState(0);
  const accessOverlay=useMemo<WorkspaceAccessOverlay|undefined>(()=>sector==='none'?undefined:{
    sectorId:`sector-${sector}`,
    parkings:sector==='a'?[{parkingId:'parking-a',name:'North lay-by',coordinate:[-9.0903,38.4402]}]:
      // Several markers: each later DOM marker would drift if its CSS overrode MapLibre's absolute positioning.
      [{parkingId:'parking-b',name:'South lay-by',coordinate:[-9.0802,38.432]},{parkingId:'parking-c',name:'East lay-by',coordinate:[-9.0751,38.4335]},
        {parkingId:'parking-d',name:'Quarry lay-by',coordinate:[-9.0846,38.4291]}],
    lines:sector==='a'?[{lineId:'shared-line',coordinates:[[-9.0903,38.4402],[-9.075,38.448],[-9.05,38.46]],preferred:true,
      choices:[
        {approachId:'approach-a',pathId:'path-a',name:'Ridge path',preferred:true,preferenceTier:1},
        {approachId:'approach-b',pathId:'path-b',name:'Forest path',preferred:false,preferenceTier:2},
      ]}]:[{lineId:'sector-b-line',coordinates:[[-9.0802,38.432],[-9.079,38.431]],preferred:false,
        choices:[{approachId:'approach-c',pathId:'path-c',name:'South path',preferred:false,preferenceTier:null}]}],
    onParking:parkingId=>fixture.parkingClicks.push(parkingId),
    onPaths:choices=>fixture.pathClicks.push(choices.map(choice=>choice.pathId)),
  },[sector]);
  const cancel=()=>setTool(undefined);fixture.point=point;fixture.editing=Boolean(mapEditing);fixture.overlaySector=`sector-${sector}`;
  return <AppearanceProvider app="fixture" theme={"dark"}><main className="access-browser-fixture">
    <div className="fixture-map" hidden={!active}><PlaceMap active={active} hierarchyPlaces={[]} overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE"
      namesEnabled={false} poisEnabled={false} coordinatePicking={Boolean(mapEditing)} online={false} onSelect={()=>undefined}
      cameraRequest={camera} onCoordinatePick={(lng,lat)=>mapEditing?.onCoordinatePick(lng,lat)}
      onViewportChange={viewport=>setVisibleChildren(Math.floor(viewport.zoom)%3)}
      {...(accessOverlay?{accessOverlay,accessFitRevision:fitRevision}:{})}
      {...(mapEditing?.approachDraft?{approachDraft:mapEditing.approachDraft}:{})}
      {...(mapEditing?.geometryFrame?{geometryFrame:mapEditing.geometryFrame}:{})}/></div>
    <aside><PlaceDetailContent>
      {visibleChildren?<>Visible places{Array.from({length:visibleChildren},(_,i)=><span key={i}>Place {i+1}</span>)}</>:null}
      <WorkspaceApproachMapContext.Provider value={setMapEditing}>
      {!tool?<><Button onClick={()=>{setPoint(undefined);setTool('parking');}}>Add parking</Button>
        <Button onClick={()=>setTool('path')}>Draw approach</Button><Button onClick={()=>{setCamera({center:[-9.0925,38.4412],zoom:17,bearing:0,revision:camera.revision+1});setTool('telpark');}}>Draw Telpark route</Button>
        <Button onClick={()=>setFitRevision(value=>value+1)}>Show all access</Button>
        <Button onClick={()=>setSector('b')}>Open Sector B</Button><Button onClick={()=>setSector('none')}>Close selection</Button></>:null}
      {tool==='parking'?<ApproachEditorSurface open title="Place parking"
        onDismiss={cancel} confirm={{onPress:cancel,label:"Save",disabled:!point}}>
        <ApproachMap editing online={false} center={center} endpoints={point?[{id:'point',name:'Selected position',coordinate:point}]:[]} onPick={setPoint}/>
        <output aria-label="Selected coordinate">{JSON.stringify(point)}</output>
      </ApproachEditorSurface>:null}
      {tool==='telpark'?<ApproachEditorSurface open title="Telpark to Praia da Califórnia" onDismiss={cancel}>
        <ApproachDrawingEditor online={false} network={telpark.network} start={telpark.parking as ApproachCoordinate} sectorBoundary={{name:'Praia da Califórnia',footprint:telpark.sector as GeoJSON.Polygon}} onHistory={rememberHistory}
          onSave={async sections=>{fixture.saved.push(sections);cancel();}}/>
      </ApproachEditorSurface>:null}
      {tool==='path'?<ApproachEditorSurface open title="Draw a complete Sector approach" onDismiss={cancel}>
        <ApproachDrawingEditor online={false} network={null} start={center} initialSections={saved} onHistory={rememberHistory}
          onSave={async sections=>{fixture.saved.push(sections);setSaved(sections);cancel();}}/>
      </ApproachEditorSurface>:null}
    </WorkspaceApproachMapContext.Provider></PlaceDetailContent></aside>
  </main></AppearanceProvider>;
}
const style=document.createElement('style');style.textContent=`
  body{margin:0;background:#102018}.access-browser-fixture{display:grid;grid-template-columns:minmax(0,1fr) 340px;height:100vh;gap:8px}
  .fixture-map{min-width:0;height:100%}.fixture-map .site-map-surface{height:100%}.fixture-map .maplibregl-map{height:100%;min-height:0}aside{overflow:auto;padding:8px}
  @media(max-width:600px){.access-browser-fixture{display:flex;flex-direction:column}.fixture-map{height:45vh;flex:none}aside{flex:1;min-height:0}}
`;document.head.append(style);
publishPreferences({language:new URLSearchParams(location.search).get('lang')==='pt'?'pt':'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><RockdevOfflineProvider session={{authenticated:true,user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Synthetic access fixture'}}}><Fixture/></RockdevOfflineProvider></LanguageProvider>);
