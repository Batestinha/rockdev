import {GroupingPolicySchema as RockdevGroupingPolicyV1Schema,GroupingPreviewRequestSchema as RockdevGroupingPolicyPreviewRequestV1Schema,GroupingPreviewSchema as RockdevGroupingPolicyPreviewV1Schema,GroupingApplySchema as RockdevGroupingPolicyApplyRequestV1Schema,GroupingReceiptSchema as RockdevGroupingPolicyApplyResponseV1Schema} from '@topomare/rockexplorer/climbing/grouping';
import {RockdevMapNodeViewportQuerySchema} from '@topomare/rockdev-contracts';
import {canonicalJson,UuidSchema,rockdevPlacePageScope,RockdevMapAppearanceV1Schema,RockdevMapAppearanceUpdateV1Schema,RockdevPlaceInventoryQuerySchema,RockdevPlaceInventoryResponseSchema,RockdevBootstrapV5Schema,RockdevPlaceMerginCommandResponseSchema,RockdevPlaceMerginCommandListQuerySchema,RockdevPlaceMerginCommandListResponseSchema,RockdevBoulderPositionRequestSchema,RockdevContainerGeometryPreviewRequestSchema,RockdevFieldProjectionListResponseSchema,RockdevFieldProjectionRetryRequestSchema,RockdevFieldProjectionRetryResponseSchema,RockdevGeometryPreviewConfirmationRequestSchema,RockdevGeometryPreviewV2Schema,RockdevPlaceDeleteRequestSchema,RockdevPlaceDeleteResponseSchema,RockdevPlaceGeometryUpdateRequestSchema,RockdevPointPlaceProposalRequestSchema,RockdevSearchAreaRadiusRequestSchema,RockdevPlaceRenameRequestSchema,RockdevPlaceViewportQuerySchema,RockdevRegionCreateV2RequestSchema,RockdevBrowseQuerySchema,RockdevBrowseQueryV2Schema,RockdevBrowsePageV2Schema,RockdevPlaceViewportQueryV7Schema,RockdevBrowsePathPageSchema,RockdevBrowseTreeChildrenQuerySchema,RockdevBrowseTreePageSchema} from '@topomare/rockdev-contracts';
import {RockdevParentCandidateQuerySchema,RockdevParentCandidatesResponseSchema,RockdevPlacePageResponseSchema,currentPlacePageScope,RockdevBoulderCreateV3RequestSchema,RockdevSearchAreaRadiusCommitSchema,RockdevPlaceTreeQuerySchema,RockdevPlaceMutationResponseSchema,RockdevPlaceTransitionV2RequestSchema,RockdevPlaceDetailV6Schema,RockdevPlaceFeedResponseSchema,RockdevMapChildrenQuerySchema,RockdevMapChildrenPageSchema,MapNodeViewportV1Schema} from './current-places.js';
import { apiRequest } from "@topomare/rockdev-web-ui";
import { z } from "zod";
import { parseServerContract } from "./server-contract.js";
import {getPreferences} from './workspace-preferences.js';
import {RecordIdSchema} from '@topomare/rockexplorer/climbing/model';

async function request(path: string, init: RequestInit = {}): Promise<Response> {
  const deadline=AbortSignal.timeout(30_000);
  const headers=new Headers(init.headers);headers.set('x-rockdev-name-language',getPreferences().language);
  const response = await apiRequest(path, { ...init,headers, cache:"no-store",redirect:"error",
    signal:init.signal?AbortSignal.any([init.signal,deadline]):deadline });
  if (response.ok) return response;
  let message = `place request failed (${response.status})`;
  try {
    const body = await placeResponseJson(response,16_384) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string" && body.message) message = body.message;
    else if (typeof body.error === "string" && body.error) message = body.error;
  } catch { /* retain HTTP status */ }
  const error = new Error(message) as Error & { status?: number };
  error.status = response.status;
  throw error;
}

async function placeResponseJson(response:Response,limit=4_194_304):Promise<unknown> {
  const reader=response.body?.getReader();if(!reader)throw new Error("The place response is empty");
  const decoder=new TextDecoder("utf-8",{fatal:true});let bytes=0,text="";
  try { for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;
    if(bytes>limit)throw new Error("The place response exceeds its size limit; narrow the view");
    text+=decoder.decode(part.value,{stream:true});}text+=decoder.decode();
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
  return JSON.parse(text) as unknown;
}

