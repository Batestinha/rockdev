import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {createApproachRecordV3,ApproachCreateRequestV3Schema,editApproachPathV3,RockdevMapCatalogV4Schema,type PathSectionMetadata,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import {ApproachMetrics} from '../src/ApproachMetrics.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences,publishPreferences} from '../src/workspace-preferences.js';
import {DiscoveryCandidateSymbol} from '../src/DiscoveryCandidateSymbol.js';
import {MapLegend} from '../src/MapLegend.js';
import {discoveryMarkerImage} from '../src/discovery-marker.js';
import {markerImage} from '../src/presentation-registry.js';
import {ConfigProvider,theme} from 'antd';
import '../src/styles.css';

const fixtureTheme=new URLSearchParams(location.search).get('theme')==='light'?'light':'dark';
initializePreferences();publishPreferences({language:'en',theme:fixtureTheme});
declare global {interface Window {rockdevSymbolRegression:()=>Record<string,boolean>}}
window.rockdevSymbolRegression=()=>{
  const equal=(a:ImageData,b:ImageData)=>a.data.length===b.data.length&&a.data.every((value,index)=>value===b.data[index]);
  return {retainedFeature:equal(discoveryMarkerImage('LOW_CLIFF','UNREVIEWED'),discoveryMarkerImage('CLIMBING_FEATURE','UNREVIEWED')),
    retainedArea:equal(discoveryMarkerImage('CLIFF_TO_APRON','UNREVIEWED'),discoveryMarkerImage('SCOUTING_AREA','UNREVIEWED')),
    savedFeature:equal(markerImage('LOW_CLIFF','DEVELOPMENT_STARTED'),markerImage('BOULDER','DEVELOPMENT_STARTED')),
    savedArea:equal(markerImage('SEARCH_AREA','DEVELOPMENT_STARTED'),discoveryMarkerImage('SCOUTING_AREA','DEVELOPMENT_STARTED')),
    distinctConcepts:!equal(discoveryMarkerImage('CLIMBING_FEATURE','UNREVIEWED'),discoveryMarkerImage('SCOUTING_AREA','UNREVIEWED'))};
};

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,at='2026-10-17T12:00:00Z';
const coordinate=(x:number):[number,number]=>[(7777*256+x+.5)/(2**14*256)*360-180,
  Math.atan(Math.sinh(Math.PI*(1-2*(6310*256+100+.5)/(2**14*256))))*180/Math.PI];
const path=(n:number,sacScale?:PathSectionMetadata['attributes']['sacScale']):PathSectionMetadata=>({schemaVersion:1,segmentId:id(n),revision:1,
  classification:'PHYSICAL_PATH',sources:[{sourceId:'survey-fixture',edition:'1',kind:'SURVEY',permission:'ALLOWED',recordedAt:at}],
  evidence:{method:'ON_SITE',notes:'',photoIds:[]},attributes:{...(sacScale?{sacScale}:{})},derivedFrom:[]});
const record=createApproachRecordV3(id(1),ApproachCreateRequestV3Schema.parse({mutationId:id(2),observedAt:at,approachId:id(3),name:'Fixture approach',parkingId:null,
  segments:[{segmentId:id(4),sections:[{mode:'FREE',coordinates:[coordinate(70),coordinate(175)],path:path(10,'hiking')},
    {mode:'FREE',coordinates:[coordinate(175),coordinate(176)],path:path(11,'alpine_hiking')},
    {mode:'FREE',coordinates:[coordinate(176),coordinate(185)]}]}],
  paths:[{pathId:id(5),segmentIds:[id(4)],notes:'',characteristics:[]}],owners:[{sectorId:id(6),pathId:id(5)}]}));
const reviewed=editApproachPathV3(record,id(5),id(1),{mutationId:id(7),observedAt:at,selectedSectorIds:[id(6)],
  ownerContext:[{sectorId:id(6),approachId:id(3),pathId:id(5),geometryRevision:1,membershipRevision:1,preferenceRevision:1}],
  exposure:{expectedRevision:1,expectedGeometryRevision:1,value:'HIGH'}}).record;
function Fixture(){
  const [approach,setApproach]=useState(reviewed);
  const [catalog,setCatalog]=useState<RockdevMapCatalog>();
  const terrain=async(variant:string)=>setCatalog(RockdevMapCatalogV4Schema.parse(await (await fetch(`/${variant}-catalog.json`)).json()));
  return <main style={{padding:16,maxWidth:900,margin:'auto'}}><h1>Approach metrics fixture</h1>
    <ApproachMetrics approach={approach} path={approach.paths[0]!} catalog={catalog} online={Boolean(catalog)}/>
    <button onClick={()=>void terrain('hill')}>Load hill terrain</button><button onClick={()=>void terrain('gap')}>Load terrain with a gap</button>
    <button onClick={()=>setApproach(current=>({...current,paths:current.paths.map(path=>({...path,geometryRevision:path.geometryRevision+1}))}))}>Change path revision</button>
    <button onClick={()=>setApproach(current=>({...current,segments:current.segments.map(s=>({...s,sections:s.sections.map(section=>
      ({mode:'FREE' as const,coordinates:section.coordinates}))}))}))}>Remove grade evidence</button>
    <section aria-label="Current map symbols" style={{marginTop:24,position:'relative',minHeight:540}}><h2>Map symbols</h2>
      <div style={{display:'flex',gap:16,flexWrap:'wrap'}}>{(['CLIMBING_FEATURE','LOW_CLIFF','SCOUTING_AREA','CLIFF_TO_APRON'] as const).map(kind=>
        <span data-symbol={kind} key={kind}><DiscoveryCandidateSymbol kind={kind} status="UNREVIEWED"/></span>)}</div>
      <MapLegend places candidates/>
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider theme={{algorithm:fixtureTheme==='dark'?theme.darkAlgorithm:theme.defaultAlgorithm}}><LanguageProvider><Fixture/></LanguageProvider></ConfigProvider>);
