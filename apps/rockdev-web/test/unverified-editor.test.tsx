import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {accessRecord} from '@topomare/rockexplorer/climbing/access-projection';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingInformationEditor} from '../src/ClimbingInformationEditor.js';
import {LanguageProvider} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
import {explorerInventoryNode} from '../src/PlaceInventory.js';
import type {RockdevBrowseNodeV2} from '@topomare/rockdev-contracts';

const source='10000000-0000-4000-8000-000000000001';
const marked=ClimbingRecordSchema.parse({...accessRecord('cliff-1','CLIFF','Parede das Tormentas','PUBLIC'),
  verification:{unverified:[{field:'name',reason:'SETTLED_UNREVIEWED',sourceIds:[source],since:'2026-11-20T13:00:00Z'}]}});
const render=(props:{online:boolean;draft?:boolean})=>renderToStaticMarkup(<LanguageProvider><ClimbingInformationEditor record={marked} section="climbing"
  online={props.online} onChanged={()=>{}} {...(props.draft?{onDraftChange:()=>{}}:{})}/></LanguageProvider>);
let prior=getPreferences().language;
beforeEach(()=>{prior=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:prior}));

describe('unverified readings in the Rockdev editor (core 2.6.0)',()=>{
  it('names the marked values and offers to confirm them online',()=>{
    const html=render({online:true});
    expect(html).toContain('rockexplorer-unverified-summary');expect(html).toContain('Unverified');
    expect(html).toMatch(/<button[^>]*>(?:(?!<\/button>).)*Confirm shown values/u);
    expect(html).not.toMatch(/<button[^>]*disabled[^>]*>(?:(?!<\/button>).)*Confirm shown values/u);
  });
  it('shows Confirm unavailable offline, and not at all while drafting offline edits',()=>{
    // The disabled button explains why; attribute order is the renderer's, not part of the rule.
    expect(render({online:false})).toMatch(/<button(?=[^>]*\sdisabled)(?=[^>]*title="Confirming needs a connection")[^>]*>/u);
    const draft=render({online:false,draft:true});
    expect(draft).toContain('rockexplorer-unverified-summary');expect(draft).not.toContain('Confirm shown values');
  });
  it('passes a browse row\'s marks to the shared list (core 2.6.1)',()=>{
    const verification={unverified:[{field:'grade' as const,reason:'DOUBTFUL' as const,sourceIds:[source],since:'2026-11-20T13:00:00Z'}]};
    const row={nodeId:'n1',parentNodeId:null,name:'Problem',kind:'PROBLEM',path:[],lastEditedAt:'2026-11-20T13:00:00Z',grade:'6A',hasChildren:false,matched:true,
      mapPlaceId:null,archiveState:'ACTIVE'} as unknown as RockdevBrowseNodeV2;
    expect(explorerInventoryNode({...row,verification} as RockdevBrowseNodeV2).verification).toEqual(verification);
    expect(explorerInventoryNode(row)).not.toHaveProperty('verification');
  });
  it('shows nothing for a record with no marks',()=>{
    const html=renderToStaticMarkup(<LanguageProvider><ClimbingInformationEditor record={ClimbingRecordSchema.parse(accessRecord('cliff-2','CLIFF','Plain','PUBLIC'))}
      section="climbing" online onChanged={()=>{}}/></LanguageProvider>);
    expect(html).not.toContain('rockexplorer-unverified-summary');expect(html).not.toContain('Confirm shown values');
  });
});