export async function loadPlaceChildren(input:unknown,signal?:AbortSignal) {
  const scope=currentPlacePageScope("CHILDREN",input),parameters=new URLSearchParams({includeArchived:String(scope.includeArchived),limit:String(scope.limit)});
  if(scope.cursor)parameters.set("cursor",scope.cursor);
  if(scope.parentPlaceId)parameters.set("parentPlaceId",scope.parentPlaceId);
  if(scope.ancestorPlaceId)parameters.set("ancestorPlaceId",scope.ancestorPlaceId);
  const response=await request(`/v4/rockdev/places/children?${parameters}`,signal?{signal}:{});
  const result=RockdevPlacePageResponseSchema.parse(await placeResponseJson(response));
  if("scope" in result){
    if(canonicalJson(result.scope)!==canonicalJson(rockdevPlacePageScope("CHILDREN",input)))throw new Error("The place page belongs to a different view");
  }else if(result.parentPlaceId!==scope.parentPlaceId||result.places.length>scope.limit||
    new Set(result.places.map(place=>place.placeId)).size!==result.places.length||
    result.places.some(place=>place.parentPlaceId!==scope.parentPlaceId)){
    throw new Error("The place page belongs to a different view");
  }
  return result;
}

export async function loadPlaceInventory(input:unknown,signal?:AbortSignal) {
  const query=RockdevPlaceInventoryQuerySchema.parse(input);
  const parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const response=await request(`/v5/rockdev/places/inventory?${parameters}`,signal?{signal}:{});
  return z.union([RockdevBrowsePageV2Schema,RockdevPlaceInventoryResponseSchema]).parse(await placeResponseJson(response,16*1_048_576));
}

export async function loadBrowsePaths(input:unknown,signal?:AbortSignal) {
  const query=RockdevBrowseQuerySchema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,String(value));
  const response=await request(`/v6/rockdev/browse/paths?${parameters}`,signal?{signal}:{});
  return RockdevBrowsePathPageSchema.parse(await placeResponseJson(response,16*1_048_576));
}

export async function loadUnifiedBrowse(input:unknown,signal?:AbortSignal){
  const query=RockdevBrowseQueryV2Schema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const response=await request(`/v7/rockdev/browse?${parameters}`,signal?{signal}:{});
  const page=RockdevBrowsePageV2Schema.parse(await placeResponseJson(response,16*1_048_576));
  if(page.mode!==query.mode)throw new Error("Browse response belongs to a different mode");
  return page;
}

export async function loadUnifiedSearch(input:unknown,signal?:AbortSignal){
  const query=RockdevBrowseQueryV2Schema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const response=await request(`/v7/rockdev/search?${parameters}`,signal?{signal}:{});
  return RockdevBrowsePageV2Schema.parse(await placeResponseJson(response,16*1_048_576));
}

export async function loadFilteredPlaceViewport(input:unknown,signal?:AbortSignal){
  const query=RockdevPlaceViewportQueryV7Schema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const response=await request(`/v7/rockdev/places/viewport?${parameters}`,signal?{signal}:{});
  return RockdevPlaceFeedResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function loadMapNodeViewport(input:unknown,signal?:AbortSignal){
  const query=RockdevMapNodeViewportQuerySchema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,
    key==="characteristicFilters"?JSON.stringify(value):String(value));
  const response=await request(`/v1/rockdev/map-nodes/viewport?${parameters}`,signal?{signal}:{});
  return MapNodeViewportV1Schema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function loadSharedMapAppearance(signal?:AbortSignal){
  const response=await request('/v1/rockdev/map-appearance',signal?{signal}:{});
  return RockdevMapAppearanceV1Schema.parse(await placeResponseJson(response,16_384));
}
export async function updateSharedMapAppearance(input:unknown){
  const response=await request('/v1/rockdev/map-appearance',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(RockdevMapAppearanceUpdateV1Schema.parse(input))});
  return RockdevMapAppearanceV1Schema.parse(await placeResponseJson(response,16_384));
}

