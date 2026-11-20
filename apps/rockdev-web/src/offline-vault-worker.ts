import {handleVaultRequest,type VaultRequest} from './offline-vault-worker-core.js';

/** The saved offline vault's snapshot work, off the page's main thread (11-20). */
const worker=self as unknown as {onmessage:((event:MessageEvent<VaultRequest>)=>void)|null;postMessage:(value:unknown,transfer:Transferable[])=>void};
worker.onmessage=event=>{void handleVaultRequest(event.data).then(({response,transfer})=>worker.postMessage(response,transfer));};
