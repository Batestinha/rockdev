import {describe,expect,it} from "vitest";
import {CATALOG_PROPOSAL_V4_CONTRACT,CatalogProposalEnvelopeV4Schema,CHARACTERISTIC_REGISTRY_CONTRACT,
  CHARACTERISTIC_REGISTRY_SHA256,CHARACTERISTIC_REGISTRY_VERSION} from "../src/index.js";
const id=(digit:string)=>`${digit.repeat(8)}-${digit.repeat(4)}-4${digit.repeat(3)}-8${digit.repeat(3)}-${digit.repeat(12)}`;
const sha=(digit:string)=>digit.repeat(64);
describe("Catalog proposal v4",()=>{it("accepts a nullable problem name only with a stable code and drawing revision",()=>{
  const value={schemaVersion:4,contract:CATALOG_PROPOSAL_V4_CONTRACT,characteristicRegistry:{contract:CHARACTERISTIC_REGISTRY_CONTRACT,
    version:CHARACTERISTIC_REGISTRY_VERSION,sha256:CHARACTERISTIC_REGISTRY_SHA256},sourceSystem:"ROCKDEV",sourceRecordId:"fixture",
    sourceVersion:"1",idempotencyKey:"fixture:1",submittedByUserId:id("1"),changes:[
      {entityKind:"PLACE",localRef:"b",placeKind:"BOULDER",name:"B",aliases:[],characteristics:[],visibility:"MEMBERS"},
      {entityKind:"PROBLEM",localRef:"p",boulder:{kind:"SOURCE",localRef:"b"},name:null,stableCode:"R001",description:"D",characteristics:[],visibility:"MEMBERS"},
      {entityKind:"TOPO",localRef:"t",origin:"ROCKDEV_DRAWPILE",photoBlobSha256:sha("a"),backgroundPixelSha256:sha("b"),
        exportBundleSha256:sha("c"),drawingDocumentId:id("2"),drawingExportBundleId:id("3"),visibility:"MEMBERS",
        drawingRevision:{drawingRevisionId:id("4"),revisionNumber:1,recordingPrefixSha256:sha("d"),snapshotSha256:sha("e"),
          renderedPngSha256:sha("f"),verifiedAt:"2026-09-22T00:00:00Z"},lines:[{problem:{kind:"SOURCE",localRef:"p"},layerId:"R001",label:"R001"}]},
    ],provenance:[{kind:"DRAWING_EXPORT",reference:"fixture",observedAt:"2026-09-22T00:00:00Z"}]};
  expect(CatalogProposalEnvelopeV4Schema.safeParse(value).success).toBe(true);
  expect(CatalogProposalEnvelopeV4Schema.safeParse({...value,changes:value.changes.map(change=>change.entityKind==="PROBLEM"?{...change,stableCode:undefined}:change)}).success).toBe(false);
});});
