import {beforeEach,expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {loadSearch,loadOfflineSearch} from '../src/search-api.js';
import {fieldVerification} from '@topomare/rockexplorer';
import {placeNameVerification} from '../src/map-hits.js';
import {PlaceSearchAssessmentStatus} from '../src/PlaceSearchResults.js';

const {api}=vi.hoisted(()=>({api:vi.fn()}));
vi.mock('@topomare/rockdev-web-ui',async original=>({...await original<object>(),apiRequest:api}));
const date='2026-09-12T12:00:00.000Z',hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function record(id:string,name:string,kind:ClimbingRecord['kind'],parentId:string|null){
 return ClimbingRecordSchema.parse({id,name,kind,parentId,revision:1,description:'',visibility:'PUBLIC',stage:'SCOUTED',generated:false,
  spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
}
beforeEach(()=>api.mockReset());
it('reads current owner place search and breadcrumbs, including an opaque next cursor, and renders only the actual pending sector assessment',async()=>{
 const root=record('root','Root','REGION',null),area=record('area','Area','AREA',root.id),sector=record('sector','Pending sector','SECTOR',area.id);
 const guideMaps={status:'PENDING' as const,reason:'Read guide originals',source:{
  sourceDocumentId:'00000000-0000-4000-8000-000000000011',sourceSha256:'a'.repeat(64),scopeSha256:'b'.repeat(64),
  questionKey:'c'.repeat(64),originalsSha256:'d'.repeat(64),sectorId:sector.id,evidenceIds:['e']}};
 sector.container={schemaVersion:1,neighbourEvidenceIds:['guide'],boundary:{basis:'UNKNOWN',evidenceIds:[]},guideMaps};
 const clean=record('clean','Independent sector','SECTOR',area.id);
 const alpha=record('cliff:a','Cliff Alpha','CLIFF',sector.id),beta=record('cliff:b','Cliff Beta','CLIFF',clean.id);
 const mark={field:'name' as const,reason:'DOUBTFUL' as const,sourceIds:['source-a'],since:date};
 sector.verification={unverified:[mark]};alpha.verification={unverified:[mark]};
 const records=[root,area,sector,clean,alpha,beta];
 const index=new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex(records.map(record=>({record,updatedAt:date})),new Map(),'epoch'));
 const read=async(raw:string)=>{
   const url=new URL(raw,'https://example.invalid');
   expect(url.pathname).toBe('/v5/rockdev/places/search');
   const {includeArchived,ancestorPlaceId,lifecycle,...query}=Object.fromEntries(url.searchParams);
   return Response.json(index.list({...query,view:'INVENTORY',archive:includeArchived==='true'?'ALL':'ACTIVE',
    ...(ancestorPlaceId?{root:ancestorPlaceId}:{}),...(lifecycle?{stage:lifecycle}:{})},hash));
 };
 api.mockImplementationOnce(read).mockImplementationOnce(read);
 const query={q:'Cliff',scope:'ROCKDEV',kind:'CLIFF',limit:1};
 const first=await loadSearch(query);
 expect(first.rockdev.nextCursor).toBeTruthy();
 const second=await loadSearch({...query,rockdevCursor:first.rockdev.nextCursor});
 const places=[first.rockdev.entries[0]!.place,second.rockdev.entries[0]!.place];
 expect(places.map(p=>p.placeId).sort()).toEqual(['cliff:a','cliff:b']);
 const entry=places.find(p=>p.placeId==='cliff:a')!,other=places.find(p=>p.placeId==='cliff:b')!;
 expect(entry.location).toBeNull();
 expect(entry.breadcrumbs.find(p=>p.placeId===sector.id)?.guideMaps).toEqual(guideMaps);
 expect(placeNameVerification(entry)).toEqual(mark);
 expect(fieldVerification(entry.breadcrumbs.find(p=>p.placeId===sector.id),'name')).toEqual(mark);
 expect(renderToStaticMarkup(createElement(PlaceSearchAssessmentStatus,{place:entry}))).toContain('Sector guide map under review');
 expect(other.breadcrumbs.some(p=>p.guideMaps||p.verification)).toBe(false);
 expect(placeNameVerification(other)).toBeUndefined();
 expect(renderToStaticMarkup(createElement(PlaceSearchAssessmentStatus,{place:other}))).not.toContain('Sector guide map under review');
 expect(new URL(api.mock.calls[1]![0],'https://example.invalid').searchParams.get('cursor')).toBe(first.rockdev.nextCursor);
 const downloaded=index.page({view:'INVENTORY'},hash).places;
 const offline=await loadOfflineSearch({...query,limit:5},downloaded);
 expect(offline.rockdev.entries.map(p=>p.place.placeId).sort()).toEqual(['cliff:a','cliff:b']);
 const saved=offline.rockdev.entries.find(p=>p.place.placeId===entry.placeId)!.place;
 expect(saved.breadcrumbs.find(p=>p.placeId===sector.id)?.guideMaps).toEqual(guideMaps);
 expect(renderToStaticMarkup(createElement(PlaceSearchAssessmentStatus,{place:saved}))).toContain('Sector guide map under review');
 expect(api).toHaveBeenCalledTimes(2);
});
