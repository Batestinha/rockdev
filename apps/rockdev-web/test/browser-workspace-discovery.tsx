import {applicationTheme} from '../src/application-theme.js';
import {useCallback,useState} from 'react';
import {NotificationCenter} from '../src/NotificationCenter.js';
import './osm-fixture.js';
import {labelBrowserProof} from './label-browser-proof.js';
(window as unknown as {labelBrowserProof:typeof labelBrowserProof}).labelBrowserProof=labelBrowserProof;
// Explicit local browser regression: a synthetic actor, real Workspace/provider,
// and network fixtures supplied by the runner. No authentication or field writes.
import {AppShell} from '../../../packages/web-ui/src/shell.js';
import { createRoot } from "react-dom/client";
import { ConfigProvider } from "antd";
import enUS from 'antd/locale/en_US.js';
import ptPT from 'antd/locale/pt_PT.js';
import 'antd/dist/reset.css';
import {useWorkspacePreferences} from '../src/use-workspace-preferences.js';
import {LanguageSelector} from '../src/LanguageSelector.js';
import maplibregl from "maplibre-gl";
import { RockdevWorkspace } from "../src/RockdevWorkspace.js";
import { RockdevOfflineProvider } from "../src/RockdevOfflineContext.js";
import { LanguageProvider } from "../src/language.js";
import {initializePreferences} from "../src/workspace-preferences.js";
import {mountFrozenMapLayers,inspectFrozenLayer} from '../src/offline-map-layers.js';
import {rasterMapLayers,emptyScanCoverage} from '../../../scripts/tests/map-layer-fixture.js';
import type {PMTiles} from 'pmtiles';
import "maplibre-gl/dist/maplibre-gl.css";
import "../src/styles.css";

const fixture = { map: undefined as maplibregl.Map | undefined, initialViews:[] as number[][],mapErrors: [] as string[],
  reactErrors:[] as Array<{message:string;componentStack:string|undefined}>,async offlineSamples(){
  // Real browser PNG decoding, isolated archive access and a frozen catalog.
  const canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d')!;
  const blank=await(await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
  ctx.fillStyle='#800000';ctx.fillRect(0,0,256,256); // Terrarium encodes zero as 128,0,0.
  const zero=await(await canvas.convertToBlob({type:'image/png'})).arrayBuffer();
  const base=rasterMapLayers.layers[0]!;
  const {encoding:_encoding,valueTiles:_values,units:_units,...display}=base;
  const layers=[base,{...display,id:'fixture-hillshade',kind:'HILLSHADE' as const},{...base,id:'fixture-no-data'}];
  const archive=(data:ArrayBuffer)=>({getZxy:async()=>({data})}) as unknown as PMTiles;
  mountFrozenMapLayers({...rasterMapLayers,layers},emptyScanCoverage,new Map([
    [base.id,archive(zero)],['fixture-hillshade',archive(zero)],['fixture-no-data',archive(blank)],
  ]));
  try{return await Promise.all(layers.map(layer=>inspectFrozenLayer(layer.id,[[-9.09066,38.44043]])));}
  finally{mountFrozenMapLayers({...rasterMapLayers,layers:[]},emptyScanCoverage,new Map());}
}};
(window as unknown as { workspaceDiscoveryFixture: typeof fixture }).workspaceDiscoveryFixture = fixture;
const addControl = maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl = function (...args) {
  if (fixture.map !== this) {
    fixture.map = this;
    if(new URLSearchParams(location.search).has('creation'))this.setTransformRequest(url=>({
      url:url.startsWith('https://browser-fixture.invalid/tiles/')?url.replace('https://browser-fixture.invalid/tiles/',location.origin+'/fixture/raster/'):url,
    }));
    fixture.initialViews.push([this.getCenter().lng,this.getCenter().lat,this.getZoom()]);
    this.on("error", event => { if (fixture.mapErrors.length < 20) fixture.mapErrors.push(String(event.error)); });
    this.jumpTo({ center: new URLSearchParams(location.search).has('creation')?[-9.15,38.75]:[-9.09066,38.44043], zoom: 17, pitch: 0, bearing: 0 });
  }
  return addControl.apply(this, args);
};

const session = (window as unknown as {machineSession?:{authenticated:true;user:{id:string;displayName:string}}}).machineSession ?? { authenticated: true as const,
  user: { id: "10000000-0000-4000-8000-000000000099", displayName: "Local browser regression actor" } };
const phoneFixture=new URLSearchParams(location.search).has('phone');
initializePreferences({language:phoneFixture?'pt':'en'});
function FixtureApplication(){
  const {theme,language}=useWorkspacePreferences();
  const [canAdmin,setCanAdmin]=useState(false);
  const onBootstrap=useCallback((value:import('@topomare/rockdev-contracts').RockdevBootstrapV5|undefined)=>setCanAdmin(value?.capabilities.canAdmin===true),[]);
  return <ConfigProvider locale={language==='pt'?ptPT.default:enUS.default}
    theme={applicationTheme(theme)}>
  <RockdevOfflineProvider session={session}><AppShell title="RockDev" subtitle="Discover · Develop · Sync · Publish"
    userName={phoneFixture?'Synthetic contributor with a long display name':'Synthetic test actor'} showSignOut={phoneFixture}
    actions={<><LanguageSelector/><NotificationCenter canAdmin={canAdmin}/></>}>
    <RockdevWorkspace onBootstrap={onBootstrap} drawpileClientOrigin="https://drawpile.browser-fixture.invalid" />
  </AppShell></RockdevOfflineProvider>
</ConfigProvider>;
}
createRoot(document.getElementById("root")!,{onUncaughtError(error,info){
  fixture.reactErrors.push({message:String(error),componentStack:info.componentStack});
  reportError(error);
}}).render(<LanguageProvider><FixtureApplication/></LanguageProvider>);
