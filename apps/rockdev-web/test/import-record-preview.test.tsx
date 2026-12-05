import {afterEach,beforeEach,describe,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {ImportRecordPreview,proposedAncestors} from '../src/ImportRecordPreview.js';
import {ProposedPhotos} from '../src/ImportEvidence.js';
import {proposalDetail,proposedRecordsFile,type ProposedRecord} from '../src/imports-api.js';
import {LanguageProvider} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';

const proposal='67fd6754-5a7b-4144-8efa-119f8a71173d',sha='c'.repeat(64);
let previous=getPreferences().language;
beforeEach(()=>{previous=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:previous}));
const basis={id:proposal,climbId:'route',sourceId:proposal,runId:proposal,reviewSha256:sha};
const show=(records:ProposedRecord[],climbId=records[0]!.id)=>renderToStaticMarkup(
  <LanguageProvider><ImportRecordPreview records={records} proposal={{...basis,climbId}}/></LanguageProvider>);

describe('provisional record presentation',()=>{
  it('uses the printed ancestry, sector access, route measurements and descent without opening an owner record',()=>{
    const records=[
      {id:'route',fields:{kind:'ROUTE',name:'Copper Step',parentId:'wall',grade:{system:'FRENCH',value:'5b'},
        roped:{schemaVersion:1,protectionStyle:'SPORT',lengthMetres:12,boltCount:5,gearNotes:'',firstAscent:'',
          obligatoryGrade:null,aidGrade:null,seriousness:null,equipmentObservations:[]},
        information:{schemaVersion:1,descents:[{id:'source-descent',text:'Lower from the anchor.'}]},
        spatial:{point:{type:'Point',coordinates:[-7.913218,38.071652]},horizontalUncertaintyMetres:5},
        climb:{sectorId:'sector'},internalTestField:'an internal bookkeeping value'}},
      {id:'wall',fields:{kind:'CLIFF',name:'Proof Wall',parentId:'sector'}},
      {id:'sector',fields:{kind:'SECTOR',name:'Proof Terrace'}},
      {id:'walk',fields:{kind:'APPROACH',name:'Proof Footpath',sectorId:'sector'}},
    ];
    const html=show(records);
    for(const value of ['Place hierarchy','Proof Wall','Proof Terrace','Proof Footpath','French 5b','12 m','Lower from the anchor.','38.071652, -7.913218'])expect(html).toContain(value);
    expect(html).not.toContain('an internal bookkeeping value');
    expect(html).not.toContain('/explorer/detail');
    expect(html).toContain('Download proposed records');
  });
  it('exports the exact inspected assembly, including provenance and extension fields, bound to its review digest',async()=>{
    const records=[{id:'route',fields:{name:'Copper Step',extraDetail:'source text'},aliases:['old-name'],evidenceIds:['evidence-1']}];
    const parsed=proposalDetail.parse({proposal:{...basis,state:'awaiting_review',climb:{name:'Copper Step'},sector:{name:null},
      changes:[],moreChanges:false,openFacts:[]},records,evidence:[]});
    const file=proposedRecordsFile(parsed.proposal,parsed.records!);
    expect(file.name).toBe('import-proposal-'+proposal+'.records.json');
    expect(JSON.parse(await file.text())).toEqual({proposal:basis,records});
  });
  it('keeps verified omissions, unfinished work and unchanged references distinct',()=>{
    const html=show([{id:'route',referenceRevision:7,fields:{name:'Copper Step',climb:{
      omissions:[{element:'photograph',reason:'This edition has no photos.',sourceDocumentId:proposal,sourceSha256:sha,assessmentId:proposal,evidenceSha256:sha}],
      processing:[{key:'line',element:'line',status:'PENDING',reason:'Still checking the printed line.'}],
    }}}]);
    for(const value of ['Verified source omissions','Rock photograph','This edition has no photos.','Processing incomplete','Still checking the printed line.','Unchanged record referenced by this proposal'])expect(html).toContain(value);
  });
  it('stops at an external parent or a repeated identity and keeps partial older proposals readable',()=>{
    const route={id:'r',fields:{name:'Older guide',parentId:'c'}},cliff={id:'c',fields:{parentId:'r'}};
    expect(proposedAncestors(route,new Map([[route.id,route],[cliff.id,cliff]]))).toEqual([cliff]);
    const html=show([route]);
    expect(html).toContain('Older guide');
    expect(html).not.toContain('Place hierarchy');
  });
  it('labels and credits documentary photos in the read-only proposal preview without topo processing status',()=>{
    const id='67fd6754-5a7b-4144-8efa-119f8a71173d';
    const html=renderToStaticMarkup(<LanguageProvider><ProposedPhotos name="Copper Step" proposal={proposal} records={[{fields:{media:[
      {id,assetId:id,kind:'PHOTO',provider:'CATALOG',status:'READY',revision:1,problemIds:[],sha256:sha,
        byteSize:123,mimeType:'image/jpeg',attribution:'Original caption credit',
        documentaryPhoto:{sourceId:id,sourceDocumentId:id,sourceSubjectId:id,evidenceId:id,evidenceSha256:sha,originalSha256:sha}}
    ]}}]}/></LanguageProvider>);
    expect(html).toContain('Documentary photo');
    expect(html).toContain('Original caption credit');
    expect(html).not.toContain('processing incomplete');
    expect(html.match(/class="rockexplorer-topo-card"/gu)).toHaveLength(1);
    expect(html).toContain('alt="Copper Step · Documentary photo"');
  });
  it('displays a proposal-bound topo with the shared renderer and omits archived source images',()=>{
    const old='24796541-c0ff-462e-ac87-e00612b9fa16';
    const html=renderToStaticMarkup(<LanguageProvider><ProposedPhotos name="Copper Step" proposal={proposal} records={[{fields:{media:[
      {id:'topo',kind:'TOPO',assetId:proposal,status:'READY',sha256:sha,provider:'ROCKINGEST',revision:1,problemIds:['route']},
      {id:'old',kind:'PHOTO',assetId:old,status:'ARCHIVED'},
    ]}}]}/></LanguageProvider>);
    expect(html).toContain('rockexplorer-published-topos');
    expect(html).toContain('/media/'+proposal);
    expect(html).not.toContain(old);
  });
});
