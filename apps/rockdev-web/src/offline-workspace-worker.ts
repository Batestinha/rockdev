import {OFFLINE_WORKSPACE_INTEGRITY_MESSAGE,verifyOfflineWorkspaceV16} from './offline-workspace-verify.js';

/** Parses and verifies one downloaded national workspace off the page's main thread (11-20: 20-50 s long tasks on a
 * first visit). Input: the response text. Output: the verified workspace, or why it was refused. */
const worker=self as unknown as {onmessage:((event:MessageEvent)=>void)|null;postMessage:(value:unknown)=>void};
worker.onmessage=event=>{
  try{
    if(typeof event.data!=='string')throw new Error('The saved workspace response must be text');
    worker.postMessage({ok:true,workspace:verifyOfflineWorkspaceV16(JSON.parse(event.data))});
  }catch(error){
    const message=error instanceof Error?error.message:'The saved workspace could not be read';
    worker.postMessage({ok:false,integrity:message===OFFLINE_WORKSPACE_INTEGRITY_MESSAGE,message});
  }
};
