import React from "react";
import {createRoot} from "react-dom/client";
import type {RockdevOfflineSnapshot} from "../src/offline-storage.js";
import {RockdevEncryptedOfflineStore} from "../src/offline-storage.js";
import {RockdevOfflineProvider} from "../src/RockdevOfflineContext.js";
import {PhotoUploadsProvider} from "../src/PhotoUploads.js";
import {RockdevMediaPanel} from "../src/RockdevMediaPanel.js";

const userId="118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const boulderId="218fd3dd-7f55-7c33-b2c7-66c6f7f14d2c";
const photoId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
const raster=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),char=>char.charCodeAt(0));
Object.defineProperty(navigator,"onLine",{configurable:true,get:()=>false});
const store=await RockdevEncryptedOfflineStore.create("123456");
await store.putProtectedObject(photoId,userId,raster);
const snapshot={identity:{id:userId,displayName:"Offline browser fixture"},cachedAt:new Date().toISOString(),
  workspace:{schemaVersion:11,placeHierarchy:{places:[{placeId:boulderId,parentPlaceId:null}]}},
  mediaByPlace:{[boulderId]:{schemaVersion:2,contract:"topomare.rockdev.place-media.v2",placeId:boulderId,
    scopeKind:"BOULDER",acceptsNewBoulderMedia:false,capabilities:{canAddBoulder:false,canAddPhoto:false,
      canDrawTopo:false,isAdmin:false},boulders:[{id:boulderId,parentPlaceId:null,name:"Saved Boulder",source:"DIRECT",
      createdAt:new Date().toISOString(),photos:[{id:photoId,mimeType:"image/png",width:1,height:1,
        capturedAt:new Date().toISOString()}]}]}}} as unknown as RockdevOfflineSnapshot;
createRoot(document.getElementById("root")!).render(<PhotoUploadsProvider>
  <RockdevOfflineProvider session={{authenticated:true,user:snapshot.identity}} initialStore={store} initialSnapshot={snapshot}>
    <RockdevMediaPanel placeId={boulderId}/>
  </RockdevOfflineProvider>
</PhotoUploadsProvider>);
Object.assign(window,{offlinePhotoFixtureReady:true});
