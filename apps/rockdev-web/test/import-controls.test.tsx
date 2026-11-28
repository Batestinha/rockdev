import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {MarkedExcerpt} from '../src/ImportEvidence.js';
import {approveSelection,selectedProposals} from '../src/ImportProposalBatch.js';
import {validLabels} from '../src/ImportSourceDetails.js';
import {ImportsError} from '../src/imports-api.js';
import {readImportsLocation,writeImportsLocation} from '../src/imports-location.js';
import {ImportLedgerStatus,SourceImportStatus} from '../src/ImportLedgerStatus.js';
import {LanguageProvider} from '../src/language.js';
import {ImportProviderIdentity,ImportProviderBudget} from '../src/ImportProviderAccount.js';

const id='10000000-0000-4000-8000-000000000001',sector='printed-sector-A',digest='d'.repeat(64);
describe('native import controls',()=>{
  it('keeps exhausted recovery visible without presenting a delivery',()=>{
    const html=renderToStaticMarkup(<LanguageProvider><ImportLedgerStatus row={{id:'printed-1',name:'Fixture',label:'1',
      canonicalId:null,ownerRevision:null,applications:{},receipt:null,evidence:[],blockers:['awaiting_unverified_marking'],
      continuations:[{state:'dormant',action:'await_changed_evidence',reason:'recovery_no_independent_progress',nextAt:null}]}}/></LanguageProvider>);
    expect(html).toContain('A recuperação atingiu o seu limite; é necessária mais evidência');
    expect(html).not.toContain('Entregue');
  });
  it('shows the provider identity, disabled state and dollar allowance independently',()=>{
    const account={id,name:'OpenAI work account',provider:'openai',accessType:'api' as const,state:'connected',enabled:false,
      identity:{email:'fixture@example.test',plan:'API'},budget:{currency:'USD' as const,monthlyLimit:75,spent:12.5,reserved:3,
      remaining:59.5,resetAt:'2026-12-01T00:00:00Z',unknownCalls:1,accountingReady:true}};
    const html=renderToStaticMarkup(<LanguageProvider><ImportProviderIdentity account={account}/>
      <ImportProviderBudget account={account} revision={3} onChanged={()=>{}}/></LanguageProvider>);
    for(const text of ['OpenAI work account','fixture@example.test','Desativado','$12.50','$3.00','$59.50','00:00 UTC'])expect(html).toContain(text);
    expect(html).toContain('alt="OpenAI"');
  });
  it('keeps listed climbs, zero imports, pending work and issues visible together',()=>{
    const html=renderToStaticMarkup(<LanguageProvider><SourceImportStatus showReview={false}
      climbs={{listed:76,imported:0,open:18,delivering:2,awaitingReview:0,failed:1}}/></LanguageProvider>);
    for (const status of ['76 escaladas listadas','Nenhuma escalada importada','Processamento de escaladas pendente',
      '2 a aguardar entrega','1 problema de importação']) expect(html).toContain(status);
  });
  it('preserves an unavailable import count and still reports pending review',()=>{
    const html=renderToStaticMarkup(<LanguageProvider><SourceImportStatus showReview
      climbs={{listed:1,imported:null,awaitingReview:1,failed:0}}/></LanguageProvider>);
    expect(html).toContain('Contagem de importações indisponível');
    expect(html).not.toContain('Nenhuma escalada importada');
    expect(html).toContain('1 a aguardar revisão');
  });
  it('round trips family filters, separate proposal sectors and an evidence edition through browser history',()=>{
    const url=new URL('https://example.test/?view=map');
    const state={source:id,version:id,section:'reviewed',category:'uncategorised',proposalSector:sector,tab:'evidence',page:60} as const;
    writeImportsLocation(url,state);expect(readImportsLocation(url)).toEqual(state);
    writeImportsLocation(url,{});expect(url.search).toBe('?view=map');
  });
  it('keeps archive bookmarks and the selected evidence page on the RockDev origin',()=>{
    const url=new URL('https://rockdev.topomare.de/?panel=imports');
    const location={archive:true,source:id,version:id,archivePage:id,tab:'evidence'} as const;
    writeImportsLocation(url,location);
    expect(url.searchParams.get('sourceArchive')).toBe('1');
    expect(readImportsLocation(url)).toEqual(location);
    writeImportsLocation(url,{source:id});
    expect(readImportsLocation(url)).toEqual({source:id});
  });
  it('accepts the precision printed by a source and rejects impossible dates',()=>{
    const check=(publicationDate:string|null)=>validLabels({displayName:'Field guide',edition:'2',publicationDate});
    for(const date of [null,'2024','2024-02','2024-02-29'])expect(check(date)).toBe(true);
    for(const date of ['2023-02-29','2024-13','0000','2024-04-31'])expect(check(date)).toBe(false);
  });
  it('highlights the literal search or citation even when the match is deep in the capture',()=>{
    const text='x'.repeat(14000)+' <Climb [2]> '+ 'y'.repeat(700);
    const html=renderToStaticMarkup(<MarkedExcerpt text={text} query="<climb [2]>"/>);
    expect(html).toContain('<mark>&lt;Climb [2]&gt;</mark>');expect(html.length).toBeLessThan(600);
  });
  it('approves only listed, still-pending, matching proposal digests up to the page limit',()=>{
    const row={id,state:'awaiting_review',reviewSha256:digest,climb:{name:'Guide climb'}};
    expect(selectedProposals([row,{...row,id:'changed',reviewSha256:'f'.repeat(64)},{...row,id:'approved',state:'approved'}],
      {[id]:digest,changed:digest,approved:digest,hidden:digest})).toEqual([{proposalId:id,reviewSha256:digest}]);
    const many=Array.from({length:60},(_,i)=>({...row,id:String(i)}));
    expect(selectedProposals(many,Object.fromEntries(many.map(v=>[v.id,digest])))).toHaveLength(50);
  });
  it('resumes a split approval from the unconfirmed part after an ambiguous response',async()=>{
    const rows=['a','b'].map(proposalId=>({proposalId,reviewSha256:digest})),calls:string[]=[],progress=new Map<string,'split'|'confirmed'>();
    let interrupted=true;
    async function send(part:typeof rows){
      const ids=part.map(v=>v.proposalId).join('');calls.push(ids);
      if(ids==='ab')throw new ImportsError(400,'proposal_batch_too_large');
      if(ids==='b'&&interrupted){interrupted=false;throw new Error('lost response');}
    }
    await expect(approveSelection(rows,send,progress)).rejects.toThrow('lost response');
    await approveSelection(rows,send,progress);expect(calls).toEqual(['ab','a','b','b']);
  });
  it('splits only an explicit size rejection, stops on conflict and never changes a digest',async()=>{
    const rows=['a','b','c'].map(proposalId=>({proposalId,reviewSha256:digest})),committed:string[]=[];
    await expect(approveSelection(rows,async part=>{
      if(part.length>1)throw new ImportsError(400,'proposal_batch_too_large');
      if(part[0]!.proposalId==='b')throw new ImportsError(409,'proposal_changed');
      expect(part[0]!.reviewSha256).toBe(digest);committed.push(part[0]!.proposalId);
    })).rejects.toThrow('proposal_changed');
    expect(committed).toEqual(['a']);
  });
});
