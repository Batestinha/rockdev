import {verifyRockdevOfflinePermit} from "../src/offline-permit.js";
import {RockdevEncryptedOfflineStore} from "../src/offline-storage.js";

Object.assign(window,{verifyOfflinePermit:verifyRockdevOfflinePermit,
  saveProtectedPhoto:async(userId:string)=>{
    const photoId="618fd3dd-7f55-7c33-b2c7-66c6f7f14d30";
    const store=await RockdevEncryptedOfflineStore.create("123456");
    await store.putProtectedObject(photoId,userId,new Uint8Array([1,2,3,4]));store.close();
    return photoId;
  },
  reopenProtectedPhoto:async(userId:string,photoId:string)=>{
    const store=await RockdevEncryptedOfflineStore.unlock("123456");
    try{return {own:[...(await store.getProtectedObject(photoId,userId)??[])],
      other:await store.getProtectedObject(photoId,"718fd3dd-7f55-7c33-b2c7-66c6f7f14d31")};}
    finally{store.close();}
  }});
