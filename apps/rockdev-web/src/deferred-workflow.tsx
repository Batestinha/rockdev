import { Alert, Button, Skeleton } from "@topomare/ui";
import {Component,lazy,Suspense,useMemo,useState,type ComponentType,type ReactNode} from 'react';

import {useLanguage} from './language.js';

class WorkflowLoadBoundary extends Component<{children:ReactNode;fallback:ReactNode},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?this.props.fallback:this.props.children;}
}

// Development/component fixtures bundle modules directly. The production plugin
// replaces literal calls with Rollup URLs tied to the exact hashed build.
export const workflowChunkUrl=(_name:string):string|undefined=>undefined;

/** Network failures are cached by module loaders; retry the same hashed chunk at a new URL. */
export function deferredWorkflow<P extends object>(load:()=>Promise<{default:ComponentType<P>}>,chunkUrl?:string,exportName?:string){
  return function DeferredWorkflow(props:P){
    const {t}=useLanguage(),[attempt,setAttempt]=useState(0);
    const Task=useMemo(()=>lazy(async()=>{
      if(!attempt||!chunkUrl||!exportName)return load();
      const url=new URL(chunkUrl,window.location.href);url.searchParams.set('rockdev-retry',String(attempt));
      const module=await import(/* @vite-ignore */ url.href);
      return {default:module[exportName] as ComponentType<P>};
    }),[attempt]);
    return <WorkflowLoadBoundary key={attempt} fallback={<Alert tone="error" withIcon title={t('This workspace could not load.')} detail={t('Your other work remains available. Retry when connected.')} action={<Button onClick={()=>setAttempt(value=>value+1)}>{t('Retry')}</Button>} />}>
      <Suspense fallback={<div role="status" aria-label={t('Loading workspace…')}><Skeleton role="status" /></div>}><Task {...props}/></Suspense>
    </WorkflowLoadBoundary>;
  };
}
