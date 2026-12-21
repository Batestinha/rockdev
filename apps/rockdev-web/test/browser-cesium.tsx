import "../src/ui.css";
import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {WorkspaceMap} from '../src/WorkspaceMap.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import type {WorkspaceMapProps} from '../src/workspace-map-types.js';
import type {MapViewMode} from '../src/map-view-policy.js';
import type {DiscoveryScanCoverage} from '@topomare/rockdev-contracts';
import '../src/styles.css';
import {osmSources} from './osm-fixture.js';
import {MapDataChurnFixture} from './map-data-churn-fixture.js';

const f:any=(window as any).cesiumFixture={viewers:[],events:[],failures:[],admissions:[]};
f.osmCenter=[-9.1505,38.7495];f.osmSources=osmSources;
initializePreferences({language:'en'});
const place:any={placeId:'00000000-0000-4000-8000-000000000101',name:'Fixture boulder',kind:'BOULDER',featureKind:'BOULDER',
  lifecycle:'DEVELOPMENT_STARTED',source:'DIRECT',parentPlaceId:null,location:{type:'Point',coordinates:[-9.151,38.751]}};
const area:any={type:'Polygon',coordinates:[[[-9.152,38.748],[-9.148,38.748],[-9.148,38.752],[-9.152,38.752],[-9.152,38.748]]]};
const counts={total:1,queued:0,running:0,completed:1,retrying:0,skipped:0,unavailable:0};
const facts={measuredAreaSquareMetres:512**2,validAreaSquareMetres:512**2,processedAreaSquareMetres:512**2,sourceRevisions:[],sourcesTruncated:false};
const coverage:DiscoveryScanCoverage={schemaVersion:7,contract:'topomare.rockdev.discovery-coverage.v7',
  generatedAt:new Date().toISOString(),summaryScope:'VISIBLE_CELLS',aggregated:false,cellSizeMetres:512,summary:null,
  features:[{type:'Feature',id:'fixture-cell',geometry:{...area,coordinates:[...area.coordinates,
  [[-9.1502,38.7498],[-9.1498,38.7498],[-9.1498,38.7502],[-9.1502,38.7502],[-9.1502,38.7498]]]},
  properties:{id:'fixture-cell',stage:'SCANNED',paused:false,retrying:0,needsAttention:0,updating:false,
    areas:1,scans:counts,lidar:counts,imagery:counts,lastCompletedAt:new Date().toISOString(),retryAt:null,failureCode:null,
    cellAreaSquareMetres:512**2,sourceCoverage:{lidar:facts,imagery:facts},center:[-9.15,38.75]}}]};
const layer:any={id:'fixture-raster',title:'Synthetic raster',kind:'GEOLOGY',revision:'1',availability:'READY',
  minimumZoom:0,maximumZoom:19,tiles:'/fixture/red/{z}/{x}/{y}.png',sources:[],footprint:null,
  cells:[],sourcesTruncated:false,offlineAllowed:true,delivery:'IMMUTABLE',legend:[],modality:null};
function Fixture(){
  const [uiChurn,setUiChurn]=useState(false);f.uiChurn=setUiChurn;
  const [mode,setMode]=useState<MapViewMode>('DGT_2D'),[active,setActive]=useState(true),[attempt,setAttempt]=useState(0);
  const [draft,setDraft]=useState<[number,number]>(),[overrides,setOverrides]=useState<Partial<WorkspaceMapProps>>({});
  const [labels,setLabels]=useState(false);f.labels=setLabels;
  f.change=(value:any)=>setOverrides((current:any)=>({...current,...value}));f.mode=setMode;f.active=setActive;f.retry=()=>setAttempt(n=>n+1);
  f.layer=layer;f.area=area;f.place=place;f.coverage=coverage;f.draft=draft;f.currentMode=mode;
  f.entities=()=>f.viewers[0]?.dataSources.getByName('RockDev workspace')[0]?.entities;
  f.osmEntities=()=>f.viewers[0]?.dataSources.getByName('OpenStreetMap')[0]?.entities;
  f.resetEvents=()=>f.events=[];
  const emit=(kind:string,...data:any[])=>f.events.push({kind,data});
  f.editApproach=()=>f.change({approachDraft:{data:{type:'FeatureCollection',features:[]},
    vertices:[{id:'approach-vertex',coordinate:[-9.1492,38.7508],label:'Approach vertex',drag:{section:0,vertex:1}}],
    onDrag:(section:number,vertex:number,coordinate:[number,number])=>{
      emit('approach',section,vertex,coordinate);setOverrides(current=>({...current,approachDraft:{...current.approachDraft!,
        vertices:[{...current.approachDraft!.vertices[0]!,coordinate}]}}));
    }}});
  return <div style={{height:'100vh'}}>
    {uiChurn?<MapDataChurnFixture observe={value=>{f.uiChurnStats=value;}}/>:null}
    <WorkspaceMap viewMode={mode} active={active} cesiumSelectionRevision={1} retryRevision={attempt}
      labelsEnabled={labels} onLoading={value=>f.loading=value}
      onFailure={(_provider,message)=>{f.failures.push(message);setMode('DGT_2D');}}
      onAdmissionChange={(provider,admitted)=>f.admissions.push({provider,admitted})}
      hierarchyPlaces={[place]} overlaySourceIds={[]} terrainEnabled={false} terrainTool="NONE"
      coordinatePicking={false} onSelect={id=>emit('place',id)} onNodeSelect={node=>emit('node',node)}
      onCoordinatePick={(...coordinate)=>emit('coordinate',coordinate)}
      draftMarker={draft} onDraftMarkerChange={coordinate=>{setDraft(coordinate);emit('draft',coordinate);}}
      onMapContextMenu={point=>{if(point)emit('context',point);}} onTerrainMeasurement={value=>emit('measurement',value)}
      onInspectCoordinate={coordinate=>emit('inspect',coordinate)} onSelectionGesture={gesture=>emit('selection',gesture)}
      onCandidateGroupSelect={choice=>emit('cluster',choice)} onDetectorCandidateSelect={id=>emit('candidate',id)}
      onTrailSegment={facts=>emit('trail',facts)}
      onScanCoverageSelect={id=>emit('coverage',id)} rasterLayers={[layer]} rasterStates={[]}
      onRasterError={message=>{if(message)f.failures.push(message);}}
      {...overrides}/>
  </div>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);