export async function loadGroupingPolicy(signal?:AbortSignal){
  const response=await request('/v1/rockdev/grouping-policy',signal?{signal}:{});
  return RockdevGroupingPolicyV1Schema.parse(await placeResponseJson(response,65_536));
}
export async function previewGroupingPolicy(input:unknown){
  const response=await request('/v1/rockdev/grouping-policy/preview',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(RockdevGroupingPolicyPreviewRequestV1Schema.parse(input))});
  return RockdevGroupingPolicyPreviewV1Schema.parse(await placeResponseJson(response,65_536));
}
export async function applyGroupingPolicy(input:unknown){
  const response=await request('/v1/rockdev/grouping-policy',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(RockdevGroupingPolicyApplyRequestV1Schema.parse(input))});
  return RockdevGroupingPolicyApplyResponseV1Schema.parse(await placeResponseJson(response,65_536));
}

export async function loadBrowseTreeChildren(input:unknown,signal?:AbortSignal) {
  const query=RockdevBrowseTreeChildrenQuerySchema.parse(input),parameters=new URLSearchParams();
  for(const [key,value] of Object.entries(query))if(value!==undefined)parameters.set(key,String(value));
  const response=await request(`/v6/rockdev/browse/tree-children?${parameters}`,signal?{signal}:{});
  return RockdevBrowseTreePageSchema.parse(await placeResponseJson(response,8*1_048_576));
}

export async function loadPlaceViewport(
  input: z.input<typeof RockdevPlaceViewportQuerySchema>, signal?: AbortSignal,
) {
  const query = RockdevPlaceViewportQuerySchema.parse(input);
  const response = await request(`/v5/rockdev/places/viewport?${new URLSearchParams(
    Object.fromEntries(Object.entries(query).map(([key,value])=>[key,key==="characteristicFilters"?JSON.stringify(value):String(value)])),
  )}`, signal ? { signal } : {});
  return RockdevPlaceFeedResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function loadMapChildrenPage(input:z.input<typeof RockdevMapChildrenQuerySchema>,signal?:AbortSignal){
  const query=RockdevMapChildrenQuerySchema.parse(input);
  const parameters=new URLSearchParams(Object.entries(query).filter(([,value])=>value!==undefined).map(([key,value])=>[key,String(value)]));
  const response=await request('/v6/rockdev/places/children?'+parameters,signal?{signal}:{});
  return RockdevMapChildrenPageSchema.parse(await placeResponseJson(response,8*1_048_576));
}

export async function loadPlaceTreeChildren(placeId:string,includeArchived:boolean,signal?:AbortSignal){
  const query=RockdevPlaceTreeQuerySchema.parse({rootPlaceId:placeId,maximumDepth:1,limit:5000,includeArchived});
  const parameters=new URLSearchParams({rootPlaceId:query.rootPlaceId!,maximumDepth:String(query.maximumDepth),
    includeArchived:String(query.includeArchived),limit:String(query.limit)});
  const response=await request(`/v5/rockdev/places?${parameters}`,signal?{signal}:{});
  const feed=RockdevPlaceFeedResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
  return feed.places.filter(place=>place.parentPlaceId===placeId);
}

export async function loadParentCandidates(
  input: z.input<typeof RockdevParentCandidateQuerySchema>,
  signal?: AbortSignal,
) {
  const query = RockdevParentCandidateQuerySchema.parse(input);
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) parameters.set(key, String(value));
  }
  const response = await request(
    `/v4/rockdev/places/parent-candidates?${parameters.toString()}`,
    signal ? { signal } : {},
  );
  return RockdevParentCandidatesResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

async function jsonMutation(path: string, method: "POST" | "PATCH" | "DELETE", body: unknown) {
  return request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export async function createRegion(input: z.input<typeof RockdevRegionCreateV2RequestSchema>) {
  const body = RockdevRegionCreateV2RequestSchema.parse(input);
  const response = await jsonMutation("/v4/rockdev/places/regions", "POST",
    body);
  const result = RockdevPlaceMutationResponseSchema.parse(await placeResponseJson(response));
  if(result.place.kind!=="REGION"||result.place.name!==body.name)throw new Error("Region acknowledgement does not match the reviewed creation");
  return result;
}

export async function createPointProposal(
  input: z.input<typeof RockdevPointPlaceProposalRequestSchema>,
) {
  const response = await jsonMutation(
    "/v4/rockdev/places/point-proposals",
    "POST",
    RockdevPointPlaceProposalRequestSchema.parse(input),
  );
  return RockdevPlaceMutationResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function previewContainer(input: z.input<typeof RockdevContainerGeometryPreviewRequestSchema>) {
  const body = RockdevContainerGeometryPreviewRequestSchema.parse(input);
  const response = await jsonMutation("/v3/rockdev/place-geometry-previews", "POST",
    body);
  const result = RockdevGeometryPreviewV2Schema.parse(await placeResponseJson(response));
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(body)));
  const expected = Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
  if(result.parentPlaceId!==body.parentPlaceId||result.parentAggregateRevision!==body.expectedParentAggregateRevision||result.requestSha256!==expected) {
    throw new Error("Geometry preview does not match the reviewed parent and request");
  }
  return result;
}

