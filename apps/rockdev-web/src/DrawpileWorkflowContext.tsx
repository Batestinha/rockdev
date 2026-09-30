import {createContext,useCallback,useContext,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {DrawpileWorkflowEditor,type DrawpileWorkflowHandle} from './DrawpileWorkflowEditor.js';
import {drawpileModalEnabled} from './combined-features.js';
type Workflow={retain(owner:symbol):()=>void;wake():void;open(owner:symbol,problemId:string,photoId:string,onChanged:()=>void):Promise<void>};
const Context=createContext<Workflow|undefined>(undefined);

/** All photo surfaces share one initialized application for this account.
 * Hidden surfaces release their interest; the final release disposes it. */
export function DrawpileWorkflowProvider({children}:{children:ReactNode}){
  const owners=useRef(new Set<symbol>()),activeOwner=useRef<symbol|undefined>(undefined),editor=useRef<DrawpileWorkflowHandle|null>(null);
  const [count,setCount]=useState(0),[revision,setRevision]=useState(0);
  const retain=useCallback((owner:symbol)=>{
    owners.current.add(owner);setCount(owners.current.size);
    return()=>{owners.current.delete(owner);if(activeOwner.current===owner){editor.current?.close();activeOwner.current=undefined;}setCount(owners.current.size);};
  },[]);
  const wake=useCallback(()=>setRevision(n=>n+1),[]);
  const open=useCallback(async(owner:symbol,problemId:string,photoId:string,onChanged:()=>void)=>{
    if(!owners.current.has(owner)||!editor.current)throw Error('Open Photos & Topos before resuming this problem.');
    const previous=activeOwner.current;activeOwner.current=owner;
    try{await editor.current.open(problemId,photoId,onChanged);}catch(error){if(activeOwner.current===owner)activeOwner.current=previous;throw error;}
  },[]);
  const value=useMemo(()=>({retain,wake,open}),[retain,wake,open]);
  return <Context.Provider value={value}>{children}
    {drawpileModalEnabled&&count>0?<DrawpileWorkflowEditor ref={editor} readinessVersion={revision} onChanged={()=>undefined}/>:null}
  </Context.Provider>;
}
export function useDrawpileWorkflow(active:boolean,readinessVersion:number,onChanged:()=>void){
  const context=useContext(Context),owner=useRef(Symbol('photo workflow'));
  useEffect(()=>{if(drawpileModalEnabled&&active)return context?.retain(owner.current);},[context,active]);
  useEffect(()=>{if(drawpileModalEnabled&&active)context?.wake();},[context,active,readinessVersion]);
  return {open:(problemId:string,photoId:string)=>{
    if(!context)throw Error('The topo workflow is unavailable.');return context.open(owner.current,problemId,photoId,onChanged);
  }};
}
