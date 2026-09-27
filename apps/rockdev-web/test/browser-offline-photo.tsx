import React from "react";
import {createRoot} from "react-dom/client";
import type {RockdevOfflineSnapshot} from "../src/offline-storage.js";
import {RockdevEncryptedOfflineStore} from "../src/offline-storage.js";
import {RockdevOfflineProvider} from "../src/RockdevOfflineContext.js";
import {PhotoUploadsProvider} from "../src/PhotoUploads.js";
import {RockdevMediaPanel} from "../src/RockdevMediaPanel.js";

declare const __OFFLINE_PHOTO_FIXTURE__:{deviceId:string;boulderId:string;photoId:string;snapshot:RockdevOfflineSnapshot};
const {deviceId,boulderId,photoId,snapshot}=__OFFLINE_PHOTO_FIXTURE__;
const userId=snapshot.identity.id;
const raster=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),char=>char.charCodeAt(0));
Object.defineProperty(navigator,"onLine",{configurable:true,get:()=>false});
const store=await RockdevEncryptedOfflineStore.create("123456",deviceId,snapshot);
await store.putProtectedObject(photoId,userId,raster);
createRoot(document.getElementById("root")!).render(<PhotoUploadsProvider>
  <RockdevOfflineProvider session={{authenticated:true,user:snapshot.identity}} initialStore={store} initialSnapshot={snapshot}>
    <RockdevMediaPanel placeId={boulderId}/>
  </RockdevOfflineProvider>
</PhotoUploadsProvider>);
Object.assign(window,{offlinePhotoFixtureReady:true,offlinePhotoJournal:()=>store.queueEntries(),
  offlinePhotoRestart:async()=>{
    const reopened=await RockdevEncryptedOfflineStore.unlock("123456");
    try{return {entries:await reopened.queueEntries(),photo:await reopened.getProtectedObject(photoId,userId)};}
    finally{reopened.close();}
  }});
