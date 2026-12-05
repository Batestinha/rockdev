import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it,vi} from 'vitest';
import {NativeClientUpdateBanner} from '../src/NativeClientUpdateBanner.js';
import {nativeClientStatusSchema,providerSettings} from '../src/import-provider-settings.js';
// Use the exact production Portuguese dictionary without pulling unrelated
// map/workspace/SDK providers into this focused render test.
vi.mock('../src/language.js',async()=>{
  const {portugueseInterface}=await import('../src/language-pt-interface.js');
  return {useLanguage:()=>({dateLocale:'pt-PT',t:(text:string,values:Record<string,string>={})=>
    Object.entries(values).reduce((s,[key,value])=>s.replaceAll('{'+key+'}',value),portugueseInterface[text]??text)})};
});

const checked='2026-12-05T16:00:00+00:00';
const now=Date.parse('2026-12-05T17:00:00+00:00');
const base={state:'current',checkedAt:checked,reason:'native_clients_current',signals:[],catalogStatus:null};
const render=(status:unknown)=>renderToStaticMarkup(
  <NativeClientUpdateBanner status={nativeClientStatusSchema.parse(status)} now={now}/>);


describe('ordinary native client operator alert',()=>{
  it('distinguishes explicit no recorded check from absent legacy status',()=>{
    const html=render({...base,state:'unknown',checkedAt:null});
    expect(html).toContain('Estado da atualização dos clientes dos fornecedores indisponível');
    expect(html).toContain('Ainda não foi registada nenhuma verificação');
    expect(html).not.toContain('bloqueada');
    expect(renderToStaticMarkup(<NativeClientUpdateBanner now={now}/>)).toBe('');
  });
  it('does not warn while healthy or for a quiet freeze',()=>{
    expect(render(base)).toBe('');
    expect(render({...base,state:'frozen'})).toBe('');
    expect(render({...base,signals:[{provider:'xai',role:'pipeline',code:'no_enabled_subscription'}]})).toContain('Sem subscrição ativa: Grok');
  });
  it('renders a localized blocked operation and exact affected provider/model',()=>{
    const html=render({...base,state:'blocked',reason:'native_client_update_unconfirmed_predecessor',
      signals:[{provider:'openai',role:'pipeline',code:'host_model_catalogue_discrepancy',model:'gpt-6.2-astra'}]});
    expect(html).toContain('Atualização dos clientes dos fornecedores bloqueada');
    expect(html).toContain('É necessário reconciliar');
    expect(html).toContain('OpenAI');expect(html).toContain('gpt-6.2-astra');
    expect(html).toContain('role="status"');
  });
  it('renders a stale or catalogue-discrepant observation without inferring equal accounts',()=>{
    expect(render({...base,checkedAt:'2026-12-03T00:00:00+00:00'})).toContain('mais de 36 horas');
    const html=render({...base,signals:[{provider:'openai',role:'pipeline',code:'host_model_catalogue_discrepancy',model:'gpt-6.2-astra'},
      {provider:'xai',role:'pipeline',code:'no_enabled_subscription'}]});
    expect(html).toContain('não prova que as contas tenham acesso aos mesmos modelos');
    expect(html).toContain('Sem subscrição ativa: Grok');
  });
  it('accepts optional producer status only in the safe typed settings projection',()=>{
    const old={revision:3,accounts:[],options:[],tasks:[]};
    expect(providerSettings.parse(old).nativeClientStatus).toBeUndefined();
    expect(providerSettings.parse({...old,nativeClientStatus:base}).nativeClientStatus?.state).toBe('current');
    expect(()=>providerSettings.parse({...old,nativeClientStatus:{...base,reason:'arbitrary private text'}})).toThrow();
  });
});
