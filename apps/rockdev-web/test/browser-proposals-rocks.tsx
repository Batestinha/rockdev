import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import './osm-fixture.js';
import {createRoot} from 'react-dom/client';
import {LanguageProvider} from '../src/language.js';

import maplibregl from 'maplibre-gl';
import {AppShell} from '../../../packages/web-ui/src/shell.js';
import {RockdevWorkspace} from '../src/RockdevWorkspace.js';
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {RockdevEncryptedOfflineStore,type RockdevOfflineSnapshot} from '../src/offline-storage.js';
import {mountOfflineGeology} from '../src/offline-geology.js';
import {mountFrozenMapLayers} from '../src/offline-map-layers.js';
import {rockTypeProtocol,inspectRockTypes,inspectSavedRockTypes} from '../src/rock-type-protocol.js';
import {encodeRockTypeSelection,type OfflineLnegRegion,type MapLayerCatalog} from '@topomare/rockdev-contracts';
import {emptyScanCoverage} from '../../../scripts/tests/map-layer-fixture.js';
import 'maplibre-gl/dist/maplibre-gl.css';
import '../src/styles.css';
import {initializePreferences} from '../src/workspace-preferences.js';

initializePreferences({language:'en',theme:'light'});
declare const __PROPOSAL_FIXTURE__:{deviceId:string;snapshot:RockdevOfflineSnapshot;region:OfflineLnegRegion;layers:MapLayerCatalog};
const {deviceId,snapshot,region,layers}=__PROPOSAL_FIXTURE__;
let connected=!new URL(location.href).searchParams.has('offline');
Object.defineProperty(navigator,'onLine',{configurable:true,get:()=>connected});
const store=await RockdevEncryptedOfflineStore.unlock('123456').catch(()=>RockdevEncryptedOfflineStore.create('123456',deviceId,snapshot));
const fixture={map:undefined as maplibregl.Map|undefined,errors:[] as string[],
  connection(value:boolean){connected=value;window.dispatchEvent(new Event(value?'online':'offline'));},
  mountArea(){mountOfflineGeology(region,new Map());mountFrozenMapLayers(layers,emptyScanCoverage,new Map());},
  inspect(mode:'live'|'offline',coordinate:[number,number]){return mode==='live'?inspectRockTypes(coordinate):inspectSavedRockTypes(coordinate);},
  async restart(){
    const reopened=await RockdevEncryptedOfflineStore.unlock('123456');
    try{
      const entries=await reopened.queueEntries();
      const photos=entries.flatMap(entry=>entry.batch.schemaVersion===9?entry.batch.operations.filter(operation=>operation.kind==='PHOTO_ADD'):[]);
      return {entries,objects:await Promise.all(photos.map(async operation=>({
        id:operation.localPhotoId,bytes:Array.from(await reopened.getProtectedObject(operation.localPhotoId,snapshot.identity.id)??[]),
        foreign:!!await reopened.getProtectedObject(operation.localPhotoId,'00000000-0000-4000-8000-000000000999')})))};
    }finally{reopened.close();}
  },
  async render(mode:'live'|'offline',selection:string[],z:number,x:number,y:number){
    const result=await rockTypeProtocol({url:`rocktypes://${mode}/${encodeRockTypeSelection(selection)}/${z}/${x}/${y}`,type:'Image'},new AbortController());
    const bitmap=await createImageBitmap(new Blob([result.data as ArrayBuffer],{type:'image/png'}));
    const canvas=new OffscreenCanvas(256,256),ctx=canvas.getContext('2d')!;ctx.drawImage(bitmap,0,0);bitmap.close();
    return Array.from(ctx.getImageData(0,0,256,256).data);
  }};
Object.assign(window,{proposalFixture:fixture});
if(!connected)fixture.mountArea();
const addControl=maplibregl.Map.prototype.addControl;
maplibregl.Map.prototype.addControl=function(...args){
  if(fixture.map!==this){fixture.map=this;this.on('error',event=>fixture.errors.push(String(event.error)));
    this.jumpTo({center:[-9.1,38.44],zoom:15,pitch:0,bearing:0});}
  return addControl.apply(this,args);
};
const root=createRoot(document.getElementById('root')!);
root.render(<LanguageProvider><AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><AppShell title="RockDev" subtitle="Discover · Develop · Publish" userName="Synthetic regression actor" showSignOut={false}>
  <RockdevOfflineProvider session={{authenticated:true,user:snapshot.identity}} initialStore={store} initialSnapshot={snapshot}>
    <RockdevWorkspace drawpileClientOrigin="https://drawpile.browser-fixture.invalid"/>
  </RockdevOfflineProvider>
</AppShell></AppearanceProvider></LanguageProvider>);
const registration=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
if(!navigator.serviceWorker.controller)await new Promise<void>(resolve=>navigator.serviceWorker.addEventListener('controllerchange',()=>resolve(),{once:true}));
Object.assign(window,{proposalAssetsCached:registration.active!==null});
