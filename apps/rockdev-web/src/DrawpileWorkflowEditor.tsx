import { Alert, BodyText, Button, DialogPanel, LoadingIndicator, Space } from "@topomare/ui";
import {forwardRef,useCallback,useEffect,useImperativeHandle,useRef,useState} from 'react';

import {ROCKDEV_DRAWPILE_BRIDGE_CONTRACT,ROCKDEV_DRAWPILE_ORIGIN,RockdevDrawpileParentCommandSchema,
  RockdevEditorPresentationSchema,type RockdevDrawpileParentCommand,type RockdevEditorLaunchResponse} from '@topomare/rockdev-contracts';
import {authorizePhotoRead,finishProblemEditor,launchProblemEditor,RockdevMediaRequestError} from './media-api.js';
import {loadDrawpileWorkflowEntry,trustedDrawpileFrameEvent,validateDrawpileScopedLaunch} from './drawpile-workflow-bridge.js';
import {useLanguage} from './language.js';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {commitField,focusField,readField,releaseField} from './collaboration-api.js';
import {saveConnectedDraft,clearConnectedDraft} from './connected-draft-store.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';

export interface DrawpileWorkflowHandle{open(problemId:string,photoId:string,onChanged?:()=>void):Promise<void>;close():void;
  /** Closes the current drawing, waits for its verification, then opens the next problem. A failed verification keeps the next problem closed. */
  switchTo(problemId:string,photoId:string,onChanged?:()=>void):Promise<void>}
export type DrawpileTarget={problemId:string;photoId:string;closing:boolean;canvasReady:boolean;numbers?:Readonly<Record<string,number>>};
type Target={problemId:string;photoId:string;abort:AbortController;launch?:RockdevEditorLaunchResponse;closing?:boolean;onChanged?:()=>void};

function LoadingPhoto({photoId}:{photoId:string}){
  const [url,setUrl]=useState<string>(),[error,setError]=useState<string>(),{t,tm}=useLanguage();
  useEffect(()=>{let active=true;setUrl(undefined);setError(undefined);
    void authorizePhotoRead(photoId).then(auth=>{if(active)setUrl(auth.url);}).catch(()=>{if(active)setError(t('Photo preview is unavailable. The saved draft remains available.'));});
    return()=>{active=false;};
  },[photoId]);
  return url?<img className="drawpile-loading-photo" src={url} referrerPolicy="no-referrer" crossOrigin="anonymous"
    alt={t('Photo for the problem being edited')} onError={()=>{setUrl(undefined);setError(t('Photo preview is unavailable. The saved draft remains available.'));}}/>:
    error?<Alert tone="warning" title={tm(error)} />:<LoadingIndicator />;
}

