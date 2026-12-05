import {describe,expect,it} from "vitest";
import {CharacteristicFilterQueryV2Schema,type RockdevPlaceV5,type RockdevBrowseNodeV2} from "@topomare/rockdev-contracts";
import {ClimbingEditorPlaceSchema,type ClimbingEditorPlace} from '@topomare/rockexplorer/climbing/editor-places';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {sourceAssessmentPending,type VerificationEntry} from '@topomare/rockexplorer';
import {loadOfflineSearch} from '../src/search-api.js';
import {placeMapHit,placeNameVerification} from '../src/map-hits.js';
import {browseTreeFromMatches,explorerInventoryNode,offlineBrowseNodes} from "../src/PlaceInventory.js";

const id="11111111-1111-4111-8111-111111111111",time="2026-09-24T00:00:00.000Z";
const place={placeId:id,parentPlaceId:null,kind:"BOULDER",featureKind:"BOULDER",name:"Standalone tide boulder",
  lifecycle:"DEVELOPMENT_ADVANCED",updatedAt:time,characteristics:[{key:"TIDE_DEPENDENT",valueSchemaVersion:1,
    resolution:"DIRECT",sourceSubject:{kind:"PLACE",subjectId:id},value:{maximumUsableHeightMetres:1.2,
      referenceStation:"Cascais",datum:"CHART_DATUM"}}]} as RockdevPlaceV5;
const base={offlinePlaces:[place],query:"",archive:"ACTIVE" as const,sort:"path" as const};

describe("unified offline Browse",()=>{
  it("filters recorded place characteristics and gives Tree the same matched identities as Flat",()=>{
    const filters=CharacteristicFilterQueryV2Schema.parse([{key:"TIDE_DEPENDENT",facetId:"usableHeight",value:1}]);
    const nodes=offlineBrowseNodes({...base,characteristicFilters:filters});
    expect(nodes.map(node=>node.nodeId)).toEqual([`place:${id}`]);
    expect(nodes[0]?.path.map(part=>part.name)).toEqual(["Ungrouped","Standalone tide boulder"]);
    const tree=browseTreeFromMatches(nodes);
    expect(tree[0]?.children[0]?.record?.nodeId).toBe(nodes[0]?.nodeId);
    expect(offlineBrowseNodes({...base,characteristicFilters:CharacteristicFilterQueryV2Schema.parse([
      {key:"TIDE_DEPENDENT",facetId:"usableHeight",value:2}])})).toEqual([]);
  });
  it("does not invent problem or approach rows from a downloaded place",()=>{
    expect(offlineBrowseNodes({...base,kind:"PROBLEM",characteristicFilters:[]})).toEqual([]);
    expect(offlineBrowseNodes({...base,characteristicFilters:CharacteristicFilterQueryV2Schema.parse([{key:"LANDING"}])})).toEqual([]);
  });
});

it("keeps a marked route on its own map and photo affordances",()=>{
 const record:RockdevBrowseNodeV2={...offlineBrowseNodes({...base,characteristicFilters:[]})[0]!,
   nodeId:"problem:route",problemId:"route",kind:"ROUTE",review:"MARKED_PENDING",pendingReview:true,mapPlaceId:"named-cliff",
   verification:{unverified:[{field:"climb",key:"rockId",reason:"DOUBTFUL",sourceIds:["guide"],since:time,evidenceIds:["capture-row"]}]},
   processing:[{key:"native-line",element:"line",status:"PENDING",reason:"Source photo line is pending",
     source:{sourceDocumentId:id,sourceSha256:"a".repeat(64),evidenceIds:["capture-row"]}}]};
 expect(explorerInventoryNode(record)).toMatchObject({mapTargetId:"route",mediaTargetId:"route",review:"MARKED_PENDING",
   linePendingReason:"Source photo line is pending",verification:record.verification});
});

const markedId='22222222-2222-4222-8222-222222222222', childId='33333333-3333-4333-8333-333333333333';
const nameMark:VerificationEntry={field:'name',reason:'DOUBTFUL',sourceIds:['guide'],since:time,note:'Faint publisher label'};
const descriptionMark:VerificationEntry={...nameMark,field:'description'};
const anchor={type:'Point' as const,coordinates:[-9,38] as [number,number]};

