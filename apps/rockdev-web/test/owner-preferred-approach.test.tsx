import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ApproachCreateRequestV3Schema,createApproachRecordV3,ROCKDEV_ACCESS_V3_CONTRACT,type ApproachRecordV3,type RockdevAccessPlaceResponseV3} from '@topomare/rockdev-contracts';
import {SharedApproachPanel} from '../src/SharedApproachPanel.js';
import {LanguageProvider} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
import {workspaceAccessLines} from '../src/workspace-access-lines.js';
import type {RockdevPlaceV5} from '../src/current-places.js';

vi.mock('../src/RockdevOfflineContext.js',()=>({useRockdevOffline:()=>({queue:[],unlocked:false,canCapture:()=>false})}));
vi.mock('../src/ApproachMetrics.js',()=>({ApproachMetrics:({path}:{path:{pathId:string}})=>createElement('div',{'data-current-path':path.pathId})}));

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sectorId=id(1);
const approach=(n:number,name:string,latitude:number):ApproachRecordV3=>{
  const coordinates:[number,number][]=[[-9,latitude],[-8.999,latitude],[-8.998,latitude]];
  return createApproachRecordV3(id(2),ApproachCreateRequestV3Schema.parse({
    approachId:id(n),mutationId:id(n+1),observedAt:'2026-11-20T00:00:00Z',name,parkingId:null,
    segments:[{segmentId:id(n+2),sections:[{mode:'FOLLOW',coordinates,anchors:[coordinates[0],coordinates.at(-1)],
      network:{releaseId:'retained-fixture',manifestSha256:'a'.repeat(64)},radiusMetres:10,steps:[],connectors:[]}]}],
    paths:[{pathId:id(n+3),segmentIds:[id(n+2)],notes:''}],owners:[{sectorId,pathId:id(n+3)}]}));
};
/** What the owner's V3 access says: `preferred` is Rockexplorer's shownPreferred of approachPreference. */
const owned=(record:ApproachRecordV3,preferred:boolean,tier:number|null=preferred?1:null,obsolete=false):ApproachRecordV3=>({...record,
  owners:record.owners.map(owner=>({...owner,preferred,preferenceTier:tier})),
  paths:record.paths.map(path=>obsolete?{...path,obsolete:{reason:'LEGACY_PIPELINE',since:'2026-11-20T01:08:17Z',sourceIds:['fixture-source']}}:path)} as ApproachRecordV3);
const access=(approaches:ApproachRecordV3[]):RockdevAccessPlaceResponseV3=>({schemaVersion:3,contract:ROCKDEV_ACCESS_V3_CONTRACT,placeId:sectorId,placeKind:'SECTOR',
  parkings:[],approaches,ownerContext:[],network:null,snapRadiusMetres:10,preferenceRevision:1} as RockdevAccessPlaceResponseV3);
const panel=(value:RockdevAccessPlaceResponseV3)=>renderToStaticMarkup(<LanguageProvider><SharedApproachPanel
  place={{placeId:sectorId,kind:'SECTOR',name:'Fixture sector'} as RockdevPlaceV5} online canEdit={false} onChanged={()=>{}} initialAccess={value}/></LanguageProvider>);

let priorLanguage=getPreferences().language;
beforeEach(()=>{priorLanguage=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:priorLanguage}));

describe('the owner alone decides the preferred approach (11-20)',()=>{
  it('a sector with two approaches and no owner tier draws no preferred line and tags none',()=>{
    const value=access([owned(approach(10,'Short walk',38),false),owned(approach(20,'Long walk',38.01),false)]);
    const lines=workspaceAccessLines([value],'Unnamed approach');
    expect(lines).toHaveLength(2);expect(lines.some(line=>line.preferred)).toBe(false);
    const html=panel(value);
    expect(html).toContain('Short walk');expect(html).toContain('Long walk');
    expect(html).not.toContain('data-preferred');expect(html).not.toContain('Preferred approach');
    expect(html).not.toMatch(/calculated/iu);expect(html).not.toContain('Recommended');
  });
  it('draws and tags exactly the owner\'s preferred walk, on top of the others',()=>{
    const preferred=owned(approach(10,'Owner preferred',38),true),other=owned(approach(20,'Other walk',38.01),false,2);
    const value=access([preferred,other]);
    const lines=workspaceAccessLines([value],'Unnamed approach');
    expect(lines.map(line=>[line.choices[0]!.name,line.preferred])).toEqual([['Other walk',false],['Owner preferred',true]]);
    const html=panel(value);
    // Core's AccessCard tag ("Aproximação preferida"), once, on the owner's preferred walk.
    expect(html.match(/data-preferred="true"/gu)).toHaveLength(1);expect(html.match(/>Preferred approach</gu)).toHaveLength(1);expect(html).toContain('Recommended');
    expect(html.indexOf('Owner preferred')).toBeLessThan(html.indexOf('Other walk'));
  });
  it('an obsolete path is never preferred, even if the owner says so',()=>{
    const value=access([owned(approach(10,'Obsolete walk',38),true,1,true),owned(approach(20,'Current walk',38.01),false)]);
    const lines=workspaceAccessLines([value],'Unnamed approach');
    expect(lines.some(line=>line.preferred)).toBe(false);
    expect(lines.map(line=>line.choices[0]!.name)).toEqual(['Obsolete walk','Current walk']);
    expect(panel(value)).not.toContain('data-preferred');
  });
});

