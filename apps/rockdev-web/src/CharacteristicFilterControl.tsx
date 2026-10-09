import {Button,Checkbox,InputNumber,Popover,Select,Space,Typography} from "antd";
import {CHARACTERISTIC_FILTER_CATALOG,CharacteristicFilterQueryV2Schema,
  type CharacteristicFilterQueryV2} from "@topomare/rockdev-contracts";
import {useLanguage} from "./language.js";
import {memo} from 'react';

// Camera/data updates do not change the filter catalog. A normal shallow memo
// keeps its controls out of those renders; edits and language changes still
// propagate, including changes to the callback (no stale-prop comparator).
export const CharacteristicFilterControl=memo(function CharacteristicFilterControl({value,onChange,inline=false}:{value:CharacteristicFilterQueryV2;onChange:(value:CharacteristicFilterQueryV2)=>void;inline?:boolean}){
  const {t}=useLanguage();
  const update=(key:CharacteristicFilterQueryV2[number]["key"],facetId:string|undefined,next:unknown)=>{
    const rest=value.filter(filter=>filter.key!==key||filter.facetId!==facetId);
    const item=next===undefined?[]:[{key,...(facetId?{facetId,value:next}:{})}];
    onChange(CharacteristicFilterQueryV2Schema.parse([...rest,...item]));
  };
  const content=<div className={`characteristic-filter-list${inline?' characteristic-filter-list--inline':''}`} aria-label={t("Characteristic filters")}>
    {CHARACTERISTIC_FILTER_CATALOG.entries.map(entry=>{
      const selected=value.some(filter=>filter.key===entry.key);
      return <section key={entry.key} className="characteristic-filter-entry">
        <Checkbox checked={selected} onChange={event=>{
          onChange(event.target.checked?CharacteristicFilterQueryV2Schema.parse([...value,{key:entry.key}]):
            value.filter(filter=>filter.key!==entry.key));
        }}>{t(entry.label)}</Checkbox>
        <Typography.Text type="secondary">{t(entry.description)}</Typography.Text>
        {selected?entry.facets.map(facet=><label key={facet.id}>{t(facet.label)}
          {facet.kind==="stars"?<Select mode="multiple" aria-label={`${t(entry.label)} ${t(facet.label)}`} allowClear
            value={(value.find(filter=>filter.key===entry.key&&filter.facetId===facet.id)?.value as number[]|undefined)??[]}
            options={[1,2,3].map(stars=>({value:stars,label:t("{count} stars",{count:stars})}))}
            onChange={stars=>update(entry.key,facet.id,stars.length?stars:undefined)}/>
            :<InputNumber aria-label={`${t(entry.label)} ${t(facet.label)}`} min={facet.minimum??0} max={facet.maximum??100000} step={facet.minimum===0.01?0.1:1}
              {...("unit" in facet&&facet.unit?{addonAfter:facet.unit}:{})}
              value={(value.find(filter=>filter.key===entry.key&&filter.facetId===facet.id)?.value as number|undefined)??null}
              onChange={number=>update(entry.key,facet.id,number??undefined)}/>}</label>):null}
      </section>;
    })}
    {value.length?<Button size="small" onClick={()=>onChange([])}>{t("Clear characteristics")}</Button>:null}
  </div>;
  if(inline)return content;
  return <Popover trigger="click" placement="bottom" classNames={{root:'characteristic-filter-popover'}} content={content}>
    <Button aria-label={t("Filter characteristics")}>{t("Characteristics")}{value.length?` (${new Set(value.map(filter=>filter.key)).size})`:""}</Button>
  </Popover>;
});
