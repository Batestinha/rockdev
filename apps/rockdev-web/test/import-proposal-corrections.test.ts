import {randomUUID} from 'node:crypto';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {importsPath,printedReadings,saveImportReading} from '../src/imports-api.js';

vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));
const source=randomUUID(),proposal=randomUUID(),requestId=randomUUID(),factId=randomUUID();
const path='/sources/'+source+'/climb-proposals/'+proposal+'/edits',digest='a'.repeat(64);
const first={system:'FRENCH',value:'6a'},second={system:'FRENCH',value:'6a+'};
const edit={factId,value:second,note:'Route table on page 1'};
const send=()=>saveImportReading(path,proposal,requestId,digest,edit);
beforeEach(()=>vi.resetAllMocks());
describe('reviewer corrections to an import proposal',()=>{
  it('retains distinct printed readings in source order and preserves their grade system',()=>{
    expect(printedReadings({type:'source_alternatives',value:first,alternatives:[null,second,{...first}]})).toEqual([first,second]);
    expect(printedReadings(first)).toEqual([]);
  });
  it('sends the selected reading and citation against the reviewed version',async()=>{
    vi.mocked(apiRequest).mockResolvedValue(Response.json({proposalId:proposal,edited:[{factId:randomUUID(),replacedFactId:factId,field:'grade'}],state:'reassembling'}));
    expect(await send()).toBe('reassembling');
    const [url,options]=vi.mocked(apiRequest).mock.calls[0]!;
    expect(url).toBe(importsPath+path);
    expect(JSON.parse(String(options?.body))).toEqual({requestId,reviewSha256:digest,edits:[edit]});
  });
  it('keeps an unchanged proposal available for a decision',async()=>{
    vi.mocked(apiRequest).mockResolvedValue(Response.json({proposalId:proposal,edited:[],state:'unchanged'}));
    expect(await send()).toBe('unchanged');
  });
  it('requires a receipt for this proposal and preserves stale-version failures',async()=>{
    vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({proposalId:randomUUID(),state:'reassembling'}));
    await expect(send()).rejects.toThrow('Unexpected proposal receipt');
    vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({error:'proposal_changed'},{status:409}));
    await expect(send()).rejects.toMatchObject({status:409});
  });
});