function ownerPlace(review: 'PENDING'|'MARKED_PENDING'|'ACCEPTED',child=false,pinned=true):ClimbingEditorPlace {
  const name=child?'Cached boulder':'Source sector', identity=child?childId:markedId;
  const parent=child?markedId:null, kind=child?'BOULDER':'SECTOR';
  const record=ClimbingRecordSchema.parse({
    id:identity,kind,name,revision:1,parentId:parent,stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,
    review,description:'A source description',characteristics:[],sources:[],media:[],establishment:[],
    spatial:{point:pinned?anchor:null,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
    grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
    ...(review==='MARKED_PENDING'?{verification:{unverified:[nameMark,descriptionMark]}}:{}),
  });
  return ClimbingEditorPlaceSchema.parse({
    placeId:identity,kind,name,parentPlaceId:parent,depth:child?1:0,createdAt:null,updatedAt:time,
    source:'ROCKEXPLORER',lifecycle:record.stage,geometryRevision:1,aggregateRevision:1,characteristics:[],record,
    management:{renameMode:'DIRECT',deletion:{status:'ALLOWED',blockers:[]}},
    ...(child?{featureKind:'BOULDER',location:anchor,positionSource:'ROCKEXPLORER',originatingCandidateId:null,notes:''}:
      {labelPoint:pinned?anchor:null,footprint:null,revealChildrenAtZoom:12,groupCounts:{eligible:0,advanced:0}}),
  });
}

it('keeps hidden pending and public marked review distinct in downloaded inventory',()=>{
  const marked=ownerPlace('MARKED_PENDING'),hidden=ownerPlace('PENDING',true);
  const items=offlineBrowseNodes({...base,offlinePlaces:[marked,hidden],characteristicFilters:[],pendingReview:true});
  expect(items.find(item=>item.placeId===markedId)).toMatchObject({review:'MARKED_PENDING',pendingReview:true,
    verification:{unverified:[nameMark,descriptionMark]}});
  const child=items.find(item=>item.placeId===childId);
  expect(child).toMatchObject({pendingReview:true});
  expect(child?.review).toBeUndefined();
  expect(child?.path.find(item=>item.nodeId===`place:${markedId}`)?.verification).toEqual({unverified:[nameMark]});
});

it('carries exact downloaded search marks and uses only actual map geometry',async()=>{
  const marked=ownerPlace('MARKED_PENDING'),child=ownerPlace('ACCEPTED',true);
  const response=await loadOfflineSearch({q:'boulder',scope:'ROCKDEV'},[marked,child]);
  const result=response.rockdev.entries[0]!.place;
  expect(result.placeId).toBe(childId);
  expect(placeNameVerification(result)).toBeUndefined();
  expect(result.breadcrumbs).toEqual([{placeId:markedId,name:marked.name,kind:'SECTOR',verification:{unverified:[nameMark]}}]);
  const own=await loadOfflineSearch({q:'sector',scope:'ROCKDEV'},[marked,child]);
  expect(placeNameVerification(own.rockdev.entries[0]!.place)).toEqual(nameMark);
  expect(placeMapHit(marked)).toMatchObject({geometry:anchor,properties:{nameUnverifiedReason:'DOUBTFUL'}});
  expect(placeMapHit(ownerPlace('MARKED_PENDING',false,false))).toBeUndefined();
});

it('keeps exact source-pending route and adjacent sector-map on the authoritative browse surface',()=>{
 const scope={sourceDocumentId:'00000000-0000-4000-8000-000000000011',sourceSha256:'a'.repeat(64),scopeSha256:'b'.repeat(64),
  questionKey:'c'.repeat(64),originalsSha256:'d'.repeat(64),sectorId:'sector',evidenceIds:['e']};
 const guideMaps={status:'PENDING' as const,reason:'Read guide originals',source:{...scope,questionKey:'e'.repeat(64)}};
 const location={key:'location',element:'location' as const,status:'PENDING' as const,reason:'Read cliff position',sourceAssessment:scope};
 const record:RockdevBrowseNodeV2={...offlineBrowseNodes({...base,characteristicFilters:[]})[0]!,
   nodeId:'problem:route',kind:'ROUTE',problemId:'route',mapPlaceId:'cliff',
   path:[{nodeId:'place:sector',kind:'SECTOR',name:'Sector',guideMaps},{nodeId:'place:cliff',kind:'CLIFF',name:'Cliff'},
     {nodeId:'problem:route',kind:'ROUTE',name:'Route'}],processing:[location]};
 const child=explorerInventoryNode(record);
 expect(child.mapTargetId).toBe('route');
 expect(child.sourceAssessments?.map(p=>p.element)).toEqual(['location','container_maps']);
 expect(child.path[0]?.sourceAssessments?.map(p=>p.element)).toEqual(['container_maps']);
 expect(explorerInventoryNode({...record,processing:[]}).sourceAssessments?.map(p=>p.element)).toEqual(['container_maps']);
 expect(explorerInventoryNode({...record,path:record.path.slice(1),processing:[]}).sourceAssessments).toEqual([]);
});

it('retains downloaded sector assessment in ordinary offline browse and search without inventing a position',async()=>{
 const owner=ownerPlace('ACCEPTED'),child=ownerPlace('ACCEPTED',true);
 owner.record.container={schemaVersion:1,neighbourEvidenceIds:['guide'],boundary:{basis:'UNKNOWN',evidenceIds:[]},
   guideMaps:{status:'PENDING',reason:'Read guide originals',source:{
     sourceDocumentId:'00000000-0000-4000-8000-000000000011',sourceSha256:'a'.repeat(64),scopeSha256:'b'.repeat(64),
     questionKey:'c'.repeat(64),originalsSha256:'d'.repeat(64),sectorId:markedId,evidenceIds:['e']}}};
 const offlinePlaces=[owner,child];
 const nodes=offlineBrowseNodes({...base,offlinePlaces,characteristicFilters:[]});
 const listed=nodes.find(node=>node.placeId===childId)!;
 expect(explorerInventoryNode(listed).sourceAssessments?.map(p=>p.element)).toEqual(['container_maps']);
 const search=await loadOfflineSearch({q:'boulder',scope:'ROCKDEV'},offlinePlaces);
 const result=search.rockdev.entries[0]!.place;
 expect(sourceAssessmentPending(result,result.breadcrumbs).map(p=>p.element)).toEqual(['container_maps']);
 expect(result.location).toEqual(anchor);
});
