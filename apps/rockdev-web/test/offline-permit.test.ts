import {generateKeyPairSync,sign} from "node:crypto";
import {describe,expect,it} from "vitest";
import {ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT} from "@topomare/rockdev-contracts";
import {offlinePermitRenewalDue,verifyRockdevOfflinePermit} from "../src/offline-permit.js";

const userId="118fd3dd-7f55-7c33-b2c7-66c6f7f14d2b";
const deviceId="318fd3dd-7f55-7c33-b2c7-66c6f7f14d2d";
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const publicJwk=publicKey.export({format:"jwk"}) as {kty:"OKP";crv:"Ed25519";x:string};

function permit(overrides:Record<string,unknown>={}){
  const iat=Math.floor(Date.now()/1000);
  const header=Buffer.from(JSON.stringify({alg:"EdDSA",kid:"test-key",typ:"rockdev-offline-permit+jwt"})).toString("base64url");
  const claims=Buffer.from(JSON.stringify({schemaVersion:1,contract:ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT,
    iss:"topomare-platform",aud:"rockdev-offline-field",sub:userId,deviceId,
    permitId:"418fd3dd-7f55-7c33-b2c7-66c6f7f14d2e",applicationKey:"rockdev",
    permissions:["rockdev.view","rockdev.topo.draw"],iat,exp:iat+30*24*60*60,...overrides})).toString("base64url");
  const message=`${header}.${claims}`;
  return {schemaVersion:1 as const,contract:ROCKDEV_OFFLINE_PERMIT_V1_CONTRACT,
    token:`${message}.${sign(null,Buffer.from(message),privateKey).toString("base64url")}`,
    keyId:"test-key",publicKey:publicJwk};
}

describe("offline authoring permit verification",()=>{
  it("accepts only a valid signature for the current account, device and grant",async()=>{
    await expect(verifyRockdevOfflinePermit(permit(),userId,deviceId,"rockdev.topo.draw")).resolves.toBeUndefined();
    await expect(verifyRockdevOfflinePermit(permit(),userId,deviceId,"rockdev.photo.add"))
      .rejects.toThrow("does not grant");
    await expect(verifyRockdevOfflinePermit(permit(),"518fd3dd-7f55-7c33-b2c7-66c6f7f14d2f",deviceId))
      .rejects.toThrow("another account");
  });

  it("rejects a changed signature and expired permit",async()=>{
    const valid=permit();
    const signature=valid.token.split(".")[2]!;
    const tampered={...valid,token:valid.token.slice(0,-signature.length)+
      `${signature[0]==="A"?"B":"A"}${signature.slice(1)}`};
    await expect(verifyRockdevOfflinePermit(tampered,userId,deviceId)).rejects.toThrow("signature failed");
    const iat=Math.floor(Date.now()/1000)-31*24*60*60;
    await expect(verifyRockdevOfflinePermit(permit({iat,exp:iat+30*24*60*60}),userId,deviceId))
      .rejects.toThrow("expired");
  });

  it("schedules renewal before the 30-day permit expires",()=>{
    const iat=Math.floor(Date.now()/1000)-24*24*60*60;
    expect(offlinePermitRenewalDue(permit({iat,exp:iat+30*24*60*60}))).toBe(true);
    expect(offlinePermitRenewalDue(permit())).toBe(false);
    expect(offlinePermitRenewalDue(undefined)).toBe(true);
  });
});
