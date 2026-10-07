// Isolated regression fixture: the actual map and editors, with no live account.
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,ConfigProvider,theme} from 'antd';
import maplibregl from 'maplibre-gl';
import type {ApproachCoordinate,ApproachSection} from '@topomare/rockdev-contracts';
import {PlaceMap} from '../src/PlaceMap.js';
import {ApproachMap} from '../src/ApproachMap.js';
import {ApproachDrawingEditor} from '../src/ApproachDrawingEditor.js';
import {ApproachEditorSurface,WorkspaceApproachMapContext} from '../src/workspace-approach-map.js';
import type {WorkspaceMapEditing} from '../src/workspace-map-editing.js';
import {LanguageProvider} from '../src/language.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';

const center:ApproachCoordinate=[-9.09,38.44],end:ApproachCoordinate=[-9.0895,38.4404];
const fixture={map:undefined as maplibregl.Map|undefined,maps:0,errors:[] as string[],saved:[] as ApproachSection[][],
  point:undefined as ApproachCoordinate|undefined,editing:false};
Object.assign(window,{accessFixture:fixture});
const addControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){
  if(fixture.map!==this){fixture.maps++;fixture.map=this;this.on('error',event=>fixture.errors.push(String(event.error)));}
  return addControl.apply(this,args);
};
function Fixture(){
  const [mapEditing,setMapEditing]=useState<WorkspaceMapEditing>(),[tool,setTool]=useState<'parking'|'entry'|'path'>();
  const [point,setPoint]=useState<ApproachCoordinate>(),[saved,setSaved]=useState<ApproachSection[]>([]);
  const cancel=()=>setTool(undefined);fixture.point=point;fixture.editing=Boolean(mapEditing);
  return <ConfigProvider theme={{algorithm:theme.darkAlgorithm}}><main className="access-browser-fixture">
    <div className="fixture-map"><PlaceMap hierarchyPlaces={[]} overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE"
      namesEnabled={false} poisEnabled={false} coordinatePicking={Boolean(mapEditing)} online={false} onSelect={()=>undefined}
      cameraRequest={{center,zoom:17,bearing:0,revision:1}} onCoordinatePick={(lng,lat)=>mapEditing?.onCoordinatePick(lng,lat)}
      {...(mapEditing?.approachDraft?{approachDraft:mapEditing.approachDraft}:{})}
      {...(mapEditing?.geometryFrame?{geometryFrame:mapEditing.geometryFrame}:{})}/></div>
    <aside><WorkspaceApproachMapContext.Provider value={setMapEditing}>
      {!tool?<><Button onClick={()=>{setPoint(undefined);setTool('parking');}}>Add parking</Button>
        <Button onClick={()=>{setPoint(undefined);setTool('entry');}}>Add named entry</Button>
        <Button onClick={()=>setTool('path')}>Draw approach</Button></>:null}
      {tool==='parking'||tool==='entry'?<ApproachEditorSurface open title={tool==='parking'?'Place parking':'Place named Sector entry'}
        onCancel={cancel} onOk={cancel} okText="Save" okButtonProps={{disabled:!point}}>
        <ApproachMap online={false} center={center} endpoints={point?[{id:'point',name:'Selected position',coordinate:point}]:[]} onPick={setPoint}/>
        <output aria-label="Selected coordinate">{JSON.stringify(point)}</output>
      </ApproachEditorSurface>:null}
      {tool==='path'?<ApproachEditorSurface open title="Draw a complete Sector approach" onCancel={cancel} footer={null}>
        <ApproachDrawingEditor online={false} network={null} start={center} end={end} initialSections={saved}
          onSave={async sections=>{fixture.saved.push(sections);setSaved(sections);cancel();}}/>
      </ApproachEditorSurface>:null}
    </WorkspaceApproachMapContext.Provider></aside>
  </main></ConfigProvider>;
}
const style=document.createElement('style');style.textContent=`
  body{margin:0;background:#102018}.access-browser-fixture{display:grid;grid-template-columns:minmax(0,1fr) 340px;height:100vh;gap:8px}
  .fixture-map{min-width:0;height:100%}.fixture-map .site-map-surface{height:100%}.fixture-map .maplibregl-map{height:100%;min-height:0}aside{overflow:auto;padding:8px}
  @media(max-width:600px){.access-browser-fixture{display:flex;flex-direction:column}.fixture-map{height:45vh;flex:none}aside{flex:1;min-height:0}}
`;document.head.append(style);
publishPreferences({language:'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);
