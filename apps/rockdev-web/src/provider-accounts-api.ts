import {ProviderAccountListSchema,ROCKDEV_PROVIDER_ACCOUNTS_PATH,type ProviderKey} from '@topomare/rockdev-contracts';
import {platformRequest} from '@topomare/rockdev-web-ui';
export const PROVIDER_ACCOUNTS_CHANGED='rockdev-provider-accounts-changed';
export async function providerAccounts(provider:ProviderKey,method='GET',suffix='',body?:unknown){
  const response=await platformRequest(`${ROCKDEV_PROVIDER_ACCOUNTS_PATH}/${provider}${suffix}`,{
    method,cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),
  });
  if(!response.ok){await response.body?.cancel();throw new Error(response.status===409
    ?'The accounts changed, or this credential is already registered. Refresh and try again.'
    :`Provider accounts unavailable (${response.status}).`);}
  const value=ProviderAccountListSchema.parse(await response.json());
  if(method!=='GET')window.dispatchEvent(new Event(PROVIDER_ACCOUNTS_CHANGED));
  return value;
}
