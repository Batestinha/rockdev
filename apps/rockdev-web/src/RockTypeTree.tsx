import {useState} from 'react';
import {Button,Checkbox,Input,Space} from 'antd';
import {ROCK_TYPE_TREE,ROCK_TYPE_LEAVES,rockTypeLeaves,toggleRockType,type RockTypeTaxon} from '@topomare/rockdev-contracts';
const normalize=(text:string)=>text.normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase();
export function RockTypeTree({selection,onChange}:{selection:readonly string[];onChange:(selection:string[])=>void}){
  const [query,setQuery]=useState(''),[expanded,setExpanded]=useState<string[]>([]);
  const selected=new Set(selection),search=normalize(query.trim());
  const matches=(node:RockTypeTaxon):boolean=>normalize([node.name,node.portuguese,...(node.aliases??[])].join(' ')).includes(search)||!!node.children?.some(matches);
  const render=(node:RockTypeTaxon,depth:number,parentMatches=false)=>{
    const ownMatch=!!search&&normalize([node.name,node.portuguese,...(node.aliases??[])].join(' ')).includes(search);
    if(search&&!parentMatches&&!matches(node))return null;
    const leaves=rockTypeLeaves(node),count=leaves.filter(leaf=>selected.has(leaf.id)).length,open=!!search||expanded.includes(node.id);
    return <div key={node.id}>
      <div className="rock-type-row" style={{paddingLeft:depth*10}}>
        {node.children?<button className="rock-type-expand" type="button" aria-label={`${open?'Collapse':'Expand'} ${node.name}`} aria-expanded={open}
          onClick={()=>setExpanded(ids=>ids.includes(node.id)?ids.filter(id=>id!==node.id):[...ids,node.id])}>{open?'▾':'▸'}</button>:<i className="rock-type-swatch" style={{background:node.color}}/>}
        <Checkbox checked={count===leaves.length} indeterminate={count>0&&count<leaves.length}
          onChange={event=>onChange(toggleRockType(selection,node,event.target.checked))} title={node.portuguese}>{node.name}</Checkbox>
      </div>
      {node.children&&open?node.children.map(child=>render(child,depth+1,parentMatches||ownMatch)):null}
    </div>;
  };
  return <section aria-label="Rock-type filters" className="rock-type-filters">
    <Input size="small" aria-label="Search rock types" placeholder="Find a rock type" allowClear value={query} onChange={event=>setQuery(event.target.value)}/>
    <Space size="small"><Button size="small" onClick={()=>onChange(ROCK_TYPE_LEAVES.map(leaf=>leaf.id))}>All</Button>
      <Button size="small" onClick={()=>onChange([])}>None</Button><small>{selection.length} selected</small></Space>
    <div className="rock-type-tree">{ROCK_TYPE_TREE.map(node=>render(node,0))}</div>
    <small>Striped units contain mixed rocks. Filters affect shading only.</small>
  </section>;
}
