import {Button} from 'antd';
import type {ReactNode} from 'react';

/** View changes use ordinary navigation buttons, with no empty tab panels or
 * overflow-menu buttons nested inside a tablist. Native buttons retain keyboard
 * access when the translated sections wrap on a small screen. */
export function SectionNavigation({label,active,items,onChange}:{label:string;active:string;
  items:readonly {key:string;label:ReactNode}[];onChange:(key:string)=>void}){
  return <nav className="section-navigation" aria-label={label}>
    {items.map(item=><Button key={item.key} type={item.key===active?'primary':'text'}
      aria-current={item.key===active?'page':undefined} onClick={()=>onChange(item.key)}>{item.label}</Button>)}
  </nav>;
}
