import ts from 'typescript';
import projection from '../src/platform-integration-operations.v1.json' with {type:'json'};
import {readFileSync} from 'node:fs';
import { describe, expect, it } from "vitest";
import { platformOperationId } from "../src/platform-operation.js";

describe("Platform operation projection", () => {
  it.each([
    ['GET', '/v1/rockdev/places/abc1837b-4a12-58b8-b2cc-3bf1eaf761aa/source-maps/a85bdd82-a9e7-5267-a4d5-58b99b81e47c/19c061e970d44fa7f38db60743c8bf5615a5ce866c7315a834f35a0dbf699315', 'rockdev.get.v1.places.by-placeId.source-maps.by-assetId.by-sha256'],
    ['GET', '/v1/rockdev/geography', 'rockdev.get.v1.geography'],
    ['GET', '/v1/rockdev/geography/catalogue', 'rockdev.get.v1.geography.catalogue'],
    ['GET', '/v1/rockdev/geography/catalogue/regions/fixture-spain/datasets', 'rockdev.get.v1.geography.catalogue.regions.by-regionId.datasets'],
    ['GET', '/v1/rockdev/geography/catalogue/regions/portugal/coverage', 'rockdev.get.v1.geography.catalogue.regions.by-regionId.coverage'],
    ['GET', '/v1/rockdev/geography/catalogue/datasets/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02', 'rockdev.get.v1.geography.catalogue.datasets.by-id'],
    ['POST', '/v1/rockdev/geography/catalogue/operations', 'rockdev.post.v1.geography.catalogue.operations'],
    ['PUT', '/v1/rockdev/geography/catalogue/uploads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/geologia.shp?offset=0&final=1', 'rockdev.put.v1.geography.catalogue.uploads.by-group.by-name'],
    ['GET', '/v1/rockdev/leads?west=-9&south=38&east=-8&north=39&busted=true', 'rockdev.get.v1.leads'],
    ['GET', '/v1/rockdev/leads/matches?state=PENDING', 'rockdev.get.v1.leads.matches'],
    ['GET', '/v1/rockdev/leads/migration', 'rockdev.get.v1.leads.migration'],
    ['GET', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02', 'rockdev.get.v1.leads.by-id'],
    ['POST', '/v1/rockdev/leads', 'rockdev.post.v1.leads'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/findings', 'rockdev.post.v1.leads.by-id.findings'],
    ['POST', '/v1/rockdev/leads/findings/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/withdrawal', 'rockdev.post.v1.leads.findings.by-id.withdrawal'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/merge', 'rockdev.post.v1.leads.by-id.merge'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/split', 'rockdev.post.v1.leads.by-id.split'],
    ['POST', '/v1/rockdev/leads/matches/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/decision', 'rockdev.post.v1.leads.matches.by-id.decision'],
    ['POST', '/v1/rockdev/leads/migration', 'rockdev.post.v1.leads.migration'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/searched', 'rockdev.post.v1.leads.by-id.searched'],
    ['POST', '/v1/rockdev/leads/searched/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/withdrawal', 'rockdev.post.v1.leads.searched.by-id.withdrawal'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/resolution', 'rockdev.post.v1.leads.by-id.resolution'],
    ['POST', '/v1/rockdev/leads/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/confirmation', 'rockdev.post.v1.leads.by-id.confirmation'],
    ['GET', '/v1/rockdev/leads/searched?west=-9&south=38&east=-8&north=39', 'rockdev.get.v1.leads.searched'],
    ['GET', '/v1/rockdev/detection/coverage?west=-9&south=38&east=-8&north=39', 'rockdev.get.v1.detection.coverage'],
    ['POST', '/v1/rockdev/detection/overview', 'rockdev.post.v1.detection.overview'],
    ['POST', '/v1/rockdev/detection/priorities', 'rockdev.post.v1.detection.priorities'],
    ['GET', '/v1/rockdev/detection/plans', 'rockdev.get.v1.detection.plans'],
    ['POST', '/v1/rockdev/detection/plans/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/actions', 'rockdev.post.v1.detection.plans.by-id.actions'],
    ['PUT', '/v1/rockdev/detection/controls', 'rockdev.put.v1.detection.controls'],
    ['POST', '/v1/rockdev/detection/sync', 'rockdev.post.v1.detection.sync'],
    ['GET', '/v1/rockdev/learning/regional', 'rockdev.get.v1.learning.regional'],
    ['POST', '/v1/rockdev/learning/regional/rounds', 'rockdev.post.v1.learning.regional.rounds'],
    ['POST', '/v1/rockdev/learning/regional/rollbacks', 'rockdev.post.v1.learning.regional.rollbacks'],
    ['PUT', '/v1/rockdev/learning/regional/controls', 'rockdev.put.v1.learning.regional.controls'],
    ['GET', '/v1/rockdev/search-areas?busted=true', 'rockdev.get.v1.search-areas'],
    ['POST', '/v1/rockdev/search-areas/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/exploration', 'rockdev.post.v1.search-areas.by-id.exploration'],
    ['GET', '/v1/rockdev/geography/archives/protomaps-world.pmtiles', 'rockdev.get.v1.geography.archive'],
    ['HEAD', '/v1/rockdev/geography/archives/protomaps-world.pmtiles', 'rockdev.head.v1.geography.archive'],
    ["GET", "/v1/rockdev/places/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/publication", "rockdev.get.v1.places.by-placeId.publication"],
    ["GET", "/v1/rockdev/places/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/publication/preview?action=APPROVE", "rockdev.get.v1.places.by-placeId.publication.preview"],
    ["POST", "/v1/rockdev/places/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/publication/approve", "rockdev.post.v1.places.by-placeId.publication.approve"],
    ["POST", "/v1/rockdev/places/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/publication/withdraw", "rockdev.post.v1.places.by-placeId.publication.withdraw"],
    ["GET", "/v1/rockdev/work-feed", "rockdev.get.v1.work-feed"],
    ["GET", "/v6/rockdev/map-catalog", "rockdev.get.v6.map-catalog"],
    ["GET", "/v2/rockdev/overlays", "rockdev.get.v2.overlays"],
    ["GET", "/v2/rockdev/overlays/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/tiles/12/1900/1560.mvt?budget=4096", "rockdev.get.v2.overlays.by-sourceId.by-releaseId.tiles.by-z.by-x.by-y.mvt"],
    ["GET", "/v2/rockdev/land-datasets", "rockdev.get.v2.land-datasets"],
    ["POST", "/v2/rockdev/land-datasets/refresh", "rockdev.post.v2.land-datasets.refresh"],
    ["POST", "/v13/rockdev/map-packs", "rockdev.post.v13.map-packs"],
    ["GET", "/v13/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02", "rockdev.get.v13.map-packs.by-packId"],
    ["GET", "/v13/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/file", "rockdev.get.v13.map-packs.by-packId.file"],
    ["GET", "/v2/rockdev/scanning/datasets", "rockdev.get.v2.scanning.datasets"],
    ["GET", "/v2/rockdev/scanning/datasets/features?q=Arrabida", "rockdev.get.v2.scanning.datasets.features"],
    ["POST", "/v2/rockdev/scanning/datasets/identify", "rockdev.post.v2.scanning.datasets.identify"],
    ["POST", "/v2/rockdev/scanning/datasets/preview", "rockdev.post.v2.scanning.datasets.preview"],
    ["GET", "/v2/rockdev/scanning/datasets/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/tiles/12/1900/1560.mvt", "rockdev.get.v2.scanning.datasets.by-sourceId.by-snapshotId.tiles.by-z.by-x.by-y.mvt"],

    ["GET", "/v5/rockdev/map-catalog", "rockdev.get.v5.map-catalog"],
    ["GET", "/v1/rockdev/overlays", "rockdev.get.v1.overlays"],
    ["GET", "/v1/rockdev/overlays/features?q=Arrabida", "rockdev.get.v1.overlays.features"],
    ["POST", "/v1/rockdev/overlays/identify", "rockdev.post.v1.overlays.identify"],
    ["POST", "/v1/rockdev/overlays/object", "rockdev.post.v1.overlays.object"],
    ["POST", "/v1/rockdev/overlays/preview", "rockdev.post.v1.overlays.preview"],
    ["POST", "/v1/rockdev/overlays/install-icnf", "rockdev.post.v1.overlays.install-icnf"],
    ["GET", "/v1/rockdev/overlays/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/tiles/12/1900/1560.mvt", "rockdev.get.v1.overlays.by-sourceId.by-snapshotId.tiles.by-z.by-x.by-y.mvt"],
    ["GET", "/v4/rockdev/map-preferences", "rockdev.get.v4.map-preferences"],
    ["PATCH", "/v4/rockdev/map-preferences", "rockdev.patch.v4.map-preferences"],
    ["POST", "/v4/rockdev/navigation/route", "rockdev.post.v4.navigation.route"],
    ["POST", "/v12/rockdev/map-packs", "rockdev.post.v12.map-packs"],
    ["GET", "/v12/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02", "rockdev.get.v12.map-packs.by-packId"],
    ["GET", "/v12/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/file", "rockdev.get.v12.map-packs.by-packId.file"],
    ["GET", "/v1/rockdev/map-appearance", "rockdev.get.v1.map-appearance"],
    ["POST", "/v1/rockdev/map-appearance", "rockdev.post.v1.map-appearance"],
    ["GET", "/v6/rockdev/places/children?includeArchived=false&limit=200", "rockdev.get.v6.places.children"],
    ["GET", "/v11/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/file", "rockdev.get.v11.map-packs.by-packId.file"],
    ["GET", "/v1/rockdev/maps/google-3d/configuration", "rockdev.get.v1.maps.google-3d.configuration"],
    ["POST", "/v1/rockdev/maps/google-3d/starts", "rockdev.post.v1.maps.google-3d.starts"],
    ["POST", "/v1/rockdev/maps/google-3d/observations", "rockdev.post.v1.maps.google-3d.observations"],
    ["POST", "/v1/rockdev/maps/google-3d/tests", "rockdev.post.v1.maps.google-3d.tests"],
    ["GET", "/v14/rockdev/offline/workspace", "rockdev.get.v14.offline.workspace"],
    ["POST", "/v11/rockdev/offline/batches", "rockdev.post.v11.offline.batches"],
    ["GET", "/v10/rockdev/map-packs/018fd3dd-7f55-7c33-b2c7-66c6f7f14d02/file", "rockdev.get.v10.map-packs.by-packId.file"],
    ["POST", "/v3/rockdev/access/approaches", "rockdev.post.v3.access.approaches"],
    ["POST", "/v6/rockdev/place-promotion-snapshots", "rockdev.post.v6.place-promotion-snapshots"],
  ])("identifies %s %s", (method, path, operation) => {
    expect(platformOperationId(method, path)).toBe(operation);
  });

  it("keeps hierarchy detail on the registered place-detail authorization route", () => {
    const placeId = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02";
    expect(platformOperationId(
      "GET",
      `/v5/rockdev/places/${placeId}?detailContract=6`,
    )).toBe("rockdev.get.v5.places.by-placeId");
  });
});

// New protected handlers must enter the cross-application authorization
// inventory before they can be reached by an authenticated browser.
it('registers every direct authorized server route',()=>{
 const file=new URL('../src/server.ts',import.meta.url),source=ts.createSourceFile(file.pathname,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true);
 const missing:string[]=[];
 function walk(node:ts.Node){
  if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&node.expression.expression.getText(source)==='server'&&
   ['get','post','patch','put','delete'].includes(node.expression.name.text)&&node.arguments[0]&&ts.isStringLiteral(node.arguments[0])){
   let protectedRoute=false;
   function check(child:ts.Node){if(ts.isCallExpression(child)&&child.expression.getText(source)==='authorized')protectedRoute=true;ts.forEachChild(child,check);}
   check(node);
   const method=node.expression.name.text.toUpperCase(),path=node.arguments[0].text;
   if(protectedRoute&&!projection.operations.some(o=>o.method===method&&o.routeTemplate===path))missing.push(method+' '+path);
  }
  ts.forEachChild(node,walk);
 }
 walk(source);expect(missing).toEqual([]);
});
