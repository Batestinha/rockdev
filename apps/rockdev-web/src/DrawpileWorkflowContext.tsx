import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {DrawpileWorkflowEditor,type DrawpileTarget,type DrawpileWorkflowHandle} from './DrawpileWorkflowEditor.js';
type Workflow={retain(owner:symbol):()=>void;wake():void;open(owner:symbol,problemId:string,photoId:string,onChanged:()=>void):Promise<void>;
  switchTo(owner:symbol,problemId:string,photoId:string,onChanged:()=>void):Promise<void>;
  active:{owner:symbol;target:DrawpileTarget}|undefined;sidebarHost:HTMLElement|null};
const Context=createContext<Workflow|undefined>(undefined);

/** All photo surfaces share one initialized application for this account.
 * Hidden surfaces release their interest; the final release disposes it. */
export function DrawpileWorkflowProvider({children}:{children:ReactNode}){
  const owners=useRef(new Set<symbol>()),activeOwner=useRef<symbol|undefined>(undefined),editor=useRef<DrawpileWorkflowHandle|null>(null);
  const [count,setCount]=useState(0),[revision,setRevision]=useState(0);
  const [target,setTarget]=useState<DrawpileTarget>(),[sidebarHost,setSidebarHost]=useState<HTMLElement|null>(null);
  const retain=useCallback((owner:symbol)=>{
    owners.current.add(owner);setCount(owners.current.size);
    return()=>{owners.current.delete(owner);if(activeOwner.current===owner){editor.current?.close();activeOwner.current=undefined;}setCount(owners.current.size);};
  },[]);
  const wake=useCallback(()=>setRevision(n=>n+1),[]);
  const run=useCallback(async(owner:symbol,action:(handle:DrawpileWorkflowHandle)=>Promise<void>)=>{
    if(!owners.current.has(owner)||!editor.current)throw Error('Open Photos & Topos before resuming this problem.');
    const previous=activeOwner.current;activeOwner.current=owner;
    try{await action(editor.current);}catch(error){if(activeOwner.current===owner)activeOwner.current=previous;throw error;}
  },[]);
  const open=useCallback((owner:symbol,problemId:string,photoId:string,onChanged:()=>void)=>run(owner,handle=>handle.open(problemId,photoId,onChanged)),[run]);
  const switchTo=useCallback((owner:symbol,problemId:string,photoId:string,onChanged:()=>void)=>run(owner,handle=>handle.switchTo(problemId,photoId,onChanged)),[run]);
  const active=target&&activeOwner.current?{owner:activeOwner.current,target}:undefined;
  const value=useMemo(()=>({retain,wake,open,switchTo,active,sidebarHost}),[retain,wake,open,switchTo,active?.owner,target,sidebarHost]);
  return <Context.Provider value={value}>{children}
    {count>0?<DrawpileWorkflowEditor ref={editor} readinessVersion={revision} onChanged={()=>undefined} onTarget={setTarget} onSidebarHost={setSidebarHost}/>:null}
  </Context.Provider>;
}
export function useDrawpileWorkflow(active:boolean,readinessVersion:number,onChanged:()=>void){
  const context=useContext(Context),owner=useRef(Symbol('photo workflow'));
  // Depend on the stable callbacks only: the context value also changes whenever the editor target does,
  // and re-running retain's cleanup would close the drawing this surface just opened.
  const retain=context?.retain,wake=context?.wake;
  useEffect(()=>{if(active)return retain?.(owner.current);},[retain,active]);
  useEffect(()=>{if(active)wake?.();},[wake,active,readinessVersion]);
  const mine=context?.active?.owner===owner.current?context.active.target:undefined;
  return {open:(problemId:string,photoId:string)=>{
    if(!context)throw Error('The topo workflow is unavailable.');return context.open(owner.current,problemId,photoId,onChanged);
  },switchTo:(problemId:string,photoId:string)=>{
    if(!context)throw Error('The topo workflow is unavailable.');return context.switchTo(owner.current,problemId,photoId,onChanged);
  },
  /** The drawing this surface opened, while the editor shows it. */
  target:mine,sidebarHost:mine?context?.sidebarHost??null:null};
}
