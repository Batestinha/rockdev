import {useEffect,useState,type ReactNode} from 'react';
import {SectionNavigation} from './SectionNavigation.js';

/** Visit sections on demand; keep visited editors mounted so switching never drops work. */
export function TaskSections({label,active,onChange,items}:{label:string;active:string;onChange:(key:string)=>void;
  items:{key:string;label:ReactNode;children:ReactNode}[]}){
  const [visited,setVisited]=useState<ReadonlySet<string>>(()=>new Set([active]));
  useEffect(()=>{setVisited(previous=>previous.has(active)?previous:new Set([...previous,active]));},[active]);
  return <><div className="workflow-admin-navigation"><SectionNavigation label={label} active={active} onChange={onChange}
    items={items.map(({key,label})=>({key,label}))}/></div>
    {items.filter(item=>item.key===active||visited.has(item.key)).map(item=><section key={item.key}
      className="workflow-admin-section" hidden={item.key!==active} aria-label={typeof item.label==='string'?item.label:undefined}>{item.children}</section>)}</>;
}
