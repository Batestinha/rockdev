import { beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalJson, rockdevPlacePageScope } from "@topomare/rockdev-contracts";
import { createHash } from "node:crypto";
import { confirmContainer, createBoulder, loadPlaceCommands, loadPlaceDetail, loadPlaceChildren, loadPlaceInventory, loadMapChildrenPage,loadMapNodeViewport,positionBoulder, previewContainer, updatePlaceGeometry } from "../src/place-api.js";
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {filterMapPlaces,mapVectorKinds,defaultMapVectorStages} from '../src/map-vector-filter.js';
import type {RockdevPlaceV5} from '../src/current-places.js';

const { api } = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock("@topomare/rockdev-web-ui", () => ({ apiRequest: api }));
const id = "10000000-0000-4000-8000-000000000001";
const other = "10000000-0000-4000-8000-000000000002";
const date = "2026-09-12T12:00:00.000Z";
const response = (body: unknown) => new Response(JSON.stringify(body));

describe("current place browsing transport", () => {
  beforeEach(() => api.mockReset());

  it('opens a canonical landmark through a saved alias and keeps its scouted stage on the map',async()=>{
    const record=ClimbingRecordSchema.parse({id:'source:opaque',revision:4,kind:'PLACE',name:'Source landmark',description:'',parentId:null,
      visibility:'PRIVATE',stage:'SCOUTED',generated:false,spatial:{point:{type:'Point',coordinates:[-9,38]},footprint:null,
        horizontalUncertaintyMetres:500,precision:'APPROXIMATE',evidenceIds:['guide:page']},sources:[],media:[],characteristics:[],establishment:[],
      grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
    const owner=new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([{record,updatedAt:date}],new Map([['saved:alias',record.id]]),'epoch'));
    const direct={transport:'DIRECT'},detail={...owner.detail('saved:alias'),capabilities:{rename:direct,lifecycle:direct,position:direct,geometry:direct}};
    api.mockResolvedValueOnce(response(detail));
    const loaded=await loadPlaceDetail('saved:alias');expect(loaded.place.placeId).toBe('source:opaque');
    expect(loaded.place).toMatchObject({kind:'PLACE',lifecycle:'SCOUTED',record:{spatial:{horizontalUncertaintyMetres:500}}});
    api.mockResolvedValueOnce(response({...detail,requestedId:'crossed'}));
    await expect(loadPlaceDetail('saved:alias')).rejects.toThrow(/different place/);
    const query={west:-10,south:37,east:-8,north:39,zoom:15},page=owner.page({...query,view:'VIEWPORT'},v=>createHash('sha256').update(JSON.stringify(v)).digest('hex'));
    api.mockResolvedValueOnce(response(page));
    const viewport=await loadMapNodeViewport(query);
    // A generic PLACE is not a map vector kind since 46aa7fd8 (2026-11-07); it loads with its stage but is not drawn.
    expect(viewport.places.map(p=>[p.placeId,p.lifecycle])).toEqual([[record.id,'SCOUTED']]);
    expect(filterMapPlaces<RockdevPlaceV5>(viewport.places,mapVectorKinds,defaultMapVectorStages)).toEqual([]);
    api.mockResolvedValueOnce(response(owner.page({view:'CHILDREN'},v=>String(v))));
    expect((await loadMapChildrenPage({cursor:'opaque%7Bcursor%7D'})).places).toHaveLength(1);
    expect(new URL(api.mock.calls.at(-1)![0],'https://example.invalid').searchParams.get('cursor')).toBe('opaque%7Bcursor%7D');
  });

  it('loads the written inventory with candidates and bounded filters',async()=>{
    const page={schemaVersion:1,contract:'topomare.rockdev.place-inventory.v1',entries:[],truncated:false,nextCursor:null};
    api.mockResolvedValueOnce(response(page));
    expect(await loadPlaceInventory({q:'cliff',includeCandidates:true,limit:250})).toEqual(page);
    const url=new URL(api.mock.calls[0]![0],'https://example.invalid');
    expect(url.pathname).toBe('/v5/rockdev/places/inventory');
    expect(url.searchParams.get('includeCandidates')).toBe('true');
  });

  it("binds paginated hierarchy children to parent filters with strict bounded responses", async () => {
    const query = { parentPlaceId: other, includeArchived: false, limit: 2 };
    const scope = rockdevPlacePageScope("CHILDREN", query);
    const row = { placeId: id, name: "Needle %", kind: "BOULDER", source: "DIRECT", lifecycle: "POTENTIAL_UNVISITED",
      parentPlaceId: other, depth: 1, location: null, hasChildren: false, breadcrumbs: [] };
    const page = { schemaVersion: 2, contract: "topomare.rockdev.place-page.v2", scope, places: [row], nextCursor: null };
    api.mockResolvedValueOnce(response(page));
    expect(await loadPlaceChildren(query)).toEqual(page);
    const url = new URL(api.mock.calls[0]![0], "https://example.invalid");
    expect(url.pathname).toBe("/v4/rockdev/places/children");
    expect(url.searchParams.get("parentPlaceId")).toBe(other);
    expect(url.searchParams.get("includeArchived")).toBe("false");
    expect(api.mock.calls[0]![1]).toMatchObject({ cache: "no-store", redirect: "error", signal: expect.any(AbortSignal) });
    api.mockResolvedValueOnce(response({ ...page, scope: { ...scope, includeArchived: true } }));
    await expect(loadPlaceChildren(query)).rejects.toThrow(/different view/u);
    api.mockResolvedValueOnce(response({ ...page, places: [{ ...row, sourceCredential: "forbidden" }] }));
    await expect(loadPlaceChildren(query)).rejects.toThrow();
    api.mockResolvedValueOnce(new Response("x".repeat(4_194_305)));
    await expect(loadPlaceChildren(query)).rejects.toThrow(/size limit/u);
    await expect(loadPlaceChildren({ limit: 101 })).rejects.toThrow();
    expect(api).toHaveBeenCalledTimes(4);
  });

  it("loads selected detail independently of a viewport and rejects a crossed place identity", async () => {
    const place = { placeId: id, name: "Unlocated Boulder", kind: "BOULDER", featureKind: "BOULDER", source: "DIRECT", lifecycle: "POTENTIAL_UNVISITED",
      parentPlaceId: other, depth: 1, location: null, positionSource: null, originatingCandidateId: null,
      aggregateRevision: 1, geometryRevision: 1, createdAt: date, updatedAt: date,
      characteristics:[],
      management: { renameMode: "DIRECT", deletion: { status: "ALLOWED", blockers: [] } } };
    const blocked = { transport: "BLOCKED", reason: "permission_denied" };
    const detail = { schemaVersion: 6, contract: "topomare.rockdev.place-detail.v6", place,ancestorChain:[],
      capabilities: { rename: blocked, lifecycle: blocked, position: blocked, geometry: blocked } };
    api.mockResolvedValueOnce(response(detail));
    expect((await loadPlaceDetail(id)).place.placeId).toBe(id);
    expect(api.mock.calls[0]![0]).toBe(`/v5/rockdev/places/${id}?detailContract=6`);
    api.mockResolvedValueOnce(response({ ...detail, place: { ...place, placeId: other } }));
    await expect(loadPlaceDetail(id)).rejects.toThrow(/different place/u);
    api.mockResolvedValueOnce(new Response(JSON.stringify({ message: "View permission withdrawn" }), { status: 403 }));
    await expect(loadPlaceDetail(id)).rejects.toMatchObject({ status: 403, message: "View permission withdrawn" });
    api.mockResolvedValueOnce(response({place,replayed:true}));
    expect((await createBoulder({mutationId:id,parentPlaceId:other,expectedParentAggregateRevision:1,name:place.name})).place).toEqual(place);
    expect(JSON.parse(api.mock.calls.at(-1)![1].body)).not.toHaveProperty("location");
  });

  it("binds retained geometry previews and Mergin confirmations to the exact reviewed request", async () => {
    const footprint={type:"Polygon" as const,coordinates:[[[-9,38],[-8.99,38],[-9,38.01],[-9,38]] as [number,number][]]};
    const labelPoint={type:"Point" as const,coordinates:[-8.999,38.001] as [number,number]};
    const request={mutationId:id,parentPlaceId:other,expectedParentAggregateRevision:2,kind:"SECTOR" as const,name:"Shelf",
      basis:{mode:"PROVISIONAL" as const,labelPoint,footprint}};
    const preview={schemaVersion:2,contract:"topomare.rockdev.place-geometry-preview.v2",previewId:id,actorUserId:other,
      requestSha256:createHash("sha256").update(canonicalJson(request)).digest("hex"),expiresAt:date,
      parentPlaceId:other,parentAggregateRevision:2,childRevisionBindings:[],computedFootprint:footprint,computedLabelPoint:labelPoint,directSiblingSubtreeIds:[]};
    api.mockResolvedValueOnce(response(preview));expect(await previewContainer(request)).toEqual(preview);
    api.mockResolvedValueOnce(response({...preview,requestSha256:"a".repeat(64)}));
    await expect(previewContainer(request)).rejects.toThrow(/reviewed parent and request/u);
    const confirm={mutationId:other,previewId:id,requestSha256:preview.requestSha256};
    api.mockRejectedValueOnce(new TypeError("Response lost")).mockRejectedValueOnce(new TypeError("Still offline"));
    await expect(confirmContainer(confirm)).rejects.toThrow("Response lost");
    await expect(confirmContainer(confirm)).rejects.toThrow("Still offline");
    expect(api.mock.calls.at(-1)![1].body).toBe(api.mock.calls.at(-2)![1].body);
    expect(JSON.parse(api.mock.calls.at(-1)![1].body)).toEqual(confirm);
    const edit={mutationId:id,expectedAggregateRevision:2,expectedGeometryRevision:1,expectedSourceProjectVersion:7,reason:"Reviewed field boundary",labelPoint,footprint};
    const command={schemaVersion:1,contract:"topomare.rockdev.place-mergin-command.v1",commandId:id,placeId:other,placeKind:"SECTOR",
      source:{projectId:"field",featureId:other,fieldSchemaVersion:"rockdev-field-v2"},actor:{kind:"PLATFORM_USER",subject:id},request:{...edit,operation:"CONTAINER_GEOMETRY"},
      requestSha256:"a".repeat(64),status:"queued",statusRevision:1,createdAt:date,statusAt:date};
    api.mockResolvedValueOnce(response({command,replayed:false}));
    expect(await updatePlaceGeometry(other,edit)).toEqual({command,replayed:false});
    api.mockResolvedValueOnce(response({command:{...command,request:{...command.request,expectedGeometryRevision:2}},replayed:true}));
    await expect(updatePlaceGeometry(other,edit)).rejects.toThrow(/reviewed place change/u);
  });

  it("keeps Mergin command history tied to its selected place, cursor and maximum count", async () => {
    const command = { schemaVersion: 1, contract: "topomare.rockdev.place-mergin-command.v1", commandId: other,
      placeId: id, placeKind: "BOULDER", source: { projectId: "field", featureId: id, fieldSchemaVersion: "rockdev-field-v2" },
      actor: { kind: "PLATFORM_USER", subject: other }, request: { mutationId: other, operation: "RENAME", name: "Corrected name",
        expectedAggregateRevision: 1, expectedGeometryRevision: 1, expectedSourceProjectVersion: 1, reason: "Field correction" },
      requestSha256: "a".repeat(64), status: "queued", statusRevision: 1, createdAt: date, statusAt: date };
    const page = { schemaVersion: 1, contract: "topomare.rockdev.place-mergin-command-list.v1", placeId: id, commands: [command], nextCursor: "next" };
    api.mockResolvedValueOnce(response(page));
    expect(await loadPlaceCommands(id, { limit: 1 })).toEqual(page);
    expect(api.mock.calls[0]![0]).toBe(`/v4/rockdev/places/${id}/mergin-commands?limit=1`);
    for (const changed of [
      { ...page, placeId: other }, { ...page, commands: [{ ...command, placeId: other }] },
      { ...page, commands: [command, command] },
    ]) {
      api.mockResolvedValueOnce(response(changed));
      await expect(loadPlaceCommands(id, { limit: 1 })).rejects.toThrow(/selected place or page/u);
    }
    api.mockResolvedValueOnce(response(page));
    await expect(loadPlaceCommands(id, { limit: 1, cursor: "next" })).rejects.toThrow(/selected place or page/u);

    const position = { mutationId: other, expectedAggregateRevision: 1, expectedGeometryRevision: 1,
      expectedSourceProjectVersion: 1, reason: "GPS observation", location: { type: "Point" as const, coordinates: [-9.125, 38.5] as [number,number] },
      positionSource: "GPS" as const, accuracyMetres: 4.25, observedAt: date };
    const acknowledgement = { command: { ...command, request: { ...position, operation: "BOULDER_POSITION" } }, replayed: true };
    api.mockRejectedValueOnce(new TypeError("Response lost")).mockResolvedValueOnce(response(acknowledgement));
    await expect(positionBoulder(id, position)).rejects.toThrow("Response lost");
    expect(await positionBoulder(id, position)).toEqual(acknowledgement);
    expect(api.mock.calls.at(-1)![1].body).toBe(api.mock.calls.at(-2)![1].body);
    expect(api.mock.calls.at(-1)![0]).toBe(`/v4/rockdev/places/${id}/position`);
    api.mockResolvedValueOnce(response({ ...acknowledgement,
      command: { ...acknowledgement.command, request: { ...acknowledgement.command.request, accuracyMetres: 10 } } }));
    await expect(positionBoulder(id, position)).rejects.toThrow(/reviewed Boulder change/u);
  });
});
