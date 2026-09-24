import {Button,Checkbox,InputNumber,Popover,Select,Space,Typography} from "antd";
import {CHARACTERISTIC_FILTER_CATALOG,CharacteristicFilterQueryV2Schema,
  type CharacteristicFilterQueryV2} from "@topomare/rockdev-contracts";

export function CharacteristicFilterControl({value,onChange}:{value:CharacteristicFilterQueryV2;onChange:(value:CharacteristicFilterQueryV2)=>void}){
  const update=(key:CharacteristicFilterQueryV2[number]["key"],facetId:string|undefined,next:unknown)=>{
    const rest=value.filter(filter=>filter.key!==key||filter.facetId!==facetId);
    const item=next===undefined?[]:[{key,...(facetId?{facetId,value:next}:{})}];
    onChange(CharacteristicFilterQueryV2Schema.parse([...rest,...item]));
  };
  return <Popover trigger="click" placement="bottomLeft" content={<div className="characteristic-filter-list" aria-label="Characteristic filters">
    {CHARACTERISTIC_FILTER_CATALOG.entries.map(entry=>{
      const selected=value.some(filter=>filter.key===entry.key);
      return <section key={entry.key} className="characteristic-filter-entry">
        <Checkbox checked={selected} onChange={event=>{
          onChange(event.target.checked?CharacteristicFilterQueryV2Schema.parse([...value,{key:entry.key}]):
            value.filter(filter=>filter.key!==entry.key));
        }}>{entry.label}</Checkbox>
        <Typography.Text type="secondary">{entry.description}</Typography.Text>
        {selected?entry.facets.map(facet=><label key={facet.id}>{facet.label}
          {facet.kind==="stars"?<Select mode="multiple" aria-label={`${entry.label} ${facet.label}`} allowClear
            value={(value.find(filter=>filter.key===entry.key&&filter.facetId===facet.id)?.value as number[]|undefined)??[]}
            options={[1,2,3].map(stars=>({value:stars,label:`${stars} star${stars===1?"":"s"}`}))}
            onChange={stars=>update(entry.key,facet.id,stars.length?stars:undefined)}/>
            :<InputNumber aria-label={`${entry.label} ${facet.label}`} min={facet.minimum??0} max={facet.maximum??100000} step={facet.minimum===0.01?0.1:1}
              {...("unit" in facet&&facet.unit?{addonAfter:facet.unit}:{})}
              value={(value.find(filter=>filter.key===entry.key&&filter.facetId===facet.id)?.value as number|undefined)??null}
              onChange={number=>update(entry.key,facet.id,number??undefined)}/>}</label>):null}
      </section>;
    })}
    {value.length?<Button size="small" onClick={()=>onChange([])}>Clear characteristics</Button>:null}
  </div>}>
    <Button aria-label="Filter characteristics">Characteristics{value.length?` (${new Set(value.map(filter=>filter.key)).size})`:""}</Button>
  </Popover>;
}