export async function confirmContainer(input: z.input<typeof RockdevGeometryPreviewConfirmationRequestSchema>) {
  const body = RockdevGeometryPreviewConfirmationRequestSchema.parse(input);
  const response = await jsonMutation(
    `/v3/rockdev/place-geometry-previews/${encodeURIComponent(body.previewId)}/confirmations`,
    "POST", body,
  );
  return RockdevPlaceMutationResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function createBoulder(input: z.input<typeof RockdevBoulderCreateV3RequestSchema>) {
  const body = RockdevBoulderCreateV3RequestSchema.parse(input);
  const response = await jsonMutation(
    "/v4/rockdev/places/boulders", "POST", body,
  );
  const result = RockdevPlaceMutationResponseSchema.parse(await placeResponseJson(response));
  if(result.place.kind!=="BOULDER"||(body.parentPlaceId!==null&&result.place.parentPlaceId!==body.parentPlaceId)||result.place.name!==body.name||
    (body.location===undefined&&result.place.location!==null))throw new Error("Boulder acknowledgement does not match the reviewed creation");
  return result;
}

export async function positionBoulder(
  placeId: string, input: z.input<typeof RockdevBoulderPositionRequestSchema>,
) {
  RecordIdSchema.parse(placeId);
  const request = RockdevBoulderPositionRequestSchema.parse(input);
  const response = await jsonMutation(`/v4/rockdev/places/${encodeURIComponent(placeId)}/position`,
    "POST", request);
  const result = z.union([RockdevPlaceMutationResponseSchema, RockdevPlaceMerginCommandResponseSchema])
    .parse(await placeResponseJson(response));
  if ("command" in result ? result.command.placeId !== placeId ||
      canonicalJson(result.command.request) !== canonicalJson({ ...request, operation: "BOULDER_POSITION" })
    : result.place.placeId !== placeId || result.place.kind !== "BOULDER") {
    throw new Error("Position acknowledgement does not match the reviewed Boulder change");
  }
  return result;
}

export async function updatePlaceGeometry(
  placeId: string, input: z.input<typeof RockdevPlaceGeometryUpdateRequestSchema>,
) {
  RecordIdSchema.parse(placeId);
  const body = RockdevPlaceGeometryUpdateRequestSchema.parse(input);
  const response = await jsonMutation(`/v4/rockdev/places/${encodeURIComponent(placeId)}/geometry`,
    "PATCH", body);
  const result = z.union([RockdevPlaceMutationResponseSchema,RockdevPlaceMerginCommandResponseSchema]).parse(await placeResponseJson(response));
  if("command" in result?result.command.placeId!==placeId||canonicalJson(result.command.request)!==canonicalJson({...body,operation:"CONTAINER_GEOMETRY"})
    :result.place.placeId!==placeId||result.place.kind==="BOULDER")throw new Error("Boundary acknowledgement does not match the reviewed place change");
  return result;
}

export async function updateSearchAreaRadius(
  placeId: string, input: z.input<typeof RockdevSearchAreaRadiusRequestSchema>,
) {
  RecordIdSchema.parse(placeId);
  const body = RockdevSearchAreaRadiusCommitSchema.parse({
    ...RockdevSearchAreaRadiusRequestSchema.parse(input),
    operation: "SEARCH_AREA_RADIUS",
    placeId,
  });
  // The dedicated radius path is not in Platform's catalogue, so Platform
  // rejects it. This preview route is already authorized for location.create.
  const response = await jsonMutation("/v3/rockdev/place-geometry-previews", "POST", body);
  const result = RockdevPlaceMutationResponseSchema.parse(await placeResponseJson(response, 64 * 1_048_576));
  if (result.place.placeId !== placeId || result.place.kind !== "SEARCH_AREA") {
    throw new Error("Radius acknowledgement does not match the reviewed search area");
  }
  return result;
}

export async function transitionPlace(
  placeId: string, input: z.input<typeof RockdevPlaceTransitionV2RequestSchema>,
) {
  const response = await jsonMutation(`/v4/rockdev/places/${encodeURIComponent(placeId)}/transitions`,
    "POST", RockdevPlaceTransitionV2RequestSchema.parse(input));
  return z.union([RockdevPlaceMutationResponseSchema, RockdevPlaceMerginCommandResponseSchema]).parse(await placeResponseJson(response,64*1_048_576));
}

export async function renamePlace(
  placeId: string, input: z.input<typeof RockdevPlaceRenameRequestSchema>,
) {
  const response = await jsonMutation(`/v4/rockdev/places/${encodeURIComponent(placeId)}/name`,
    "PATCH", RockdevPlaceRenameRequestSchema.parse(input));
  return z.union([RockdevPlaceMutationResponseSchema, RockdevPlaceMerginCommandResponseSchema]).parse(await placeResponseJson(response,64*1_048_576));
}

export async function deletePlace(
  placeId: string, input: z.input<typeof RockdevPlaceDeleteRequestSchema>,
) {
  const response = await jsonMutation(`/v4/rockdev/places/${encodeURIComponent(placeId)}`,
    "DELETE", RockdevPlaceDeleteRequestSchema.parse(input));
  return z.union([RockdevPlaceMutationResponseSchema,RockdevPlaceDeleteResponseSchema]).parse(await placeResponseJson(response,64*1_048_576));
}

export async function loadFieldProjections(placeId: string, signal?: AbortSignal) {
  const response = await request(
    `/v4/rockdev/places/${encodeURIComponent(placeId)}/field-projections`,
    signal ? { signal } : {},
  );
  return RockdevFieldProjectionListResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function retryFieldProjection(
  placeId: string,
  input: z.input<typeof RockdevFieldProjectionRetryRequestSchema>,
) {
  const response = await jsonMutation(
    `/v4/rockdev/places/${encodeURIComponent(placeId)}/field-projections/retries`,
    "POST",
    RockdevFieldProjectionRetryRequestSchema.parse(input),
  );
  return RockdevFieldProjectionRetryResponseSchema.parse(await placeResponseJson(response,64*1_048_576));
}

export async function loadRockdevBootstrap(signal?: AbortSignal) {
  const response = await request("/v5/rockdev/workspace-bootstrap", { cache: "no-store", ...(signal ? { signal } : {}) });
  return parseServerContract(RockdevBootstrapV5Schema, await placeResponseJson(response,64*1_048_576), "workspace data");
}

export async function loadPlaceDetail(placeId: string, signal?: AbortSignal) {
  RecordIdSchema.parse(placeId);
  const response = await request(`/v5/rockdev/places/${encodeURIComponent(placeId)}?detailContract=6`, signal ? { signal } : undefined);
  const result=RockdevPlaceDetailV6Schema.parse(await placeResponseJson(response));
  if('requestedId' in result?result.requestedId!==placeId:result.place.placeId!==placeId)throw new Error("Selected detail belongs to a different place");
  return result;
}

export async function loadPlaceCommands(
  placeId: string, input: z.input<typeof RockdevPlaceMerginCommandListQuerySchema> = {}, signal?: AbortSignal,
) {
  RecordIdSchema.parse(placeId);
  const query = RockdevPlaceMerginCommandListQuerySchema.parse(input);
  const parameters = new URLSearchParams({ limit: String(query.limit) });
  if (query.cursor) parameters.set("cursor", query.cursor);
  const response = await request(`/v4/rockdev/places/${encodeURIComponent(placeId)}/mergin-commands?${parameters}`,
    signal ? { signal } : {});
  const result = RockdevPlaceMerginCommandListResponseSchema.parse(await placeResponseJson(response,16*1_048_576));
  if (result.placeId !== placeId || result.commands.length > query.limit ||
      result.commands.some(command => command.placeId !== placeId) ||
      new Set(result.commands.map(command => command.commandId)).size !== result.commands.length ||
      (result.nextCursor !== null && (result.commands.length === 0 || result.nextCursor === query.cursor))) {
    throw new Error("Mergin commands do not match the selected place or page");
  }
  return result;
}

export async function loadGroupingPlaces(signal?:AbortSignal) {
  const response=await request('/v5/rockdev/places?maximumDepth=32&limit=5000',signal?{signal}:{});
  const result=RockdevPlaceFeedResponseSchema.parse(await placeResponseJson(response));
  if(result.truncated)throw new Error('Narrow the hierarchy before configuring more than 5,000 places.');
  return result.places;
}