export const DrawpileWorkflowEditor=forwardRef<DrawpileWorkflowHandle,{readinessVersion:number;onChanged:()=>void;
  onTarget?:(target:DrawpileTarget|undefined)=>void;onSidebarHost?:(host:HTMLElement|null)=>void}>(function DrawpileWorkflowEditor({readinessVersion,onChanged,onTarget,onSidebarHost},ref){
  const offline=useRockdevOffline();
  const {t,language,tm}=useLanguage(),frame=useRef<HTMLIFrameElement>(null),[workflowId,setWorkflowId]=useState(()=>crypto.randomUUID());
  const currentWorkflow=useRef(workflowId);currentWorkflow.current=workflowId;
  const [entry,setEntry]=useState<string>(),[initialError,setInitialError]=useState<string>(),[retry,setRetry]=useState(0);
  const ready=useRef(false),target=useRef<Target|undefined>(undefined),[visible,setVisible]=useState<Target>();
  const broken=useRef(false);
  const [numbers,setNumbers]=useState<Readonly<Record<string,number>>>({});
  useEffect(()=>setNumbers({}),[visible?.launch?.launchId]);
  const [canvasReady,setCanvasReady]=useState(false),[error,setError]=useState<string>(),[phase,setPhase]=useState('Opening problem…');
  const waiters=useRef<Array<{resolve:()=>void;reject:(error:Error)=>void}>>([]),wakeLayer=useRef<(()=>void)|undefined>(undefined);
  const changed=useRef(onChanged);changed.current=onChanged;
  // Resolved once the current drawing is closed and verified; rejected if verification is still pending.
  const closedWaiters=useRef<Array<{resolve:()=>void;reject:(error:Error)=>void}>>([]);
  const settleClosed=(error?:Error)=>{for(const waiter of closedWaiters.current.splice(0))if(error)waiter.reject(error);else waiter.resolve();};
  const targetListener=useRef(onTarget);targetListener.current=onTarget;
  useEffect(()=>{targetListener.current?.(visible?{problemId:visible.problemId,photoId:visible.photoId,closing:visible.closing===true,canvasReady,numbers}:undefined);},[visible,canvasReady,numbers]);
  const send=useCallback((command:RockdevDrawpileParentCommand extends infer T ? T extends RockdevDrawpileParentCommand ? Omit<T,'schemaVersion'|'contract'|'workflowId'> : never : never)=>{
    const message=RockdevDrawpileParentCommandSchema.parse({...command,schemaVersion:1,contract:ROCKDEV_DRAWPILE_BRIDGE_CONTRACT,workflowId:currentWorkflow.current});
    frame.current?.contentWindow?.postMessage(message,ROCKDEV_DRAWPILE_ORIGIN);
  },[]);
  const presentation=useCallback(async(current:Target)=>{
    if(!current.launch)throw Error('Editor launch is unavailable');
    const response=await apiRequest(`/v7/rockdev/editor-launches/${current.launch.launchId}/presentation`,{cache:'no-store'});
    if(!response.ok)throw Error('Problem colors are unavailable');
    return RockdevEditorPresentationSchema.parse(await response.json());
  },[]);
  const colorSaving=useRef(false);
  const saveColor=useCallback(async(current:Target,mutationId:string,color:string)=>{
    if(!current.launch||colorSaving.current)return;
    colorSaving.current=true;
    const launch=current.launch,field={recordKind:'PROBLEM' as const,recordId:current.problemId,fieldKey:'LINE_COLOR'};
    const journal={...field,actorId:offline.actorId};let leaseId:string|undefined;
    try{
      const lease=await focusField(field);leaseId=lease.leaseId;
      const baseline=await readField(field);
      if(baseline.value!==color){
        await saveConnectedDraft(journal,{value:color,baseRevision:baseline.fieldRevision,mutationId,leaseId});
        await commitField(field,{mutationId,leaseId,expectedFieldRevision:baseline.fieldRevision,value:color});
        await clearConnectedDraft(journal,mutationId);
      }
      if(target.current===current&&!current.closing)send({type:'COLOR_RESULT',launchId:launch.launchId,
        problemId:current.problemId,mutationId,saved:true,presentation:await presentation(current)});
      (current.onChanged??changed.current)();
    }catch{
      if(target.current===current&&!current.closing)send({type:'COLOR_RESULT',launchId:launch.launchId,
        problemId:current.problemId,mutationId,saved:false});
    }finally{
      if(leaseId)await releaseField(field,leaseId).catch(()=>undefined);
      colorSaving.current=false;
    }
  },[offline.actorId,presentation,send]);
  useEffect(()=>{
    if(!canvasReady)return;
    let disposed=false,inFlight=false;
    const refresh=async()=>{const current=target.current;
      if(!current?.launch||current.closing||colorSaving.current||inFlight)return;inFlight=true;
      try{const data=await presentation(current);
        if(!disposed&&target.current===current&&!current.closing&&!colorSaving.current)
          send({type:'PRESENTATION',launchId:current.launch.launchId,problemId:current.problemId,presentation:data});
      }catch{/* Retain the current verified presentation through a refresh failure. */}
      finally{inFlight=false;}
    };
    const timer=window.setInterval(()=>void refresh(),5000);return()=>{disposed=true;window.clearInterval(timer);};
  },[canvasReady,presentation,send]);
  const reset=()=>{ready.current=false;broken.current=false;setEntry(undefined);setInitialError(undefined);setWorkflowId(crypto.randomUUID());setRetry(n=>n+1);};
  useEffect(()=>{
    const abort=new AbortController();ready.current=false;
    if(!window.crossOriginIsolated){const message='The topo editor needs the current RockDev application. Refresh this page and try again.';
      setInitialError(message);for(const waiter of waiters.current.splice(0))waiter.reject(Error(message));return;}
    void loadDrawpileWorkflowEntry(abort.signal).then(url=>{if(!abort.signal.aborted)setEntry(url);}).catch(caught=>{
      if(!abort.signal.aborted){const message=caught instanceof Error?caught.message:'Could not preload the topo editor.';setInitialError(message);
        for(const waiter of waiters.current.splice(0))waiter.reject(Error(message));}
    });
    return()=>abort.abort();
  },[workflowId,retry]);
  useEffect(()=>{wakeLayer.current?.();},[readinessVersion]);
  const close=useCallback(()=>{
    const current=target.current;if(!current)return;current.abort.abort();wakeLayer.current?.();
    for(const waiter of waiters.current.splice(0))waiter.reject(Error('Editor opening cancelled. The draft is retained.'));
    if(current.launch&&broken.current){
      target.current=undefined;setVisible(undefined);setCanvasReady(false);reset();
      void finishProblemEditor(current.problemId,current.launch.launchId).then(()=>{(current.onChanged??changed.current)();settleClosed();})
        .catch(()=>{setError('Drawing verification is pending.');(current.onChanged??changed.current)();settleClosed(Error('Drawing verification is pending.'));});
    }else if(current.launch){current.closing=true;setVisible({...current});setPhase('Disconnecting drawing…');setCanvasReady(false);
      send({type:'DISCONNECT',launchId:current.launch.launchId,problemId:current.problemId});
    }else {target.current=undefined;setVisible(undefined);setError(undefined);if(initialError)reset();settleClosed();}
  },[initialError,send]);
  useEffect(()=>{
    const receive=(event:MessageEvent)=>{
      const current=target.current;
      const message=trustedDrawpileFrameEvent(event,frame.current?.contentWindow,currentWorkflow.current,current?.launch);
      if(!message)return;
      if(message.type==='INITIALIZED'){ready.current=true;setInitialError(undefined);for(const waiter of waiters.current.splice(0))waiter.resolve();return;}
      if(message.type==='ERROR'||message.type==='FATAL_ERROR'){
        if(message.type==='FATAL_ERROR'){
          broken.current=true;ready.current=false;setInitialError(message.message);
          for(const waiter of waiters.current.splice(0))waiter.reject(Error(message.message));
        }
        if(message.launchId){setError(message.message);setCanvasReady(false);}
        else {setInitialError(message.message);for(const waiter of waiters.current.splice(0))waiter.reject(Error(message.message));}
        return;
      }
      if(!current?.launch)return;
      if(message.type==='ROUTE_NUMBERS'){const next=Object.fromEntries(message.routes.map(route=>[route.problemId,route.number]));setNumbers(previous=>JSON.stringify(previous)===JSON.stringify(next)?previous:next);}
      else if(message.type==='COLOR_REQUEST'){void saveColor(current,message.mutationId,message.color);}
      else if(message.type==='CANVAS_READY'){if(!current.closing){setCanvasReady(true);setPhase('Drawing');}}
      else if(message.type==='REQUEST_CLOSE')close();
      else if(message.type==='DISCONNECTED'){
        const launch=current.launch;target.current=undefined;setVisible(undefined);setCanvasReady(false);
        void finishProblemEditor(current.problemId,launch.launchId).then(()=>{(current.onChanged??changed.current)();settleClosed();}).catch(caught=>{
          const message=caught instanceof Error?caught.message:'Drawing verification is pending.';
          setError(message);(current.onChanged??changed.current)();settleClosed(Error(message));
        });
      }
    };
    window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive);
  },[close,saveColor]);
  const openRef=useRef<DrawpileWorkflowHandle['open']>(async()=>undefined);
  useImperativeHandle(ref,()=>({close,switchTo:async(problemId,photoId,onChanged)=>{
    if(target.current){
      if(target.current.problemId===problemId)return;
      const closed=new Promise<void>((resolve,reject)=>closedWaiters.current.push({resolve,reject}));
      close();await closed;
    }
    await openRef.current(problemId,photoId,onChanged);
  },open:(problemId,photoId,onChanged)=>openRef.current(problemId,photoId,onChanged)}),[close]);
  openRef.current=async(problemId,photoId,onChanged)=>{
    if(target.current)throw Error('Finish the current drawing before opening another problem.');
    const current:Target={problemId,photoId,abort:new AbortController(),...(onChanged?{onChanged}:{})};target.current=current;setVisible(current);setCanvasReady(false);setError(undefined);setPhase('Opening problem…');
    const signal=current.abort.signal,mutationId=crypto.randomUUID();
    try{
      if(initialError)throw Error(initialError);
      if(!ready.current)await new Promise<void>((resolve,reject)=>waiters.current.push({resolve,reject}));
      for(;;){
        if(signal.aborted||target.current!==current)return;
        try{
          // Let an in-flight response finish after local cancellation so its
          // newly issued lease can be cancelled by the original identity.
          const launch=validateDrawpileScopedLaunch(await launchProblemEditor(problemId,{mutationId}));
          if(signal.aborted||target.current!==current){void finishProblemEditor(problemId,launch.launchId).catch(()=>undefined);return;}
          current.launch=launch;setVisible({...current});setPhase('Syncing drawing…');
          send({type:'OPEN',launchId:launch.launchId,problemId,editorUrl:launch.editorUrl});return;
        }catch(caught){
          if(signal.aborted)return;
          if(!(caught instanceof RockdevMediaRequestError)||caught.code!=='drawing_unavailable')throw caught;
          setPhase('Preparing problem layer…');
          await new Promise<void>(resolve=>{
            const finish=()=>{clearTimeout(timer);signal.removeEventListener('abort',finish);if(wakeLayer.current===finish)wakeLayer.current=undefined;resolve();};
            const timer=setTimeout(finish,2000);wakeLayer.current=finish;signal.addEventListener('abort',finish,{once:true});
          });
        }
      }
    }catch(caught){if(!signal.aborted)setError(caught instanceof Error?caught.message:'Could not open the topo editor.');}
  };
  useEffect(()=>()=>{
    const current=target.current;current?.abort.abort();wakeLayer.current?.();
    for(const waiter of waiters.current.splice(0))waiter.reject(Error('The topo workflow was closed.'));
    if(current?.launch){send({type:'DISCONNECT',launchId:current.launch.launchId,problemId:current.problemId});
      void finishProblemEditor(current.problemId,current.launch.launchId).catch(()=>undefined);}
    target.current=undefined;ready.current=false;
  },[send]);
  return <>
    {error&&!visible?<Alert tone="warning" title={tm(error)} />:null}
    {/* The shared, preloaded editor must sit above the photo-replacement dialog that opened it. */}
    <DialogPanel open={Boolean(visible)} title={t('Topo editor')} width="96vw" zIndex={2000} className="drawpile-workflow-modal" dismissOnOutsidePress={false} onDismiss={()=>{if(!visible?.closing)close();}} actions={null}>
      <div className="drawpile-workflow-workspace">
      <div className="drawpile-workflow-surface" aria-busy={!canvasReady}>
        {entry?<iframe key={workflowId} ref={frame} title={t('Problem drawing canvas')} allow="cross-origin-isolated"
          src={`${entry}?workflow=${encodeURIComponent(workflowId)}&locale=${language==='pt'?'pt_PT':'en_US'}`} referrerPolicy="no-referrer"
          className={canvasReady?'drawpile-workflow-canvas ready':'drawpile-workflow-canvas'}/>:null}
        {!canvasReady&&visible?<div className="drawpile-workflow-loading"><LoadingPhoto photoId={visible.photoId}/>
          <Space direction="vertical"><BodyText role="status">{t(phase)}</BodyText>
            {error||initialError?<Alert tone="warning" withIcon title={tm((error??initialError)!)} action={<Button onClick={close}>{t('Close')}</Button>} />:<LoadingIndicator />}
            {visible.closing?<Button onClick={()=>{
              const current=target.current;if(!current?.launch)return;
              const launch=current.launch;target.current=undefined;setVisible(undefined);setCanvasReady(false);reset();
              void finishProblemEditor(current.problemId,launch.launchId).then(()=>{(current.onChanged??changed.current)();settleClosed();})
                .catch(()=>{changed.current();settleClosed(Error('Drawing verification is pending.'));});
            }}>{t('Close editor and verify drawing')}</Button>:null}
          </Space></div>:null}
      </div>
      {/* The owning photo panel portals its problem list and the selected problem's details here. */}
      <aside className="drawpile-workflow-sidebar" ref={onSidebarHost} aria-label={t('Problems on this photo')}/>
      </div>
    </DialogPanel>
  </>;
});
