import {randomUUID} from "node:crypto";
import {describe,expect,it} from "vitest";
import {RockdevDgtPreviewSchema} from "@topomare/rockdev-contracts";
import {RockdevDgtAcquisitionService} from "../src/rockdev/dgt-acquisition-service.js";
import {discoveryDigest as hash} from "../src/rockdev/discovery-support.js";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("DGT preview renewal",()=>{
  it("retains identical inventories for distinct requests while rejecting conflicting replay",async()=>{
    await discoveryDatabaseFixture(file!,async(owner,pool)=>{
      const service=new RockdevDgtAcquisitionService(pool),actor=randomUUID(),catalog=randomUUID();
      const catalogSha256=hash(randomUUID()),policyId=randomUUID();
      const geometry={type:"Polygon" as const,coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]]};
      const policy={schemaVersion:1 as const,collectionKey:"MDT_50CM" as const,collectionId:"fixture-mdt",
        providerCatalogSha256:catalogSha256,allowedAssetKeys:["data"],allowedOrigins:["https://cdd.dgterritorio.gov.pt"],
        allowedPathPrefixes:["/dgt-be/v1/download/"],gdalProfile:"DGT_MDT_50CM_GEOTIFF_V1" as const,
        licenseSha256:hash("fixture license"),attribution:"Synthetic DGT fixture",agentImageDigest:"sha256:"+hash("fixture image")};
      await service.addCollectionPolicy(actor,{mutationId:randomUUID(),policyId,policy,policySha256:hash(policy)});
      await owner.query(`INSERT INTO rockdev.dgt_catalog_snapshots
        (id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
        VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`,[catalog,catalogSha256]);
      await owner.query(`INSERT INTO rockdev.dgt_collection_snapshots
        (id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at)
        VALUES($1,$2,'fixture-mdt','Synthetic DGT fixture',$3,'DOWNLOADABLE',$4,clock_timestamp())`,
        [randomUUID(),catalog,catalogSha256,policyId]);
      const asset={collectionId:policy.collectionId,itemId:"tile-001",footprint:geometry,assetKey:"data",
        stableMetadataSha256:hash("fixture metadata"),estimatedBytes:100};
      const inventorySha256=hash([asset]);
      const previews=[];
      for(let n=0;n<2;n++) {
        const previewId=randomUUID();
        const request=(await owner.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests
          (id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys,requested_at)
          VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]',clock_timestamp()-interval '1 second')
          RETURNING ST_Area(geometry::geography) area,ST_Area(ST_Envelope(geometry)::geography) envelope`,
          [previewId,actor,hash(previewId),JSON.stringify(geometry)])).rows[0]!;
        const now=Date.now(),preview=RockdevDgtPreviewSchema.parse({previewId,state:"READY",geometry,
          polygonAreaSquareMetres:request.area,envelopeAreaSquareMetres:request.envelope,collections:["MDT_50CM"],
          inventory:[{ordinal:0,...asset}],inventorySha256,estimatedBytes:100,catalogSha256,
          policySetSha256:hash([hash(policy)]),attribution:[policy.attribution],licenseSha256:[policy.licenseSha256],
          createdAt:new Date(now).toISOString(),expiresAt:new Date(now+3600000).toISOString()});
        expect(await service.completePreview(preview)).toEqual(preview);
        expect(await service.completePreview(preview)).toEqual(preview);
        previews.push(preview);
      }
      expect((await owner.query("SELECT count(*)::int n FROM rockdev.dgt_acquisition_previews WHERE inventory_sha256=$1",[inventorySha256])).rows[0]!.n).toBe(2);
      const first=previews[0]!;
      await expect(service.completePreview({...first,createdAt:new Date(Date.parse(first.createdAt)+1).toISOString(),
        expiresAt:new Date(Date.parse(first.expiresAt)+1).toISOString()})).rejects.toMatchObject({code:"agent_submission_mismatch"});
      expect(await service.preview(actor,first.previewId)).toEqual(first);
    });
  });
});