describe('walks whose owner terminal does not reach the sector (core 2.5.1)',()=>{
  const terminal=(outcome:'UNREACHED'|'STARTS_INSIDE',gapMetres:number|null)=>({outcome,cut:null,extensionId:null,route:null,gapMetres,outlineSha256:'b'.repeat(64)});
  const ended=(record:ApproachRecordV3,end:ReturnType<typeof terminal>)=>({...record,paths:record.paths.map(path=>({...path,terminal:end}))} as ApproachRecordV3);
  it('labels a walk that stops short on its last piece only, and draws a walk that starts inside its sector not at all',()=>{
    const value=access([ended(owned(approach(10,'Short of the sector',38),false),terminal('UNREACHED',170.4)),
      ended(owned(approach(20,'Starts inside',38.01),false),terminal('STARTS_INSIDE',null))]);
    const lines=workspaceAccessLines([value],'Unnamed approach');
    expect(lines.every(line=>line.choices[0]!.name==='Short of the sector')).toBe(true);
    expect(lines.map(line=>line.endsShortMetres)).toEqual([...lines.slice(0,-1).map(()=>undefined),170.4]);
    const html=panel(value);
    expect(html).toContain('Starts inside the sector: not drawn on the map');expect(html).toContain('Ends 170 m short of the sector');
    expect(html).not.toContain('This approach cannot be displayed from its saved sections');
  });
});

describe('unverified approach readings in Rockdev (core 2.6.2)',()=>{
  const mark=(field:'name'|'description')=>({unverified:[{field,reason:'DOUBTFUL' as const,sourceIds:['10000000-0000-4000-8000-000000000001'],since:'2026-11-20T13:00:00Z'}]});
  const marked=(record:ApproachRecordV3,field:'name'|'description')=>({...record,...(field==='name'?{unverifiedName:true}:{}),
    paths:record.paths.map(path=>({...path,notes:field==='description'?'Follow the wall':path.notes,verification:mark(field)}))} as ApproachRecordV3);
  it('labels a walk whose name is marked; a stretch shared with an unmarked walk is not',()=>{
    const lines=workspaceAccessLines([access([marked(owned(approach(10,'Marked walk',38),false),'name'),owned(approach(20,'Plain walk',38.01),false)])],'Unnamed approach');
    expect(lines.map(line=>[line.choices[0]!.name,line.unverifiedName])).toEqual([['Marked walk',true],['Plain walk',false]]);
    const shared=workspaceAccessLines([access([marked(owned(approach(30,'Marked',38.02),false),'name'),owned(approach(40,'Same stretch',38.02),false)])],'Unnamed approach');
    expect(shared.every(line=>line.choices.length===2)&&shared.every(line=>line.unverifiedName===false)).toBe(true);
  });
  it('tags a marked approach name on the panel card (notes are tagged inside the metrics details)',()=>{
    const html=panel(access([marked(owned(approach(20,'Named walk',38.01),false),'name')]));
    expect(html.match(/rockexplorer-unverified-tag/gu)).toHaveLength(1);
    expect(panel(access([owned(approach(30,'Plain walk',38.02),false)]))).not.toContain('rockexplorer-unverified-tag');
  });
});

describe('a walk without a name of its own (core 2.8.2)',()=>{
  it('is named from its start parking through the core rule; a typed name is kept',async()=>{
    const {approachDisplayName}=await import('@topomare/rockexplorer');
    const english=(key:string,values?:Record<string,string|number>)=>key.replace(/\{(\w+)\}/gu,(_,k:string)=>String(values?.[k]??''));
    const parkingId=id(90),unnamed={...owned(approach(30,'Approach',38),false),parkingId},typed={...owned(approach(40,'Trilho do Forte',38.01),false),parkingId};
    const value={...access([unnamed,typed]),parkings:[{parkingId,name:'P2'}]} as unknown as RockdevAccessPlaceResponseV3;
    const names=workspaceAccessLines([value],(name,parking)=>approachDisplayName(name,parking,english)).flatMap(line=>line.choices.map(choice=>choice.name));
    expect(names).toContain('Approach from P2');expect(names).toContain('Trilho do Forte');expect(names).not.toContain('Approach');
  });
});
