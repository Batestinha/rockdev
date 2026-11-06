import {AsyncLocalStorage} from 'node:async_hooks';
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';

const actors=new AsyncLocalStorage<{id:string;credential:string}>();
/** Request-local transport only. Credentials never enter a job or a receipt. */
export function withClimbingActor<T>(id:string,credential:unknown,operation:()=>Promise<T>){
  return actors.run({id,credential:Buffer.from(JSON.stringify(credential)).toString('base64url')},operation);
}
export function climbingActorCredential(id:string){
  const actor=actors.getStore();
  if(!actor||actor.id!==id)throw new ClimbingTransportError(401,'authorization_required');
  const value=JSON.parse(Buffer.from(actor.credential,'base64url').toString('utf8')) as {kind:string};
  if(!['BEARER','BROWSER_SESSION'].includes(value.kind))throw new ClimbingTransportError(403,'human_credential_required');
  return actor.credential;
}
