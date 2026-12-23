import "../src/ui.css";
import React,{useEffect} from "react";
import {flushSync} from "react-dom";
import {createRoot} from "react-dom/client";
import type {RockdevOfflineSnapshot} from "../src/offline-storage.js";
import {RockdevEncryptedOfflineStore} from "../src/offline-storage.js";
import {RockdevOfflineProvider,useRockdevOffline} from "../src/RockdevOfflineContext.js";
import {PhotoUploadsProvider} from "../src/PhotoUploads.js";
import {RockdevMediaPanel} from "../src/RockdevMediaPanel.js";
import {LanguageProvider} from "../src/language.js";
import {initializePreferences} from "../src/workspace-preferences.js";

initializePreferences({language:'en',theme:'light'});

declare const __OFFLINE_PHOTO_FIXTURE__:{deviceId:string;boulderId:string;photoId:string;snapshot:RockdevOfflineSnapshot};
const {deviceId,boulderId,photoId,snapshot}=__OFFLINE_PHOTO_FIXTURE__;
const userId=snapshot.identity.id;
const raster=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),char=>char.charCodeAt(0));
let connected=false;
Object.defineProperty(navigator,"onLine",{configurable:true,get:()=>connected});
let store=await RockdevEncryptedOfflineStore.create("123456",deviceId,snapshot);
await store.putProtectedObject(photoId,userId,raster);
function SyncBridge(){
  const offline=useRockdevOffline();
  useEffect(()=>{Object.assign(window,{offlinePhotoSync:()=>offline.sync(),offlinePhotoIsSyncing:offline.syncing,
    offlinePhotoOnline:offline.online,offlinePhotoStatus:offline.status});},[offline.sync,offline.syncing,offline.online,offline.status]);
  return null;
}
const root=createRoot(document.getElementById("root")!);
const render=()=>root.render(<LanguageProvider><PhotoUploadsProvider key={crypto.randomUUID()}>
  <RockdevOfflineProvider session={{authenticated:true,user:snapshot.identity}} initialStore={store} initialSnapshot={snapshot}>
    <SyncBridge/><RockdevMediaPanel placeId={boulderId}/>
  </RockdevOfflineProvider>
</PhotoUploadsProvider></LanguageProvider>);
render();
Object.assign(window,{offlinePhotoFixtureReady:true,
  offlinePhotoConnection:(value:boolean)=>{connected=value;window.dispatchEvent(new Event(value?"online":"offline"));},offlinePhotoJournal:()=>store.queueEntries(),
  offlinePhotoRemount:async()=>{
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");
    store.close();store=reopened;flushSync(()=>render());
  },
  offlinePhotoRestart:async()=>{
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");
    try{
      const entries=await reopened.queueEntries();
      const photos=entries.flatMap(entry=>entry.batch.schemaVersion===9?entry.batch.operations.filter(operation=>operation.kind==="PHOTO_ADD"||operation.kind==="PHOTO_REPLACEMENT"):[]);
      const draftFiles=await Promise.all(photos.map(async operation=>({id:operation.localPhotoId,
        bytes:Array.from(await reopened.getProtectedObject(operation.localPhotoId,userId)??[]),
        foreign:await reopened.getProtectedObject(operation.localPhotoId,"00000000-0000-4000-8000-000000000999")!==undefined})));
      return {entries,photo:await reopened.getProtectedObject(photoId,userId),draftFiles};
    }
    finally{reopened.close();}
  }});
