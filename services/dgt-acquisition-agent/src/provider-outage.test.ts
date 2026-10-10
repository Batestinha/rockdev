import {beforeEach,describe,expect,it,vi} from 'vitest';
import {DgtProviderSession,DGT_MAIN_ORIGIN,DGT_AUTH_ORIGIN} from './provider.js';
import {safeRequest} from './safe-network.js';
vi.mock('./safe-network.js',async original=>({...await original<typeof import('./safe-network.js')>(),safeRequest:vi.fn()}));
const response=(status:number,body:string='',url=DGT_MAIN_ORIGIN,headers:Record<string,string>={})=>({status,body:Buffer.from(body),url:new URL(url),headers});
beforeEach(()=>vi.resetAllMocks());
describe('provider authentication outage classification',()=>{
  it.each([429,500,502,503,504])('never marks credentials invalid after HTTP %s on the provider homepage',async status=>{
    vi.mocked(safeRequest).mockResolvedValueOnce(response(status));
    expect(await new DgtProviderSession().authenticate('fixture','fixture')).toBe('NETWORK_ERROR');
    expect(safeRequest).toHaveBeenCalledOnce();
  });
  it('does not exclude an account when the post-login session probe is unavailable',async()=>{
    vi.mocked(safeRequest).mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(200,'<form id="kc-form-login" action="/realms/dgterritorio/login-actions/authenticate"><input name="session_code" type="hidden" value="fixture"></form>',DGT_AUTH_ORIGIN))
      .mockResolvedValueOnce(response(200))
      .mockResolvedValueOnce(response(503));
    expect(await new DgtProviderSession().authenticate('fixture','fixture')).toBe('NETWORK_ERROR');
    expect(safeRequest).toHaveBeenCalledTimes(4);
  });
});
