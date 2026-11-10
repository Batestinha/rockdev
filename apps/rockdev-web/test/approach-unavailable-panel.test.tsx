import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createElement,type ComponentProps} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ApproachCreateRequestV3Schema,createApproachRecordV3,ROCKDEV_ACCESS_V3_CONTRACT,type RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import {SharedApproachPanel} from '../src/SharedApproachPanel.js';
import {LanguageProvider} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
import type {RockdevPlaceV5} from '../src/current-places.js';

const observed=vi.hoisted(()=>({cards:[] as {id?:string;actions?:readonly {key:string;disabled?:boolean}[]}[],metrics:[] as string[],preferences:[] as string[]}));
vi.mock('../src/RockdevOfflineContext.js',()=>({useRockdevOffline:()=>({queue:[],unlocked:false,canCapture:()=>false})}));
vi.mock('../src/ApproachMetrics.js',()=>({ApproachMetrics:({path}:{path:{pathId:string}})=>{
  observed.metrics.push(path.pathId);return createElement('div',{'data-current-path':path.pathId});
}}));
vi.mock('../src/approach-preference.js',async original=>{
  const actual=await original<typeof import('../src/approach-preference.js')>();
  return {...actual,useAutomaticApproachPreference:(inputs:{path:{pathId:string}}[])=>{
    observed.preferences.push(...inputs.map(input=>input.path.pathId));return new Set<string>();
  }};
});
vi.mock('@topomare/rockexplorer',async original=>{
  const actual=await original<typeof import('@topomare/rockexplorer')>();
  return {...actual,AccessCard:(props:ComponentProps<typeof actual.AccessCard>)=>{
    observed.cards.push(props);return createElement(actual.AccessCard,props);
  }};
});

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
let priorLanguage=getPreferences().language;
beforeEach(()=>{observed.cards.length=observed.metrics.length=observed.preferences.length=0;priorLanguage=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:priorLanguage}));

describe('unavailable saved approach presentation',()=>{
  it('renders other routes and retains repair actions without inventing a line or measurements',()=>{
    const sectorId=id(1),coordinates:[number,number][]=[[-9,38],[-8.999,38],[-8.998,38]];
    const make=(n:number,name:string)=>createApproachRecordV3(id(2),ApproachCreateRequestV3Schema.parse({
      approachId:id(n),mutationId:id(n+1),observedAt:'2026-11-10T00:00:00Z',name,parkingId:null,
      segments:[{segmentId:id(n+2),sections:[{mode:'FOLLOW',coordinates,anchors:[coordinates[0],coordinates.at(-1)],
        network:{releaseId:'retained-fixture',manifestSha256:'a'.repeat(64)},radiusMetres:10,steps:[],connectors:[]}]}],
      paths:[{pathId:id(n+3),segmentIds:[id(n+2)],notes:'Saved notes'}],owners:[{sectorId,pathId:id(n+3)}],
    }));
    const good=make(10,'Mapped route'),bad=make(20,'Unresolved route'),section=bad.segments[0]!.sections[0]!;
    if(section.mode!=='FOLLOW')throw Error('Invalid fixture');
    section.connectors=[{mode:'FREE',coordinates:[coordinates[0]!,[-8,39]]}];
    const access={schemaVersion:3,contract:ROCKDEV_ACCESS_V3_CONTRACT,placeId:sectorId,placeKind:'SECTOR',parkings:[],
      approaches:[good,bad],ownerContext:[],network:null,snapRadiusMetres:10,preferenceRevision:1} as RockdevAccessPlaceResponseV3;
    const place={placeId:sectorId,kind:'SECTOR',name:'Fixture sector'} as RockdevPlaceV5;
    const html=renderToStaticMarkup(<LanguageProvider><SharedApproachPanel place={place} online canEdit onChanged={()=>{}} initialAccess={access}/></LanguageProvider>);
    expect(html).toContain('Mapped route');expect(html).toContain('Unresolved route');
    expect(html).toContain('This approach cannot be displayed from its saved sections.');
    expect(observed.metrics).toEqual([good.paths[0]!.pathId]);expect(observed.preferences).toEqual([good.paths[0]!.pathId]);
    const broken=observed.cards.find(card=>card.id===`access-path-${bad.approachId}-${bad.paths[0]!.pathId}`)!;
    expect(broken.actions!.find(action=>action.key==='gpx')!.disabled).toBe(true);
    expect(broken.actions!.find(action=>action.key==='share')!.disabled).toBe(true);
    expect(broken.actions!.find(action=>action.key==='geometry')!.disabled).not.toBe(true);
    const working=observed.cards.find(card=>card.id===`access-path-${good.approachId}-${good.paths[0]!.pathId}`)!;
    expect(working.actions!.find(action=>action.key==='gpx')!.disabled).toBe(false);
  });
});
